#!/usr/bin/env node
/**
 * Create a small HEVC-coded HEIC test image (left half red, right half blue) without libheif:
 * ffmpeg/libx265 encodes one intra frame, this script wraps it into a minimal HEIF container
 * (ftyp, meta with hdlr/pitm/iloc/iinf/iprp, mdat).
 *
 *   node scripts/make-heic-fixture.mjs <out.heic> [width=96] [height=64]
 *
 * Used for packages/api/test-fixtures/red-blue.heic (the API tests convert it with the
 * configured HEIC tool, stage 5).
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const [out, w = '96', h = '64'] = process.argv.slice(2);
if (!out) {
  console.error('Usage: node scripts/make-heic-fixture.mjs <out.heic> [width] [height]');
  process.exit(1);
}
const width = Number(w);
const height = Number(h);

// 1. Raw RGB → HEVC (Annex B) with ffmpeg/libx265
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-heic-'));
const rgb = Buffer.alloc(width * height * 3);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 3;
    const left = x < width / 2;
    rgb[i] = left ? 220 : 30;
    rgb[i + 1] = left ? 40 : 80;
    rgb[i + 2] = left ? 40 : 210;
  }
}
fs.writeFileSync(path.join(tmp, 'in.rgb'), rgb);
execFileSync('ffmpeg', [
  '-loglevel', 'error', '-y',
  '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-i', path.join(tmp, 'in.rgb'),
  '-frames:v', '1', '-c:v', 'libx265', '-pix_fmt', 'yuv420p',
  '-x265-params', 'log-level=error:keyint=1:info=0',
  '-f', 'hevc', path.join(tmp, 'out.hevc'),
]);
const stream = fs.readFileSync(path.join(tmp, 'out.hevc'));
fs.rmSync(tmp, { recursive: true, force: true });

// 2. Split the Annex B stream into NAL units
const nals = [];
let start = -1;
for (let i = 0; i + 2 < stream.length; i++) {
  if (stream[i] === 0 && stream[i + 1] === 0 && stream[i + 2] === 1) {
    if (start >= 0) nals.push(stream.subarray(start, i));
    start = i + 3;
    i += 2;
  }
}
nals.push(stream.subarray(start));
// Trailing zero bytes belong to the next start code (00 00 00 01)
const trimmed = nals.map((n) => {
  let end = n.length;
  while (end > 0 && n[end - 1] === 0) end--;
  return n.subarray(0, end);
});
const type = (n) => (n[0] >> 1) & 0x3f;
const vps = trimmed.filter((n) => type(n) === 32);
const sps = trimmed.filter((n) => type(n) === 33);
const pps = trimmed.filter((n) => type(n) === 34);
const vcl = trimmed.filter((n) => type(n) < 32);
if (!vps.length || !sps.length || !pps.length || !vcl.length) throw new Error('Unexpected HEVC stream');

// 3. profile_tier_level from the SPS (RBSP without emulation prevention bytes)
const rbsp = [];
for (let i = 2; i < sps[0].length; i++) {
  if (i >= 4 && sps[0][i] === 3 && sps[0][i - 1] === 0 && sps[0][i - 2] === 0) continue;
  rbsp.push(sps[0][i]);
}
const ptl = Buffer.from(rbsp.slice(1, 13)); // after vps_id/max_sub_layers/nesting (1 byte)

// 4. Boxes
const u8 = (v) => Buffer.from([v]);
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; };
const box = (kind, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(kind, 'latin1'), body]);
};
const fullBox = (kind, version, flags, ...parts) =>
  box(kind, u8(version), Buffer.from([(flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]), ...parts);

const nalArray = (nalType, list) =>
  Buffer.concat([u8(0x80 | nalType), u16(list.length), ...list.flatMap((n) => [u16(n.length), n])]);
const hvcC = box(
  'hvcC',
  u8(1),
  ptl, // profile space/tier/idc, compatibility flags, constraint flags, level
  u16(0xf000), // min_spatial_segmentation_idc
  u8(0xfc), // parallelismType
  u8(0xfc | 1), // chroma_format_idc 4:2:0
  u8(0xf8), // bit depth luma − 8
  u8(0xf8), // bit depth chroma − 8
  u16(0), // avgFrameRate
  u8((0 << 6) | (1 << 3) | (1 << 2) | 3), // constantFrameRate, numTemporalLayers, nested, lengthSizeMinusOne
  u8(3),
  nalArray(32, vps),
  nalArray(33, sps),
  nalArray(34, pps),
);
const ispe = fullBox('ispe', 0, 0, u32(width), u32(height));
const mdatPayload = Buffer.concat(vcl.flatMap((n) => [u32(n.length), n]));

const ftyp = box('ftyp', Buffer.from('heic', 'latin1'), u32(0), Buffer.from('mif1heic', 'latin1'));
const buildMeta = (dataOffset) =>
  fullBox(
    'meta', 0, 0,
    fullBox('hdlr', 0, 0, u32(0), Buffer.from('pict', 'latin1'), u32(0), u32(0), u32(0), u8(0)),
    fullBox('pitm', 0, 0, u16(1)),
    fullBox('iloc', 0, 0, u8(0x44), u8(0x00), u16(1), u16(1), u16(0), u16(1), u32(dataOffset), u32(mdatPayload.length)),
    fullBox('iinf', 0, 0, u16(1), fullBox('infe', 2, 0, u16(1), u16(0), Buffer.from('hvc1', 'latin1'), u8(0))),
    box('iprp', box('ipco', hvcC, ispe), fullBox('ipma', 0, 0, u32(1), u16(1), u8(2), u8(0x81), u8(0x02))),
  );
// The meta box size does not depend on the offset value (fixed 32 bits)
const metaSize = buildMeta(0).length;
const dataOffset = ftyp.length + metaSize + 8;
const file = Buffer.concat([ftyp, buildMeta(dataOffset), box('mdat', mdatPayload)]);
fs.writeFileSync(out, file);
console.log(`${out}: ${width}×${height}, ${file.length} Bytes`);
