// デザインのファイルから作り、デザインと比べる: src/design-ref.js と src/visual-compare.js のデザインの部分
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const DesignRef = require('../src/design-ref');
const { VisualCompare, summaryText, FIGMA_TOKEN_SECRET } = require('../src/visual-compare');
const { pickRepoSettings, REPO_SETTING_KEYS } = require('../src/store');
const I18n = require('../renderer/i18n');
require('../renderer/locales/compare');

const bitmap = (width, height, rgb = [255, 255, 255]) => {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([rgb[2], rgb[1], rgb[0], 255], i * 4);
  return { width, height, data };
};
const png = (name) => ({ name, mediaType: 'image/png', size: 10, path: `/att/${name}` });

test('Figma のリンク: ファイルのキーと node-id（1-2 → 1:2）を取り出し、同じものは1つに', () => {
  const t = 'これに合わせて https://www.figma.com/design/AbCdEfGhIjKl/My-App?node-id=12-34&t=x と https://figma.com/file/AbCdEfGhIjKl/x?node-id=12-34。 https://www.figma.com/proto/ZZZZZZZZZZZZ/p';
  assert.deepStrictEqual(
    DesignRef.figmaLinks(t).map((l) => [l.fileKey, l.nodeId]),
    [
      ['AbCdEfGhIjKl', '12:34'],
      ['ZZZZZZZZZZZZ', ''],
    ],
  );
  assert.deepStrictEqual(DesignRef.figmaLinks('https://example.com/design/x'), []);
});

test('デザインの一覧: Figma のリンクと、デザインらしい画像。ほかの画像は使わないが、画面で ON にできる', () => {
  // 指示に「デザイン」が無く、ファイル名もふつうの画像は、デザインとして使わない（不具合のスクショなど）
  let ds = DesignRef.designsOf({ prompt: 'このエラーを直して', attachments: [png('error.png'), { name: 'a.txt', mediaType: 'text/plain', path: '/att/a.txt' }] });
  assert.deepStrictEqual(ds.map((d) => [d.key, d.use]), [['image:error.png', false]]);
  // ファイル名がデザインらしいもの
  ds = DesignRef.designsOf({ prompt: '直して', attachments: [png('top-mock.png')] });
  assert.strictEqual(ds[0].use, true);
  // 指示に「デザイン」や Figma のリンクがあれば、画像はデザイン
  ds = DesignRef.designsOf({ prompt: 'このデザインで作って https://www.figma.com/design/AbCdEfGhIjKl/x?node-id=1-2', attachments: [png('a.png')] }, ['/home', '/b']);
  assert.deepStrictEqual(
    ds.map((d) => [d.kind, d.use, d.page]),
    [
      ['image', true, '/home'],
      ['figma', true, '/home'],
    ],
  );
  // 画面で決めた「比べるか・比べるページ」が優先
  const c = { prompt: 'このエラーを直して', attachments: [png('error.png')] };
  c.designSettings = DesignRef.cleanDesignSettings(c, { 'image:error.png': { use: true, page: 'settings' }, 'image:nope.png': { use: true } });
  assert.deepStrictEqual(c.designSettings, { 'image:error.png': { use: true, page: '/settings' } });
  assert.deepStrictEqual(DesignRef.designsOf(c).map((d) => [d.use, d.page]), [[true, '/settings']]);
});

test('指示に添える説明: デザインがあるときだけ。比べるときは「デザインと一致」をチェックリストに入れてもらう', () => {
  assert.strictEqual(DesignRef.withDesignNote('P', []), 'P');
  assert.strictEqual(DesignRef.withDesignNote('P', DesignRef.designsOf({ prompt: 'x', attachments: [png('e.png')] })), 'P');
  const ds = DesignRef.designsOf({ prompt: 'デザイン https://www.figma.com/design/AbCdEfGhIjKl/x', attachments: [png('a.png')] });
  const n = DesignRef.withDesignNote('P', ds, { compare: true, toAgentPath: (p) => `/mnt${p}` });
  assert.match(n, /^P\n\n## デザイン/);
  assert.match(n, /画像「a\.png」: \/mnt\/att\/a\.png/);
  assert.match(n, /Figma の MCP/);
  assert.match(n, /node-id の無い Figma のリンク/);
  assert.match(n, /「デザインと一致」の項目/);
  assert.doesNotMatch(DesignRef.designNote(ds), /デザインと一致/);
});

test('撮る幅と基準の値', () => {
  assert.strictEqual(DesignRef.captureWidth(1440), 1440);
  assert.strictEqual(DesignRef.captureWidth(2880), 1440); // 2倍で書き出したもの
  assert.strictEqual(DesignRef.captureWidth(100), 320);
  assert.strictEqual(DesignRef.captureWidth(0), 1280);
  assert.strictEqual(DesignRef.cleanMaxPercent('5'), 5);
  assert.strictEqual(DesignRef.cleanMaxPercent(-1), 10);
  assert.strictEqual(DesignRef.cleanMaxPercent(500), 100);
  assert.ok(REPO_SETTING_KEYS.includes('visualCompareDesignMax'));
  assert.strictEqual(pickRepoSettings({}).visualCompareDesignMax, 10);
  assert.strictEqual(pickRepoSettings({ visualCompareDesignMax: 'x' }).visualCompareDesignMax, 10);
});

test('完了の条件: 「デザインと一致」の項目を、比べた結果で置きかえる（無ければ足す）', () => {
  const ok = DesignRef.checklistItem([{ name: 'a.png', page: '/', ratio: 0.03 }], 5);
  assert.strictEqual(ok.status, 'met');
  assert.match(ok.evidence, /a\.png（\/）: 違い 3%/);
  const ng = DesignRef.checklistItem([{ name: 'a.png', page: '/', ratio: 0.03 }, { name: 'b', page: '/b', error: 'x' }], 5);
  assert.strictEqual(ng.status, 'unverified');
  assert.strictEqual(DesignRef.checklistItem([]), null);
  const cl = { items: [{ text: 'テストが通る', status: 'met', evidence: 't' }, { text: 'デザインと一致する', status: 'met', evidence: '目で見た' }], startedAt: 1 };
  const next = DesignRef.withChecklistItem(cl, ng, 5);
  assert.deepStrictEqual(next.items.map((x) => [x.text, x.status]), [['テストが通る', 'met'], ['デザインと一致', 'unverified']]);
  assert.strictEqual(next.startedAt, 1);
  assert.strictEqual(next.final, true);
  const added = DesignRef.withChecklistItem(null, ok, 5);
  assert.deepStrictEqual(added.items.map((x) => x.text), ['デザインと一致']);
});

test('Figma の画像: node-id とトークンが要る。API の返事から画像を取る', async () => {
  await assert.rejects(DesignRef.fetchFigmaPng({ fileKey: 'K', nodeId: '', token: 't' }), /node-id/);
  await assert.rejects(DesignRef.fetchFigmaPng({ fileKey: 'K', nodeId: '1:2', token: '' }), /アクセストークン/);
  const calls = [];
  const fetch = async (url, opts) => {
    calls.push([url, opts && opts.headers]);
    if (url.startsWith('https://api.figma.com/')) return { ok: true, json: async () => ({ images: { '1:2': 'https://cdn.example/img.png' } }) };
    return { ok: true, arrayBuffer: async () => new TextEncoder().encode('PNG').buffer };
  };
  const buf = await DesignRef.fetchFigmaPng({ fileKey: 'K', nodeId: '1:2', token: 'tok', fetch });
  assert.strictEqual(buf.toString(), 'PNG');
  assert.strictEqual(calls[0][0], 'https://api.figma.com/v1/images/K?ids=1%3A2&format=png&scale=1');
  assert.deepStrictEqual(calls[0][1], { 'X-Figma-Token': 'tok' });
  const bad = async () => ({ ok: false, status: 403, json: async () => ({ err: 'Invalid token' }) });
  await assert.rejects(DesignRef.fetchFigmaPng({ fileKey: 'K', nodeId: '1:2', token: 't', fetch: bad }), /Invalid token/);
});

test('まとめの文にデザインとの比較も出す。新しい文言は4言語の訳がある', () => {
  const s = summaryText({ pages: [{ path: '/', changed: false }], designs: [{ name: 'a.png', page: '/', ratio: 0.2 }, { name: 'Figma 1:2', page: '/', error: 'E' }] });
  assert.match(s, /デザインとの比較:\n- a\.png（\/）: 違い 20%\n- Figma 1:2（\/）: 比べられませんでした（E）/);
  for (const k of ['デザイン', 'できた画面', 'デザインとできた画面を比べています…', '{name}（{page}）: 違い {ratio}', 'Figma から画像を取れませんでした（{reason}）']) for (const l of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(k, l), `${l}: ${k}`);
});

test('Figma のトークンは secrets に入れ、画面には有無だけを返す。デザインの設定はカードに入れる', () => {
  const m = new Map();
  const secrets = { available: () => true, has: (k) => m.has(k), get: (k) => m.get(k), set: (k, v) => m.set(k, v), delete: (k) => m.delete(k) };
  const c = { id: 'a', repoPath: '/r', prompt: 'デザインどおりに', attachments: [png('a.png')] };
  let changed = 0;
  const store = { cards: [c], card: (id) => (id === 'a' ? c : null), repoSettings: () => ({ visualComparePages: '/\n/b' }) };
  const vc = new VisualCompare({ agents: { changed: () => changed++ }, store, secrets, dir: os.tmpdir(), capture: async () => [], decode: () => null, encode: () => null });
  assert.deepStrictEqual(vc.figmaState(), { hasToken: false, available: true });
  vc.setFigmaToken(' tok ');
  assert.strictEqual(m.get(FIGMA_TOKEN_SECRET), 'tok');
  assert.strictEqual(vc.figmaToken(), 'tok');
  const r = vc.setDesignSettings('a', { 'image:a.png': { page: '/b' } });
  assert.strictEqual(changed, 1);
  assert.deepStrictEqual(r.pages, ['/', '/b']);
  assert.deepStrictEqual(r.designs.map((d) => [d.name, d.use, d.page]), [['a.png', true, '/b']]);
  assert.strictEqual('path' in r.designs[0], false); // 画像のパスは画面に出さない
  assert.strictEqual(r.figma.hasToken, true);
  vc.setFigmaToken('');
  assert.strictEqual(vc.figmaState().hasToken, false);
});

test('レビュー待ちで比べるときに、デザインとできた画面も比べて、「デザインと一致」を付ける', { skip: process.platform === 'win32' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-run-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const g = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.email', 't@example.com');
  g(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'color.txt'), 'white');
  fs.writeFileSync(path.join(repo, 'server.js'), "require('http').createServer((q, r) => r.end(require('fs').readFileSync(__dirname + '/color.txt', 'utf8'))).listen(Number(process.env.PORT), '127.0.0.1');");
  g(repo, 'add', '.');
  g(repo, 'commit', '-qm', 'init');
  const wt = path.join(root, 'wt');
  g(repo, 'worktree', 'add', '-q', '-b', 'task', wt, 'main');
  fs.writeFileSync(path.join(wt, 'color.txt'), 'black');
  // デザインは黒（できた画面と同じ）と白（違う）
  const att = path.join(root, 'att');
  fs.mkdirSync(att);
  fs.writeFileSync(path.join(att, 'ok.png'), 'black');
  fs.writeFileSync(path.join(att, 'ng.png'), 'white');
  const c = {
    id: 'd1',
    status: 'review',
    repoPath: repo,
    worktreePath: wt,
    baseBranch: 'main',
    devPort: 0,
    prompt: 'このデザインに合わせて',
    attachments: [
      { name: 'ok.png', mediaType: 'image/png', size: 5, path: path.join(att, 'ok.png') },
      { name: 'ng.png', mediaType: 'image/png', size: 5, path: path.join(att, 'ng.png') },
    ],
    doneChecklist: { items: [{ text: 'デザインと一致', status: 'met', evidence: '見た' }] },
  };
  c.designSettings = DesignRef.cleanDesignSettings(c, { 'image:ng.png': { page: '/x' } });
  const rs = { visualCompare: true, runScript: 'node server.js', visualComparePages: '/', visualCompareDesignMax: 10 };
  const logs = [];
  const store = { cards: [c], repoSettings: () => rs, card: (id) => (id === c.id ? c : null) };
  const agents = {
    changed() {},
    log: (card, kind, text) => logs.push(text),
    allowScript: async () => true,
    ensureDevPort: async (card) => (card.devPort = 29730),
    scriptEnv: (card) => ({ PORT: String(card.devPort) }),
    scriptRuns: new Map(),
    stopRunningScript: async () => {},
  };
  const widths = [];
  const capture = async ({ origin, pages, width }) => {
    if (width) widths.push([pages[0], width]);
    const out = [];
    for (const p of pages) out.push({ path: p, png: Buffer.from(await (await fetch(origin.replace('localhost', '127.0.0.1') + p)).text()) });
    return out;
  };
  const decode = (b) => bitmap(2, 2, b.toString() === 'black' ? [0, 0, 0] : [255, 255, 255]);
  const encode = (d) => Buffer.from(d.changed === undefined ? 'design' : `diff:${d.changed}`);
  const resize = (b) => b;
  const vc = new VisualCompare({ agents, store, dir: path.join(root, 'data'), capture, decode, encode, resize, waitMs: 20000 });
  vc.freeBasePort = async () => 29740; // ほかのテスト（画面の比較）と同時に動いても、ベースのポートがぶつからないように
  await vc.run('d1');
  assert.strictEqual(c.visualCompare.state, 'done', JSON.stringify(c.visualCompare));
  assert.deepStrictEqual(c.visualCompare.designs.map((d) => [d.name, d.page, d.changed, d.ratio]), [['ok.png', '/', false, 0], ['ng.png', '/x', true, 1]]);
  assert.deepStrictEqual(widths, [['/', 320], ['/x', 320]]); // デザインの幅（小さすぎるものは 320）で撮る
  assert.deepStrictEqual(c.doneChecklist.items.map((x) => [x.text, x.status]), [['デザインと一致', 'unverified']]);
  assert.match(c.doneChecklist.items[0].evidence, /ng\.png（\/x）: 違い 100%/);
  assert.ok(logs.some((t) => /デザインとの比較:/.test(t)));
  const img = vc.images('d1');
  assert.match(img.designs[1].design, /^data:image\/png;base64,/);
  assert.strictEqual(fs.readFileSync(path.join(root, 'data', 'cards', 'd1', 'd1-diff.png'), 'utf8'), 'diff:4');
  fs.rmSync(root, { recursive: true, force: true });
});
