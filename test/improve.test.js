// 改善タスクの提案（src/improve.js）: 手がかりを集め、提案をカードにし、人が選んだものだけをタスクにする
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Improve = require('../src/improve');
const BoardColumns = require('../renderer/board-columns');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');

function tmpDir(t, prefix = 'wk-improve-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('parseTodos: コメントの TODO / FIXME だけを拾い、文章の「TODO リスト」は数えない', () => {
  const out = [
    'src/a.js:3:  // TODO: 後で直す',
    'src/b.py:10:    # FIXME 壊れやすい',
    'src/c.js:7: * TODO(kazu) まとめる',
    'README.md:5:TODO リストを作ってください',
    "src/d.js:9:  const s = 'TODO を数える';",
    'bad line',
  ].join('\n');
  assert.deepStrictEqual(Improve.parseTodos(out), [
    { file: 'src/a.js', line: 3, text: '// TODO: 後で直す' },
    { file: 'src/b.py', line: 10, text: '# FIXME 壊れやすい' },
    { file: 'src/c.js', line: 7, text: '* TODO(kazu) まとめる' },
  ]);
  assert.strictEqual(Improve.parseTodos(Array.from({ length: 10 }, (_, i) => `a.js:${i + 1}:// TODO ${i}`).join('\n'), 3).length, 3);
});

test('lintScriptOf: lint のスクリプトがなければ・ファイルを書き換えるなら動かさない', () => {
  assert.strictEqual(Improve.lintScriptOf(null).ok, false);
  assert.strictEqual(Improve.lintScriptOf({ scripts: {} }).ok, false);
  assert.strictEqual(Improve.lintScriptOf({ scripts: { lint: 'eslint . --fix' } }).ok, false);
  assert.strictEqual(Improve.lintScriptOf({ scripts: { lint: 'prettier --write .' } }).ok, false);
  assert.deepStrictEqual(Improve.lintScriptOf({ scripts: { lint: 'eslint .' } }), { ok: true, script: 'eslint .' });
});

test('parseOutdated: 最新でないものだけ。壊れた出力は空', () => {
  const json = JSON.stringify({
    electron: { current: '45.2.2', wanted: '45.3.0', latest: '46.0.0', type: 'devDependencies' },
    same: { current: '1.0.0', wanted: '1.0.0', latest: '1.0.0' },
    ws: [{ current: '1.0.0', wanted: '1.0.0', latest: '2.0.0' }],
    missing: { wanted: '1.0.0', latest: '1.0.0' },
  });
  assert.deepStrictEqual(Improve.parseOutdated(json), [
    { name: 'electron', current: '45.2.2', wanted: '45.3.0', latest: '46.0.0', type: 'devDependencies' },
    { name: 'ws', current: '1.0.0', wanted: '1.0.0', latest: '2.0.0', type: '' },
    { name: 'missing', current: '-', wanted: '1.0.0', latest: '1.0.0', type: '' },
  ]);
  assert.deepStrictEqual(Improve.parseOutdated('not json'), []);
  assert.deepStrictEqual(Improve.parseOutdated('[]'), []);
  assert.deepStrictEqual(Improve.parseOutdated(''), []);
});

test('カバレッジ: coverage-summary.json と lcov.info から、低いファイルを低い順に', () => {
  const sum = Improve.parseCoverageSummary(
    {
      total: { lines: { pct: 71.5 } },
      '/r/src/a.js': { lines: { pct: 40 } },
      '/r/src/b.js': { lines: { pct: 95 } },
      'src/c.js': { lines: { pct: 12.5 } },
    },
    '/r',
  );
  assert.deepStrictEqual(sum, { total: 71.5, files: [{ file: 'src/c.js', pct: 12.5 }, { file: path.join('src', 'a.js'), pct: 40 }] });
  const lcov = ['SF:/r/src/a.js', 'LF:10', 'LH:5', 'end_of_record', 'SF:src/b.js', 'LF:10', 'LH:10', 'end_of_record', 'SF:src/c.js', 'LF:0', 'LH:0', 'end_of_record'].join('\n');
  assert.deepStrictEqual(Improve.parseLcov(lcov, '/r'), { total: 75, files: [{ file: path.join('src', 'a.js'), pct: 50 }] });
  assert.strictEqual(Improve.parseLcov('', '/r'), null);
});

test('collectCoverage: レポートがなければ found: false。あればファイルの場所と日時を返す', (t) => {
  const dir = tmpDir(t);
  assert.strictEqual(Improve.collectCoverage(dir).found, false);
  fs.mkdirSync(path.join(dir, 'coverage'));
  fs.writeFileSync(path.join(dir, 'coverage', 'lcov.info'), 'SF:x.js\nLF:4\nLH:1\nend_of_record\n');
  const r = Improve.collectCoverage(dir);
  assert.strictEqual(r.found, true);
  assert.strictEqual(r.file, 'coverage/lcov.info');
  assert.deepStrictEqual(r.files, [{ file: 'x.js', pct: 25 }]);
  assert.ok(r.at > 0);
});

test('collectSignals: 選んだ手がかりだけを集める（コマンドは差し替え）', async (t) => {
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .' } }));
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'git') return { code: 0, stdout: 'a.js:1:// TODO x\n', stderr: '' };
    if (args[0] === 'run') return { code: 1, stdout: 'a.js 1:1 warning no-unused-vars', stderr: '' };
    return { code: 1, stdout: JSON.stringify({ x: { current: '1.0.0', latest: '2.0.0' } }), stderr: '' };
  };
  const sig = await Improve.collectSignals(dir, { run, flaky: [{ name: 'e2e', fails: 2, passes: 3, tasks: 2, extra: 1 }] });
  assert.deepStrictEqual(sig.todos.items, [{ file: 'a.js', line: 1, text: '// TODO x' }]);
  assert.strictEqual(sig.lint.ran, true);
  assert.strictEqual(sig.lint.code, 1);
  assert.match(sig.lint.output, /no-unused-vars/);
  assert.deepStrictEqual(sig.deps.items.map((d) => d.name), ['x']);
  assert.deepStrictEqual(sig.flaky, [{ name: 'e2e', fails: 2, passes: 3, tasks: 2 }]);
  assert.strictEqual(sig.coverage.found, false);
  assert.deepStrictEqual(calls.map((c) => c.split(' ').slice(0, 2).join(' ')), ['git grep', 'npm run', 'npm outdated']);

  calls.length = 0;
  const only = await Improve.collectSignals(dir, { run, sources: ['flaky'] });
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(only.todos, null);
  assert.deepStrictEqual(only.flaky, []);
});

test('buildImprovePrompt: 手がかり・上限・もうあるタスク・見送った提案・追加の指示を入れる', () => {
  const sig = {
    todos: { error: '', items: [{ file: 'a.js', line: 3, text: '// TODO 直す' }] },
    lint: { ran: false, note: 'package.json に lint のスクリプトがありません', output: '' },
    deps: { ran: true, note: '', items: [{ name: 'x', current: '1.0.0', wanted: '1.0.0', latest: '2.0.0', type: '' }] },
    flaky: [{ name: 'e2e', fails: 2, passes: 3, tasks: 2 }],
    coverage: { found: true, file: 'coverage/lcov.info', total: 60, files: [{ file: 'b.js', pct: 10 }] },
  };
  const p = Improve.buildImprovePrompt(sig, { max: 4, existing: ['ログインを直す'], dismissed: ['古い提案'], extra: 'UI は触らない' });
  for (const s of ['提案は 4 件まで', '```improvements', 'a.js:3 // TODO 直す', 'package.json に lint のスクリプトがありません', 'x: 1.0.0 → 2.0.0', 'e2e: 落ちた 2 回・通った 3 回', 'b.js: 10%', '## もうあるタスク\n- ログインを直す', '## 見送った提案\n- 古い提案', '## 追加の指示\nUI は触らない']) {
    assert.ok(p.includes(s), s);
  }
  // 選んでいない手がかりの見出しは出さない
  assert.ok(!Improve.buildImprovePrompt({ todos: null, lint: null, deps: null, flaky: null, coverage: null }).includes('###'));
});

test('parseImprovements: 最後の improvements ブロックを読み、形の合わないもの・重なりを捨てて上限まで', () => {
  const text = [
    '下書き',
    '```improvements',
    '[{"title":"古い","prompt":"x"}]',
    '```',
    '本番',
    '```improvements',
    JSON.stringify([
      { title: ' TODO をまとめて直す ', source: 'todo', reason: '残っている', prompt: 'a.js の TODO を直す' },
      { title: 'TODO をまとめて直す！', source: 'todo', prompt: '重なり' },
      { title: '依存を上げる', source: 'unknown', prompt: 'x を 2 にする' },
      { title: '', prompt: 'タイトルなし' },
      { title: '指示なし', prompt: '' },
      'bad',
      { title: '4件目', source: 'lint', prompt: 'y' },
    ]),
    '```',
  ].join('\n');
  assert.deepStrictEqual(Improve.parseImprovements(text, 2), [
    { title: 'TODO をまとめて直す', prompt: 'a.js の TODO を直す', source: 'todo', reason: '残っている' },
    { title: '依存を上げる', prompt: 'x を 2 にする', source: 'other', reason: '' },
  ]);
  assert.deepStrictEqual(Improve.parseImprovements('```json\n[]\n```'), []);
  assert.strictEqual(Improve.parseImprovements('ブロックなし'), null);
  assert.strictEqual(Improve.parseImprovements('```improvements\n{"a":1}\n```'), null);
});

test('freshProposals・見送りの記録: もうあるタスクと見送ったものは外す（大文字・空白・記号の違いは同じとみなす）', () => {
  const list = [{ title: 'Fix Lint' }, { title: '依存を上げる' }, { title: '新しいもの' }];
  assert.deepStrictEqual(Improve.freshProposals(list, { existing: ['fix  lint!'], dismissed: ['依存を上げる。'] }), [{ title: '新しいもの' }]);
  const m = Improve.cleanDismissed({ '/r': ['a', 'a', '', 3], bad: 'x', '/e': [] });
  assert.deepStrictEqual(m, { '/r': ['a', '3'] });
  Improve.addDismissed(m, '/r', 'b');
  Improve.addDismissed(m, '/r', 'a');
  assert.deepStrictEqual(m['/r'], ['a', '3', 'b']);
});

test('ボードの列: 提案があるときだけ左端に「提案」の列を足し、提案はそこへ。ドラッグでは動かせない', () => {
  const cfg = BoardColumns.defaultConfig();
  const plain = { id: 'a', status: 'todo' };
  const prop = { id: 'b', status: 'todo', proposal: { state: 'pending' } };
  const accepted = { id: 'c', status: 'todo', proposal: { state: 'accepted' } };
  assert.strictEqual(BoardColumns.withProposals(cfg, [plain, accepted]), cfg);
  const withCol = BoardColumns.withProposals(cfg, [plain, prop]);
  assert.deepStrictEqual(withCol.columns.map((c) => c.id), ['proposals', 'todo', 'running', 'review', 'done']);
  assert.strictEqual(withCol.columns[0].stage, 'todo');
  assert.strictEqual(BoardColumns.placeOf(withCol, prop).col, 'proposals');
  assert.strictEqual(BoardColumns.placeOf(withCol, plain).col, 'todo');
  assert.strictEqual(BoardColumns.placeOf(withCol, accepted).col, 'todo');
  assert.strictEqual(BoardColumns.canDrag(prop), false);
  assert.strictEqual(BoardColumns.canDrag(accepted), true);
  // 自分で提案の列を作っていれば、足さずにそちらを使う（Todo の列が左にあっても）
  const own = BoardColumns.cleanConfig({ columns: [{ ...cfg.columns[0] }, { id: 'ideas', name: '案', description: 'AI の案', stage: 'todo', when: { proposal: true } }, ...cfg.columns.slice(1)] });
  assert.strictEqual(BoardColumns.withProposals(own, [prop]), own);
  assert.strictEqual(BoardColumns.placeOf(own, prop).col, 'ideas');
  assert.strictEqual(BoardColumns.placeOf(own, plain).col, 'todo');
  // id が重なるときは別の id にする
  const taken = BoardColumns.cleanConfig({ columns: [{ ...cfg.columns[0], id: 'proposals' }, ...cfg.columns.slice(1)] });
  assert.strictEqual(BoardColumns.withProposals(taken, [prop]).columns[0].id, 'proposals2');
  assert.match(BoardColumns.describeWhen({ proposal: true }), /提案/);
});

// ---------- AgentManager: 提案をカードにする・タスクにする・見送る ----------

function setupAgents(t) {
  const tmp = tmpDir(t, 'wk-improve-agent-');
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo }).toString();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.js'), '// TODO: 引数を確かめる\nmodule.exports = 1;\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, maxParallel: 3, specCheck: false });
  t.after(() => clearTimeout(store.timer));
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  const asked = [];
  let reply = '';
  agents.askOnce = async (agent, cwd, prompt, model, timeout) => {
    asked.push({ agent, cwd, prompt, model, timeout });
    return reply;
  };
  const setReply = (list) => (reply = `見ました。\n\`\`\`improvements\n${JSON.stringify(list)}\n\`\`\``);
  return { repo, store, agents, asked, setReply };
}

test('proposeImprovements: 手がかりを渡して聞き、提案のしるしを付けたカードを Todo に作る（開始はしない）', async (t) => {
  const { repo, store, agents, asked, setReply } = setupAgents(t);
  agents.createTask({ title: 'もうあるタスク', prompt: 'x' });
  setReply([
    { title: 'a.js の TODO を片付ける', source: 'todo', reason: '引数の確かめが抜けている', prompt: 'a.js の TODO を直す。テストを足す' },
    { title: 'もうあるタスク', source: 'other', prompt: '重なり' },
  ]);
  const cards = await agents.proposeImprovements(repo, { sources: ['todo'], max: 3, prompt: '小さく' });
  assert.strictEqual(asked.length, 1);
  assert.strictEqual(asked[0].cwd, repo);
  assert.match(asked[0].prompt, /a\.js:1 \/\/ TODO: 引数を確かめる/);
  assert.match(asked[0].prompt, /- もうあるタスク/);
  assert.match(asked[0].prompt, /## 追加の指示\n小さく/);
  assert.strictEqual(cards.length, 1);
  const c = store.card(cards[0].id);
  assert.strictEqual(c.title, 'a.js の TODO を片付ける');
  assert.strictEqual(c.prompt, 'a.js の TODO を直す。テストを足す');
  assert.strictEqual(c.status, 'todo');
  assert.strictEqual(c.proposal.state, 'pending');
  assert.strictEqual(c.proposal.source, 'todo');
  assert.strictEqual(c.proposal.reason, '引数の確かめが抜けている');
  assert.strictEqual(c.proposal.by, 'claude');
  assert.ok(store.notifications.some((n) => n.kind === 'proposal' && n.cardId === c.id));
  // 選ぶまでは開始できない
  assert.throws(() => agents.start(c.id), /タスクにする/);
  assert.strictEqual(c.status, 'todo');
});

test('acceptProposal / dismissProposal: タスクにしたらしるしは残して開始できる。見送ったらカードを消し、同じ提案はもう出さない', async (t) => {
  const { repo, store, agents, asked, setReply } = setupAgents(t);
  setReply([
    { title: '採用するもの', source: 'lint', prompt: 'lint を直す' },
    { title: '見送るもの', source: 'deps', prompt: '依存を上げる' },
  ]);
  const [keep, drop] = await agents.proposeImprovements(repo, { sources: ['flaky'] });
  agents.acceptProposal(keep.id);
  assert.strictEqual(store.card(keep.id).proposal.state, 'accepted');
  assert.ok(store.card(keep.id).proposal.acceptedAt > 0);
  assert.throws(() => agents.acceptProposal(keep.id), /提案ではありません/);
  await agents.dismissProposal(drop.id);
  assert.strictEqual(store.card(drop.id), undefined);
  assert.deepStrictEqual(store.dismissedProposals(repo), ['見送るもの']);
  // 次の回: 見送ったものと、もうあるタスクは、返事に入っていてもカードにしない
  setReply([
    { title: '見送るもの', source: 'deps', prompt: '依存を上げる' },
    { title: '採用するもの', source: 'lint', prompt: 'lint を直す' },
  ]);
  const again = await agents.proposeImprovements(repo, { sources: ['flaky'] });
  assert.deepStrictEqual(again, []);
  assert.match(asked[1].prompt, /## 見送った提案\n- 見送るもの/);
});

test('proposeImprovements: 返事に提案のブロックがなければエラー', async (t) => {
  const { repo, agents } = setupAgents(t);
  agents.askOnce = async () => 'ブロックなし';
  await assert.rejects(() => agents.proposeImprovements(repo, { sources: ['flaky'] }), /読み取れませんでした/);
});

test('Store: 見送った提案を保存して読み直せる', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'board.json');
  const a = new Store(file);
  a.dismissProposal('/r', 'いらない');
  a.flush();
  const b = new Store(file);
  assert.deepStrictEqual(b.dismissedProposals('/r'), ['いらない']);
  assert.deepStrictEqual(b.dismissedProposals('/x'), []);
});
