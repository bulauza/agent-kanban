// 成果物のギャラリー: 集める（src/gallery.js）・絞り込む（renderer/gallery-view.js）・言葉
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const gallery = require('../src/gallery');
const GalleryView = require('../renderer/gallery-view');
const I18n = require('../renderer/i18n');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function repoWithTask() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wk-gallery-')));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString().trim();
  g(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n');
  fs.writeFileSync(path.join(repo, 'old.png'), PNG); // ベースからあるもの（出さない）
  g(repo, 'add', '.');
  g(repo, 'commit', '-qm', 'init');
  const base = g(repo, 'rev-parse', 'HEAD');
  const wt = path.join(tmp, 'wt');
  g(repo, 'worktree', 'add', '-q', '-b', 'agent/t1', wt, base);
  fs.mkdirSync(path.join(wt, 'out'));
  fs.writeFileSync(path.join(wt, 'out', 'thumb.png'), PNG);
  fs.writeFileSync(path.join(wt, 'notes.txt'), 'x');
  g(wt, 'add', '.');
  g(wt, 'commit', '-qm', 'work');
  fs.writeFileSync(path.join(wt, 'anim.gif'), 'GIF89a'); // 未追跡
  fs.writeFileSync(path.join(wt, 'clip.mp4'), Buffer.alloc(2048)); // 未追跡
  return { tmp, repo, wt, base, g };
}

test('git のタスク: ベースから足したメディアと、ログの画面・画面の比較を集める', async () => {
  const { tmp, repo, wt, base } = repoWithTask();
  const vcDir = path.join(tmp, 'vc');
  fs.mkdirSync(path.join(vcDir, 'cards', 'c1'), { recursive: true });
  fs.writeFileSync(path.join(vcDir, 'cards', 'c1', '0-task.png'), PNG);
  const cards = [
    {
      id: 'c1',
      title: 'サムネを作る',
      repoPath: repo,
      worktreePath: wt,
      branch: 'agent/t1',
      baseCommit: base,
      createdAt: 1000,
      logs: [{ t: 5000, kind: 'tool_result', text: 'screenshot', images: [{ mediaType: 'image/png', data: PNG.toString('base64') }, { omitted: 'x' }] }],
      visualCompare: { state: 'done', endedAt: 6000, pages: [{ path: '/', files: { base: '0-base.png', task: '0-task.png', diff: '0-diff.png' } }, { path: '/err', error: 'x' }] },
    },
    { id: 'chat1', kind: 'chat', title: '会話', repoPath: repo, logs: [] },
  ];
  const r = await gallery.list(cards);
  const byKey = Object.fromEntries(r.items.map((x) => [`${x.src}:${x.key}`, x]));
  assert.deepStrictEqual(Object.keys(byKey).sort(), ['file:anim.gif', 'file:clip.mp4', 'file:out/thumb.png', 'log:5000:0', 'vc:0']);
  assert.strictEqual(byKey['file:out/thumb.png'].kind, 'image');
  assert.strictEqual(byKey['file:anim.gif'].kind, 'gif');
  assert.strictEqual(byKey['file:clip.mp4'].kind, 'video');
  assert.strictEqual(byKey['log:5000:0'].kind, 'screen');
  assert.strictEqual(byKey['vc:0'].kind, 'screen');
  assert.strictEqual(byKey['file:clip.mp4'].size, 2048);
  assert.deepStrictEqual(r.cards.map((c) => [c.id, c.count]), [['c1', 5]]);
  // 新しい順
  for (let i = 1; i < r.items.length; i++) assert.ok(r.items[i - 1].at >= r.items[i].at);

  const png = await gallery.read(cards, vcDir, byKey['file:out/thumb.png'].id);
  assert.strictEqual(png.mediaType, 'image/png');
  assert.strictEqual(png.data, PNG.toString('base64'));
  const shot = await gallery.read(cards, vcDir, byKey['log:5000:0'].id);
  assert.strictEqual(shot.data, PNG.toString('base64'));
  const vc = await gallery.read(cards, vcDir, byKey['vc:0'].id);
  assert.strictEqual(vc.data, PNG.toString('base64'));
  const big = await gallery.read(cards, vcDir, byKey['file:clip.mp4'].id, { maxBytes: 1000 });
  assert.strictEqual(big.tooBig, true);
  assert.strictEqual(big.data, undefined);
  assert.strictEqual(gallery.filePath(cards, vcDir, byKey['file:anim.gif'].id), path.join(wt, 'anim.gif'));

  // フォルダの外・メディアでないものは読ませない
  await assert.rejects(() => gallery.read(cards, vcDir, 'c1|file|../repo/old.png'));
  await assert.rejects(() => gallery.read(cards, vcDir, 'c1|file|notes.txt'));
  await assert.rejects(() => gallery.read(cards, vcDir, `c1|file|${path.join(repo, 'old.png')}`));
  await assert.rejects(() => gallery.read(cards, vcDir, 'nope|file|out/thumb.png'));
});

test('worktree を消したタスクは、ブランチから読む', async () => {
  const { repo, wt, base, g } = repoWithTask();
  g(repo, 'worktree', 'remove', '--force', wt);
  const cards = [{ id: 'c1', title: 't', repoPath: repo, worktreePath: wt, branch: 'agent/t1', baseCommit: base, finishedAt: 9000, logs: [] }];
  const r = await gallery.list(cards);
  assert.deepStrictEqual(r.items.map((x) => x.key), ['out/thumb.png']); // 未追跡だったものは消えている
  assert.strictEqual(r.items[0].fromBranch, true);
  assert.strictEqual(r.items[0].at, 9000);
  const got = await gallery.read(cards, '', r.items[0].id);
  assert.strictEqual(got.data, PNG.toString('base64'));
  assert.strictEqual(got.size, PNG.length);
  assert.throws(() => gallery.filePath(cards, '', r.items[0].id));
});

test('git でないフォルダのタスク: 動いていたあいだにできたファイルを、そのとき動いていたタスクに割り当てる', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wk-gallery-nogit-')));
  const put = (rel, ms) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, PNG);
    fs.utimesSync(p, ms / 1000, ms / 1000);
  };
  const H = 60 * 60 * 1000;
  const t0 = Date.parse('2026-12-01T00:00:00Z');
  put('before.png', t0 - H); // どのタスクより前
  put('a/one.png', t0 + 10 * 60 * 1000);
  put('b/two.mp4', t0 + 3 * H + 60 * 1000);
  put('node_modules/x.png', t0 + 10 * 60 * 1000); // 見ない
  put('a/readme.txt', t0 + 10 * 60 * 1000);
  const cards = [
    { id: 'n1', title: '1本目', noGit: true, repoPath: dir, startedAt: t0, finishedAt: t0 + H, logs: [] },
    { id: 'n2', title: '2本目', noGit: true, repoPath: dir, startedAt: t0 + 3 * H, finishedAt: t0 + 4 * H, logs: [] },
  ];
  const r = await gallery.list(cards);
  const got = r.items.map((x) => [x.cardId, x.key, x.kind]).sort();
  assert.deepStrictEqual(got, [['n1', 'a/one.png', 'image'], ['n2', 'b/two.mp4', 'video']]);
  const one = r.items.find((x) => x.key === 'a/one.png');
  assert.strictEqual((await gallery.read(cards, '', one.id)).data, PNG.toString('base64'));
});

test('種類はファイルの拡張子で決める', () => {
  assert.deepStrictEqual(gallery.mediaOf('a/B.PNG'), { kind: 'image', mediaType: 'image/png' });
  assert.strictEqual(gallery.mediaOf('x.gif').kind, 'gif');
  assert.strictEqual(gallery.mediaOf('x.webm').kind, 'video');
  assert.strictEqual(gallery.mediaOf('x.mov').kind, 'video');
  assert.strictEqual(gallery.mediaOf('x.txt'), null);
  assert.strictEqual(gallery.safeRel('a/../b.png'), null);
  assert.strictEqual(gallery.safeRel('/etc/x.png'), null);
  assert.strictEqual(gallery.safeRel('C:/x.png'), null);
  assert.strictEqual(gallery.safeRel('a/b.png'), 'a/b.png');
});

test('画面の絞り込み: 期間・タスク・種類・ファイル名', () => {
  const now = new Date(2026, 11, 17, 15, 0, 0).getTime();
  const day = 24 * 60 * 60 * 1000;
  const items = [
    { id: '1', cardId: 'a', cardTitle: 'サムネ', kind: 'image', name: 'thumb.png', path: 'out/thumb.png', at: now - 60 * 1000 },
    { id: '2', cardId: 'a', cardTitle: 'サムネ', kind: 'gif', name: 'anim.gif', path: 'anim.gif', at: now - 3 * day },
    { id: '3', cardId: 'b', cardTitle: '動画', kind: 'video', name: 'clip.mp4', path: 'clip.mp4', at: now - 10 * day },
    { id: '4', cardId: 'b', cardTitle: '動画', kind: 'screen', name: 'screenshot', path: '', at: now - 40 * day },
  ];
  const ids = (f) => GalleryView.filterItems(items, f, now).map((x) => x.id);
  assert.deepStrictEqual(ids({}), ['1', '2', '3', '4']);
  assert.deepStrictEqual(ids({ period: 'today' }), ['1']);
  assert.deepStrictEqual(ids({ period: '7' }), ['1', '2']);
  assert.deepStrictEqual(ids({ period: '30' }), ['1', '2', '3']);
  assert.deepStrictEqual(ids({ cardId: 'b' }), ['3', '4']);
  assert.deepStrictEqual(ids({ kind: 'screen' }), ['4']);
  assert.deepStrictEqual(ids({ kind: 'all', q: 'THUMB' }), ['1']);
  assert.deepStrictEqual(ids({ q: '動画' }), ['3', '4']); // タスク名でも探せる
  assert.deepStrictEqual(GalleryView.kindCounts(items), { all: 4, image: 1, gif: 1, video: 1, screen: 1 });
  assert.strictEqual(GalleryView.periodStart('all', now), 0);
  assert.strictEqual(GalleryView.periodStart('today', now), new Date(2026, 11, 17).getTime());
});

test('ギャラリーの言葉は4言語すべてにあり、差し込み名が一致する', () => {
  const keys = new Set(['成果物のギャラリー', 'ギャラリー', 'このタスクが作った画像・GIF・動画と、撮った画面を一覧にします', 'タスクをまたいで、できた画像・動画・GIF と撮った画面を一覧にします（日付・タスク・種類で絞り込めます）']);
  for (const f of ['renderer/gallery-view.js', 'src/gallery.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    for (const m of src.matchAll(/\btr\(\s*'((?:\\'|[^'])*)'/g)) keys.add(Function(`return '${m[1]}'`)());
  }
  assert.ok(keys.size > 20);
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  try {
    for (const key of keys) {
      for (const lang of ['en', 'es', 'fr', 'zh']) {
        assert.ok(I18n.has(key, lang), `${lang} に訳がありません: ${key}`);
        I18n.setLanguage(lang);
        assert.strictEqual(ph(I18n.tr(key)), ph(key), `${lang} の差し込みが違います: ${key}`);
      }
    }
  } finally {
    I18n.setLanguage('ja');
  }
});

test('ギャラリーのボタンは上のバーにあり、その他のメニューには無い（検索のとなり）', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer/index.html'), 'utf8');
  const more = html.slice(html.indexOf('<div id="moreMenu"'), html.indexOf('</div>', html.indexOf('<div id="moreMenu"')));
  assert.ok(!more.includes('id="galleryBtn"'));
  assert.match(html, /id="searchBtn"[^>]*>.*<\/button>\n\s*<button id="galleryBtn" class="btn ghost" title="[^"]+"><span data-icon="image"><\/span><span class="btn-label">成果物のギャラリー<\/span><\/button>/);
});

test('タスクの「ギャラリー」タブ: タブがあり、そのタスクだけを読み、描画と配線がつながっている', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'renderer/index.html'), 'utf8');
  assert.match(html, /<button data-tab="gallery" class="tab" id="galleryTab"[^>]*>ギャラリー<\/button>/);
  const r = fs.readFileSync(path.join(root, 'renderer/renderer.js'), 'utf8');
  assert.match(r, /state\.tab === 'gallery'\) \{\n\s*GalleryView\.mount\(body, c\.id\)/);
  assert.match(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), /'gallery:list', \(cardId\)/);
  assert.match(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), /galleryList: \(cardId\) => call\('gallery:list', cardId\)/);
  assert.strictEqual(typeof GalleryView.mount, 'function');
  assert.strictEqual(typeof GalleryView.unmount, 'function');
});

test('1 つのタスクだけを渡すと、ほかのタスクの成果物は出ない', async () => {
  const { wt, base } = repoWithTask();
  const repo = path.dirname(wt) + '/repo';
  const mk = (id) => ({ id, title: id, repoPath: repo, worktreePath: wt, branch: 'agent/t1', baseCommit: base, createdAt: 1000, logs: [] });
  const one = await gallery.list([mk('only')]);
  assert.ok(one.items.length > 0);
  assert.ok(one.items.every((x) => x.cardId === 'only'));
  const none = await gallery.list([]);
  assert.deepStrictEqual(none.items, []);
});
