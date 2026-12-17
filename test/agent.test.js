// Electron なしでコア部分（worktree・並列実行・承認・マージ・破棄）を通しで確かめる
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const { PermissionServer } = require('../src/permission-server');

const FAKE = path.join(__dirname, 'fake-claude.js');

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const fakeBin = path.join(tmp, 'claude');
  fs.writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, claudePath: fakeBin, maxParallel: 1, adr: false }); // ADR の下書き（補助の呼び出し）は adr.test.js で確かめる
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  return { tmp, repo, store, agents, g };
}

function waitFor(pred, ms = 10000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const v = pred();
      if (v) {
        clearInterval(iv);
        resolve(v);
      } else if (Date.now() - t0 > ms) {
        clearInterval(iv);
        reject(new Error('timeout'));
      }
    }, 20);
  });
}

test('承認→レビュー→追加指示→マージ、拒否→破棄、同時実行数の制限', async () => {
  const { repo, store, agents, g } = setup();
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);

  try {
    // 1枚目: 許可する
    const a = agents.createCard({ title: 'Add file', prompt: 'ファイルを作って' });
    // 2枚目: 拒否する（maxParallel=1 なので最初は待機）
    const b = agents.createCard({ title: 'Second', prompt: '2つ目' });
    agents.start(a.id);
    agents.start(b.id);
    assert.strictEqual(a.status, 'running');
    assert.strictEqual(b.status, 'queued');

    await waitFor(() => a.permissions.length === 1);
    assert.strictEqual(a.permissions[0].toolName, 'Bash');
    assert.ok(fs.existsSync(a.worktreePath));
    assert.strictEqual(b.status, 'queued', '上限1なので2枚目はまだ待機');
    agents.answerPermission(a.id, a.permissions[0].id, 'allow');

    await waitFor(() => a.status === 'review');
    assert.match(a.sessionId, /^sess-new-/);
    const d = await agents.diff(a.id);
    assert.match(d, /ファイルを作って/);
    assert.ok(a.logs.some((l) => l.kind === 'system' && /コミット/.test(l.text)));

    // 2枚目が自動で動き出し、承認待ちになる → 拒否
    await waitFor(() => b.permissions.length === 1);
    agents.answerPermission(b.id, b.permissions[0].id, 'deny', 'だめ');
    await waitFor(() => b.status === 'review');
    assert.ok(b.logs.some((l) => l.kind === 'tool_error' && /だめ/.test(l.text)));

    // 1枚目に追加指示（--resume）→ 常に許可
    agents.send(a.id, 'もう1つ');
    await waitFor(() => a.permissions.length === 1);
    agents.answerPermission(a.id, a.permissions[0].id, 'always');
    await waitFor(() => a.status === 'review');
    assert.deepStrictEqual(a.alwaysAllow, ['Bash']);
    // 次からは自動で許可される
    agents.send(a.id, '3つ目');
    await waitFor(() => a.status === 'review' && a.logs.some((l) => /自動で許可/.test(l.text)));

    // マージ
    await agents.merge(a.id);
    assert.strictEqual(a.status, 'done');
    assert.strictEqual(a.worktreePath, null);
    const files = fs.readdirSync(repo).filter((f) => f.startsWith('out-'));
    assert.strictEqual(files.length, 3);
    assert.match(g('log', '--oneline').toString(), /Merge agent task: Add file/);
    assert.match(await agents.diff(a.id), /もう1つ/);

    // 2枚目を破棄 → worktree とブランチが消える
    const wt = b.worktreePath;
    const before = store.totalCost(repo);
    assert.ok(before > 0);
    assert.strictEqual(before, store.cards.reduce((s, c) => s + (c.costUsd || 0), 0));
    await agents.discard(b.id);
    // 削除したタスクの分も合計金額に残る
    assert.strictEqual(store.totalCost(repo), before);
    // 週の合計にも、使った金額が日時つきで入っている
    assert.ok(Math.abs(store.weeklyCost(repo).usd - before) < 1e-9);
    assert.ok(!fs.existsSync(wt));
    assert.ok(!g('branch').toString().includes(b.branch));
    assert.strictEqual(store.card(b.id), undefined);
  } finally {
    server.close();
  }
});

test('停止すると保留中の承認は拒否され、レビューに戻る', async () => {
  const { store, agents } = setup();
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);
  try {
    const c = agents.createCard({ title: 'stop me', prompt: 'x' });
    agents.start(c.id);
    await waitFor(() => c.permissions.length === 1);
    agents.stop(c.id);
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.permissions.length, 0);
    assert.strictEqual(agents.pending.size, 0);
    store.flush();
  } finally {
    server.close();
  }
});

test('アプリの終了で中断 → 次の起動で「中断」になり、再開すると続きから動く（待機中だったものも）', async () => {
  const { tmp, store, agents } = setup();
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);
  let server2;
  try {
    const a = agents.createCard({ title: 'running one', prompt: '1つ目' });
    const b = agents.createCard({ title: 'queued one', prompt: '2つ目' });
    agents.start(a.id);
    agents.start(b.id);
    await waitFor(() => a.permissions.length === 1 && a.sessionId);
    assert.deepStrictEqual(agents.activeCount(), { running: 1, queued: 1 });
    await agents.shutdown();
    assert.strictEqual(a.status, 'running', '終了中は状態を変えずに保存する');
    assert.strictEqual(b.status, 'queued', '終了中は待機中のカードを起動しない');
    assert.throws(() => agents.send(a.id, 'x'));

    // 次の起動
    const store2 = new Store(path.join(tmp, 'data', 'board.json'));
    const agents2 = new AgentManager(store2, agents.opts);
    server2 = new PermissionServer((p, s) => agents2.requestPermission(p, s));
    await server2.start();
    agents2.setPermissionEndpoint(server2.port, server2.token);
    const a2 = store2.card(a.id);
    const b2 = store2.card(b.id);
    assert.strictEqual(a2.status, 'failed');
    assert.strictEqual(a2.interrupted.kind, 'running');
    assert.match(a2.error, /再開/);
    assert.strictEqual(b2.status, 'todo');
    assert.strictEqual(b2.interrupted.kind, 'queued');
    assert.strictEqual(agents2.interruptedCards().length, 2);

    assert.strictEqual(agents2.resumeAll(), 2);
    assert.ok(!a2.interrupted && !b2.interrupted);
    await waitFor(() => a2.permissions.length === 1);
    agents2.answerPermission(a2.id, a2.permissions[0].id, 'allow');
    await waitFor(() => a2.status === 'review');
    assert.ok(a2.logs.some((l) => l.kind === 'user' && /再開/.test(l.text)));
    await waitFor(() => b2.permissions.length === 1);
    agents2.answerPermission(b2.id, b2.permissions[0].id, 'allow');
    await waitFor(() => b2.status === 'review');
    assert.match(await agents2.diff(b2.id), /2つ目/);
    assert.throws(() => agents2.resume(b2.id), /中断されていません/);

    // 再開しない: 中断の表示だけ消す
    a2.interrupted = { at: Date.now(), kind: 'running', prompt: 'x' };
    a2.status = 'failed';
    a2.error = agents2.store.card(a2.id).error;
    agents2.dismissInterrupted(a2.id);
    assert.strictEqual(a2.interrupted, null);
    store2.flush();
  } finally {
    server.close();
    server2?.close();
  }
});

test('claude が見つからないとエラー列に入る', async () => {
  const { store, agents } = setup();
  store.settings.claudePath = '/nonexistent/claude';
  const c = agents.createCard({ title: 'x', prompt: 'x' });
  agents.start(c.id);
  await waitFor(() => c.status === 'failed');
  assert.match(c.error, /見つかりません/);
});

test('指定したブランチへマージ（チェックアウトしていないブランチ・続ける・新しいブランチ）', async () => {
  const { repo, store, agents, g } = setup();
  store.settings.permissionMode = 'bypassPermissions'; // 承認なし（MCP なし）で走らせる
  g('branch', 'develop');
  const c = agents.createCard({ title: 'feature', prompt: 'develop向け' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');

  // develop はどこにもチェックアウトしていない → 一時 worktree でマージ。main と作業フォルダは変わらない
  const mainBefore = g('rev-parse', 'main').toString().trim();
  await agents.merge(c.id, { target: 'develop', keep: true });
  assert.strictEqual(c.status, 'review', 'keep なのでレビューに残る');
  assert.ok(fs.existsSync(c.worktreePath));
  assert.strictEqual(g('rev-parse', 'main').toString().trim(), mainBefore);
  assert.match(g('log', '--oneline', 'develop').toString(), /Merge agent task: feature/);
  assert.ok(!g('worktree', 'list').toString().includes('_merge-'), '一時 worktree は消える');
  assert.deepStrictEqual(c.mergedInto, ['develop']);

  // 存在しないブランチはエラー
  await assert.rejects(agents.merge(c.id, { target: 'nope' }), /見つかりません/);

  // チェックアウト中のブランチ（main）に未コミットの変更があるとエラー
  fs.writeFileSync(path.join(repo, 'README.md'), 'dirty\n');
  await assert.rejects(agents.merge(c.id, { target: 'main' }), /未コミット/);
  g('checkout', '--', 'README.md');

  // 新しいブランチを作ってマージ → 完了
  await agents.merge(c.id, { target: 'release/1.0', createNew: true });
  assert.strictEqual(c.status, 'done');
  assert.match(g('log', '--oneline', 'release/1.0').toString(), /Merge agent task: feature/);
  assert.strictEqual(g('rev-parse', 'main').toString().trim(), mainBefore, 'main は触らない');
  assert.deepStrictEqual(c.mergedInto, ['develop', 'release/1.0']);
});

test('設定が PR のとき: origin に push して PR を作り、2回目は既存の PR を更新する', async () => {
  const { tmp, repo, store, agents, g } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  store.settings.integration = 'pr';
  const remote = path.join(tmp, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  g('remote', 'add', 'origin', remote);
  g('push', '-q', 'origin', 'main');

  // 偽の gh: 呼ばれた引数を記録し、pr view は2回目以降だけ OPEN の PR を返す
  const ghLog = path.join(tmp, 'gh.log');
  const ghBin = path.join(tmp, 'gh');
  fs.writeFileSync(
    ghBin,
    `#!/bin/sh\necho "$@" >> "${ghLog}"\nif [ "$1 $2" = "pr view" ]; then\n  if grep -q "^pr create" "${ghLog}"; then echo '{"url":"https://github.com/o/r/pull/7","number":7,"state":"OPEN"}'; exit 0; fi\n  echo 'no pull requests found' >&2; exit 1\nfi\nif [ "$1 $2" = "pr create" ]; then echo 'https://github.com/o/r/pull/7'; exit 0; fi\nexit 1\n`,
    { mode: 0o755 },
  );
  agents.opts.ghPath = ghBin;

  const c = agents.createCard({ title: 'pr task', prompt: 'PR向け' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  const mainBefore = g('rev-parse', 'main').toString().trim();

  const r = await agents.createPullRequest(c.id, { title: 'My PR' });
  assert.deepStrictEqual(r, { url: 'https://github.com/o/r/pull/7', created: true });
  assert.strictEqual(c.prUrl, 'https://github.com/o/r/pull/7');
  assert.strictEqual(c.prBase, 'main');
  assert.strictEqual(c.status, 'review', '既定では続ける');
  assert.strictEqual(g('rev-parse', 'main').toString().trim(), mainBefore, 'main にはマージしない');
  const pushed = execFileSync('git', ['rev-parse', `refs/heads/${c.branch}`], { cwd: remote }).toString().trim();
  assert.strictEqual(pushed, g('rev-parse', c.branch).toString().trim());
  const log = fs.readFileSync(ghLog, 'utf8');
  assert.match(log, new RegExp(`pr create --head ${c.branch} --base main --title My PR`));

  // 2回目: 既存の PR に push するだけ。続けないので完了になる
  const r2 = await agents.createPullRequest(c.id, { keep: false });
  assert.strictEqual(r2.created, false);
  assert.strictEqual((fs.readFileSync(ghLog, 'utf8').match(/^pr create/gm) || []).length, 1);
  assert.strictEqual(c.status, 'done');
  assert.strictEqual(c.worktreePath, null);
  assert.ok(execFileSync('git', ['branch', '--list', c.branch], { cwd: remote }).toString().includes(c.branch), 'origin のブランチは残る');
});

// PR を作ったタスクを用意する（gh は偽物、PR の状態は pullRequestState を差し替える）
async function setupPr(title) {
  const ctx = setup();
  const { tmp, store, agents, g } = ctx;
  store.settings.permissionMode = 'bypassPermissions';
  const remote = path.join(tmp, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  g('remote', 'add', 'origin', remote);
  g('push', '-q', 'origin', 'main');
  const ghBin = path.join(tmp, 'gh');
  fs.writeFileSync(ghBin, `#!/bin/sh\nif [ "$1 $2" = "pr create" ]; then echo 'https://github.com/o/r/pull/9'; exit 0; fi\nexit 1\n`, { mode: 0o755 });
  agents.opts.ghPath = ghBin;
  const c = agents.createCard({ title, prompt: 'PR向け' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  await agents.createPullRequest(c.id);
  let pr = { state: 'OPEN', mergedAt: null, headRefOid: g('rev-parse', c.branch).toString().trim(), baseRefName: 'main' };
  agents.pullRequestState = async () => pr;
  // レビューコメントは、確かめるテストで差し替える（gh を動かさない）
  agents.reviewComments = async () => ({ items: [] });
  return { ...ctx, c, setPr: (p) => (pr = { ...pr, ...p }) };
}

test('PR がマージされたら、タスクを完了にして worktree を片付ける', async () => {
  const { agents, c, setPr, g } = await setupPr('pr merged');
  const wt = c.worktreePath;
  assert.strictEqual(c.prState, 'OPEN');

  assert.strictEqual(await agents.checkPullRequests(), 0, 'まだ開いている');
  assert.strictEqual(c.status, 'review');

  setPr({ state: 'MERGED', mergedAt: '2026-11-04T00:00:00Z' });
  assert.strictEqual(await agents.checkPullRequests(), 1);
  assert.strictEqual(c.status, 'done');
  assert.strictEqual(c.prState, 'MERGED');
  assert.strictEqual(c.prMergedAt, Date.parse('2026-11-04T00:00:00Z'));
  assert.deepStrictEqual(c.mergedInto, ['main']);
  assert.strictEqual(c.worktreePath, null);
  assert.ok(!fs.existsSync(wt));
  assert.strictEqual(g('branch', '--list', c.branch).toString().trim(), '');
  assert.strictEqual(agents.issueStatusKey({ ...c, issue: { number: 1 } }), 'done');
  // 一度マージを見つけたら、もう確かめない
  agents.pullRequestState = async () => assert.fail('呼ばれない');
  assert.strictEqual(await agents.checkPullRequests(), 0);
});

test('PR を作って片付けたタスクも、マージされたら Projects のステータスが Done になる', async () => {
  const { agents, c, setPr } = await setupPr('pr closed card');
  c.issue = { number: 5, title: 'x', url: 'u' };
  const calls = [];
  agents.setIssueProjectStatus = async (_r, n, key) => (calls.push(key), { projects: 1, updated: [], skipped: [] });
  await agents.createPullRequest(c.id, { keep: false });
  assert.strictEqual(c.status, 'done');
  await agents.flushIssueSync();
  assert.strictEqual(calls.at(-1), 'inReview');

  setPr({ state: 'MERGED', mergedAt: '2026-11-04T00:00:00Z' });
  assert.strictEqual(await agents.checkPullRequests(), 1);
  await agents.flushIssueSync();
  assert.strictEqual(calls.at(-1), 'done');
});

test('PR がマージされても、PR にない変更が worktree にあれば消さずに残す', async () => {
  const { agents, c, setPr } = await setupPr('pr dirty');
  fs.writeFileSync(path.join(c.worktreePath, 'extra.txt'), 'まだ PR にない\n');
  setPr({ state: 'MERGED', mergedAt: '2026-11-04T00:00:00Z' });
  assert.strictEqual(await agents.checkPullRequests(), 0);
  assert.strictEqual(c.status, 'review');
  assert.ok(fs.existsSync(path.join(c.worktreePath, 'extra.txt')));
  assert.strictEqual(c.prState, 'MERGED');
  assert.match(agents.logs(c.id).at(-1).text, /未コミットの変更/);
});

test('PR が閉じられたときと、状態を取れないとき', async () => {
  const { agents, c, setPr } = await setupPr('pr closed');
  setPr({ state: 'CLOSED' });
  await agents.checkPullRequests();
  assert.strictEqual(c.prState, 'CLOSED');
  assert.strictEqual(c.status, 'review');
  agents.pullRequestState = async () => {
    throw new Error('network down');
  };
  await agents.checkPullRequests();
  await agents.checkPullRequests();
  assert.strictEqual(agents.logs(c.id).filter((l) => /network down/.test(l.text)).length, 1, '同じエラーは1回だけ');
  assert.strictEqual(c.status, 'review');
});

test('PR がコンフリクトしたら、アプリの中で解消して PR を更新できる', async () => {
  const { agents, c, setPr, g, repo } = await setupPr('pr conflict');
  const git = require('../src/git');
  const commitIn = (dir, file, text, msg) => {
    fs.writeFileSync(path.join(dir, file), text);
    execFileSync('git', ['add', file], { cwd: dir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg], { cwd: dir });
  };
  commitIn(c.worktreePath, 'README.md', 'hello from task\n', 'task');
  await agents.createPullRequest(c.id);
  // PR を作ったあとで、origin の main が進んでコンフリクトする
  commitIn(repo, 'README.md', 'hello from main\n', 'main moved');
  g('push', '-q', 'origin', 'main');

  // GitHub が計算中（UNKNOWN）のあいだは何もしない
  setPr({ mergeable: 'UNKNOWN' });
  await agents.checkPullRequests();
  assert.ok(!c.conflict);

  setPr({ mergeable: 'CONFLICTING' });
  await agents.checkPullRequests();
  assert.ok(c.conflict && c.conflict.pr, 'カードにコンフリクトが出る');
  assert.strictEqual(c.conflict.target, 'main');
  assert.strictEqual(c.prMergeable, 'CONFLICTING');
  assert.strictEqual(c.status, 'review');

  // 閉じても、もう一度出せる。次の確認で何度も出し直さない
  agents.dismissConflict(c.id);
  await agents.checkPullRequests();
  assert.ok(!c.conflict);
  agents.reopenPrConflict(c.id);
  assert.ok(c.conflict.pr);

  // 自分で解消する: origin/main を取り込んだ途中の状態になる
  const res = await agents.resolveConflict(c.id, 'manual');
  assert.ok(res.manual);
  assert.deepStrictEqual(c.conflict.files, ['README.md']);
  assert.match(fs.readFileSync(path.join(c.worktreePath, 'README.md'), 'utf8'), /<<<<<<</);
  // 解消中は、GitHub の状態が変わってもカードのコンフリクトは消さない
  setPr({ mergeable: 'MERGEABLE' });
  await agents.checkPullRequests();
  assert.ok(c.conflict && c.conflict.manual);
  setPr({ mergeable: 'CONFLICTING' });
  await agents.checkPullRequests();

  fs.writeFileSync(path.join(c.worktreePath, 'README.md'), 'hello from task and main\n');
  await agents.completeConflict(c.id);
  assert.ok(!(await git.mergeInProgress(c.worktreePath)));
  assert.ok(c.conflictResolved && c.conflictResolved.pr);
  assert.match(agents.logs(c.id).at(-1).text, /PR を更新/);

  // PR を更新（push）すると、origin のブランチに main の変更が入る
  await agents.createPullRequest(c.id, { base: 'main' });
  assert.strictEqual(c.conflictResolved, null);
  assert.strictEqual(c.prMergeable, null);
  const remoteRepo = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: repo }).toString().trim();
  const rg = (...a) => execFileSync('git', a, { cwd: remoteRepo }).toString();
  assert.strictEqual(rg('show', `${c.branch}:README.md`), 'hello from task and main\n');
  rg('merge-base', '--is-ancestor', 'main', c.branch);

  // コンフリクトがなくなったら、そのまま
  setPr({ mergeable: 'MERGEABLE' });
  await agents.checkPullRequests();
  assert.ok(!c.conflict);
  assert.strictEqual(c.prMergeable, 'MERGEABLE');
});

test('CI の結果をまとめる: 失敗・実行中・取り消し・実行し直し', () => {
  const { summarizeChecks } = require('../src/gh');
  const run = (name, conclusion, status = 'COMPLETED', extra = {}) => ({ __typename: 'CheckRun', name, workflowName: 'Test', status, conclusion, detailsUrl: `https://x/${name}`, ...extra });
  assert.strictEqual(summarizeChecks(undefined), null);
  assert.strictEqual(summarizeChecks([], 'a').state, 'NONE');
  assert.strictEqual(summarizeChecks([run('a', 'SUCCESS'), run('b', 'SKIPPED')]).state, 'SUCCESS');
  assert.strictEqual(summarizeChecks([run('a', 'SUCCESS'), run('b', '', 'IN_PROGRESS')]).state, 'PENDING');
  assert.strictEqual(summarizeChecks([run('a', 'CANCELLED')]).state, 'ATTENTION');
  const mixed = summarizeChecks([run('a', 'FAILURE'), run('b', '', 'QUEUED'), { __typename: 'StatusContext', context: 'ext', state: 'ERROR', targetUrl: 'https://y' }], 'abc');
  assert.strictEqual(mixed.state, 'FAILURE');
  assert.strictEqual(mixed.pending, 1);
  assert.strictEqual(mixed.sha, 'abc');
  assert.deepStrictEqual(mixed.failed, [{ name: 'Test / a', url: 'https://x/a' }, { name: 'ext', url: 'https://y' }]);
  // 実行し直して通ったチェックは、古い失敗を数えない
  const rerun = [run('a', 'FAILURE', 'COMPLETED', { startedAt: '2026-01-01T00:00:00Z' }), run('a', 'SUCCESS', 'COMPLETED', { startedAt: '2026-01-01T01:00:00Z' })];
  assert.strictEqual(summarizeChecks(rerun).state, 'SUCCESS');
});

test('CI が失敗したら、エージェントが直して push し、通ったら回数を数え直す', async () => {
  const { agents, store, c, setPr } = await setupPr('ci fix');
  const commitIn = (file, text) => {
    fs.writeFileSync(path.join(c.worktreePath, file), text);
    execFileSync('git', ['add', file], { cwd: c.worktreePath });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'task'], { cwd: c.worktreePath });
  };
  commitIn('README.md', 'hello from task\n');
  await agents.createPullRequest(c.id);
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: c.worktreePath }).toString().trim();
  const failed = (sha, pending = 0) => ({ state: 'FAILURE', sha, total: 1 + pending, passed: 0, pending, failed: [{ name: 'Test / test', url: 'https://github.com/o/r/actions/runs/1' }] });

  // まだ動いているチェックがあるうちは待つ
  setPr({ headRefOid: head(), checks: failed(head(), 1) });
  await agents.checkPullRequests();
  assert.strictEqual(c.prChecks.state, 'FAILURE');
  assert.strictEqual(c.status, 'review');

  // 手元に PR に入っていない変更があるときは、勝手に直さず知らせる
  const sha = head();
  fs.writeFileSync(path.join(c.worktreePath, 'README.md'), 'wip\n');
  setPr({ headRefOid: sha, checks: failed(sha) });
  await agents.checkPullRequests();
  assert.strictEqual(c.status, 'review');
  assert.strictEqual(c.ciFix.attempts, 0);
  assert.match(agents.logs(c.id).at(-1).text, /CI が失敗しました/);
  execFileSync('git', ['checkout', 'README.md'], { cwd: c.worktreePath });

  // 同じコミットで2度は扱わない
  await agents.checkPullRequests();
  assert.strictEqual(c.status, 'review');
  // CI の結果はテスト結果にも載る
  assert.deepStrictEqual([c.testReport.ci.passed, c.testReport.ci.failed, c.testReport.ci.failedTests], [0, 1, ['Test / test']]);

  // 手で頼むと、失敗したチェックを渡して動かし、終わったら push する
  agents.fixCi(c.id);
  assert.match(agents.logs(c.id).at(-1).text, /Test \/ test/);
  await waitFor(() => c.status === 'review' && !c.ciFix.running);
  await waitFor(() => /CI の修正を push しました/.test(agents.logs(c.id).map((l) => l.text).join('\n')));
  assert.strictEqual(c.ciFix.attempts, 1);
  assert.strictEqual(c.prChecks, null);
  const remoteRepo = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: c.worktreePath }).toString().trim();
  assert.strictEqual(execFileSync('git', ['rev-parse', c.branch], { cwd: remoteRepo }).toString().trim(), head());
  assert.notStrictEqual(head(), sha);

  // 新しいコミットでまた失敗すると、自動で直す（設定で切れる）
  commitIn('a.txt', '1');
  store.settings.ciAutoFix = false;
  setPr({ headRefOid: head(), checks: failed(head()) });
  await agents.checkPullRequests();
  assert.strictEqual(c.status, 'review');
  store.settings.ciAutoFix = true;
  commitIn('b.txt', '2');
  setPr({ headRefOid: head(), checks: failed(head()) });
  await agents.checkPullRequests();
  assert.ok(['queued', 'running', 'review'].includes(c.status));
  assert.strictEqual(c.ciFix.attempts, 2);
  await waitFor(() => c.status === 'review' && !c.ciFix.running);

  // 上限に達したら、もう自動では直さない
  c.ciFix.attempts = 3;
  commitIn('c.txt', '3');
  setPr({ headRefOid: head(), checks: failed(head()) });
  await agents.checkPullRequests();
  assert.strictEqual(c.status, 'review');
  assert.match(agents.logs(c.id).at(-1).text, /3 回試しましたが/);

  // 通ったら数え直す
  setPr({ headRefOid: head(), checks: { state: 'SUCCESS', sha: head(), total: 1, passed: 1, pending: 0, failed: [] } });
  await agents.checkPullRequests();
  assert.strictEqual(c.ciFix, null);
  assert.throws(() => agents.fixCi(c.id), /CI は失敗していません/);
});

test('不安定なテスト: 記録して見分け、不安定なものだけが落ちたら、直させる前に1回だけやり直す', async () => {
  const { agents, store, c, setPr } = await setupPr('flaky');
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: c.worktreePath }).toString().trim();
  const logText = () => agents.logs(c.id).map((l) => l.text).join('\n');
  const sha = head();
  const name = 'Test / e2e';
  const failed = (s) => ({ state: 'FAILURE', sha: s, total: 2, passed: 1, pending: 0, failed: [{ name, url: 'https://github.com/o/r/actions/runs/7/job/1' }], ok: ['Test / unit'] });
  const reruns = [];
  agents.rerunChecks = async (card, checks) => {
    reruns.push(checks.map((x) => x.name));
    return { rerun: 1, skipped: [] };
  };

  // ほかのタスクで、同じコミットのまま落ちたあとに通った記録がある → 不安定
  store.recordCheck({ repo: c.repoPath, name, card: 'other', sha: 'x1', ok: false, at: Date.now() - 1000 });
  store.recordCheck({ repo: c.repoPath, name, card: 'other', sha: 'x1', ok: true, at: Date.now() - 500 });
  assert.strictEqual(store.isFlakyCheck(c.repoPath, name), true);
  assert.deepStrictEqual(store.flakyChecks(c.repoPath).map((x) => x.name), [name]);

  // 落ちたのが不安定なテストだけなら、エージェントに直させずにやり直す
  setPr({ headRefOid: sha, checks: failed(sha) });
  await agents.checkPullRequests();
  assert.deepStrictEqual(reruns, [[name]]);
  assert.strictEqual(c.status, 'review');
  assert.ok(!c.ciFix);
  assert.match(logText(), /1回だけ自動でやり直します/);

  // やり直しが動き出す前に、前の失敗が見えても待つ
  await agents.checkPullRequests();
  assert.strictEqual(reruns.length, 1);
  assert.ok(!c.ciFix);

  // 動き出して通ったら、通ったと記録する
  setPr({ headRefOid: sha, checks: { state: 'PENDING', sha, total: 2, passed: 1, pending: 1, failed: [], ok: ['Test / unit'] } });
  await agents.checkPullRequests();
  setPr({ headRefOid: sha, checks: { state: 'SUCCESS', sha, total: 2, passed: 2, pending: 0, failed: [], ok: ['Test / unit', name] } });
  await agents.checkPullRequests();
  assert.match(logText(), /やり直したら CI が通りました/);
  assert.strictEqual(c.flakyRetry, null);
  assert.strictEqual(store.flakyChecks(c.repoPath)[0].tasks, 2);

  // 新しいコミット: やり直しても落ちたら、そこでエージェントに直してもらう（不安定なテストだと伝える）
  fs.writeFileSync(path.join(c.worktreePath, 'f.txt'), '1');
  execFileSync('git', ['add', 'f.txt'], { cwd: c.worktreePath });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'f'], { cwd: c.worktreePath });
  const sha2 = head();
  setPr({ headRefOid: sha2, checks: failed(sha2) });
  await agents.checkPullRequests();
  assert.strictEqual(reruns.length, 2);
  setPr({ headRefOid: sha2, checks: { state: 'PENDING', sha: sha2, total: 2, passed: 1, pending: 1, failed: [], ok: [] } });
  await agents.checkPullRequests();
  setPr({ headRefOid: sha2, checks: failed(sha2) });
  await agents.checkPullRequests();
  assert.strictEqual(reruns.length, 2, 'やり直しは同じコミットで1回だけ');
  assert.match(logText(), /やり直しても CI が落ちました/);
  assert.strictEqual(c.ciFix.attempts, 1);
  assert.match(logText(), /不安定なテスト: このタスクと関係なく/);
  await waitFor(() => c.status === 'review' && !c.ciFix.running);

  // 一覧から外すと、それまでの記録は数えない
  store.dismissFlakyCheck(c.repoPath, name);
  assert.deepStrictEqual(store.flakyChecks(c.repoPath), []);
});

test('不安定なテスト: 不安定でないチェックも落ちたときは、やり直さずに直してもらう。やり直せないときも直してもらう', async () => {
  const { agents, store, c, setPr } = await setupPr('flaky mixed');
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: c.worktreePath }).toString().trim();
  const sha = head();
  store.recordCheck({ repo: c.repoPath, name: 'flaky', card: 'o', sha: 'a', ok: false, at: Date.now() - 10 });
  store.recordCheck({ repo: c.repoPath, name: 'flaky', card: 'o', sha: 'a', ok: true, at: Date.now() - 5 });
  let reruns = 0;
  agents.rerunChecks = async () => {
    reruns++;
    throw new Error('no');
  };
  setPr({ headRefOid: sha, checks: { state: 'FAILURE', sha, total: 2, passed: 0, pending: 0, failed: [{ name: 'flaky', url: null }, { name: 'real', url: null }], ok: [] } });
  await agents.checkPullRequests();
  assert.strictEqual(reruns, 0);
  assert.strictEqual(c.ciFix.attempts, 1);
  await waitFor(() => c.status === 'review' && !c.ciFix.running);

  const card2 = agents.createCard({ title: 'x', prompt: 'x' });
  const r = await agents.runTestWithFlakyRetry(card2, { name: 'flaky', sha: 's', runTest: async () => (reruns++ === 0 ? false : true) });
  assert.deepStrictEqual(r, { ok: true, retried: true, flaky: true });
  const r2 = await agents.runTestWithFlakyRetry(card2, { name: 'stable', sha: 's', runTest: async () => false });
  assert.deepStrictEqual(r2, { ok: false, retried: false, flaky: false });
});

test('PR のレビューコメント: カードに載せ、直してもらって push し、返信して解決する。自動は設定で、続けて 3 回まで', async () => {
  const { agents, store, c, setPr } = await setupPr('review fix');
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: c.worktreePath }).toString().trim();
  const logText = () => agents.logs(c.id).map((l) => l.text).join('\n');
  const thread = (id, last = 'x1') => ({ key: `t:${id}:${last}`, kind: 'thread', id, author: 'alice', url: `https://github.com/o/r/pull/9#${id}`, path: 'README.md', line: 1, outdated: false, at: '2026-11-01T00:00:00Z', comments: [{ author: 'alice', body: 'ここを直して' }] });
  const comment = { key: 'c:C1', kind: 'comment', id: 'C1', author: 'coderabbitai[bot]', url: 'https://github.com/o/r/pull/9#c1', path: null, line: null, outdated: false, at: '2026-11-01T00:00:00Z', comments: [{ author: 'coderabbitai[bot]', body: '名前を変えてください' }] };
  let items = [];
  const replies = [];
  agents.reviewComments = async () => ({ items });
  agents.replyReviewComments = async (_c, payload) => {
    replies.push(payload);
    return { replied: payload.threads.length, resolved: payload.threads.length, commented: !!payload.comment, errors: [] };
  };
  agents.opts.reviewSettleMs = 0;
  setPr({ headRefOid: head() });

  // 付いたらカードに載せて知らせる。自動は最初は切っている
  assert.strictEqual(store.repoSettings(c.repoPath).reviewAutoFix, false);
  items = [thread('T1'), comment];
  await agents.checkPullRequests();
  assert.deepStrictEqual(c.prReview.items.map((i) => i.key), ['t:T1:x1', 'c:C1']);
  assert.strictEqual(c.status, 'review');
  assert.match(logText(), /PR にレビューコメントが 2 件付きました（alice, coderabbitai\[bot\]）/);
  await agents.checkPullRequests();
  assert.strictEqual(agents.logs(c.id).filter((l) => /レビューコメントが 2 件/.test(l.text)).length, 1, '同じコメントで何度も知らせない');

  // 「直してもらう」: コメントを渡して動かし、終わったら push して返信・解決する
  const before = head();
  await agents.fixReviewComments(c.id);
  assert.match(logText(), /## 1\. 行コメント `README\.md:1`（alice）/);
  assert.match(logText(), /> 名前を変えてください/);
  await waitFor(() => replies.length === 1);
  assert.notStrictEqual(head(), before);
  const remoteRepo = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: c.worktreePath }).toString().trim();
  assert.strictEqual(execFileSync('git', ['rev-parse', c.branch], { cwd: remoteRepo }).toString().trim(), head());
  assert.deepStrictEqual(replies[0].threads.map((t) => t.id), ['T1']);
  assert.match(replies[0].threads[0].body, new RegExp(head().slice(0, 7)));
  assert.match(replies[0].comment, /coderabbitai\[bot\]/);
  assert.strictEqual(c.prReview, null);
  assert.match(logText(), /レビューのスレッドに返信して、1\/1 件を解決しました/);

  // 扱ったコメントは、まだ GitHub に残っていても取り込まない
  await agents.checkPullRequests();
  assert.strictEqual(c.prReview, null);
  await assert.rejects(agents.fixReviewComments(c.id), /直していないレビューコメントはありません/);

  // 自動にすると、新しいコメントが付いたら直す
  store.setRepoSettings(c.repoPath, { reviewAutoFix: true });
  setPr({ headRefOid: head() });
  items = [thread('T1', 'x2')];
  await agents.checkPullRequests();
  assert.ok(['queued', 'running'].includes(c.status));
  assert.strictEqual(c.reviewFix.attempts, 1);
  await waitFor(() => replies.length === 2);

  // 上限に達したら、もう自動では直さず知らせる。手で頼むと数え直す
  c.reviewFix.attempts = 3;
  setPr({ headRefOid: head() });
  items = [thread('T2')];
  await agents.checkPullRequests();
  assert.strictEqual(c.status, 'review');
  assert.match(agents.logs(c.id).at(-1).text, /続けて 3 回行ったので/);
  await agents.fixReviewComments(c.id);
  assert.strictEqual(c.reviewFix.attempts, 0);
  await waitFor(() => replies.length === 3);
});

test('PR がコンフリクトしたら、Claude に解消してもらえる', async () => {
  const { agents, c, setPr, g, repo } = await setupPr('pr conflict agent');
  const commitIn = (dir, file, text, msg) => {
    fs.writeFileSync(path.join(dir, file), text);
    execFileSync('git', ['add', file], { cwd: dir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg], { cwd: dir });
  };
  commitIn(c.worktreePath, 'README.md', 'hello from task\n', 'task');
  await agents.createPullRequest(c.id);
  commitIn(repo, 'README.md', 'hello from main\n', 'main moved');
  g('push', '-q', 'origin', 'main');
  // ローカルの main は origin より古くても、origin/main を取り込む
  g('reset', '-q', '--hard', 'HEAD~1');

  setPr({ mergeable: 'CONFLICTING' });
  await agents.checkPullRequests();
  await agents.resolveConflict(c.id, 'agent');
  await waitFor(() => c.status === 'review' && c.conflictResolved);
  assert.ok(c.conflictResolved.pr);
  const merged = fs.readFileSync(path.join(c.worktreePath, 'README.md'), 'utf8');
  assert.match(merged, /hello from task/);
  assert.match(merged, /hello from main/);
});

test('PR: origin がないとエラー', async () => {
  const { store, agents } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  const c = agents.createCard({ title: 'x', prompt: 'x' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  await assert.rejects(agents.createPullRequest(c.id), /origin/);
});

test('btw: 実行中のエージェントにメッセージを送ると、今の作業に反映される', async () => {
  const { store, agents } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  store.settings.maxParallel = 1;
  process.env.FAKE_SLEEP = '800';
  try {
    const a = agents.createCard({ title: 'btw-a', prompt: '作業A' });
    const b = agents.createCard({ title: 'btw-b', prompt: '作業B' });
    assert.throws(() => agents.btw(a.id, 'まだ'), /実行中だけ/);
    agents.start(a.id);
    agents.start(b.id); // 上限1なので待機
    await waitFor(() => a.sessionId); // 実行中
    agents.btw(a.id, 'テストも書いて');
    assert.strictEqual(a.btw[0].state, 'sent');
    agents.btw(b.id, '待機中の追加'); // 待機中 → 開始時の指示に付け足す
    assert.strictEqual(b.btw[0].state, 'queued');

    await waitFor(() => a.status === 'review');
    assert.strictEqual(a.btw[0].state, 'delivered');
    assert.match(a.lastMessage, /btw: （作業中のユーザーからの追加メッセージ）\nテストも書いて/);
    const d = await agents.diff(a.id);
    assert.match(d, /テストも書いて/, '作業内容（ファイル）にも反映');
    assert.throws(() => agents.btw(a.id, 'もう終わった'), /追加指示/);

    await waitFor(() => b.status === 'review');
    assert.strictEqual(b.btw[0].state, 'delivered');
    assert.match(await agents.diff(b.id), /待機中の追加/);
  } finally {
    delete process.env.FAKE_SLEEP;
  }
});

test('バックグラウンドの作業を待っているあいだも、追加の指示を送れる', async () => {
  const { store, agents } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  process.env.FAKE_BG_MS = '2500';
  try {
    const c = agents.createCard({ title: 'bg', prompt: '裏で待つ [bg]' });
    agents.start(c.id);
    // ターンは終わったが、バックグラウンドの作業が残っているので実行中のまま待つ
    await waitFor(() => c.bgWaiting);
    assert.strictEqual(c.status, 'running');
    assert.deepStrictEqual(c.bgTasks.map((t) => t.description), ['Sleep then echo']);
    // 経過時間を出すために、作業ごとに見つけた時刻を持つ
    assert.ok(c.bgTasks[0].startedAt > 0 && c.bgTasks[0].startedAt <= Date.now());
    assert.strictEqual(c.bgTasks[0].type, 'local_bash');
    // 待っているあいだに送った指示は、次のメッセージとしてすぐ渡す
    agents.send(c.id, '待っているあいだの指示', null);
    assert.strictEqual(c.bgWaiting, false);
    await waitFor(() => /done \(allow\)/.test(c.lastMessage || ''));
    assert.strictEqual(c.status, 'running', '作業はまだ残っている');
    assert.match(await agents.diff(c.id), /待っているあいだの指示/);
    // 作業が終わると知らせを受けて続きを進め、そのあとで終わる
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.lastMessage, 'bg finished');
    assert.strictEqual(c.bgWaiting, false);
    assert.deepStrictEqual(c.bgTasks, []);
  } finally {
    delete process.env.FAKE_BG_MS;
  }
});

test('バックグラウンドの作業がなければ、ターンを終えたらそのまま終わる', async () => {
  const { store, agents } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  const c = agents.createCard({ title: 'nobg', prompt: 'ふつう' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  assert.ok(!c.bgWaiting);
  assert.throws(() => agents.send(c.id, ''), /追加指示を入力/);
});

test('会話（セッション）: 既存の会話を引き継ぐ・新しい会話にする・カードの会話に戻る', async () => {
  const { store, agents } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  const c = agents.createCard({ title: 'sess', prompt: '続きから', session: { mode: 'resume', id: 'ext-1', title: 'ターミナルでの会話' } });
  assert.strictEqual(c.sessionId, 'ext-1');
  assert.strictEqual(c.forkNext, true);
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  // 元の会話はフォークされ、新しい ID の会話になる
  assert.strictEqual(c.sessionId, 'fork-of-ext-1');
  assert.strictEqual(c.forkNext, false);
  assert.deepStrictEqual(c.sessions.map((x) => [x.id, x.origin]), [['ext-1', 'imported'], ['fork-of-ext-1', 'task']]);
  assert.strictEqual(c.sessions[0].forkedTo, 'fork-of-ext-1');

  // 新しい会話に切り替えて追加指示
  agents.setSession(c.id, { mode: 'new' });
  assert.strictEqual(c.sessionId, null);
  agents.send(c.id, '新しい会話で');
  await waitFor(() => c.status === 'review' && c.sessionId);
  const fresh = c.sessionId;
  assert.match(fresh, /^sess-new-/);
  assert.strictEqual(c.sessions.length, 3);

  // カードの最初の会話に戻る（自分の会話なのでフォークしない）
  agents.setSession(c.id, { mode: 'resume', id: 'fork-of-ext-1' });
  assert.strictEqual(c.forkNext, false);
  agents.send(c.id, '最初の会話に戻って');
  await waitFor(() => c.status === 'review' && c.logs.some((l) => l.kind === 'user' && l.text === '最初の会話に戻って') && c.sessionId === 'fork-of-ext-1');
  assert.strictEqual(c.sessions.length, 3, '同じ会話は増えない');

  // 実行中は切り替えられない
  process.env.FAKE_SLEEP = '600';
  try {
    agents.send(c.id, 'もう一度');
    await waitFor(() => c.status === 'running');
    assert.throws(() => agents.setSession(c.id, { mode: 'new' }), /切り替えられません/);
    await waitFor(() => c.status === 'review');
  } finally {
    delete process.env.FAKE_SLEEP;
  }
});

test('過去の会話の一覧（このリポジトリの会話を見分ける）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-sess-'));
  const proj = path.join(tmp, 'projects');
  const repo = path.join(tmp, 'my-app');
  const w = (dir, id, lines) => {
    fs.mkdirSync(path.join(proj, dir), { recursive: true });
    fs.writeFileSync(path.join(proj, dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  };
  w('a', 'aaa', [{ type: 'user', cwd: repo, message: { role: 'user', content: '<command-name>/clear</command-name>' } }, { type: 'user', cwd: repo, message: { role: 'user', content: 'ログイン画面を直して' } }]);
  w('b', 'bbb', [{ type: 'user', cwd: `${repo}.worktrees/x1`, message: { role: 'user', content: [{ type: 'text', text: 'タスクの会話' }] } }]);
  w('c', 'ccc', [{ type: 'user', cwd: path.join(tmp, 'other'), message: { role: 'user', content: 'ほかのプロジェクト' } }]);
  w('d', 'ddd', [{ type: 'summary', summary: '要約つき' }, { type: 'user', cwd: repo, message: { role: 'user', content: 'x' } }]);
  w('e', 'eee', [{ type: 'attachment' }]); // 中身なし → 出さない
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = tmp;
  try {
    const { listSessions } = require('../src/sessions');
    const list = listSessions(repo);
    const byId = Object.fromEntries(list.map((s) => [s.id, s]));
    assert.deepStrictEqual(Object.keys(byId).sort(), ['aaa', 'bbb', 'ccc', 'ddd']);
    assert.strictEqual(byId.aaa.title, 'ログイン画面を直して');
    assert.strictEqual(byId.ddd.title, '要約つき');
    assert.strictEqual(byId.aaa.related, true);
    assert.strictEqual(byId.bbb.related, true, 'タスク用 worktree の会話も関係あり');
    assert.strictEqual(byId.ccc.related, false);
  } finally {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old;
  }
});

// CLAUDE_CONFIG_DIR を一時フォルダにして、会話のファイルを置く
function fakeClaudeConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-cfg-'));
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  const put = (proj, id, cwd) => {
    const pd = path.join(dir, 'projects', proj);
    fs.mkdirSync(path.join(pd, id, 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(pd, `${id}.jsonl`), JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: `会話 ${id}` } }) + '\n');
    return path.join(pd, `${id}.jsonl`);
  };
  const restore = () => {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old;
  };
  return { dir, put, restore };
}

test('会話を消す: jsonl と付属フォルダを消し、おかしな ID は無視する', () => {
  const cfg = fakeClaudeConfig();
  try {
    const f1 = cfg.put('p1', 'aaa', '/x');
    const f2 = cfg.put('p2', 'bbb', '/y');
    const { deleteSessions } = require('../src/sessions');
    assert.deepStrictEqual(deleteSessions(['aaa', '../p2/bbb', 'nope']), ['aaa']);
    assert.ok(!fs.existsSync(f1));
    assert.ok(!fs.existsSync(path.join(path.dirname(f1), 'aaa')), '付属フォルダも消える');
    assert.ok(fs.existsSync(f2));
  } finally {
    cfg.restore();
  }
});

test('会話を消す: タスクとは別に消せる。実行中のカードの会話は消さず、使っていたカードは新しい会話に戻る', async () => {
  const { store, agents, repo } = setup();
  const cfg = fakeClaudeConfig();
  try {
    store.settings.permissionMode = 'bypassPermissions';
    const c = agents.createCard({ title: 'a', prompt: 'x' });
    agents.start(c.id);
    await waitFor(() => c.status === 'review' && c.sessionId);
    const sid = c.sessionId;
    const f = cfg.put('p', sid, repo);
    const other = cfg.put('p', 'free-1', repo);
    assert.deepStrictEqual(agents.sessionUsage().get(sid).map((u) => u.id), [c.id]);

    process.env.FAKE_SLEEP = '600';
    try {
      agents.send(c.id, 'もう一度');
      await waitFor(() => c.status === 'running');
      const r = await agents.deleteSessions([c.sessionId, 'free-1']);
      assert.deepStrictEqual(r, { removed: ['free-1'], skipped: [c.sessionId] });
      assert.ok(fs.existsSync(f));
      assert.ok(!fs.existsSync(other));
      await waitFor(() => c.status === 'review');
    } finally {
      delete process.env.FAKE_SLEEP;
    }
    const now = c.sessionId;
    cfg.put('p', now, repo);
    const r = await agents.deleteSessions([now]);
    assert.deepStrictEqual(r.removed, [now]);
    assert.strictEqual(c.sessionId, null, '次は新しい会話で始める');
    assert.ok(!c.sessions.some((x) => x.id === now));
    await assert.rejects(agents.deleteSessions([]), /選んでください/);
  } finally {
    cfg.restore();
  }
});

test('マージしたら、タスクの会話を消す（引き継いだ元の会話は残す・設定でオフにできる）', async () => {
  const { store, agents, repo } = setup();
  const cfg = fakeClaudeConfig();
  try {
    store.settings.permissionMode = 'bypassPermissions';
    const ext = cfg.put('p', 'ext-1', repo);
    const c = agents.createCard({ title: 'm', prompt: 'x', session: { mode: 'resume', id: 'ext-1', title: 'ターミナル' } });
    agents.start(c.id);
    await waitFor(() => c.status === 'review' && c.sessionId === 'fork-of-ext-1');
    const task = cfg.put('p', 'fork-of-ext-1', `${repo}.worktrees/x`);
    await agents.merge(c.id);
    assert.strictEqual(c.status, 'done');
    assert.ok(!fs.existsSync(task), 'タスクの会話は消える');
    assert.ok(fs.existsSync(ext), '引き継いだ元の会話は残る');
    assert.strictEqual(c.sessionId, null);
    assert.ok(c.logs.some((l) => /会話（1 件）を消しました/.test(l.text)));

    // 設定でオフ
    store.settings.deleteSessionsOnMerge = false;
    const d = agents.createCard({ title: 'k', prompt: 'y' });
    agents.start(d.id);
    await waitFor(() => d.status === 'review' && d.sessionId);
    const kept = cfg.put('p', d.sessionId, `${repo}.worktrees/y`);
    await agents.merge(d.id);
    assert.strictEqual(d.status, 'done');
    assert.ok(fs.existsSync(kept));
  } finally {
    cfg.restore();
  }
});

test('スキルを付けて実行する（最初の指示と追加指示）', async () => {
  const { store, agents } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  const c = agents.createCard({ title: 'skill', prompt: 'READMEを整える', skill: '/docs-writer' });
  assert.strictEqual(c.skill, 'docs-writer');
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  // claude には「/スキル名 指示」の形で渡る（仕様の確認の指示はスキル名のあとに付く）
  const first = await agents.diff(c.id);
  assert.match(first, /\+\/docs-writer # 開発を始める前に/);
  assert.match(first, /## タスク\n\+\n\+READMEを整える/);
  assert.strictEqual(c.logs.find((l) => l.kind === 'user').skill, 'docs-writer');
  // 追加指示は、そのときに選んだスキルで
  agents.send(c.id, 'テストも', 'test-writer');
  await waitFor(() => c.status === 'review' && c.logs.filter((l) => l.kind === 'user').length === 2);
  await waitFor(() => c.status === 'review');
  assert.match(await agents.diff(c.id), /\+\/test-writer テストも/);
  agents.send(c.id, 'スキルなしで');
  await waitFor(() => c.status === 'review' && c.logs.filter((l) => l.kind === 'user').length === 3);
  await waitFor(() => c.status === 'review');
  assert.match(await agents.diff(c.id), /\+スキルなしで/);
  assert.strictEqual(c.logs.filter((l) => l.kind === 'user')[2].skill, undefined);
});

test('進み具合の報告: 指示にルールを足し、返事の [[PROGRESS:数字]] をカードに覚えて画面には出さない', async () => {
  const { store, agents } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  const c = agents.createCard({ title: 'progress', prompt: '[progress] 直して', skipSpecCheck: true });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  assert.strictEqual(c.progressReport.pct, 40);
  assert.ok(c.logs.some((l) => l.kind === 'text' && l.text === '調べ終えました\n次は直します'));
  assert.ok(!c.logs.some((l) => l.kind !== 'user' && /(?<!`)\[\[PROGRESS:\d+\]\](?!`)/.test(String(l.text))), '印はログに出さない');
  assert.ok(!c.logs.some((l) => l.kind === 'user' && String(l.text).includes('進み具合の報告')), 'ルールはユーザーの指示のログには出さない');
  assert.ok(!String(c.lastMessage).includes('[[PROGRESS:'));
  // レビュー待ちのあとの追加指示にも、その分の進み具合を報告するルールを足す（ユーザーの指示のログには出さない）
  const firstAt = c.progressReport.at;
  agents.send(c.id, '[progress] もう少し直して');
  assert.strictEqual(c.progressReport, undefined, '前の実行の進み具合は消す');
  await waitFor(() => c.status === 'review' && c.logs.filter((l) => l.kind === 'user').length === 2);
  assert.strictEqual(c.progressReport.pct, 40);
  assert.ok(c.progressReport.at >= firstAt);
  assert.ok(!c.logs.some((l) => l.kind === 'user' && String(l.text).includes('進み具合の報告')));
});

test('プロジェクトの設定「必ず TODO リストを作ってもらう」: 既定はオフで、オンなら最初の指示に TODO を必ず作るルールを付ける', () => {
  const { store, agents } = setup();
  const c = agents.createCard({ title: 'todo-rule', prompt: '直して', skipSpecCheck: true });
  assert.notStrictEqual(store.repoSettings(c.repoPath).requireTodos, true, '既定はオフ');
  assert.ok(agents.firstPrompt(c).includes('## 進み具合の報告\n'));
  assert.ok(!agents.firstPrompt(c).includes('必ず最初に TODO リスト'));
  store.settings.requireTodos = true;
  assert.strictEqual(agents.requireTodos(c), true);
  assert.ok(agents.firstPrompt(c).includes('必ず最初に TODO リスト'));
});

test('仕様の確認: 内容が詰まっていなければ開発を始めずに質問し、答えると仕様が詰まって開発を始める', async () => {
  const { store, agents } = setup();
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);
  try {
    const c = agents.createCard({ title: 'vague', prompt: '[vague] いい感じにして' });
    assert.strictEqual(c.specState, 'checking');
    agents.start(c.id);
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.specState, 'pending');
    assert.strictEqual(c.awaitingReply, true);
    assert.ok(!c.lastText.includes('[[SPEC_UNCLEAR]]'), '印は画面に出さない');
    assert.ok(!c.logs.some((l) => l.kind === 'text' && String(l.text).trimStart().startsWith('[[SPEC_UNCLEAR]]')));
    assert.ok(c.logs.some((l) => l.kind === 'text' && /^内容が詰まっていないので/.test(l.text)));
    // 質問フォーム用の JSON はカードに覚えて、画面（本文・ログ）には出さない
    assert.deepStrictEqual(c.specQuestions, [{ question: '対象の画面はどれですか？', header: '画面', multiSelect: false, options: [{ label: '設定画面（おすすめ）', description: 'いちばん使われる画面' }, { label: '一覧画面', description: '' }] }]);
    assert.ok(!c.lastText.includes('spec-questions') && !c.lastText.includes('"question"'));
    assert.ok(!c.logs.some((l) => String(l.text).includes('"question":"対象の画面')), 'JSON はログに出さない');
    assert.ok(c.logs.some((l) => l.kind === 'question' && /開発を開始できません/.test(l.text)));
    assert.ok(store.notifications.some((n) => n.kind === 'awaiting' && /仕様の確認/.test(n.title)));
    assert.strictEqual(agents.issueStatusKey(c), null, '仕様の確認中はレビューにしない');
    assert.strictEqual(await agents.diff(c.id), '', 'まだファイルは変えていない');

    // まだ足りない答え → 続きの質問
    agents.send(c.id, '[vague] まだ決めていない');
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.specState, 'pending');

    // 本文とブロックが別々のメッセージで来ても、仕様の確認のまま、フォームにする
    agents.send(c.id, '[vague] [split] まだ');
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.specState, 'pending');
    assert.strictEqual(c.awaitingReply, true);
    assert.deepStrictEqual(c.specQuestions, [{ question: '色はどうしますか？', header: '', multiSelect: false, options: [] }]);
    assert.match(c.lastText, /色はどうしますか？$/);
    assert.strictEqual(c.lastMessage, '色はどうしますか？', 'カードの一言に印やブロックを出さない');

    // 答えると仕様が詰まって、開発を始める
    agents.send(c.id, '設定画面で [spec-ok]');
    await waitFor(() => c.permissions.length === 1);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.specState, 'settled');
    assert.strictEqual(c.awaitingReply, false);
    assert.strictEqual(c.specQuestions, null, '仕様が詰まったらフォームは消す');
    assert.match(await agents.diff(c.id), /設定画面で/);
    assert.ok(c.logs.some((l) => l.kind === 'system' && /仕様が詰まった/.test(l.text)));

    // 詰まったあとの追加指示には、仕様の確認を付けない
    agents.send(c.id, '[vague] もう少し');
    await waitFor(() => c.permissions.length === 1);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.specState, 'settled');

    // 内容が足りていれば、そのまま開発を始める
    const d = agents.createCard({ title: 'clear', prompt: 'README を直して' });
    agents.start(d.id);
    await waitFor(() => d.permissions.length === 1);
    agents.answerPermission(d.id, d.permissions[0].id, 'allow');
    await waitFor(() => d.status === 'review');
    assert.strictEqual(d.specState, 'settled');

    // 設定で切ると、仕様の確認はしない
    store.settings.specCheck = false;
    const e = agents.createCard({ title: 'off', prompt: '[vague] いい感じに' });
    assert.strictEqual(e.specState, undefined);
    agents.start(e.id);
    await waitFor(() => e.permissions.length === 1);
    agents.answerPermission(e.id, e.permissions[0].id, 'allow');
    await waitFor(() => e.status === 'review');
    assert.strictEqual(e.awaitingReply, false);
  } finally {
    server.close();
  }
});

test('質問の返事を待っているあいだも、btw と追加指示を送れる（質問への返事として渡す）', async () => {
  const { agents } = setup();
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);
  try {
    // btw: stdin に書かずに、質問への返事としてすぐに渡す
    const c = agents.createCard({ title: 'ask-btw', prompt: '[ask] 設定して' });
    agents.start(c.id);
    await waitFor(() => (c.questions || []).length === 1);
    assert.strictEqual(c.status, 'running');
    const entry = agents.btw(c.id, 'テストも書いて');
    assert.strictEqual(entry.state, 'delivered');
    assert.strictEqual(c.questions.length, 0, '質問は閉じる');
    assert.ok(c.logs.some((l) => l.kind === 'question' && l.text === 'メッセージで答えました'));
    await waitFor(() => c.permissions.length === 1);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
    const d = await agents.diff(c.id);
    assert.match(d, /"どの色にしますか？"="（選択肢から選ばずに[^"]*\n\+テストも書いて"/);
    assert.match(d, /"対応する OS は？"="（最初の質問への答えにある/);

    // 追加指示: 実行中でも、質問の返事を待っているときは送れる
    agents.send(c.id, '[ask] もう一度');
    await waitFor(() => (c.questions || []).length === 1);
    agents.send(c.id, '赤にして');
    assert.strictEqual(c.questions.length, 0);
    assert.ok(c.logs.some((l) => l.kind === 'user' && l.text === '赤にして'));
    await waitFor(() => c.permissions.length === 1);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
    assert.match(await agents.diff(c.id), /赤にして/);

    // 質問がないときの実行中は、これまでどおり追加指示は送れない
    agents.send(c.id, '[vague] もう少し');
    await waitFor(() => c.permissions.length === 1);
    assert.throws(() => agents.send(c.id, 'さらに'), /実行中・待機中は追加指示を送れません/);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
  } finally {
    server.close();
  }
});

test('エージェントからの質問: 選択肢（複数選択・その他）に答える / 答えずに続ける / 文章の質問は「回答待ち」', async () => {
  const { store, agents } = setup();
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);
  try {
    const c = agents.createCard({ title: 'ask', prompt: '[ask] 設定して' });
    agents.start(c.id);
    await waitFor(() => (c.questions || []).length === 1);
    const req = c.questions[0];
    assert.strictEqual(req.questions.length, 2);
    assert.strictEqual(req.questions[1].multiSelect, true);
    assert.strictEqual(c.permissions.length, 0, '質問は承認とは別');
    assert.throws(() => agents.answerQuestion(c.id, req.id, { 'どの色にしますか？': '青' }), /答えてください/);
    assert.throws(() => agents.answerPermission(c.id, req.id, 'allow'), /もう終わっています/);
    agents.answerQuestion(c.id, req.id, { 'どの色にしますか？': '青', '対応する OS は？': 'Mac, Linux' });
    assert.strictEqual(c.questions.length, 0);
    // このあと Bash の承認が来る
    await waitFor(() => c.permissions.length === 1);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
    const d = await agents.diff(c.id);
    assert.match(d, /"どの色にしますか？"="青"/);
    assert.match(d, /"対応する OS は？"="Mac, Linux"/);
    assert.strictEqual(c.awaitingReply, false);

    // 答えずに続ける
    agents.send(c.id, '[ask] もう一度');
    await waitFor(() => (c.questions || []).length === 1);
    agents.answerQuestion(c.id, c.questions[0].id, null);
    await waitFor(() => c.permissions.length === 1);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review' && c.logs.some((l) => l.text === '答えずに続ける'));
    assert.match(await agents.diff(c.id), /did not answer/);

    // 文章で質問して止まる → 回答待ち。答えると外れる
    agents.send(c.id, '[q] 方法を決めて');
    await waitFor(() => c.status === 'review' && c.awaitingReply === true);
    assert.match(c.lastText, /進めますか？/);
    agents.send(c.id, 'B で');
    assert.strictEqual(c.awaitingReply, false);
    await waitFor(() => c.permissions.length === 1);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.awaitingReply, false);
  } finally {
    server.close();
  }
});

test('マージして origin に push する（origin が進んでいれば取り込む・分岐していれば止める・新しいブランチ）', async () => {
  const { tmp, repo, store, agents, g } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  // origin（bare リポジトリ）を用意する
  const remote = path.join(tmp, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  g('remote', 'add', 'origin', remote);
  g('push', '-q', 'origin', 'main');
  const rg = (...a) => execFileSync('git', ['--git-dir', remote, ...a]).toString().trim();

  // 1) ふつうに push
  const a = agents.createCard({ title: 'push-a', prompt: 'A' });
  agents.start(a.id);
  await waitFor(() => a.status === 'review');
  await agents.merge(a.id, { target: 'main', push: true });
  assert.strictEqual(a.status, 'done');
  assert.strictEqual(rg('rev-parse', 'main'), g('rev-parse', 'main').toString().trim(), 'origin/main がローカルの main と同じ');
  assert.match(rg('log', '--oneline', '-1', 'main'), /Merge agent task: push-a/);
  assert.deepStrictEqual(a.pushedTo, ['main']);

  // 2) 他の人が origin/main に push していた → ローカルに取り込んでからマージして push
  const other = path.join(tmp, 'other');
  execFileSync('git', ['clone', '-q', remote, other]);
  fs.writeFileSync(path.join(other, 'other.txt'), 'x\n');
  execFileSync('git', ['add', '.'], { cwd: other });
  execFileSync('git', ['-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-qm', 'other change'], { cwd: other });
  execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: other });
  const b = agents.createCard({ title: 'push-b', prompt: 'B' });
  agents.start(b.id);
  await waitFor(() => b.status === 'review');
  await agents.merge(b.id, { target: 'main', push: true });
  const log = rg('log', '--oneline', 'main');
  assert.match(log, /Merge agent task: push-b/);
  assert.match(log, /other change/, '他の人の変更も残っている');
  assert.ok(fs.existsSync(path.join(repo, 'other.txt')), 'チェックアウト中の main にも取り込まれた');

  // 3) ローカルと origin が分岐 → 止める（ローカルは変えない）
  fs.writeFileSync(path.join(other, 'o2.txt'), 'y\n');
  execFileSync('git', ['add', '.'], { cwd: other });
  execFileSync('git', ['-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-qm', 'other 2'], { cwd: other });
  execFileSync('git', ['-c', 'user.name=o', '-c', 'user.email=o@o', 'pull', '-q', '--no-rebase', 'origin', 'main'], { cwd: other });
  execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: other });
  fs.writeFileSync(path.join(repo, 'local.txt'), 'z\n');
  g('add', 'local.txt');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'local only');
  const c = agents.createCard({ title: 'push-c', prompt: 'C' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  const before = g('rev-parse', 'main').toString().trim();
  await assert.rejects(agents.merge(c.id, { target: 'main', push: true }), /別々に進んでいます/);
  assert.strictEqual(g('rev-parse', 'main').toString().trim(), before);
  assert.strictEqual(c.status, 'review');

  // 4) 新しいブランチを作ってマージ → origin にも新しいブランチができる（-u）
  await agents.merge(c.id, { target: 'feature/new', createNew: true, push: true });
  assert.match(rg('log', '--oneline', '-1', 'feature/new'), /Merge agent task: push-c/);
  assert.strictEqual(g('rev-parse', '--abbrev-ref', 'feature/new@{upstream}').toString().trim(), 'origin/feature/new');
});

test('コンフリクト: マージで止まる → Claude に解消してもらう / 自分で解消する → もう一度マージ', async () => {
  const { repo, store, agents, g } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  const commitIn = (dir, file, text, msg) => {
    fs.writeFileSync(path.join(dir, file), text);
    execFileSync('git', ['add', file], { cwd: dir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg], { cwd: dir });
  };
  // タスクのブランチと main の両方で README.md を変えて、コンフリクトさせる
  const make = async (title) => {
    const c = agents.createCard({ title, prompt: title });
    agents.start(c.id);
    await waitFor(() => c.status === 'review');
    commitIn(c.worktreePath, 'README.md', `hello from ${title}\n`, `task ${title}`);
    return c;
  };

  // 1) Claude に解消してもらう
  const a = await make('a');
  commitIn(repo, 'README.md', 'hello from main 1\n', 'main 1');
  const r = await agents.merge(a.id, { target: 'main' });
  assert.ok(r.conflict);
  assert.deepStrictEqual(a.conflict.files, ['README.md']);
  assert.strictEqual(a.status, 'review');
  assert.ok(!(await require('../src/git').mergeInProgress(repo)), 'main 側のマージは中止済み');
  await agents.resolveConflict(a.id, 'agent');
  await waitFor(() => a.status === 'review' && a.conflictResolved);
  assert.strictEqual(a.conflict, null);
  const merged = fs.readFileSync(path.join(a.worktreePath, 'README.md'), 'utf8');
  assert.match(merged, /hello from a/);
  assert.match(merged, /hello from main 1/);
  const r2 = await agents.merge(a.id, { target: 'main' });
  assert.ok(r2.merged);
  assert.strictEqual(a.status, 'done');

  // 2) Claude が解消しきれなかった → 「まだ残っています」。印付きのファイルはコミットしない
  const b = await make('b');
  commitIn(repo, 'README.md', 'hello from main 2\n', 'main 2');
  assert.ok((await agents.merge(b.id, { target: 'main' })).conflict);
  process.env.FAKE_BAD_RESOLVE = '1';
  try {
    await agents.resolveConflict(b.id, 'agent');
    await waitFor(() => b.status === 'review' && b.conflict && b.conflict.unresolved);
  } finally {
    delete process.env.FAKE_BAD_RESOLVE;
  }
  assert.deepStrictEqual(b.conflict.unresolved, ['README.md']);
  assert.ok(await require('../src/git').mergeInProgress(b.worktreePath), '取り込みの途中のまま（コミットしていない）');
  await assert.rejects(agents.merge(b.id, { target: 'main' }), /解消が終わっていません/);

  // 3) 自分で解消する: 印が残っているうちは完了できない → 直すと完了 → マージ
  await assert.rejects(agents.completeConflict(b.id), /印/);
  fs.writeFileSync(path.join(b.worktreePath, 'README.md'), 'hello from b and main 2\n');
  await agents.completeConflict(b.id);
  assert.strictEqual(b.conflictResolved.target, 'main');
  assert.ok((await agents.merge(b.id, { target: 'main' })).merged);
  assert.strictEqual(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'hello from b and main 2\n');

  // 4) 取り込みを中止
  const c = await make('c');
  commitIn(repo, 'README.md', 'hello from main 3\n', 'main 3');
  assert.ok((await agents.merge(c.id, { target: 'main' })).conflict);
  const res = await agents.resolveConflict(c.id, 'manual');
  assert.ok(res.manual);
  assert.match(fs.readFileSync(path.join(c.worktreePath, 'README.md'), 'utf8'), /<<<<<<</);
  await agents.abortConflict(c.id);
  assert.ok(!(await require('../src/git').mergeInProgress(c.worktreePath)));
  assert.strictEqual(fs.readFileSync(path.join(c.worktreePath, 'README.md'), 'utf8'), 'hello from c\n');
  assert.ok(c.conflict, 'コンフリクトの情報は残る（あとで解消できる）');
});

test('マージ先がメインのフォルダでチェックアウトされていて、一覧から見つからなくても、そのフォルダでマージする', async () => {
  const { repo, store, agents, g } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  const git = require('../src/git');
  const c = agents.createCard({ title: 'wt', prompt: 'x' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  // 一覧から見つけられない環境を再現する
  const orig = git.worktreeForBranch;
  git.worktreeForBranch = async () => null;
  try {
    const r = await agents.merge(c.id, { target: 'main' });
    assert.ok(r.merged);
  } finally {
    git.worktreeForBranch = orig;
  }
  assert.match(g('log', '--oneline', '-1', 'main').toString(), /Merge agent task: wt/);
  assert.ok(fs.readdirSync(repo).some((f) => f.startsWith('out-')), 'チェックアウト中のフォルダにも反映');
  assert.ok(!g('worktree', 'list').toString().includes('_merge-'));
});

test('マージ先のフォルダで rebase が途中なら、わかりやすく止める', async () => {
  const { repo, store, agents, g } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  const c = agents.createCard({ title: 'rb', prompt: 'x' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  const p = g('rev-parse', '--git-path', 'rebase-merge').toString().trim();
  fs.mkdirSync(path.isAbsolute(p) ? p : path.join(repo, p), { recursive: true });
  await assert.rejects(agents.merge(c.id, { target: 'main' }), /rebase が途中です/);
});

test('完了（マージ済み）のタスクと話しても、開き直さない: 完了のまま、worktree を作らず計画モードで答える', async () => {
  const { repo, store, agents, g } = setup();
  const c = agents.createCard({ title: 'reopen', prompt: '最初の作業' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  const sess = c.sessionId;
  const wt = c.worktreePath;
  // 前にも似たタスクを完了している（同じような作業が続いている）
  const prev = { id: 'prev-reopen', title: 'reopen の前の作業', prompt: '最初の作業と同じような作業', status: 'done', repoPath: c.repoPath, logs: [], mergedInto: ['main'] };
  store.cards.push(prev);
  await agents.merge(c.id);
  assert.strictEqual(c.status, 'done');
  assert.ok(!fs.existsSync(wt));
  const mainBefore = g('rev-parse', 'main').toString().trim();
  const outsBefore = fs.readdirSync(repo).filter((f) => f.startsWith('out-')).length;

  // 完了したタスクに話しかける
  agents.send(c.id, 'スキルを追加して');
  assert.strictEqual(c.afterDone, true);
  await waitFor(() => c.status === 'done' && !c.afterDone);
  assert.ok(!c.worktreePath && !fs.existsSync(wt), 'worktree を作り直さない');
  assert.ok(c.logs.some((l) => /権限モード: plan/.test(l.text)), 'ファイルを変えない計画モードで動く');
  assert.notStrictEqual(c.sessionId, sess, '前の作業の会話（worktree のフォルダの会話）は使わず、新しい会話で始める');
  assert.match(c.lastPromptSent, /完了したタスクについての会話です/);
  assert.match(c.lastPromptSent, /最初の作業/, '元のタスクの中身を渡す');
  assert.match(c.lastPromptSent, /修正タスクを作る/, '修正は別のタスクにするよう伝える');
  assert.strictEqual(fs.readdirSync(repo).filter((f) => f.startsWith('out-')).length, outsBefore, 'ファイルを変えない');
  assert.strictEqual(g('rev-parse', 'main').toString().trim(), mainBefore, 'コミットしない');
  await assert.rejects(agents.merge(c.id, { target: 'main' }), /レビュー中のタスクだけ/, 'マージはできない（ボタンも出ない）');
  await assert.rejects(agents.discard(c.id), /完了したタスクは削除できません/, '完了したタスクは削除できない');
  assert.ok(store.card(c.id), 'ボードに残る');

  // 2回目は、完了後の会話の続き
  const talk = c.sessionId;
  agents.send(c.id, 'もう少し詳しく');
  await waitFor(() => c.status === 'done' && !c.afterDone);
  assert.strictEqual(c.sessionId, talk);
  assert.strictEqual(c.lastPromptSent, 'もう少し詳しく');
  assert.ok(c.afterDoneAt, '完了後に話したことを覚えておく（チャットに「修正タスクを作る」を出す）');
  assert.match(require('../src/agent').buildAfterDonePrompt(c, 'x'), /```fix-task/, '修正タスクの案の書き方を伝える');
  // 完了後の会話の返事に修正タスクの案があれば、本文から消してカードに覚えておく
  c.afterDone = true;
  assert.strictEqual(agents.takeSpecQuestions(c, '直すならこうします\n```fix-task\n{"title": "色を直す", "prompt": "ボタンを青にする"}\n```'), '直すならこうします');
  c.afterDone = false;
  assert.strictEqual(c.fixTaskProposal.title, '色を直す');
  assert.strictEqual(c.fixTaskProposal.prompt, 'ボタンを青にする');
  // 完了後の会話でないときは、案として扱わない
  const other = { id: 'other-fix' };
  agents.takeSpecQuestions(other, 'x\n```fix-task\n{"prompt": "p"}\n```');
  assert.ok(!other.fixTaskProposal);

  // 修正は別のタスクにする: 元のタスクのやりとりを引き継ぐ
  const [fix] = agents.createTask({ title: '修正: reopen', prompt: '直して', agent: 'claude', fromChat: c.id, session: { mode: 'resume', id: c.sessionId } });
  assert.notStrictEqual(fix.id, c.id);
  assert.strictEqual(fix.status, 'todo');
  assert.strictEqual(fix.fromChat, c.id);
  assert.ok(!fix.forkNext && !fix.sessionId, '会話は引き継がず、やりとりを渡す');
  assert.match(fix.chatContext, /完了したタスク「reopen」のやりとり/);
  assert.match(fix.chatContext, /もう少し詳しく/);
  assert.strictEqual(c.status, 'done', '元のタスクは完了のまま');
  await agents.discard(fix.id);
  await assert.rejects(agents.discard(c.id), /完了したタスクは削除できません/);
  assert.ok(store.card(c.id));

  // 似たタスクが前にもあれば、完了に入ったときに通知で「スキルにしませんか？」と聞く（1つのタスクで1回だけ）
  const notes = agents.listNotifications(c.repoPath).filter((n) => n.cardId === c.id);
  assert.ok(notes.some((n) => n.kind === 'review'), '作業が終わったらレビュー待ちの通知');
  assert.ok(notes.some((n) => n.kind === 'done'), '完了の通知');
  const skillNotes = notes.filter((n) => n.kind === 'skill');
  assert.strictEqual(skillNotes.length, 1, 'スキルの提案の通知は1回だけ');
  assert.strictEqual(skillNotes[0].action, 'suggestSkills');
  assert.match(skillNotes[0].title, /似たタスクが続いています/);
  assert.match(skillNotes[0].body, /reopen の前の作業/, '似ている過去のタスクを伝える');
  assert.deepStrictEqual(c.skillSuggestSimilar, [prev.id]);

  // 通知のボタンからスキルの提案を頼む（完了したタスクからでも）。元のカードは使い回さず、新しい会話のカードで頼む
  const logsBefore = c.logs.length;
  const r = agents.actNotification(skillNotes[0].id);
  assert.ok(skillNotes[0].actedAt && skillNotes[0].read, '対応済み・既読になる');
  assert.throws(() => agents.actNotification(skillNotes[0].id), /対応済み/);
  const chat = store.cards.find((x) => x.id === r.cardId);
  assert.ok(chat && chat.id !== c.id, '新しいカードを作る');
  assert.strictEqual(chat.kind, 'chat');
  assert.strictEqual(chat.skillSuggestFrom, c.id);
  assert.match(chat.title, /スキルの提案: reopen/);
  assert.match(chat.prompt, /スキル（SKILL\.md）として残しておく/);
  assert.match(chat.prompt, /最初の作業/, '元のタスクの指示を渡す');
  assert.match(chat.prompt, /もう少し詳しく/, '元のタスクのやりとりも渡す');
  assert.match(chat.prompt, /## 似ている過去のタスク[\s\S]*reopen の前の作業[\s\S]*最初の作業と同じような作業/, '似ている過去のタスクも渡す');
  assert.match(chat.prompt, /何度も繰り返している作業/);
  assert.ok(c.skillSuggestedAt && prev.skillSuggestedAt, '提案に使ったタスクは、次からは似たタスクとして数えない');
  await waitFor(() => chat.status === 'review');
  assert.strictEqual(c.status, 'done', '元のタスクは完了のまま（開き直さない）');
  assert.strictEqual(c.logs.length, logsBefore, '元のタスクのログに足さない');
  assert.ok(!fs.existsSync(wt), 'worktree を作り直さない');
});

test('PR を作って完了したタスクと話しても、PR やブランチには触らない', async () => {
  const { tmp, store, agents, g } = setup();
  store.settings.integration = 'pr';
  const remote = path.join(tmp, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  g('remote', 'add', 'origin', remote);
  g('push', '-q', 'origin', 'main');
  const ghBin = path.join(tmp, 'gh');
  fs.writeFileSync(ghBin, `#!/bin/sh\nif [ "$1 $2" = "pr view" ]; then echo 'no pull requests found' >&2; exit 1; fi\nif [ "$1 $2" = "pr create" ]; then echo 'https://github.com/o/r/pull/9'; exit 0; fi\nexit 1\n`, { mode: 0o755 });
  agents.opts.ghPath = ghBin;

  const c = agents.createCard({ title: 'pr reopen', prompt: 'PR向け' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  const first = c.branch;
  await agents.createPullRequest(c.id, { keep: false });
  assert.strictEqual(c.status, 'done');

  agents.send(c.id, '続き');
  await waitFor(() => c.status === 'done' && !c.afterDone);
  assert.strictEqual(c.branch, first);
  assert.strictEqual(c.prUrl, 'https://github.com/o/r/pull/9', 'PR はそのまま');
  assert.ok(!c.worktreePath);
  await assert.rejects(agents.createPullRequest(c.id, {}), /レビュー中のタスクだけ/);
});

test('通知: 既読・削除、似たタスクが前にあるときだけスキルを提案する、設定で止められる', () => {
  const { store, agents } = setup();
  const c = agents.createCard({ title: 'ログイン画面のボタンの色を直す', prompt: 'ログイン画面のボタンの色を青にしてください' });
  c.sessionId = 'sess-1';
  // 前に完了したタスクに似たものがなければ、完了の通知だけ（毎回は聞かない）
  agents.completed(c);
  assert.deepStrictEqual(agents.listNotifications(c.repoPath).map((n) => n.kind), ['done']);
  assert.ok(!c.skillSuggestNotified);
  // 似たタスクが前に完了していれば聞く。ただし設定で止められる
  store.cards.push({ id: 'old-1', title: '設定画面のボタンの色を直す', prompt: '設定画面のボタンの色を青にしてください', status: 'done', repoPath: c.repoPath, logs: [] });
  store.cards.push({ id: 'old-2', title: 'README の誤字', prompt: 'README の誤字を直して', status: 'done', repoPath: c.repoPath, logs: [] });
  store.cards.push({ id: 'old-3', title: '設定画面のボタンの色を直す', prompt: '設定画面のボタンの色を青にしてください', status: 'done', repoPath: '/other', logs: [] });
  store.settings.suggestSkillsOnDone = false;
  agents.completed(c);
  assert.deepStrictEqual(agents.listNotifications(c.repoPath).map((n) => n.kind), ['done', 'done']);
  store.settings.suggestSkillsOnDone = true;
  agents.completed(c);
  assert.deepStrictEqual(agents.listNotifications(c.repoPath).map((n) => n.kind), ['skill', 'done', 'done', 'done'], '新しいものが先頭');
  assert.deepStrictEqual(c.skillSuggestSimilar, ['old-1'], '同じリポジトリの、似ているタスクだけ');
  assert.strictEqual(agents.listNotifications('/other').length, 0, 'ほかのリポジトリの通知は出ない');

  const [first] = agents.listNotifications(c.repoPath);
  agents.readNotifications(c.repoPath, [first.id]);
  assert.deepStrictEqual(agents.listNotifications(c.repoPath).map((n) => n.read), [true, false, false, false]);
  agents.readNotifications(c.repoPath);
  assert.ok(agents.listNotifications(c.repoPath).every((n) => n.read));
  agents.clearNotifications(c.repoPath, [first.id]);
  assert.strictEqual(agents.listNotifications(c.repoPath).length, 3);
  agents.clearNotifications(c.repoPath);
  assert.strictEqual(agents.listNotifications(c.repoPath).length, 0);
});

test('会話（チャット）: worktree を作らずリポジトリで話し、同時実行数に数えず、続きも話せる。マージはできない', async () => {
  const { repo, store, agents, g } = setup();
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);
  try {
    store.settings.permissionMode = 'acceptEdits';
    // タスクが上限（1）まで動いていても、会話はすぐに動く
    const t = agents.createCard({ title: 'task', prompt: 'タスク' });
    agents.start(t.id);
    await waitFor(() => t.permissions.length === 1);

    assert.throws(() => agents.createChat({ message: '  ' }), /メッセージ/);
    const c = agents.createChat({ message: 'この構成を教えて\n詳しく' });
    assert.strictEqual(c.kind, 'chat');
    assert.strictEqual(c.title, 'この構成を教えて');
    assert.strictEqual(c.status, 'running', '会話は同時実行数に数えない');
    await waitFor(() => c.permissions.length === 1);
    assert.ok(c.logs.some((l) => /権限モード: default/.test(l.text)), '会話はリポジトリで直接動くので、毎回確認する');
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
    assert.ok(!c.worktreePath && !c.branch, 'worktree もブランチも作らない');
    assert.strictEqual(c.awaitingReply, false);
    assert.strictEqual(c.unread, true, '返事が来たら、開くまで未読');
    agents.markSeen(c.id);
    assert.strictEqual(c.unread, false);
    assert.ok(!c.logs.some((l) => /コミット/.test(l.text)), 'コミットしない');
    assert.ok(fs.readdirSync(repo).some((f) => f.startsWith('out-')), 'リポジトリのフォルダで動く');
    assert.ok(!g('branch', '--list', 'agent/*').toString().trim().split('\n').some((b) => b.includes(c.id)));
    const first = c.sessionId;
    assert.ok(first);
    assert.strictEqual(await agents.diff(c.id), '');
    await assert.rejects(agents.merge(c.id, { target: 'main' }), /会話はマージできません/);
    await assert.rejects(agents.createPullRequest(c.id, {}), /PR/);

    // 続きを話す: 同じ会話の続き
    agents.send(c.id, 'ありがとう');
    await waitFor(() => c.permissions.length === 1);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.sessionId, first);
    assert.strictEqual(c.unread, true, '続きの返事も未読になる');
    assert.ok(!t.unread, 'タスクは未読にしない');

    // 会話の続きからタスクを作る（会話はフォークして残す）
    const t2 = agents.createCard({ title: 'from chat', prompt: '作業して', session: { mode: 'resume', id: c.sessionId, title: c.title } });
    assert.strictEqual(t2.forkNext, true);

    agents.answerPermission(t.id, t.permissions[0].id, 'allow');
    await waitFor(() => t.status === 'review');

    // 削除しても、タスクのブランチなどには触らない
    await agents.discard(c.id);
    assert.ok(!store.card(c.id));
    assert.ok(fs.existsSync(t.worktreePath));
    store.flush();
  } finally {
    server.close();
  }
});

test('会話（チャット）: アプリの終了で中断 → 再開すると同じ会話の続きから', async () => {
  const { tmp, store, agents } = setup();
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);
  let server2;
  try {
    const c = agents.createChat({ message: 'こんにちは' });
    await waitFor(() => c.permissions.length === 1 && c.sessionId);
    await agents.shutdown();
    const store2 = new Store(path.join(tmp, 'data', 'board.json'));
    const agents2 = new AgentManager(store2, agents.opts);
    server2 = new PermissionServer((p, s) => agents2.requestPermission(p, s));
    await server2.start();
    agents2.setPermissionEndpoint(server2.port, server2.token);
    const c2 = store2.card(c.id);
    assert.strictEqual(c2.interrupted.kind, 'running');
    assert.doesNotMatch(c2.interrupted.prompt, /worktree/);
    agents2.resume(c2.id);
    await waitFor(() => c2.permissions.length === 1);
    agents2.answerPermission(c2.id, c2.permissions[0].id, 'allow');
    await waitFor(() => c2.status === 'review');
    assert.strictEqual(c2.sessionId, c.sessionId);
    assert.ok(!c2.worktreePath);
    store2.flush();
  } finally {
    server.close();
    server2?.close();
  }
});

test('ブランチの命名規則（自然言語）: Claude が考えた名前で worktree を作る。ぶつかれば番号、失敗ならいつもの名前', async () => {
  const { store, agents, g } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  store.settings.branchNamingRule = 'feature/my-task';
  const a = agents.createCard({ title: 'A', prompt: 'a' });
  agents.start(a.id);
  await waitFor(() => a.status === 'review');
  assert.strictEqual(a.branch, 'feature/my-task');
  assert.ok(g('branch', '--list', 'feature/my-task').toString().includes('feature/my-task'));

  const b = agents.createCard({ title: 'B', prompt: 'b' });
  agents.start(b.id);
  await waitFor(() => b.status === 'review');
  assert.strictEqual(b.branch, 'feature/my-task-2', '同じ名前がもうあれば番号を付ける');

  process.env.FAKE_BRANCH_FAIL = '1';
  try {
    const c = agents.createCard({ title: 'Fallback', prompt: 'c' });
    agents.start(c.id);
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.branch, `agent/fallback-${c.id}`);
    assert.ok(c.logs.some((l) => l.kind === 'error' && /命名規則/.test(l.text)));
  } finally {
    delete process.env.FAKE_BRANCH_FAIL;
  }
});

test('cleanBranchName / buildBranchNamePrompt', () => {
  const { cleanBranchName, buildBranchNamePrompt } = require('../src/agent');
  assert.strictEqual(cleanBranchName('`feature/12-add login`'), 'feature/12-add-login');
  assert.strictEqual(cleanBranchName('ブランチ名:\n"fix/日本語-bug..x"'), 'fix/bug.x');
  assert.strictEqual(cleanBranchName('```\nfeat/x.lock\n```'), 'feat/x');
  assert.strictEqual(cleanBranchName(''), '');
  const p = buildBranchNamePrompt('feature/<番号>-<英語>', { id: 'ab12', title: '#3 ログイン', prompt: 'やって', issue: { number: 3, title: 'ログイン' } });
  assert.match(p, /feature\/<番号>-<英語>/);
  assert.match(p, /Issue 番号: 3/);
  assert.match(p, /タスク ID: ab12/);
});

test('仕様の確認: 質問フォーム用の JSON ブロックを読み取り、本文から取り除く', () => {
  const { extractSpecQuestions } = require('../src/agent');
  const r = extractSpecQuestions('質問です？\n\n```spec-questions\n{"questions":[{"question":"色は？","multiSelect":true,"options":["赤",{"label":"青"},{"label":""}]},{"question":"名前は？","options":[]},{"header":"x"}]}\n```\n');
  assert.strictEqual(r.text, '質問です？');
  assert.deepStrictEqual(r.questions, [
    { question: '色は？', header: '', multiSelect: true, options: [{ label: '赤', description: '' }, { label: '青', description: '' }] },
    { question: '名前は？', header: '', multiSelect: false, options: [] },
  ]);
  // 壊れた JSON はフォームにしない（本文からは取り除く）
  const bad = extractSpecQuestions('質問？\n```spec-questions\n[{ broken\n```');
  assert.strictEqual(bad.text, '質問？');
  assert.strictEqual(bad.questions, null);
  // ブロックがなければそのまま
  assert.deepStrictEqual(extractSpecQuestions('ふつうの返事'), { text: 'ふつうの返事', questions: null });
});

test('仕様の確認: JSON ブロックがないときは、本文の番号付きの質問と選択肢からフォームを作る', () => {
  const { parseMarkdownQuestions } = require('../src/agent');
  const text = [
    '内容が詰まっていないので、開発を開始できません。',
    '',
    '- アプリ全体の機能にするのか',
    '',
    '1. **どの範囲にしますか？**',
    '   - A（おすすめ）: アプリの設定に足す',
    '   - B: 専用にして決め打ちで作る',
    '   - C: その他（具体的に書いてください）',
    '',
    '2. **色は何色にしますか？**',
    '',
    '3. 手順を読む',
    '',
    'この2つは、それぞれどれにしますか？',
  ].join('\n');
  assert.deepStrictEqual(parseMarkdownQuestions(text), [
    { question: 'どの範囲にしますか？', header: '', multiSelect: false, options: [{ label: 'A: アプリの設定に足す（おすすめ）', description: '' }, { label: 'B: 専用にして決め打ちで作る', description: '' }] },
    { question: '色は何色にしますか？', header: '', multiSelect: false, options: [] },
  ]);
  assert.strictEqual(parseMarkdownQuestions('1. 手順を読む\n2. 直す'), null, '質問でない番号付きの一覧はフォームにしない');
});

test('ほかのプロジェクトに切り替えても、タスクはそのタスクのプロジェクトの設定（ベースブランチ・権限モード）で動く', async () => {
  const { repo, store, agents, g } = setup();
  const { switchRepoSettings } = require('../src/store');
  switchRepoSettings(store.settings, repo);
  store.settings.permissionMode = 'bypassPermissions';
  store.settings.baseBranch = 'develop';
  g('branch', 'develop');
  const c = agents.createCard({ title: 'other', prompt: 'develop から' });
  // 作ったあとで、別のプロジェクトのタブに切り替える（そちらは初期値）
  switchRepoSettings(store.settings, path.join(path.dirname(repo), 'other-repo'));
  assert.strictEqual(store.settings.baseBranch, '');
  assert.strictEqual(store.settings.permissionMode, 'acceptEdits');
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  assert.strictEqual(c.baseBranch, 'develop');
  assert.ok(!c.permissions || !c.permissions.length, '承認なし（bypassPermissions）で動いた');
});

test('タイトルは開始したあとでも変えられる。最初の指示は開始前だけ', () => {
  const { agents } = setup();
  const c = agents.createCard({ title: '元のタイトル', prompt: 'やること' });
  agents.updateCard(c.id, { title: '  開始前に変えた  ', prompt: '直した指示' });
  assert.strictEqual(c.title, '開始前に変えた');
  assert.strictEqual(c.prompt, '直した指示');
  c.status = 'review'; // 開始したあと
  agents.updateCard(c.id, { title: 'あとから\n変えた' });
  assert.strictEqual(c.title, 'あとから 変えた');
  assert.throws(() => agents.updateCard(c.id, { title: '   ' }), /タイトルを入力してください/);
  assert.throws(() => agents.updateCard(c.id, { prompt: '指示も変える' }), /開始前のタスクだけ編集できます/);
  assert.strictEqual(c.title, 'あとから 変えた');
  assert.strictEqual(c.prompt, '直した指示');
  // 一度動かしたあとは、エージェントには変える前（エージェントが知っている）のタイトルを渡す
  assert.strictEqual(c.agentTitle, '開始前に変えた');
  agents.updateCard(c.id, { title: 'もう一度変えた' });
  assert.strictEqual(c.agentTitle, '開始前に変えた');
});

test('開始したあとにタイトルを変えても、エージェントへの指示には新しいタイトルを入れない', () => {
  const { agents } = setup();
  const { buildAfterDonePrompt, buildSkillSuggestPrompt, buildBranchNamePrompt } = require('../src/agent');
  const Subtasks = require('../src/subtasks');
  const c = agents.createCard({ title: '最初のタイトル', prompt: 'やること' });
  c.status = 'done';
  agents.updateCard(c.id, { title: '表示だけ変えたタイトル' });
  assert.strictEqual(c.title, '表示だけ変えたタイトル');
  c.subtasks = { items: [] };
  const prompts = [
    buildAfterDonePrompt(c, '続けて'),
    buildSkillSuggestPrompt(c),
    buildBranchNamePrompt('feature/ で始める', c),
    Subtasks.buildChildPrompt(c, { key: 'a', title: '子', prompt: '子のやること' }),
  ];
  for (const p of prompts) {
    assert.ok(!p.includes('表示だけ変えたタイトル'), p);
    assert.ok(p.includes('最初のタイトル'), p);
  }
});

test('バックグラウンドの作業の一覧が変わっても、同じ作業の開始時刻はそのまま', () => {
  const { store, agents } = setup();
  const c = agents.createCard({ title: 'bg-time', prompt: 'x' });
  const run = { bgTasks: [], turnOver: false, stdinClosed: false, sent: [] };
  agents.onBackgroundTasks(c, run, [{ task_id: 'a', task_type: 'local_bash', description: 'A' }]);
  const t0 = c.bgTasks[0].startedAt;
  assert.ok(t0 > 0);
  run.bgTasks[0].startedAt = t0 - 5000; // 5 秒前に見つけたことにする
  agents.onBackgroundTasks(c, run, [
    { task_id: 'a', task_type: 'local_bash', description: 'A' },
    { task_id: 'b', task_type: 'local_agent', description: 'B' },
  ]);
  assert.strictEqual(c.bgTasks[0].startedAt, t0 - 5000);
  assert.ok(c.bgTasks[1].startedAt >= t0);
  assert.deepStrictEqual(c.bgTasks.map((t) => t.type), ['local_bash', 'local_agent']);
  void store;
});

test('PR テンプレートがあれば、それに従った文面をエージェントに書いてもらって PR を作る', async () => {
  const { tmp, repo, store, agents, g } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  store.settings.integration = 'pr';
  fs.mkdirSync(path.join(repo, '.github'));
  fs.writeFileSync(path.join(repo, '.github', 'pull_request_template.md'), '## 概要\n\n## テスト\n');
  fs.writeFileSync(path.join(repo, 'CONTRIBUTING.md'), 'PR のタイトルは feat: で始める\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'template');
  const remote = path.join(tmp, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  g('remote', 'add', 'origin', remote);
  g('push', '-q', 'origin', 'main');
  const ghLog = path.join(tmp, 'gh.log');
  const ghBin = path.join(tmp, 'gh');
  fs.writeFileSync(ghBin, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${ghLog}"\nif [ "$1 $2" = "pr create" ]; then echo 'https://github.com/o/r/pull/8'; exit 0; fi\nexit 1\n`, { mode: 0o755 });
  agents.opts.ghPath = ghBin;

  const c = agents.createCard({ title: 'tpl task', prompt: 'テンプレート向け' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');

  const prompts = [];
  agents.askOnce = async (agent, cwd, prompt) => {
    prompts.push({ cwd, prompt });
    return '```json\n{"title":"feat: tpl task","body":"## 概要\\nやったこと\\n\\n## テスト\\nなし"}\n```';
  };
  const d = await agents.prDraft(c.id);
  assert.deepStrictEqual(d, { title: 'feat: tpl task', body: '## 概要\nやったこと\n\n## テスト\nなし', ai: true, template: '.github/pull_request_template.md', docs: ['CONTRIBUTING.md'] });
  assert.strictEqual(prompts[0].cwd, c.worktreePath);
  assert.ok(prompts[0].prompt.includes('## テスト') && prompts[0].prompt.includes('feat: で始める') && prompts[0].prompt.includes('テンプレート向け'));

  // 本文を渡さない（CLI・API）ときも、テンプレートに従って作る
  await agents.createPullRequest(c.id);
  const log = fs.readFileSync(ghLog, 'utf8');
  assert.match(log, /feat: tpl task/);
  assert.match(log, /## 概要\nやったこと/);
  assert.strictEqual(prompts.length, 2);

  // 書いてもらえなかったときは既定の文面
  agents.askOnce = async () => 'だめでした';
  const d2 = await agents.prDraft(c.id);
  assert.strictEqual(d2.ai, false);
  assert.ok(d2.error);
  assert.match(d2.body, /Worktree Kanban/);
});

test('コミットメッセージ: ひな形があればそれで、ルールがあればエージェントに書いてもらう', async () => {
  const { store, agents, g } = setup();
  const subject = (c) => execFileSync('git', ['log', '-1', '--format=%B'], { cwd: c.worktreePath }).toString().trim();
  agents.askOnce = async () => assert.fail('ルールがなければ聞かない');

  // ひな形だけ
  store.settings.commitTemplate = 'feat: {title} ({issue})';
  const a = agents.createCard({ title: 'tpl commit', prompt: 'ひな形' });
  agents.start(a.id);
  await waitFor(() => a.status === 'review');
  assert.strictEqual(subject(a), 'feat: tpl commit');

  // 設定のルールがあれば、エージェントに書いてもらう
  const prompts = [];
  agents.askOnce = async (agent, cwd, prompt) => {
    prompts.push({ cwd, prompt });
    return '{"message":"feat(app): add rule commit\\n\\nDetails"}';
  };
  store.settings.commitRule = '件名は英語の命令形';
  const b = agents.createCard({ title: 'rule commit', prompt: 'ルール' });
  agents.start(b.id);
  await waitFor(() => b.status === 'review');
  assert.strictEqual(subject(b), 'feat(app): add rule commit\n\nDetails');
  assert.strictEqual(prompts[0].cwd, b.worktreePath);
  assert.ok(prompts[0].prompt.includes('件名は英語の命令形') && prompts[0].prompt.includes('feat: rule commit'));

  // 書いてもらえなければひな形
  agents.askOnce = async () => 'だめ';
  const c = agents.createCard({ title: 'fallback commit', prompt: 'だめ' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  assert.strictEqual(subject(c), 'feat: fallback commit');
  assert.ok(g); // リポジトリのドキュメントのルールは commit-message.test.js で確かめる
});

test('PR: プロジェクトの設定のひな形・ルールを、リポジトリのファイルより優先して渡す', async () => {
  const { store, agents } = setup();
  store.settings.prTemplate = '## 背景\n\n## 変更';
  store.settings.prRule = 'タイトルは [種類] で始める';
  const c = agents.createCard({ title: 'pr setting', prompt: 'p' });
  const prompts = [];
  agents.askOnce = async (agent, cwd, prompt) => {
    prompts.push(prompt);
    return '{"title":"[feat] pr setting","body":"## 背景\\nx\\n\\n## 変更\\ny"}';
  };
  const d = await agents.prDraft(c.id);
  assert.strictEqual(d.ai, true);
  assert.strictEqual(d.title, '[feat] pr setting');
  assert.ok(d.template && d.docs.length === 1);
  assert.ok(prompts[0].includes('## 背景') && prompts[0].includes('タイトルは [種類] で始める'));
  assert.ok(prompts[0].indexOf('タイトルは [種類]') < prompts[0].indexOf('ルールが書かれていそうなドキュメント'));
});

test('PR テンプレートもルールもなければ、エージェントに聞かずに既定の文面', async () => {
  const { agents } = setup();
  const c = agents.createCard({ title: 'plain', prompt: 'p' });
  agents.askOnce = async () => assert.fail('聞かない');
  const d = await agents.prDraft(c.id);
  assert.strictEqual(d.ai, false);
  assert.strictEqual(d.template, null);
  assert.deepStrictEqual(d.docs, []);
  assert.strictEqual(d.title, 'plain');
});

test('ベースブランチが進んだら「◯ コミット遅れ・コンフリクトの見込み」を出し、merge / rebase で追いつける', async () => {
  const { repo, store, agents } = setup();
  store.settings.permissionMode = 'bypassPermissions';
  const git = require('../src/git');
  const commitIn = (dir, file, text, msg) => {
    fs.writeFileSync(path.join(dir, file), text);
    execFileSync('git', ['add', file], { cwd: dir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg], { cwd: dir });
  };
  const make = async (title) => {
    const c = agents.createCard({ title, prompt: title });
    agents.start(c.id);
    await waitFor(() => c.status === 'review');
    commitIn(c.worktreePath, 'README.md', `hello from ${title}\n`, `task ${title}`);
    return c;
  };

  // 1) コンフリクトなしで取り込めるとき: 遅れを出し、merge で追いつくと消える
  const a = await make('a');
  await agents.checkBaseSync();
  assert.strictEqual(a.baseSync || null, null, '遅れていなければ出さない');
  commitIn(repo, 'other.txt', 'x\n', 'main other');
  commitIn(repo, 'other2.txt', 'y\n', 'main other2');
  await agents.checkBaseSync();
  assert.strictEqual(a.baseSync.behind, 2);
  assert.strictEqual(a.baseSync.base, 'main');
  assert.strictEqual(a.baseSync.conflict, false);
  const r = await agents.catchUpBase(a.id, 'merge');
  assert.ok(r.resolved);
  await waitFor(() => a.baseSync === null && !a.conflict);
  assert.ok(fs.existsSync(path.join(a.worktreePath, 'other2.txt')));
  assert.strictEqual(fs.readFileSync(path.join(a.worktreePath, 'README.md'), 'utf8'), 'hello from a\n');

  // 2) コンフリクトの見込みあり → merge で追いつく → エージェントが解消する
  commitIn(repo, 'README.md', 'hello from main 1\n', 'main 1');
  await agents.checkBaseSync();
  assert.strictEqual(a.baseSync.behind, 1);
  assert.strictEqual(a.baseSync.conflict, true);
  assert.deepStrictEqual(a.baseSync.files, ['README.md']);
  const r2 = await agents.catchUpBase(a.id, 'merge');
  assert.ok(r2.agent);
  assert.ok(a.conflict.catchUp);
  await waitFor(() => a.status === 'review' && !a.conflict);
  await waitFor(() => a.baseSync === null);
  assert.strictEqual(a.conflictResolved, null, '追いつきでは「もう一度マージ」の案内を出さない');
  const merged = fs.readFileSync(path.join(a.worktreePath, 'README.md'), 'utf8');
  assert.match(merged, /hello from a/);
  assert.match(merged, /hello from main 1/);
  assert.ok(!(await git.mergeInProgress(a.worktreePath)));

  // 3) rebase で追いつく（コンフリクトあり → エージェントが rebase を最後まで進める）
  const b = await make('b');
  commitIn(repo, 'README.md', 'hello from main 2\n', 'main 2');
  await agents.checkBaseSync();
  assert.strictEqual(b.baseSync.conflict, true);
  const r3 = await agents.catchUpBase(b.id, 'rebase');
  assert.ok(r3.agent);
  assert.ok(b.conflict.rebase);
  await waitFor(() => b.status === 'review' && !b.conflict);
  assert.ok(!(await git.rebaseInProgress(b.worktreePath)));
  assert.strictEqual(execFileSync('git', ['rev-list', '--count', `${b.branch}..main`], { cwd: repo }).toString().trim(), '0', 'main の上に積み直した');
  assert.strictEqual(execFileSync('git', ['rev-list', '--merges', '--count', `main..${b.branch}`], { cwd: repo }).toString().trim(), '0', 'マージコミットは作らない');

  // 4) コンフリクトなしの rebase
  const c = await make('c');
  commitIn(repo, 'other3.txt', 'z\n', 'main other3');
  const r4 = await agents.catchUpBase(c.id, 'rebase');
  assert.ok(r4.resolved);
  assert.ok(fs.existsSync(path.join(c.worktreePath, 'other3.txt')));
  assert.strictEqual(execFileSync('git', ['rev-list', '--count', `${c.branch}..main`], { cwd: repo }).toString().trim(), '0');

  // 5) 遅れていなければ何もしない。PR を出したブランチは rebase できない
  assert.ok((await agents.catchUpBase(c.id, 'merge')).upToDate);
  commitIn(repo, 'other4.txt', 'w\n', 'main other4');
  c.prUrl = 'https://github.com/o/r/pull/1';
  c.prState = 'OPEN';
  await assert.rejects(agents.catchUpBase(c.id, 'rebase'), /強制 push/);
});
