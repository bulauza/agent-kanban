// 指示の入力の補助（@ でファイル・関数、# でタスク・Issue の補完。貼り付けたログを要点だけにする）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PA = require('../renderer/prompt-assist');
const { PromptRefs, walk } = require('../src/prompt-refs');
const git = require('../src/git');
const I18n = require('../renderer/i18n');
require('../renderer/locales/prompt-assist');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('@ / # は、行の先頭か空白・かっこのあとで、カーソルまでの語を読む', () => {
  assert.deepStrictEqual(PA.findTrigger('見て @src/ag', 10), { char: '@', query: 'src/ag', start: 3, end: 10 });
  assert.deepStrictEqual(PA.findTrigger('#12', 3), { char: '#', query: '12', start: 0, end: 3 });
  assert.deepStrictEqual(PA.findTrigger('（@', 2), { char: '@', query: '', start: 1, end: 2 });
  // メールアドレス・URL の # ・見出し・空白のあとでは出さない
  assert.strictEqual(PA.findTrigger('a@b.com', 7), null);
  assert.strictEqual(PA.findTrigger('https://x.com/#top', 18), null);
  assert.strictEqual(PA.findTrigger('## 見出し', 2), null);
  assert.strictEqual(PA.findTrigger('@src foo', 8), null);
  // 前の行の @ は見ない
  assert.strictEqual(PA.findTrigger('@a\nb', 4), null);
});

test('候補は、名前の先頭・語の頭・含む・飛び飛び の順に並べる', () => {
  const files = ['src/agent.js', 'renderer/prompt-assist.js', 'src/similar.js', 'test/agent.test.js', 'README.md'];
  assert.deepStrictEqual(PA.rankFiles('agent', files).slice(0, 2), ['src/agent.js', 'test/agent.test.js']);
  assert.strictEqual(PA.rankFiles('sim', files)[0], 'src/similar.js');
  assert.ok(PA.rankFiles('pas', files).includes('renderer/prompt-assist.js'));
  assert.deepStrictEqual(PA.rankFiles('zzz', files), []);
  assert.strictEqual(PA.rankFiles('', files, 3).length, 3);
});

test('関数・クラスの定義の行から名前を読む（呼び出しや制御文は読まない）', () => {
  const cases = {
    'function parseRefs(a) {': 'parseRefs',
    'export async function load() {': 'load',
    'class PromptRefs {': 'PromptRefs',
    'const rankFiles = (q, p) => rank(q);': 'rankFiles',
    'export const go = async () => {': 'go',
    '  async lookup({ kind }) {': 'lookup',
    'def summarize(text):': 'summarize',
    'func (s *Server) Handle(w http.ResponseWriter) {': 'Handle',
    'pub fn parse_args() -> Args {': 'parse_args',
    'interface Options {': 'Options',
    '  public void runTask(String id) {': 'runTask',
  };
  for (const [line, name] of Object.entries(cases)) assert.strictEqual(PA.symbolFromLine(line), name, line);
  for (const line of ['  if (x) {', '  foo(bar);', '  return run(x);', 'const x = 1;']) assert.strictEqual(PA.symbolFromLine(line), '', line);
});

test('入れる文字: ファイルは @パス、関数は `名前` (パス:行)、タスクは #task-ID', () => {
  assert.strictEqual(PA.fileToken('src/agent.js'), '@src/agent.js');
  assert.strictEqual(PA.fileToken('docs/my file.md'), '@docs/my\\ file.md');
  assert.strictEqual(PA.symbolToken({ name: 'run', path: 'src/a.js', line: 3 }), '`run` (src/a.js:3)');
  assert.strictEqual(PA.taskToken({ id: 'ab12cd34' }), '#task-ab12cd34');
});

test('送るときに、#task-ID と選んだ Issue の詳しいことを最後に書き足す（消したもの・知らない ID は書かない）', () => {
  const cards = [{ id: 'ab12cd34', title: 'ログイン画面', branch: 'agent/task-ab12cd34', worktreePath: '/w/ab', prUrl: 'https://github.com/o/r/pull/3', prompt: 'パスワード表示\nボタンを付ける', lastMessage: '付けました' }];
  const issues = [{ token: '#12', key: '#12', title: 'ログインできない', url: 'https://github.com/o/r/issues/12' }, { token: '#13', key: '#13', title: '消した', url: '' }];
  const labels = { head: '参照', status: '状態', branch: 'ブランチ', prompt: '指示' };
  const out = PA.expandRefs('#task-ab12cd34 と同じ形で #12 を直す。#task-ffffffff も', { cards, issues, labels, statusLabel: () => 'レビュー待ち' });
  assert.match(out, /\n\n---\n参照\n/);
  assert.match(out, /- #task-ab12cd34 「ログイン画面」 \(状態: レビュー待ち \/ ブランチ: agent\/task-ab12cd34 \/ worktree: \/w\/ab \/ PR: https:\/\/github.com\/o\/r\/pull\/3\)/);
  assert.match(out, /指示: パスワード表示 ボタンを付ける/);
  assert.match(out, /- #12 「ログインできない」 https:\/\/github.com\/o\/r\/issues\/12/);
  assert.doesNotMatch(out, /#13|ffffffff 「/);
  // 書き足したものがある指示をもう一度通しても、二重にならない
  assert.strictEqual(PA.expandRefs(out, { cards, issues, labels, statusLabel: () => 'レビュー待ち' }), out);
  // 参照が無ければそのまま
  assert.strictEqual(PA.expandRefs('#123 を直す', { cards, issues, labels }), '#123 を直す');
});

const STACK = `$ npm test
> app@1.0.0 test
> node --test

TypeError: Cannot read properties of undefined (reading 'id')
    at load (/app/src/store.js:12:5)
    at Object.<anonymous> (/app/src/main.js:40:3)
    at Module._compile (node:internal/modules/cjs/loader:1256:14)
    at Module.load (node:internal/modules/cjs/loader:1110:32)
    at Function.Module._load (node:internal/modules/cjs/loader:951:12)
    at run (/app/node_modules/x/index.js:3:1)
    at main (/app/src/cli.js:9:1)
${Array.from({ length: 40 }, (_, i) => `ok ${i + 1} - passes`).join('\n')}
not ok 41 - fails
# tests 41
# fail 1`;

test('エラーのログ・スタックトレースだけを、ログとみなす', () => {
  assert.strictEqual(PA.looksLikeLog(STACK), true);
  const py = ['Traceback (most recent call last):', '  File "a.py", line 3, in <module>', '    main()', '  File "a.py", line 2, in main', '    x()', '  File "b.py", line 9, in x', '    raise ValueError("bad")', 'ValueError: bad'].join('\n');
  assert.strictEqual(PA.looksLikeLog(py), true);
  // ふつうの文章・短いもの・コードのブロックはそのまま
  assert.strictEqual(PA.looksLikeLog('ログイン画面を直す\n- ボタンを付ける\n- テストを足す'), false);
  assert.strictEqual(PA.looksLikeLog('Error: x\n  at a (b.js:1:1)'), false);
  assert.strictEqual(PA.looksLikeLog(`\`\`\`\n${STACK}\n\`\`\``), false);
  const prose = Array.from({ length: 12 }, (_, i) => `手順 ${i + 1}: 画面を開いて確かめる`).join('\n');
  assert.strictEqual(PA.looksLikeLog(prose), false);
});

test('要点: エラーの行・スタックの先頭と自分のコードの行・最後の行を残し、省いた行の数を書く', () => {
  const s = PA.summarizeLog(STACK);
  assert.strictEqual(s.total, STACK.split('\n').length);
  assert.ok(s.kept < s.total / 2, `${s.kept} / ${s.total}`);
  assert.match(s.text, /^\$ npm test/);
  assert.match(s.text, /TypeError: Cannot read properties/);
  assert.match(s.text, /at load \(\/app\/src\/store\.js:12:5\)/);
  assert.match(s.text, /at main \(\/app\/src\/cli\.js:9:1\)/);
  assert.doesNotMatch(s.text, /Module\.load|Function\.Module\._load/);
  assert.match(s.text, /not ok 41 - fails/);
  assert.match(s.text, /# fail 1$/);
  assert.match(s.text, /⋮ \(\d+\)/);
  // 色の指定は消す
  assert.doesNotMatch(PA.summarizeLog(`\u001b[31mError: x\u001b[0m\n${STACK}`).text, /\u001b/);
});

test('とても長いログでも、要点は30行ほどに収める', () => {
  const big = Array.from({ length: 500 }, (_, i) => `[2026-12-17 10:00:${String(i % 60).padStart(2, '0')}] ERROR job ${i} failed`).join('\n');
  assert.strictEqual(PA.looksLikeLog(big), true);
  const s = PA.summarizeLog(big);
  assert.ok(s.kept <= 30);
  assert.match(s.text, /job 499 failed/);
});

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-pa-'));
  const run = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  run('init', '-q');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'store.js'), 'class Store {\n  loadCards() {\n    return load();\n  }\n}\nfunction loadAll() {}\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# app\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'secret.txt\n');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'x');
  run('add', 'src', 'README.md', '.gitignore');
  fs.writeFileSync(path.join(dir, 'src', 'new.js'), 'const loadNew = () => 1;\n'); // まだ add していない新しいファイル
  return dir;
}

test('ファイルの候補: git のファイル（新しいファイルも。.gitignore のものは除く）を探す', async () => {
  const dir = repo();
  const refs = new PromptRefs({ git: git.git });
  const files = await refs.lookup({ kind: 'files', root: dir, query: '', limit: 50 });
  assert.ok(files.includes('src/store.js') && files.includes('src/new.js') && files.includes('README.md'));
  assert.ok(!files.includes('secret.txt'));
  assert.deepStrictEqual((await refs.lookup({ kind: 'files', root: dir, query: 'store' })).slice(0, 1), ['src/store.js']);
  // 無いフォルダは空
  assert.deepStrictEqual(await refs.lookup({ kind: 'files', root: path.join(dir, 'nope'), query: '' }), []);
});

test('関数の候補: 名前に打った文字を含む定義を、ファイルと行と一緒に返す', async () => {
  const dir = repo();
  const refs = new PromptRefs({ git: git.git });
  const syms = await refs.lookup({ kind: 'symbols', root: dir, query: 'load' });
  const names = syms.map((s) => `${s.name}@${s.path}:${s.line}`);
  assert.ok(names.includes('loadCards@src/store.js:2'), names.join(','));
  assert.ok(names.includes('loadAll@src/store.js:6'), names.join(','));
  assert.ok(names.includes('loadNew@src/new.js:1'), names.join(','));
  // 呼び出しの行（return load();）は定義ではない
  assert.ok(!names.some((n) => n.startsWith('load@')), names.join(','));
  // 1文字・記号は探さない
  assert.deepStrictEqual(await refs.lookup({ kind: 'symbols', root: dir, query: 'l' }), []);
  assert.deepStrictEqual(await refs.lookup({ kind: 'symbols', root: dir, query: 'a.*' }), []);
});

test('git で管理していないフォルダは歩いて読み、node_modules などは飛ばす', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-pa-'));
  fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'i.js'), '');
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib', 'a.py'), '');
  assert.deepStrictEqual(walk(dir), ['lib/a.py']);
});

test('Issue の候補: 番号・題名で絞り込み、読めなければ空。しばらくは読み直さない', async () => {
  let calls = 0;
  const refs = new PromptRefs({
    git: git.git,
    listIssues: async () => {
      calls++;
      return [{ number: 12, title: 'ログインできない', url: 'u12' }, { number: 7, title: '画面が白い', url: 'u7' }];
    },
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-pa-'));
  assert.deepStrictEqual(await refs.lookup({ kind: 'issues', root: dir, query: '12' }), [{ number: 12, key: '#12', title: 'ログインできない', url: 'u12' }]);
  assert.strictEqual((await refs.lookup({ kind: 'issues', root: dir, query: '画面' }))[0].number, 7);
  assert.strictEqual(calls, 1);
  const broken = new PromptRefs({ git: git.git, listIssues: async () => { throw new Error('no gh'); } });
  assert.deepStrictEqual(await broken.lookup({ kind: 'issues', root: dir, query: '' }), []);
});

test('画面: スクリプトを読み込み、4つの指示の欄に付けて、送るときに書き足す。設定で止められる', () => {
  const html = read('renderer/index.html');
  for (const f of ['locales/prompt-assist.js', 'prompt-assist.js', 'prompt-assist-view.js']) assert.ok(html.includes(`<script src="${f}"></script>`), f);
  assert.ok(html.indexOf('prompt-assist-view.js') < html.indexOf('renderer.js'));
  const r = read('renderer/renderer.js');
  for (const id of ['nPrompt', 'followInput', 'cMsg', 'editPrompt']) assert.match(r, new RegExp(`PromptAssistView\\.bind\\(\\$\\('${id}'\\)`), id);
  assert.match(r, /prompt: assist\.expand\(\$\('nPrompt'\)\.value\)/);
  assert.match(r, /followAssist\.expand\(/);
  assert.match(r, /message: assist\.expand\(\$\('cMsg'\)\.value\)/);
  assert.match(r, /editAssist\.expand\(/);
  assert.match(r, /id="sPromptAssist"/);
  assert.match(read('main.js'), /'promptAssist'/);
  assert.match(read('main.js'), /handle\('prompt:refs'/);
  assert.match(read('preload.js'), /promptRefs: \(p\) => call\('prompt:refs', p\)/);
  assert.match(read('src/remote.js'), /'prompt:refs'/);
});

test('補助の文言は4言語に訳されている', () => {
  const src = read('renderer/prompt-assist-view.js') + read('renderer/renderer.js').split('\n').filter((l) => l.includes('sPromptAssist')).join('\n');
  const keys = [...src.matchAll(/\btr\(\s*'((?:\\'|[^'])*)'/g)].map((m) => m[1]).filter((k) => /[぀-ヿ一-鿿]/.test(k));
  assert.ok(keys.length >= 10);
  for (const lang of ['en', 'es', 'fr', 'zh']) for (const k of keys) assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
});
