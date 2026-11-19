/**
 * Creates a valid 100×100 white baseline JPEG (decodes cleanly in browsers and sharp)
 * as a Buffer for use in file upload tests.
 */
export function createTestJpeg(): Buffer {
  const jpeg100x100 =
    '/9j/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYV' +
    'FSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCABkAGQDASIAAhEBAxEB/8QAFQABAQAA' +
    'AAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAM' +
    'AwEAAhEDEQA/AKcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    'D//Z';
  return Buffer.from(jpeg100x100, 'base64');
}

export const TEST_IMAGE_NAME = 'test-photo.jpg';
export const TEST_IMAGE_MIME = 'image/jpeg';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/**
 * Creates a valid grayscale PNG of the given pixel size (compresses to a few KB),
 * e.g. to test the effective print resolution of large photos.
 */
export async function createTestPng(width: number, height: number, gray = 180): Promise<Buffer> {
  const { deflateSync } = await import('node:zlib');
  const row = Buffer.alloc(width + 1, gray);
  row[0] = 0; // filter: none
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * The test JPEG with an EXIF block: DateTimeOriginal (`YYYY:MM:DD HH:MM:SS`, local time of the
 * camera) and optionally GPS coordinates (north/east, degrees).
 */
export function createTestJpegWithExif(dateTaken: string, gps?: { latitude: number; longitude: number }): Buffer {
  type Entry = { tag: number; type: number; count: number; data: Buffer };
  const ascii = (s: string) => Buffer.from(`${s}\0`, 'ascii');
  const rationals = (deg: number) => {
    const b = Buffer.alloc(24);
    const d = Math.floor(deg);
    const m = Math.floor((deg - d) * 60);
    const s = Math.round(((deg - d) * 60 - m) * 60 * 100);
    [[d, 1], [m, 1], [s, 100]].forEach(([n, q], i) => {
      b.writeUInt32LE(n!, i * 8);
      b.writeUInt32LE(q!, i * 8 + 4);
    });
    return b;
  };
  // IFDs are laid out one after the other: IFD0, Exif IFD, GPS IFD, each followed by its data
  const ifdSize = (entries: Entry[]) =>
    2 + entries.length * 12 + 4 + entries.reduce((n, e) => n + (e.data.length > 4 ? e.data.length : 0), 0);
  const writeIfd = (entries: Entry[], offset: number): Buffer => {
    const out = Buffer.alloc(ifdSize(entries));
    out.writeUInt16LE(entries.length, 0);
    let dataAt = 2 + entries.length * 12 + 4;
    entries.forEach((e, i) => {
      const p = 2 + i * 12;
      out.writeUInt16LE(e.tag, p);
      out.writeUInt16LE(e.type, p + 2);
      out.writeUInt32LE(e.count, p + 4);
      if (e.data.length <= 4) e.data.copy(out, p + 8);
      else {
        out.writeUInt32LE(offset + dataAt, p + 8);
        e.data.copy(out, dataAt);
        dataAt += e.data.length;
      }
    });
    return out;
  };
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const exifEntries: Entry[] = [{ tag: 0x9003, type: 2, count: 20, data: ascii(dateTaken) }];
  const gpsEntries: Entry[] = gps
    ? [
        { tag: 0x0001, type: 2, count: 2, data: ascii('N') },
        { tag: 0x0002, type: 5, count: 3, data: rationals(gps.latitude) },
        { tag: 0x0003, type: 2, count: 2, data: ascii('E') },
        { tag: 0x0004, type: 5, count: 3, data: rationals(gps.longitude) },
      ]
    : [];
  const ifd0Entries = (exifAt: number, gpsAt: number): Entry[] => [
    { tag: 0x8769, type: 4, count: 1, data: u32(exifAt) },
    ...(gps ? [{ tag: 0x8825, type: 4, count: 1, data: u32(gpsAt) }] : []),
  ];
  const ifd0At = 8;
  const exifAt = ifd0At + ifdSize(ifd0Entries(0, 0));
  const gpsAt = exifAt + ifdSize(exifEntries);
  const tiff = Buffer.concat([
    Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]),
    writeIfd(ifd0Entries(exifAt, gpsAt), ifd0At),
    writeIfd(exifEntries, exifAt),
    ...(gps ? [writeIfd(gpsEntries, gpsAt)] : []),
  ]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff]);
  const app1 = Buffer.alloc(4);
  app1.writeUInt16BE(0xffe1, 0);
  app1.writeUInt16BE(payload.length + 2, 2);
  const jpeg = createTestJpeg();
  return Buffer.concat([jpeg.subarray(0, 2), app1, payload, jpeg.subarray(2)]);
}
