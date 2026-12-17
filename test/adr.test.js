// 設計の判断の記録（ADR）: レビュー待ちで下書きを書いてもらい、承認したら docs/adr/NNNN-題名.md に書いてブランチにコミットする
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const Adr = require('../src/adr');

const FAKE_CLAUDE = path.join(__dirname, 'fake-claude.js');

const SAMPLE = [
  '# 設定は JSON ファイルに保存する',
  '',
  '- 日付: 2026-12-17',
  '- タスク: 設定の保存',
  '',
  '## 背景',
  '設定をどこに保存するかを決める必要があった。',
  '',
  '## 決めたこと',
  'アプリのデータフォルダの board.json に保存する。',
  '',
  '## 選ばなかった案とその理由',
  '- SQLite: 依存が増えるわりに、データが小さい',
  '',
  '## 影響',
  '書き込みはまとめて行う。',
].join('\n');

function tmpDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `worktree-kanban-${name}-`));
}

function setup(extra = {}) {
  const tmp = tmpDir('adr');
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
  Object.assign(store.settings, { repoPath: repo, claudePath: bin, maxParallel: 3, permissionMode: 'bypassPermissions', specCheck: false, learnNotes: false, ...extra });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  return { tmp, repo, store, agents, g };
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

test('adr: 置き場所の設定をそろえる（リポジトリの外は既定に戻す）', () => {
  assert.strictEqual(Adr.cleanAdrDir(''), 'docs/adr');
  assert.strictEqual(Adr.cleanAdrDir(undefined), 'docs/adr');
  assert.strictEqual(Adr.cleanAdrDir(' ./doc/decisions/ '), 'doc/decisions');
  assert.strictEqual(Adr.cleanAdrDir('doc\\adr'), 'doc/adr');
  for (const bad of ['/etc', '../x', 'a/../../b', 'C:\\adr', '.git/x', '.']) assert.strictEqual(Adr.cleanAdrDir(bad), 'docs/adr', bad);
});

test('adr: 題名から安全なファイル名を作る（日本語も残す）と、次の連番', () => {
  assert.strictEqual(Adr.slugify('Use SQLite for storage!'), 'use-sqlite-for-storage');
  assert.strictEqual(Adr.slugify('設定は JSON に保存する'), '設定は-json-に保存する');
  assert.strictEqual(Adr.slugify('a/b\\c:d*e?f"g<h>i|j'), 'a-b-c-d-e-f-g-h-i-j');
  assert.strictEqual(Adr.slugify('！？'), 'decision');
  assert.ok([...Adr.slugify('あ'.repeat(200))].length <= 50);
  assert.strictEqual(Adr.fileNameFor(1, 'ＡＢＣ テスト'), '0001-abc-テスト.md');
  assert.strictEqual(Adr.fileNameFor(12345, 'x'), '12345-x.md');

  const dir = tmpDir('adr-num');
  assert.strictEqual(Adr.nextNumber(path.join(dir, 'none')), 1);
  fs.writeFileSync(path.join(dir, '0001-a.md'), '# A\n');
  fs.writeFileSync(path.join(dir, '0007-b.md'), '# B\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# 説明\n');
  fs.writeFileSync(path.join(dir, 'template.md'), '# ひな形\n');
  assert.strictEqual(Adr.nextNumber(dir), 8);
});

test('adr: 返事を読み取る（「なし」・見出しのないものは null、``` は外す）', () => {
  assert.strictEqual(Adr.parseAdr('なし'), null);
  assert.strictEqual(Adr.parseAdr(' なし。 '), null);
  assert.strictEqual(Adr.parseAdr('None'), null);
  assert.strictEqual(Adr.parseAdr(''), null);
  assert.strictEqual(Adr.parseAdr('特に書くことはありません'), null);
  assert.strictEqual(Adr.parseAdr('# 題名だけ'), null);
  const a = Adr.parseAdr(`次のとおりです。\n\n${SAMPLE}`);
  assert.strictEqual(a.title, '設定は JSON ファイルに保存する');
  assert.ok(a.body.startsWith('# 設定は JSON ファイルに保存する\n'));
  assert.match(a.body, /## 選ばなかった案とその理由\n- SQLite/);
  const fenced = Adr.parseAdr(`\`\`\`markdown\n# ADR 0003: 題名を直す\n\n## 背景\nx\n\`\`\``);
  assert.strictEqual(fenced.title, '題名を直す');
  assert.ok(fenced.body.startsWith('# 題名を直す\n'));
});

test('adr: 日付とタスク名がなければ足し、題名を差し替える', () => {
  const body = Adr.withMeta('# 題名\n\n## 背景\nx', { date: '2026-12-17', task: '作業  の名前' });
  assert.strictEqual(body, '# 題名\n\n- 日付: 2026-12-17\n- タスク: 作業 の名前\n\n## 背景\nx');
  assert.strictEqual(Adr.withMeta(SAMPLE, { date: '2000-01-01', task: 'y' }), SAMPLE);
  assert.ok(Adr.withTitle(SAMPLE, '新しい題名').startsWith('# 新しい題名\n\n- 日付'));
  assert.strictEqual(Adr.withTitle('## 背景\nx', 'T'), '# T\n\n## 背景\nx');
});

test('adr: 書いて一覧にし、新しいタスクの指示に添える（新しいものから 30 件まで）', () => {
  const root = tmpDir('adr-list');
  assert.deepStrictEqual(Adr.listRepoAdrs(root, 'docs/adr'), []);
  assert.strictEqual(Adr.withAdrs('指示', []), '指示');
  const w = Adr.writeAdr(root, 'docs/adr', { title: '設定は JSON ファイルに保存する', body: SAMPLE });
  assert.strictEqual(w.rel, 'docs/adr/0001-設定は-json-ファイルに保存する.md');
  assert.strictEqual(w.updated, false);
  assert.strictEqual(fs.readFileSync(w.file, 'utf8'), `${SAMPLE}\n`);
  const w2 = Adr.writeAdr(root, 'docs/adr', { title: 'Second', body: '# x\n\n## 決めたこと\n二つ目。' });
  assert.strictEqual(w2.num, 2);
  // 同じファイルを書き直す
  const w3 = Adr.writeAdr(root, 'docs/adr', { title: 'Second v2', body: '# x\n\n## 決めたこと\n直した。', file: w2.name });
  assert.strictEqual(w3.updated, true);
  assert.strictEqual(w3.rel, w2.rel);
  const list = Adr.listRepoAdrs(root, 'docs/adr');
  assert.deepStrictEqual(
    list.map((x) => [x.num, x.rel, x.title, x.date, x.summary]),
    [
      [1, 'docs/adr/0001-設定は-json-ファイルに保存する.md', '設定は JSON ファイルに保存する', '2026-12-17', 'アプリのデータフォルダの board.json に保存する。'],
      [2, 'docs/adr/0002-second.md', 'Second v2', '', '直した。'],
    ],
  );
  assert.strictEqual(list[0].file, path.join(root, 'docs', 'adr', '0001-設定は-json-ファイルに保存する.md'));

  const p = Adr.withAdrs('元の指示', list);
  assert.match(p, /^## このリポジトリの設計の判断の記録（ADR）/);
  assert.ok(p.indexOf('0002-second.md — Second v2') < p.indexOf('0001-'), '新しいものから');
  assert.ok(p.endsWith('元の指示'));
  const many = Array.from({ length: 35 }, (_, i) => ({ rel: `docs/adr/${String(i + 1).padStart(4, '0')}-x.md`, title: `t${i + 1}` }));
  const pm = Adr.withAdrs('p', many);
  assert.match(pm, /0035-x\.md — t35/);
  assert.match(pm, /0006-x\.md — t6/);
  assert.doesNotMatch(pm, /0005-x\.md/);
  assert.match(pm, /ほかに 5 件/);
});

test('adr: 下書きを頼む指示に、日付・タスク名・「なし」の答え方・すでにある ADR を入れる', () => {
  const p = Adr.buildAdrPrompt({ title: 'ログイン', prompt: 'ログインを作る', talk: ['【ユーザー】 はい'], date: '2026-12-17', changes: ' a.js | 2 +-', existing: [{ rel: 'docs/adr/0001-x.md', title: 'X' }], previous: '# 前の案' });
  assert.match(p, /設計の判断の記録（ADR）の下書き/);
  assert.match(p, /- 日付: 2026-12-17/);
  assert.match(p, /- タスク: ログイン/);
  assert.match(p, /## 選ばなかった案とその理由/);
  assert.match(p, /「なし」とだけ答えて/);
  assert.match(p, /docs\/adr\/0001-x\.md — X/);
  assert.match(p, /# 前の案/);
  assert.match(p, /a\.js \| 2/);
});

test('レビュー待ちで下書きが出て、承認すると docs/adr に書いてブランチにコミットし、次のタスクの指示に添える', async (t) => {
  process.env.FAKE_ADR = `\`\`\`markdown\n${SAMPLE.replace('- 日付: 2026-12-17\n', '')}\n\`\`\``;
  t.after(() => delete process.env.FAKE_ADR);
  const { agents, store, repo, g } = setup();
  const [c] = agents.createTask({ title: '設定の保存', prompt: '設定を保存できるようにする', agent: 'claude' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review' && c.adr);
  assert.strictEqual(c.adr.state, 'pending');
  assert.strictEqual(c.adr.title, '設定は JSON ファイルに保存する');
  assert.match(c.adr.body, /^# 設定は JSON ファイルに保存する\n\n- 日付: \d{4}-\d{2}-\d{2}\n- タスク: 設定の保存\n/, '日付の行がなければ足す');
  assert.ok(store.notifications.some((n) => n.cardId === c.id && n.kind === 'adr'));
  assert.ok(c.logs.some((l) => l.kind === 'system' && /ADR）の下書きを書きました/.test(l.text)));

  // 題名と本文を直して承認する
  const body = c.adr.body.replace('書き込みはまとめて行う。', '書き込みはまとめて行う（直した）。');
  const r = await agents.settleAdr(c.id, { title: '設定の保存先は JSON', body });
  assert.strictEqual(r.committed, true);
  assert.strictEqual(r.rel, 'docs/adr/0001-設定の保存先は-json.md');
  assert.strictEqual(c.adr.state, 'approved');
  const text = fs.readFileSync(path.join(c.worktreePath, 'docs', 'adr', '0001-設定の保存先は-json.md'), 'utf8');
  assert.match(text, /^# 設定の保存先は JSON\n/);
  assert.match(text, /（直した）/);
  const wt = (...a) => execFileSync('git', a, { cwd: c.worktreePath }).toString();
  assert.strictEqual(wt('log', '-1', '--format=%s').trim(), 'docs: ADR 0001 設定の保存先は JSON');
  assert.strictEqual(wt('status', '--porcelain').trim(), '');
  await assert.rejects(() => agents.settleAdr(c.id), /承認待ちの ADR の下書きがありません/);

  // マージに含まれる
  await agents.merge(c.id, { target: 'main' });
  assert.ok(fs.existsSync(path.join(repo, 'docs', 'adr', '0001-設定の保存先は-json.md')));
  assert.match(g('log', '--format=%s', 'main'), /docs: ADR 0001 設定の保存先は JSON/);

  // 次のタスクの最初の指示に、題名と場所を添える（設定で切ったら添えない）
  const [next] = agents.createTask({ title: '次', prompt: '次の作業をする', agent: 'claude' });
  assert.match(agents.firstPrompt(next), /設計の判断の記録（ADR）[\s\S]*docs\/adr\/0001-設定の保存先は-json\.md — 設定の保存先は JSON[\s\S]*次の作業をする/);
  store.setRepoSettings(repo, { adr: false });
  assert.doesNotMatch(agents.firstPrompt(next), /設計の判断の記録（ADR）/);
});

test('差し戻しのあとは書き直してもらい、承認済みの ADR のファイルを直す。「残さない」も選べる', async (t) => {
  process.env.FAKE_ADR = SAMPLE;
  t.after(() => delete process.env.FAKE_ADR);
  const { agents, store, repo } = setup({ adrDir: 'doc/decisions' });
  store.setRepoSettings(repo, { adrDir: 'doc/decisions' });
  const [c] = agents.createTask({ title: '設定の保存', prompt: '設定を保存できるようにする', agent: 'claude' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review' && c.adr);
  const r1 = await agents.settleAdr(c.id, {});
  assert.strictEqual(r1.rel, 'doc/decisions/0001-設定は-json-ファイルに保存する.md');

  // 差し戻すと、前の ADR を渡して書き直してもらう
  process.env.FAKE_ADR = SAMPLE.replace('書き込みはまとめて行う。', '書き込みは 1 秒ごとにまとめる。');
  const firstId = c.adr.id;
  agents.send(c.id, '書き込みの間隔を決めてください');
  await waitFor(() => c.status === 'review' && c.adr && c.adr.id !== firstId && c.adr.state === 'pending');
  assert.strictEqual(c.adr.rel, r1.rel, '同じファイルを直す形');
  const r2 = await agents.settleAdr(c.id, {});
  assert.strictEqual(r2.rel, r1.rel);
  const wt = (...a) => execFileSync('git', a, { cwd: c.worktreePath }).toString();
  assert.strictEqual(wt('log', '-1', '--format=%s').trim(), 'docs: ADR 0001 を更新 設定は JSON ファイルに保存する');
  assert.match(fs.readFileSync(path.join(c.worktreePath, r1.rel), 'utf8'), /1 秒ごと/);

  // もう一度差し戻して、今度は直しを残さない: 承認済みのまま、ファイルも前のまま
  process.env.FAKE_ADR = SAMPLE.replace('書き込みはまとめて行う。', '別の案。');
  const secondId = c.adr.id;
  agents.send(c.id, 'もう少し直してください');
  await waitFor(() => c.status === 'review' && c.adr && c.adr.id !== secondId && c.adr.state === 'pending');
  await agents.settleAdr(c.id, { approve: false });
  assert.strictEqual(c.adr.state, 'approved');
  assert.match(c.adr.body, /1 秒ごと/);
  assert.match(fs.readFileSync(path.join(c.worktreePath, r1.rel), 'utf8'), /1 秒ごと/);
});

test('「なし」なら下書きを作らず、設定で切れば頼まない。マージの画面で選んだ扱いを先に済ませる', async (t) => {
  const log = path.join(tmpDir('adr-log'), 'args.log');
  process.env.FAKE_ARGS_LOG = log;
  t.after(() => {
    delete process.env.FAKE_ARGS_LOG;
    delete process.env.FAKE_ADR;
  });
  const { agents, store, repo, g } = setup();
  const [c] = agents.createTask({ title: '作業', prompt: '作業をする', agent: 'claude' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  await waitFor(() => fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('"kind":"adr"'));
  // 「なし」: 何も出さない
  assert.strictEqual(await agents.proposeAdr(c), null);
  assert.ok(!c.adr);

  // マージの画面で「残さない」を選ぶ
  process.env.FAKE_ADR = SAMPLE;
  await agents.proposeAdr(c);
  assert.strictEqual(c.adr.state, 'pending');
  await agents.merge(c.id, { target: 'main', keep: true, adr: { approve: false } });
  assert.strictEqual(c.adr.state, 'dismissed');
  assert.ok(!fs.existsSync(path.join(repo, 'docs', 'adr')));

  // マージの画面で承認する: コミットしてからマージする
  await agents.proposeAdr(c);
  assert.strictEqual(c.adr.state, 'pending');
  await agents.merge(c.id, { target: 'main', adr: { approve: true, title: 'マージで承認' } });
  assert.strictEqual(c.status, 'done');
  assert.ok(fs.existsSync(path.join(repo, 'docs', 'adr', '0001-マージで承認.md')));
  assert.match(g('log', '--format=%s', 'main'), /docs: ADR 0001 マージで承認/);

  // 設定で切れば頼まない
  store.setRepoSettings(repo, { adr: false });
  const [d] = agents.createTask({ title: '作業2', prompt: '作業をする', agent: 'claude' });
  agents.start(d.id);
  await waitFor(() => d.status === 'review');
  assert.strictEqual(await agents.proposeAdr(d), null);
  assert.ok(!d.adr);
});

test('writeAdr: alsoRoots（リポジトリの本体）に先にマージされた ADR があれば、その次の番号にする', () => {
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-wt-'));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-repo-'));
  Adr.writeAdr(wt, 'docs/adr', { title: 'A', body: '# A\n\n## 決めたこと\nA。' });
  for (const t of ['B', 'C']) Adr.writeAdr(repo, 'docs/adr', { title: t, body: `# ${t}\n\n## 決めたこと\n${t}。` });
  const w = Adr.writeAdr(wt, 'docs/adr', { title: 'D', body: '# D\n\n## 決めたこと\nD。', alsoRoots: [repo] });
  assert.strictEqual(w.num, 3);
  // 番号がなくてもそのまま動く
  const w2 = Adr.writeAdr(wt, 'docs/adr', { title: 'E', body: '# E\n\n## 決めたこと\nE。', alsoRoots: [path.join(repo, 'nope')] });
  assert.strictEqual(w2.num, 4);
});
