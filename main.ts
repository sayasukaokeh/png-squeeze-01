// PNG Squeeze — lossless re-encoder for 1280x720 RGBA screenshots.
// Written from scratch for make.fun png-squeeze-01-run-20261127.
// Strategy: pick the smallest exact colour form (palette / grey / grey+alpha /
// RGB / RGBA, with a tRNS key when a single transparent colour can be keyed),
// choose filters per scanline (fixed, minimum-sum, fewest-pairs, and a
// per-row brute-force scored by a small zlib run against the previous 32 KiB),
// then compress the winner with zlib level 9 (memLevel 8 and 9, filtered
// strategy tried on the winner, plus a sync-flush split at 128/256/384 KiB
// which lets each block pick its own Huffman table) and keep the smallest
// stream. Deterministic: no clock, no randomness, no environment input
// beyond the input/output dirs.
import { inflateSync, deflateSync, constants, Deflate } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const W = 1280;
const H = 720;
const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---- CRC-32 (PNG) ----
const CRC_TAB = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TAB[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function pngOf(chunks: Array<[string, Uint8Array]>): Uint8Array {
  let size = 8;
  for (const [, d] of chunks) size += 12 + d.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let at = 8;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}
function ihdr(ct: number): Uint8Array {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, W);
  v.setUint32(4, H);
  d[8] = 8;
  d[9] = ct;
  return d;
}

// ---- PNG decode to RGBA ----
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}
const CHANS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
function decodePng(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let ct = 6;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (at < bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      width = dv.getUint32(0);
      height = dv.getUint32(4);
      ct = data[9];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  const bpp = CHANS[ct];
  const stride = width * bpp;
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat));
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    for (let i = 0; i < stride; i++) {
      const v = raw[src + i];
      const a = i >= bpp ? samples[o + i - bpp] : 0;
      const b = y > 0 ? samples[p + i] : 0;
      const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
      if (ft === 0) samples[o + i] = v;
      else if (ft === 1) samples[o + i] = v + a;
      else if (ft === 2) samples[o + i] = v + b;
      else if (ft === 3) samples[o + i] = v + ((a + b) >> 1);
      else samples[o + i] = v + paeth(a, b, c);
    }
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (ct === 6) rgba.set(samples);
  else if (ct === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (ct === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g; rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (ct === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s]; rgba[d + 2] = samples[s]; rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = palette!.length / 3;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      rgba[d] = palette![e * 3]; rgba[d + 1] = palette![e * 3 + 1]; rgba[d + 2] = palette![e * 3 + 2];
      rgba[d + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
  }
  return rgba;
}

// ---- filters ----
function filterRow(type: number, cur: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = cur.length;
  if (type === 0) { out.set(cur); return; }
  for (let i = 0; i < n; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev === null ? 0 : prev[i];
    const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
    if (type === 1) out[i] = cur[i] - a;
    else if (type === 2) out[i] = cur[i] - b;
    else if (type === 3) out[i] = cur[i] - ((a + b) >> 1);
    else out[i] = cur[i] - paeth(a, b, c);
  }
}
function signedSum(row: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; }
  return s;
}
const PAIR_SEEN = new Uint32Array(65536);
let pairStamp = 0;
function pairsOf(row: Uint8Array): number {
  pairStamp++;
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (PAIR_SEEN[pair] !== pairStamp) { PAIR_SEEN[pair] = pairStamp; n++; }
  }
  return n;
}

// Build one filtered buffer for `samples` under `choice`:
// a number = that filter on every row; 'minsum' / 'pairs' = per-row heuristic;
// 'brute' = per-row, the filter whose row compresses smallest at level 4
// against the 32 KiB written before it.
function filtered(samples: Uint8Array, bpp: number, choice: number | string): Uint8Array {
  const stride = W * bpp;
  const raw = new Uint8Array(H * (stride + 1));
  const trial = Array.from({ length: 5 }, () => new Uint8Array(stride));
  for (let y = 0; y < H; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    const before = raw.subarray(Math.max(0, at - 32768), at);
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t]);
      let cost: number;
      if (choice === 'minsum') cost = signedSum(trial[t]);
      else if (choice === 'pairs') cost = pairsOf(trial[t]);
      else {
        const rowWithByte = new Uint8Array(stride + 1);
        rowWithByte[0] = t;
        rowWithByte.set(trial[t], 1);
        cost = deflateSync(rowWithByte, before.length === 0
          ? { level: 4, memLevel: 9 }
          : { level: 4, memLevel: 9, dictionary: before }).length;
      }
      if (cost < best) { best = cost; type = t; }
    }
    raw[at] = type;
    raw.set(trial[type], at + 1);
  }
  return raw;
}

// ---- analysis / forms ----
interface Colour { r: number; g: number; b: number; a: number; key: number; count: number }
interface Form { ct: number; bpp: number; samples: Uint8Array; plte: Uint8Array | null; trns: Uint8Array | null; overhead: number }

function analyse(rgba: Uint8Array): { opaque: boolean; grey: boolean; colours: Colour[] | null } {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  const counts = new Map<number, number>();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const k = rgba[d] * 16777216 + rgba[d + 1] * 65536 + rgba[d + 2] * 256 + rgba[d + 3];
      const v = counts.get(k);
      if (v === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(k, 1);
      } else counts.set(k, v + 1);
    }
  }
  if (many) return { opaque, grey, colours: null };
  const colours: Colour[] = [];
  for (const [k, count] of counts) {
    colours.push({ r: (k >>> 24) & 255, g: (k >>> 16) & 255, b: (k >>> 8) & 255, a: k & 255, key: k, count });
  }
  return { opaque, grey, colours };
}

function transparentKey(rgba: Uint8Array, grey: boolean): number | null {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesFor(rgba: Uint8Array, ct: number): Uint8Array {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
    else { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  }
  return out;
}

function paletteForm(rgba: Uint8Array, colours: Colour[], order: string): Form {
  const lum = (c: Colour) => 299 * c.r + 587 * c.g + 114 * c.b;
  const entries = [...colours].sort((x, y) => {
    const ta = x.a === 255 ? 1 : 0;
    const tb = y.a === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') return lum(x) - lum(y) || x.key - y.key;
    return y.count - x.count || x.key - y.key;
  });
  const index = new Map<number, number>(entries.map((c, i) => [c.key, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r; plte[i * 3 + 1] = c.g; plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
  const n = rgba.length >>> 2;
  const indices = new Uint8Array(n);
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    indices[i] = index.get(rgba[d] * 16777216 + rgba[d + 1] * 65536 + rgba[d + 2] * 256 + rgba[d + 3])!;
  }
  const overhead = 12 + plte.length + (trns === null ? 0 : 12 + trns.length);
  return { ct: 3, bpp: 1, samples: indices, plte, trns, overhead };
}

function formsOf(rgba: Uint8Array): Form[] {
  const { opaque, grey, colours } = analyse(rgba);
  const forms: Form[] = [];
  if (colours !== null) {
    forms.push(paletteForm(rgba, colours, 'count'));
    forms.push(paletteForm(rgba, colours, 'luminance'));
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct: number;
  let trns: Uint8Array | null = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = ct === 0 ? 1 : ct === 4 ? 2 : ct === 2 ? 3 : 4;
  const overhead = trns === null ? 0 : 12 + trns.length;
  forms.push({ ct, bpp, samples: samplesFor(rgba, ct), plte: null, trns, overhead });
  return forms;
}

function pngOfForm(form: Form, idat: Uint8Array): Uint8Array {
  const chunks: Array<[string, Uint8Array]> = [['IHDR', ihdr(form.ct)]];
  if (form.plte !== null) chunks.push(['PLTE', form.plte]);
  if (form.trns !== null) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', idat]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

// One zlib stream with a Z_SYNC_FLUSH every `every` bytes: each block gets
// its own Huffman table while the 32 KiB dictionary stays live across the
// flush, which beats a single block by ~1-2% on screenshot data.
function deflateSyncFlush(data: Uint8Array, every: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const d = new Deflate({ level: 9, memLevel: 9 });
    const chunks: Buffer[] = [];
    d.on('data', (c: Buffer) => chunks.push(c));
    d.on('error', reject);
    d.on('end', () => resolve(Buffer.concat(chunks)));
    let at = 0;
    const step = (): void => {
      if (at >= data.length) { d.end(); return; }
      const end = Math.min(data.length, at + every);
      d.write(data.subarray(at, end));
      at = end;
      if (at < data.length) d.flush(constants.Z_SYNC_FLUSH, step);
      else d.end();
    };
    step();
  });
}

// ---- per-image squeeze ----
async function squeeze(rgba: Uint8Array): Promise<Uint8Array> {
  const forms = formsOf(rgba);
  let best: { bytes: number; png: Uint8Array } | null = null;
  for (const form of forms) {
    const choices: Array<number | string> = form.ct === 3
      ? (form.plte !== null && form === forms[0] ? [0] : [0, 'minsum', 'brute'])
      : [0, 4, 'minsum', 'pairs', 'brute'];
    // Note: palette forms are count-order first, luminance second; the
    // luminance form gets the wider filter search, the count form filter 0.
    const isCountPalette = form.ct === 3 && forms.indexOf(form) === 0;
    const list = isCountPalette ? [0 as number | string] : choices;
    let formBest: { bytes: number; data: Uint8Array } | null = null;
    for (const choice of list) {
      const data = filtered(form.samples, form.bpp, choice);
      const z = deflateSync(data, { level: 9, memLevel: 9 });
      const bytes = z.length + form.overhead;
      if (formBest === null || bytes < formBest.bytes) formBest = { bytes, data };
    }
    if (formBest === null) continue;
    // Re-try the winner at memLevel 8 and with the filtered strategy.
    let z = deflateSync(formBest.data, { level: 9, memLevel: 9 });
    let bestBytes = z.length + form.overhead;
    let bestZ = z;
    for (const opts of [
      { level: 9, memLevel: 8 },
      { level: 9, memLevel: 9, strategy: constants.Z_FILTERED },
      { level: 9, memLevel: 8, strategy: constants.Z_FILTERED },
    ]) {
      const zz = deflateSync(formBest.data, opts);
      if (zz.length + form.overhead < bestBytes) { bestBytes = zz.length + form.overhead; bestZ = zz; }
    }
    // Sync-flush splits of the winning stream, kept only when smaller.
    for (const every of [131072, 262144, 393216]) {
      const zz = await deflateSyncFlush(formBest.data, every);
      if (zz.length + form.overhead < bestBytes) { bestBytes = zz.length + form.overhead; bestZ = zz; }
    }
    const png = pngOfForm(form, bestZ);
    if (best === null || png.length < best.bytes) best = { bytes: png.length, png };
  }
  if (best === null) throw new Error('no form');
  return best.png;
}

// ---- main ----
async function main(): Promise<void> {
  for (const id of readdirSync(INPUT).sort()) {
    const rgba = decodePng(new Uint8Array(readFileSync(join(INPUT, id, 'image.png'))));
    mkdirSync(join(OUTPUT, id), { recursive: true });
    writeFileSync(join(OUTPUT, id, 'image.png'), await squeeze(rgba));
  }
}
await main();
