// 優先度（高・中・低）: 待機中のタスクを始める順と、優先度の低いタスクに席を譲ってもらう動き
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const { PermissionServer } = require('../src/permission-server');
const Priority = require('../src/priority');

const FAKE = path.join(__dirname, 'fake-claude.js');

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-prio-'));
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
  Object.assign(store.settings, { repoPath: repo, claudePath: fakeBin, maxParallel: 1, specCheck: false });
  store.repoSettings(repo).specCheck = false;
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  return { tmp, repo, store, agents };
}

function waitFor(pred, ms = 15000) {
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

async function withServer(agents, fn) {
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);
  try {
    await fn();
  } finally {
    agents.stopAll();
    server.close();
  }
}

test('Priority: 値の整え方・始める順・席を譲るタスクの選び方', () => {
  assert.strictEqual(Priority.clean('HIGH'), 'high');
  assert.strictEqual(Priority.clean(''), 'normal');
  assert.strictEqual(Priority.clean('urgent'), 'normal');
  const q = [
    { id: 'l', priority: 'low', queuedAt: 1 },
    { id: 'n2', queuedAt: 3 },
    { id: 'h', priority: 'high', queuedAt: 4 },
    { id: 'n1', priority: 'normal', queuedAt: 2 },
  ];
  assert.deepStrictEqual([...q].sort((a, b) => Priority.compareQueue(a, b)).map((c) => c.id), ['h', 'n1', 'n2', 'l']);
  const running = [
    { id: 'n', startedAt: 5 },
    { id: 'l-old', priority: 'low', startedAt: 1 },
    { id: 'l-new', priority: 'low', startedAt: 9 },
    { id: 'h', priority: 'high', startedAt: 2 },
  ];
  // いちばん低いもののうち、いちばん新しく始めたもの
  assert.strictEqual(Priority.pickYield(running, 'high').id, 'l-new');
  assert.strictEqual(Priority.pickYield(running, 'normal').id, 'l-new');
  // 同じ優先度どうしでは譲らない
  assert.strictEqual(Priority.pickYield(running, 'low'), null);
  assert.strictEqual(Priority.pickYield([{ id: 'n' }], 'normal'), null);
});

test('上限で待っているタスクは、優先度の高い順に始める', async () => {
  const { store, agents } = setup();
  await withServer(agents, async () => {
    const a = agents.createCard({ title: 'A', prompt: '最初' });
    const low = agents.createCard({ title: 'L', prompt: '低い', priority: 'low' });
    const normal = agents.createCard({ title: 'N', prompt: 'ふつう' });
    const high = agents.createCard({ title: 'H', prompt: '急ぎ', priority: 'high' });
    assert.strictEqual(low.priority, 'low');
    assert.strictEqual(normal.priority, undefined, '「中」は持たない');
    agents.start(a.id);
    agents.start(low.id);
    agents.start(normal.id);
    agents.start(high.id);
    assert.deepStrictEqual([low, normal, high].map((c) => c.status), ['queued', 'queued', 'queued']);
    await waitFor(() => a.permissions.length === 1);
    agents.stop(a.id);
    await waitFor(() => a.status === 'review');
    assert.strictEqual(high.status, 'running', '優先度「高」が先');
    assert.strictEqual(normal.status, 'queued');
    // 待っているあいだに優先度を変えると、順番も変わる
    agents.setPriority(low.id, 'high');
    assert.strictEqual(low.priority, 'high');
    agents.setPriority(normal.id, 'normal');
    assert.strictEqual(normal.priority, undefined);
    await waitFor(() => high.permissions.length === 1);
    agents.stop(high.id);
    await waitFor(() => high.status === 'review');
    assert.strictEqual(low.status, 'running', '「高」に上げたほうが先');
    assert.strictEqual(normal.status, 'queued');
    assert.ok(!store.settings.yieldToHigh, '席を譲るのは初期値ではしない');
  });
});

test('設定がオンなら、優先度「高」のタスクのために低いタスクが一時停止し、あとで続きから再開する', async () => {
  const { store, agents } = setup();
  store.settings.yieldToHigh = true;
  await withServer(agents, async () => {
    const low = agents.createCard({ title: 'L', prompt: '低いタスク', priority: 'low' });
    agents.start(low.id);
    await waitFor(() => low.permissions.length === 1 && low.sessionId);
    const session = low.sessionId;
    // 同じ優先度・低い優先度のタスクでは譲らない
    const normal = agents.createCard({ title: 'N', prompt: 'ふつう' });
    const high = agents.createCard({ title: 'H', prompt: '急ぎのタスク', priority: 'high' });
    agents.start(normal.id);
    agents.start(high.id);
    await waitFor(() => high.status === 'running');
    // 低いタスクは順番待ちに戻り、「中」より後ろではなく自分の順番（待ち始めた順）で待つ
    assert.strictEqual(low.status, 'queued');
    assert.ok(low.paused, '一時停止の印');
    assert.strictEqual(low.yielding, undefined);
    assert.strictEqual(normal.status, 'queued', '「中」は「低」を止めない（設定は「高」だけ）');
    assert.ok(low.logs.some((l) => l.kind === 'system' && /席を譲る/.test(l.text)));
    assert.ok(high.logs.some((l) => l.kind === 'system' && /一時停止してもらい/.test(l.text)));
    // 「高」が終わったら、待ち始めた順で「中」→「低」
    await waitFor(() => high.permissions.length === 1);
    agents.answerPermission(high.id, high.permissions[0].id, 'allow');
    await waitFor(() => high.status === 'review');
    await waitFor(() => normal.status === 'running');
    assert.strictEqual(low.status, 'queued');
    await waitFor(() => normal.permissions.length === 1);
    agents.answerPermission(normal.id, normal.permissions[0].id, 'allow');
    await waitFor(() => low.status === 'running');
    assert.strictEqual(low.paused, undefined, '動き出したら印を消す');
    await waitFor(() => low.permissions.length === 1);
    assert.match(low.lastPromptSent, /席を譲るため、作業を一時停止していました/);
    assert.strictEqual(low.sessionId, session, '同じ会話の続き');
    agents.answerPermission(low.id, low.permissions[0].id, 'allow');
    await waitFor(() => low.status === 'review');
  });
});

test('「今すぐ始める」: 優先度の低い実行中のタスクに席を譲ってもらう。自分で止めたら戻さない', async () => {
  const { agents } = setup();
  await withServer(agents, async () => {
    const run = agents.createCard({ title: 'R', prompt: '実行中', priority: 'normal' });
    agents.start(run.id);
    await waitFor(() => run.permissions.length === 1);
    const n = agents.createCard({ title: 'N', prompt: '待っている' });
    agents.start(n.id);
    assert.strictEqual(n.status, 'queued');
    // 同じ優先度のタスクしか動いていなければ、譲ってもらえない
    assert.throws(() => agents.startNow(n.id), /席を譲れる/);
    assert.throws(() => agents.startNow(run.id), /順番を待っているタスクではありません/);
    const h = agents.createCard({ title: 'H', prompt: '急ぎ' });
    agents.start(h.id);
    agents.setPriority(h.id, 'high');
    assert.strictEqual(h.status, 'queued', '設定がオフなら勝手には止めない');
    assert.strictEqual(run.status, 'running');
    agents.startNow(h.id);
    await waitFor(() => h.status === 'running');
    assert.strictEqual(run.status, 'queued');
    assert.strictEqual(n.status, 'queued');
    // 譲って待っているタスクを自分で止めたら、レビューに回して戻さない
    agents.stop(run.id);
    assert.strictEqual(run.status, 'review');
    assert.strictEqual(run.paused, undefined);
  });
});
