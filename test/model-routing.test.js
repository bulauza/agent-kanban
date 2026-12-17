// タスクに合わせてモデルを選ぶ（src/model-routing.js）: 仕様の確認で作業の種類を答えてもらい、合う段階のモデルに替えて開発を始める。
// 完了したら記録し、安いほうの段階で差し戻しが続いた種類は1段上げる
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const MR = require('../src/model-routing');

const FAKE_CLAUDE = path.join(__dirname, 'fake-claude.js');
const DAY = 24 * 60 * 60 * 1000;

function setup(extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-model-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo }).toString();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const bin = path.join(tmp, 'claude');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, claudePath: bin, maxParallel: 3, permissionMode: 'bypassPermissions', specCheck: true, learnNotes: false, autoModel: true, integration: 'merge', ...extra });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  const argsLog = path.join(tmp, 'args.log');
  return { tmp, repo, store, agents, g, argsLog };
}

function waitFor(pred, ms = 20000) {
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

function runs(argsLog) {
  if (!fs.existsSync(argsLog)) return [];
  return fs
    .readFileSync(argsLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((x) => x.kind === 'claude' && x.args.includes('stream-json'));
}
const modelArg = (args) => (args.includes('--model') ? args[args.indexOf('--model') + 1] : '');

test('model-routing: 返事から作業の種類の印を取り出す', () => {
  assert.deepStrictEqual(MR.extractKind('## 決まった仕様\n- a\n\n[[KIND:design]]'), { kind: 'design', text: '## 決まった仕様\n- a' });
  assert.strictEqual(MR.extractKind('[[ kind : Small ]] です').kind, 'small');
  assert.deepStrictEqual(MR.extractKind('[[KIND:huge]] x'), { kind: null, text: 'x' });
  assert.deepStrictEqual(MR.extractKind('印なし'), { kind: null, text: '印なし' });
  assert.match(MR.withKindNote('指示'), /^指示[\s\S]*\[\[KIND:small\]\][\s\S]*\[\[KIND:design\]\]/);
});

test('model-routing: エージェントの返事から段階を読み取る（3つそろわない・変な名前は使わない）', () => {
  assert.deepStrictEqual(MR.parseTiers('```model-tiers\n{"small": "gpt-5-mini", "normal": "gpt-5", "design": "gpt-5-codex"}\n```'), { small: 'gpt-5-mini', normal: 'gpt-5', design: 'gpt-5-codex' });
  assert.deepStrictEqual(MR.parseTiers('はい {"small":"a","normal":"a","design":"b"}'), { small: 'a', normal: 'a', design: 'b' });
  assert.strictEqual(MR.parseTiers('{"small":"a","normal":"b"}'), null);
  assert.strictEqual(MR.parseTiers('{"small":"a; rm -rf /","normal":"b","design":"c"}'), null);
  assert.strictEqual(MR.parseTiers('なし'), null);
  const t = { small: 'haiku', normal: 'sonnet', design: 'opus', at: 1000 };
  assert.strictEqual(MR.tierOfModel(t, 'Opus'), 'design');
  assert.strictEqual(MR.tierOfModel(t, 'gpt'), null);
  assert.strictEqual(MR.isStale(t, 7, 1000 + 6 * DAY), false);
  assert.strictEqual(MR.isStale(t, 7, 1000 + 7 * DAY), true);
  assert.strictEqual(MR.isStale(null, 7), true);
  assert.strictEqual(MR.cleanCheckDays('abc'), 7);
  assert.strictEqual(MR.cleanCheckDays(3), 3);
});

test('model-routing: 種類と同じ段階から始め、最近の差し戻しが続いたら1段ずつ上げる', () => {
  const now = 100 * DAY;
  const rec = (kind, tier, bad, at = now - DAY, agent = 'claude') => ({ kind, tier, agent, at, model: 'm', sendbacks: bad ? 1 : 0 });
  assert.deepStrictEqual(MR.pickTier('small', 'claude', [], now), { tier: 'small', raised: 0, from: null });
  assert.strictEqual(MR.pickTier('design', 'claude', [], now).tier, 'design');
  // 3件中1件だけ: 上げない
  assert.strictEqual(MR.pickTier('small', 'claude', [rec('small', 'small', true), rec('small', 'small', false), rec('small', 'small', false)], now).tier, 'small');
  // 3件中2件: ふつうへ
  const two = [rec('small', 'small', true), rec('small', 'small', false), rec('small', 'small', true)];
  assert.deepStrictEqual(MR.pickTier('small', 'claude', two, now), { tier: 'normal', raised: 1, from: { tier: 'small', bad: 2, n: 3 } });
  // ふつうでも続いたら、強いへ
  assert.strictEqual(MR.pickTier('small', 'claude', [...two, rec('small', 'normal', true), rec('small', 'normal', true)], now).tier, 'design');
  // ほかのエージェント・古い記録は数えない
  assert.strictEqual(MR.pickTier('small', 'codex', two, now).tier, 'small');
  assert.strictEqual(MR.pickTier('small', 'claude', two.map((r) => ({ ...r, at: now - 90 * DAY })), now).tier, 'small');
  // 差し戻しでモデルを替えたのも「よくなかった」に数える
  const switched = [{ ...rec('normal', 'normal', false), switchedTo: 'opus' }, { ...rec('normal', 'normal', false), switchedTo: 'opus' }];
  assert.strictEqual(MR.pickTier('normal', 'claude', switched, now).tier, 'design');
});

test('model-routing: 記録を .worktree-kanban/model-stats.json に足して、まとめる', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-mstats-'));
  assert.deepStrictEqual(MR.readStats(dir), []);
  MR.addRecord(dir, { at: Date.now(), kind: 'small', agent: 'claude', tier: 'small', model: 'haiku', sendbacks: 0 });
  MR.addRecord(dir, { at: Date.now(), kind: 'small', agent: 'claude', tier: 'small', model: 'haiku', sendbacks: 2, switchedTo: 'opus' });
  assert.strictEqual(MR.addRecord(dir, { kind: 'nope', tier: 'small' }), null);
  const rs = MR.readStats(dir);
  assert.strictEqual(rs.length, 2);
  assert.strictEqual(rs[1].switchedTo, 'opus');
  assert.ok(fs.existsSync(path.join(dir, '.worktree-kanban', 'model-stats.json')));
  assert.deepStrictEqual(MR.summarize(rs), [{ kind: 'small', tier: 'small', total: 2, clean: 1, switched: 1 }]);
});

test('仕様の確認で作業の種類を答えてもらい、その段階のモデルに替えて開発を始める。差し戻しと完了を記録する', async (t) => {
  const { agents, store, repo, argsLog } = setup();
  process.env.FAKE_ARGS_LOG = argsLog;
  t.after(() => delete process.env.FAKE_ARGS_LOG);
  const [c] = agents.createTask({ title: '文言の直し', prompt: 'ボタンの文言を直す', agent: 'claude' });
  assert.deepStrictEqual(c.autoModel, { state: 'judging' });
  assert.match(agents.firstPrompt(c), /作業の種類（モデルの振り分け）/);
  agents.start(c.id);
  await waitFor(() => c.autoModel.state === 'done' && c.status === 'review' && runs(argsLog).length >= 2);
  assert.strictEqual(c.autoModel.kind, 'small');
  assert.strictEqual(c.autoModel.tier, 'small');
  assert.strictEqual(c.model, 'haiku');
  assert.deepStrictEqual(store.settings.modelTiers.claude && [store.settings.modelTiers.claude.small, store.settings.modelTiers.claude.source], ['haiku', 'builtin']);
  const [first, second] = runs(argsLog);
  assert.strictEqual(modelArg(first.args), '', '種類を答えてもらうときは既定のモデル');
  assert.strictEqual(modelArg(second.args), 'haiku', '開発は種類に合うモデル');
  assert.ok(c.logs.some((l) => l.kind === 'system' && /作業の種類: 小さな直し → haiku/.test(l.text)));
  assert.ok(!c.logs.some((l) => /\[\[KIND:/.test(l.text)), '印は画面に出さない');
  assert.ok(!store.notifications.some((n) => n.cardId === c.id && n.kind === 'review' && n.t < c.autoModel.at), '種類を答えた時点ではレビュー待ちを知らせない');
  // 差し戻しでモデルを替える → 完了したら記録する
  agents.send(c.id, 'もっとしっかり直して', null, null, { model: 'opus' });
  assert.strictEqual(c.autoModel.sendbacks, 1);
  assert.strictEqual(c.autoModel.switchedTo, 'opus');
  await waitFor(() => c.status === 'review');
  await agents.complete(c.id);
  await waitFor(() => c.status === 'done');
  const rs = MR.readStats(repo);
  assert.strictEqual(rs.length, 1);
  assert.deepStrictEqual([rs[0].kind, rs[0].tier, rs[0].model, rs[0].sendbacks, rs[0].switchedTo], ['small', 'small', 'haiku', 1, 'opus']);
});

test('安いモデルで差し戻しが続いた種類は1段上のモデルにする。設定がオフ・モデルを選んだときは振り分けない', async () => {
  const { agents, store, repo } = setup();
  const now = Date.now();
  for (let i = 0; i < 2; i++) MR.addRecord(repo, { at: now - i, kind: 'small', agent: 'claude', tier: 'small', model: 'haiku', sendbacks: 1 });
  const [c] = agents.createTask({ title: '文言', prompt: '文言を直す', agent: 'claude' });
  agents.start(c.id);
  await waitFor(() => c.autoModel.state === 'done' && c.status === 'review');
  assert.strictEqual(c.autoModel.tier, 'normal');
  assert.strictEqual(c.model, 'sonnet');
  assert.match(c.autoModel.reason, /最近 2 件中 2 件が差し戻された/);
  // モデルを選んだとき・設定がオフのときは振り分けない
  const [picked] = agents.createTask({ title: 'x', prompt: 'x', agent: 'claude', model: 'opus' });
  assert.ok(!picked.autoModel);
  store.setRepoSettings(repo, { autoModel: false });
  const [off] = agents.createTask({ title: 'y', prompt: 'y', agent: 'claude' });
  assert.ok(!off.autoModel);
  assert.doesNotMatch(agents.firstPrompt(off), /作業の種類（モデルの振り分け）/);
});

test('段階の判定: Claude 以外はエージェントに聞いて覚える。定期チェックはオンのときだけ、日が経ったものを判定し直す', async () => {
  const { agents, store } = setup({ enabledAgents: ['claude', 'codex'] });
  const asked = [];
  agents.askOnce = async (agent, cwd, prompt) => {
    asked.push(agent);
    assert.match(prompt, /model-tiers/);
    return '```model-tiers\n{"small":"gpt-mini","normal":"gpt","design":"gpt-max"}\n```';
  };
  const t = await agents.modelTiersFor('codex');
  assert.deepStrictEqual([t.small, t.normal, t.design, t.source], ['gpt-mini', 'gpt', 'gpt-max', 'agent']);
  assert.deepStrictEqual(asked, ['codex']);
  // 覚えているので、もう一度は聞かない
  await agents.modelTiersFor('codex');
  assert.deepStrictEqual(asked, ['codex']);
  // 定期チェック: オフなら何もしない
  assert.deepStrictEqual(await agents.checkModelTiers(), []);
  store.settings.modelTierCheck = true;
  // まだ日が経っていない
  await agents.modelTiersFor('claude');
  assert.deepStrictEqual(await agents.checkModelTiers(), []);
  // 日が経った
  store.settings.modelTiers.codex.at -= 8 * DAY;
  const r = await agents.checkModelTiers();
  assert.deepStrictEqual(r, [{ agent: 'codex', ok: true, changed: false }]);
  assert.deepStrictEqual(asked, ['codex', 'codex']);
  // 読み取れない返事は、覚えているものを変えずにエラー
  agents.askOnce = async () => 'わかりません';
  const bad = await agents.checkModelTiers({ force: true, agents: ['codex'] });
  assert.strictEqual(bad[0].ok, false);
  assert.strictEqual(store.settings.modelTiers.codex.small, 'gpt-mini');
  const info = agents.modelRoutingInfo(store.settings.repoPath);
  assert.deepStrictEqual(Object.keys(info.tiers), ['claude', 'codex']);
  assert.strictEqual(info.check, true);
});
