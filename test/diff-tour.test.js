// 変更の説明ツアー（renderer/diff-tour.js と AgentManager.diffTour）: 読む順への並べ替えとファイルごとの説明
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseDiff } = require('../renderer/diff-parse');
const DiffTour = require('../renderer/diff-tour');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');

const fileDiff = (p, add = 'new') => [`diff --git a/${p} b/${p}`, `--- a/${p}`, `+++ b/${p}`, '@@ -1 +1 @@', '-old', `+${add}`].join('\n');
const DIFF = [fileDiff('test/a.test.js'), fileDiff('src/a.js'), fileDiff('renderer/view.js')].join('\n') + '\n';
const files = parseDiff(DIFF);
const paths = files.map((f) => f.path);

test('プロンプトに、変更したファイルの一覧・差分・返事の形・言語が入る', () => {
  const p = DiffTour.buildTourPrompt({ title: 'ログインを直す', prompt: 'ログインを直して', lastMessage: '直しました', files, diff: DIFF, language: 'English' });
  for (const s of ['"steps"', '"summary"', 'src/a.js (M, +1 -1)', 'test/a.test.js', '+new', 'English', 'ログインを直す', '直しました']) assert.ok(p.includes(s), s);
});

test('差分が長いときは、プロンプトに入れる量を抑える', () => {
  const big = Array.from({ length: 40 }, (_, i) => fileDiff(`f${i}.js`, 'x'.repeat(5000))).join('\n');
  const p = DiffTour.buildTourPrompt({ title: 't', files: parseDiff(big), diff: big });
  assert.ok(p.length < 75000, String(p.length));
  assert.ok(p.includes('省きました'));
});

test('返事を読む順に並べ、知らないパス・重なりは捨て、抜けたファイルは最後に足す', () => {
  const reply = 'はい\n```json\n' + JSON.stringify({
    summary: '  ログインの\n直し  ',
    steps: [
      { path: 'src/a.js', note: '中心の変更' },
      { path: 'nope.js', note: 'ない' },
      { path: './renderer/view.js', note: '画面' },
      { path: 'src/a.js', note: '重なり' },
    ],
  }) + '\n```';
  const t = DiffTour.parseTourReply(reply, paths);
  assert.strictEqual(t.summary, 'ログインの 直し');
  assert.deepStrictEqual(t.steps, [
    { path: 'src/a.js', note: '中心の変更' },
    { path: 'renderer/view.js', note: '画面' },
    { path: 'test/a.test.js', note: '' },
  ]);
  assert.deepStrictEqual(DiffTour.tourOrder(files, t), [1, 2, 0]);
  assert.strictEqual(DiffTour.noteFor(t, 'renderer/view.js'), '画面');
  assert.strictEqual(DiffTour.noteFor(t, 'x'), '');
});

test('使えない返事は null。長い説明は切る', () => {
  assert.strictEqual(DiffTour.parseTourReply('ごめんなさい', paths), null);
  assert.strictEqual(DiffTour.parseTourReply('{"steps": [{"path": "nope.js"}]}', paths), null);
  const t = DiffTour.parseTourReply(JSON.stringify({ steps: [{ path: 'src/a.js', note: 'あ'.repeat(1000) }] }), paths);
  assert.ok(t.steps[0].note.length <= DiffTour.NOTE_MAX);
});

test('ツアーにないファイルは最後に元の順で並ぶ。差分が変わると鍵が変わる', () => {
  assert.deepStrictEqual(DiffTour.tourOrder(files, { steps: [{ path: 'renderer/view.js' }] }), [2, 0, 1]);
  assert.deepStrictEqual(DiffTour.tourOrder(files, null), [0, 1, 2]);
  const k = DiffTour.tourKey(files);
  assert.strictEqual(k, DiffTour.tourKey([...files].reverse()));
  assert.notStrictEqual(k, DiffTour.tourKey(parseDiff(DIFF + fileDiff('more.js'))));
});

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-tour-'));
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: tmp });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  const c = { id: 'c1', title: 'ログインを直す', prompt: 'ログインを直して', status: 'review', repoPath: tmp, worktreePath: tmp, agent: 'claude', logs: [] };
  store.cards.push(c);
  agents.diff = async () => DIFF;
  return { agents, store, c };
}

test('diffTour: エージェントに聞いて、カードにツアーを入れる（作っている間は running）', async () => {
  const { agents, c } = setup();
  let asked = '';
  agents.askOnce = async (agent, cwd, prompt) => {
    asked = prompt;
    return JSON.stringify({ summary: '直し', steps: [{ path: 'src/a.js', note: '中心' }, { path: 'test/a.test.js', note: 'テスト' }] });
  };
  assert.deepStrictEqual(agents.diffTour('c1'), { started: true });
  assert.strictEqual(c.diffTour.state, 'running');
  assert.deepStrictEqual(agents.diffTour('c1'), { started: false }); // 作っている間は重ねない
  await agents.tourJob;
  assert.ok(asked.includes('src/a.js'));
  assert.strictEqual(c.diffTour.state, 'done');
  assert.strictEqual(c.diffTour.key, DiffTour.tourKey(files));
  assert.deepStrictEqual(c.diffTour.steps.map((s) => s.path), ['src/a.js', 'test/a.test.js', 'renderer/view.js']);
  assert.ok(c.logs.some((l) => /説明ツアー/.test(l.text)));
});

test('diffTour: 読み取れない返事なら error にし、前にできたツアーは残す', async () => {
  const { agents, c } = setup();
  c.diffTour = { state: 'done', key: 'k', summary: '前', steps: [{ path: 'src/a.js', note: '前の' }] };
  agents.askOnce = async () => 'JSON ではありません';
  agents.diffTour('c1');
  await agents.tourJob;
  assert.strictEqual(c.diffTour.state, 'error');
  assert.ok(c.diffTour.error);
  assert.strictEqual(c.diffTour.steps[0].note, '前の');
});

test('作っている途中でアプリを閉じたツアーは、画面には止まったものとして渡す', () => {
  const { agents, c } = setup();
  c.diffTour = { state: 'running' };
  const pub = agents.publicCards().find((x) => x.id === 'c1');
  assert.strictEqual(pub.diffTour.state, 'error');
  assert.strictEqual(c.diffTour.state, 'running');
});

test('チャットのカードでは作れない', () => {
  const { agents, store } = setup();
  store.cards.push({ id: 'chat', kind: 'chat', title: 'x', repoPath: '/', logs: [] });
  assert.throws(() => agents.diffTour('chat'));
});

test('画面: 差分タブにツアーのボタン・帯・読み込みがある', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'renderer/index.html'), 'utf8');
  assert.ok(html.includes('<script src="diff-tour.js"></script>'));
  assert.ok(html.includes('<script src="locales/diff-tour.js"></script>'));
  const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
  assert.ok(preload.includes("diffTour: (id) => call('card:diffTour', id)"));
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.ok(main.includes("handle('card:diffTour'"));
});

test('ツアーの文言は4言語に訳されている', () => {
  const I18n = require('../renderer/i18n');
  const root = path.join(__dirname, '..');
  const src = fs.readFileSync(path.join(root, 'renderer/renderer.js'), 'utf8');
  const a = src.indexOf('// ---- 変更の説明ツアー');
  const b = src.indexOf('function diffHtml(');
  const keys = [...src.slice(a, b).matchAll(/tr\('((?:\\'|[^'])*)'/g)].map((m) => m[1]);
  const agent = fs.readFileSync(path.join(root, 'src/agent.js'), 'utf8');
  const s = agent.indexOf('  diffTour(id) {');
  keys.push(...[...agent.slice(s, agent.indexOf('// worktree の作業状況', s)).matchAll(/tr\('((?:\\'|[^'])*)'/g)].map((m) => m[1]));
  assert.ok(keys.length >= 12, String(keys.length));
  for (const k of keys) for (const lang of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
});
