// リポジトリの地図（.worktree-kanban/map.md）: 初めて開いたリポジトリでエージェントに作ってもらい、タスクの最初の指示に添える
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const RepoMap = require('../src/repo-map');
const I18n = require('../renderer/i18n.js');

const FAKE_CLAUDE = path.join(__dirname, 'fake-claude.js');

function setup(extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-map-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo }).toString();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test', start: 'node index.js' } }));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.mkdirSync(path.join(repo, 'node_modules'));
  fs.writeFileSync(path.join(repo, 'Makefile'), 'build:\n\techo build\nlint: build\n\techo lint\nVAR := 1\n');
  g('add', 'README.md', 'package.json', 'Makefile');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const bin = path.join(tmp, 'claude');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, claudePath: bin, maxParallel: 3, permissionMode: 'bypassPermissions', specCheck: false, learnNotes: false, ...extra });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  return { tmp, repo, store, agents, g };
}

test('repo-map: 手がかりを集める（依存・生成物のフォルダは出さない。scripts と Makefile のターゲット）', () => {
  const { repo } = setup();
  const f = RepoMap.collectFacts(repo);
  assert.ok(f.entries.includes('src/'));
  assert.ok(f.entries.includes('README.md'));
  assert.ok(!f.entries.includes('node_modules/'));
  assert.ok(!f.entries.includes('.git/'));
  assert.deepStrictEqual(f.scripts, { test: 'node --test', start: 'node index.js' });
  assert.strictEqual(f.packageName, 'demo');
  assert.deepStrictEqual(f.makeTargets, ['build', 'lint']);
  assert.ok(f.markers.includes('package.json') && f.markers.includes('Makefile'));
  const p = RepoMap.buildMapPrompt({ facts: f, language: 'en' });
  assert.match(p, /このリポジトリの「地図」を書いてください/);
  assert.match(p, /  - test: node --test/);
  assert.match(p, /英語/);
  assert.match(p, /## テストのやり方/);
  assert.doesNotMatch(p, /今の地図/);
  assert.match(RepoMap.buildMapPrompt({ facts: f, current: '# 古い地図' }), /## 今の地図[\s\S]*# 古い地図/);
  // 無いフォルダでも落ちない
  assert.deepStrictEqual(RepoMap.collectFacts(path.join(repo, 'nope')).entries, []);
});

test('repo-map: 返事から地図を取り出す（前置き・全体のコードブロックを除く。地図らしくなければ空）', () => {
  const map = '# demo の地図\n\n## 概要\nデモです。Node.js で書かれています。\n\n## テストのやり方\n```sh\nnpm test\n```';
  assert.strictEqual(RepoMap.parseMap(`地図を書きました。\n\n${map}\n`), map);
  assert.strictEqual(RepoMap.parseMap(`\`\`\`markdown\n${map}\n\`\`\``), map);
  assert.strictEqual(RepoMap.parseMap('わかりませんでした'), '');
  assert.strictEqual(RepoMap.parseMap('# 見出しだけ'), '');
  assert.ok(RepoMap.parseMap(`${map}\n${'あ'.repeat(30000)}`).length <= RepoMap.MAX_MAP_CHARS);
});

test('repo-map: 保存・読む・指示に添える（見出しを1段下げる。長ければ前を残す。空なら添えない）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-mapfile-'));
  assert.strictEqual(RepoMap.readMap(dir), '');
  assert.strictEqual(RepoMap.mapUpdatedAt(dir), 0);
  assert.strictEqual(RepoMap.withMap('指示', ''), '指示');
  RepoMap.writeMap(dir, '# 地図\r\n\r\n## 概要\r\nデモ');
  assert.strictEqual(fs.readFileSync(path.join(dir, '.worktree-kanban', 'map.md'), 'utf8'), '# 地図\n\n## 概要\nデモ\n');
  assert.ok(RepoMap.mapUpdatedAt(dir) > 0);
  const p = RepoMap.withMap('元の指示', RepoMap.readMap(dir));
  assert.match(p, /^## このリポジトリの地図（\.worktree-kanban\/map\.md）/);
  assert.match(p, /\n## 地図\n\n### 概要\nデモ\n/);
  assert.ok(p.endsWith('元の指示'));
  const long = RepoMap.withMap('x', `# 地図\n${'- 行\n'.repeat(5000)}`);
  assert.match(long, /後ろは省略/);
  assert.ok(long.length < RepoMap.MAX_PROMPT_CHARS + 1000);
  assert.match(RepoMap.withMap('x', '# 地図\n```sh\n# 依存を入れる\nnpm ci\n```'), /\n## 地図\n```sh\n# 依存を入れる\n/);
  // 空にすると消す
  RepoMap.writeMap(dir, '  ');
  assert.strictEqual(RepoMap.readMap(dir), '');
});

test('初めて開いたら地図を作ってもらい、タスクの最初の指示に添える。設定で切れば作らない・添えない', async (t) => {
  const log = path.join(os.tmpdir(), `wk-map-args-${process.pid}.log`);
  process.env.FAKE_ARGS_LOG = log;
  t.after(() => {
    delete process.env.FAKE_ARGS_LOG;
    fs.rmSync(log, { force: true });
  });
  const { agents, store, repo } = setup();
  let changes = 0;
  agents.on('changed', () => changes++);
  assert.deepStrictEqual(agents.repoMapStatus(repo), { file: '.worktree-kanban/map.md', exists: false, updatedAt: 0, running: false, startedAt: 0, error: '', enabled: true, noGit: false });
  assert.strictEqual(agents.ensureRepoMap(repo), true);
  assert.strictEqual(agents.repoMapStatus(repo).running, true);
  // 作っているあいだに頼まれても、同じものを待つ（2回は頼まない）
  assert.strictEqual(agents.ensureRepoMap(repo), false);
  const saved = await agents.generateRepoMap(repo);
  assert.match(saved, /^# 地図\n\n## 概要\n/);
  const st = agents.repoMapStatus(repo);
  assert.strictEqual(st.running, false);
  assert.strictEqual(st.exists, true);
  assert.ok(changes >= 2);
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.kind === 'map');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(fs.realpathSync(calls[0].cwd), fs.realpathSync(repo));
  assert.match(calls[0].prompt, /package\.json の scripts/);
  // もうあるので、開き直しても作らない
  assert.strictEqual(agents.ensureRepoMap(repo), false);
  // タスクの最初の指示に添える
  const [c] = agents.createTask({ title: '作業', prompt: '作業をする', agent: 'claude' });
  assert.match(agents.firstPrompt(c), /## このリポジトリの地図（\.worktree-kanban\/map\.md）[\s\S]*### 概要[\s\S]*作業をする/);
  // 人が直す
  const r = agents.saveRepoMap(repo, '# 直した地図\n\n## 概要\n直しました');
  assert.strictEqual(r.text, '# 直した地図\n\n## 概要\n直しました\n');
  assert.match(agents.repoMapGet(repo).text, /直しました/);
  // 設定で切る
  store.setRepoSettings(repo, { repoMap: false });
  assert.doesNotMatch(agents.firstPrompt(c), /このリポジトリの地図/);
  RepoMap.writeMap(repo, '');
  assert.strictEqual(agents.ensureRepoMap(repo), false);
  assert.strictEqual(agents.repoMapStatus(repo).enabled, false);
});

test('地図を作れなかったら理由を覚え、何も保存しない。git でないフォルダでは作らない', async (t) => {
  process.env.FAKE_MAP = 'すみません、わかりませんでした';
  t.after(() => delete process.env.FAKE_MAP);
  const { agents, store, repo, tmp } = setup();
  await assert.rejects(agents.generateRepoMap(repo), /地図の形の返事が返ってきませんでした/);
  const st = agents.repoMapStatus(repo);
  assert.match(st.error, /地図の形の返事/);
  assert.strictEqual(st.exists, false);
  assert.strictEqual(st.running, false);
  // 直して保存すると、失敗の表示は消える
  agents.saveRepoMap(repo, '# 地図\n\n## 概要\n手で書きました');
  assert.strictEqual(agents.repoMapStatus(repo).error, '');
  // git で管理していないフォルダ
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  require('../src/store').markNoGitRepo(store.settings, plain, true);
  assert.strictEqual(agents.ensureRepoMap(plain), false);
  await assert.rejects(agents.generateRepoMap(plain), /git で管理していないフォルダ/);
  assert.strictEqual(agents.repoMapStatus(plain).noGit, true);
});

test('repo-map: 地図を書いてもらう指示に ADR の一覧と置き場所を入れ、「設計の判断」の節を頼む', () => {
  const adrs = [
    { rel: 'docs/adr/0001-保存は-json.md', num: 1, title: '保存は JSON', date: '2026-12-01', summary: 'x' },
    { rel: 'docs/adr/0002-api-は-ipc.md', num: 2, title: 'API は IPC', date: '', summary: '' },
  ];
  const p = RepoMap.buildMapPrompt({ facts: {}, adrs, adrDir: 'docs/adr' });
  assert.match(p, /## 設計の判断の記録（ADR）\n- ADR の置き場所: docs\/adr\//);
  // 新しいものから。日付があれば添える
  assert.ok(p.indexOf('docs/adr/0002-api-は-ipc.md — API は IPC') < p.indexOf('docs/adr/0001-保存は-json.md — 保存は JSON（2026-12-01）'));
  assert.match(p, /## 設計の判断: 「なぜこうなっているか」は docs\/adr\/ の ADR を見る/);
  // まだ ADR がなくても、ADR を使う設定なら置き場所を伝える
  const empty = RepoMap.buildMapPrompt({ facts: {}, adrs: [], adrDir: 'design/decisions' });
  assert.match(empty, /ADR の置き場所: design\/decisions\/[\s\S]*ADR はまだありません/);
  assert.match(empty, /「なぜこうなっているか」は design\/decisions\/ の ADR を見る/);
  // ADR を切っていて、ファイルもなければ何も入れない
  const none = RepoMap.buildMapPrompt({ facts: {}, adrs: [], adrDir: '' });
  assert.doesNotMatch(none, /ADR/);
  // 切っていてもファイルがあれば、一覧の場所から置き場所を出す
  assert.match(RepoMap.buildMapPrompt({ facts: {}, adrs }), /ADR の置き場所: docs\/adr\//);
  // 多ければ新しいものから 30 件まで
  const many = Array.from({ length: 35 }, (_, i) => ({ rel: `docs/adr/${String(i + 1).padStart(4, '0')}-x.md`, num: i + 1, title: `t${i + 1}` }));
  const t = RepoMap.adrText({ adrs: many, adrDir: 'docs/adr' });
  assert.match(t, /0035-x\.md — t35/);
  assert.doesNotMatch(t, /0005-x\.md/);
  assert.match(t, /古いものがほかに 5 件/);
});

test('地図の画面に ADR の一覧を出し、一覧にあるものだけ開ける。地図を作るときにも ADR を渡す', async (t) => {
  const log = path.join(os.tmpdir(), `wk-map-adr-args-${process.pid}.log`);
  process.env.FAKE_ARGS_LOG = log;
  t.after(() => {
    delete process.env.FAKE_ARGS_LOG;
    fs.rmSync(log, { force: true });
  });
  const { agents, store, repo } = setup();
  const Adr = require('../src/adr');
  // ADR がまだない
  let m = agents.repoMapGet(repo);
  assert.deepStrictEqual([m.adrs, m.adrDir, m.adrEnabled], [[], 'docs/adr', true]);
  Adr.writeAdr(repo, 'docs/adr', { title: '保存は JSON にする', body: '# 保存は JSON にする\n\n- 日付: 2026-12-01\n\n## 決めたこと\nボードは JSON に保存する。\n\n## 選ばなかった案\nSQLite' });
  Adr.writeAdr(repo, 'docs/adr', { title: 'API は IPC', body: '# API は IPC\n\n## 決めたこと\nレンダラからは IPC で呼ぶ。' });
  // 番号・題名・日付・要約（絶対パスは画面に渡さない）
  m = agents.repoMapGet(repo);
  assert.strictEqual(m.adrs.length, 2);
  assert.deepStrictEqual(m.adrs[0], { rel: 'docs/adr/0001-保存は-json-にする.md', num: 1, title: '保存は JSON にする', date: '2026-12-01', summary: 'ボードは JSON に保存する。' });
  assert.strictEqual(m.adrs[1].num, 2);
  assert.ok(m.adrs.every((a) => !('file' in a)));
  // 押すと開ける
  const r = agents.readRepoAdr(repo, m.adrs[0].rel);
  assert.match(r.text, /## 選ばなかった案\nSQLite/);
  assert.strictEqual(fs.realpathSync(r.file), fs.realpathSync(path.join(repo, 'docs', 'adr', '0001-保存は-json-にする.md')));
  // 一覧にない場所は読まない
  fs.writeFileSync(path.join(repo, 'secret.md'), 'secret');
  assert.throws(() => agents.readRepoAdr(repo, '../secret.md'), /その ADR は見つかりませんでした/);
  assert.throws(() => agents.readRepoAdr(repo, 'secret.md'), /その ADR は見つかりませんでした/);
  // 地図を作るときの指示に ADR の一覧が入る
  await agents.generateRepoMap(repo);
  const call = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((x) => x.kind === 'map');
  assert.match(call.prompt, /docs\/adr\/0002-api-は-ipc\.md — API は IPC/);
  assert.match(call.prompt, /「なぜこうなっているか」は docs\/adr\/ の ADR を見る/);
  // タスクの最初の指示には、地図（いちばん前）と ADR の一覧の両方を添える
  const [c] = agents.createTask({ title: '作業', prompt: '作業をする', agent: 'claude' });
  assert.match(agents.firstPrompt(c), /^## このリポジトリの地図[\s\S]*## このリポジトリの設計の判断の記録（ADR）[\s\S]*docs\/adr\/0001-保存は-json-にする\.md — 保存は JSON にする[\s\S]*作業をする/);
  // 置き場所を変えると、そちらを見る
  store.setRepoSettings(repo, { adrDir: 'design/adr' });
  m = agents.repoMapGet(repo);
  assert.deepStrictEqual([m.adrs, m.adrDir], [[], 'design/adr']);
  // ADR を切ると adrEnabled は false（ファイルがあれば一覧は出す）
  store.setRepoSettings(repo, { adr: false, adrDir: 'docs/adr' });
  m = agents.repoMapGet(repo);
  assert.strictEqual(m.adrEnabled, false);
  assert.strictEqual(m.adrs.length, 2);
});

test('リポジトリの地図の言葉は、4言語とも訳があり、差し込みが一致する', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', 'repo-map.js'), 'utf8');
  const keys = [...src.matchAll(/^ {2}("(?:\\.|[^"\\])*"): \{/gm)].map((m) => JSON.parse(m[1]));
  assert.ok(keys.length > 15);
  const names = (x) => [...String(x).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  try {
    for (const key of keys) {
      for (const lang of ['en', 'es', 'fr', 'zh']) {
        assert.strictEqual(I18n.has(key, lang), true, `${lang}: ${key}`);
        I18n.setLanguage(lang);
        assert.strictEqual(names(I18n.tr(key)), names(key), `${lang}: ${key}`);
      }
      I18n.setLanguage('ja');
    }
  } finally {
    I18n.setLanguage('ja');
  }
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('locales/repo-map.js') < html.indexOf('renderer.js'));
  assert.match(html, /id="repoMapBtn"/);
  // 地図の画面の ADR の節は、言葉を tr() で出し、API は preload と遠隔操作の両方にある
  const r = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  for (const k of ['設計の判断（ADR）', '地図に戻る', 'ファイルを開く']) assert.ok(r.includes(`tr('${k}')`), k);
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(preload, /readRepoAdr: \(rel\) => call\('repoMap:adr'/);
  assert.ok(require('../src/remote').PROXY_CHANNELS.has('repoMap:adr'));
});
