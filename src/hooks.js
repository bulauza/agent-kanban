// フック: 決まったとき（タスクの完了・マージ・承認待ち・レビュー待ち・失敗）に、利用者が書いたスクリプトや Webhook を呼ぶ。
// 社内のチャットに投稿する・デプロイを始める・ランプを光らせる、などのアプリが持たない連携を、利用者が自分で作れるようにする。
//
// 安全のきまり:
// - フックはこの PC の中だけの設定（board.json の hooks）。リポジトリの共有の設定・遠隔操作・API・スマホからは読めず、変えられない
//   （リポジトリを開いただけで、知らないコマンドが動かないように）
// - タスクの題名など、外の人が書ける値はスクリプトの本文に埋め込まず、環境変数で渡す
// - Webhook の URL には秘密（トークン）が入ることが多いので、エラーの文と履歴には URL を出さない
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tr } = require('../renderer/i18n');
const wsl = require('./wsl');
const { startScript, cleanScript } = require('./worktree-scripts');

// フックを呼ぶ場面。並びは設定の画面の並び
const HOOK_EVENTS = ['done', 'merged', 'awaiting', 'review', 'failed'];
const HOOK_TYPES = ['command', 'webhook'];
// 通知（agents.notify）の種類 → フックの場面。完了とマージは、アプリ本体が 'hook' イベントで直接知らせる
const NOTIFY_EVENTS = {
  permission: 'awaiting',
  question: 'awaiting',
  awaiting: 'awaiting', // 仕様の確認・回答待ち・サブタスクの提案
  conflict: 'awaiting',
  budget: 'awaiting', // 予算の上限で止めた
  review: 'review',
  failed: 'failed',
  schedule: 'failed', // スケジュールの実行に失敗した
};
const MAX_HOOKS = 50;
const MAX_TEXT = 4000; // 環境変数・本文に載せる文の長さ
const MAX_OUTPUT = 2000; // 履歴に残すスクリプトの出力
const MAX_HISTORY = 50;
const COMMAND_TIMEOUT_MS = 60 * 1000;
const WEBHOOK_TIMEOUT_MS = 10 * 1000;
const MAX_RUNNING = 4; // 同時に動かす数。超えた分は順に待つ

function cut(s, n) {
  const t = String(s == null ? '' : s);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// Webhook の URL を確かめる。http も許す（同じ LAN のランプなど）が、ユーザー名とパスワードは入れさせない
function checkWebhookUrl(value) {
  let u;
  try {
    u = new URL(String(value == null ? '' : value).trim());
  } catch {
    throw new Error(tr('Webhook の URL として読めません（https:// から入れてください）'));
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(tr('Webhook の URL は https:// か http:// から入れてください'));
  if (u.username || u.password) throw new Error(tr('Webhook の URL にユーザー名やパスワードは入れられません'));
  return u.toString();
}

// 文の中から、Webhook の URL（とそのパス・クエリ。トークンが入っていることが多い）を消す
function hideUrl(text, url) {
  let out = String(text == null ? '' : text);
  let parts = [url];
  try {
    const u = new URL(url);
    parts = [url, `${u.pathname}${u.search}`, u.search, u.pathname.length > 1 ? u.pathname : ''];
  } catch {
    /* そのまま */
  }
  for (const p of parts.filter((x) => x && x.length > 1)) out = out.split(p).join('***');
  return out;
}

/**
 * 保存する前に、フックの一覧を決まった形にそろえる。おかしな項目は捨てる（throwOnError のときはエラーにする）
 * @param {any} list
 * @param {{ throwOnError?: boolean }} opts
 */
function cleanHooks(list, { throwOnError = false } = {}) {
  const out = [];
  const ids = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    try {
      out.push(cleanHook(raw, ids));
    } catch (err) {
      if (throwOnError) throw err;
    }
    if (out.length >= MAX_HOOKS) break;
  }
  return out;
}

function cleanHook(raw, ids = new Set()) {
  const type = HOOK_TYPES.includes(raw.type) ? raw.type : 'command';
  let id = /^[a-z0-9]{4,32}$/.test(String(raw.id || '')) ? String(raw.id) : crypto.randomBytes(5).toString('hex');
  while (ids.has(id)) id = crypto.randomBytes(5).toString('hex');
  ids.add(id);
  const events = HOOK_EVENTS.filter((e) => Array.isArray(raw.events) && raw.events.includes(e));
  const name = cut(String(raw.name || '').trim(), 80);
  const hook = { id, name, enabled: raw.enabled !== false, events, type, repoPath: String(raw.repoPath || '').trim() };
  if (type === 'command') {
    hook.command = cleanScript(raw.command);
    if (!hook.command) throw new Error(tr('フック「{name}」: 動かすコマンドを入れてください', { name: name || id }));
  } else {
    const url = String(raw.url || '').trim();
    if (!url) throw new Error(tr('フック「{name}」: Webhook の URL を入れてください', { name: name || id }));
    hook.url = checkWebhookUrl(url);
  }
  if (!events.length) throw new Error(tr('フック「{name}」: 呼ぶ場面を1つ以上選んでください', { name: name || id }));
  return hook;
}

// 場面の名前（設定の画面・テスト・履歴で使う）
function eventLabel(ev) {
  return (
    {
      done: tr('タスクが完了したとき'),
      merged: tr('マージしたとき（PR のマージも）'),
      awaiting: tr('承認・回答・確認を待っているとき'),
      review: tr('レビュー待ちになったとき'),
      failed: tr('失敗したとき'),
      test: tr('テスト'),
    }[ev] || ev
  );
}

// スクリプト・Webhook に渡す中身
function buildPayload(event, c, info = {}) {
  const card = c || {};
  const repo = String(card.repoPath || info.repoPath || '');
  return {
    event,
    at: new Date(Number.isFinite(info.at) ? info.at : Date.now()).toISOString(),
    title: cut(info.title || '', 300),
    message: cut(info.message || '', MAX_TEXT),
    // Slack・Discord・Teams などの Incoming Webhook にそのまま送っても読めるように、本文を1つにまとめた文も付ける
    text: cut([info.title, info.message].filter(Boolean).join('\n'), MAX_TEXT),
    content: cut([info.title, info.message].filter(Boolean).join('\n'), 2000),
    project: { path: repo, name: repo.split(/[\\/]/).filter(Boolean).pop() || '' },
    task: c
      ? {
          id: card.id || '',
          title: cut(card.title || '', 300),
          status: card.status || '',
          branch: card.branch || '',
          baseBranch: card.baseBranch || '',
          worktreePath: card.worktreePath || '',
          prUrl: card.prUrl || '',
          issueUrl: (card.issue && card.issue.url) || '',
          mergedInto: Array.isArray(card.mergedInto) ? card.mergedInto : [],
          agent: card.agent || '',
        }
      : null,
    ...(info.target ? { target: info.target } : {}),
    ...(info.kind ? { kind: info.kind } : {}),
  };
}

// スクリプトに渡す環境変数。値はスクリプトの本文に埋め込まないので、題名に何が入っていても安全
function hookEnv(payload, file) {
  const t = payload.task || {};
  const p = (dir) => (dir && wsl.isWslPath(dir) ? wsl.toLinux(dir) : dir || '');
  return {
    WORKTREE_KANBAN_EVENT: payload.event,
    WORKTREE_KANBAN_TITLE: payload.title,
    WORKTREE_KANBAN_MESSAGE: payload.message,
    WORKTREE_KANBAN_ROOT: p(payload.project.path),
    WORKTREE_KANBAN_PROJECT: payload.project.name,
    WORKTREE_KANBAN_TASK_ID: t.id || '',
    WORKTREE_KANBAN_TASK_TITLE: t.title || '',
    WORKTREE_KANBAN_TASK_STATUS: t.status || '',
    WORKTREE_KANBAN_BRANCH: t.branch || '',
    WORKTREE_KANBAN_BASE_BRANCH: t.baseBranch || '',
    WORKTREE_KANBAN_WORKTREE: p(t.worktreePath),
    WORKTREE_KANBAN_PR_URL: t.prUrl || '',
    WORKTREE_KANBAN_ISSUE_URL: t.issueUrl || '',
    WORKTREE_KANBAN_TARGET: payload.target || '',
    WORKTREE_KANBAN_PAYLOAD: JSON.stringify(payload),
    ...(file ? { WORKTREE_KANBAN_PAYLOAD_FILE: p(file) } : {}),
  };
}

// そのフックを、この場面・このプロジェクトで呼ぶか
function matches(hook, event, repoPath) {
  if (!hook || hook.enabled === false) return false;
  if (event !== 'test' && !(hook.events || []).includes(event)) return false;
  if (hook.repoPath && event !== 'test') return samePath(hook.repoPath, repoPath);
  return true;
}

function samePath(a, b) {
  const norm = (s) => String(s || '').replace(/[\\/]+$/, '').replace(/\\/g, '/');
  const x = norm(a);
  const y = norm(b);
  return process.platform === 'win32' || process.platform === 'darwin' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/**
 * フックを動かす係。agents の 'notification' と 'hook' を聞いて、合うフックを呼ぶ
 */
class HookRunner {
  /**
   * @param {{ store: any, agents?: any, fetch?: Function, onResult?: Function, commandTimeoutMs?: number, webhookTimeoutMs?: number }} opts
   */
  constructor({ store, agents, fetch: fetchFn, onResult, commandTimeoutMs, webhookTimeoutMs } = {}) {
    this.store = store;
    this.agents = agents || null;
    this.fetch = fetchFn || ((...a) => globalThis.fetch(...a));
    this.onResult = onResult || (() => {});
    this.commandTimeoutMs = commandTimeoutMs || COMMAND_TIMEOUT_MS;
    this.webhookTimeoutMs = webhookTimeoutMs || WEBHOOK_TIMEOUT_MS;
    this.history = []; // 最近動かした結果（新しいものが先）。この PC のメモリにだけ持つ
    this.running = 0;
    this.queue = [];
    this.pending = new Set();
    if (!Array.isArray(store.data.hooks)) store.data.hooks = cleanHooks(store.data.hooks);
    if (agents) {
      agents.on('notification', (n, c) => {
        const ev = NOTIFY_EVENTS[n && n.kind];
        if (ev) this.fire(ev, c, { title: n.title, message: n.body, kind: n.kind, repoPath: n.repoPath, at: n.t });
      });
      agents.on('hook', (ev, c, info) => this.fire(ev, c, info || {}));
    }
  }

  list() {
    return this.store.data.hooks || [];
  }

  // 一覧を丸ごと入れ替える（設定の画面の保存）
  setHooks(list) {
    this.store.data.hooks = cleanHooks(list, { throwOnError: true });
    this.store.save();
    return this.list();
  }

  status() {
    return { hooks: this.list(), history: this.history, events: HOOK_EVENTS.map((id) => ({ id, label: eventLabel(id) })) };
  }

  /**
   * 場面に合うフックをすべて呼ぶ（待たない。終わりは pending と onResult で分かる）
   * @returns {number} 呼んだ数
   */
  fire(event, c, info = {}) {
    if (!HOOK_EVENTS.includes(event)) return 0;
    const repoPath = (c && c.repoPath) || info.repoPath || '';
    const hooks = this.list().filter((h) => matches(h, event, repoPath));
    for (const h of hooks) this.enqueue(h, buildPayload(event, c, info), c);
    return hooks.length;
  }

  // 設定の画面の「試す」。保存していないフックでも試せる。終わるまで待って結果を返す
  async test(raw) {
    const hook = cleanHook({ ...raw, events: HOOK_EVENTS });
    const payload = buildPayload('test', null, { title: tr('Worktree Kanban のフックのテスト'), message: tr('この通知は、設定の「フック」の「試す」から送りました') });
    return this.run(hook, payload, null);
  }

  // 終わっていないフックをすべて待つ（テストと、アプリを閉じる前）
  async idle() {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  enqueue(hook, payload, c) {
    let release;
    const p = new Promise((resolve) => (release = resolve));
    this.pending.add(p);
    const start = () => {
      this.running++;
      this.run(hook, payload, c)
        .catch(() => {})
        .finally(() => {
          this.running--;
          this.pending.delete(p);
          release();
          const next = this.queue.shift();
          if (next) next();
        });
    };
    if (this.running < MAX_RUNNING) start();
    else this.queue.push(start);
  }

  async run(hook, payload, c) {
    const started = Date.now();
    let r;
    try {
      r = hook.type === 'webhook' ? await this.runWebhook(hook, payload) : await this.runCommand(hook, payload);
    } catch (err) {
      r = { ok: false, message: (err && err.message) || String(err) };
    }
    const entry = { at: started, ms: Date.now() - started, hookId: hook.id, name: hook.name || '', type: hook.type, event: payload.event, taskTitle: (payload.task && payload.task.title) || '', ok: !!r.ok, message: cut(r.message || '', 300), output: cut(r.output || '', MAX_OUTPUT) };
    this.history.unshift(entry);
    if (this.history.length > MAX_HISTORY) this.history.length = MAX_HISTORY;
    // 失敗はタスクのログにも残す（動かなかった理由をタスクから追えるように）
    if (!entry.ok && c && this.agents && typeof this.agents.log === 'function' && this.store.card && this.store.card(c.id)) {
      try {
        this.agents.log(c, 'error', tr('フック「{name}」が失敗しました（{event}）: {message}', { name: hook.name || hook.id, event: eventLabel(payload.event), message: entry.message }));
      } catch {
        /* ログに書けなくてもフックの結果は残す */
      }
    }
    this.onResult(entry);
    return entry;
  }

  async runCommand(hook, payload) {
    const repo = payload.project.path;
    const cwd = repo && (wsl.isWslPath(repo) || fs.existsSync(repo)) ? repo : os.homedir();
    // 中身は環境変数でも渡すが、長い本文でも読めるように JSON のファイルにも書く（終わったら消す）
    let file = '';
    if (!wsl.isWslPath(cwd)) {
      try {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtk-hook-'));
        file = path.join(dir, 'payload.json');
        fs.writeFileSync(file, JSON.stringify(payload, null, 2), { mode: 0o600 });
      } catch {
        file = '';
      }
    }
    let output = '';
    try {
      const h = startScript({
        cwd,
        script: hook.command,
        env: hookEnv(payload, file),
        timeoutMs: this.commandTimeoutMs,
        onOutput: (t) => {
          output = (output + String(t)).slice(-MAX_OUTPUT * 2);
        },
      });
      const res = await h.done;
      output = output.trim();
      if (res.timedOut) return { ok: false, message: tr('{sec} 秒で終わらなかったので止めました', { sec: Math.round(this.commandTimeoutMs / 1000) }), output };
      if (res.error) return { ok: false, message: res.error, output };
      if (res.code !== 0) return { ok: false, message: tr('終了コード {code} で終わりました', { code: res.code == null ? res.signal || '?' : res.code }), output };
      return { ok: true, message: tr('終了コード 0 で終わりました'), output };
    } finally {
      if (file) fs.rm(path.dirname(file), { recursive: true, force: true }, () => {});
    }
  }

  async runWebhook(hook, payload) {
    const url = checkWebhookUrl(hook.url);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.webhookTimeoutMs);
    try {
      let res;
      try {
        res = await this.fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'worktree-kanban', 'X-Worktree-Kanban-Event': payload.event },
          body: JSON.stringify(payload),
          redirect: 'manual', // 別のホストへ中身ごと送り直さない
          signal: ctrl.signal,
        });
      } catch (err) {
        if (ctrl.signal.aborted) return { ok: false, message: tr('{sec} 秒で応答がなかったので止めました', { sec: Math.round(this.webhookTimeoutMs / 1000) }) };
        // URL はエラーの文に入れない（トークンが入っていることが多い）
        const cause = err && err.cause && (err.cause.code || err.cause.message);
        return { ok: false, message: tr('送れませんでした: {reason}', { reason: cut(hideUrl(String(cause || (err && err.message) || err), url), 200) }) };
      }
      let body = '';
      try {
        body = await res.text();
      } catch {
        body = '';
      }
      const output = cut(hideUrl(body, url), MAX_OUTPUT);
      if (res.status >= 200 && res.status < 300) return { ok: true, message: tr('HTTP {status} が返りました', { status: res.status }), output };
      return { ok: false, message: tr('HTTP {status} が返りました', { status: res.status || '?' }), output };
    } finally {
      clearTimeout(timer);
    }
  }
}

module.exports = { HOOK_EVENTS, HOOK_TYPES, NOTIFY_EVENTS, HookRunner, cleanHooks, cleanHook, checkWebhookUrl, buildPayload, hookEnv, matches, eventLabel };
