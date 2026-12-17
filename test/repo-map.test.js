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
});
