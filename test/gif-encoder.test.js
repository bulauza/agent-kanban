// 動作確認の録画に使う GIF の書き出し（src/gif-encoder.js）。テストの中の小さなデコーダで読み戻して確かめる
const test = require('node:test');
const assert = require('node:assert');
const { encodeGif } = require('../src/gif-encoder');

// LZW の展開
function unlzw(data, minCode, count) {
  const out = [];
  let pos = 0;
  let bitBuf = 0;
  let bitCnt = 0;
  const clear = 1 << minCode;
  const eoi = clear + 1;
  let size = minCode + 1;
  let dict = [];
  const reset = () => {
    dict = [];
    for (let i = 0; i < clear; i++) dict.push([i]);
    dict.push(null, null);
    size = minCode + 1;
  };
  reset();
  let prev = null;
  for (;;) {
    while (bitCnt < size) {
      if (pos >= data.length) return out;
      bitBuf |= data[pos++] << bitCnt;
      bitCnt += 8;
    }
    const code = bitBuf & ((1 << size) - 1);
    bitBuf >>>= size;
    bitCnt -= size;
    if (code === clear) {
      reset();
      prev = null;
      continue;
    }
    if (code === eoi) break;
    let entry;
    if (code < dict.length && dict[code]) entry = dict[code];
    else if (code === dict.length && prev) entry = [...prev, prev[0]];
    else throw new Error(`bad code ${code} (dict ${dict.length})`);
    out.push(...entry);
    if (prev) {
      dict.push([...prev, entry[0]]);
      if (dict.length === 1 << size && size < 12) size++;
    }
    prev = entry;
    if (out.length > count) throw new Error('too long');
  }
  return out;
}

// GIF を読んで、コマごとの画面（RGB）と待ち時間を返す
function decodeGif(buf) {
  assert.strictEqual(buf.slice(0, 6).toString('latin1'), 'GIF89a');
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  let p = 13;
  const canvas = new Uint8Array(width * height * 3);
  const frames = [];
  let gce = { delay: 0, transparent: -1 };
  let loops = false;
  while (p < buf.length) {
    const b = buf[p++];
    if (b === 0x3b) break;
    if (b === 0x21) {
      const label = buf[p++];
      if (label === 0xf9) {
        const flags = buf[p + 1];
        gce = { delay: buf.readUInt16LE(p + 2), transparent: flags & 1 ? buf[p + 4] : -1 };
      }
      if (label === 0xff && buf.slice(p + 1, p + 12).toString('latin1') === 'NETSCAPE2.0') loops = true;
      while (buf[p]) p += buf[p] + 1;
      p++;
      continue;
    }
    assert.strictEqual(b, 0x2c);
    const x0 = buf.readUInt16LE(p);
    const y0 = buf.readUInt16LE(p + 2);
    const w = buf.readUInt16LE(p + 4);
    const h = buf.readUInt16LE(p + 6);
    const flags = buf[p + 8];
    p += 9;
    assert.ok(flags & 0x80, 'コマごとのパレット');
    const size = 1 << ((flags & 7) + 1);
    const pal = buf.slice(p, p + size * 3);
    p += size * 3;
    const minCode = buf[p++];
    const chunks = [];
    while (buf[p]) {
      chunks.push(buf.slice(p + 1, p + 1 + buf[p]));
      p += buf[p] + 1;
    }
    p++;
    const idx = unlzw(Buffer.concat(chunks), minCode, w * h);
    assert.strictEqual(idx.length, w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const k = idx[y * w + x];
        if (k === gce.transparent) continue;
        const o = ((y + y0) * width + (x + x0)) * 3;
        canvas[o] = pal[k * 3];
        canvas[o + 1] = pal[k * 3 + 1];
        canvas[o + 2] = pal[k * 3 + 2];
      }
    }
    frames.push({ rgb: Uint8Array.from(canvas), delay: gce.delay });
  }
  return { width, height, frames, loops };
}

// BGRA のコマを作る
function frame(width, height, fill, delay) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = fill(x, y);
      const o = (y * width + x) * 4;
      data[o] = b;
      data[o + 1] = g;
      data[o + 2] = r;
      data[o + 3] = 255;
    }
  }
  return { width, height, data, delay };
}

const rgbAt = (f, width, x, y) => Array.from(f.rgb.slice((y * width + x) * 3, (y * width + x) * 3 + 3));

test('色の少ない画面は、色も変わったところもそのまま読み戻せる', () => {
  const W = 40;
  const H = 30;
  const a = frame(W, H, (x, y) => (y < 10 ? [255, 255, 255] : x < 20 ? [20, 120, 220] : [240, 60, 60]), 800);
  const b = frame(W, H, (x, y) => (x >= 5 && x < 15 && y >= 12 && y < 18 ? [0, 0, 0] : y < 10 ? [255, 255, 255] : x < 20 ? [20, 120, 220] : [240, 60, 60]), 1500);
  const gif = encodeGif([a, b, b]);
  const d = decodeGif(gif);
  assert.strictEqual(d.width, W);
  assert.strictEqual(d.height, H);
  assert.ok(d.loops, '繰り返す');
  assert.strictEqual(d.frames.length, 3);
  assert.deepStrictEqual(d.frames.map((f) => f.delay), [80, 150, 150]);
  assert.deepStrictEqual(rgbAt(d.frames[0], W, 0, 0), [255, 255, 255]);
  assert.deepStrictEqual(rgbAt(d.frames[0], W, 5, 15), [20, 120, 220]);
  assert.deepStrictEqual(rgbAt(d.frames[0], W, 30, 20), [240, 60, 60]);
  assert.deepStrictEqual(rgbAt(d.frames[1], W, 6, 13), [0, 0, 0], '変わったところ');
  assert.deepStrictEqual(rgbAt(d.frames[1], W, 30, 20), [240, 60, 60], '変わっていないところは前のコマのまま');
  assert.deepStrictEqual(Array.from(d.frames[2].rgb), Array.from(d.frames[1].rgb), '同じコマは同じ画面');
});

test('色が 256 より多くても、近い色にして読める。大きな画面でも LZW の辞書を作り直して続く', () => {
  const W = 300;
  const H = 200;
  const a = frame(W, H, (x, y) => [x % 256, y % 256, (x * y) % 256], 500);
  const gif = encodeGif([a]);
  const d = decodeGif(gif);
  let sum = 0;
  let n = 0;
  for (let y = 0; y < H; y += 7) {
    for (let x = 0; x < W; x += 11) {
      const got = rgbAt(d.frames[0], W, x, y);
      const want = [x % 256, y % 256, (x * y) % 256];
      got.forEach((v, i) => (sum += Math.abs(v - want[i])));
      n += 3;
    }
  }
  assert.ok(sum / n < 48, `近い色になる（平均の差 ${(sum / n).toFixed(1)}）`);
});

test('1 画素だけのコマ・大きさが違うコマ・空の一覧', () => {
  const one = frame(1, 1, () => [10, 20, 30], 100);
  const d = decodeGif(encodeGif([one]));
  assert.deepStrictEqual(rgbAt(d.frames[0], 1, 0, 0), [10, 20, 30], '1色だけなら、まとめた色の平均はその色のまま');
  assert.throws(() => encodeGif([one, frame(2, 2, () => [0, 0, 0])]), /size/);
  assert.throws(() => encodeGif([]), /frames/);
});
