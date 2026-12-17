// 小さな GIF（アニメーション）の書き出し。npm の依存は使わない
// - コマごとに、そのコマでよく使う色から 256 色までのパレットを作る（画面の録画は色が少ないので、ほぼそのままの色になる）
// - 色は RGB の各 5 ビットでまとめて数え、パレットに無い色はいちばん近い色に置き換える
// - 前のコマと同じところは「透明」にして、変わったところだけを書く（ファイルが小さくなる）
//
// 入力のコマ: { width, height, data: Buffer (BGRA。Electron の nativeImage.toBitmap() と同じ並び), delay: ミリ秒 }

const key15 = (r, g, b) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

/**
 * よく使う色から、最大 maxColors 色のパレットを作る
 * @returns {{ palette: number[][], index: Int16Array }} index: 15 ビットの色 → パレットの番号（-1 はまだ決めていない）
 */
function buildPalette(data, width, height, maxColors = 255, mask = null) {
  const counts = new Uint32Array(32768);
  const sums = new Float64Array(32768 * 3);
  const n = width * height;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    const o = i * 4;
    const k = key15(data[o + 2], data[o + 1], data[o]);
    counts[k]++;
    sums[k * 3] += data[o + 2];
    sums[k * 3 + 1] += data[o + 1];
    sums[k * 3 + 2] += data[o];
  }
  const used = [];
  for (let k = 0; k < 32768; k++) if (counts[k]) used.push(k);
  used.sort((a, b) => counts[b] - counts[a]);
  const top = used.slice(0, maxColors);
  const palette = top.map((k) => [Math.round(sums[k * 3] / counts[k]), Math.round(sums[k * 3 + 1] / counts[k]), Math.round(sums[k * 3 + 2] / counts[k])]);
  if (!palette.length) palette.push([0, 0, 0]);
  const index = new Int16Array(32768).fill(-1);
  top.forEach((k, i) => (index[k] = i));
  return { palette, index };
}

function nearest(palette, r, g, b) {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i];
    const dr = p[0] - r;
    const dg = p[1] - g;
    const db = p[2] - b;
    // 人の目は緑の差に敏感なので、少し重く数える
    const d = dr * dr * 3 + dg * dg * 4 + db * db * 2;
    if (d < bestD) {
      bestD = d;
      best = i;
      if (!d) break;
    }
  }
  return best;
}

// GIF の LZW 圧縮。出力はサブブロック（255 バイトまで）に分けたバイト列
function lzw(indices, minCodeSize) {
  const out = [];
  let cur = 0;
  let curBits = 0;
  let block = [];
  const flushByte = (b) => {
    block.push(b);
    if (block.length === 255) {
      out.push(255, ...block);
      block = [];
    }
  };
  const emit = (code, size) => {
    cur |= code << curBits;
    curBits += size;
    while (curBits >= 8) {
      flushByte(cur & 0xff);
      cur >>>= 8;
      curBits -= 8;
    }
  };
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  let dict = new Map();
  emit(clear, codeSize);
  let prefix = indices.length ? indices[0] : -1;
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 4096 + k;
    const hit = dict.get(key);
    if (hit !== undefined) {
      prefix = hit;
      continue;
    }
    emit(prefix, codeSize);
    if (next < 4096) {
      dict.set(key, next);
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
      next++;
    } else {
      // 辞書がいっぱいになったら作り直す
      emit(clear, codeSize);
      dict = new Map();
      codeSize = minCodeSize + 1;
      next = eoi + 1;
    }
    prefix = k;
  }
  if (prefix >= 0) emit(prefix, codeSize);
  emit(eoi, codeSize);
  if (curBits > 0) flushByte(cur & 0xff);
  if (block.length) out.push(block.length, ...block);
  out.push(0);
  return out;
}

/**
 * コマを並べて GIF にする（何度も繰り返す）
 * @param {Array<{ width: number, height: number, data: Buffer|Uint8Array, delay?: number }>} frames 大きさはすべて同じにする
 * @returns {Buffer}
 */
function encodeGif(frames) {
  if (!frames || !frames.length) throw new Error('no frames');
  const { width, height } = frames[0];
  for (const f of frames) if (f.width !== width || f.height !== height) throw new Error('frame size mismatch');
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const ascii = (s) => {
    for (const ch of s) bytes.push(ch.charCodeAt(0));
  };
  ascii('GIF89a');
  u16(width);
  u16(height);
  bytes.push(0x00, 0, 0); // 全体のパレットは使わない（コマごとに持つ）
  // 繰り返し（NETSCAPE2.0、0 = ずっと）
  bytes.push(0x21, 0xff, 0x0b);
  ascii('NETSCAPE2.0');
  bytes.push(0x03, 0x01, 0, 0, 0x00);

  let prev = null;
  for (const f of frames) {
    const n = width * height;
    // 前のコマと違うところ（の外枠）だけを書く
    let x0 = 0;
    let y0 = 0;
    let x1 = width - 1;
    let y1 = height - 1;
    let mask = null;
    if (prev) {
      mask = new Uint8Array(n);
      x0 = width;
      y0 = height;
      x1 = -1;
      y1 = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = y * width + x;
          const o = i * 4;
          if (f.data[o] !== prev[o] || f.data[o + 1] !== prev[o + 1] || f.data[o + 2] !== prev[o + 2]) {
            mask[i] = 1;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
      }
      if (x1 < 0) {
        // 前と同じコマ: 1 画素だけの透明なコマにして、待つ時間だけ足す
        x0 = 0;
        y0 = 0;
        x1 = 0;
        y1 = 0;
      }
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const transparent = prev ? 255 : -1;
    const { palette, index } = buildPalette(f.data, width, height, prev ? 255 : 256, mask);
    // パレットの大きさは 2 のべき乗（2〜256）
    let bits = 1;
    while (1 << bits < Math.max(palette.length + (prev ? 1 : 0), 2)) bits++;
    const size = 1 << bits;
    const transIndex = prev ? size - 1 : -1;
    const idx = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y + y0) * width + (x + x0);
        if (mask && !mask[i]) {
          idx[y * w + x] = transIndex;
          continue;
        }
        const o = i * 4;
        const r = f.data[o + 2];
        const g = f.data[o + 1];
        const b = f.data[o];
        const k = key15(r, g, b);
        let p = index[k];
        if (p < 0) {
          p = nearest(palette, r, g, b);
          index[k] = p;
        }
        idx[y * w + x] = p;
      }
    }
    // コマの待ち時間（1/100 秒）と透明色
    const delay = Math.max(2, Math.round((f.delay || 500) / 10));
    bytes.push(0x21, 0xf9, 0x04, (1 << 2) | (transparent >= 0 ? 1 : 0)); // 1: 次のコマはこのコマの上に重ねる
    u16(delay);
    bytes.push(transIndex >= 0 ? transIndex : 0, 0);
    // コマの位置・大きさと、このコマのパレット
    bytes.push(0x2c);
    u16(x0);
    u16(y0);
    u16(w);
    u16(h);
    bytes.push(0x80 | (bits - 1));
    for (let i = 0; i < size; i++) {
      const p = palette[i] || [0, 0, 0];
      bytes.push(p[0], p[1], p[2]);
    }
    const minCode = Math.max(2, bits);
    bytes.push(minCode);
    const packed = lzw(idx, minCode);
    for (let i = 0; i < packed.length; i++) bytes.push(packed[i]);
    prev = f.data;
  }
  bytes.push(0x3b);
  return Buffer.from(bytes);
}

module.exports = { encodeGif, buildPalette, lzw };
