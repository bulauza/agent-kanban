// エージェント自身による動作確認（プロジェクトの設定で ON にしたときだけ。初期値は OFF）
//
// エージェント（Claude Code）は、アプリの MCP（src/permission-mcp.js の browser_* ツール）から、
// タスクの開発サーバーを内蔵ブラウザと同じ Chromium で開き、実際にクリック・入力して確かめる。
// 操作のたびに画面を撮ってコマにし、browser_finish で GIF にまとめてカード（c.agentVerify）に残す。
//
//   open     ページを開く（開発サーバーが動いていなければ、実行スクリプトで立ち上げる）
//   click    部品を押す（押した位置に印を付けたコマも撮る）
//   type     入力欄に文字を入れる（submit で Enter も押す）
//   press    キーを押す
//   scroll   上下に動かす
//   wait     文字が出るまで待つ
//   snapshot 今の画面（スクリーンショット・見えている文字・操作できる部品の一覧）を返す
//   finish   結果（確かめられた / 問題があった）とまとめを書いて、録画を GIF にして残す
//
// ブラウザ（Electron の部品）と GIF の書き出しは main.js から渡す（テストでは差し替える）:
//   openBrowser({ isAllowedUrl }) → src/verify-browser.js の createVerifyBrowser と同じ形
const fs = require('fs');
const path = require('path');
const { tr } = require('../renderer/i18n');
const { encodeGif } = require('./gif-encoder');
const { waitForServer } = require('./visual-compare');
const { cleanScript } = require('./worktree-scripts');

const MAX_FRAMES = 160; // 1回の録画のコマの数（超えたら、それより後は撮らない）
const MAX_RUNS = 5; // 1つのタスクに残す録画の数（古いものから消す）
const MAX_STEPS = 200;
const IDLE_MS = 15 * 60 * 1000; // 操作がないまま、これだけたったら録画を閉じる
const WAIT_SERVER_MS = 180000;
const STEP_DELAY = 900; // ふつうのコマを見せる時間（ミリ秒）
const MARK_DELAY = 500; // 押す位置に印を付けたコマ
const LAST_DELAY = 2500; // 最後のコマ
const PORT_COUNT = 10;

// MCP のツールの名前（Claude Code には mcp__agent_kanban__browser_open のように見える）
const ACTIONS = ['open', 'click', 'type', 'press', 'scroll', 'wait', 'snapshot', 'finish'];
const TOOL_NAMES = ACTIONS.map((a) => `browser_${a}`);

// エージェントへの指示に添える説明（設定が ON のときだけ）
const VERIFY_NOTE = [
  '## 画面での動作確認（内蔵ブラウザ）',
  '',
  'このプロジェクトでは、変更を実際の画面で確かめられます。画面に関わる変更（UI・画面の動き・フォーム・ページの表示など）をしたら、レビューに出す前に、`mcp__agent_kanban__browser_*` のツールで開発サーバーのページを開き、変えた機能を実際にクリック・入力して、期待どおりに動くかを確かめてください。操作は録画され、カードに GIF で残ります。',
  '',
  '1. `browser_open`（path。例: `/`）でページを開く。開発サーバーが動いていなければ、アプリが実行スクリプトで立ち上げます',
  '2. `browser_snapshot` で画面（スクリーンショット・見えている文字・操作できる部品の ref）を見る',
  '3. `browser_click`・`browser_type`・`browser_press`・`browser_wait` で、変えた機能を順に操作する（部品は ref・見えている文字・CSS セレクタで指定）',
  '4. 最後に必ず `browser_finish` を呼び、確かめられたか（passed）と、何を確かめたかを1〜3文で書く。問題が見つかったら直してから、もう一度確かめる',
  '',
  '画面に関わらない変更（ドキュメント・設定・内部の処理だけ）のときは、使わなくてかまいません。',
].join('\n');

function withVerifyNote(prompt) {
  return `${prompt}\n\n---\n\n${VERIFY_NOTE}`;
}

// 録画のコマに、押した位置の印（赤い輪）を描く（BGRA を直接書き換える）
function drawMarker(frame, cx, cy, radius = 14) {
  const { width, height, data } = frame;
  const r2o = (radius + 2) * (radius + 2);
  const r2i = (radius - 2) * (radius - 2);
  for (let y = Math.max(0, cy - radius - 2); y <= Math.min(height - 1, cy + radius + 2); y++) {
    for (let x = Math.max(0, cx - radius - 2); x <= Math.min(width - 1, cx + radius + 2); x++) {
      const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      const o = (y * width + x) * 4;
      if (d <= r2o && d >= r2i) {
        data[o] = 40;
        data[o + 1] = 40;
        data[o + 2] = 235;
      } else if (d <= 9) {
        data[o] = 40;
        data[o + 1] = 40;
        data[o + 2] = 235;
      }
    }
  }
  return frame;
}

const clip = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// 部品の指定（ref・selector・text）を、ログに出す短い文字にする
function targetText(a) {
  if (a.ref) return `#${a.ref}`;
  if (a.selector) return clip(a.selector, 80);
  if (a.text) return `"${clip(a.text, 60)}"`;
  return '';
}

function queryOf(a) {
  if (a.ref) return { ref: String(a.ref) };
  if (a.selector) return { selector: String(a.selector) };
  if (a.text) return { text: String(a.text) };
  return null;
}

// エージェントに返す、ページの短いまとめ
function snapshotText(s, errors) {
  const lines = [`URL: ${s.url || ''}`, `Title: ${s.title || ''}`];
  if (errors && errors.length) lines.push('', 'Page errors:', ...errors.slice(-10).map((e) => `- ${clip(e, 300)}`));
  lines.push('', 'Interactive elements (use ref with browser_click / browser_type):');
  for (const it of s.items || []) {
    const extra = [it.type && it.type !== it.tag ? it.type : '', it.value ? `value="${clip(it.value, 40)}"` : '', it.state].filter(Boolean).join(' ');
    lines.push(`[${it.ref}] ${it.tag}${extra ? ` (${extra})` : ''} ${it.text ? `"${clip(it.text, 80)}"` : ''}`.trim());
  }
  if (!(s.items || []).length) lines.push('(none)');
  lines.push('', 'Visible text:', String(s.text || '').slice(0, 3000));
  return lines.join('\n');
}

const shortId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

class AgentVerify {
  /**
   * @param {{ agents: any, store: any, dir: string, openBrowser: (o: { isAllowedUrl: (url: string) => boolean }) => any, encode?: (frames: any[]) => Buffer, waitMs?: number, idleMs?: number, waitServer?: Function }} p
   */
  constructor({ agents, store, dir, openBrowser, encode = encodeGif, waitMs = WAIT_SERVER_MS, idleMs = IDLE_MS, waitServer = waitForServer }) {
    this.agents = agents;
    this.store = store;
    this.dir = dir;
    this.openBrowser = openBrowser;
    this.encode = encode;
    this.waitMs = waitMs;
    this.idleMs = idleMs;
    this.waitServer = waitServer;
    this.sessions = new Map(); // cardId → 録画中の動作確認
    this.locks = new Map(); // cardId → 前の操作（1つのタスクの操作は順番に）
    this.started = false;
    this.known = new Set(); // 録画のあるタスク（消されたら録画を片付ける）
  }

  enabled(repoPath) {
    return !!repoPath && this.store.repoSettings(repoPath).agentVerify === true;
  }

  // ---------- MCP からの操作 ----------

  /**
   * @returns {Promise<{ text: string, image?: string }>} image は PNG の base64
   */
  handle(cardId, action, args = {}) {
    const prev = this.locks.get(cardId) || Promise.resolve();
    const job = prev.catch(() => {}).then(() => this.handleNow(cardId, String(action || ''), args && typeof args === 'object' ? args : {}));
    this.locks.set(cardId, job);
    job.finally(() => {
      if (this.locks.get(cardId) === job) this.locks.delete(cardId);
    }).catch(() => {});
    return job;
  }

  async handleNow(cardId, action, a) {
    const c = this.store.card(cardId);
    if (!c) throw new Error(tr('タスクが見つかりません'));
    if (!ACTIONS.includes(action)) throw new Error(`unknown action: ${action}`);
    if (!this.enabled(c.repoPath)) throw new Error(tr('このプロジェクトでは、画面での動作確認が OFF になっています（設定の「スクリプト」で ON にできます）'));
    if (!c.worktreePath || !fs.existsSync(c.worktreePath)) throw new Error(tr('worktree がありません'));
    let s = this.sessions.get(cardId);
    if (action === 'finish') {
      if (!s) throw new Error(tr('まだ録画していません。先に browser_open でページを開いてください'));
      return this.finish(cardId, { passed: a.passed !== false && a.passed !== 'false', summary: a.summary });
    }
    if (!s) {
      if (action !== 'open') throw new Error(tr('先に browser_open でページを開いてください'));
      s = await this.begin(c);
    }
    this.touch(cardId);
    const step = { at: Date.now(), action, detail: '', ok: true, error: '' };
    try {
      const out = await this[`do_${action}`](c, s, a, step);
      this.addStep(s, step);
      return out;
    } catch (err) {
      step.ok = false;
      step.error = clip((err && err.message) || String(err), 300);
      this.addStep(s, step);
      throw err;
    } finally {
      try {
        s.lastUrl = s.browser.url() || s.lastUrl;
      } catch {
        /* ページが閉じている */
      }
      this.publish(c, s);
    }
  }

  async begin(c) {
    await this.agents.ensureDevPort(c);
    if (!c.devPort) throw new Error(tr('タスクのポートに空きがありません'));
    const lo = c.devPort;
    const hi = c.devPort + (c.devPortCount || PORT_COUNT);
    const isAllowedUrl = (url) => {
      try {
        const u = new URL(url);
        const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
        return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && port >= lo && port < hi;
      } catch {
        return false;
      }
    };
    const browser = await this.openBrowser({ isAllowedUrl });
    const s = { id: shortId(), browser, frames: [], steps: [], startedAt: Date.now(), idle: null, dropped: 0, isAllowedUrl, lastUrl: '' };
    this.sessions.set(c.id, s);
    this.agents.log(c, 'system', tr('エージェントが内蔵ブラウザで動作確認を始めました（操作を録画します）'));
    return s;
  }

  touch(cardId) {
    const s = this.sessions.get(cardId);
    if (!s) return;
    clearTimeout(s.idle);
    s.idle = setTimeout(() => this.close(cardId, tr('しばらく操作がなかったので、録画を閉じました')).catch(() => {}), this.idleMs);
    if (s.idle.unref) s.idle.unref();
  }

  addStep(s, step) {
    if (s.steps.length < MAX_STEPS) s.steps.push(step);
  }

  async shot(s, { mark = null, delay = STEP_DELAY } = {}) {
    if (s.frames.length >= MAX_FRAMES) {
      s.dropped++;
      return;
    }
    const f = await s.browser.frame();
    if (mark) drawMarker(f, Math.round(mark.x * (f.scale || 1)), Math.round(mark.y * (f.scale || 1)), Math.max(8, Math.round(14 * (f.scale || 1) * 1.6)));
    s.frames.push({ width: f.width, height: f.height, data: f.data, delay });
  }

  // 開発サーバーが応えなければ、実行スクリプトで立ち上げて待つ
  async ensureServer(c, port) {
    if (await this.waitServer(port, { timeoutMs: 1500, intervalMs: 500 })) return;
    const runScript = cleanScript(this.store.repoSettings(c.repoPath).runScript);
    const running = this.agents.scriptRuns && this.agents.scriptRuns.get(c.id);
    if (running && running.running) {
      if (running.kind !== 'run') throw new Error(tr('ほかのスクリプトが動いています。終わってからもう一度開いてください'));
    } else {
      if (!runScript) throw new Error(tr('開発サーバー（ポート {port}）が応えません。実行スクリプトを設定するか、PORT（{port}）で開発サーバーを立ち上げてから開いてください', { port }));
      this.agents.log(c, 'system', tr('動作確認のため、実行スクリプトで開発サーバーを立ち上げます'));
      await this.agents.startScriptNow(c.id, 'run');
    }
    const up = await this.waitServer(port, { timeoutMs: this.waitMs });
    if (!up) {
      const run = this.agents.scriptRuns && this.agents.scriptRuns.get(c.id);
      throw new Error(tr('開発サーバー（ポート {port}）が応えませんでした。実行スクリプトが PORT（WORKTREE_KANBAN_PORT）のポートで待つようにしてください。\n{output}', { port, output: String((run && run.output) || '').slice(-1500).trim() }));
    }
  }

  urlOf(c, a) {
    const raw = String(a.url || a.path || '/').trim();
    let url;
    if (/^https?:\/\//i.test(raw)) url = raw;
    else url = `http://localhost:${c.devPort}${raw.startsWith('/') ? '' : '/'}${raw}`;
    return url;
  }

  async do_open(c, s, a, step) {
    const url = this.urlOf(c, a);
    if (!s.isAllowedUrl(url)) throw new Error(tr('開けるのは、このタスクの開発サーバー（localhost:{from}〜{to}）だけです', { from: c.devPort, to: c.devPort + (c.devPortCount || PORT_COUNT) - 1 }));
    const port = Number(new URL(url).port || 80);
    await this.ensureServer(c, port);
    step.detail = clip(url.replace(/^https?:\/\/[^/]+/, '') || '/', 200);
    const err = await s.browser.goto(url);
    if (err) throw new Error(tr('ページを開けませんでした（{reason}）', { reason: err }));
    await this.shot(s);
    return this.result(s, a.screenshot !== false);
  }

  async locate(s, a, forInput) {
    const q = queryOf(a);
    if (!q) throw new Error(tr('部品を ref・text・selector のどれかで指定してください'));
    const at = await s.browser.locate(q, { forInput });
    if (!at) throw new Error(tr('部品が見つかりませんでした: {target}（browser_snapshot で ref を確かめてください）', { target: targetText(a) }));
    return { q, at };
  }

  async do_click(c, s, a, step) {
    const { at } = await this.locate(s, a, false);
    step.detail = clip(at.label ? `${targetText(a)} → ${at.tag} "${at.label}"` : `${targetText(a)} → ${at.tag}`, 200);
    await this.shot(s, { mark: at, delay: MARK_DELAY });
    await s.browser.click(at);
    await this.shot(s);
    return this.result(s, !!a.screenshot);
  }

  async do_type(c, s, a, step) {
    if (a.value === undefined && a.input === undefined) throw new Error(tr('入れる文字（value）を指定してください'));
    const value = String(a.value !== undefined ? a.value : a.input);
    const { q, at } = await this.locate(s, a, true);
    // パスワードの欄に入れた文字は、ログ・録画の手順に残さない
    step.detail = clip(`${targetText(a)} ← ${at.secret ? '••••' : `"${clip(value, 60)}"`}${a.submit ? ' + Enter' : ''}`, 200);
    await this.shot(s, { mark: at, delay: MARK_DELAY });
    await s.browser.type(q, at, value, { submit: !!a.submit });
    await this.shot(s);
    return this.result(s, !!a.screenshot);
  }

  async do_press(c, s, a, step) {
    const key = String(a.key || '').trim();
    if (!key) throw new Error(tr('押すキー（key）を指定してください'));
    step.detail = clip(key, 40);
    await s.browser.press(key);
    await this.shot(s);
    return this.result(s, !!a.screenshot);
  }

  async do_scroll(c, s, a, step) {
    const dy = Math.max(-5000, Math.min(5000, Number(a.dy !== undefined ? a.dy : a.amount !== undefined ? a.amount : 600) || 0));
    step.detail = String(dy);
    await s.browser.scroll(dy);
    await this.shot(s);
    return this.result(s, !!a.screenshot);
  }

  async do_wait(c, s, a, step) {
    const text = String(a.text || '').trim();
    const ms = Math.max(0, Math.min(30000, Number(a.timeout_ms || a.ms || 0) || 0));
    if (!text) {
      step.detail = `${ms || 1000}ms`;
      await new Promise((r) => setTimeout(r, ms || 1000));
      await this.shot(s);
      return this.result(s, !!a.screenshot);
    }
    step.detail = `"${clip(text, 60)}"`;
    const ok = await s.browser.waitForText(text, ms || 10000);
    await this.shot(s);
    if (!ok) throw new Error(tr('「{text}」が画面に出ませんでした', { text: clip(text, 60) }));
    return this.result(s, !!a.screenshot);
  }

  async do_snapshot(c, s, a, step) {
    step.detail = clip(s.browser.url().replace(/^https?:\/\/[^/]+/, ''), 200);
    return this.result(s, a.screenshot !== false, { full: true });
  }

  // エージェントに返す結果（ページのまとめと、必要ならスクリーンショット）
  async result(s, withImage, { full = false } = {}) {
    const snap = (await s.browser.snapshot().catch(() => null)) || { url: s.browser.url(), title: '', text: '', items: [] };
    const errors = s.browser.takeErrors();
    let text;
    if (full) text = snapshotText(snap, errors);
    else {
      const lines = [`URL: ${snap.url || ''}`, `Title: ${snap.title || ''}`];
      if (errors.length) lines.push('', 'Page errors:', ...errors.slice(-10).map((e) => `- ${clip(e, 300)}`));
      lines.push('', 'Visible text (first part):', String(snap.text || '').slice(0, 800), '', 'Use browser_snapshot to see the elements (refs) and a screenshot.');
      text = lines.join('\n');
    }
    if (s.frames.length >= MAX_FRAMES) text += `\n\n(The recording is full: ${MAX_FRAMES} frames. Call browser_finish soon.)`;
    const out = { text };
    if (withImage) {
      const png = await s.browser.png().catch(() => null);
      if (png) out.image = png.toString('base64');
    }
    return out;
  }

  // ---------- 録画を残す ----------

  async finish(cardId, { passed = true, summary = '' } = {}) {
    const s = this.sessions.get(cardId);
    if (!s) throw new Error(tr('まだ録画していません。先に browser_open でページを開いてください'));
    const run = await this.save(cardId, s, { result: passed ? 'pass' : 'fail', summary });
    return { text: run && run.file ? `Saved the recording (${run.frames} frames) to the task card. Result: ${run.result}.` : 'Closed the browser. Nothing was recorded.' };
  }

  // 録画を閉じる（エージェントが finish を呼ばずに終わったとき・しばらく操作がなかったとき）
  async close(cardId, reason) {
    const s = this.sessions.get(cardId);
    if (!s) return null;
    const c = this.store.card(cardId);
    if (c && reason) this.agents.log(c, 'system', reason);
    return this.save(cardId, s, { result: 'unfinished', summary: '' });
  }

  async save(cardId, s, { result, summary }) {
    this.sessions.delete(cardId);
    clearTimeout(s.idle);
    // 最後の画面を長めに見せる
    try {
      if (s.frames.length && s.frames.length < MAX_FRAMES) await this.shot(s, { delay: LAST_DELAY });
      else if (s.frames.length) s.frames[s.frames.length - 1].delay = LAST_DELAY;
    } catch {
      /* ページが閉じていれば撮らない */
    }
    try {
      s.browser.destroy();
    } catch {
      /* もう閉じている */
    }
    const c = this.store.card(cardId);
    if (!c) return null;
    const run = { id: s.id, startedAt: s.startedAt, endedAt: Date.now(), result, summary: clip(summary, 1000), url: s.lastUrl ? s.lastUrl.replace(/^https?:\/\/[^/]+/, '') : '', steps: s.steps, frames: s.frames.length, file: '', width: 0, height: 0, bytes: 0, dropped: s.dropped };
    if (s.frames.length) {
      try {
        const gif = this.encode(s.frames);
        const outDir = path.join(this.dir, 'cards', path.basename(c.id));
        fs.mkdirSync(outDir, { recursive: true });
        run.file = `${s.id}.gif`;
        fs.writeFileSync(path.join(outDir, run.file), gif);
        run.width = s.frames[0].width;
        run.height = s.frames[0].height;
        run.bytes = gif.length;
      } catch (err) {
        run.error = clip((err && err.message) || String(err), 300);
      }
    }
    s.frames = [];
    const prev = (c.agentVerify && c.agentVerify.runs) || [];
    const runs = [...prev, run];
    for (const old of runs.splice(0, Math.max(0, runs.length - MAX_RUNS))) this.removeFile(c.id, old.file);
    c.agentVerify = { active: false, runs };
    this.agents.log(c, result === 'fail' ? 'error' : 'system', summaryText(run));
    this.agents.changed(c);
    return run;
  }

  publish(c, s) {
    const cc = this.store.card(c.id);
    if (!cc) return;
    const runs = (cc.agentVerify && cc.agentVerify.runs) || [];
    cc.agentVerify = { active: true, runs, current: { startedAt: s.startedAt, steps: s.steps.length, frames: s.frames.length, url: clip(s.browser.url().replace(/^https?:\/\/[^/]+/, ''), 200) } };
    this.agents.changed(cc);
  }

  removeFile(cardId, file) {
    if (!file) return;
    fs.rmSync(path.join(this.dir, 'cards', path.basename(String(cardId)), path.basename(file)), { force: true });
  }

  // ---------- カードの変化を見る ----------

  // AgentManager の changed のたびに呼ぶ。エージェントが止まったのに開いたままの録画を閉じる・消したタスクの録画を片付ける
  onChanged() {
    if (!this.started) {
      this.started = true;
      // アプリを閉じて途中で止まった録画は、録画中の印を消す
      for (const c of this.store.cards) if (c.agentVerify && c.agentVerify.active) c.agentVerify = { active: false, runs: c.agentVerify.runs || [] };
      let ids = [];
      try {
        ids = fs.readdirSync(path.join(this.dir, 'cards'));
      } catch {
        /* まだ無い */
      }
      for (const id of ids) if (!this.store.card(id)) this.forget(id);
    }
    // 消したタスクの録画を片付ける
    for (const c of this.store.cards) if (c.agentVerify) this.known.add(c.id);
    for (const id of [...this.known]) {
      if (this.store.card(id) || this.sessions.has(id)) continue;
      this.known.delete(id);
      this.forget(id);
    }
    for (const id of [...this.sessions.keys()]) {
      const c = this.store.card(id);
      if (!c) {
        const s = this.sessions.get(id);
        this.sessions.delete(id);
        clearTimeout(s.idle);
        try {
          s.browser.destroy();
        } catch {
          /* もう閉じている */
        }
        this.forget(id);
        continue;
      }
      if (c.status !== 'running' && !this.locks.has(id)) this.close(id, tr('エージェントが browser_finish を呼ばずに止まったので、録画を閉じました')).catch(() => {});
    }
  }

  // 画面に出す結果（GIF は data URL にして渡す。遠隔の操作側にも同じものを送れるように）
  images(id) {
    const c = this.store.card(id);
    if (!c) throw new Error(tr('タスクが見つかりません'));
    const v = c.agentVerify || { runs: [] };
    const outDir = path.join(this.dir, 'cards', path.basename(c.id));
    const url = (f) => {
      if (!f) return '';
      try {
        return `data:image/gif;base64,${fs.readFileSync(path.join(outDir, path.basename(f))).toString('base64')}`;
      } catch {
        return '';
      }
    };
    return { ...v, runs: (v.runs || []).map((r) => ({ ...r, gif: url(r.file) })) };
  }

  // GIF のファイルの場所（GIF での振り返りなど、ほかの機能から使う）
  filePath(id, runId) {
    const c = this.store.card(id);
    const r = c && c.agentVerify && (c.agentVerify.runs || []).find((x) => x.id === runId);
    return r && r.file ? path.join(this.dir, 'cards', path.basename(c.id), path.basename(r.file)) : '';
  }

  // タスクを消したときに、録画を片付ける
  forget(id) {
    fs.rmSync(path.join(this.dir, 'cards', path.basename(String(id))), { recursive: true, force: true });
  }

  closeAll() {
    for (const [id, s] of this.sessions) {
      clearTimeout(s.idle);
      try {
        s.browser.destroy();
      } catch {
        /* もう閉じている */
      }
      this.sessions.delete(id);
    }
  }
}

// ログとエージェントに渡す、結果のまとめ
function summaryText(run) {
  const head = run.result === 'pass' ? tr('動作確認: 確かめられました') : run.result === 'fail' ? tr('動作確認: 問題がありました') : tr('動作確認: 途中で終わりました');
  const lines = [head];
  if (run.summary) lines.push(run.summary);
  const failed = (run.steps || []).filter((x) => !x.ok).length;
  lines.push(tr('操作 {n} 回（うち失敗 {f} 回）・録画 {frames} コマ', { n: (run.steps || []).length, f: failed, frames: run.frames }));
  return lines.join('\n');
}

module.exports = { AgentVerify, ACTIONS, TOOL_NAMES, VERIFY_NOTE, withVerifyNote, drawMarker, snapshotText, summaryText, targetText, MAX_FRAMES, MAX_RUNS };
