// エージェント自身による画面での動作確認: src/agent-verify.js・src/permission-mcp.js（browser_* のツール）・src/permission-server.js（/verify）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { AgentVerify, TOOL_NAMES, drawMarker, snapshotText, summaryText, withVerifyNote, MAX_RUNS } = require('../src/agent-verify');
const { PermissionServer } = require('../src/permission-server');
const { VERIFY_TOOLS, loadSettings } = require('../src/permission-mcp');
const { keyEvents } = require('../src/verify-browser');
const { pickRepoSettings, REPO_SETTING_KEYS, SHARED_KEYS, DEFAULT_SETTINGS } = require('../src/store');
const VerifyView = require('../renderer/verify-view');
const I18n = require('../renderer/i18n');

const SCRIPT = path.join(__dirname, '..', 'src', 'permission-mcp.js');

// 本物の Chromium の代わり。操作を記録し、コマは小さな画面を返す
function fakeBrowser({ elements = {}, errors = [] } = {}) {
  const calls = [];
  let url = '';
  let n = 0;
  const b = {
    calls,
    destroyed: false,
    async goto(u) {
      calls.push(['goto', u]);
      url = u;
      return '';
    },
    async locate(q, { forInput } = {}) {
      calls.push(['locate', q, !!forInput]);
      const key = q.ref || q.text || q.selector;
      return elements[key] || null;
    },
    async click(at) {
      calls.push(['click', at.x, at.y]);
    },
    async type(q, at, text, opts) {
      calls.push(['type', text, !!opts.submit]);
    },
    async press(key) {
      calls.push(['press', key]);
    },
    async scroll(dy) {
      calls.push(['scroll', dy]);
    },
    async waitForText(t) {
      calls.push(['wait', t]);
      return t === 'ある';
    },
    async snapshot() {
      return { url, title: 'T', text: 'こんにちは', items: [{ ref: 1, tag: 'button', type: '', text: '保存', value: '', state: '' }] };
    },
    url: () => url,
    takeErrors() {
      const e = errors.splice(0);
      return e;
    },
    async frame() {
      n++;
      const data = Buffer.alloc(8 * 6 * 4, n * 10);
      return { width: 8, height: 6, data, scale: 0.5 };
    },
    async png() {
      return Buffer.from('PNG');
    },
    destroy() {
      b.destroyed = true;
    },
  };
  return b;
}

function harness({ settings = {}, card = {}, browser = fakeBrowser(), serverUp = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'av-'));
  const logs = [];
  const rs = { agentVerify: true, runScript: 'node server.js', ...settings };
  const c = { id: 'c1', status: 'running', repoPath: dir, worktreePath: dir, devPort: 20000, devPortCount: 10, ...card };
  const cards = [c];
  const store = { cards, repoSettings: () => rs, card: (id) => cards.find((x) => x.id === id) };
  const started = [];
  let up = serverUp;
  const agents = {
    changes: 0,
    changed() {
      agents.changes++;
    },
    log: (cc, kind, text) => logs.push({ id: cc.id, kind, text }),
    ensureDevPort: async () => {},
    scriptRuns: new Map(),
    startScriptNow: async (id, kind) => {
      started.push([id, kind]);
      up = true;
    },
  };
  const opened = [];
  const av = new AgentVerify({
    agents,
    store,
    dir,
    openBrowser: (o) => {
      opened.push(o);
      return browser;
    },
    encode: (frames) => Buffer.from(`GIF${frames.length}`),
    waitServer: async () => up,
    waitMs: 10,
  });
  return { av, c, dir, logs, rs, agents, started, opened, browser, store, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('開いて・押して・入れて・終える: 操作を順に記録し、GIF をカードに残してログにまとめる', async () => {
  const browser = fakeBrowser({ elements: { 1: { x: 100, y: 40, tag: 'button', label: '保存' }, メール: { x: 10, y: 20, tag: 'input', label: '', editable: true } } });
  const h = harness({ browser });
  try {
    const r = await h.av.handle('c1', 'open', { path: '/settings' });
    assert.deepStrictEqual(browser.calls[0], ['goto', 'http://localhost:20000/settings']);
    assert.match(r.text, /URL: http:\/\/localhost:20000\/settings/);
    assert.strictEqual(r.image, Buffer.from('PNG').toString('base64'), '開いたときはスクリーンショットも返す');
    assert.ok(h.c.agentVerify.active, '録画中の印');
    assert.match(h.logs[0].text, /動作確認を始めました/);

    const snap = await h.av.handle('c1', 'snapshot', {});
    assert.match(snap.text, /\[1\] button "保存"/);
    assert.ok(snap.image);

    const click = await h.av.handle('c1', 'click', { ref: 1 });
    assert.deepStrictEqual(browser.calls.find((x) => x[0] === 'click'), ['click', 100, 40]);
    assert.strictEqual(click.image, undefined, 'ふつうの操作ではスクリーンショットを返さない（頼まれたときだけ）');
    await h.av.handle('c1', 'type', { text: 'メール', value: 'a@b.c', submit: true });
    assert.deepStrictEqual(browser.calls.find((x) => x[0] === 'type'), ['type', 'a@b.c', true]);
    await h.av.handle('c1', 'press', { key: 'Escape' });
    await h.av.handle('c1', 'wait', { text: 'ある' });
    await assert.rejects(h.av.handle('c1', 'wait', { text: 'ない', timeout_ms: 10 }), /「ない」が画面に出ませんでした/);
    await assert.rejects(h.av.handle('c1', 'click', { text: 'どこにもない' }), /部品が見つかりませんでした: "どこにもない"/);

    const fin = await h.av.handle('c1', 'finish', { passed: true, summary: '保存できた' });
    assert.match(fin.text, /Saved the recording/);
    assert.ok(browser.destroyed, 'ブラウザを閉じる');
    const v = h.c.agentVerify;
    assert.strictEqual(v.active, false);
    assert.strictEqual(v.runs.length, 1);
    const run = v.runs[0];
    assert.strictEqual(run.result, 'pass');
    assert.strictEqual(run.summary, '保存できた');
    assert.strictEqual(run.url, '/settings');
    assert.deepStrictEqual(
      run.steps.map((x) => [x.action, x.ok]),
      [
        ['open', true],
        ['snapshot', true],
        ['click', true],
        ['type', true],
        ['press', true],
        ['wait', true],
        ['wait', false],
        ['click', false],
      ],
    );
    assert.match(run.steps[2].detail, /#1 → button "保存"/);
    assert.match(run.steps[3].detail, /"a@b.c" \+ Enter/);
    // コマ: 開く1・押す2（印付き・あと）・入れる2・キー1・待つ2・最後1
    assert.strictEqual(run.frames, 9);
    const file = path.join(h.dir, 'cards', 'c1', run.file);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'GIF9');
    assert.strictEqual(h.av.filePath('c1', run.id), file);
    assert.match(h.logs.at(-1).text, /動作確認: 確かめられました\n保存できた\n操作 8 回（うち失敗 2 回）・録画 9 コマ/);
    // 画面には data URL で渡す
    const img = h.av.images('c1');
    assert.strictEqual(img.runs[0].gif, `data:image/gif;base64,${Buffer.from('GIF9').toString('base64')}`);
  } finally {
    h.cleanup();
  }
});

test('パスワードの欄に入れた文字は、手順に残さない', async () => {
  const browser = fakeBrowser({ elements: { pw: { x: 1, y: 1, tag: 'input', secret: true } } });
  const h = harness({ browser });
  try {
    await h.av.handle('c1', 'open', {});
    await h.av.handle('c1', 'type', { selector: 'pw', value: 'hunter2' });
    await h.av.handle('c1', 'finish', { passed: false, summary: 'ログインできない' });
    const run = h.c.agentVerify.runs[0];
    assert.ok(!JSON.stringify(run).includes('hunter2'));
    assert.match(run.steps[1].detail, /••••/);
    assert.strictEqual(run.result, 'fail');
    assert.strictEqual(h.logs.at(-1).kind, 'error', '問題があったときは目立たせる');
  } finally {
    h.cleanup();
  }
});

test('開けるのはこのタスクの開発サーバーだけ。先に open しないと操作できない。OFF なら使えない', async () => {
  const h = harness();
  try {
    await assert.rejects(h.av.handle('c1', 'click', { ref: 1 }), /先に browser_open/);
    await assert.rejects(h.av.handle('c1', 'finish', {}), /まだ録画していません/);
    await assert.rejects(h.av.handle('c1', 'open', { url: 'https://example.com/' }), /このタスクの開発サーバー（localhost:20000〜20009）だけ/);
    const allowed = h.opened[0].isAllowedUrl;
    assert.strictEqual(allowed('http://localhost:20009/x'), true);
    assert.strictEqual(allowed('http://127.0.0.1:20000/'), true);
    assert.strictEqual(allowed('http://localhost:20010/'), false);
    assert.strictEqual(allowed('http://evil.test:20000/'), false);
    await assert.rejects(h.av.handle('c1', 'nope', {}), /unknown action/);
    h.rs.agentVerify = false;
    await assert.rejects(h.av.handle('c1', 'open', {}), /OFF/);
    await assert.rejects(h.av.handle('zz', 'open', {}), /タスクが見つかりません/);
  } finally {
    h.cleanup();
  }
});

test('開発サーバーが動いていなければ実行スクリプトで立ち上げる。実行スクリプトが無ければ分かるように断る', async () => {
  const h = harness({ serverUp: false });
  try {
    await h.av.handle('c1', 'open', {});
    assert.deepStrictEqual(h.started, [['c1', 'run']]);
    assert.ok(h.logs.some((l) => /実行スクリプトで開発サーバーを立ち上げます/.test(l.text)));
  } finally {
    h.cleanup();
  }
  const h2 = harness({ serverUp: false, settings: { runScript: '' } });
  try {
    await assert.rejects(h2.av.handle('c1', 'open', {}), /開発サーバー（ポート 20000）が応えません/);
    assert.deepStrictEqual(h2.started, []);
  } finally {
    h2.cleanup();
  }
});

test('エージェントが finish せずに止まったら、録画を閉じて「途中で終わりました」で残す。録画は直近の分だけ残す', async () => {
  const h = harness();
  try {
    h.av.onChanged();
    for (let i = 0; i < MAX_RUNS + 2; i++) {
      h.av.sessions.clear();
      h.browser.destroyed = false;
      await h.av.handle('c1', 'open', {});
      if (i < MAX_RUNS + 1) await h.av.handle('c1', 'finish', { passed: true, summary: `#${i}` });
    }
    h.c.status = 'review';
    h.av.onChanged();
    await new Promise((r) => setTimeout(r, 20));
    const runs = h.c.agentVerify.runs;
    assert.strictEqual(runs.length, MAX_RUNS);
    assert.strictEqual(runs.at(-1).result, 'unfinished');
    assert.ok(h.logs.some((l) => /browser_finish を呼ばずに止まった/.test(l.text)));
    const files = fs.readdirSync(path.join(h.dir, 'cards', 'c1'));
    assert.strictEqual(files.length, MAX_RUNS, '古い録画のファイルは消す');
    assert.deepStrictEqual(runs.map((r) => r.summary).slice(0, 2), ['#2', '#3'], '7回のうち、古い2回を消す');
    // タスクを消したら、録画のフォルダも片付ける
    h.store.cards.length = 0;
    h.av.onChanged();
    assert.ok(!fs.existsSync(path.join(h.dir, 'cards', 'c1')));
  } finally {
    h.cleanup();
  }
});

test('起動したときに録画中のままのタスクは、録画中の印を消す', () => {
  const h = harness({ card: { agentVerify: { active: true, current: { steps: 3 }, runs: [{ id: 'x' }] } } });
  try {
    h.av.onChanged();
    assert.deepStrictEqual(h.c.agentVerify, { active: false, runs: [{ id: 'x' }] });
  } finally {
    h.cleanup();
  }
});

test('押した位置に赤い輪を描く。ページのまとめにはエラーと部品の一覧を入れる', () => {
  const f = { width: 40, height: 40, data: Buffer.alloc(40 * 40 * 4, 255) };
  drawMarker(f, 20, 20, 10);
  const px = (x, y) => [...f.data.subarray((y * 40 + x) * 4, (y * 40 + x) * 4 + 3)];
  assert.deepStrictEqual(px(30, 20), [40, 40, 235], '輪の上');
  assert.deepStrictEqual(px(20, 20), [40, 40, 235], '真ん中の点');
  assert.deepStrictEqual(px(25, 20), [255, 255, 255], '輪の内側はそのまま');
  assert.deepStrictEqual(px(0, 0), [255, 255, 255]);
  drawMarker(f, 0, 0, 10); // 端でも落ちない
  const t = snapshotText({ url: 'u', title: 't', text: 'body', items: [{ ref: 2, tag: 'input', type: 'email', text: 'メール', value: 'a', state: 'disabled' }] }, ['boom']);
  assert.match(t, /Page errors:\n- boom/);
  assert.match(t, /\[2\] input \(email value="a" disabled\) "メール"/);
  assert.match(t, /Visible text:\nbody/);
  assert.match(summaryText({ result: 'unfinished', steps: [], frames: 0 }), /途中で終わりました/);
});

test('キーの名前を、本物のキー入力に直す', () => {
  assert.deepStrictEqual(keyEvents('Enter'), { keyCode: 'Enter', char: '\r' });
  assert.deepStrictEqual(keyEvents('arrowdown'), { keyCode: 'Down', char: '' });
  assert.deepStrictEqual(keyEvents('a'), { keyCode: 'a', char: 'a' });
  assert.strictEqual(keyEvents('F99'), null);
});

test('指示に添える説明は、ツールの名前と finish を必ず呼ぶことを書く', () => {
  const p = withVerifyNote('やること');
  assert.ok(p.startsWith('やること\n\n---\n\n## 画面での動作確認'));
  assert.match(p, /mcp__agent_kanban__browser_\*/);
  assert.match(p, /browser_finish/);
  assert.deepStrictEqual(
    VERIFY_TOOLS.map((t) => t.name).sort(),
    [...TOOL_NAMES].sort(),
    'MCP のツールとアプリの操作の名前がそろっている',
  );
});

test('設定: プロジェクトごとの項目で、初期値は OFF。true だけを ON にし、チームで共有できる', () => {
  assert.ok(REPO_SETTING_KEYS.includes('agentVerify'));
  assert.ok(SHARED_KEYS.includes('agentVerify'));
  assert.strictEqual(DEFAULT_SETTINGS.agentVerify, false);
  assert.strictEqual(pickRepoSettings({ agentVerify: 'yes' }).agentVerify, false);
  assert.strictEqual(pickRepoSettings({ agentVerify: true }).agentVerify, true);
});

test('画面: タブは ON のプロジェクトか、録画のあるタスクにだけ出す。結果と手順の文', () => {
  assert.strictEqual(VerifyView.visible({ worktreePath: '/w' }, { agentVerify: false }), false);
  assert.strictEqual(VerifyView.visible({ worktreePath: '/w' }, { agentVerify: true }), true);
  assert.strictEqual(VerifyView.visible({ worktreePath: '/w', readOnly: true }, { agentVerify: true }), false);
  assert.strictEqual(VerifyView.visible({ kind: 'chat' }, { agentVerify: true }), false);
  assert.strictEqual(VerifyView.visible({ agentVerify: { runs: [{ id: 'a' }] } }, {}), true);
  assert.strictEqual(VerifyView.resultText({ result: 'pass' }), '確かめられました');
  assert.strictEqual(VerifyView.resultText({ result: 'fail' }), '問題がありました');
  assert.strictEqual(VerifyView.stepText({ action: 'click', detail: '#1' }), 'クリック: #1');
  assert.notStrictEqual(VerifyView.sigOf({ agentVerify: { active: true, current: { steps: 1 } } }), VerifyView.sigOf({ agentVerify: { active: true, current: { steps: 2 } } }));
});

test('新しい文言は4言語の訳がある', () => {
  const keys = ['動作確認', '確かめられました', '問題がありました', '途中で終わりました', 'クリック', '入力', 'キー', 'スクロール', '待つ', '画面を見る', 'エージェントによる動作確認', 'エージェントが内蔵ブラウザで動作確認して、録画をカードに残す（Claude Code）'];
  const src = ['src/agent-verify.js', 'renderer/verify-view.js', 'src/permission-mcp.js'].map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
  const re = /\btr\(\s*'((?:\\'|[^'])*)'/g;
  let m;
  while ((m = re.exec(src))) keys.push(Function(`return '${m[1]}'`)());
  for (const k of keys) for (const l of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(k, l), `${l}: ${k}`);
});

// ---------- MCP（permission-mcp.js）と、アプリの受け口（permission-server.js の /verify） ----------

function rpc(child, msg) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error(`timeout: ${buf}`)), 10000);
    const on = (d) => {
      buf += d;
      const line = buf.split('\n').find((l) => l.includes(`"id":${msg.id}`));
      if (!line) return;
      clearTimeout(t);
      child.stdout.off('data', on);
      resolve(JSON.parse(line));
    };
    child.stdout.on('data', on);
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  });
}

test('MCP: 動作確認を ON にしたタスクだけ browser_* を出し、呼ぶとアプリの /verify に送って、文字と画像を返す', async () => {
  const got = [];
  const server = new PermissionServer(
    async () => ({ behavior: 'allow' }),
    async (p) => {
      got.push(p);
      if (p.action === 'click') throw new Error('部品が見つかりませんでした');
      return { text: 'ok', image: 'aW1n' };
    },
  );
  await server.start();
  const spawnMcp = (verify) =>
    spawn(process.execPath, [SCRIPT], { env: { ...process.env, KANBAN_PORT: String(server.port), KANBAN_TOKEN: server.token, KANBAN_CARD: 'c9', KANBAN_LANGUAGE: 'ja', KANBAN_VERIFY: verify ? '1' : '0' } });
  const on = spawnMcp(true);
  const off = spawnMcp(false);
  try {
    const list = await rpc(on, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.deepStrictEqual(
      list.result.tools.map((t) => t.name),
      ['approve', ...VERIFY_TOOLS.map((t) => t.name)],
    );
    const offList = await rpc(off, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.deepStrictEqual(
      offList.result.tools.map((t) => t.name),
      ['approve'],
    );
    const r = await rpc(on, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'browser_open', arguments: { path: '/a' } } });
    assert.deepStrictEqual(got[0], { cardId: 'c9', action: 'open', args: { path: '/a' } });
    assert.deepStrictEqual(r.result.content, [
      { type: 'text', text: 'ok' },
      { type: 'image', data: 'aW1n', mimeType: 'image/png' },
    ]);
    const e = await rpc(on, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'browser_click', arguments: { ref: '1' } } });
    assert.strictEqual(e.result.isError, true);
    assert.match(e.result.content[0].text, /部品が見つかりませんでした/);
    // 承認は今までどおり
    const a = await rpc(on, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'approve', arguments: { tool_name: 'Read', input: {} } } });
    assert.deepStrictEqual(JSON.parse(a.result.content[0].text), { behavior: 'allow' });
  } finally {
    on.kill();
    off.kill();
    server.close();
  }
});

test('/verify もトークンが無ければ断る。受け口を渡していないサーバーでは /verify を受けない', async () => {
  const post = (port, p, token) =>
    new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'x-kanban-token': token || '' } }, (res) => resolve(res.statusCode));
      req.end('{}');
    });
  const s1 = new PermissionServer(async () => ({}), async () => ({ text: 'x' }));
  const s2 = new PermissionServer(async () => ({}));
  await s1.start();
  await s2.start();
  try {
    assert.strictEqual(await post(s1.port, '/verify', 'bad'), 403);
    assert.strictEqual(await post(s1.port, '/verify', s1.token), 200);
    assert.strictEqual(await post(s2.port, '/verify', s2.token), 403);
  } finally {
    s1.close();
    s2.close();
  }
});

test('MCP の設定ファイルから、動作確認を使うかも読む（WSL で env が届かないとき）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'av-mcp-'));
  try {
    const file = path.join(tmp, 'c.json');
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { agent_kanban: { env: { KANBAN_PORT: '1', KANBAN_TOKEN: 't', KANBAN_CARD: 'c', KANBAN_LANGUAGE: 'en', KANBAN_VERIFY: '1' } } } }));
    assert.strictEqual(loadSettings({}, ['exe', SCRIPT, file]).verify, true);
    assert.strictEqual(loadSettings({ KANBAN_PORT: '1', KANBAN_TOKEN: 't', KANBAN_LANGUAGE: 'en', KANBAN_VERIFY: '0' }, ['exe', SCRIPT, file]).verify, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------- エージェントの起動（agent.js）: ON のときだけ、ツールを許可して MCP に知らせる ----------

test('起動: ON のタスクだけ、MCP に KANBAN_VERIFY=1 を渡し、browser_* を承認なしで使えるようにする', async () => {
  const { Store } = require('../src/store');
  const { AgentManager } = require('../src/agent');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'av-agent-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const argsLog = path.join(tmp, 'args.log');
  const fakeBin = path.join(tmp, 'claude');
  fs.writeFileSync(fakeBin, `#!/bin/sh\nFAKE_ARGS_LOG="${argsLog}" exec "${process.execPath}" "${path.join(__dirname, 'fake-claude.js')}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, claudePath: fakeBin, maxParallel: 2, permissionMode: 'bypassPermissions', specCheck: false });
  const agents = new AgentManager(store, { mcpScript: SCRIPT, mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  agents.setPermissionEndpoint(1, 'tok');
  try {
    const a = agents.createCard({ title: 'off', prompt: 'x' });
    assert.strictEqual(agents.verifyEnabled(a), false);
    store.settings.agentVerify = true;
    assert.strictEqual(agents.verifyEnabled(a), true);
    assert.strictEqual(agents.verifyEnabled({ ...a, readOnly: true }), false);
    assert.strictEqual(agents.verifyEnabled({ ...a, kind: 'chat' }), false);
    const conf = JSON.parse(fs.readFileSync(agents.writeMcpConfig(a), 'utf8'));
    assert.strictEqual(conf.mcpServers.agent_kanban.env.KANBAN_VERIFY, '1');
    store.settings.agentVerify = false;
    assert.strictEqual(JSON.parse(fs.readFileSync(agents.writeMcpConfig(a), 'utf8')).mcpServers.agent_kanban.env.KANBAN_VERIFY, '0');

    store.settings.agentVerify = true;
    agents.start(a.id);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && !(fs.existsSync(argsLog) && fs.readFileSync(argsLog, 'utf8').includes('--allowedTools'))) await new Promise((r) => setTimeout(r, 50));
    const line = fs
      .readFileSync(argsLog, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .find((l) => l.kind === 'claude' && l.args.includes('--allowedTools'));
    assert.ok(line, 'claude を --allowedTools 付きで起動した');
    for (const t of TOOL_NAMES) assert.ok(line.args.includes(`mcp__agent_kanban__${t}`), t);
  } finally {
    await agents.stopAll?.();
    for (const c of store.cards) {
      try {
        agents.stop(c.id);
      } catch {
        /* 止まっている */
      }
    }
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
