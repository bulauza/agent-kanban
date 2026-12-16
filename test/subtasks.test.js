// サブタスク: 親のブランチから分けて動かし、終わったものから親のブランチにマージして、最後に親が仕上げる
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const Subtasks = require('../src/subtasks');

const FAKE_CLAUDE = path.join(__dirname, 'fake-claude.js');

function setup(extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-sub-'));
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
  Object.assign(store.settings, { repoPath: repo, claudePath: bin, maxParallel: 3, permissionMode: 'bypassPermissions', specCheck: false, ...extra });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  return { tmp, repo, store, agents, g };
}

function waitFor(pred, ms = 20000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      let v;
      try {
        v = pred();
      } catch (err) {
        clearInterval(iv);
        return reject(err);
      }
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

test('subtasks: 一覧を整える（key の重なり・知らない after・循環）', () => {
  const items = Subtasks.cleanItems([
    { key: 'a', title: 'A', prompt: 'a', after: ['b', 'zz', 'a'] },
    { key: 'a', title: 'B', prompt: 'b', after: ['a'] },
    { title: '', prompt: '' },
  ]);
  assert.deepStrictEqual(items.map((x) => x.key), ['a', 'a-2']);
  assert.deepStrictEqual(items[0].after, []);
  assert.deepStrictEqual(items[1].after, ['a']);
  const cyc = Subtasks.cleanItems([
    { key: 'x', title: 'X', after: ['y'] },
    { key: 'y', title: 'Y', after: ['x'] },
  ]);
  assert.deepStrictEqual(cyc.map((x) => x.after), [[], ['x']]);
  const ex = Subtasks.extractSubtasks('[[SUBTASKS]]\n説明\n```subtasks\n[{"key":"k","title":"T","prompt":"p"}]\n```');
  assert.strictEqual(ex.marked, true);
  assert.strictEqual(ex.text, '説明');
  assert.strictEqual(ex.items[0].key, 'k');
  // 順番が返ってこなければ直列にする
  const plan = Subtasks.applyPlan([{ key: 'a', title: 'A', prompt: 'a', after: [], state: 'pending' }, { key: 'b', title: 'B', prompt: 'b', after: [], state: 'pending' }], null);
  assert.deepStrictEqual(plan.map((x) => x.after), [[], ['a']]);
  assert.strictEqual(plan[0].state, 'pending');
});

test('サブタスク: 手動で決めたサブタスクを、順番どおりに動かして親のブランチにマージし、親が仕上げる', async () => {
  const { agents, store, g } = setup();
  const [p] = agents.createTask({ title: '大きな作業 [serial]', prompt: '大きな作業をする [serial]', agent: 'claude' });
  agents.setSubtasks(p.id, { items: [{ title: '下準備', prompt: '下準備をする' }, { title: '本体', prompt: '本体を作る' }] });
  assert.strictEqual(p.subtasks.phase, 'plan');
  assert.strictEqual(p.subtasks.merge, 'auto');
  agents.start(p.id);
  // 順番が決まって、1つ目だけが動き出す（直列）
  await waitFor(() => p.subtasks.phase === 'run');
  assert.deepStrictEqual(p.subtasks.items.map((x) => x.after), [[], ['s1']]);
  await waitFor(() => p.subtasks.items[0].state !== 'pending');
  assert.strictEqual(p.subtasks.items[1].state, 'pending');
  const first = store.card(p.subtasks.items[0].cardId);
  assert.strictEqual(first.subtaskOf.parent, p.id);
  await waitFor(() => first.branch);
  assert.strictEqual(first.baseBranch, p.branch);
  // マージ・PR はサブタスクからはできない
  await waitFor(() => p.subtasks.items[0].state === 'merged');
  assert.ok(!store.card(first.id), 'マージしたサブタスクのカードは片付ける');
  await waitFor(() => p.subtasks.items[1].state === 'merged');
  // すべてマージしたら、親が仕上げてからレビューへ
  await waitFor(() => p.subtasks.phase === 'done' && p.status === 'review');
  const log = g('log', '--oneline', p.branch);
  assert.match(log, /Merge subtask: 下準備/);
  assert.match(log, /Merge subtask: 本体/);
  assert.ok((p.logs || []).some((l) => l.kind === 'user' && /このタスクのブランチにマージしました/.test(l.text)));
  // 仕上げが終わったので、親はマージできる
  const r = await agents.merge(p.id, { target: 'main' });
  assert.ok(r.merged);
});

test('サブタスク: 提案を受けて分け、同じファイルのコンフリクトは親が解消する', async () => {
  // 提案は、開発を始める前の相談（仕様の確認）の一部として頼む
  const { agents, store, g } = setup({ specCheck: true });
  const [p] = agents.createTask({ title: '分けたい作業', prompt: '画面と API を作る [split-me]', agent: 'claude' });
  agents.start(p.id);
  await waitFor(() => p.subtaskProposal && p.status === 'review');
  assert.strictEqual(p.awaitingReply, true);
  assert.strictEqual(p.subtaskProposal.items.length, 2);
  assert.strictEqual(p.specState, 'settled');
  assert.ok(!/\[\[SUBTASKS\]\]|```subtasks/.test(p.lastText), '印とブロックは画面に出さない');
  assert.ok(store.notifications.some((n) => n.cardId === p.id && /サブタスクの提案/.test(n.title)));
  await agents.acceptSubtasks(p.id, { merge: 'auto' });
  assert.strictEqual(p.subtaskProposal, null);
  // 並列に2つ動き、2つ目のマージで shared.txt がコンフリクトする → 親が解消して先へ進む
  await waitFor(() => p.subtasks.phase === 'done' && p.status === 'review', 30000);
  assert.deepStrictEqual(p.subtasks.items.map((x) => x.state), ['merged', 'merged']);
  assert.ok((p.logs || []).some((l) => /コンフリクトしました/.test(l.text)));
  assert.ok(!p.conflict);
  const shared = g('show', `${p.branch}:shared.txt`);
  assert.ok(!/<<<<<<<|>>>>>>>/.test(shared));
});

test('委託: 指示に出てくるエージェントの名前を見つけ、名前・ID から動かすエージェントを決める', () => {
  const choices = [
    { ref: 'custom:x1', names: ['Codex Astra'] },
    { ref: 'claude', names: ['claude', 'Claude Code', 'Claude'] },
    { ref: 'pi', names: ['pi', 'Pi'] },
  ];
  assert.deepStrictEqual(Subtasks.mentionedAgents('ここは codex-astra でやって、UI は claude-opus で', choices), ['custom:x1', 'claude']);
  assert.deepStrictEqual(Subtasks.mentionedAgents('API を直す', choices), [], '単語の途中（api の pi）では合わせない');
  const items = Subtasks.cleanItems([{ key: 'a', title: 'A', prompt: 'a', agent: 'codex-astra', model: 'x' }, { key: 'b', title: 'B', prompt: 'b', model: 'x' }]);
  assert.strictEqual(items[0].delegate, 'codex-astra');
  assert.strictEqual(items[0].model, 'x');
  assert.ok(!('model' in items[1]), '任せる先がなければモデルは持たない');
  const note = Subtasks.buildDelegateNote([{ ref: 'custom:x1', label: 'カスタムエージェント「Codex Astra」', detail: 'Codex CLI' }]);
  assert.ok(note.includes('[[SUBTASKS]]') && note.includes('`custom:x1`'));

  const { agents } = setup({ enabledAgents: ['claude', 'codex'], customAgents: [{ id: 'x1', name: 'codex-astra', agent: 'codex', model: 'gpt-astra' }, { id: 'x2', name: 'off', agent: 'gemini' }] });
  const r = agents.resolveDelegate('Codex Astra');
  assert.deepStrictEqual([r.ref, r.agent, r.model, r.persona.name], ['custom:x1', 'codex', 'gpt-astra', 'codex-astra']);
  assert.deepStrictEqual(Object.values(agents.resolveDelegate('claude', undefined, 'opus')).slice(0, 3), ['claude', 'claude', 'opus']);
  assert.strictEqual(agents.resolveDelegate('Codex CLI').agent, 'codex');
  assert.strictEqual(agents.resolveDelegate('off'), null, '元の CLI を使わない設定のカスタムエージェントは任せない');
  assert.strictEqual(agents.resolveDelegate('gemini'), null, '使わない設定のエージェントは任せない');
  assert.strictEqual(agents.resolveDelegate('nobody'), null);
});

test('委託: 「ここは codex-astra でやって」で、その作業をサブタスクにして指定のエージェントで動かし、確認なしで始める', async () => {
  // 偽の CLI は claude なので、カスタムエージェント codex-astra の元も claude にする（モデル・プロフィールが写ることを見る）
  const { agents, store, g } = setup({ customAgents: [{ id: 'astra', name: 'codex-astra', agent: 'claude', model: 'astra-model' }] });
  const [p] = agents.createTask({ title: '委託する作業', prompt: 'API は codex-astra でやって。画面は自分で [delegate]', agent: 'claude' });
  agents.start(p.id);
  await waitFor(() => p.subtasks && p.subtasks.items.some((x) => x.cardId));
  assert.strictEqual(p.subtaskProposal, null, '提案にせず、すぐに動かし始める');
  assert.strictEqual(p.subtasks.items[0].delegate, 'custom:astra', '名前は ID にそろえる');
  assert.ok(!p.subtasks.items[1].delegate);
  const kid = store.card(p.subtasks.items[0].cardId);
  assert.deepStrictEqual([kid.agent, kid.model, kid.persona && kid.persona.name], ['claude', 'astra-model', 'codex-astra']);
  assert.ok(p.logs.some((l) => /指定されたエージェントに作業を任せます/.test(l.text)));
  await waitFor(() => p.subtasks.phase === 'done' && p.status === 'review', 30000);
  assert.deepStrictEqual(p.subtasks.items.map((x) => x.state), ['merged', 'merged']);
  assert.ok(g('log', '--oneline', p.branch).length > 0);
  // 名前が出てこない指示では、委託の指示を付けない
  const [q] = agents.createTask({ title: 'ふつう', prompt: 'README を直す', agent: 'claude' });
  assert.ok(!agents.firstPrompt(q).includes('# 作業の委託'));
});

test('subtasks: 2回目以降のサブタスクは新しい回として足し、key を前の回と重ならないようにする', () => {
  const st = { items: [{ key: 'api', title: 'API', prompt: 'a', after: [], state: 'merged' }, { key: 'ui', title: '画面', prompt: 'u', after: ['api'], state: 'merged' }], phase: 'done' };
  assert.strictEqual(Subtasks.currentRound(st), 1);
  const next = Subtasks.nextRound(st, Subtasks.cleanItems([{ key: 'api', title: 'API2', prompt: 'a2' }, { key: 'docs', title: 'Docs', prompt: 'd', after: ['api'] }]));
  assert.strictEqual(next.round, 2);
  assert.deepStrictEqual(next.items.map((x) => x.key), ['api-r2', 'docs']);
  assert.deepStrictEqual(next.items[1].after, ['api-r2']);
  assert.ok(next.items.every((x) => x.round === 2 && x.state === 'pending'));
  const st2 = { ...st, items: [...st.items, ...next.items], round: 2 };
  assert.deepStrictEqual(Subtasks.roundItems(st2).map((x) => x.key), ['api-r2', 'docs']);
  assert.deepStrictEqual(Subtasks.roundItems(st2, 1).map((x) => x.key), ['api', 'ui']);
  // 仕上げの報告は今の回の分だけ
  st2.items[2].state = 'merged';
  st2.items[3].state = 'skipped';
  const fin = Subtasks.buildFinishPrompt({ subtasks: st2, prompt: 'p' });
  assert.match(fin, /サブタスク（1 個）/);
  assert.match(fin, /### API2/);
  assert.doesNotMatch(fin, /### 画面/);
  // 追加の指示に付けるルール
  assert.match(Subtasks.withFollowProposeNote('つづけて'), /^つづけて\n\n---\n\n# この指示をサブタスクに分けるか/);
  assert.doesNotMatch(Subtasks.withFollowProposeNote('つづけて'), /前に分けたサブタスク/);
  assert.match(Subtasks.withFollowProposeNote('つづけて', { hadSubtasks: true }), /前に分けたサブタスクは、すべて終わっています/);
});

test('サブタスク: 同じカードで追加の指示を送るたびに、サブタスクに分けて進められる（前の回は残し、新しい回として足す）', async () => {
  const { agents, store } = setup();
  const [p] = agents.createTask({ title: '続けて頼む作業', prompt: '最初の作業 [split-me]', agent: 'claude' });
  agents.start(p.id);
  // 最初の指示では（仕様の確認をしない設定なので）提案を頼まない
  await waitFor(() => p.status === 'review');
  assert.ok(!p.subtaskProposal);
  // 1回目の追加の指示: 提案 → サブタスクで進める
  agents.send(p.id, '画面と API を足して [split-me]');
  await waitFor(() => p.subtaskProposal && p.status === 'review');
  assert.ok(!/この指示をサブタスクに分けるか/.test(p.lastPromptSent || ''), 'ルールはログ・チェックポイントに残さない');
  await agents.acceptSubtasks(p.id, { merge: 'auto' });
  await waitFor(() => p.subtasks.phase === 'done' && p.status === 'review', 30000);
  assert.deepStrictEqual(p.subtasks.items.map((x) => x.key), ['api', 'ui']);
  // 2回目の追加の指示: もう一度提案 → 前の回を残したまま足す
  agents.send(p.id, 'もう一度、画面と API を足して [split-me]');
  await waitFor(() => p.subtaskProposal && p.status === 'review');
  await agents.acceptSubtasks(p.id, { merge: 'auto' });
  assert.strictEqual(p.subtasks.round, 2);
  assert.deepStrictEqual(p.subtasks.items.map((x) => x.key), ['api', 'ui', 'api-r2', 'ui-r2']);
  const kid = await waitFor(() => p.subtasks.items[2].cardId && store.card(p.subtasks.items[2].cardId));
  assert.strictEqual(kid.subtaskOf.parent, p.id);
  await waitFor(() => p.subtasks.phase === 'done' && p.status === 'review', 40000);
  assert.deepStrictEqual(p.subtasks.items.map((x) => x.state), ['merged', 'merged', 'merged', 'merged']);
  // 仕上げは今の回の分だけ
  const finish = [...(p.logs || [])].reverse().find((l) => l.kind === 'user' && /このタスクのブランチにマージしました/.test(l.text));
  assert.match(finish.text, /サブタスク（2 個）/);
});

test('サブタスク: 「確かめてからマージ」では、取り込むまで親のブランチに入れない', async () => {
  const { agents, store } = setup();
  const [p] = agents.createTask({ title: '確かめる作業', prompt: '作業する', agent: 'claude' });
  agents.setSubtasks(p.id, { items: [{ title: 'ひとつ', prompt: 'ひとつ作る' }], merge: 'review' });
  agents.start(p.id);
  await waitFor(() => p.subtasks.items[0].cardId);
  const k = store.card(p.subtasks.items[0].cardId);
  await waitFor(() => k.status === 'review');
  await new Promise((r) => setTimeout(r, 200));
  assert.strictEqual(p.subtasks.items[0].state, 'running');
  await assert.rejects(() => agents.merge(k.id, { target: 'main' }), /親のタスク/);
  await assert.rejects(() => agents.merge(p.id, { target: 'main' }), /サブタスク/);
  assert.ok(store.notifications.some((n) => n.cardId === k.id && /サブタスクの確認/.test(n.title)));
  await agents.approveSubtask(k.id);
  await waitFor(() => p.subtasks.phase === 'done' && p.status === 'review');
});

test('サブタスク: Issue のサブIssue をサブタスクにする / 提案を受けるときにサブIssue を作る', async () => {
  const { agents } = setup();
  agents.fetchIssue = async (_r, n) => ({ number: n, title: `Issue ${n}`, body: `本文 ${n}`, url: `https://github.com/o/r/issues/${n}`, state: 'open', labels: [], comments: [] });
  agents.fetchSubIssues = async (_r, n) => (n === 10 ? [{ number: 11, title: 'Issue 11', state: 'open', url: 'u11' }, { number: 12, title: 'Issue 12', state: 'closed', url: 'u12' }] : []);
  const { cards } = await agents.createFromIssues({ numbers: '10, 20', agent: 'claude' });
  const [a, b] = cards;
  assert.deepStrictEqual(a.subtasks.items.map((x) => x.issue.number), [11]);
  assert.strictEqual(a.subtasks.phase, 'plan');
  assert.ok(!b.subtasks);
  // サブIssue の PR 本文には Closes が入る（マージしたもの）
  a.subtasks.items[0].state = 'merged';
  assert.match(agents.prDefaults(a).body, /Closes #10[\s\S]*Closes #11/);
  // 提案を受けるときに、サブIssue を作る
  const made = [];
  agents.createSubIssue = async (_r, parent, { title }) => {
    made.push([parent, title]);
    return { number: 100 + made.length, title, url: `u${100 + made.length}` };
  };
  b.status = 'review';
  b.worktreePath = '/nonexistent';
  b.subtaskProposal = { items: Subtasks.cleanItems([{ key: 'x', title: 'X', prompt: 'x' }]), at: Date.now() };
  agents.advanceSubtasks = async () => {};
  await agents.acceptSubtasks(b.id, { createIssues: true });
  assert.deepStrictEqual(made, [[20, 'X']]);
  assert.strictEqual(b.subtasks.items[0].issue.number, 101);
});

test('サブタスク: 提案に「分けずに進める」と答えると、このタスクのまま進める', async () => {
  const { agents } = setup({ specCheck: true });
  const [p] = agents.createTask({ title: '分けない作業', prompt: '作る [split-me]', agent: 'claude' });
  agents.start(p.id);
  await waitFor(() => p.subtaskProposal && p.status === 'review');
  agents.declineSubtasks(p.id);
  assert.strictEqual(p.subtaskProposal, null);
  await waitFor(() => p.status === 'review' && !p.awaitingReply);
  assert.ok(!p.subtasks);
  assert.ok((p.logs || []).some((l) => l.kind === 'user' && /サブタスクに分けずに/.test(l.text)));
  // Pipeline・競争・サブタスク自身は分けない
  assert.throws(() => agents.setSubtasks(p.id, { items: [{ title: 'x' }] }), /開始前/);
});

test('サブタスク: サブタスクだけ開始すると、親は動かさずにそのサブタスクだけ動き、レビューで止まる。状態はドラッグで変える', async () => {
  const { agents, store, g } = setup();
  const [p] = agents.createTask({ title: '手で進める作業', prompt: '全体の作業 [manual]', agent: 'claude' });
  agents.setSubtasks(p.id, { items: [{ title: 'ひとつめ', prompt: 'ひとつめを作る' }, { title: 'ふたつめ', prompt: 'ふたつめを作る' }, { title: 'みっつめ', prompt: 'みっつめを作る' }] });
  // 開始前の親では、開始以外の移動はできない
  await assert.rejects(() => agents.moveSubtask(p.id, 's1', 'done'), /開始する前/);
  await agents.startSubtaskOnly(p.id, 's2');
  assert.ok(p.worktreePath && p.branch, '親のブランチだけ作る');
  assert.strictEqual(p.status, 'review');
  assert.strictEqual(p.subtasks.phase, 'run');
  assert.strictEqual(p.subtasks.auto, false);
  const item = p.subtasks.items[1];
  assert.strictEqual(item.state, 'running');
  assert.ok(item.manual);
  const k = store.card(item.cardId);
  await waitFor(() => k.status === 'review');
  await new Promise((r) => setTimeout(r, 200));
  // ほかのサブタスクは始めない・自動でマージしない・親のエージェントは動かない
  assert.deepStrictEqual(p.subtasks.items.map((x) => x.state), ['pending', 'running', 'pending']);
  assert.ok(!p.sessionId);
  assert.ok(!/Merge subtask/.test(g('log', '--oneline', p.branch)));
  // 取り込むと親のブランチにマージするが、状態はレビューのまま（完了へはドラッグで動かす）
  await agents.approveSubtask(k.id);
  await waitFor(() => item.state === 'review');
  assert.ok(item.merged);
  assert.ok(!store.card(k.id));
  assert.match(g('log', '--oneline', p.branch), /Merge subtask: ふたつめ/);
  await agents.moveSubtask(p.id, 's2', 'done');
  assert.strictEqual(item.state, 'merged');
  // 完了から戻せる・戻したものはもう一度完了にできる
  await agents.moveSubtask(p.id, 's2', 'review');
  assert.strictEqual(item.state, 'review');
  await agents.moveSubtask(p.id, 's2', 'done');
  // 親は、サブタスクが残っているあいだは完了にできない
  assert.throws(() => agents.moveCard(p.id, 'done'), /サブタスクが残っています/);
  // 3つめは取り込まずに完了にする（カードは片付ける）
  await agents.startSubtaskOnly(p.id, 's3');
  const k3 = store.card(p.subtasks.items[2].cardId);
  await waitFor(() => k3.status === 'review');
  await agents.moveSubtask(p.id, 's3', 'done');
  assert.strictEqual(p.subtasks.items[2].state, 'done');
  assert.ok(!store.card(k3.id));
  // 1つめは始めずに完了にする → すべて完了したので、親が（全体の指示つきで）仕上げてからレビューへ
  await agents.moveSubtask(p.id, 's1', 'done');
  assert.strictEqual(p.subtasks.phase, 'done');
  await waitFor(() => p.status === 'review' && p.sessionId);
  const fin = (p.logs || []).find((l) => l.kind === 'user' && /このタスクのブランチにマージしました/.test(l.text));
  assert.ok(fin && /全体の作業 \[manual\]/.test(fin.text));
});

test('サブタスク: 自動で進めているときも、まだのサブタスクだけ先に開始できる', async () => {
  const { agents, store } = setup();
  const [p] = agents.createTask({ title: '大きな作業 [serial]', prompt: '大きな作業をする [serial]', agent: 'claude' });
  agents.setSubtasks(p.id, { items: [{ title: '下準備', prompt: '下準備をする' }, { title: '本体', prompt: '本体を作る' }], merge: 'review' });
  agents.start(p.id);
  await waitFor(() => p.subtasks.phase === 'run' && p.status === 'review' && p.subtasks.items[0].cardId);
  assert.strictEqual(p.subtasks.items[1].state, 'pending');
  // 順番（after）は目安: 先のものが終わっていなくても開始できる
  await agents.startSubtaskOnly(p.id, 's2');
  assert.strictEqual(p.subtasks.items[1].state, 'running');
  const k2 = store.card(p.subtasks.items[1].cardId);
  await waitFor(() => k2.status === 'review');
  await agents.approveSubtask(k2.id);
  await waitFor(() => p.subtasks.items[1].state === 'review');
  const k1 = store.card(p.subtasks.items[0].cardId);
  await waitFor(() => k1.status === 'review');
  await agents.approveSubtask(k1.id);
  // 自動で始めたものは、取り込んだら完了になる
  // （先に取り込んだ s2 とコンフリクトしたときは、親のエージェントが解消し終えてレビューに戻るまで待つ）
  await waitFor(() => p.subtasks.items[0].state === 'merged' && p.status === 'review');
  assert.strictEqual(p.subtasks.phase, 'run', '個別に開始したものが完了になるまでは、仕上げない');
  await agents.moveSubtask(p.id, 's2', 'done');
  await waitFor(() => p.subtasks.phase === 'done' && p.status === 'review');
});

test('ボード: レビューと完了のあいだをドラッグで動かす（マージせずに完了にする・戻す）', async () => {
  const { agents, store } = setup();
  const [c] = agents.createTask({ title: 'ふつうの作業', prompt: '作業する', agent: 'claude' });
  assert.throws(() => agents.moveCard(c.id, 'done'), /開始していない/);
  agents.moveCard(c.id, 'running');
  await waitFor(() => c.status === 'review');
  assert.throws(() => agents.moveCard(c.id, 'todo'), /Todo に戻せません/);
  agents.moveCard(c.id, 'done');
  assert.strictEqual(c.status, 'done');
  assert.ok(c.worktreePath && fs.existsSync(c.worktreePath), 'マージしていないので worktree は残す');
  assert.strictEqual(agents.issueStatusKey(c), 'done');
  assert.ok(store.notifications.some((n) => n.cardId === c.id && /完了/.test(n.title)));
  agents.moveCard(c.id, 'review');
  assert.strictEqual(c.status, 'review');
  // マージで片付けたものは、もう戻せない
  await agents.merge(c.id, { target: 'main' });
  assert.strictEqual(c.status, 'done');
  assert.throws(() => agents.moveCard(c.id, 'review'), /戻せません/);
});

test('ボード: 設定した列とレーンへ動かす（次に進んでよい列だけ。置いた場所は状態が変わるまで覚える）', async () => {
  const BC = require('../renderer/board-columns');
  const { agents } = setup();
  const cfg = BC.cleanConfig({
    columns: [
      { id: 'todo', name: 'Todo', description: 'まだ', stage: 'todo', next: ['run'] },
      { id: 'run', name: '実行中', description: '作業中', stage: 'running' },
      { id: 'rev', name: 'レビュー', description: '確かめる', stage: 'review', next: ['qa', 'done'] },
      { id: 'qa', name: 'QA', description: '手で確かめる', stage: 'review', next: ['rev'] },
      { id: 'done', name: '完了', description: '終わった', stage: 'done', next: [], lanes: [{ id: 'd', name: 'Done', description: 'マージ', when: { merged: true } }, { id: 'c', name: 'Close', description: '閉じた' }] },
    ],
  });
  agents.opts.boardColumnsOf = () => cfg;
  const [c] = agents.createTask({ title: '列の作業', prompt: '作業する', agent: 'claude' });
  await assert.rejects(agents.placeCard(c.id, 'rev'), /動かせません/);
  await agents.placeCard(c.id, 'run');
  await waitFor(() => c.status === 'review');
  assert.strictEqual(BC.placeOf(cfg, c).col, 'rev', '状態が変わったら条件で振り分け直す');
  await agents.placeCard(c.id, 'qa');
  assert.strictEqual(c.status, 'review', '同じ段階なら状態は変えない');
  assert.strictEqual(BC.placeOf(cfg, c).col, 'qa');
  await assert.rejects(agents.placeCard(c.id, 'done'), /動かせません/, 'QA から完了へは進めない設定');
  await agents.placeCard(c.id, 'rev');
  await agents.placeCard(c.id, 'done', 'c');
  assert.strictEqual(c.status, 'done');
  assert.deepStrictEqual(BC.placeOf(cfg, c), { col: 'done', lane: 'c', manual: true });
  await assert.rejects(agents.placeCard(c.id, 'nope'), /知らない列/);
});

test('完了にする: git のタスクも、マージや PR を作らずに完了にできる（差分がなければ worktree とブランチを片付ける）', async () => {
  const { agents, repo, g } = setup();
  // 差分がない: worktree とブランチを片付けて完了にする
  const [a] = agents.createTask({ title: '調べるだけ', prompt: '調べる', agent: 'claude' });
  agents.moveCard(a.id, 'running');
  await waitFor(() => a.status === 'review');
  const wtA = a.worktreePath;
  execFileSync('git', ['reset', '-q', '--hard', a.baseCommit], { cwd: wtA });
  execFileSync('git', ['clean', '-qfd'], { cwd: wtA });
  assert.deepStrictEqual(await agents.complete(a.id), { cleaned: true });
  assert.strictEqual(a.status, 'done');
  assert.strictEqual(a.manualDone, true);
  assert.strictEqual(a.worktreePath, null);
  assert.ok(!fs.existsSync(wtA), 'worktree を消す');
  assert.ok(!g('branch', '--list', a.branch).trim(), 'ブランチを消す');
  assert.strictEqual(g('rev-list', '--count', 'main').trim(), '1', 'マージはしない');
  assert.strictEqual(agents.issueStatusKey(a), 'done');
  assert.ok(a.logs.some((l) => /変更がなかったので/.test(l.text)));
  await assert.rejects(async () => agents.complete(a.id), /レビュー中のタスクだけ/);
  assert.throws(() => agents.moveCard(a.id, 'review'), /戻せません/);

  // 差分がある: マージはせずに、worktree とブランチを残して完了にする
  const [b] = agents.createTask({ title: 'ふつうの作業', prompt: '作業する', agent: 'claude' });
  agents.moveCard(b.id, 'running');
  await waitFor(() => b.status === 'review');
  fs.writeFileSync(path.join(b.worktreePath, 'new.txt'), 'x\n');
  assert.deepStrictEqual(await agents.complete(b.id), { cleaned: false });
  assert.strictEqual(b.status, 'done');
  assert.ok(b.worktreePath && fs.existsSync(b.worktreePath), 'マージしていないので worktree は残す');
  assert.ok(g('branch', '--list', b.branch).trim());
  assert.strictEqual(g('rev-list', '--count', 'main').trim(), '1');
  agents.moveCard(b.id, 'review');
  assert.strictEqual(b.status, 'review');

  // コンフリクトの途中は完了にできない
  b.conflict = { target: 'main', files: ['x'] };
  await assert.rejects(async () => agents.complete(b.id), /コンフリクト/);
  assert.ok(fs.existsSync(repo));
});

test('サブタスク: まだ始めていないサブタスクは、名前とやることを変えられ、開始するとその内容で動く', async () => {
  const { agents } = setup();
  const [p] = agents.createTask({ title: '直す作業', prompt: '全体の作業 [manual]', agent: 'claude' });
  agents.setSubtasks(p.id, { items: [{ title: 'ひとつめ', prompt: 'ひとつめを作る' }, { title: 'ふたつめ', prompt: 'ふたつめを作る' }] });
  assert.throws(() => agents.editSubtask(p.id, 's1', { title: ' ', prompt: 'x' }), /名前/);
  assert.throws(() => agents.editSubtask(p.id, 's1', { title: 'x', prompt: '' }), /やること/);
  assert.throws(() => agents.editSubtask(p.id, 'nope', { title: 'x', prompt: 'y' }), /見つかりません/);
  const item = agents.editSubtask(p.id, 's1', { title: '  新しい名前 ', prompt: '新しいやること\n2行目' });
  assert.strictEqual(item.title, '新しい名前');
  assert.strictEqual(p.subtasks.items[0].prompt, '新しいやること\n2行目');
  assert.ok((p.logs || []).some((l) => l.kind === 'user' && /「ひとつめ」を「新しい名前」に変えました/.test(l.text)));
  await agents.startSubtaskOnly(p.id, 's1');
  const k = agents.store.card(p.subtasks.items[0].cardId);
  assert.ok(k.title.endsWith('新しい名前'));
  assert.match(k.prompt, /新しいやること/);
  // 始めたサブタスクは変えられない
  assert.throws(() => agents.editSubtask(p.id, 's1', { title: 'x', prompt: 'y' }), /まだ始めていない/);
  await waitFor(() => k.status === 'review' || k.status === 'failed');
});

// 2つのサブタスクを1つずつ取り込み、2つ目のマージで shared.txt をコンフリクトさせる（親のエージェントは解消に失敗する）
async function conflictedSubtasks() {
  process.env.FAKE_BAD_RESOLVE = '1';
  const env = setup();
  const { agents, store } = env;
  const [p] = agents.createTask({ title: 'ぶつかる作業', prompt: '全体の作業', agent: 'claude' });
  agents.setSubtasks(p.id, { items: [{ title: 'API', prompt: 'API を作る [same-file]' }, { title: '画面', prompt: '画面を作る [same-file]' }] });
  // 2つとも親のブランチから分けてから、1つずつ取り込む
  await agents.startSubtaskOnly(p.id, 's1');
  await agents.startSubtaskOnly(p.id, 's2');
  const k1 = store.card(p.subtasks.items[0].cardId);
  const k2 = store.card(p.subtasks.items[1].cardId);
  await waitFor(() => k1.status === 'review' && k2.status === 'review');
  await agents.approveSubtask(k1.id);
  await waitFor(() => p.subtasks.items[0].state === 'review');
  await agents.approveSubtask(k2.id);
  await waitFor(() => p.conflict && p.conflict.unresolved && p.status === 'review' && !p.conflict.resolving);
  assert.strictEqual(p.conflict.subtask, k2.id);
  assert.deepStrictEqual(p.conflict.unresolved, ['shared.txt']);
  return { ...env, p, k2 };
}

test('サブタスク: マージのコンフリクトを、親のタスクに文章で指示して解消すると、サブタスクのマージを終えて先へ進む', async (t) => {
  t.after(() => delete process.env.FAKE_BAD_RESOLVE);
  const { agents, store, g, p, k2 } = await conflictedSubtasks();
  delete process.env.FAKE_BAD_RESOLVE;
  const kidBranch = k2.branch;
  // 以前は「上の「コンフリクト」の欄から解消してください」で断っていた
  await agents.send(p.id, 'shared.txt は両方の変更を残して直してください');
  assert.ok(p.conflict.resolving);
  const sent = (p.logs || []).filter((l) => l.kind === 'user').pop();
  assert.strictEqual(sent.text, 'shared.txt は両方の変更を残して直してください');
  await waitFor(() => !p.conflict && p.subtasks.items[1].state === 'review' && p.status === 'review');
  assert.ok(p.subtasks.items[1].merged);
  assert.ok(!store.card(k2.id), 'マージしたサブタスクのカードは片付ける');
  assert.ok(g('log', '--oneline', p.branch).includes(kidBranch));
  assert.ok(!/<<<<<<<|>>>>>>>/.test(g('show', `${p.branch}:shared.txt`)));
});

test('サブタスク: マージのコンフリクトをサブタスクの側で解消すると、終わったときに親へのマージをやり直して先へ進む', async (t) => {
  t.after(() => delete process.env.FAKE_BAD_RESOLVE);
  const { agents, store, g, p, k2 } = await conflictedSubtasks();
  // サブタスクの側で、親のブランチを取り込んで解消しておく（エージェントが直したのと同じ状態）
  const w = (...a) => execFileSync('git', a, { cwd: k2.worktreePath }).toString();
  try {
    w('merge', '--no-edit', p.branch);
  } catch {
    /* コンフリクトする */
  }
  fs.writeFileSync(path.join(k2.worktreePath, 'shared.txt'), 'API と画面の両方\n');
  w('add', '-A');
  w('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'resolve');
  await agents.resolveSubtaskConflictInChild(p.id);
  assert.ok(p.conflict.inChild);
  assert.ok(!fs.existsSync(path.join(p.worktreePath, '.git')) || !g('-C', p.worktreePath, 'status', '--porcelain').includes('UU'), '親の取り込みの途中は中止する');
  assert.ok((k2.logs || []).some((l) => l.kind === 'user' && l.text.includes(`git merge ${p.branch}`)));
  // サブタスクの作業が終わると、マージをやり直す（もうコンフリクトしない）
  await waitFor(() => !p.conflict && p.subtasks.items[1].state === 'review');
  assert.ok(!store.card(k2.id));
  assert.strictEqual((p.logs || []).filter((l) => /コンフリクトしました/.test(l.text)).length, 1);
  assert.strictEqual(g('show', `${p.branch}:shared.txt`), 'API と画面の両方\n');
});

test('サブタスク: マージのコンフリクトは「マージをやり直す」で、取り込みを中止してもう一度マージする', async (t) => {
  t.after(() => delete process.env.FAKE_BAD_RESOLVE);
  const { agents, p } = await conflictedSubtasks();
  delete process.env.FAKE_BAD_RESOLVE;
  // またコンフリクトするので、今までと同じく親のエージェントに解消してもらって先へ進む
  await agents.retrySubtaskMerge(p.id);
  await waitFor(() => !p.conflict && p.subtasks.items[1].state === 'review' && p.status === 'review');
  assert.strictEqual((p.logs || []).filter((l) => /コンフリクトしました/.test(l.text)).length, 2);
  await assert.rejects(() => agents.retrySubtaskMerge(p.id), /コンフリクトはありません/);
});
