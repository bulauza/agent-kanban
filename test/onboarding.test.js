// 初めて使う人の案内（src/onboarding.js・renderer/onboarding.js）を確かめる
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ob = require('../src/onboarding');
const Onb = require('../renderer/onboarding');
const I18n = require('../renderer/i18n');
const rs = require('../src/repo-setup');
const git = require('../src/git');

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-onb-'));
const out = (cwd, ...a) => execFileSync('git', a, { cwd }).toString().trim();

// ---- ログインの確かめ方 ----
const fakeRun = (table) => async (cmd, args) => table[`${path.basename(cmd)} ${args.join(' ')}`] || { code: 1, out: '' };

test('checkLogins: 入っていないものは missing、確かめ方が無いものは unknown', async () => {
  const r = await ob.checkLogins({ claude: null, droid: '/bin/droid' }, { run: fakeRun({}), env: {}, home: tmpdir() });
  assert.deepStrictEqual(r, { claude: 'missing', droid: 'unknown' });
});

test('checkLogins: claude auth status の loggedIn を読む', async () => {
  const home = tmpdir();
  const yes = await ob.checkLogins({ claude: '/x/claude' }, { run: fakeRun({ 'claude auth status': { code: 0, out: '{ "loggedIn": true }' } }), env: {}, home });
  assert.strictEqual(yes.claude, 'ok');
  const no = await ob.checkLogins({ claude: '/x/claude' }, { run: fakeRun({ 'claude auth status': { code: 1, out: '{ "loggedIn": false }' } }), env: {}, home });
  assert.strictEqual(no.claude, 'no');
  // API キーがあればコマンドを動かさずにログイン済みとみなす
  const key = await ob.checkLogins({ claude: '/x/claude' }, { run: () => assert.fail('動かさない'), env: { ANTHROPIC_API_KEY: 'k' }, home });
  assert.strictEqual(key.claude, 'ok');
  // 時間切れは分からない
  const slow = await ob.checkLogins({ claude: '/x/claude' }, { run: async () => ({ code: 1, out: '', timedOut: true }), env: {}, home });
  assert.strictEqual(slow.claude, 'unknown');
});

test('checkLogins: codex / cursor / gemini / amp', async () => {
  const home = tmpdir();
  const run = fakeRun({
    'codex login status': { code: 0, out: 'Logged in using ChatGPT' },
    'cursor-agent status': { code: 0, out: 'Not logged in' },
  });
  const r = await ob.checkLogins({ codex: '/x/codex', cursor: '/x/cursor-agent', gemini: '/x/gemini', amp: '/x/amp' }, { run, env: {}, home });
  assert.deepStrictEqual(r, { codex: 'ok', cursor: 'no', gemini: 'no', amp: 'no' });
  fs.mkdirSync(path.join(home, '.gemini'));
  fs.writeFileSync(path.join(home, '.gemini', 'oauth_creds.json'), '{}');
  const g = await ob.checkLogins({ gemini: '/x/gemini', amp: '/x/amp' }, { run, env: { AMP_API_KEY: 'k' }, home });
  assert.deepStrictEqual(g, { gemini: 'ok', amp: 'ok' });
});

test('checkLogins: 確かめる途中で例外が出ても unknown にする', async () => {
  const r = await ob.checkLogins({ codex: '/x/codex' }, { run: async () => { throw new Error('boom'); }, env: {}, home: tmpdir() });
  assert.strictEqual(r.codex, 'unknown');
});

// ---- 練習用リポジトリ ----
test('practiceName: 使われている名前は避け、空のフォルダは使う', () => {
  const parent = tmpdir();
  assert.strictEqual(ob.practiceName(parent), 'worktree-kanban-practice');
  fs.mkdirSync(path.join(parent, 'worktree-kanban-practice'));
  assert.strictEqual(ob.practiceName(parent), 'worktree-kanban-practice');
  fs.writeFileSync(path.join(parent, 'worktree-kanban-practice', 'x'), '');
  assert.strictEqual(ob.practiceName(parent), 'worktree-kanban-practice-2');
});

test('createPracticeRepo: サンプルのファイルが入った main ブランチを作る（2回目は別の名前）', async () => {
  const parent = tmpdir();
  const a = await ob.createPracticeRepo({ parent, createRepo: rs.createRepo, git });
  assert.strictEqual(a.dir, path.join(parent, 'worktree-kanban-practice'));
  assert.strictEqual(out(a.dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.strictEqual(out(a.dir, 'status', '--porcelain'), '');
  assert.deepStrictEqual(out(a.dir, 'log', '--format=%s').split('\n'), ['Add practice files', 'Initial commit']);
  for (const f of Object.keys(ob.PRACTICE_FILES)) assert.strictEqual(fs.readFileSync(path.join(a.dir, f), 'utf8'), ob.PRACTICE_FILES[f]);
  assert.strictEqual(execFileSync(process.execPath, ['hello.js'], { cwd: a.dir }).toString().trim(), 'Hello, world!');
  const b = await ob.createPracticeRepo({ parent, createRepo: rs.createRepo, git });
  assert.strictEqual(path.basename(b.dir), 'worktree-kanban-practice-2');
});

test('practiceTask: 練習のタスクにタイトルと指示がある', () => {
  const t = ob.practiceTask();
  assert.ok(t.title && t.prompt.includes('hello.js'));
});

// ---- 吹き出しの段階 ----
test('stepOf: 練習の流れに沿って段階が進む', () => {
  const repo = '/p';
  const tour = { repo, cardId: null, sawDiff: false };
  const ctx = (o) => ({ repoPath: repo, card: null, modalNew: false, selected: null, tab: 'chat', ...o });
  assert.strictEqual(Onb.stepOf(null, ctx()), null);
  assert.strictEqual(Onb.stepOf(tour, ctx({ repoPath: '/other' })), 'away');
  assert.strictEqual(Onb.stepOf(tour, ctx()), 'create');
  assert.strictEqual(Onb.stepOf(tour, ctx({ modalNew: true })), 'submit');
  const t2 = { ...tour, cardId: 'c1' };
  const c = (o) => ({ id: 'c1', status: 'running', ...o });
  assert.strictEqual(Onb.stepOf(t2, ctx({ card: c({ status: 'todo' }) })), 'start');
  assert.strictEqual(Onb.stepOf(t2, ctx({ card: c() })), 'open');
  assert.strictEqual(Onb.stepOf(t2, ctx({ card: c(), selected: 'c1' })), 'watch');
  assert.strictEqual(Onb.stepOf(t2, ctx({ card: c({ permissions: [{ id: 'r' }] }) })), 'approve');
  assert.strictEqual(Onb.stepOf(t2, ctx({ card: c({ status: 'review' }) })), 'open');
  assert.strictEqual(Onb.stepOf(t2, ctx({ card: c({ status: 'review' }), selected: 'c1' })), 'diff');
  assert.strictEqual(Onb.stepOf({ ...t2, sawDiff: true }, ctx({ card: c({ status: 'review' }), selected: 'c1' })), 'merge');
  assert.strictEqual(Onb.stepOf({ ...t2, sawDiff: true }, ctx({ card: c({ status: 'failed' }), selected: 'c1' })), 'failed');
  assert.strictEqual(Onb.stepOf({ ...t2, sawDiff: true }, ctx({ card: c({ status: 'review', mergeQueue: {} }), selected: 'c1' })), 'watch');
  assert.strictEqual(Onb.stepOf(t2, ctx({ card: c({ status: 'done' }) })), 'finish');
  // すべての段階に吹き出しの文がある
  for (const s of Object.keys(Onb.TARGETS)) assert.ok(Onb.messageOf(s), s);
});

test('isFirstRun: 案内を見ておらず、リポジトリを開いたことがないときだけ', () => {
  assert.strictEqual(Onb.isFirstRun({ repoPath: '', recentRepoPaths: [] }, {}), true);
  assert.strictEqual(Onb.isFirstRun({}, {}), true);
  assert.strictEqual(Onb.isFirstRun({ repoPath: '', recentRepoPaths: [] }, { seen: true }), false);
  assert.strictEqual(Onb.isFirstRun({ repoPath: '/r' }, {}), false);
  assert.strictEqual(Onb.isFirstRun({ repoPath: '', recentRepoPaths: ['/r'] }, {}), false);
});

test('statusRows / canPractice: 足りないものと、そのときに打つコマンドを出す', () => {
  const env = {
    platform: 'darwin',
    git: '/usr/bin/git',
    gh: { installed: false, loggedIn: false },
    agents: [
      { id: 'claude', label: 'Claude Code', path: '/x/claude', login: 'no' },
      { id: 'codex', label: 'Codex CLI', path: null, login: 'missing' },
      { id: 'gemini', label: 'Gemini CLI', path: null, login: 'missing' },
    ],
  };
  const rows = Onb.statusRows(env, ['claude', 'codex']);
  // 使う設定でも入ってもいない gemini は出さない
  assert.deepStrictEqual(rows.map((r) => r.label), ['git', 'Claude Code', 'Codex CLI', 'gh（なくても練習できます）']);
  assert.strictEqual(rows[1].cmd, Onb.HINTS.claude.login);
  assert.strictEqual(rows[2].cmd, Onb.HINTS.codex.install);
  assert.strictEqual(Onb.canPractice(env), false); // ログインしていない claude しかない
  env.agents[0].login = 'unknown';
  assert.strictEqual(Onb.canPractice(env), true);
  assert.strictEqual(Onb.canPractice({ ...env, git: null }), false);
  const none = Onb.statusRows({ ...env, agents: [] }, ['claude']);
  assert.ok(none.some((r) => !r.ok && /CLI/.test(r.text)));
});

test('案内の言葉は、4言語とも訳があり、差し込みが一致する', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', 'onboarding.js'), 'utf8');
  const keys = [...src.matchAll(/^ {2}("(?:\\.|[^"\\])*"): \{/gm)].map((m) => JSON.parse(m[1]));
  const used = [];
  for (const f of ['renderer/onboarding.js', 'src/onboarding.js']) {
    const s = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    for (const m of s.matchAll(/\btr\(\s*('(?:\\'|[^'])*')/g)) used.push(Function(`"use strict"; return ${m[1]};`)());
  }
  const names = (x) => [...String(x).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  try {
    for (const key of [...new Set([...keys, ...used])]) {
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
  assert.ok(html.indexOf('locales/onboarding.js') < html.indexOf('src="renderer.js"'));
  assert.ok(html.indexOf('src="renderer.js"') < html.indexOf('src="onboarding.js"'));
  assert.match(html, /id="onboardingBtn"/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8'), /onboarding:createPractice/);
});
