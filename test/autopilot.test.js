// 完了まで自動で進める（オートパイロット）: 仕様の確認だけ人、そのあとは テスト → 別のエージェントのレビュー → PR → CI → 自動マージ
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const Autopilot = require('../src/autopilot');
const I18n = require('../renderer/i18n');
const { isProxyChannel } = require('../src/remote');
const { PermissionServer } = require('../src/permission-server');

const FAKE = path.join(__dirname, 'fake-claude.js');
const posixOnly = { skip: process.platform === 'win32' };
const root = path.join(__dirname, '..');

function setup(settings = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-ap-'));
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
  // permissionMode: default → 偽の claude は書き込みのたびに承認を求める（自動なら止まらずに許される）
  Object.assign(store.settings, { repoPath: repo, claudePath: fakeBin, maxParallel: 4, specCheck: false, permissionMode: 'default', autopilot: true, ...settings });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  // PR・CI・マージはネットにつながないように差し替える
  const gh = { prs: 0, merged: 0, checks: { state: 'SUCCESS', total: 1, passed: 1, pending: 0, failed: [], ok: ['ci'] }, createError: null, mergeError: null };
  agents.createPullRequest = async (id) => {
    const c = store.card(id);
    if (gh.createError) throw new Error(gh.createError);
    gh.prs++;
    c.prUrl = 'https://github.com/o/r/pull/1';
    c.prBase = 'main';
    c.prState = 'OPEN';
    c.prMergedAt = null;
    return { url: c.prUrl, created: true };
  };
  agents.pullRequestState = async (c) => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: c.worktreePath, encoding: 'utf8' }).trim();
    if (gh.merged) return { state: 'MERGED', mergedAt: new Date().toISOString(), headRefOid: head, baseRefName: 'main', mergeable: null, checks: null };
    return { state: 'OPEN', mergedAt: null, headRefOid: head, baseRefName: 'main', mergeable: 'MERGEABLE', checks: gh.checks };
  };
  agents.mergePullRequest = async () => {
    if (gh.mergeError) throw new Error(gh.mergeError);
    gh.merged++;
  };
  const reviews = [];
  // レビューのほか、学んだこと・ADR の下書きも askOnce で頼むので、レビューだけを数える
  agents.askOnce = async (agent, cwd, prompt) => {
    if (!prompt.includes(Autopilot.REVIEW_OK)) return 'なし';
    reviews.push({ agent, prompt });
    return typeof agents.reviewReply === 'function' ? agents.reviewReply(reviews.length) : Autopilot.REVIEW_OK;
  };
  return { tmp, repo, store, agents, g, gh, reviews };
}

async function waitFor(pred, ms = 20000) {
  const t0 = Date.now();
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const logText = (c) => c.logs.map((l) => l.text).join('\n');

test('レビューの返事を読む: 印が CHANGES で指摘があれば直す。印がなければ通す', () => {
  assert.deepStrictEqual(Autopilot.parseReview('[[REVIEW:OK]]'), { ok: true, comments: '' });
  assert.deepStrictEqual(Autopilot.parseReview('[[REVIEW:CHANGES]]\n1. null を見ていない'), { ok: false, comments: '1. null を見ていない' });
  assert.strictEqual(Autopilot.parseReview('[[REVIEW:CHANGES]]').ok, true, '指摘が空なら通す');
  assert.strictEqual(Autopilot.parseReview('よさそうです').ok, true);
});

test('CI の結果から次にすることを決める: CI がなければ少し待ってからマージ', () => {
  const t = 1_000_000;
  assert.strictEqual(Autopilot.decideCi(null, t, t + 1000), 'wait');
  assert.strictEqual(Autopilot.decideCi({ state: 'NONE', total: 0, pending: 0 }, t, t + Autopilot.NO_CI_GRACE_MS), 'merge');
  assert.strictEqual(Autopilot.decideCi({ state: 'PENDING', total: 2, pending: 1 }, t, t + 10 ** 7), 'wait');
  assert.strictEqual(Autopilot.decideCi({ state: 'SUCCESS', total: 2, pending: 0 }, t, t), 'merge');
  assert.strictEqual(Autopilot.decideCi({ state: 'FAILURE', total: 2, pending: 0 }, t, t), 'fail');
  assert.strictEqual(Autopilot.decideCi({ state: 'ATTENTION', total: 2, pending: 0 }, t, t), 'attention');
});

test('設定は既定でオフ。オンのリポジトリで作ったタスクだけ自動になり、計画の確認は挟まない', () => {
  const ctx = setup({ autopilot: false, planGate: 'always' });
  assert.strictEqual(new Store(path.join(ctx.tmp, 'x', 'board.json')).repoSettings(ctx.repo).autopilot, false);
  const off = ctx.agents.createCard({ title: 'off', prompt: 'p', repoPath: ctx.repo });
  assert.ok(!off.autopilot);
  assert.ok(off.planGate, 'オフなら計画を挟む');
  ctx.store.setRepoSettings(ctx.repo, { autopilot: true });
  const on = ctx.agents.createCard({ title: 'on', prompt: 'p', repoPath: ctx.repo });
  assert.strictEqual(on.autopilot.stage, 'build');
  assert.ok(!on.planGate, '自動のときは計画を挟まない');
  const ro = ctx.agents.createCard({ title: 'ro', prompt: 'p', repoPath: ctx.repo, readOnly: true });
  assert.ok(!ro.autopilot, 'ソースを変えないタスクは自動にしない');
});

test('承認で止まらず、テスト → 別のエージェントのレビュー → PR → CI → マージまで進めて完了にする', posixOnly, async (t) => {
  const ctx = setup({ runScript: 'echo "=== 2 passed in 0.1s ==="' });
  // 偽の claude が承認を求められるように、承認のサーバーを立てる
  const server = new PermissionServer((p, s) => ctx.agents.requestPermission(p, s));
  await server.start();
  t.after(() => server.close());
  ctx.agents.setPermissionEndpoint(server.port, server.token);
  const c = ctx.agents.createCard({ title: 'A', prompt: 'hello', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.status === 'done');
  assert.strictEqual(card.autopilot.stage, 'done');
  assert.strictEqual(ctx.gh.prs, 1);
  assert.strictEqual(ctx.gh.merged, 1);
  assert.deepStrictEqual(card.permissions, []);
  const log = logText(card);
  assert.match(log, /完了まで自動: 自動で許可しました: Bash/);
  assert.match(log, /完了まで自動: 実行スクリプトが通りました/);
  assert.match(log, /完了まで自動: レビューで指摘はありませんでした/);
  assert.match(log, /完了まで自動: CI が通ったので、PR をマージします/);
  assert.match(log, /完了まで自動: マージまで終わりました/);
  // レビューは差分を渡して頼む
  assert.strictEqual(ctx.reviews.length, 1);
  assert.match(ctx.reviews[0].prompt, /\[\[REVIEW:OK\]\]/);
  assert.match(ctx.reviews[0].prompt, /```diff/);
  // 途中で「レビュー待ち」「承認待ち」の通知は出さない
  const kinds = ctx.store.notifications.filter((n) => n.cardId === c.id).map((n) => n.kind);
  assert.ok(!kinds.includes('permission'), kinds.join());
  assert.ok(!kinds.includes('awaiting'), kinds.join());
});

test('レビューで指摘があれば直させてから、もう一度テストとレビューを通す', posixOnly, async () => {
  const ctx = setup();
  ctx.agents.reviewReply = (n) => (n === 1 ? '[[REVIEW:CHANGES]]\n1. テストを足してください' : '[[REVIEW:OK]]');
  const c = ctx.agents.createCard({ title: 'B', prompt: 'hello', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.status === 'done');
  assert.strictEqual(ctx.reviews.length, 2);
  assert.strictEqual(card.autopilot.reviewRounds, 1);
  const log = logText(card);
  assert.match(log, /レビューで指摘があったので、直してもらいます（1\/3 回目）/);
  assert.match(log, /1\. テストを足してください/);
});

test('レビューの指摘が上限まで直らなければ、止めてレビュー待ちに戻し、知らせる', posixOnly, async () => {
  const ctx = setup();
  ctx.agents.reviewReply = () => '[[REVIEW:CHANGES]]\n1. まだだめです';
  const c = ctx.agents.createCard({ title: 'C', prompt: 'hello', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.autopilot.stage === 'stopped', 40000);
  assert.strictEqual(card.status, 'review');
  assert.strictEqual(card.autopilot.reviewRounds, Autopilot.MAX_REVIEW_ROUNDS);
  assert.strictEqual(ctx.reviews.length, Autopilot.MAX_REVIEW_ROUNDS + 1);
  assert.match(card.autopilot.reason, /レビューの指摘を 3 回直してもらいましたが/);
  assert.strictEqual(ctx.gh.prs, 0);
  assert.ok(ctx.store.notifications.some((n) => n.cardId === c.id && n.kind === 'failed' && /自動で進められませんでした/.test(n.title)));
  // 止まったあとは、承認を人に聞く
  assert.strictEqual(ctx.agents.autopilotActive(card), false);
  // 再開すると回数を数え直して、もう一度進める
  ctx.agents.reviewReply = () => '[[REVIEW:OK]]';
  ctx.agents.autopilotResume(c.id);
  await waitFor(() => card.status === 'done');
  assert.strictEqual(card.autopilot.stage, 'done');
});

test('テストが上限まで通らなければ止める（PR は作らない）', posixOnly, async () => {
  const ctx = setup({ runScript: 'echo boom; exit 3' });
  const c = ctx.agents.createCard({ title: 'D', prompt: 'hello', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.autopilot.stage === 'stopped', 40000);
  assert.strictEqual(card.autopilot.testRounds, Autopilot.MAX_TEST_ROUNDS);
  assert.match(card.autopilot.reason, /テストを 3 回直してもらいましたが/);
  assert.match(logText(card), /テストが通らなかったので、直してもらいます（1\/3 回目）/);
  assert.match(logText(card), /実行スクリプトが失敗しました（終了コード 3）/);
  assert.strictEqual(ctx.reviews.length, 0);
  assert.strictEqual(ctx.gh.prs, 0);
});

test('文章で質問して止まったら、人に聞かずに自分で決めて進めてもらう', posixOnly, async () => {
  const ctx = setup();
  const c = ctx.agents.createCard({ title: 'E', prompt: '[q] どうする', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.status === 'done');
  assert.match(logText(card), /質問には答えず、自分で決めて進めてもらいます（1\/3 回目）/);
  assert.ok(!ctx.store.notifications.some((n) => n.cardId === c.id && n.kind === 'awaiting'));
});

test('仕様の確認の質問は人に聞いて止まる。答えたら自動で最後まで進む', posixOnly, async () => {
  const ctx = setup({ specCheck: true });
  const c = ctx.agents.createCard({ title: 'F', prompt: '[vague] 何か作って', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.status === 'review' && card.specState === 'pending');
  assert.strictEqual(card.awaitingReply, true);
  assert.strictEqual(card.autopilot.stage, 'build');
  assert.strictEqual(ctx.reviews.length, 0);
  assert.strictEqual(ctx.agents.autopilotActive(card), false, '仕様の答えを待つあいだは自動で許さない');
  ctx.agents.send(c.id, '[spec-ok] 設定画面で');
  await waitFor(() => card.status === 'done');
  assert.strictEqual(card.autopilot.stage, 'done');
});

test('PR を作れなければ止めて知らせる', posixOnly, async () => {
  const ctx = setup();
  ctx.gh.createError = 'origin がありません';
  const c = ctx.agents.createCard({ title: 'G', prompt: 'hello', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.autopilot.stage === 'stopped');
  assert.strictEqual(card.status, 'review');
  assert.match(card.autopilot.reason, /PR を作れませんでした: origin がありません/);
});

test('CI がまだ動いていればマージせずに待ち、PR がコンフリクトしたら止める', posixOnly, async () => {
  const ctx = setup();
  ctx.gh.checks = { state: 'PENDING', total: 1, passed: 0, pending: 1, failed: [], ok: [] };
  const c = ctx.agents.createCard({ title: 'H', prompt: 'hello', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.autopilot.stage === 'ci');
  await ctx.agents.checkPullRequest(card);
  assert.strictEqual(ctx.gh.merged, 0);
  assert.strictEqual(card.status, 'review');
  const orig = ctx.agents.pullRequestState;
  ctx.agents.pullRequestState = async (x) => ({ ...(await orig(x)), mergeable: 'CONFLICTING' });
  await ctx.agents.checkPullRequest(card);
  assert.strictEqual(card.autopilot.stage, 'stopped');
  assert.match(card.autopilot.reason, /コンフリクト/);
  assert.strictEqual(ctx.gh.merged, 0);
});

test('自動を再開するボタンは、遠隔操作・API からも使える', () => {
  assert.ok(isProxyChannel('card:autopilotResume'));
  const { API_CHANNELS } = require('../src/api-server');
  assert.ok(API_CHANNELS.has('card:autopilotResume'));
  assert.match(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), /autopilotResume: \(id\) => call\('card:autopilotResume', id\)/);
  assert.match(fs.readFileSync(path.join(root, 'renderer/index.html'), 'utf8'), /locales\/autopilot\.js/);
});

test('完了まで自動の文言は4言語に訳され、差し込み名が一致する', () => {
  const keys = new Set();
  const re = /(?:^|[^A-Za-z0-9_$])tr\(\s*'((?:\\.|[^'\\])*)'/g;
  const unescape = (s) => s.replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');
  const renderer = fs.readFileSync(path.join(root, 'renderer/renderer.js'), 'utf8');
  const agent = fs.readFileSync(path.join(root, 'src/agent.js'), 'utf8');
  const parts = [
    fs.readFileSync(path.join(root, 'src/autopilot.js'), 'utf8'),
    renderer.slice(renderer.indexOf('function autopilotText('), renderer.indexOf('function mergeQueueChipHtml(')),
    renderer.split('\n').filter((l) => /autopilot|Autopilot/.test(l)).join('\n'),
    agent.split('\n').filter((l) => l.includes('完了まで自動')).join('\n'),
  ];
  for (const src of parts) for (const m of src.matchAll(re)) keys.add(unescape(m[1]));
  assert.ok(keys.size > 40, String(keys.size));
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const k of keys) {
    for (const lang of ['en', 'es', 'fr', 'zh']) {
      assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
      I18n.setLanguage(lang);
      assert.deepStrictEqual(ph(I18n.tr(k)), ph(k), k);
    }
  }
  I18n.setLanguage('ja');
});

test('サブタスクの提案は人に聞かずにそのまま分けて進め、最後まで自動で進める', posixOnly, async () => {
  const ctx = setup({ specCheck: true });
  const c = ctx.agents.createCard({ title: 'S', prompt: '[split-me] 大きい作業', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.status === 'done', 40000);
  assert.ok(!card.subtaskProposal);
  assert.strictEqual(card.subtasks.merge, 'auto');
  assert.ok(card.subtasks.items.every((x) => x.state === 'merged'), JSON.stringify(card.subtasks.items.map((x) => x.state)));
  assert.match(logText(card), /完了まで自動: Claude の提案のとおり、サブタスクに分けて進めます/);
  assert.ok(!ctx.store.notifications.some((n) => n.cardId === c.id && n.kind === 'awaiting'));
  assert.strictEqual(card.autopilot.stage, 'done');
});

test('CI の自動修正が上限に達したら止めて知らせる', posixOnly, async () => {
  const ctx = setup();
  ctx.gh.checks = { state: 'PENDING', total: 1, passed: 0, pending: 1, failed: [], ok: [] };
  const c = ctx.agents.createCard({ title: 'CI', prompt: 'hello', repoPath: ctx.repo });
  ctx.agents.start(c.id);
  const card = ctx.store.card(c.id);
  await waitFor(() => card.autopilot.stage === 'ci');
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: card.worktreePath, encoding: 'utf8' }).trim();
  ctx.gh.checks = { state: 'FAILURE', sha, total: 1, passed: 0, pending: 0, failed: [{ name: 'test', url: null }], ok: [] };
  card.ciFix = { sha: 'old', attempts: 3, running: false };
  await ctx.agents.checkPullRequest(card);
  assert.strictEqual(card.autopilot.stage, 'stopped');
  assert.match(card.autopilot.reason, /CI の自動修正を 3 回試しましたが/);
  assert.strictEqual(ctx.gh.merged, 0);
});

test('テスト・レビュー・PR の途中でアプリを終えたら、次の起動で止めて人に渡す。マージの途中なら CI の見張りに戻す', () => {
  const ctx = setup();
  const a = ctx.agents.createCard({ title: 'a', prompt: 'p', repoPath: ctx.repo });
  const b = ctx.agents.createCard({ title: 'b', prompt: 'p', repoPath: ctx.repo });
  Object.assign(a, { status: 'review', worktreePath: ctx.repo });
  Object.assign(b, { status: 'review', worktreePath: ctx.repo });
  a.autopilot.stage = 'review';
  b.autopilot.stage = 'merging';
  ctx.store.save();
  ctx.store.flush();
  const store2 = new Store(ctx.store.file || path.join(ctx.tmp, 'data', 'board.json'));
  Object.assign(store2.settings, ctx.store.settings);
  const agents2 = new AgentManager(store2, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(ctx.tmp, 'data', 'mcp'), nodeBin: process.execPath });
  assert.strictEqual(agents2.store.card(a.id).autopilot.stage, 'stopped');
  assert.match(agents2.store.card(a.id).autopilot.reason, /アプリの終了/);
  assert.strictEqual(agents2.store.card(b.id).autopilot.stage, 'ci');
});

test('gh で PR をマージする（マージコミット・ブランチは消さない）。失敗したら gh の言葉で知らせる', posixOnly, async () => {
  const gh = require('../src/gh');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-ghm-'));
  const log = path.join(tmp, 'args.log');
  const bin = path.join(tmp, 'gh');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${log}"\nif [ "$3" = "bad" ]; then echo "Pull request is not mergeable" >&2; exit 1; fi\n`, { mode: 0o755 });
  await gh.mergePullRequest({ url: 'https://github.com/o/r/pull/1', cwd: tmp, gh: bin });
  assert.strictEqual(fs.readFileSync(log, 'utf8').trim(), 'pr merge https://github.com/o/r/pull/1 --merge');
  await assert.rejects(gh.mergePullRequest({ url: 'bad', cwd: tmp, gh: bin }), /not mergeable/);
});
