// マージの順番待ち（マージキュー）: base に追いつく → テスト（セットアップ・実行のスクリプト）→ マージ を1つずつ
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const { isProxyChannel } = require('../src/remote');

const FAKE = path.join(__dirname, 'fake-claude.js');
const posixOnly = { skip: process.platform === 'win32' };

function setup(settings = {}, opts = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-mq-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const fakeBin = path.join(tmp, 'claude');
  fs.writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, claudePath: fakeBin, maxParallel: 4, specCheck: false, permissionMode: 'bypassPermissions', ...settings });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath, ...opts });
  return { tmp, repo, store, agents, g };
}

async function waitFor(pred, ms = 15000) {
  const t0 = Date.now();
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

// レビュー列まで進めて、worktree にファイルを書いておく
async function reviewCard(ctx, title, files) {
  const c = ctx.agents.createCard({ title, prompt: 'hello', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.status === 'review');
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(card.worktreePath, name), body);
  return card;
}

const logText = (c) => c.logs.map((l) => l.text).join('\n');
const mainFiles = (ctx) => ctx.g('ls-tree', '--name-only', 'main').trim().split('\n');

test('遠隔操作・API からもキューを使える', () => {
  for (const ch of ['card:queueMerge', 'card:unqueueMerge']) assert.ok(isProxyChannel(ch), ch);
  const { API_CHANNELS } = require('../src/api-server');
  assert.ok(API_CHANNELS.has('card:queueMerge'));
});

test('入れた順に、base に追いついてテストしてからマージする', posixOnly, async () => {
  // 実行スクリプトで、前のカードの変更が取り込まれていることを確かめる
  const ctx = setup({ runScript: 'test -f a.txt\necho "$WORKTREE_KANBAN_BRANCH" >> ran.log' });
  const a = await reviewCard(ctx, 'A', { 'a.txt': 'a\n' });
  const b = await reviewCard(ctx, 'B', { 'b.txt': 'b\n' });
  // B の実行スクリプトは a.txt が無いと落ちる。A がマージされたあとに追いつくので通る
  const r1 = await ctx.agents.queueMerge(a.id, { target: 'main' });
  const r2 = await ctx.agents.queueMerge(b.id, { target: 'main' });
  assert.strictEqual(r1.position, 1);
  assert.strictEqual(r2.position, 2);
  await waitFor(() => a.status === 'done' && b.status === 'done');
  assert.deepStrictEqual(a.mergedInto, ['main']);
  assert.deepStrictEqual(b.mergedInto, ['main']);
  assert.ok(!a.mergeQueue && !b.mergeQueue);
  assert.ok(mainFiles(ctx).includes('a.txt') && mainFiles(ctx).includes('b.txt'));
  const subjects = ctx.g('log', '--format=%s', 'main').split('\n');
  assert.ok(subjects.indexOf('Merge agent task: B') < subjects.indexOf('Merge agent task: A'), 'A が先にマージされる');
  assert.match(logText(b), /main の新しいコミット \d+ 件をタスクのブランチに取り込みました/);
  assert.match(logText(b), /実行スクリプトが通りました/);
  assert.match(logText(a), /main の最新はもう取り込まれています/);
});

test('テストが落ちたらキューから外してマージせず、次のカードへ進む', posixOnly, async () => {
  const ctx = setup({ setupScript: 'true', runScript: 'if [ -f bad.txt ]; then echo boom; exit 2; fi' });
  const bad = await reviewCard(ctx, 'Bad', { 'bad.txt': 'x\n' });
  const good = await reviewCard(ctx, 'Good', { 'good.txt': 'x\n' });
  await ctx.agents.queueMerge(bad.id);
  await ctx.agents.queueMerge(good.id);
  await waitFor(() => good.status === 'done');
  assert.strictEqual(bad.status, 'review');
  assert.strictEqual(bad.mergeQueue, null);
  assert.match(bad.mergeQueueError, /実行スクリプトが失敗しました（終了コード 2）/);
  assert.match(bad.mergeQueueError, /boom/);
  assert.ok(!mainFiles(ctx).includes('bad.txt'));
  assert.ok(mainFiles(ctx).includes('good.txt'));
  assert.ok(ctx.store.notifications.some((n) => n.cardId === bad.id && n.kind === 'failed'));
  // 直してから入れ直すと、理由は消える
  fs.unlinkSync(path.join(bad.worktreePath, 'bad.txt'));
  fs.writeFileSync(path.join(bad.worktreePath, 'fixed.txt'), 'ok\n');
  await ctx.agents.queueMerge(bad.id);
  assert.strictEqual(bad.mergeQueueError, null);
  await waitFor(() => bad.status === 'done');
});

test('スクリプトが終了コード 0 でも、テスト結果に落ちたテストがあればマージしない', posixOnly, async () => {
  const ctx = setup({ runScript: 'if [ -f bad.txt ]; then echo "FAILED t::a - x"; echo "=== 1 failed, 3 passed in 0.1s ==="; else echo "=== 4 passed in 0.1s ==="; fi' });
  const bad = await reviewCard(ctx, 'Bad', { 'bad.txt': 'x\n' });
  await ctx.agents.queueMerge(bad.id);
  await waitFor(() => bad.mergeQueueError);
  assert.strictEqual(bad.status, 'review');
  assert.match(bad.mergeQueueError, /テストが 1 件落ちています/);
  assert.match(bad.mergeQueueError, /落ちたテスト: t::a/);
  assert.ok(!mainFiles(ctx).includes('bad.txt'));
  assert.deepStrictEqual([bad.testReport.script.passed, bad.testReport.script.failed], [3, 1]);
});

test('不安定なテストが落ちたら、キューから外す前に1回だけやり直す。結果を記録する', posixOnly, async () => {
  // 1回目は落ち、2回目は通る実行スクリプト（worktree の外に回数を数える）
  const ctx = setup();
  const counter = path.join(ctx.tmp, 'count');
  ctx.store.settings.runScript = `n=$(cat '${counter}' 2>/dev/null || echo 0); n=$((n+1)); echo $n > '${counter}'; [ $n -ge 2 ]`;
  const c = await reviewCard(ctx, 'Flaky', { 'f.txt': 'x\n' });
  // ほかのタスクで、同じコミットのまま落ちたあとに通った記録がある → 不安定
  ctx.store.recordCheck({ repo: ctx.repo, name: 'merge-queue:run', card: 'other', sha: 'x', ok: false, at: Date.now() - 100 });
  ctx.store.recordCheck({ repo: ctx.repo, name: 'merge-queue:run', card: 'other', sha: 'x', ok: true, at: Date.now() - 50 });
  await ctx.agents.queueMerge(c.id, { target: 'main' });
  await waitFor(() => c.status === 'done');
  assert.match(logText(c), /1回だけ自動でやり直します/);
  assert.match(logText(c), /やり直したら通りました/);
  assert.strictEqual(fs.readFileSync(counter, 'utf8').trim(), '2');
  assert.strictEqual(ctx.store.flakyChecks(ctx.repo)[0].tasks, 2);

  // 不安定でないテストは、やり直さずにキューから外す
  fs.writeFileSync(counter, '-5');
  const d = await reviewCard(ctx, 'Stable', { 'g.txt': 'x\n' });
  ctx.store.dismissFlakyCheck(ctx.repo, 'merge-queue:run');
  await ctx.agents.queueMerge(d.id, { target: 'main' });
  await waitFor(() => !d.mergeQueue);
  assert.match(d.mergeQueueError, /実行スクリプトが失敗しました/);
  assert.strictEqual(fs.readFileSync(counter, 'utf8').trim(), '-4');
});

test('追いつくときにコンフリクトしたら、取り込みを戻してコンフリクトとして出す', posixOnly, async () => {
  const ctx = setup();
  const a = await reviewCard(ctx, 'A', { 'README.md': 'from A\n' });
  const b = await reviewCard(ctx, 'B', { 'README.md': 'from B\n' });
  await ctx.agents.queueMerge(a.id);
  await ctx.agents.queueMerge(b.id);
  await waitFor(() => a.status === 'done' && !b.mergeQueue);
  assert.strictEqual(b.status, 'review');
  assert.ok(b.conflict);
  assert.strictEqual(b.conflict.target, 'main');
  assert.deepStrictEqual(b.conflict.files, ['README.md']);
  assert.match(b.mergeQueueError, /コンフリクト/);
  assert.strictEqual(await require('../src/git').mergeInProgress(b.worktreePath), false, '取り込みの途中の状態は戻してある');
  await assert.rejects(ctx.agents.queueMerge(b.id), /コンフリクトを解消してから/);
});

test('待っているあいだは外せる。処理中は追加指示・破棄を受け付けず、外すとテストを止める', posixOnly, async () => {
  const ctx = setup({ runScript: 'touch started\nsleep 30' });
  const a = await reviewCard(ctx, 'A', { 'a.txt': 'a\n' });
  const b = await reviewCard(ctx, 'B', { 'b.txt': 'b\n' });
  await ctx.agents.queueMerge(a.id);
  await ctx.agents.queueMerge(b.id);
  await assert.rejects(ctx.agents.queueMerge(b.id), /もうマージキューに入っています/);
  await waitFor(() => a.mergeQueue && a.mergeQueue.step === 'run' && fs.existsSync(path.join(a.worktreePath, 'started')));
  assert.throws(() => ctx.agents.send(a.id, 'more'), /マージキューで処理しているところです/);
  await assert.rejects(ctx.agents.discard(a.id), /マージキューで処理しているところです/);
  // 待っている B を外す
  await ctx.agents.unqueueMerge(b.id);
  assert.strictEqual(b.mergeQueue, null);
  // 処理中の A を外す: 動いているテストを止める
  const r = await ctx.agents.unqueueMerge(a.id);
  assert.strictEqual(r.stopping, true);
  await waitFor(() => !a.mergeQueue);
  assert.strictEqual(a.status, 'review');
  assert.ok(!mainFiles(ctx).includes('a.txt'));
  assert.ok(!a.mergeQueueError);
});

test('待っているあいだに追加指示を送ると、キューから外れる', posixOnly, async () => {
  const ctx = setup({ runScript: 'sleep 30' });
  const a = await reviewCard(ctx, 'A', { 'a.txt': 'a\n' });
  const b = await reviewCard(ctx, 'B', { 'b.txt': 'b\n' });
  await ctx.agents.queueMerge(a.id);
  await ctx.agents.queueMerge(b.id);
  await waitFor(() => a.mergeQueue && a.mergeQueue.step === 'run');
  ctx.agents.send(b.id, 'もう少し直して');
  assert.strictEqual(b.mergeQueue, null);
  assert.match(logText(b), /追加指示を送ったので、マージキューから外しました/);
  await ctx.agents.unqueueMerge(a.id);
  await waitFor(() => !a.mergeQueue && b.status === 'review');
});

test('アプリを終えたときの途中のものは、次の起動で続きから進める', posixOnly, async () => {
  const ctx = setup();
  const a = await reviewCard(ctx, 'A', { 'a.txt': 'a\n' });
  // 前回の終了で、追いつく途中だったことにする
  a.mergeQueue = { target: 'main', push: false, keep: false, at: Date.now(), state: 'running', step: 'sync' };
  ctx.store.save();
  ctx.store.flush && ctx.store.flush();
  const store2 = new Store(ctx.store.file || path.join(ctx.tmp, 'data', 'board.json'));
  const agents2 = new AgentManager(store2, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(ctx.tmp, 'data', 'mcp2'), nodeBin: process.execPath });
  const a2 = store2.card(a.id);
  await waitFor(() => a2.status === 'done');
  assert.ok(agents2.mergeQueueOf(ctx.repo).length === 0);
  assert.ok(mainFiles(ctx).includes('a.txt'));
});

test('チャット・レビュー前のタスクはキューに入れられない', async () => {
  const ctx = setup();
  const c = ctx.agents.createCard({ title: 'todo', prompt: 'x', repoPath: ctx.repo });
  await assert.rejects(ctx.agents.queueMerge(c.id), /レビュー中のタスクだけ/);
});
