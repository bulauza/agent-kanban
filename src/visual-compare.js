// 変更の前と後の画面を並べて比べる（プロジェクトの設定で ON にしたときだけ。初期値は OFF）
//
// タスクがレビュー待ちになったら:
//   1. ベースブランチを、アプリのデータフォルダの中の専用の worktree（プロジェクトごとに1つ。使い回す）に取り出し、
//      セットアップ・実行スクリプトで開発サーバーを立ち上げる（タスクとは別のポート）
//   2. タスクの worktree でも実行スクリプトを動かす（タスクごとのポート。動いていなければ）
//   3. 両方のサーバーで、設定したページ（パス）を内蔵ブラウザと同じ Chromium で撮る（ログインのページと
//      アカウントを設定していれば、先にログインする）
//   4. 1画素ずつ比べ、違うところに色を付けた画像を作る。結果はカード（c.visualCompare）とログに残す
//
// 撮る・画像を読む書くのは Electron の部品なので、main.js から渡す（テストでは差し替える）:
//   capture({ origin, pages, login, width }) → [{ path, png?: Buffer, error?: string }]
//   decode(png) → { width, height, data: Buffer (BGRA) } / encode({ width, height, data }) → png Buffer
// パスワードは secrets（OS の安全な保存先で暗号化）に、プロジェクトごとの名前で入れる。画面・ログには出さない
//
// デザイン（指示に付けた画像・Figma のリンク。src/design-ref.js）があれば、デザインと「できた画面」（タスクのサーバーで、
// デザインの幅で撮ったもの）も並べて比べ（c.visualCompare.designs）、完了の条件の「デザインと一致」に結果を入れる
//   resize(png, width) → png（デザインの画像を、撮った画面の幅に合わせる）
// Figma のアクセストークンも secrets に入れる（FIGMA_TOKEN_SECRET。全プロジェクト共通）
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const git = require('./git');
const { tr } = require('../renderer/i18n');
const DesignRef = require('./design-ref');
const { PORT_START, PORT_END, portsFree, cleanScript, startScript, appendOutput } = require('./worktree-scripts');

const MAX_PAGES = 10;
const MAX_PATH = 500;
const WAIT_SERVER_MS = 180000; // 開発サーバーが応えるまで待つ時間
const SETUP_TIMEOUT_MS = 15 * 60 * 1000;
const PIXEL_THRESHOLD = 24; // 色の差（RGB のいちばん大きい差）がこれより小さければ同じとみなす（文字のにじみなど）
const BASE_PORT_COUNT = 10;

const passwordSecret = (repoPath) => `visualCompare.password:${repoPath}`;
const FIGMA_TOKEN_SECRET = 'figma.token';

// 設定の「撮るページ」（1行に1つのパス）を、/ で始まるパスの一覧にする。空なら / だけ
function parsePages(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n|,/)) {
    let s = raw.trim();
    if (!s || s.startsWith('#')) continue;
    // URL を貼ったときは、パスから後ろだけを使う（ポートはタスクごとに変わるので）
    if (/^https?:\/\//i.test(s)) {
      try {
        const u = new URL(s);
        s = u.pathname + u.search + u.hash;
      } catch {
        continue;
      }
    }
    if (!s.startsWith('/')) s = `/${s}`;
    if (s.length > MAX_PATH || /[\s<>"]/.test(s)) continue;
    if (!out.includes(s)) out.push(s);
    if (out.length >= MAX_PAGES) break;
  }
  return out.length ? out : ['/'];
}

// ログインのページ（パス）。空なら ''（ログインしない）
function cleanLoginPath(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  return parsePages(s)[0];
}

/**
 * 2枚の画像（BGRA）を比べる。大きさが違うときは、大きいほうに合わせて、はみ出た分は違うとみなす
 * 差分の画像は、後の画面を薄くして、違う画素を赤で塗る
 * @returns {{ width: number, height: number, data: Buffer, changed: number, ratio: number }}
 */
function diffBitmaps(a, b, threshold = PIXEL_THRESHOLD) {
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  const data = Buffer.alloc(width * height * 4);
  let changed = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const inA = x < a.width && y < a.height;
      const inB = x < b.width && y < b.height;
      const ia = (y * a.width + x) * 4;
      const ib = (y * b.width + x) * 4;
      let diff = !inA || !inB;
      if (!diff) {
        const d = Math.max(Math.abs(a.data[ia] - b.data[ib]), Math.abs(a.data[ia + 1] - b.data[ib + 1]), Math.abs(a.data[ia + 2] - b.data[ib + 2]));
        diff = d > threshold;
      }
      if (diff) {
        changed++;
        data[o] = 40; // B
        data[o + 1] = 40; // G
        data[o + 2] = 235; // R
        data[o + 3] = 255;
        continue;
      }
      // 同じところは、後の画面を白に寄せて薄く出す（どこが変わったかを見つけやすく）
      const src = inB ? b.data : a.data;
      const i = inB ? ib : ia;
      for (let k = 0; k < 3; k++) data[o + k] = Math.round(src[i + k] * 0.3 + 255 * 0.7);
      data[o + 3] = 255;
    }
  }
  const total = width * height;
  return { width, height, data, changed, ratio: total ? changed / total : 0 };
}

// 違いの割合を「4.2%」のように（0 は 0%、ごく小さいものは 0.01% 未満にしない）
function formatRatio(ratio) {
  if (!ratio) return '0%';
  const p = ratio * 100;
  if (p < 0.01) return '<0.01%';
  return `${p < 10 ? p.toFixed(2).replace(/\.?0+$/, '') : p.toFixed(1).replace(/\.0$/, '')}%`;
}

// ログとエージェントに渡す、結果のまとめ（1行目が要約、続けてページごと）
function summaryText(result) {
  const pages = (result && result.pages) || [];
  const diffs = pages.filter((p) => !p.error && p.changed);
  const head = !pages.length
    ? tr('画面の比較: 撮れたページがありません')
    : diffs.length
      ? tr('画面の比較: {n} ページのうち {d} ページに違いがあります', { n: pages.length, d: diffs.length })
      : tr('画面の比較: {n} ページとも、見た目の違いはありません', { n: pages.length });
  const lines = pages.map((p) => (p.error ? `- ${p.path}: ${tr('撮れませんでした（{reason}）', { reason: p.error })}` : `- ${p.path}: ${p.changed ? tr('違い {ratio}', { ratio: formatRatio(p.ratio) }) : tr('違いなし')}`));
  const designs = (result && result.designs) || [];
  if (designs.length) {
    lines.push(tr('デザインとの比較:'));
    for (const d of designs) lines.push(d.error ? `- ${d.name}（${d.page}）: ${tr('比べられませんでした（{reason}）', { reason: d.error })}` : `- ${d.name}（${d.page}）: ${tr('違い {ratio}', { ratio: formatRatio(d.ratio) })}`);
  }
  return [head, ...lines].join('\n');
}

// 開発サーバーが応えるまで待つ（どんな HTTP の返事でもよい）
function waitForServer(port, { timeoutMs = WAIT_SERVER_MS, intervalMs = 1000, isStopped = () => false } = {}) {
  const deadline = Date.now() + timeoutMs;
  const once = () =>
    new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 3000 }, (res) => {
        res.resume();
        resolve(true);
      });
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve(false));
    });
  return (async () => {
    while (Date.now() < deadline) {
      if (isStopped()) return false;
      if (await once()) return true;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return false;
  })();
}

const shortHash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12);

class VisualCompare {
  /**
   * @param {{ agents: object, store: object, dir: string, secrets?: object, capture: Function, decode: Function, encode: Function, waitMs?: number }} p
   */
  constructor({ agents, store, dir, secrets = null, capture, decode, encode, resize = null, fetch = globalThis.fetch, waitMs = WAIT_SERVER_MS }) {
    this.resize = resize;
    this.fetch = fetch;
    this.agents = agents;
    this.store = store;
    this.dir = dir;
    this.secrets = secrets;
    this.capture = capture;
    this.decode = decode;
    this.encode = encode;
    this.waitMs = waitMs;
    this.repoQueue = new Map(); // repoPath → 前の比較（ベースの worktree はプロジェクトに1つなので、順番に動かす）
    this.running = new Set(); // 比べているタスクの ID
    this.basePorts = new Map(); // repoPath → ベースのサーバーのポート（内蔵ブラウザの自動ログインで、どのプロジェクトかを見分ける）
    this.statuses = new Map(); // cardId → 前に見た状態（レビュー待ちになったのを見つける）
  }

  enabled(repoPath) {
    return this.store.repoSettings(repoPath).visualCompare === true;
  }

  // ---------- ログインの情報（プロジェクトごと） ----------

  login(repoPath) {
    const rs = this.store.repoSettings(repoPath);
    const p = cleanLoginPath(rs.visualCompareLoginPath);
    const username = String(rs.visualCompareUsername || '').trim();
    const password = this.secrets && this.secrets.has(passwordSecret(repoPath)) ? this.secrets.get(passwordSecret(repoPath)) : '';
    return { path: p, username, password };
  }

  // 画面に出す、ログインの情報の状態（パスワードは出さない）
  loginState(repoPath) {
    return { hasPassword: !!(this.secrets && repoPath && this.secrets.has(passwordSecret(repoPath))), available: !!(this.secrets && this.secrets.available()) };
  }

  setPassword(repoPath, password) {
    if (!repoPath) throw new Error(tr('プロジェクトを開いてください'));
    if (!this.secrets) throw new Error(tr('パスワードを保存できません'));
    const s = String(password || '');
    if (!s) this.secrets.delete(passwordSecret(repoPath));
    else this.secrets.set(passwordSecret(repoPath), s);
    return this.loginState(repoPath);
  }

  // ---------- Figma のアクセストークン（全プロジェクト共通） ----------

  figmaState() {
    return { hasToken: !!(this.secrets && this.secrets.has(FIGMA_TOKEN_SECRET)), available: !!(this.secrets && this.secrets.available()) };
  }

  setFigmaToken(token) {
    if (!this.secrets) throw new Error(tr('パスワードを保存できません'));
    const s = String(token || '').trim();
    if (!s) this.secrets.delete(FIGMA_TOKEN_SECRET);
    else this.secrets.set(FIGMA_TOKEN_SECRET, s);
    return this.figmaState();
  }

  figmaToken() {
    return this.secrets && this.secrets.has(FIGMA_TOKEN_SECRET) ? this.secrets.get(FIGMA_TOKEN_SECRET) : '';
  }

  // 詳細の「画面」タブで決めた、デザインを比べるか・比べるページ
  setDesignSettings(id, patch) {
    const c = this.store.card(id);
    if (!c) throw new Error(tr('タスクが見つかりません'));
    c.designSettings = DesignRef.cleanDesignSettings(c, patch);
    this.agents.changed(c);
    return this.designs(id);
  }

  // カードのデザインの一覧（画面に出す。画像のパスは出さない）
  designs(id) {
    const c = this.store.card(id);
    if (!c) throw new Error(tr('タスクが見つかりません'));
    const pages = parsePages(this.store.repoSettings(c.repoPath).visualComparePages);
    return { pages, designs: DesignRef.designsOf(c, pages).map((d) => ({ key: d.key, kind: d.kind, name: d.name, url: d.url || '', nodeId: d.nodeId || '', use: d.use, page: d.page })), figma: this.figmaState() };
  }

  // 内蔵ブラウザで開いている localhost のページが、どのプロジェクトのものか（ポートから）。自動ログインに使う
  repoForPort(port) {
    const n = Number(port);
    if (!n) return '';
    const c = this.store.cards.find((o) => o.devPort && n >= o.devPort && n < o.devPort + (o.devPortCount || BASE_PORT_COUNT));
    if (c) return c.repoPath;
    for (const [repo, p] of this.basePorts) if (n >= p && n < p + BASE_PORT_COUNT) return repo;
    return '';
  }

  // 内蔵ブラウザに入れるログイン（そのプロジェクトで設定したもの）。無ければ null
  credentialForUrl(url) {
    let u;
    try {
      u = new URL(String(url || ''));
    } catch {
      return null;
    }
    if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return null;
    const repo = this.repoForPort(u.port);
    if (!repo || !this.enabled(repo)) return null;
    const l = this.login(repo);
    return l.username && l.password ? { username: l.username, password: l.password } : null;
  }

  // ---------- レビュー待ちになったら動かす ----------

  // AgentManager の changed のたびに呼ぶ。実行中からレビュー待ちに変わったタスクを比べる
  onChanged() {
    // アプリを閉じて途中で止まった比較は、止まったことにする
    if (!this.started) {
      this.started = true;
      for (const c of this.store.cards) {
        if (c.visualCompare && ['queued', 'running'].includes(c.visualCompare.state) && !this.running.has(c.id)) c.visualCompare = { ...c.visualCompare, state: 'failed', error: tr('アプリを閉じたので、途中で止まりました') };
      }
      // 前に起動していたときに消したタスクの画像も片付ける
      let ids = [];
      try {
        ids = fs.readdirSync(path.join(this.dir, 'cards'));
      } catch {
        /* まだ無い */
      }
      for (const id of ids) if (!this.store.card(id)) this.forget(id);
    }
    for (const c of this.store.cards) {
      const prev = this.statuses.get(c.id);
      this.statuses.set(c.id, c.status);
      if (prev !== 'running' || c.status !== 'review') continue;
      if (!this.shouldRun(c)) continue;
      this.run(c.id, { auto: true }).catch(() => {});
    }
    // 消したタスクの画像は片付ける
    for (const id of [...this.statuses.keys()]) {
      if (this.store.card(id)) continue;
      this.statuses.delete(id);
      try {
        this.forget(id);
      } catch {
        /* 消せなくても次で消す */
      }
    }
  }

  shouldRun(c) {
    if (!c || !c.worktreePath || !fs.existsSync(c.worktreePath) || !this.enabled(c.repoPath)) return false;
    if (c.specState === 'pending' || c.awaitingReply) return false; // 質問・仕様の確認で止まっているときは、まだ変わっていない
    if (c.subtasks && (c.subtasks.phase === 'run' || c.subtasks.phase === 'plan')) return false;
    return !!cleanScript(this.store.repoSettings(c.repoPath).runScript);
  }

  // 画面に出す（撮り直すボタン）。終わるのは待たない
  async start(id) {
    const c = this.store.card(id);
    if (!c) throw new Error(tr('タスクが見つかりません'));
    if (!this.enabled(c.repoPath)) throw new Error(tr('このプロジェクトでは、画面の比較が OFF になっています（設定の「スクリプト」で ON にできます）'));
    if (!c.worktreePath || !fs.existsSync(c.worktreePath)) throw new Error(tr('worktree がありません'));
    if (!cleanScript(this.store.repoSettings(c.repoPath).runScript)) throw new Error(tr('実行スクリプト（開発サーバーを立ち上げるコマンド）を設定してください'));
    if (this.running.has(id)) throw new Error(tr('画面を比べているところです'));
    this.run(id).catch(() => {});
    return c.visualCompare || null;
  }

  run(id, { auto = false } = {}) {
    const c = this.store.card(id);
    if (!c || this.running.has(id)) return Promise.resolve(null);
    this.running.add(id);
    c.visualCompare = { state: 'queued', startedAt: Date.now(), pages: [], auto };
    this.agents.changed(c);
    const repo = c.repoPath;
    const prev = this.repoQueue.get(repo) || Promise.resolve();
    const job = prev
      .catch(() => {})
      .then(() => this.runNow(id))
      .catch((err) => {
        const cc = this.store.card(id);
        if (!cc) return null;
        cc.visualCompare = { ...(cc.visualCompare || {}), state: 'failed', error: err.message, endedAt: Date.now() };
        this.agents.log(cc, 'error', tr('画面の比較ができませんでした: {reason}', { reason: err.message }));
        this.agents.changed(cc);
        return null;
      })
      .finally(() => this.running.delete(id));
    this.repoQueue.set(repo, job);
    job.finally(() => {
      if (this.repoQueue.get(repo) === job) this.repoQueue.delete(repo);
    });
    return job;
  }

  async runNow(id) {
    const c = this.store.card(id);
    if (!c) return null;
    const rs = this.store.repoSettings(c.repoPath);
    const runScript = cleanScript(rs.runScript);
    const setupScript = cleanScript(rs.setupScript);
    if (!runScript) throw new Error(tr('実行スクリプト（開発サーバーを立ち上げるコマンド）を設定してください'));
    const pages = parsePages(rs.visualComparePages);
    const designs = DesignRef.designsOf(c, pages).filter((d) => d.use);
    c.visualCompare = { ...c.visualCompare, state: 'running', step: 'base', pages: [], baseBranch: c.baseBranch || '' };
    this.agents.log(c, 'system', tr('画面の比較を始めます（ベース {base} とこのタスクで、{n} ページを撮ります）', { base: c.baseBranch || '-', n: pages.length }));
    this.agents.changed(c);

    const handles = [];
    try {
      // ---- ベース ----
      if (!(await this.agents.allowScript(c, 'run', runScript))) throw new Error(tr('リポジトリで共有している実行スクリプトを動かすのを許可しませんでした'));
      const baseDir = await this.prepareBase(c);
      const basePort = await this.freeBasePort();
      this.basePorts.set(c.repoPath, basePort);
      const env = this.baseEnv(c, baseDir, basePort);
      if (setupScript) {
        if (!(await this.agents.allowScript(c, 'setup', setupScript))) throw new Error(tr('リポジトリで共有しているセットアップスクリプトを動かすのを許可しませんでした'));
        let out = '';
        const r = await startScript({ cwd: baseDir, script: setupScript, env, timeoutMs: SETUP_TIMEOUT_MS, onOutput: (t) => (out = appendOutput(out, t)) }).done;
        if (r.code !== 0) throw new Error(tr('ベースでのセットアップスクリプトが失敗しました。\n{output}', { output: out.slice(-1500).trim() }));
      }
      let baseOut = '';
      const baseRun = startScript({ cwd: baseDir, script: runScript, env, onOutput: (t) => (baseOut = appendOutput(baseOut, t)) });
      handles.push(baseRun);

      // ---- タスク ----
      await this.agents.ensureDevPort(c);
      if (!c.devPort) throw new Error(tr('タスクのポートに空きがありません'));
      let taskOut = '';
      const running = this.agents.scriptRuns && this.agents.scriptRuns.get(c.id);
      // 画面の「実行」で開発サーバーを動かしていれば、それを使う
      if (!(running && running.running && running.kind === 'run')) {
        if (running && running.running) await this.agents.stopRunningScript(c.id);
        const taskRun = startScript({ cwd: c.worktreePath, script: runScript, env: this.agents.scriptEnv(c), onOutput: (t) => (taskOut = appendOutput(taskOut, t)) });
        handles.push(taskRun);
      }

      c.visualCompare = { ...c.visualCompare, step: 'wait' };
      this.agents.changed(c);
      const [baseUp, taskUp] = await Promise.all([waitForServer(basePort, { timeoutMs: this.waitMs }), waitForServer(c.devPort, { timeoutMs: this.waitMs })]);
      if (!baseUp) throw new Error(tr('ベースの開発サーバー（ポート {port}）が応えませんでした。実行スクリプトが PORT（WORKTREE_KANBAN_PORT）のポートで待つようにしてください。\n{output}', { port: basePort, output: baseOut.slice(-1500).trim() }));
      if (!taskUp) throw new Error(tr('タスクの開発サーバー（ポート {port}）が応えませんでした。実行スクリプトが PORT（WORKTREE_KANBAN_PORT）のポートで待つようにしてください。\n{output}', { port: c.devPort, output: taskOut.slice(-1500).trim() }));

      c.visualCompare = { ...c.visualCompare, step: 'capture' };
      this.agents.changed(c);
      const login = this.login(c.repoPath);
      const loginOpt = login.path && login.username && login.password ? login : null;
      const before = await this.capture({ origin: `http://localhost:${basePort}`, pages, login: loginOpt });
      const after = await this.capture({ origin: `http://localhost:${c.devPort}`, pages, login: loginOpt });

      const outDir = path.join(this.dir, 'cards', c.id);
      fs.rmSync(outDir, { recursive: true, force: true });
      fs.mkdirSync(outDir, { recursive: true });
      const results = pages.map((p, i) => {
        const a = before[i] || {};
        const b = after[i] || {};
        const err = a.error || b.error || (!a.png || !b.png ? tr('画像がありません') : '');
        if (err) return { path: p, error: String(err).slice(0, 300) };
        const ia = this.decode(a.png);
        const ib = this.decode(b.png);
        const d = diffBitmaps(ia, ib);
        const files = { base: `${i}-base.png`, task: `${i}-task.png`, diff: `${i}-diff.png` };
        fs.writeFileSync(path.join(outDir, files.base), a.png);
        fs.writeFileSync(path.join(outDir, files.task), b.png);
        fs.writeFileSync(path.join(outDir, files.diff), this.encode(d));
        return { path: p, ratio: d.ratio, changed: d.changed > 0, width: d.width, height: d.height, files };
      });
      // ---- デザインと、できた画面 ----
      let designResults = [];
      if (designs.length) {
        c.visualCompare = { ...c.visualCompare, step: 'design' };
        this.agents.changed(c);
        designResults = await this.compareDesigns(c, designs, { origin: `http://localhost:${c.devPort}`, login: loginOpt, outDir });
      }
      const cc = this.store.card(id);
      if (!cc) return null;
      cc.visualCompare = { state: 'done', startedAt: c.visualCompare.startedAt, endedAt: Date.now(), baseBranch: c.baseBranch || '', basePort, taskPort: c.devPort, pages: results, ...(designResults.length ? { designs: designResults } : {}) };
      // 完了の条件の「デザインと一致」に、比べた結果を入れる
      if (designResults.length) {
        const item = DesignRef.checklistItem(designResults, DesignRef.cleanMaxPercent(rs.visualCompareDesignMax));
        cc.doneChecklist = DesignRef.withChecklistItem(cc.doneChecklist, item);
      }
      this.agents.log(cc, 'system', summaryText(cc.visualCompare));
      this.agents.changed(cc);
      return cc.visualCompare;
    } finally {
      await Promise.all(handles.map((h) => h.stop().catch(() => {})));
      this.basePorts.delete(c.repoPath);
    }
  }

  // デザインごとに、デザインの画像を用意し、タスクのサーバーで同じ幅で撮って比べる
  async compareDesigns(c, designs, { origin, login, outDir }) {
    const out = [];
    for (let i = 0; i < designs.length; i++) {
      const d = designs[i];
      const base = { key: d.key, kind: d.kind, name: DesignRef.fileLabel(d), page: d.page, ...(d.url ? { url: d.url } : {}) };
      try {
        const png = d.kind === 'figma' ? await DesignRef.fetchFigmaPng({ fileKey: d.fileKey, nodeId: d.nodeId, token: this.figmaToken(), fetch: this.fetch }) : fs.readFileSync(d.path);
        let design = this.decode(png);
        if (!design || !design.width || !design.height) throw new Error(tr('デザインの画像を読めませんでした'));
        const width = DesignRef.captureWidth(design.width);
        const [shot] = await this.capture({ origin, pages: [d.page], login, width });
        if (!shot || shot.error || !shot.png) throw new Error((shot && shot.error) || tr('画像がありません'));
        let designPng = design.width === width || !this.resize ? null : this.resize(png, width);
        if (designPng) design = this.decode(designPng);
        else designPng = this.encode(design);
        const task = this.decode(shot.png);
        const diff = diffBitmaps(design, task);
        const files = { design: `d${i}-design.png`, task: `d${i}-task.png`, diff: `d${i}-diff.png` };
        fs.writeFileSync(path.join(outDir, files.design), designPng);
        fs.writeFileSync(path.join(outDir, files.task), shot.png);
        fs.writeFileSync(path.join(outDir, files.diff), this.encode(diff));
        out.push({ ...base, ratio: diff.ratio, changed: diff.changed > 0, width: diff.width, height: diff.height, files });
      } catch (err) {
        out.push({ ...base, error: String((err && err.message) || err).slice(0, 300) });
      }
    }
    return out;
  }

  // ベースの worktree（アプリのデータフォルダの中、プロジェクトごとに1つ）を、今のベースブランチの先に合わせる
  async prepareBase(c) {
    const top = (await git.toplevel(c.repoPath).catch(() => '')) || c.repoPath;
    const ref = c.baseBranch || c.baseCommit;
    if (!ref) throw new Error(tr('ベースブランチが分かりません'));
    const commit = await git.revParse(top, ref).catch(() => c.baseCommit);
    if (!commit) throw new Error(tr('ベースブランチ {base} が見つかりません', { base: ref }));
    const dir = path.join(this.dir, 'base', shortHash(top));
    if (fs.existsSync(path.join(dir, '.git'))) {
      await git.git(dir, ['checkout', '--force', '--detach', commit]);
      await git.git(dir, ['clean', '-fd']).catch(() => {}); // 追跡していないファイル（node_modules など無視しているもの）は残す
    } else {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      await git.git(top, ['worktree', 'prune']).catch(() => {});
      await git.git(top, ['worktree', 'add', '--force', '--detach', dir, commit]);
    }
    return dir;
  }

  baseEnv(c, dir, port) {
    return {
      WORKTREE_KANBAN_ROOT: c.repoPath,
      WORKTREE_KANBAN_WORKTREE: dir,
      WORKTREE_KANBAN_BRANCH: c.baseBranch || '',
      WORKTREE_KANBAN_BASE_BRANCH: c.baseBranch || '',
      WORKTREE_KANBAN_TASK_ID: `base-${c.id}`,
      WORKTREE_KANBAN_PORT: String(port),
      WORKTREE_KANBAN_PORT_COUNT: String(BASE_PORT_COUNT),
      PORT: String(port),
    };
  }

  // ベースのサーバーのポート。タスクのポートと重ならないよう、範囲の後ろから探す
  async freeBasePort() {
    const taken = (port) => this.store.cards.some((o) => o.devPort && o.devPort < port + BASE_PORT_COUNT && port < o.devPort + (o.devPortCount || BASE_PORT_COUNT)) || [...this.basePorts.values()].some((p) => p < port + BASE_PORT_COUNT && port < p + BASE_PORT_COUNT);
    for (let port = PORT_END - BASE_PORT_COUNT; port >= PORT_START; port -= BASE_PORT_COUNT) {
      if (taken(port)) continue;
      if (await portsFree(port, BASE_PORT_COUNT)) return port;
    }
    throw new Error(tr('ベースの開発サーバーに使えるポートがありません'));
  }

  // 画面に出す結果（画像は data URL にして渡す。遠隔の操作側にも同じものを送れるように）
  images(id) {
    const c = this.store.card(id);
    if (!c) throw new Error(tr('タスクが見つかりません'));
    const v = c.visualCompare;
    if (!v || v.state !== 'done') return { ...(v || {}), pages: (v && v.pages) || [] };
    const outDir = path.join(this.dir, 'cards', c.id);
    const url = (f) => {
      try {
        return `data:image/png;base64,${fs.readFileSync(path.join(outDir, path.basename(f))).toString('base64')}`;
      } catch {
        return '';
      }
    };
    return {
      ...v,
      pages: v.pages.map((p) => (p.files ? { ...p, base: url(p.files.base), task: url(p.files.task), diff: url(p.files.diff) } : p)),
      ...(v.designs ? { designs: v.designs.map((p) => (p.files ? { ...p, design: url(p.files.design), task: url(p.files.task), diff: url(p.files.diff) } : p)) } : {}),
    };
  }

  // タスクを消したときに、撮った画像を片付ける
  forget(id) {
    fs.rmSync(path.join(this.dir, 'cards', path.basename(String(id))), { recursive: true, force: true });
  }
}

module.exports = { VisualCompare, parsePages, cleanLoginPath, diffBitmaps, formatRatio, summaryText, waitForServer, passwordSecret, FIGMA_TOKEN_SECRET, PIXEL_THRESHOLD };
