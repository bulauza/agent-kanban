// まとめて探す検索（src/search.js と画面の renderer/search-view.js）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Search = require('../src/search');
const SearchView = require('../renderer/search-view');
const I18n = require('../renderer/i18n.js');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function repo(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-search-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const card = (o) => ({ id: o.id, title: '', prompt: '', status: 'todo', repoPath: '/r', createdAt: 1, logs: [], ...o });

test('語は空白（全角も）で区切り、大文字小文字・全角半角をそろえる', () => {
  assert.deepStrictEqual(Search.terms('  Ｆｏｏ　bar  FOO '), ['foo', 'bar']);
  assert.deepStrictEqual(Search.terms(''), []);
  assert.strictEqual(Search.normalize('ＡＢＣｱｲｳ'), 'abcアイウ');
});

test('AND 検索: すべての語がどこかの欄にあるものだけ。題名の一致を上、そのあと新しいもの', () => {
  const cards = [
    card({ id: 'old', title: 'ログイン画面', prompt: 'OAuth を使う', createdAt: 10 }),
    card({ id: 'new', title: '設定', prompt: 'ログイン の OAuth を直す', createdAt: 20 }),
    card({ id: 'title', title: 'OAuth ログイン', createdAt: 5 }),
    card({ id: 'half', title: 'ログイン', createdAt: 30 }),
  ];
  const r = Search.search({ query: 'ログイン oauth', cards, repos: [{ path: '/r' }] });
  assert.deepStrictEqual(
    r.groups.card.map((x) => x.id),
    ['title', 'new', 'old'],
  );
  assert.strictEqual(r.groups.card[0].titleHit, true);
  assert.strictEqual(r.counts.card, 3);
  assert.strictEqual(r.total, 3);
});

test('カード: 会話のログ（返事・指示）と Issue の番号でも当たり、完了したものも含む。ツールの出力は探さない', () => {
  const cards = [
    card({ id: 'a', status: 'done', mergedAt: 100, logs: [{ t: 50, kind: 'text', text: 'キャッシュを Redis に変えました' }] }),
    card({ id: 'b', issue: { number: 42, title: 'x' }, title: '#42 何か' }),
    card({ id: 'c', logs: [{ t: 1, kind: 'tool_result', text: 'redis の出力' }] }),
  ];
  const r = Search.search({ query: 'REDIS', cards, repos: [{ path: '/r' }] });
  assert.deepStrictEqual(r.groups.card.map((x) => x.id), ['a']);
  assert.strictEqual(r.groups.card[0].field, 'log');
  assert.strictEqual(r.groups.card[0].status, 'done');
  assert.match(r.groups.card[0].excerpt.text, /Redis/);
  const n = Search.search({ query: '42', cards, repos: [{ path: '/r' }] });
  assert.deepStrictEqual(n.groups.card.map((x) => x.id), ['b']);
  assert.strictEqual(n.groups.card[0].issue, '#42');
});

test('ほかのリポジトリのカードは、そのリポジトリを範囲に入れたときだけ', () => {
  const cards = [card({ id: 'a', title: 'foo', repoPath: '/a' }), card({ id: 'b', title: 'foo', repoPath: '/b' })];
  assert.deepStrictEqual(Search.search({ query: 'foo', cards, repos: [{ path: '/a' }] }).groups.card.map((x) => x.id), ['a']);
  assert.deepStrictEqual(Search.search({ query: 'foo', cards, repos: [{ path: '/a' }, { path: '/b' }] }).groups.card.map((x) => x.id).sort(), ['a', 'b']);
});

test('抜粋は当たったところの前後で、印の位置は抜粋の中の文字を指す', () => {
  const long = `${'あ'.repeat(100)}ここに　ＫＥＹＷＯＲＤ　があります${'い'.repeat(200)}`;
  const ex = Search.excerpt(long, ['keyword']);
  assert.ok(ex.text.startsWith('…') && ex.text.endsWith('…'));
  assert.ok(ex.text.length < 160);
  assert.strictEqual(ex.marks.length, 1);
  const [a, b] = ex.marks[0];
  assert.strictEqual(ex.text.slice(a, b), 'ＫＥＹＷＯＲＤ');
  // 当たらなければ頭から
  assert.deepStrictEqual(Search.excerpt('abc', ['zzz']), { text: 'abc', marks: [] });
});

test('件数の上限: 種類ごとに limit まで。counts には全部の数', () => {
  const cards = Array.from({ length: 30 }, (_, i) => card({ id: `c${i}`, title: 'same', createdAt: i }));
  const r = Search.search({ query: 'same', cards, repos: [{ path: '/r' }], limit: 5 });
  assert.strictEqual(r.groups.card.length, 5);
  assert.strictEqual(r.counts.card, 30);
  assert.strictEqual(r.groups.card[0].id, 'c29');
  assert.strictEqual(Search.search({ query: 'same', cards, repos: [{ path: '/r' }], limit: 9999 }).groups.card.length, 30);
  assert.strictEqual(Search.search({ query: '   ', cards, repos: [{ path: '/r' }] }).total, 0);
});

test('ADR・学んだこと・地図をファイルから探し、文書を開ける', () => {
  const dir = repo({
    'docs/adr/0001-キャッシュ.md': '# キャッシュに Redis を使う\n\n- 日付: 2026-01-02\n\n## 決めたこと\n\nRedis を使う。\n',
    'docs/adr/0002-ログ.md': '# ログの形\n\n- 日付: 2026-03-04\n\n## 決めたこと\n\nJSON にする。Redis には送らない。\n',
    '.worktree-kanban/notes.md': '# このリポジトリで学んだこと\n\n説明 Redis\n\n- テストは npm test で動かす\n- Redis はローカルで起動しておく\n',
    '.worktree-kanban/map.md': '# 地図\n\n## src/cache.js\n\nRedis の接続\n\n## src/log.js\n\nログ\n',
  });
  const r = Search.search({ query: 'redis', cards: [], repos: [{ path: dir }] });
  // 題名の一致が先
  assert.deepStrictEqual(r.groups.adr.map((x) => x.num), [1, 2]);
  assert.strictEqual(r.groups.adr[0].rel, 'docs/adr/0001-キャッシュ.md');
  assert.strictEqual(r.groups.adr[0].titleHit, true);
  // 学んだことは箇条書きの1件ずつ（前書きの段落は入れない）
  assert.deepStrictEqual(r.groups.note.map((x) => x.title), ['Redis はローカルで起動しておく']);
  assert.strictEqual(r.groups.note[0].line, 6);
  assert.deepStrictEqual(r.groups.map.map((x) => x.title), ['src/cache.js']);
  assert.strictEqual(r.groups.map[0].rel, '.worktree-kanban/map.md');

  // 置き場所の設定に合わせる
  const other = repo({ 'design/0001-x.md': '# Redis X\n' });
  assert.strictEqual(Search.search({ query: 'redis', repos: [{ path: other }] }).groups.adr.length, 0);
  assert.strictEqual(Search.search({ query: 'redis', repos: [{ path: other, adrDir: 'design' }] }).groups.adr.length, 1);

  // 開く: 決まったファイルだけ
  assert.match(Search.readDoc({ repoPath: dir, kind: 'adr', rel: 'docs/adr/0002-ログ.md' }).text, /JSON にする/);
  assert.match(Search.readDoc({ repoPath: dir, kind: 'note' }).text, /npm test/);
  assert.match(Search.readDoc({ repoPath: dir, kind: 'map' }).text, /src\/cache\.js/);
  assert.throws(() => Search.readDoc({ repoPath: dir, kind: 'adr', rel: '../../etc/passwd' }));
  assert.throws(() => Search.readDoc({ repoPath: dir, kind: 'file', rel: 'README.md' }));
});

test('地図のファイルがなくても動く', () => {
  const dir = repo({});
  const r = Search.search({ query: 'x', cards: [], repos: [{ path: dir }] });
  assert.deepStrictEqual(r.groups.map, []);
  assert.strictEqual(Search.readDoc({ repoPath: dir, kind: 'map' }).text, '');
});

test('チャンネルは main.js にあり、リモート・API・スマホの許可リストに入っている', () => {
  const main = read('main.js');
  for (const c of ['search:query', 'search:doc']) {
    assert.ok(main.includes(`handle('${c}'`), c);
    assert.ok(require('../src/remote').isProxyChannel(c), `remote ${c}`);
    assert.ok(require('../src/mobile-server').MOBILE_CHANNELS.has(c), `mobile ${c}`);
    assert.ok(read('src/api-server.js').includes(`'${c}'`), `api ${c}`);
  }
  assert.match(read('preload.js'), /search: \(p\) => call\('search:query'/);
});

test('画面: 印の HTML は文字をエスケープし、種類ごとに分けて出す', () => {
  assert.strictEqual(SearchView.markHtml('a<b>c', [[1, 4]]), 'a<mark>&lt;b&gt;</mark>c');
  assert.strictEqual(SearchView.titleHtml('Foo ＢＡＲ', ['bar']), 'Foo <mark>ＢＡＲ</mark>');
  const result = Search.search({ query: 'foo', cards: [card({ id: 'a', title: 'foo <x>' })], repos: [{ path: '/r' }] });
  const html = SearchView.groupsHtml({ ...result, repos: ['/r'] });
  assert.match(html, /search-group/);
  assert.match(html, /data-si="0"/);
  assert.match(html, /&lt;x&gt;/);
  assert.doesNotMatch(html, /<x>/);
  assert.match(SearchView.groupsHtml({ terms: ['zz'], groups: { card: [], adr: [], note: [], map: [] }, counts: {}, total: 0 }), /見つかりませんでした/);
  assert.deepStrictEqual(SearchView.flatItems(result).map((x) => x.id), ['a']);
});

test('近道は Mac では ⌘K、ほかでは Ctrl+K', () => {
  assert.strictEqual(SearchView.isShortcut({ key: 'k', metaKey: true }, true), true);
  assert.strictEqual(SearchView.isShortcut({ key: 'k', ctrlKey: true }, true), false);
  assert.strictEqual(SearchView.isShortcut({ key: 'k', ctrlKey: true }, false), true);
  assert.strictEqual(SearchView.isShortcut({ key: 'k', ctrlKey: true, shiftKey: true }, false), false);
  assert.strictEqual(SearchView.isShortcut({ key: 'j', metaKey: true }, true), false);
});

test('検索の画面の文言は、4言語とも訳がある', () => {
  const src = read('renderer/search-view.js');
  const keys = [...src.matchAll(/\btr\(\s*'((?:\\'|[^'])*)'/g)].map((m) => m[1]);
  assert.ok(keys.length >= 10);
  const missing = [];
  for (const k of keys) for (const lang of ['en', 'es', 'fr', 'zh']) if (!I18n.has(k, lang)) missing.push(`${lang}: ${k}`);
  assert.deepStrictEqual(missing, []);
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('locales/search.js') < html.indexOf('search-view.js'));
  assert.ok(html.indexOf('search-view.js') < html.indexOf('renderer.js"'));
});
