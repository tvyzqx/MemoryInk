import * as zlib from 'node:zlib';

// ============================================
// Minimal sfnt (TrueType/OpenType) helpers
// ============================================
//
// Chromium embeds web fonts (@font-face with url()) as Type3 fonts in PDFs, but
// fonts it finds through fontconfig (src: local(...)) as TrueType (CIDFontType2
// with FontFile2). The @fontsource packages ship woff/woff2 subsets that all
// carry the same full name, so each woff file is unpacked to a plain sfnt and
// gets a unique full name and PostScript name — then local() can address every
// subset separately and the PDF names stay readable (e.g. "Lato-Regular-latin").

const WOFF_SIGNATURE = 0x774f4646; // 'wOFF'

export interface SfntFont {
  /** sfnt version (0x00010000 TrueType, 'OTTO' CFF) */
  flavor: number;
  tables: Map<string, Buffer>;
}

/** Unpack a WOFF 1.0 file (zlib-compressed tables) */
export function parseWoff(buf: Buffer): SfntFont {
  if (buf.length < 44 || buf.readUInt32BE(0) !== WOFF_SIGNATURE) throw new Error('Keine WOFF-Datei');
  const flavor = buf.readUInt32BE(4);
  const count = buf.readUInt16BE(12);
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const o = 44 + i * 20;
    const tag = buf.toString('latin1', o, o + 4);
    const offset = buf.readUInt32BE(o + 4);
    const compLength = buf.readUInt32BE(o + 8);
    const origLength = buf.readUInt32BE(o + 12);
    const raw = buf.subarray(offset, offset + compLength);
    const data = compLength < origLength ? zlib.inflateSync(raw) : Buffer.from(raw);
    if (data.length !== origLength) throw new Error(`WOFF-Tabelle ${tag} hat die falsche Länge`);
    tables.set(tag, data);
  }
  return { flavor, tables };
}

/** Parse a plain sfnt (ttf/otf) file */
export function parseSfnt(buf: Buffer): SfntFont {
  const flavor = buf.readUInt32BE(0);
  const count = buf.readUInt16BE(4);
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const r = 12 + i * 16;
    const offset = buf.readUInt32BE(r + 8);
    tables.set(buf.toString('latin1', r, r + 4), Buffer.from(buf.subarray(offset, offset + buf.readUInt32BE(r + 12))));
  }
  return { flavor, tables };
}

function checksum(data: Buffer): number {
  let sum = 0;
  const full = data.length - (data.length % 4);
  for (let i = 0; i < full; i += 4) sum = (sum + data.readUInt32BE(i)) >>> 0;
  if (full < data.length) {
    const tail = Buffer.alloc(4);
    data.copy(tail, 0, full);
    sum = (sum + tail.readUInt32BE(0)) >>> 0;
  }
  return sum;
}

/** Write an sfnt file (tables sorted, 4-byte aligned, checksums and head.checkSumAdjustment set) */
export function buildSfnt(font: SfntFont): Buffer {
  const tags = [...font.tables.keys()].sort();
  const count = tags.length;
  let searchRange = 1;
  let entrySelector = 0;
  while (searchRange * 2 <= count) {
    searchRange *= 2;
    entrySelector++;
  }
  searchRange *= 16;
  const header = Buffer.alloc(12 + 16 * count);
  header.writeUInt32BE(font.flavor, 0);
  header.writeUInt16BE(count, 4);
  header.writeUInt16BE(searchRange, 6);
  header.writeUInt16BE(entrySelector, 8);
  header.writeUInt16BE(count * 16 - searchRange, 10);

  const parts: Buffer[] = [header];
  let offset = header.length;
  let headOffset = -1;
  tags.forEach((tag, i) => {
    let data = font.tables.get(tag)!;
    if (tag === 'head' && data.length >= 12) {
      data = Buffer.from(data);
      data.writeUInt32BE(0, 8); // checkSumAdjustment is computed over the whole file below
      headOffset = offset;
    }
    const r = 12 + i * 16;
    header.write(tag, r, 'latin1');
    header.writeUInt32BE(checksum(data), r + 4);
    header.writeUInt32BE(offset, r + 8);
    header.writeUInt32BE(data.length, r + 12);
    const pad = (4 - (data.length % 4)) % 4;
    parts.push(data, Buffer.alloc(pad));
    offset += data.length + pad;
  });
  const out = Buffer.concat(parts);
  if (headOffset >= 0) out.writeUInt32BE((0xb1b0afba - checksum(out)) >>> 0, headOffset + 8);
  return out;
}

interface NameRecord {
  platformId: number;
  encodingId: number;
  languageId: number;
  nameId: number;
  data: Buffer;
}

function readNameRecords(name: Buffer): NameRecord[] {
  const count = name.readUInt16BE(2);
  const storage = name.readUInt16BE(4);
  const records: NameRecord[] = [];
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    const length = name.readUInt16BE(r + 8);
    const offset = storage + name.readUInt16BE(r + 10);
    records.push({
      platformId: name.readUInt16BE(r),
      encodingId: name.readUInt16BE(r + 2),
      languageId: name.readUInt16BE(r + 4),
      nameId: name.readUInt16BE(r + 6),
      data: Buffer.from(name.subarray(offset, offset + length)),
    });
  }
  return records;
}

function decodeName(record: NameRecord): string {
  // Mac Roman (platform 1) is ASCII for font names; Unicode/Windows are UTF-16BE
  return record.platformId === 1 ? record.data.toString('latin1') : Buffer.from(record.data).swap16().toString('utf16le');
}

function encodeName(platformId: number, value: string): Buffer {
  return platformId === 1 ? Buffer.from(value, 'latin1') : Buffer.from(value, 'utf16le').swap16();
}

/** A name table entry (1 family, 2 subfamily, 4 full name, 6 PostScript name) */
export function readFontName(font: SfntFont, nameId: number): string | undefined {
  const name = font.tables.get('name');
  if (!name) return undefined;
  const records = readNameRecords(name).filter((r) => r.nameId === nameId);
  const record = records.find((r) => r.platformId === 3) ?? records.find((r) => r.platformId === 0) ?? records[0];
  return record ? decodeName(record) : undefined;
}

/** Replace full name (ID 4) and PostScript name (ID 6) in all platforms */
export function renameFont(font: SfntFont, fullName: string, postScriptName: string): SfntFont {
  const name = font.tables.get('name');
  if (!name) throw new Error('Schrift ohne name-Tabelle');
  const records = readNameRecords(name).map((r) =>
    r.nameId === 4 || r.nameId === 6
      ? { ...r, data: encodeName(r.platformId, r.nameId === 4 ? fullName : postScriptName) }
      : r,
  );
  const header = Buffer.alloc(6 + 12 * records.length);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(records.length, 2);
  header.writeUInt16BE(header.length, 4);
  let offset = 0;
  records.forEach((r, i) => {
    const o = 6 + i * 12;
    header.writeUInt16BE(r.platformId, o);
    header.writeUInt16BE(r.encodingId, o + 2);
    header.writeUInt16BE(r.languageId, o + 4);
    header.writeUInt16BE(r.nameId, o + 6);
    header.writeUInt16BE(r.data.length, o + 8);
    header.writeUInt16BE(offset, o + 10);
    offset += r.data.length;
  });
  const tables = new Map(font.tables);
  tables.set('name', Buffer.concat([header, ...records.map((r) => r.data)]));
  return { flavor: font.flavor, tables };
}

/** PostScript names: printable ASCII without delimiters, at most 63 characters */
export function postScriptSafe(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 63);
}
