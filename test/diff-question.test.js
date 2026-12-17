// 差分の行への「質問」（renderer/diff-question.js と AgentManager.askDiffQuestion）と、
// ベースブランチを取り込んだあとも PR と同じ差分にする（git.diffBase）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { parseDiff } = require('../renderer/diff-parse');
const DiffQuestion = require('../renderer/diff-question');
const { buildMessage } = require('../renderer/diff-comments');
const git = require('../src/git');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');

const DIFF = [
  'diff --git a/src/a.js b/src/a.js',
  '--- a/src/a.js',
  '+++ b/src/a.js',
  '@@ -1,4 +1,4 @@',
  ' keep',
  '-old line',
  '+new line',
  ' tail',
  ' end',
].join('\n');

test('excerpt: 質問された行のまわりを切り出し、その行に >> を付ける（変更前と変更後を取り違えない）', () => {
  const [f] = parseDiff(DIFF);
  const after = DiffQuestion.excerpt(f, { side: 'new', line: 2 });
  assert.ok(after.startsWith('@@ -1,4 +1,4 @@'));
  assert.ok(after.includes('>>+new line'));
  assert.ok(after.includes('  -old line'));
  const before = DiffQuestion.excerpt(f, { side: 'old', line: 2 });
  assert.ok(before.includes('>>-old line'));
  assert.strictEqual(DiffQuestion.excerpt(f, { side: 'new', line: 99 }), '');
  assert.strictEqual(DiffQuestion.excerpt(f, { side: 'new', line: 1 }, 0).split('\n').length, 2);
});

test('buildQuestionPrompt: ファイルを変えないように頼み、行・まわりの差分・質問・答える言葉を入れる', () => {
  const p = DiffQuestion.buildQuestionPrompt({ title: 'ログインを直す', prompt: '直して', path: 'src/a.js', side: 'old', line: 2, code: 'old line', question: 'なぜ消したの？', excerpt: '>>-old line', language: 'English' });
  assert.match(p, /ファイルは一切変えない/);
  assert.ok(p.includes('src/a.js:2（変更前の行'));
  assert.ok(p.includes('old line'));
  assert.ok(p.includes('>>-old line'));
  assert.ok(p.includes('なぜ消したの？'));
  assert.ok(p.includes('Englishで'));
  assert.ok(p.includes('ログインを直す'));
});

test('cleanAnswer: 前後の空白と、全体を囲むコードブロックを外す', () => {
  assert.strictEqual(DiffQuestion.cleanAnswer('  答え  \n'), '答え');
  assert.strictEqual(DiffQuestion.cleanAnswer('```\n答え\n```'), '答え');
  assert.strictEqual(DiffQuestion.cleanAnswer('`a` と ```b```'), '`a` と ```b```');
  assert.strictEqual(DiffQuestion.cleanAnswer(null), '');
});

test('「直させる」に切り替えたコメントは、前の質問と答えも一緒に送る', () => {
  const q = { question: 'なぜ消したの？', answer: '使っていなかったからです' };
  assert.strictEqual(DiffQuestion.fixDraft(q), 'なぜ消したの？');
  const qa = DiffQuestion.qaContext(q);
  const msg = buildMessage([{ id: 1, path: 'src/a.js', side: 'old', line: 2, code: 'old line', text: '戻して', qa }]);
  assert.ok(msg.includes('戻して'));
  assert.ok(msg.includes('> なぜ消したの？'));
  assert.ok(msg.includes('> 使っていなかったからです'));
  assert.strictEqual(DiffQuestion.qaContext({ question: 'x', answer: '' }), '');
  // 普通のコメントには何も足さない
  assert.ok(!buildMessage([{ id: 1, path: 'a', side: 'new', line: 1, code: 'x', text: 'y' }]).includes('> y'));
});

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-question-'));
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: tmp });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  const c = { id: 'c1', title: 'ログインを直す', prompt: 'ログインを直して', status: 'running', repoPath: tmp, worktreePath: tmp, agent: 'claude', logs: [] };
  store.cards.push(c);
  agents.diff = async () => DIFF;
  return { agents, store, c };
}

const ASK = { path: 'src/a.js', side: 'new', line: 2, code: 'new line', question: 'なぜこうしたの？' };

test('askDiffQuestion: 作業中のタスクにも聞け、答えをカードに入れる（聞いている間は running）', async () => {
  const { agents, c } = setup();
  let asked = '';
  agents.askOnce = async (agent, cwd, prompt) => {
    asked = prompt;
    return '\n古い書き方だったからです\n';
  };
  const { id } = agents.askDiffQuestion('c1', ASK);
  assert.strictEqual(c.diffQuestions.length, 1);
  assert.strictEqual(c.diffQuestions[0].state, 'running');
  await agents.questionJob;
  const q = c.diffQuestions[0];
  assert.strictEqual(q.id, id);
  assert.strictEqual(q.state, 'done');
  assert.strictEqual(q.answer, '古い書き方だったからです');
  assert.strictEqual(q.agent, 'claude');
  assert.ok(asked.includes('>>+new line'));
  assert.ok(asked.includes('なぜこうしたの？'));
  assert.strictEqual(c.status, 'running'); // タスクの状態は変えない
});

test('askDiffQuestion: 答えが空・失敗なら error にする。消した質問には答えを入れない', async () => {
  const { agents, c } = setup();
  agents.askOnce = async () => '   ';
  agents.askDiffQuestion('c1', ASK);
  await agents.questionJob;
  assert.strictEqual(c.diffQuestions[0].state, 'error');
  assert.ok(c.diffQuestions[0].error);

  agents.askOnce = async () => '答え';
  const { id } = agents.askDiffQuestion('c1', ASK);
  assert.deepStrictEqual(agents.deleteDiffQuestion('c1', id), { deleted: true });
  await agents.questionJob;
  assert.ok(!c.diffQuestions.some((x) => x.id === id));
  assert.deepStrictEqual(agents.deleteDiffQuestion('c1', 'none'), { deleted: false });
});

test('askDiffQuestion: 質問や行が無い・チャットのカードでは聞けない', () => {
  const { agents, store } = setup();
  assert.throws(() => agents.askDiffQuestion('c1', { ...ASK, question: '  ' }));
  assert.throws(() => agents.askDiffQuestion('c1', { ...ASK, line: 0 }));
  assert.throws(() => agents.askDiffQuestion('c1', { ...ASK, path: '' }));
  store.cards.push({ id: 'chat', kind: 'chat', title: 'x', repoPath: '/', logs: [] });
  assert.throws(() => agents.askDiffQuestion('chat', ASK));
});

test('答えを待っている途中でアプリを閉じた質問は、画面には止まったものとして渡す', () => {
  const { agents, c } = setup();
  c.diffQuestions = [{ id: 'q1', ...ASK, state: 'running' }];
  const pub = agents.publicCards().find((x) => x.id === 'c1');
  assert.strictEqual(pub.diffQuestions[0].state, 'error');
  assert.strictEqual(c.diffQuestions[0].state, 'running');
});

test('画面: 質問の読み込み・IPC・訳がそろっている', () => {
  const root = path.join(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('<script src="diff-question.js"></script>') > 0);
  assert.ok(html.indexOf('locales/diff-question.js') < html.indexOf('renderer.js'));
  assert.ok(read('preload.js').includes("call('card:askDiff'"));
  assert.ok(read('main.js').includes("handle('card:askDiff'"));
  assert.ok(read('src/remote.js').includes("'card:askDiff'"));
  const I18n = require('../renderer/i18n');
  const src = read('renderer/renderer.js');
  const a = src.indexOf('// ---- 行コメント:');
  const b = src.indexOf('function diffSplitHtml(');
  const keys = [...src.slice(a, b).matchAll(/tr\('((?:\\'|[^'])*)'/g)].map((m) => m[1]);
  const agent = read('src/agent.js');
  const s = agent.indexOf('  askDiffQuestion(id, input = {}) {');
  keys.push(...[...agent.slice(s, agent.indexOf('// 差分の起点にするベースブランチの候補', s)).matchAll(/tr\('((?:\\'|[^'])*)'/g)].map((m) => m[1]));
  keys.push(...[...read('renderer/diff-comments.js').matchAll(/tr\('((?:\\'|[^'])*)'/g)].map((m) => m[1]));
  assert.ok(keys.length >= 20, String(keys.length));
  for (const k of keys) for (const lang of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
});

// ---------- ベースブランチを取り込んだあとの差分 ----------

function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
}

function repoWithBranch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-diffbase-'));
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'base');
  const baseCommit = sh(dir, 'rev-parse', 'HEAD');
  sh(dir, 'checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(dir, 'task.txt'), 'task\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'task');
  // main が進む
  sh(dir, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(dir, 'main.txt'), 'main\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'main');
  sh(dir, 'checkout', '-q', 'task');
  return { dir, baseCommit };
}

const changedFiles = (d) => parseDiff(d).map((f) => f.path).sort();

test('diff: main を逆マージしても、PR と同じくタスクの変更だけを出す（未コミットの変更も入れる）', async () => {
  const { dir, baseCommit } = repoWithBranch();
  sh(dir, 'merge', '-q', '--no-edit', 'main');
  fs.writeFileSync(path.join(dir, 'wip.txt'), 'wip\n');
  assert.deepStrictEqual(changedFiles(await git.diff(dir, baseCommit)), ['main.txt', 'task.txt', 'wip.txt']); // ref を渡さなければ今までどおり
  assert.deepStrictEqual(changedFiles(await git.diff(dir, baseCommit, ['main', 'origin/main'])), ['task.txt', 'wip.txt']);
});

test('diff: main の上に rebase しても、タスクの変更だけを出す', async () => {
  const { dir, baseCommit } = repoWithBranch();
  sh(dir, 'rebase', '-q', 'main');
  assert.deepStrictEqual(changedFiles(await git.diff(dir, baseCommit, ['main'])), ['task.txt']);
});

test('diffBase: 取り込んでいなければベースコミットのまま。マージ済み（ブランチが main に入った）なら使わない', async () => {
  const { dir, baseCommit } = repoWithBranch();
  // main が進んだだけで取り込んでいない: 分かれ目はベースコミット
  assert.strictEqual(await git.diffBase(dir, baseCommit, ['main', 'origin/main', '-x']), baseCommit);
  // タスクのブランチが main にマージされた: main との merge-base は HEAD になるので使わない（差分が空にならない）
  sh(dir, 'checkout', '-q', 'main');
  sh(dir, 'merge', '-q', '--no-edit', 'task');
  sh(dir, 'checkout', '-q', 'task');
  assert.strictEqual(await git.diffBase(dir, baseCommit, ['main']), baseCommit);
});

test('diffBaseRefs: ベースブランチと PR の向き先を、ローカルと origin の両方で使う', () => {
  const { agents } = setup();
  assert.deepStrictEqual(agents.diffBaseRefs({ baseBranch: 'main' }), ['main', 'origin/main']);
  assert.deepStrictEqual(agents.diffBaseRefs({ baseBranch: 'main', prBase: 'develop' }), ['develop', 'origin/develop', 'main', 'origin/main']);
  assert.deepStrictEqual(agents.diffBaseRefs({ baseBranch: '-bad' }), []);
});
