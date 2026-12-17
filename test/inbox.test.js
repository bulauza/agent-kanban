// 承認と質問をまとめて片付ける画面（src/inbox.js・renderer/inbox-view.js）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Inbox = require('../src/inbox');
const I18n = require('../renderer/i18n.js');
const AppView = require('../renderer/app-view.js');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const perm = (id, toolName, input, at) => ({ id, toolName, summary: input.command || input.file_path || input.url || '', detail: JSON.stringify(input, null, 2), at });
const cardOf = (id, repoPath, extra) => ({ id, title: `T-${id}`, repoPath, status: 'running', agent: 'claude', ...extra });

test('collect: 全部のリポジトリから承認待ち・質問・仕様の質問を古い順に集める', () => {
  const cards = [
    cardOf('a', '/r1', { permissions: [perm('p1', 'Bash', { command: 'npm test' }, 30)], logs: ['x'] }),
    cardOf('b', '/r2', { questions: [{ id: 'q1', questions: [{ question: 'どっち？', header: 'H', multiSelect: false, options: [{ label: 'A', description: '' }] }], at: 10 }] }),
    cardOf('c', '/r2', { status: 'review', specState: 'pending', specQuestions: [{ question: '目的は？', header: '', multiSelect: false, options: [] }], finishedAt: 20 }),
    // 仕様の確認が済んだもの・質問の空のものは入れない
    cardOf('d', '/r1', { status: 'review', specState: 'settled', specQuestions: [{ question: 'x' }] }),
    cardOf('e', '/r1', { questions: [{ id: 'q2', questions: [] }] }),
    null,
  ];
  const items = Inbox.collect(cards);
  assert.deepStrictEqual(items.map((x) => [x.kind, x.key]), [['question', 'q:q1'], ['spec', 's:c'], ['permission', 'p:p1']]);
  assert.deepStrictEqual(items[2].card, { id: 'a', title: 'T-a', repoPath: '/r1', agent: 'claude', status: 'running' }, 'ログなどは載せない');
  assert.strictEqual(items[2].reqId, 'p1');
  assert.deepStrictEqual(Inbox.collect(undefined), []);
});

test('similarKey: Bash はコマンドの頭（npm などは2語目まで）、ファイルのツールはツール名、WebFetch はサイトで分ける', () => {
  const key = (toolName, input) => Inbox.similarKey({ toolName, ...perm('x', toolName, input, 0) }).key;
  assert.strictEqual(key('Bash', { command: 'npm test -- --watch' }), 'Bash:npm test');
  assert.strictEqual(key('Bash', { command: 'npm run lint' }), 'Bash:npm run lint');
  assert.strictEqual(key('Bash', { command: 'cd /x && NODE_ENV=test git status' }), 'Bash:git status');
  assert.strictEqual(key('Bash', { command: 'ls -la' }), 'Bash:ls');
  assert.strictEqual(key('Bash', { command: 'git -C a log' }), 'Bash:git');
  assert.strictEqual(key('Edit', { file_path: '/a.js' }), key('Edit', { file_path: '/b.js' }));
  assert.notStrictEqual(key('Edit', { file_path: '/a.js' }), key('Write', { file_path: '/a.js' }));
  assert.strictEqual(key('WebFetch', { url: 'https://example.com/a' }), 'WebFetch:example.com');
  assert.strictEqual(key('mcp__x__y', { q: 1 }), 'mcp__x__y');
  // 入力の全文が切れていて読めないときは、要約から決める
  assert.strictEqual(Inbox.similarKey({ toolName: 'Bash', summary: 'pnpm install foo', detail: '{"command": "pnpm inst' }).key, 'Bash:pnpm install');
});

test('group: 似た承認が2件以上なら最初の位置に1つにまとめ、質問はまとめない', () => {
  const cards = [
    cardOf('a', '/r1', { permissions: [perm('p1', 'Bash', { command: 'npm test' }, 1), perm('p3', 'Edit', { file_path: '/a' }, 3)] }),
    cardOf('b', '/r2', { permissions: [perm('p2', 'Bash', { command: 'npm test -- x' }, 2), perm('p5', 'Bash', { command: 'rm -rf dist' }, 5)] }),
    cardOf('c', '/r2', { questions: [{ id: 'q1', questions: [{ question: '?', options: [] }], at: 4 }], permissions: [perm('p6', 'Bash', { command: 'npm test' }, 6)] }),
  ];
  const entries = Inbox.group(Inbox.collect(cards));
  assert.deepStrictEqual(
    entries.map((e) => (e.type === 'group' ? [e.key, e.label, e.items.map((x) => x.reqId)] : [e.key])),
    [['g:Bash:npm test', 'Bash: npm test', ['p1', 'p2', 'p6']], ['p:p3'], ['q:q1'], ['p:p5']],
  );
  assert.deepStrictEqual(Inbox.group(null), []);
});

test('nextSelection: 片付けたら同じ位置の次、最後なら前を選ぶ', () => {
  const E = (...keys) => keys.map((key) => ({ key }));
  assert.strictEqual(Inbox.nextSelection([], E('a', 'b'), null), 'a');
  assert.strictEqual(Inbox.nextSelection(['a', 'b', 'c'], E('a', 'b', 'c'), 'b'), 'b');
  assert.strictEqual(Inbox.nextSelection(['a', 'b', 'c'], E('a', 'c'), 'b'), 'c');
  assert.strictEqual(Inbox.nextSelection(['a', 'b', 'c'], E('a', 'b'), 'c'), 'b');
  assert.strictEqual(Inbox.nextSelection(['a', 'b'], E('x'), 'b'), 'x');
  assert.strictEqual(Inbox.nextSelection(['a'], E(), 'a'), null);
});

test('ボードに全部のリポジトリの受信箱を載せ、画面とボタンを用意する', () => {
  const main = read('main.js');
  assert.match(main, /inbox: Inbox\.collect\(store\.cards\)/, '今のリポジトリだけでなく全部のタスクから集める');
  assert.ok(AppView.VIEWS.includes('inbox'));
  assert.strictEqual(AppView.normalizeView('inbox'), 'inbox');
  const html = read('renderer/index.html');
  assert.match(html, /data-view="inbox"/);
  assert.match(html, /id="inboxView"/);
  assert.match(html, /id="inboxBtn"/);
  const order = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  for (const f of ['locales/inbox.js', '../src/inbox.js', 'renderer.js']) assert.ok(order.indexOf(f) >= 0 && order.indexOf(f) < order.indexOf('inbox-view.js'), f);
});

test('画面の文言は4言語とも訳があり、差し込みが一致する', () => {
  const src = read('renderer/inbox-view.js');
  const keys = [];
  const re = /\btr\(\s*('(?:\\'|[^'])*')/g;
  let m;
  while ((m = re.exec(src))) keys.push(Function(`"use strict"; return ${m[1]};`)());
  assert.ok(keys.length >= 25, String(keys.length));
  const missing = [];
  for (const key of new Set(keys)) {
    const names = [...key.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join();
    for (const lang of ['en', 'es', 'fr', 'zh']) {
      if (!I18n.has(key, lang)) missing.push(`${lang}: ${key}`);
      I18n.setLanguage(lang);
      const got = [...I18n.tr(key).matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join();
      if (got !== names) missing.push(`ph ${lang}: ${key}`);
    }
  }
  I18n.setLanguage('ja');
  assert.deepStrictEqual(missing, []);
});

test('キー操作: Y・N・A と移動・数字・タスクを開くを受け付け、入力欄では使わない', () => {
  const src = read('renderer/inbox-view.js');
  for (const k of ["'y'", "'n'", "'a'", "'j'", "'k'", "'o'", 'ArrowDown', 'ArrowUp']) assert.ok(src.includes(k), k);
  assert.match(src, /TEXTAREA/);
  // 「常に許可」はタスクごとに1回だけ送る（同じタスクの同じツールは1回で全部片付くので、2回目はエラーになる）
  assert.match(src, /seen\.has\(k\)/);
  const r = read('renderer/renderer.js');
  assert.match(r, /state\.view !== 'inbox' \|\| !\$\('modal'\)\.classList\.contains\('hidden'\)/, 'ダイアログが開いているときは使わない');
});

test('画面の文言の訳は、index.html が読む辞書に入っている（node だけにある辞書に頼らない）', () => {
  const vm = require('node:vm');
  const html = read('renderer/index.html');
  const files = [...html.matchAll(/<script src="(locales\/[^"]+)"/g)].map((x) => x[1]);
  const table = {};
  for (const f of files) vm.runInNewContext(read(`renderer/${f}`), { I18n: { add: (e) => Object.assign(table, e) } });
  const src = read('renderer/inbox-view.js');
  const re = /\btr\(\s*('(?:\\'|[^'])*')/g;
  const missing = [];
  let m;
  while ((m = re.exec(src))) {
    const key = Function(`"use strict"; return ${m[1]};`)();
    if (!table[key] || !table[key].en) missing.push(key);
  }
  assert.deepStrictEqual(missing, []);
});
