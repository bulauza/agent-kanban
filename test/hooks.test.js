// フック: 決まったときに動く自分用のスクリプト・Webhook（src/hooks.js）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { EventEmitter } = require('events');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const { HookRunner, cleanHooks, checkWebhookUrl, buildPayload, hookEnv, matches, HOOK_EVENTS, NOTIFY_EVENTS } = require('../src/hooks');
const { isLocalChannel, isProxyChannel, redactForRemote } = require('../src/remote');
const I18n = require('../renderer/i18n');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const posixOnly = { skip: process.platform === 'win32' };
const FAKE = path.join(__dirname, 'fake-claude.js');

function memStore(hooks = []) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wtk-hooks-'));
  const store = new Store(path.join(tmp, 'board.json'));
  store.data.hooks = hooks;
  return { tmp, store };
}

async function waitFor(pred, ms = 10000) {
  const t0 = Date.now();
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('cleanHooks: 形をそろえ、足りないものは捨てる（保存のときはエラーにする）', () => {
  const list = cleanHooks([
    { id: 'abcd1234', name: ' 投稿 ', type: 'webhook', url: ' https://example.com/x?token=1 ', events: ['done', 'nope', 'merged'] },
    { type: 'command', command: 'echo hi\r\n', events: ['failed'], enabled: false, repoPath: '/r ' },
    { type: 'command', command: '   ', events: ['done'] }, // コマンドが空
    { type: 'webhook', url: 'ftp://x', events: ['done'] }, // 知らないスキーム
    { type: 'command', command: 'echo', events: [] }, // 場面がない
    null,
    'x',
  ]);
  assert.strictEqual(list.length, 2);
  assert.deepStrictEqual(list[0], { id: 'abcd1234', name: '投稿', enabled: true, events: ['done', 'merged'], type: 'webhook', repoPath: '', url: 'https://example.com/x?token=1' });
  assert.strictEqual(list[1].command, 'echo hi');
  assert.strictEqual(list[1].enabled, false);
  assert.strictEqual(list[1].repoPath, '/r');
  assert.match(list[1].id, /^[a-f0-9]{10}$/);
  assert.throws(() => cleanHooks([{ name: 'a', type: 'command', command: '', events: ['done'] }], { throwOnError: true }), /コマンドを入れて/);
  assert.throws(() => cleanHooks([{ name: 'a', type: 'webhook', url: 'https://x', events: [] }], { throwOnError: true }), /場面を1つ以上/);
  // 同じ ID は付け直す
  const dup = cleanHooks([{ id: 'same1', command: 'a', events: ['done'] }, { id: 'same1', command: 'b', events: ['done'] }]);
  assert.notStrictEqual(dup[0].id, dup[1].id);
  assert.ok(cleanHooks(Array.from({ length: 80 }, () => ({ command: 'a', events: ['done'] }))).length <= 50);
  assert.deepStrictEqual(cleanHooks(undefined), []);
});

test('checkWebhookUrl: http(s) だけ。ユーザー名とパスワードは入れさせない', () => {
  assert.strictEqual(checkWebhookUrl('http://192.168.0.10/lamp'), 'http://192.168.0.10/lamp');
  assert.throws(() => checkWebhookUrl('file:///etc/passwd'), /https:\/\/ か http:\/\//);
  assert.throws(() => checkWebhookUrl('https://u:p@example.com'), /ユーザー名/);
  assert.throws(() => checkWebhookUrl('not a url'), /読めません/);
});

test('matches: 場面・使う/使わない・対象のプロジェクト', () => {
  const h = { enabled: true, events: ['done'], repoPath: '' };
  assert.ok(matches(h, 'done', '/a'));
  assert.ok(!matches(h, 'merged', '/a'));
  assert.ok(!matches({ ...h, enabled: false }, 'done', '/a'));
  assert.ok(matches({ ...h, repoPath: '/a/' }, 'done', '/a'));
  assert.ok(!matches({ ...h, repoPath: '/b' }, 'done', '/a'));
});

test('通知の種類から場面への対応。完了とマージは通知からは呼ばない（二重にしない）', () => {
  assert.deepStrictEqual([...new Set(Object.values(NOTIFY_EVENTS))].sort(), ['awaiting', 'failed', 'review']);
  assert.ok(!('done' in NOTIFY_EVENTS));
  assert.deepStrictEqual(HOOK_EVENTS, ['done', 'merged', 'awaiting', 'review', 'failed']);
});

test('buildPayload と hookEnv: タスクの情報を JSON と環境変数で渡す', () => {
  const c = { id: 't1', title: 'a"; rm -rf ~ #', status: 'done', branch: 'agent/x', baseBranch: 'main', repoPath: '/p/repo', worktreePath: '/p/wt', prUrl: 'https://gh/pr/1', issue: { url: 'https://gh/i/2' }, mergedInto: ['main'], agent: 'claude' };
  const p = buildPayload('merged', c, { title: 'T', message: 'M', target: 'main', at: 0 });
  assert.strictEqual(p.event, 'merged');
  assert.strictEqual(p.at, '1970-01-01T00:00:00.000Z');
  assert.strictEqual(p.text, 'T\nM');
  assert.strictEqual(p.content, 'T\nM');
  assert.deepStrictEqual(p.project, { path: '/p/repo', name: 'repo' });
  assert.strictEqual(p.task.issueUrl, 'https://gh/i/2');
  assert.strictEqual(p.target, 'main');
  const env = hookEnv(p, '/tmp/x.json');
  assert.strictEqual(env.WORKTREE_KANBAN_EVENT, 'merged');
  assert.strictEqual(env.WORKTREE_KANBAN_TASK_TITLE, c.title);
  assert.strictEqual(env.WORKTREE_KANBAN_PR_URL, 'https://gh/pr/1');
  assert.strictEqual(env.WORKTREE_KANBAN_TARGET, 'main');
  assert.strictEqual(env.WORKTREE_KANBAN_PAYLOAD_FILE, '/tmp/x.json');
  assert.deepStrictEqual(JSON.parse(env.WORKTREE_KANBAN_PAYLOAD), p);
  // タスクのない呼び出し（テスト）
  assert.strictEqual(buildPayload('test', null, {}).task, null);
});

test('コマンドのフック: 場面に合うものだけ、環境変数と JSON のファイル付きで動かす。題名はコマンドに埋め込まない', posixOnly, async () => {
  const { tmp, store } = memStore();
  const out = path.join(tmp, 'out.txt');
  const agents = new EventEmitter();
  const logs = [];
  agents.log = (c, kind, text) => logs.push({ kind, text });
  store.cards.push({ id: 't1', title: '$(touch pwned)', repoPath: tmp, logs: [] });
  const runner = new HookRunner({ store, agents });
  runner.setHooks([
    { name: 'ok', type: 'command', events: ['done'], command: `printf '%s|%s|%s\\n' "$WORKTREE_KANBAN_EVENT" "$WORKTREE_KANBAN_TASK_TITLE" "$(cat "$WORKTREE_KANBAN_PAYLOAD_FILE" | wc -c | tr -d ' ')" > "${out}"; pwd >> "${out}"` },
    { name: 'merge only', type: 'command', events: ['merged'], command: `echo merged >> "${out}.m"` },
    { name: 'off', type: 'command', events: ['done'], enabled: false, command: `echo off > "${out}.off"` },
    { name: 'other project', type: 'command', events: ['done'], repoPath: '/nowhere', command: `echo x > "${out}.other"` },
    { name: 'ng', type: 'command', events: ['done'], command: 'echo boom; exit 3' },
  ]);
  const c = store.cards[0];
  agents.emit('hook', 'done', c, { title: '完了: x', message: 'm' });
  await runner.idle();
  const [ev, title, size, cwd] = fs.readFileSync(out, 'utf8').trim().split(/\||\n/);
  assert.strictEqual(ev, 'done');
  assert.strictEqual(title, '$(touch pwned)');
  assert.ok(Number(size) > 50, 'JSON のファイルが読める');
  assert.strictEqual(fs.realpathSync(cwd), fs.realpathSync(tmp), 'プロジェクトのフォルダで動く');
  assert.ok(!fs.existsSync(path.join(tmp, 'pwned')));
  assert.ok(!fs.existsSync(`${out}.m`) && !fs.existsSync(`${out}.off`) && !fs.existsSync(`${out}.other`));
  // 結果は履歴に残し、失敗はタスクのログにも書く
  assert.strictEqual(runner.history.length, 2);
  const ng = runner.history.find((h) => h.name === 'ng');
  assert.strictEqual(ng.ok, false);
  assert.match(ng.message, /終了コード 3/);
  assert.strictEqual(ng.output, 'boom');
  assert.ok(runner.history.find((h) => h.name === 'ok').ok);
  assert.strictEqual(logs.length, 1);
  assert.match(logs[0].text, /フック「ng」が失敗しました（タスクが完了したとき）/);
  // 一時ファイルは片付ける
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!fs.readdirSync(os.tmpdir()).some((f) => f.startsWith('wtk-hook-') && fs.existsSync(path.join(os.tmpdir(), f, 'payload.json')) && fs.readFileSync(path.join(os.tmpdir(), f, 'payload.json'), 'utf8').includes('$(touch pwned)')));
});

test('コマンドのフック: 時間内に終わらなければ止める', posixOnly, async () => {
  const { store } = memStore();
  const runner = new HookRunner({ store, commandTimeoutMs: 300 });
  const r = await runner.test({ type: 'command', command: 'sleep 5' });
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /秒で終わらなかった/);
});

test('通知からも呼ぶ: 承認待ち・レビュー待ち・失敗。done の通知からは呼ばない', async () => {
  const { store } = memStore();
  const agents = new EventEmitter();
  const calls = [];
  const fetch = async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    return { status: 200, text: async () => 'ok' };
  };
  const runner = new HookRunner({ store, agents, fetch });
  runner.setHooks([{ name: 'w', type: 'webhook', url: 'https://example.com/h', events: ['awaiting', 'review', 'failed', 'done'] }]);
  const c = { id: 'c', title: 't', repoPath: '/r' };
  for (const kind of ['permission', 'question', 'review', 'failed', 'done', 'learn', 'similar']) agents.emit('notification', { kind, title: kind, body: 'b', repoPath: '/r', t: 1 }, c);
  await runner.idle();
  assert.deepStrictEqual(calls.map((x) => `${x.event}:${x.kind}`), ['awaiting:permission', 'awaiting:question', 'review:review', 'failed:failed']);
});

test('Webhook のフック: JSON を POST し、URL はエラーの文と履歴に出さない', async () => {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      got.push({ method: req.method, url: req.url, type: req.headers['content-type'], event: req.headers['x-worktree-kanban-event'], body: JSON.parse(body) });
      if (req.url.startsWith('/bad')) {
        res.statusCode = 500;
        res.end(`nope ${req.url}`);
      } else if (req.url.startsWith('/redirect')) {
        res.statusCode = 302;
        res.setHeader('Location', 'http://example.com/');
        res.end();
      } else res.end('ok');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const { store } = memStore();
    const runner = new HookRunner({ store });
    const ok = await runner.test({ name: 'lamp', type: 'webhook', url: `${base}/ok?token=SECRET` });
    assert.strictEqual(ok.ok, true, ok.message);
    assert.match(ok.message, /HTTP 200/);
    assert.strictEqual(got[0].method, 'POST');
    assert.strictEqual(got[0].type, 'application/json');
    assert.strictEqual(got[0].event, 'test');
    assert.strictEqual(got[0].body.event, 'test');
    assert.ok(got[0].body.text);

    const bad = await runner.test({ name: 'bad', type: 'webhook', url: `${base}/bad?token=SECRET` });
    assert.strictEqual(bad.ok, false);
    assert.match(bad.message, /HTTP 500/);
    assert.ok(!JSON.stringify(runner.history).includes('SECRET'), 'URL（トークン）は履歴に残さない');

    const redirect = await runner.test({ type: 'webhook', url: `${base}/redirect` });
    assert.strictEqual(redirect.ok, false, '転送は追わない');
    assert.strictEqual(got.length, 3);
  } finally {
    server.close();
  }
  // つながらないときも、URL を出さない
  const { store } = memStore();
  const runner = new HookRunner({ store, fetch: async (url) => { const e = new Error(`fetch failed ${url}`); e.cause = { message: `connect ECONNREFUSED ${url}` }; throw e; } });
  const r = await runner.test({ type: 'webhook', url: 'https://example.com/hook?token=SECRET' });
  assert.strictEqual(r.ok, false);
  assert.ok(!r.message.includes('SECRET'), r.message);
  // 応答がなければ止める
  const slow = new HookRunner({ store, webhookTimeoutMs: 100, fetch: (url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('aborted')))) });
  const t = await slow.test({ type: 'webhook', url: 'https://example.com/' });
  assert.match(t.message, /応答がなかった/);
});

test('保存: board.json の hooks に入れ、設定（遠隔操作・スマホに渡る）には入れない', () => {
  const { tmp, store } = memStore();
  const runner = new HookRunner({ store });
  runner.setHooks([{ name: 'a', type: 'webhook', url: 'https://example.com/x?token=SECRET', events: ['done'] }]);
  store.flush();
  const raw = JSON.parse(fs.readFileSync(path.join(tmp, 'board.json'), 'utf8'));
  assert.strictEqual(raw.hooks.length, 1);
  assert.ok(!JSON.stringify(raw.settings).includes('SECRET'));
  assert.ok(!JSON.stringify(redactForRemote({ settings: store.settings })).includes('SECRET'));
  const again = new Store(path.join(tmp, 'board.json'));
  assert.strictEqual(again.data.hooks[0].name, 'a');
  assert.throws(() => runner.setHooks([{ type: 'webhook', url: '', events: ['done'] }]), /URL を入れて/);
  assert.strictEqual(store.data.hooks.length, 1, '失敗したら前のまま');
});

test('フックの操作はこの PC だけ: 遠隔操作でホストへ送らず、API にもない', () => {
  for (const ch of ['hooks:status', 'hooks:save', 'hooks:test']) {
    assert.ok(isLocalChannel(ch), ch);
    assert.ok(!isProxyChannel(ch), ch);
  }
  assert.ok(!read('src/api-server.js').includes("'hooks:"));
  const main = read('main.js');
  const preload = read('preload.js');
  for (const ch of ['hooks:status', 'hooks:save', 'hooks:test']) {
    assert.ok(main.includes(`handle('${ch}'`), ch);
    assert.ok(preload.includes(`'${ch}'`), ch);
  }
});

test('アプリ本体: 完了と、直接マージしたときに hook イベントを出す', posixOnly, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wtk-hooks-agent-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const fakeBin = path.join(tmp, 'claude');
  fs.writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, claudePath: fakeBin, maxParallel: 1, specCheck: false, permissionMode: 'bypassPermissions' });
  const agents = new AgentManager(store, { mcpScript: path.join(root, 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  const seen = [];
  agents.on('hook', (ev, c, info) => seen.push({ ev, id: c.id, info }));
  const c = agents.createCard({ title: 'feature', prompt: 'x' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  await agents.merge(c.id);
  assert.strictEqual(c.status, 'done');
  assert.deepStrictEqual(seen.map((x) => x.ev), ['merged', 'done']);
  assert.strictEqual(seen[0].info.target, 'main');
  assert.match(seen[0].info.title, /マージしました: feature/);
  assert.match(seen[1].info.title, /完了: feature/);
});

test('画面: 設定に「フック」の節があり、言葉は4言語の訳がある', () => {
  const AppView = require('../renderer/app-view');
  const app = AppView.SETTINGS_NAV.find((g) => g.scope === 'app' && g.items.some((i) => i.id === 'hooks'));
  assert.ok(app, '設定の「フック」');
  const renderer = read('renderer/renderer.js');
  assert.ok(renderer.includes('hooks: `'), '節の中身');
  assert.ok(renderer.includes('drawHooksSettings();'));
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('locales/hooks.js') > 0 && html.indexOf('locales/hooks.js') < html.indexOf('renderer.js'));
  const keys = Object.keys(require('vm').runInNewContext(read('renderer/locales/hooks.js').replace(/^[\s\S]*?\.add\(/, '(').replace(/\);\s*$/, ')')));
  const used = ['src/hooks.js', 'src/agent.js', 'renderer/renderer.js', 'renderer/app-view.js'].map(read).join('\n');
  try {
    for (const lang of ['en', 'es', 'fr', 'zh']) {
      I18n.setLanguage(lang);
      for (const k of keys) {
        assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
        const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
        assert.strictEqual(ph(I18n.tr(k)), ph(k), `${lang}: ${k}`);
      }
    }
  } finally {
    I18n.setLanguage('ja');
  }
  for (const k of keys) assert.ok(used.includes(k), `使っていない訳: ${k}`);
});
