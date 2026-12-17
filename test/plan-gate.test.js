// 計画を見てから実装させる（src/plan-gate.js と AgentManager の組み込み）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const PlanGate = require('../src/plan-gate');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const { PermissionServer } = require('../src/permission-server');

const FAKE = path.join(__dirname, 'fake-claude.js');

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-plan-'));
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
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  return { tmp, repo, store, agents };
}

function waitFor(pred, ms = 10000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (pred()) {
        clearInterval(iv);
        resolve();
      } else if (Date.now() - t0 > ms) {
        clearInterval(iv);
        reject(new Error('timeout'));
      }
    }, 20);
  });
}

test('危なさは指示の文から見る: 認証・お金・削除・マイグレーション・秘密情報は高、設定・公開 API は中', () => {
  assert.deepStrictEqual(PlanGate.estimateRisk('ログイン画面のパスワードリセットを直す'), { level: 'high', kinds: ['auth'] });
  assert.strictEqual(PlanGate.estimateRisk('users テーブルにカラムを追加するマイグレーション').level, 'high');
  assert.ok(PlanGate.estimateRisk('Stripe の決済で返金に対応').kinds.includes('money'));
  assert.ok(PlanGate.estimateRisk('古いデータを一括削除するバッチ').kinds.includes('delete'));
  assert.strictEqual(PlanGate.estimateRisk('.env の API キーを入れ替える').level, 'high');
  assert.strictEqual(PlanGate.estimateRisk('Dockerfile を直してデプロイを速くする').level, 'medium');
  assert.strictEqual(PlanGate.estimateRisk('公開 API の形を変える').level, 'medium');
  assert.deepStrictEqual(PlanGate.estimateRisk('README の誤字を直す'), { level: 'low', kinds: [] });
  assert.strictEqual(PlanGate.estimateRisk('トークン数をカードに出す').level, 'low', 'ただのトークンは認証と見なさない');
});

test('計画を挟むかは設定で決める: 挟まない（既定）・毎回・リスクが高そうなものだけ・カードで印を付けたものだけ', () => {
  assert.strictEqual(PlanGate.cleanMode(undefined), 'off');
  assert.strictEqual(PlanGate.cleanMode('nope'), 'off');
  assert.strictEqual(PlanGate.decide({ mode: 'off', flagged: true, text: 'ログイン' }), null);
  assert.strictEqual(PlanGate.decide({ mode: 'always', text: 'README' }).reason, 'always');
  assert.strictEqual(PlanGate.decide({ mode: 'risky', text: 'README の誤字' }), null);
  assert.strictEqual(PlanGate.decide({ mode: 'risky', text: 'Dockerfile を直す' }), null, '中は挟まない');
  assert.strictEqual(PlanGate.decide({ mode: 'risky', text: '認証を直す' }).reason, 'risky');
  assert.strictEqual(PlanGate.decide({ mode: 'flagged', text: '認証を直す' }), null);
  assert.strictEqual(PlanGate.decide({ mode: 'flagged', flagged: true, text: 'README' }).reason, 'flagged');
});

test('計画の印は1行目だけ見る。指示には 30（完了の条件）・46（リポジトリの地図）があれば材料として入れる', () => {
  assert.deepStrictEqual(PlanGate.extractPlan('[[PLAN]]\n## 変えるファイル'), { marked: true, text: '## 変えるファイル' });
  assert.deepStrictEqual(PlanGate.extractPlan('計画は [[PLAN]] で出します'), { marked: false, text: '計画は [[PLAN]] で出します' });
  const plain = PlanGate.withPlanNote('タスク', {});
  assert.match(plain, /## 変えるファイル/);
  assert.match(plain, /## 確かめ方/);
  assert.match(plain, /## 完了の条件/);
  assert.ok(!plain.includes('計画の材料'));
  const rich = PlanGate.withPlanNote('タスク', { checklist: { items: [{ text: 'テストが通る' }, { text: '画面に出る' }] }, repoMap: '# 地図\nsrc/ がアプリ本体' });
  assert.match(rich, /- テストが通る\n- 画面に出る/);
  assert.match(rich, /src\/ がアプリ本体/);
  const once = PlanGate.withPlanNote('タスク', { repoMap: '# 地図', mapIncluded: true });
  assert.ok(!once.includes('# 地図') && once.includes('最初に添えたリポジトリの地図'), '最初の指示に添えてあれば二重に渡さない');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-map-'));
  assert.strictEqual(PlanGate.readRepoMap(tmp), '');
  fs.mkdirSync(path.join(tmp, '.worktree-kanban'));
  fs.writeFileSync(path.join(tmp, '.worktree-kanban', 'map.md'), '# 地図\n');
  assert.strictEqual(PlanGate.readRepoMap(tmp), '# 地図');
  assert.match(PlanGate.buildApprovePrompt('# 新しい計画', { edited: true }), /人が計画を書き換えています[\s\S]*# 新しい計画/);
  assert.ok(!PlanGate.buildApprovePrompt('# 計画').includes('# 計画'), '書き換えていなければ計画を貼り直さない');
});

test('カードを作るとき: 設定と印に合わせて計画を挟む。予約で自動で始めるもの・ソースを変えないものには挟まない', () => {
  const { store, agents } = setup();
  assert.strictEqual(agents.createCard({ title: 'a', prompt: '認証を直す' }).planGate, undefined, '既定は挟まない');
  store.settings.planGate = 'risky';
  assert.strictEqual(agents.createCard({ title: 'b', prompt: 'README を直す' }).planGate, undefined);
  const risky = agents.createCard({ title: 'c', prompt: 'ログインの認証を直す' });
  assert.deepStrictEqual(risky.planGate, { state: 'planning', reason: 'risky', risk: { level: 'high', kinds: ['auth'] }, round: 0 });
  assert.strictEqual(agents.createCard({ title: 'd', prompt: 'ログインの認証を直す', skipSpecCheck: true }).planGate, undefined, '人が見ないで動くもの');
  assert.strictEqual(agents.createCard({ title: 'e', prompt: 'ログインの認証を調べる', readOnly: true }).planGate, undefined);
  store.settings.planGate = 'flagged';
  assert.strictEqual(agents.createCard({ title: 'f', prompt: '認証を直す' }).planGate, undefined);
  assert.strictEqual(agents.createTask({ title: 'g', prompt: 'README を直す', agent: 'claude', planReview: true })[0].planGate.reason, 'flagged');
  store.settings.planGate = 'always';
  const c = agents.createCard({ title: 'h', prompt: 'README を直す' });
  assert.strictEqual(c.planGate.reason, 'always');
  const p = agents.firstPrompt(c);
  assert.match(p, /実装を始める前に、計画を出して止まってください/);
  assert.ok(p.includes('[[PLAN]]'));
  assert.ok(!p.includes('[[SUBTASKS]]'), '計画を頼むときは、サブタスクの提案は頼まない');
});

test('計画を出して止まり、直す（指摘）→ 作り直し → 書き換えて OK で実装に進む。やめるで止まる', async () => {
  const { store, agents } = setup();
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);
  try {
    store.settings.planGate = 'always';
    const c = agents.createCard({ title: 'plan', prompt: '[plan] README に1行足す' });
    agents.start(c.id);
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.planGate.state, 'pending');
    assert.strictEqual(c.planGate.round, 1);
    assert.strictEqual(c.awaitingReply, true);
    assert.match(c.planGate.text, /^## 変えるファイル\n- README.md（最初の計画）/);
    assert.ok(!c.planGate.text.includes('[[PLAN]]'));
    assert.ok(!c.logs.some((l) => l.kind === 'text' && String(l.text).trimStart().startsWith('[[PLAN]]')), '印は画面に出さない');
    assert.ok(c.logs.some((l) => l.kind === 'text' && /^## 変えるファイル/.test(l.text)));
    assert.ok(!String(c.lastMessage).includes('[[PLAN]]'));
    assert.ok(c.logs.some((l) => l.kind === 'question' && /計画の確認/.test(l.text)));
    assert.ok(store.notifications.some((n) => n.kind === 'awaiting' && /計画の確認/.test(n.title)));
    assert.strictEqual(await agents.diff(c.id), '', 'まだファイルは変えていない');
    assert.strictEqual(agents.issueStatusKey(c), null, '計画の確認中はレビューにしない');
    assert.throws(() => agents.revisePlan(c.id, '  '), /直してほしい点/);

    // 直す: 指摘を書いて作り直してもらう
    agents.revisePlan(c.id, '[plan] [fix] テストも足して');
    assert.strictEqual(c.planGate.state, 'planning');
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.planGate.state, 'pending');
    assert.strictEqual(c.planGate.round, 2);
    assert.match(c.planGate.text, /直した計画/);

    // 書き換えて OK: 書き換えた計画で実装する
    assert.throws(() => agents.approvePlan(c.id, { text: '   ' }), /計画が空です/);
    const edited = `${c.planGate.text}\n- 人が足した行`;
    agents.approvePlan(c.id, { text: edited });
    assert.strictEqual(c.planGate.state, 'approved');
    assert.strictEqual(c.planGate.edited, true);
    assert.strictEqual(c.planGate.approvedText, edited);
    assert.match(c.pendingPrompt, /人が計画を書き換えています[\s\S]*人が足した行/);
    await waitFor(() => c.permissions.length === 1);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
    assert.strictEqual(c.planGate.state, 'approved');
    assert.strictEqual(c.awaitingReply, false);
    assert.notStrictEqual(await agents.diff(c.id), '', '実装した');
    assert.throws(() => agents.approvePlan(c.id), /確かめる計画はありません/);

    // やめる
    const d = agents.createCard({ title: 'stop', prompt: '[plan] README を消す' });
    agents.start(d.id);
    await waitFor(() => d.status === 'review' && d.planGate.state === 'pending');
    agents.cancelPlan(d.id);
    assert.strictEqual(d.planGate.state, 'cancelled');
    assert.strictEqual(d.awaitingReply, false);
    assert.strictEqual(d.status, 'review');
    assert.strictEqual(await agents.diff(d.id), '');
  } finally {
    server.close();
  }
});

test('計画の確認中に下の欄から文章で送ると、計画への指摘として作り直してもらう。OK だけなら計画を貼り直さない', async () => {
  const { store, agents } = setup();
  const server = new PermissionServer((p, s) => agents.requestPermission(p, s));
  await server.start();
  agents.setPermissionEndpoint(server.port, server.token);
  try {
    store.settings.planGate = 'always';
    const c = agents.createCard({ title: 'chat', prompt: '[plan] README に1行足す' });
    agents.start(c.id);
    await waitFor(() => c.status === 'review' && c.planGate.state === 'pending');
    agents.send(c.id, '[plan] [fix] もっと短く');
    assert.match(c.pendingPrompt, /計画への指摘です/);
    await waitFor(() => c.status === 'review' && c.planGate.round === 2);
    assert.strictEqual(c.planGate.state, 'pending');
    agents.approvePlan(c.id, { text: c.planGate.text });
    assert.strictEqual(c.planGate.edited, false, '同じ文なら書き換えていない');
    assert.match(c.pendingPrompt, /^計画を OK しました。この計画のとおりに/);
    await waitFor(() => c.permissions.length === 1);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
    await waitFor(() => c.status === 'review');
  } finally {
    server.close();
  }
});

test('モデルを自動で選ぶ設定と一緒のとき: 計画を先に出してもらい、OK したら作業の種類に合うモデルに替えて実装する', async () => {
  const { store, agents } = setup();
  Object.assign(store.settings, { planGate: 'always', specCheck: true, autoModel: true, permissionMode: 'bypassPermissions', learnNotes: false });
  const [c] = agents.createTask({ title: 'model', prompt: '[plan] README に1行足す', agent: 'claude' });
  assert.deepStrictEqual(c.autoModel, { state: 'judging' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  assert.strictEqual(c.planGate.state, 'pending', '計画が先');
  assert.deepStrictEqual(c.autoModel, { state: 'judging', kind: 'small' }, '種類は覚えておき、まだモデルは替えない');
  assert.ok(!c.model);
  agents.approvePlan(c.id);
  await waitFor(() => c.autoModel.state === 'done' && c.status === 'review' && c.planGate.state === 'approved');
  assert.strictEqual(c.model, 'haiku');
  assert.notStrictEqual(await agents.diff(c.id), '', '替えたモデルで実装した');
});
