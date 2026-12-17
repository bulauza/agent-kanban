// タスクの振り返り（GIF・スライド）: src/recap.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Recap, buildFrames, slideHtml, deckHtml, encodeGif, diffFiles, toolCounts, promptExcerpt, durationText, fileName } = require('../src/recap');
const I18n = require('../renderer/i18n');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test.afterEach(() => I18n.setLanguage('ja'));

const DIFF = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,2 +1,3 @@\n-x\n+y\n+z\ndiff --git a/b.md b/b.md\n--- a/b.md\n+++ b/b.md\n@@ -1 +1 @@\n-p\n+q\n';

const baseCard = () => ({
  id: 'c1',
  title: 'ボタンを足す',
  prompt: '設定画面に<b>ボタン</b>を足す\n\n\n\n[[PROGRESS:10]]詳しくは本文',
  repoPath: '/work/my-app/',
  branch: 'agent/btn',
  agent: 'claude',
  status: 'done',
  startedAt: 1000,
  mergedAt: 1000 + 90 * 60000,
  mergedInto: ['main'],
  costUsd: 1.234,
  todos: { items: [{ text: '画面を作る', status: 'completed' }, { text: 'テスト', status: 'in_progress' }] },
});

// GIF を読む（テスト用の最小のデコーダ。くり返しの拡張・コマごとの色表・LZW を確かめる）
function decodeGif(buf) {
  assert.strictEqual(buf.subarray(0, 6).toString('ascii'), 'GIF89a');
  const W = buf.readUInt16LE(6);
  const H = buf.readUInt16LE(8);
  let p = 13;
  const frames = [];
  let delay = 0;
  let loop = false;
  while (buf[p] !== 0x3b) {
    if (buf[p] === 0x21) {
      const label = buf[p + 1];
      p += 2;
      const blocks = [];
      while (buf[p]) {
        blocks.push(buf.subarray(p + 1, p + 1 + buf[p]));
        p += buf[p] + 1;
      }
      p++;
      if (label === 0xf9) delay = blocks[0].readUInt16LE(1);
      if (label === 0xff && blocks[0].toString('ascii') === 'NETSCAPE2.0') loop = true;
      continue;
    }
    assert.strictEqual(buf[p], 0x2c);
    const w = buf.readUInt16LE(p + 5);
    const h = buf.readUInt16LE(p + 7);
    const flags = buf[p + 9];
    p += 10;
    const palSize = 2 << (flags & 7);
    const pal = buf.subarray(p, p + palSize * 3);
    p += palSize * 3;
    const min = buf[p++];
    const chunks = [];
    while (buf[p]) {
      chunks.push(buf.subarray(p + 1, p + 1 + buf[p]));
      p += buf[p] + 1;
    }
    p++;
    const data = Buffer.concat(chunks);
    // LZW を戻す
    const clear = 1 << min;
    const eoi = clear + 1;
    let size = min + 1;
    let dict = [];
    const reset = () => {
      dict = [];
      for (let i = 0; i < clear; i++) dict[i] = [i];
      dict[clear] = [];
      dict[eoi] = [];
      size = min + 1;
    };
    reset();
    const out = [];
    let bitPos = 0;
    let prev = null;
    for (;;) {
      let code = 0;
      for (let i = 0; i < size; i++) code |= ((data[(bitPos + i) >> 3] >> ((bitPos + i) & 7)) & 1) << i;
      bitPos += size;
      if (code === clear) {
        reset();
        prev = null;
        continue;
      }
      if (code === eoi) break;
      let entry;
      if (code < dict.length) entry = dict[code];
      else entry = [...prev, prev[0]];
      out.push(...entry);
      if (prev) dict.push([...prev, entry[0]]);
      prev = entry;
      if (dict.length === 1 << size && size < 12) size++;
    }
    assert.strictEqual(out.length, w * h);
    const rgb = out.map((i) => [pal[i * 3], pal[i * 3 + 1], pal[i * 3 + 2]]);
    frames.push({ w, h, delay, rgb });
  }
  return { W, H, loop, frames };
}

const bitmap = (w, h, fn) => {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b] = fn(x, y);
    data.set([b, g, r, 255], (y * w + x) * 4);
  }
  return { width: w, height: h, data };
};

test('GIF: くり返し再生・コマの長さ。色が少なければそのままの色で戻る', () => {
  const colors = [[255, 0, 0], [0, 128, 255], [16, 16, 16], [248, 248, 248]];
  const a = bitmap(40, 30, (x, y) => colors[(x >> 3) % 4]);
  const b = bitmap(40, 30, (x, y) => colors[(y >> 2) % 4]);
  const g = decodeGif(encodeGif([{ ...a, delay: 120 }, { ...b, delay: 300 }]));
  assert.deepStrictEqual([g.W, g.H, g.loop, g.frames.length], [40, 30, true, 2]);
  assert.deepStrictEqual(g.frames.map((f) => f.delay), [120, 300]);
  assert.deepStrictEqual(g.frames[0].rgb[0], [255, 0, 0]);
  assert.deepStrictEqual(g.frames[0].rgb[8], [0, 128, 255]);
  assert.deepStrictEqual(g.frames[1].rgb[40 * 4], [0, 128, 255]);
  assert.deepStrictEqual(g.frames[1].rgb[40 * 29 + 39], [248, 248, 248]);
});

test('GIF: 色が多い大きな画（辞書が一杯になる）も、256 色に減らして近い色で戻る', () => {
  const W = 200;
  const H = 120;
  const fn = (x, y) => [(x * 7 + y) & 255, (y * 5) & 255, (x * 3 + y * 2) & 255];
  const g = decodeGif(encodeGif([bitmap(W, H, fn)]));
  let max = 0;
  let sum = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const want = fn(x, y);
    const got = g.frames[0].rgb[y * W + x];
    const d = Math.max(...want.map((v, i) => Math.abs(v - got[i])));
    max = Math.max(max, d);
    sum += d;
  }
  assert.ok(sum / (W * H) < 24, `avg ${sum / (W * H)}`);
  assert.ok(max < 96, `max ${max}`);
  assert.throws(() => encodeGif([]));
  assert.throws(() => encodeGif([bitmap(2, 2, () => [0, 0, 0]), bitmap(3, 2, () => [0, 0, 0])]));
});

test('部品: 差分の集計・ツールの回数・指示の抜粋・時間・ファイル名', () => {
  assert.deepStrictEqual(diffFiles(DIFF), [{ path: 'a.js', add: 2, del: 1, binary: false }, { path: 'b.md', add: 1, del: 1, binary: false }]);
  assert.deepStrictEqual(diffFiles(''), []);
  assert.deepStrictEqual(toolCounts([{ kind: 'tool', text: 'Edit a' }, { kind: 'text', text: 'x' }, { kind: 'tool', text: 'Bash ls' }, { kind: 'tool', text: 'Edit b' }]), [{ name: 'Edit', n: 2 }, { name: 'Bash', n: 1 }]);
  assert.strictEqual(promptExcerpt('a\n\n\n\nb[[PROGRESS:5]]'), 'a\n\nb');
  assert.strictEqual(promptExcerpt('あ'.repeat(500)).length, 360);
  assert.strictEqual(durationText(0), '');
  assert.strictEqual(durationText(20000), '1分未満');
  assert.strictEqual(durationText(5 * 60000), '5分');
  assert.strictEqual(durationText(125 * 60000), '2時間5分');
  assert.strictEqual(fileName('a/b: c', 'gif'), 'a_b_ c-recap.gif');
  assert.strictEqual(fileName('', 'html'), 'recap-recap.html');
});

test('コマ: 指示 → TODO → 変更の要約 → マージ。画面がなければ要約で代える', () => {
  const c = baseCard();
  const f = buildFrames(c, { files: diffFiles(DIFF), logs: [{ kind: 'tool', text: 'Edit x' }] });
  assert.deepStrictEqual(f.map((x) => x.kind), ['prompt', 'todos', 'diff', 'result']);
  assert.strictEqual(f[0].title, 'ボタンを足す');
  assert.match(f[0].body, /設定画面に<b>ボタン<\/b>を足す/);
  assert.ok(!f[0].body.includes('[[PROGRESS'));
  assert.deepStrictEqual(f[0].meta, ['my-app', 'agent/btn', 'Claude Code']);
  assert.strictEqual(f[1].title, 'TODO 1 / 2 完了');
  assert.deepStrictEqual(f[1].tools, [{ name: 'Edit', n: 1 }]);
  assert.deepStrictEqual([f[2].add, f[2].del, f[2].files.length], [3, 2, 2]);
  const rows = Object.fromEntries(f[3].rows.map((r) => [r.k, r.v]));
  assert.strictEqual(f[3].title, 'マージしました');
  assert.strictEqual(rows['マージ先'], 'main');
  assert.strictEqual(rows['かかった時間'], '1時間30分');
  assert.strictEqual(rows['コスト'], '$1.23');
  assert.match(rows['変更'], /2 ファイル/);
});

test('コマ: 費用と指示の本文を隠せる', () => {
  const f = buildFrames(baseCard(), { hideCost: true, hidePrompt: true });
  assert.strictEqual(f[0].body, '');
  assert.strictEqual(f[0].title, 'ボタンを足す');
  assert.ok(!f.at(-1).rows.some((r) => r.k === 'コスト'));
  const html = f.map((x, i) => slideHtml(x, i, f.length)).join('');
  assert.ok(!html.includes('$1.23'));
  assert.ok(!html.includes('設定画面に'));
});

test('コマ: 画面の比較があれば前と後（違いの大きい順に3つまで）。TODO がなければツールの回数。PR・レビュー待ち', () => {
  const c = { ...baseCard(), todos: null, mergedAt: null, mergedInto: [], status: 'review', prUrl: 'https://github.com/o/r/pull/42', prState: 'OPEN' };
  const screens = [1, 2, 3, 4].map((i) => ({ path: `/p${i}`, ratio: i / 10, changed: true, base: `/b${i}.png`, task: `/t${i}.png` }));
  const f = buildFrames(c, { screens, files: diffFiles(DIFF), logs: [{ kind: 'tool', text: 'Read a' }, { kind: 'tool', text: 'Read b' }], now: 1000 + 5 * 60000 });
  assert.deepStrictEqual(f.map((x) => x.kind), ['prompt', 'tools', 'screen', 'screen', 'screen', 'result']);
  assert.strictEqual(f[1].title, 'ツールを 2 回使いました');
  assert.strictEqual(f[2].note, '画面の 10% が変わりました');
  assert.strictEqual(f.at(-1).label, 'PR');
  assert.strictEqual(f.at(-1).title, 'PR を作りました');
  assert.ok(f.at(-1).rows.some((r) => r.k === 'PR' && r.v === '#42'));
  // 何もないタスク: 指示と結果だけ
  const g = buildFrames({ id: 'x', title: '', status: 'review' }, {});
  assert.deepStrictEqual(g.map((x) => x.kind), ['prompt', 'result']);
  assert.strictEqual(g[0].title, '（タイトルなし）');
  assert.strictEqual(g[1].title, 'レビュー待ちです');
});

test('スライドの HTML: 文字はエスケープし、JS は入れない。デッキは画像を中に入れて1つのファイル', () => {
  const f = buildFrames({ ...baseCard(), title: '<script>alert(1)</script>' }, {});
  const html = slideHtml(f[0], 0, f.length);
  assert.ok(!/<script/i.test(html));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('設定画面に&lt;b&gt;ボタン&lt;/b&gt;'));
  assert.match(html, /Content-Security-Policy/);
  const deck = deckHtml('<x>', [Buffer.from('png1'), Buffer.from('png2')]);
  assert.ok(deck.includes('<title>&lt;x&gt;</title>'));
  assert.strictEqual((deck.match(/data:image\/png;base64,/g) || []).length, 2);
  assert.ok(deck.includes('1 / 2'));
});

test('作る: GIF・スライドの HTML・PNG を書き、画面の比較の画像を使う。消したタスクの分は片付ける', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recap-'));
  const vcDir = path.join(dir, 'vc');
  fs.mkdirSync(path.join(vcDir, 'cards', 'c1'), { recursive: true });
  fs.writeFileSync(path.join(vcDir, 'cards', 'c1', 'base.png'), 'b');
  fs.writeFileSync(path.join(vcDir, 'cards', 'c1', 'task.png'), 't');
  const c = { ...baseCard(), visualCompare: { state: 'done', pages: [{ path: '/', ratio: 0.2, changed: true, files: { base: 'base.png', task: 'task.png' } }, { path: '/gone', files: { base: 'x.png', task: 'y.png' } }] } };
  let cards = [c];
  const store = { card: (id) => cards.find((x) => x.id === id) || null };
  const seen = [];
  const r = new Recap({
    agents: { diff: async () => DIFF },
    store,
    dir: path.join(dir, 'recap'),
    visualCompareDir: vcDir,
    render: async (files, size) => {
      seen.push(...files.map((f) => fs.readFileSync(f, 'utf8')));
      assert.deepStrictEqual(size, { width: 1200, height: 675 });
      return files.map(() => Buffer.from('png'));
    },
    toBitmap: (_png, { width, height }) => bitmap(width, height, () => [10, 20, 30]),
  });
  assert.strictEqual(r.result('c1'), null);
  const out = await r.generate('c1', { hideCost: true });
  assert.strictEqual(seen.length, 4); // 指示・TODO・画面1つ・マージ（撮れていないページは使わない）
  assert.ok(seen[2].includes(require('url').pathToFileURL(path.join(vcDir, 'cards', 'c1', 'base.png')).href));
  assert.ok(!seen[3].includes('$1.23'));
  assert.strictEqual(out.slides.length, 4);
  assert.match(out.gifUrl, /^data:image\/gif;base64,/);
  const g = decodeGif(fs.readFileSync(out.gif));
  assert.deepStrictEqual([g.W, g.H, g.frames.length], [960, 540, 4]);
  assert.strictEqual(g.frames.at(-1).delay, 400);
  assert.ok(fs.readFileSync(out.html, 'utf8').includes('data:image/png;base64,'));
  assert.ok(!fs.existsSync(path.join(dir, 'recap', 'cards', 'c1', 'work')));
  await assert.rejects(() => r.generate('nope'), /タスクが見つかりません/);
  // 描けなかったとき
  const bad = new Recap({ agents: { diff: async () => '' }, store, dir: path.join(dir, 'recap'), render: async () => [], toBitmap: () => null });
  await assert.rejects(() => bad.generate('c1'), /スライドを描けませんでした/);
  cards = [];
  r.prune();
  assert.ok(!fs.existsSync(path.join(dir, 'recap', 'cards', 'c1')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('同じタスクを同時に作らない', async () => {
  let release;
  const gate = new Promise((res) => (release = res));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recap-'));
  const c = baseCard();
  const r = new Recap({
    agents: { diff: async () => '' },
    store: { card: (id) => (id === c.id ? c : null) },
    dir,
    render: async (files) => {
      await gate;
      return files.map(() => Buffer.from('x'));
    },
    toBitmap: (_p, { width, height }) => bitmap(width, height, () => [0, 0, 0]),
  });
  const first = r.generate('c1');
  await assert.rejects(() => r.generate('c1'), /振り返りを作っているところです/);
  release();
  await first;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('画面: 詳細の「振り返り」ボタンとダイアログ・API がつながり、辞書を読み込む', () => {
  const r = read('renderer/renderer.js');
  assert.match(r, /canRecap\(c\) && `<button class="btn ghost" data-act="recap"/);
  assert.match(r, /if \(act === 'recap'\) return openRecapDialog\(c\);/);
  assert.match(r, /\['review', 'done', 'failed'\]\.includes\(c\.status\)/);
  const p = read('preload.js');
  for (const ch of ['card:recap', 'card:recapResult', 'card:recapSave', 'card:recapShow']) {
    assert.ok(p.includes(`'${ch}'`), ch);
    assert.ok(read('main.js').includes(`handle('${ch}'`), ch);
  }
  assert.ok(read('renderer/index.html').includes('<script src="locales/recap.js"></script>'));
});

test('振り返りの文言は4言語に訳がある', () => {
  const src = read('src/recap.js') + read('renderer/renderer.js').split('---- タスクの振り返り')[1].split('function openBudgetDialog')[0];
  const re = /\btr\(\s*('(?:\\'|[^'])*')/g;
  const keys = new Set();
  let m;
  while ((m = re.exec(src))) keys.add(Function(`"use strict"; return ${m[1]};`)());
  assert.ok(keys.size > 30);
  for (const k of keys) for (const lang of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
  I18n.setLanguage('en');
  const f = buildFrames(baseCard(), {});
  assert.strictEqual(f[0].label, 'Instructions');
  assert.strictEqual(f.at(-1).title, 'Merged');
});

// ---------- 日・週のまとめの GIF ----------
const { buildDigest } = require('../src/digest');
const { buildDigestFrames } = require('../src/recap');

const digestCards = (now) => [
  { id: 'm1', title: 'ログインを直す', repoPath: '/w/app', status: 'done', mergedAt: now - 3600e3, prUrl: 'https://github.com/o/r/pull/7' },
  { id: 'm2', title: '一覧を速く', repoPath: '/w/api', status: 'done', mergedAt: now - 7200e3 },
  { id: 'r1', title: '設定を足す', repoPath: '/w/app', status: 'review' },
  { id: 'f1', title: '移行', repoPath: '/w/app', status: 'failed' },
];

test('まとめのコマ: 数のまとめ → マージしたもの → レビュー待ち → 止まっているもの。空の項目は飛ばし、費用は隠せる', () => {
  const now = Date.UTC(2026, 11, 17, 9);
  const d = buildDigest({ cards: digestCards(now), costLog: [{ at: now - 1000, repo: '/w/app', usd: 2.5 }], period: 'day', scope: 'all', now });
  const f = buildDigestFrames(d);
  assert.deepStrictEqual(f.map((x) => x.kind), ['stats', 'list', 'list', 'list']);
  assert.strictEqual(f[0].label, '日のまとめ');
  assert.deepStrictEqual(f[0].stats.map((x) => x.n), [2, 1, 1]);
  assert.strictEqual(f[0].cost, '$2.50');
  assert.strictEqual(f[1].title, 'マージしたもの（2件）');
  assert.deepStrictEqual(f[1].items[1], { text: 'ログインを直す', repo: 'app', reason: '', pr: '#7' });
  assert.strictEqual(f[3].items[0].reason, '失敗');
  const hidden = buildDigestFrames(d, { hideCost: true });
  assert.strictEqual(hidden[0].cost, '');
  assert.ok(!hidden.map((x, i) => slideHtml(x, i, hidden.length)).join('').includes('$2.50'));
  // 1つのプロジェクトだけなら、プロジェクト名は付けない。何もなければ数のまとめだけ
  const one = buildDigestFrames(buildDigest({ cards: digestCards(now), period: 'week', scope: 'repo', repoPath: '/w/app', now }));
  assert.strictEqual(one[0].label, '週のまとめ');
  assert.strictEqual(one[1].items[0].repo, '');
  const empty = buildDigestFrames(buildDigest({ cards: [], period: 'day', scope: 'repo', repoPath: '/w/app', now }));
  assert.deepStrictEqual(empty.map((x) => x.kind), ['stats']);
});

test('まとめの GIF を作る: 期間と範囲ごとのフォルダに書き、前に作ったものを読める', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recap-'));
  const now = Date.now();
  const r = new Recap({
    agents: {},
    store: { card: () => null },
    dir,
    render: async (files) => files.map(() => Buffer.from('png')),
    toBitmap: (_p, { width, height }) => bitmap(width, height, () => [1, 2, 3]),
  });
  assert.strictEqual(r.digestResult('day', 'repo'), null);
  const d = buildDigest({ cards: digestCards(now), period: 'week', scope: 'all', now });
  const out = await r.generateDigest(d, { hideCost: true });
  assert.strictEqual(out.slides.length, 4);
  assert.ok(out.gif.startsWith(path.join(dir, 'digest', 'week-all')));
  assert.match(out.title, /週のまとめ/);
  assert.ok(r.digestResult('week', 'all'));
  assert.strictEqual(r.digestResult('day', 'all'), null);
  assert.strictEqual(r.digestDir('../x', '../y'), path.join(dir, 'digest', 'day-repo'));
  // タスクの片付けでは消さない
  r.prune();
  assert.ok(r.digestResult('week', 'all'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('画面: 日・週のまとめのダイアログに GIF・スライドのボタンがあり、API がつながる', () => {
  const v = read('renderer/digest-view.js');
  assert.match(v, /id="digestGif"/);
  assert.match(v, /api\.digestRecap\(\{ period: view\.period, scope: view\.scope, hideCost \}\)/);
  const keys = [];
  const re = /\btr\(\s*('(?:\\'|[^'])*')/g;
  let m;
  const part = v.slice(v.indexOf('digest-recap'), v.indexOf('async function post('));
  while ((m = re.exec(part))) keys.push(Function(`"use strict"; return ${m[1]};`)());
  assert.ok(keys.length >= 6);
  for (const k of keys) for (const lang of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
  const p = read('preload.js');
  for (const ch of ['digest:recap', 'digest:recapResult', 'digest:recapSave', 'digest:recapShow']) {
    assert.ok(p.includes(`'${ch}'`), ch);
    assert.ok(read('main.js').includes(`handle('${ch}'`), ch);
  }
});
