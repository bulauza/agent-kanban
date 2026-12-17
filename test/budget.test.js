// タスクの予算（金額・時間）の上限: renderer/budget.js と、AgentManager の止める・知らせる処理
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Budget = require('../renderer/budget');
const { Store, REPO_SETTING_KEYS } = require('../src/store');
const { AgentManager } = require('../src/agent');

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-budget-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, maxParallel: 1 });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  // 本当には起動しない（起動されたプロンプトだけ覚える）
  const launched = [];
  agents.launch = async (c) => {
    launched.push(c.pendingPrompt);
  };
  const stopped = [];
  agents.stop = (id) => stopped.push(id);
  // レビューの列にいる、worktree のあるタスク
  const card = (extra = {}) => Object.assign(agents.createCard({ title: 'T', prompt: 'p' }), { status: 'review', worktreePath: path.join(tmp, 'wt'), branch: 'agent/x' }, extra);
  return { tmp, repo, store, agents, launched, stopped, card };
}

test('Budget: 入力の整え方と、タスク > プロジェクトの順の上限', () => {
  assert.strictEqual(Budget.cleanUsd('2.345'), 2.35);
  assert.strictEqual(Budget.cleanUsd(-1), 0);
  assert.strictEqual(Budget.cleanUsd('abc'), 0);
  assert.strictEqual(Budget.cleanMinutes('0.2'), 1);
  assert.strictEqual(Budget.cleanMinutes(''), 0);
  assert.strictEqual(Budget.cleanCardValue('', Budget.cleanUsd), null);
  assert.strictEqual(Budget.cleanCardValue(0, Budget.cleanUsd), 0);

  const project = { budgetUsd: 5, budgetMinutes: 30 };
  assert.deepStrictEqual(Budget.limitsOf({}, project), { usd: 5, minutes: 30, usdFrom: 'project', minutesFrom: 'project' });
  assert.deepStrictEqual(Budget.limitsOf({ budgetUsd: 0, budgetMinutes: 10 }, project), { usd: 0, minutes: 10, usdFrom: 'task', minutesFrom: 'task' });
  assert.strictEqual(Budget.overUsd({ costUsd: 5 }, { usd: 5 }), true);
  assert.strictEqual(Budget.overUsd({ costUsd: 4.99 }, { usd: 5 }), false);
  assert.strictEqual(Budget.overUsd({ costUsd: 100 }, { usd: 0 }), false, '0 は上限なし');

  const now = 1_000_000;
  assert.strictEqual(Budget.runMsOf({ runMs: 1000, status: 'running', startedAt: now - 500 }, now), 1500);
  assert.strictEqual(Budget.runMsOf({ runMs: 1000, status: 'review', startedAt: now - 500 }, now), 1000);
  assert.strictEqual(Budget.overMinutes({ status: 'running', startedAt: now - 60000 }, { minutes: 1 }, now), true);
  assert.ok(Budget.suggestRaise(5.2, 5) >= 10);
});

test('予算の上限はプロジェクトの設定に入る', () => {
  assert.ok(REPO_SETTING_KEYS.includes('budgetUsd'));
  assert.ok(REPO_SETTING_KEYS.includes('budgetMinutes'));
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  for (const ch of ['card:setBudget', 'card:continueBudget', 'card:dismissBudget']) assert.ok(main.includes(`handle('${ch}'`), ch);
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('budget.js') > 0 && html.indexOf('budget.js') < html.indexOf('renderer.js'));
});

test('金額の上限に届いたタスクは、次の起動（Pipeline の次の工程など）を止めて、上限を上げると同じ指示で続ける', () => {
  const { store, repo, agents, launched, card } = setup();
  store.setRepoSettings(repo, { budgetUsd: 1 });
  const c = card({ costUsd: 1.2 });
  agents.enqueue(c, '次の工程の指示', null, { progressFollow: true });
  assert.strictEqual(c.status, 'review', '起動せずにレビューへ戻す');
  assert.deepStrictEqual(launched, []);
  assert.strictEqual(c.budgetHold.usd, 1);
  assert.strictEqual(c.budgetHold.pending.prompt, '次の工程の指示');
  assert.ok(store.data.notifications.some((n) => n.kind === 'budget' && n.cardId === c.id));

  // 上限が今の金額以下のままでは続けられない
  assert.throws(() => agents.continueOverBudget(c.id, { usd: 1.1 }), /上限/);
  assert.strictEqual(c.status, 'review');

  const info = agents.continueOverBudget(c.id, { usd: 3 });
  assert.strictEqual(info.usd, 3);
  assert.strictEqual(c.budgetUsd, 3, 'タスクの上限として覚える');
  assert.strictEqual(c.budgetHold, null);
  assert.strictEqual(c.status, 'running');
  assert.deepStrictEqual(launched, ['次の工程の指示']);
  assert.strictEqual(c.progressFollow, true, '止めたときの指示の扱いも戻す');
});

test('上限を上げてから追加指示を送れば、そのまま動く。0 は上限なし、空はプロジェクトの設定に戻す', () => {
  const { store, repo, agents, launched, card } = setup();
  store.setRepoSettings(repo, { budgetUsd: 1 });
  const c = card({ costUsd: 2 });
  agents.enqueue(c, 'a');
  assert.ok(c.budgetHold);
  agents.setBudget(c.id, { usd: 0 });
  assert.strictEqual(agents.budgetLimits(c).usd, 0);
  agents.enqueue(c, 'b');
  assert.strictEqual(c.status, 'running');
  assert.strictEqual(c.budgetHold, null);
  assert.deepStrictEqual(launched, ['b']);

  agents.setBudget(c.id, { usd: null, minutes: 15 });
  assert.strictEqual('budgetUsd' in c, false);
  assert.deepStrictEqual(agents.budgetLimits(c), { usd: 1, minutes: 15, usdFrom: 'project', minutesFrom: 'task' });
});

test('動いている途中で金額が上限に届いたら止める（ターンの終わりなら止めずに終わらせる）', () => {
  const { agents, stopped, card } = setup();
  const c = card({ status: 'running', budgetUsd: 1, costUsd: 0 });
  agents.procs.set(c.id, {});
  // ACP の usage_update（作業の途中）
  agents.addSessionCost(c, { costUsd: 0 }, 's1', 1.5);
  assert.deepStrictEqual(stopped, [c.id]);
  assert.strictEqual(c.budgetHold.stopped, true);
  // 一度止めたら、続けて届いても二重には止めない
  agents.addSessionCost(c, { costUsd: 0, costSeen: 1.5 }, 's1', 2);
  assert.deepStrictEqual(stopped, [c.id]);

  const d = card({ status: 'running', budgetUsd: 1, costUsd: 0.5 });
  agents.procs.set(d.id, {});
  d.costUsd = 1.5;
  assert.strictEqual(agents.checkBudget(d, { turnOver: true }), true);
  assert.deepStrictEqual(stopped, [c.id], 'ターンの終わりは止めない');
  assert.ok(d.budgetHold && !d.budgetHold.stopped);
  // 止めた表示だけ消す
  agents.dismissBudgetHold(d.id);
  assert.strictEqual(d.budgetHold, null);
});

test('時間の目安を超えたら1回だけ知らせ、目安を変えたらまた知らせる。動いた時間はタスクに足していく', () => {
  const { store, repo, agents, card } = setup();
  store.setRepoSettings(repo, { budgetMinutes: 10 });
  const now = Date.now();
  const c = card({ status: 'running', startedAt: now - 11 * 60000 });
  const count = () => store.data.notifications.filter((n) => n.kind === 'budgetTime' && n.cardId === c.id).length;
  agents.checkBudgetTimes(now);
  assert.strictEqual(count(), 1);
  agents.checkBudgetTimes(now + 60000);
  assert.strictEqual(count(), 1, '同じ目安では1回だけ');
  agents.setBudget(c.id, { minutes: 20 });
  agents.checkBudgetTimes(now);
  assert.strictEqual(count(), 1, 'まだ 20 分を超えていない');
  agents.checkBudgetTimes(now + 10 * 60000);
  assert.strictEqual(count(), 2);

  // 実行が終わったら、動いた時間を足す（同じ実行は二重に足さない）
  const d = card({ status: 'running', startedAt: Date.now() - 5000 });
  agents.addRunTime(d);
  agents.addRunTime(d);
  assert.ok(d.runMs >= 5000 && d.runMs < 7000);
});

test('会話（チャット）は予算の対象にしない', () => {
  const { store, repo, agents } = setup();
  store.setRepoSettings(repo, { budgetUsd: 1 });
  const chat = { id: 'chat1', kind: 'chat', repoPath: repo, costUsd: 5, status: 'running' };
  assert.strictEqual(agents.checkBudget(chat), false);
  assert.strictEqual(agents.holdForBudget(chat), false);
});
