/* global api, icon, agentIcon, NOTIF_ICON, Budget, Later, AppView, tr, I18n, CycleView, CycleModel, TerminalView, BrowserView, BoardColumns, ColumnsEditor */
// 言語の土台（i18n.js）が先に tr を置く。まだ無いときは原文のまま返す
if (typeof tr !== 'function') {
  var tr = (key, vars) => (vars ? String(key ?? '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key);
}
if (typeof I18n === 'undefined') {
  var I18n = { locale: () => undefined, tr: (key, vars) => tr(key, vars) };
}

// ボードの列とレーン（プロジェクトごと。リポジトリの .worktree-kanban/board.json。なければ今までの4つの列）
// AI の改善の提案（まだ選んでいないもの）があれば、左端に「提案」の列を足す
function boardConfig() {
  const bc = state.board && state.board.boardColumns;
  return BoardColumns.withProposals((bc && bc.config) || BoardColumns.defaultConfig(), (state.board && state.board.cards) || []);
}
// 改善タスクの提案（src/improve.js）: どの手がかりから出た提案か
function proposalSourceLabel(source) {
  return { todo: tr('TODO / FIXME'), lint: tr('lint の警告'), deps: tr('古い依存'), flaky: tr('不安定なテスト'), coverage: tr('カバレッジ') }[source] || tr('その他');
}
const isProposal = (c) => BoardColumns.isProposal(c);
// カードの「AI の提案」のしるし。タスクにしたあとも残す（AI が出したタスクだと分かるように）
function proposalChipHtml(c) {
  if (!c || !c.proposal) return '';
  const p = c.proposal;
  const by = p.by ? agentShort(p.by) : 'AI';
  const title = tr('{by} が「{source}」から提案したタスクです', { by, source: proposalSourceLabel(p.source) }) + (p.reason ? `\n${p.reason}` : '');
  return `<div class="card-skill-row"><span class="proposal-chip${isProposal(c) ? ' pending' : ''}" title="${esc(title)}">${icon('zap')}${esc(tr('AI の提案'))}<span class="proposal-src">${esc(proposalSourceLabel(p.source))}</span></span></div>`;
}
// まだ選んでいない提案のカード: 理由と「タスクにする」「見送る」
function proposalActionsHtml(c) {
  if (!isProposal(c)) return '';
  return `${c.proposal.reason ? `<div class="card-msg proposal-reason">${esc(c.proposal.reason)}</div>` : ''}
    <div class="int-quick proposal-actions">
      <button class="btn small primary" data-proposal-accept="${esc(c.id)}" title="${esc(tr('Todo のタスクにします。開始は、いつものように「開始」を押してから'))}">${icon('check')}${esc(tr('タスクにする'))}</button>
      <button class="btn small ghost" data-proposal-dismiss="${esc(c.id)}" title="${esc(tr('この提案を消します。同じ提案はもう出しません'))}">${esc(tr('見送る'))}</button>
    </div>`;
}
function acceptProposal(id) {
  return runBusy(tr('タスクにしています…'), () => api.acceptProposal(id), tr('Todo のタスクにしました'));
}
function dismissProposal(id) {
  return runBusy(tr('見送っています…'), () => api.dismissProposal(id), tr('提案を見送りました'));
}
// 画面に出す列（key・label はスイムレーンの表示と共通の形）
function boardColumns() {
  return boardConfig().columns.map((c) => ({ key: c.id, label: esc(c.name), stage: c.stage, lanes: c.lanes, description: c.description }));
}
// タスクに紐づかない会話（worktree を作らず、リポジトリのフォルダでそのまま話す）はボードのレーンには出さず、
// 「会話」ボタンから一覧を開き、選んだ会話はモーダルで表示する
const STATUS_LABEL = { todo: tr('未着手'), queued: tr('待機中'), running: tr('実行中'), review: tr('レビュー待ち'), failed: tr('エラー'), done: tr('マージ済み') };
const CHAT_STATUS_LABEL = { todo: tr('未開始'), queued: tr('待機中'), running: tr('返答中'), review: tr('返事済み'), failed: tr('エラー'), done: tr('終了') };
const isChat = (c) => !!c && c.kind === 'chat';
// git で管理していないフォルダのタスク（worktree・差分・マージ・PR はない）
const isNoGit = (c) => !!c && !!c.noGit;
// git で管理していないフォルダのタスクを「完了にする」ボタンを出すか（レビュー待ち・失敗で、質問や仕様の確認を待っていないとき）
const canCompleteNoGit = (c) =>
  isNoGit(c) && !isChat(c) && (c.status === 'review' || c.status === 'failed') && !c.afterDone && !isInterrupted(c) && !isSpecPending(c) && !c.awaitingReply && !(c.questions || []).length;
const COMPLETE_TITLE = tr('git で管理していないフォルダなので、マージや PR はありません。フォルダの中身を確かめてから完了にします');
// 「完了にする」: 確かめてから完了にする（詳細の上・ボードのカード・チャットとログの最後のどこから押しても同じ）
async function completeNoGit(c) {
  if (!c) return;
  if (!isNoGit(c)) return completeWithoutMerge(c);
  if (!confirm(tr('「{title}」を完了にしますか？\nフォルダの中身はそのまま残ります（git で管理していないので、マージや PR はありません）。', { title: (c.title) }))) return;
  await runBusy(tr('完了にしています…'), () => api.complete(c.id), tr('完了にしました'));
}
// git のリポジトリのタスクで、マージや PR の作成の代わりに「完了にする」を出すか（差分がなかったときなど）
const canCompleteWithoutMerge = (c) =>
  !!c && !isChat(c) && !isNoGit(c) && (c.status === 'review' || c.status === 'failed') && !!c.worktreePath && !c.conflict && !c.afterDone && !isSubtaskChild(c) && !subtasksBlockMerge(c) && !(c.relay && c.relay.waiting);
const COMPLETE_GIT_TITLE = tr('マージや PR を作らずに完了にします。変更がなければ worktree とブランチを片付けます。変更があれば、worktree とブランチは残します');
// git のリポジトリのタスクを、マージや PR を作らずに完了にする
async function completeWithoutMerge(c) {
  if (!confirm(tr('「{title}」を、マージや PR を作らずに完了にしますか？\n・変更がなければ、worktree とブランチ {branch} を片付けます。\n・変更があれば、マージはせずに worktree とブランチを残します（「レビュー」の列へ戻すと続けられます）。', { title: c.title, branch: c.branch || '' }))) return;
  const r = await runBusy(tr('完了にしています…'), () => api.complete(c.id));
  if (r) toast(r.cleaned ? tr('変更がなかったので、worktree とブランチを片付けて完了にしました') : tr('完了にしました（worktree とブランチは残しています）'), 'ok');
}
const LOG_LABEL = { question: tr('質問'), user: tr('あなた'), text: 'Claude', tool: tr('ツール'), tool_result: tr('結果'), tool_error: tr('結果(エラー)'), system: tr('システム'), result: tr('完了'), error: tr('エラー'), stderr: 'stderr', permission: tr('承認') };
const PERMISSION_MODES = [
  ['default', tr('毎回確認する（すべての操作をカードで承認）')],
  ['acceptEdits', tr('ファイル編集は自動で許可、コマンドなどは確認する（おすすめ）')],
  ['plan', tr('計画だけ立てる（ファイルは変更しない）')],
  ['bypassPermissions', tr('すべて自動で許可する（注意）')],
];

// エージェント（Claude Code / Codex CLI / Antigravity CLI / Gemini CLI / Cursor CLI / OpenCode / Copilot CLI / Amp / Pi / Droid）と、オーケストレーション（Pipeline・競争）
const AGENTS = [
  ['claude', 'Claude Code', 'Claude'],
  ['codex', 'Codex CLI', 'Codex'],
  ['antigravity', 'Antigravity CLI', 'Antigravity'],
  ['gemini', 'Gemini CLI', 'Gemini'],
  ['cursor', 'Cursor CLI', 'Cursor'],
  ['opencode', 'OpenCode', 'OpenCode'],
  ['copilot', 'Copilot CLI', 'Copilot'],
  ['amp', 'Amp', 'Amp'],
  ['pi', 'Pi', 'Pi'],
  ['droid', 'Droid', 'Droid'],
];
// 設定で「使う」にチェックを付けたエージェント（1つもなければ Claude Code）
function enabledAgents(s = state.board.settings || {}) {
  const on = Array.isArray(s.enabledAgents) ? s.enabledAgents : ['claude'];
  const list = AGENTS.map((x) => x[0]).filter((a) => on.includes(a));
  return list.length ? list : ['claude'];
}
const agentLabel = (a) => (AGENTS.find((x) => x[0] === a) || AGENTS[0])[1];
const agentShort = (a) => (AGENTS.find((x) => x[0] === a) || AGENTS[0])[2];
const agentOf = (c) => (c && AGENTS.some((x) => x[0] === c.agent) ? c.agent : 'claude');

// ---------------- カスタムエージェント（プロジェクトごと） ----------------
// 元にする CLI・モデルに、プロフィール（名前・アイコンと色・説明・振る舞いの指示）を持たせたもの。選ぶときの値は「custom:<ID>」
const CUSTOM_PREFIX = 'custom:';
const isCustomRef = (v) => typeof v === 'string' && v.startsWith(CUSTOM_PREFIX);
function customAgents(s = state.board.settings || {}) {
  return Array.isArray(s.customAgents) ? s.customAgents : [];
}
function findCustomAgent(ref, list = customAgents()) {
  const id = isCustomRef(ref) ? ref.slice(CUSTOM_PREFIX.length) : String(ref || '');
  return list.find((x) => x && x.id === id) || null;
}
// 新しいタスク・会話で最初から選んでおくエージェント（プロジェクトごと。「custom:<ID>」ならカスタムエージェント）。
// 消えた・元の CLI を使わない設定なら、使うエージェントの先頭
function defaultAgentRef(s = state.board.settings || {}) {
  const list = enabledAgents(s);
  if (isCustomRef(s.defaultAgent)) {
    const ca = findCustomAgent(s.defaultAgent, customAgents(s));
    return ca && list.includes(ca.agent) ? s.defaultAgent : list[0];
  }
  return list.includes(s.defaultAgent) ? s.defaultAgent : list[0];
}
// その CLI（カスタムエージェントなら元にするエージェント）。競争の比較など、アプリが頼む作業に使う
function defaultAgent(s = state.board.settings || {}) {
  const ref = defaultAgentRef(s);
  return isCustomRef(ref) ? findCustomAgent(ref, customAgents(s)).agent : ref;
}
// プロフィールのアイコン（絵文字がなければ、元の CLI のアイコン）。色の丸の中に出す
function personaIcon(p, agent) {
  if (!p) return agentIcon(agent);
  const color = /^#[0-9a-fA-F]{6}$/.test(p.color || '') ? p.color : '#6366f1';
  return `<span class="persona-ic" style="--pc:${color}">${p.icon ? esc(p.icon) : esc(String(p.name || '?').slice(0, 1))}</span>`;
}
// 担当の呼び名（カスタムエージェントなら「名前（CLI）」）
function whoLabel(agent, p) {
  return p && p.name ? tr('{name}（{cli}）', { name: p.name, cli: agentShort(agent) }) : agentLabel(agent);
}
function whoShort(agent, p) {
  return p && p.name ? p.name : agentShort(agent);
}
// 複数の表示を言語の区切りでつなぐ。1件なら区切りは出さない。空なら空文字
function joinMid(parts) {
  if (!parts || !parts.length) return '';
  return parts.slice(1).reduce((a, b) => tr('{a}・{b}', { a, b }), parts[0]);
}
// 名前をかぎ括弧で囲んでつなぐ。HTML へ入れる名前は、呼び出し側で esc してから渡す
function quoteNames(names) {
  return joinMid((names || []).map((name) => tr('「{name}」', { name })));
}
// Pipelineの工程のノードの、動かすエージェント・プロフィール（カスタムエージェントの工程は、今の設定のものを引く）
function stepWho(n, list = customAgents()) {
  if (n && n.custom) {
    const ca = findCustomAgent(n.custom, list);
    if (ca) return { agent: ca.agent, persona: ca, model: ca.model || '' };
    return { agent: n.agent || 'claude', persona: null, model: '', missing: true };
  }
  return { agent: (n && n.agent) || 'claude', persona: (n && n.persona) || null, model: (n && n.model) || '' };
}

// ---------------- Pipeline（プロジェクトごとに複数） ----------------
// 設定の relayFlows: [{ id, name, flow }]、relayFlowId: 既定の Pipeline。タスクを作るときの値は「relay:<ID>」（「relay」だけなら既定の Pipeline）
const RELAY_PREFIX = 'relay:';
const isRelayRef = (v) => v === 'relay' || (typeof v === 'string' && v.startsWith(RELAY_PREFIX));
function pipelines(s = state.board.settings || {}) {
  if (Array.isArray(s.relayFlows) && s.relayFlows.length) return s.relayFlows;
  return s.relayFlow ? [{ id: 'default', name: 'Pipeline', flow: s.relayFlow }] : [];
}
function defaultPipeline(s = state.board.settings || {}) {
  const list = pipelines(s);
  return list.find((p) => p.id === s.relayFlowId) || list[0] || null;
}
function pipelineOfRef(v, s = state.board.settings || {}) {
  if (v === 'relay') return defaultPipeline(s);
  return isRelayRef(v) ? pipelines(s).find((p) => p.id === v.slice(RELAY_PREFIX.length)) || null : null;
}

// ---------------- 競争（プロジェクトごとに複数） ----------------
// 設定の competes: [{ id, name, agents, customAgents }]。タスクを作るときの値は「compete:<ID>」（「compete」だけなら一覧の先頭）
const COMPETE_PREFIX = 'compete:';
const isCompeteRef = (v) => v === 'compete' || (typeof v === 'string' && v.startsWith(COMPETE_PREFIX));
function competes(s = state.board.settings || {}) {
  return Array.isArray(s.competes) ? s.competes : [];
}
function competeOfRef(v, s = state.board.settings || {}) {
  if (v === 'compete') return competes(s)[0] || null;
  return isCompeteRef(v) ? competes(s).find((x) => x.id === v.slice(COMPETE_PREFIX.length)) || null : null;
}
// 新しいタスクで最初から選んでおくもの（1つのエージェント・カスタムエージェントのほかに、Pipeline・競争も選べる）。
// 消えたものなら、1つのエージェント（defaultAgentRef）
function defaultTaskRef(s = state.board.settings || {}) {
  const d = s.defaultAgent;
  if (typeof d === 'string' && d.startsWith(RELAY_PREFIX) && pipelineOfRef(d, s)) return d;
  if (typeof d === 'string' && d.startsWith(COMPETE_PREFIX) && competeOfRef(d, s)) return d;
  return defaultAgentRef(s);
}

const state = { board: { settings: {}, cards: [] }, repoOpenMode: 'replace', selected: null, tab: 'chat', logs: new Map(), logsVersion: new Map(), logsLoading: new Map(), headSig: '', relayOpen: new Set(), chartZoom: null, view: AppView.loadView(localStorage) };
const $ = (id) => document.getElementById(id);
// タスクの詳細を別のウィンドウで開いたとき（index.html?popout=<ID>。renderer/popout.js）: ボードを出さず、そのタスクの詳細だけを出す
const POPOUT_ID = Popout.parsePopout(location.search);
// メインのウィンドウ: 別ウィンドウで出しているタスクの ID（ボードでそのカードを押したら、そのウィンドウを前に出す）
const poppedOut = new Set();
const isPoppedOut = (id) => !POPOUT_ID && poppedOut.has(id);
state.popoutId = POPOUT_ID; // select からも見る
state.poppedOut = POPOUT_ID ? null : poppedOut;
if (POPOUT_ID) {
  document.body.classList.add('popout');
  state.view = 'kanban'; // 保存はしない（メインのウィンドウの画面の選択を変えない）
  // 別ウィンドウには、ほかのリポジトリのタブのタスクも popoutCards で届く。カードとして扱えるよう cards に足す
  let board = state.board;
  Object.defineProperty(state, 'board', {
    get: () => board,
    set: (b) => {
      board = Popout.mergePopoutCards(b);
    },
  });
}
// index.html の data-icon="名前" の場所に、モノクロの SVG アイコンを入れる（icons.js）
for (const el of document.querySelectorAll('[data-icon]')) el.outerHTML = icon(el.dataset.icon, el.className);

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// カードや通知の短い文章では、Markdown の記号（見出し・太字・コード・表・リスト）を外して、ふつうの文章にする
function plainText(md) {
  return String(md ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\|?\s*:?-{3,}/.test(l)) // 表の区切り行
    .map((l) =>
      l
        .replace(/^#{1,6}\s+/, '')
        .replace(/^[-*+]\s+(.*)$/, (_, text) => tr('・{text}', { text }))
        .replace(/^\d+\.\s+/, '')
        .replace(/^>\s?/, '')
        .replace(/^\||\|$/g, '')
        .replace(/\s*\|\s*/g, ' / '),
    )
    .join(' ')
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, '$1$2')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
function card(id) {
  return state.board.cards.find((c) => c.id === id);
}
function elapsed(since) {
  if (!since) return '';
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  if (s < 60) return tr('{s}秒', { s });
  if (s < 3600) return tr('{m}分{s}秒', { m: (Math.floor(s / 60)), s: (s % 60) });
  return tr('{h}時間{m}分', { h: (Math.floor(s / 3600)), m: (Math.floor((s % 3600) / 60)) });
}
// 「あとどれくらい」（renderer/progress-eta.js）: 残りの時間の見込みの言葉
function remainingText(ms) {
  if (ms == null) return tr('残りの時間を見積もり中');
  if (ms <= 0) return tr('まもなくレビュー待ち');
  const m = Math.round(ms / 60000);
  if (m < 1) return tr('あと1分未満');
  if (m < 60) return tr('あと約{m}分', { m });
  return tr('あと約{h}時間{m}分', { h: Math.floor(m / 60), m: m % 60 });
}
function etaOf(c) {
  return typeof ProgressEta === 'undefined' ? null : ProgressEta.estimate(c, card, Date.now());
}
// 「60%・あと約8分」。見積もれないときは null
function etaText(c) {
  const e = etaOf(c);
  return e ? tr('{pct}%・{v}', { pct: e.overall.pct, v: remainingText(e.overall.remainingMs) }) : null;
}
function toast(msg, kind = 'error') {
  const t = $('toast');
  t.textContent = msg;
  t.className = `toast ${kind}`;
  toast.shown = { kind, at: Date.now() };
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    Motion.fadeOut(t);
    t.classList.add('hidden');
  }, kind === 'error' ? 8000 : 3000);
}
async function run(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg, 'ok');
    return r;
  } catch (err) {
    toast(err.message);
    return undefined;
  }
}

// マージや push など時間のかかる操作のあいだ、画面全体にローディングを出す。
// 終わるまでほかの操作（二重クリック・ダイアログを閉じるなど）を受け付けない。
const busyState = { count: 0, msgs: [] };
function isBusy() {
  return busyState.count > 0;
}
async function withBusy(msg, fn) {
  busyState.count++;
  busyState.msgs.push(msg);
  $('busyMsg').textContent = msg;
  $('busy').classList.remove('hidden');
  document.activeElement?.blur?.();
  try {
    return await fn();
  } finally {
    busyState.count--;
    busyState.msgs.splice(busyState.msgs.lastIndexOf(msg), 1);
    if (busyState.count) $('busyMsg').textContent = busyState.msgs[busyState.msgs.length - 1];
    else $('busy').classList.add('hidden');
  }
}
// 処理中はキー入力も止める（Enter での二重送信などを防ぐ）
document.addEventListener(
  'keydown',
  (e) => {
    if (!isBusy()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  true,
);
// run() にローディング表示を付けたもの
function runBusy(msg, fn, okMsg) {
  return withBusy(msg, () => run(fn, okMsg));
}

// ---------------- ボード ----------------

function permissionBlock(c, compact) {
  const reqs = c.permissions || [];
  if (!reqs.length) return '';
  const list = compact ? reqs.slice(0, 1) : reqs;
  return list
    .map(
      (r) => tr('\n      <div class="perm" data-card="{id}" data-req="{id2}">\n        <div class="perm-title">{v}承認待ち: <b>{toolName}</b></div>\n        {v2}\n        {v3}\n        <div class="perm-actions">\n          <button class="btn small allow" data-decision="allow">許可</button>\n          <button class="btn small deny" data-decision="deny">拒否</button>\n          <button class="btn small ghost" data-decision="always" title="このタスクでは {toolName} を今後も自動で許可">常に許可</button>\n        </div>\n      </div>', { id: (c.id), id2: (r.id), v: (icon('alert')), toolName: (esc(r.toolName)), v2: (r.summary ? `<code class="perm-summary">${esc(r.summary)}</code>` : ''), v3: (compact ? '' : tr('<details><summary>入力の全文</summary><pre>{detail}</pre></details>\n          <input class="deny-reason" placeholder="拒否する理由（任意・{v} に伝わります）" />', { detail: (esc(r.detail)), v: (esc(agentShort(agentOf(c)))) })) }),
    )
    .join('') + (compact && reqs.length > 1 ? tr('<div class="perm-more">ほか {n} 件の承認待ち</div>', { n: (reqs.length - 1) }) : '');
}

// ---- エージェントからの質問 ----

// カードの状態を表すバッジ（質問・承認待ち・回答待ちを優先して出す）
function isInterrupted(c) {
  return !!c.interrupted && c.status !== 'running' && c.status !== 'queued';
}
// 内容が詰まっていないので、開発を始める前に仕様を詰めているところか
function isSpecPending(c) {
  return c.specState === 'pending' && (c.status === 'review' || c.status === 'failed');
}
// バッジの色の分け方。act: 自分の操作が要る / err: うまくいっていない。どちらも同じ色とアイコンで出す
const BADGE_TONE = { question: 'act', waiting: 'act', spec: 'act', awaiting: 'act', interrupted: 'act', conflict: 'err', failed: 'err' };
const TONE_ICON = { act: 'bell', err: 'alert' };
function badgeHtml(c) {
  const [cls, label] = badgeFor(c);
  const tone = BADGE_TONE[cls];
  return `<span class="badge b-${cls}${tone ? ` tone-${tone}` : ''}">${tone ? icon(TONE_ICON[tone]) : ''}${esc(label)}</span>`;
}
// カードを「自分の操作が要る」見た目にするか（仕様の確認中も、開いて答えるまで進まないので含める）
const needsYouLook = (c) => !!needsYou(c) || isSpecPending(c);
// 列の見出しの「自分の操作が要る」件数
function colAttnHtml(list) {
  const n = list.filter(needsYouLook).length;
  return n ? `<span class="col-attn" title="${tr('自分の操作が要るタスク')}">${icon('bell')}${n}</span>` : '';
}
function badgeFor(c) {
  if (isInterrupted(c)) return ['interrupted', tr('中断')];
  if ((c.questions || []).length) return ['question', tr('質問')];
  if ((c.permissions || []).length) return ['waiting', tr('承認待ち')];
  if (waitingBackground(c)) return ['running', tr('バックグラウンド待ち')];
  if (c.conflict && !c.conflict.resolving && c.status !== 'running' && c.status !== 'queued') return ['conflict', tr('コンフリクト')];
  if (isSpecPending(c)) return ['spec', tr('仕様の確認')];
  if (hasPlanPending(c)) return ['spec', tr('計画の確認')];
  if (c.prState === 'OPEN' && c.prChecks?.state === 'FAILURE' && (c.status === 'review' || c.status === 'failed')) return ['conflict', tr('CI 失敗')];
  if (c.prState === 'OPEN' && c.prReview?.items?.length && (c.status === 'review' || c.status === 'failed')) return ['awaiting', tr('レビューコメント')];
  if (hasSubtaskProposal(c)) return ['spec', tr('サブタスクの提案')];
  if (subtasksRunning(c) && (c.status === 'review' || c.status === 'failed')) return subNeedsYou(c) ? ['awaiting', tr('サブタスクが対応待ち')] : ['running', tr('サブタスク実行中')];
  if (c.subtaskOf && subtaskNeedsCheck(c)) return ['awaiting', tr('確認待ち')];
  if (c.relay && c.relay.waiting && c.status === 'review') return ['queued', tr('並列の枝を待機中')];
  if (c.awaitingReply && (c.status === 'review' || c.status === 'failed')) return ['awaiting', tr('回答待ち')];
  // マージも PR もせずに完了にしたタスクは「マージ済み」ではなく「完了」と出す
  if (c.status === 'done' && !isChat(c) && c.manualDone && !(c.mergedInto || []).length && !c.prUrl) return ['done', tr('完了')];
  return [c.status, (isChat(c) ? CHAT_STATUS_LABEL : STATUS_LABEL)[c.status]];
}
// PR の CI の結果のバッジ（結果がまだ来ていない・チェックがないときは出さない）
function ciBadgeHtml(c, s) {
  const ch = c.prState === 'OPEN' ? c.prChecks : null;
  if (!ch || ch.state === 'NONE') return '';
  if (ch.state === 'SUCCESS') return ` <span class="badge b-ci-ok">${tr('CI 成功')}</span>`;
  if (ch.state === 'PENDING') return ` <span class="badge b-ci-wait">${tr('CI 実行中')}</span>`;
  if (ch.state === 'ATTENTION') return ` <span class="badge b-ci-wait">${tr('CI 要確認')}</span>`;
  const fixing = c.ciFix && c.ciFix.running;
  const links = ch.failed.map((x) => (x.url ? `<a class="issue-chip" data-url="${esc(x.url)}">${esc(x.name)}</a>` : esc(x.name))).join(' ');
  const canFix = c.worktreePath && !c.conflict && (s === 'review' || s === 'failed');
  return ` <span class="badge b-conflict">${tr('CI 失敗')}</span>${fixing ? ` <span class="muted small">${tr('自動で修正中')}</span>` : ''}${!fixing && canFix ? ` <button class="btn small" data-act="ciFix">${tr('直してもらう')}</button>` : ''}<div class="ci-failed">${links}</div>`;
}
// テスト結果（src/test-results.js が c.testReport に載せたもの）: 通った / 落ちた / 新しく落ちた
function testSummary(c) {
  const rep = c.testReport;
  const parts = rep ? [['script', rep.script], ['ci', rep.ci]].filter(([, r]) => r) : [];
  if (!parts.length) return null;
  const out = { passed: 0, failed: 0, newFailed: 0, items: [] };
  for (const [source, r] of parts) {
    out.passed += r.passed || 0;
    out.failed += r.failed || 0;
    out.newFailed += (r.newFailed || []).length;
    const fresh = new Set(r.newFailed || []);
    for (const name of r.failedTests || []) out.items.push({ source, name, url: (r.urls && r.urls[name]) || null, isNew: fresh.has(name) });
  }
  return out;
}
function testsFixing(c) {
  return !!((c.testFix && c.testFix.running) || (c.ciFix && c.ciFix.running));
}
// 直させるボタンを出せるか（CI の分は PR が開いていて、CI が失敗しているときだけ）
function canFixTests(c, source) {
  if (!c.worktreePath || c.conflict || testsFixing(c) || !(c.status === 'review' || c.status === 'failed')) return false;
  if (source === 'ci') return c.prState === 'OPEN' && c.prChecks?.state === 'FAILURE';
  return !!(c.testReport?.script?.failed);
}
function testCountsHtml(t) {
  return `<span class="t-pass">${tr('通った {n}', { n: t.passed })}</span><span class="t-sep">/</span><span class="${t.failed ? 't-fail' : 't-zero'}">${tr('落ちた {n}', { n: t.failed })}</span><span class="t-sep">/</span><span class="${t.newFailed ? 't-new' : 't-zero'}">${tr('新しく落ちた {n}', { n: t.newFailed })}</span>`;
}
// カードの1行: 「通った ◯ / 落ちた ◯ / 新しく落ちた ◯」と、落ちたテストをまとめて直させるボタン
function cardTestsHtml(c) {
  const t = testSummary(c);
  if (!t) return '';
  const src = c.testReport?.script?.failed ? 'script' : 'ci';
  const btn = t.failed && canFixTests(c, src) ? ` <button class="btn small" data-testfix="${c.id}" data-src="${src}" title="${tr('落ちたテストをエージェントに直させます')}">${tr('直させる')}</button>` : '';
  const fixing = testsFixing(c) && t.failed ? ` <span class="muted small">${tr('修正中')}</span>` : '';
  return `<div class="card-tests${t.failed ? ' has-fail' : ''}" title="${tr('テスト結果')}">${icon(t.failed ? 'alert' : 'check')}${testCountsHtml(t)}${btn}${fixing}</div>`;
}
// 詳細の「情報」タブのテスト結果: 落ちたテストごとに「直させる」
function testsDetailHtml(c) {
  const t = testSummary(c);
  if (!t) return '';
  const rep = c.testReport;
  const when = (r, label) => (r ? `<div class="muted small">${label}: ${tr('通った {n}', { n: r.passed || 0 })} / ${tr('落ちた {n}', { n: r.failed || 0 })}${r.at ? ` · ${esc(new Date(r.at).toLocaleString(I18n.locale()))}` : ''}</div>` : '');
  const srcLabel = { script: rep.script?.kind === 'setup' ? tr('セットアップスクリプト') : tr('実行スクリプト'), ci: 'CI' };
  const rows = t.items.map((x) => {
    const name = x.url ? `<a class="issue-chip" data-url="${esc(x.url)}">${esc(x.name)}</a>` : `<span class="mono">${esc(x.name)}</span>`;
    const fix = canFixTests(c, x.source) ? ` <button class="btn small" data-act="testFix" data-src="${x.source}" data-name="${esc(x.name)}">${tr('直させる')}</button>` : '';
    return `<li>${x.isNew ? `<span class="badge b-conflict">${tr('新しく落ちた')}</span> ` : ''}<span class="muted small">${esc(srcLabel[x.source])}</span> ${name}${fix}</li>`;
  });
  const hidden = t.failed - t.items.length;
  const allBtn = ['script', 'ci'].filter((src) => rep[src]?.failed && canFixTests(c, src)).map((src) => `<button class="btn small primary" data-act="testFix" data-src="${src}">${tr('{v}で落ちたテストをすべて直させる', { v: srcLabel[src] })}</button>`).join(' ');
  return `<div class="d-tests"><div class="t-head"><b>${tr('テスト結果')}</b> ${testCountsHtml(t)}${testsFixing(c) && t.failed ? ` <span class="muted small">${tr('修正中')}</span>` : ''}</div>
    ${when(rep.script, srcLabel.script)}${when(rep.ci, 'CI')}
    ${rows.length ? `<ul class="t-list">${rows.join('')}</ul>` : ''}${hidden > 0 ? `<div class="muted small">${tr('名前を読み取れなかったテストが {n} 件あります', { n: hidden })}</div>` : ''}
    ${allBtn ? `<div class="cf-actions">${allBtn}</div>` : ''}</div>`;
}
// 完了の条件のチェックリスト（src/done-checklist.js が c.doneChecklist に載せたもの）
function checklistCounts(cl) {
  const items = (cl && cl.items) || [];
  const met = items.filter((x) => x.status === 'met').length;
  const unverified = items.filter((x) => x.status === 'unverified').length;
  return { total: items.length, met, unverified };
}
// カードの1行: 「完了の条件 満たした 3/5・未確認 2」
function cardChecklistHtml(c) {
  const cl = c.doneChecklist;
  if (!cl || !(cl.items || []).length) return '';
  const n = checklistCounts(cl);
  const tip = cl.items.map((x) => `${x.status === 'met' ? '✓' : x.status === 'unverified' ? '?' : '-'} ${x.text}`).join('\n');
  const state = !cl.final ? `<span class="t-zero">${tr('確認前')}</span>` : n.unverified ? `<span class="t-fail">${tr('未確認 {n}', { n: n.unverified })}</span>` : '';
  return `<div class="card-checklist${cl.final && n.unverified ? ' has-unverified' : ''}${cl.final && !n.unverified ? ' all-met' : ''}" title="${esc(tip)}">${icon(cl.final && !n.unverified ? 'check' : 'note')}<span>${tr('完了の条件')}</span><span class="${n.met ? 't-pass' : 't-zero'}">${tr('満たした {met}/{total}', n)}</span>${state ? `<span class="t-sep">·</span>${state}` : ''}</div>`;
}
// 詳細の「情報」タブ: 項目ごとに 満たした／未確認 と根拠
function checklistDetailHtml(c) {
  const cl = c.doneChecklist;
  if (!cl || !(cl.items || []).length) return '';
  const n = checklistCounts(cl);
  const mark = { met: ['check', 'dc-met', tr('満たした')], unverified: ['alert', 'dc-unverified', tr('未確認')], todo: ['note', 'dc-todo', tr('確認前')] };
  const rows = cl.items.map((x) => {
    const [ic, cls, label] = mark[x.status] || mark.unverified;
    return `<li class="${cls}"><span class="dc-mark">${icon(ic)}${esc(label)}</span><div class="dc-body"><div>${esc(x.text)}</div>${x.evidence ? `<div class="muted small dc-ev">${tr('根拠')}: ${esc(x.evidence)}</div>` : ''}</div></li>`;
  });
  const head = cl.final ? tr('満たした {met} / 未確認 {unverified}（全 {total} 項目）', n) : tr('エージェントが作業を終えると、項目ごとに満たした／未確認と根拠が付きます');
  return `<div class="d-checklist"><div class="t-head"><b>${tr('完了の条件')}</b> <span class="muted small">${head}</span></div><ul class="dc-list">${rows.join('')}</ul></div>`;
}
// PR のまだ直していないレビューコメント（件数・リンク・直してもらうボタン）
function reviewBadgeHtml(c, s) {
  const items = c.prState === 'OPEN' ? c.prReview?.items || [] : [];
  if (!items.length) return '';
  const fixing = c.reviewFix && c.reviewFix.running;
  const links = items.map((x) => {
    const label = `${x.author}${x.path ? ` · ${x.path}${x.line ? `:${x.line}` : ''}` : ''}`;
    return x.url ? `<a class="issue-chip" data-url="${esc(x.url)}">${esc(label)}</a>` : esc(label);
  }).join(' ');
  const canFix = c.worktreePath && !c.conflict && (s === 'review' || s === 'failed');
  return ` <span class="badge b-ci-wait">${tr('レビューコメント {n} 件', { n: items.length })}</span>${fixing ? ` <span class="muted small">${tr('修正中')}</span>` : ''}${!fixing && canFix ? ` <button class="btn small" data-act="reviewFix">${tr('直してもらう')}</button>` : ''}<div class="ci-failed">${links}</div>`;
}
function needsYou(c) {
  if (subtasksRunning(c) && subNeedsYou(c)) return true;
  if (hasSubtaskProposal(c) || hasPlanPending(c)) return true;
  return isInterrupted(c) || (c.questions || []).length || (c.permissions || []).length || (c.awaitingReply && c.status === 'review') || (c.conflict && !c.conflict.resolving && c.status === 'review');
}

// ボードのカード用（短く）。1問だけの単一選択なら、その場で答えられる
function questionCompactHtml(c) {
  const req = (c.questions || [])[0];
  if (!req) return '';
  const q = req.questions[0];
  const quick = req.questions.length === 1 && !q.multiSelect && q.options.length && q.options.length <= 4;
  return `<div class="qbox" data-card="${c.id}" data-req="${req.id}">
    <div class="q-title">${icon('question')}${esc(q.header ? q.header + ': ' : '')}${esc(q.question)}</div>
    ${quick
      ? tr('<div class="q-quick">{v}<button class="btn small ghost" data-qopen="1">その他…</button></div>', { v: (q.options.map((o) => `<button class="btn small" data-qpick="${esc(o.label)}" title="${esc(o.description)}">${esc(o.label)}</button>`).join('')) })
      : tr('<div class="q-quick"><button class="btn small primary" data-qopen="1">回答する（{n}問）</button></div>', { n: (req.questions.length) })}
  </div>`;
}

// 質問ひとつずつの選択肢と自由入力（AskUserQuestion の回答フォームと、仕様の確認の回答フォームで使う）
function questionItemsHtml(name, questions) {
  return questions
    .map(
      (q, i) => `<div class="q-item" data-qi="${i}">
      <div class="q-head">${q.header ? `<span class="q-chip">${esc(q.header)}</span>` : ''}${esc(q.question)}${q.multiSelect && q.options.length ? tr('<span class="muted small">（複数選べます）</span>') : ''}</div>
      <div class="q-opts">
        ${q.options.length
          ? q.options
              .map(
                (o) => `<label class="q-opt"><input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="q-${name}-${i}" value="${esc(o.label)}" />
            <span><b>${esc(o.label)}</b>${o.description ? `<small>${esc(o.description)}</small>` : ''}</span></label>`,
              )
              .join('') +
            tr('<label class="q-opt other"><input type="{v}" name="q-{name}-{i}" value="__other__" />\n          <span><b>その他</b><input class="q-other" placeholder="自由に入力" /></span></label>', { v: (q.multiSelect ? 'checkbox' : 'radio'), name, i })
          : tr('<textarea class="q-other q-free" rows="2" placeholder="自由に入力"></textarea>')}
      </div>
    </div>`,
    )
    .join('');
}

// 詳細パネル用の回答フォーム
function questionFormHtml(c) {
  return (c.questions || [])
    .map(
      (req) => tr('<div class="qform" data-card="{id}" data-req="{id2}">\n      <div class="q-title">{v}{v2} からの質問</div>\n      {v3}\n      <div class="q-actions"><button class="btn primary" data-qact="submit">回答する</button><button class="btn ghost" data-qact="skip" title="{v2} に、妥当だと思う方法で進めてもらいます">答えずに続ける</button></div>\n    </div>', { id: (c.id), id2: (req.id), v: (icon('question')), v2: (esc(agentShort(agentOf(c)))), v3: (questionItemsHtml(req.id, req.questions)) }),
    )
    .join('');
}

// 仕様の確認の回答フォーム（エージェントが付けた質問の JSON から作る。答えは追加指示として送る）
function specQuestions(c) {
  return isSpecPending(c) && Array.isArray(c.specQuestions) && c.specQuestions.length ? c.specQuestions : null;
}
function specFormHtml(c) {
  const qs = specQuestions(c);
  if (!qs) return '';
  const can = canSendFollow(c);
  return tr('<div class="qform spec-qform" data-card="{id}" data-spec="1">\n    <div class="q-title">{v}仕様の質問に答える</div>\n    {v2}\n    <div class="q-item"><div class="q-head">補足（任意）</div><textarea class="q-note" rows="2" placeholder="ほかに伝えたいことがあれば"></textarea></div>\n    <div class="q-actions"><button class="btn primary" data-sqact="submit"{v3}>回答して送る</button><button class="btn ghost" data-sqact="auto"{v3} title="答えていない質問は、{v4} に妥当な案で決めてもらいます">おまかせで進める</button></div>\n    <small class="muted">答えていない質問は「おまかせ」として送ります。下の欄に文章で書いて送ってもかまいません。</small>\n  </div>', { id: (c.id), v: (icon('question')), v2: (questionItemsHtml(`spec-${c.id}`, qs)), v3: (can ? '' : ' disabled'), v4: (esc(agentShort(agentOf(c)))) });
}
// エージェントが文章で質問してきたとき（回答フォームの JSON がないとき）に、質問のすぐ下に出す回答欄
function replyFormHtml(c) {
  const can = canSendFollow(c);
  return tr('<div class="qform reply-qform" data-card="{id}">\n    <textarea class="q-note" rows="3" placeholder="{v} への回答を書く（Ctrl/⌘ + Enter で送信）"{v2}></textarea>\n    <div class="q-actions"><button class="btn primary" data-rqact="submit"{v2}>回答して送る</button></div>\n  </div>', { id: (c.id), v: (esc(agentShort(agentOf(c)))), v2: (can ? '' : ' disabled') });
}
async function sendReplyAnswer(form, c) {
  const box = form.querySelector('.q-note');
  const msg = box.value.trim();
  if (!msg) return toast(tr('回答を書いてください'));
  const ok = await run(() => api.send(c.id, msg, null).then(() => true), tr('回答を送りました'));
  if (ok) box.value = '';
}
const SPEC_AUTO = tr('おまかせ（妥当な案で決めてください）');
// 仕様の確認フォームの答えを、エージェントに送る文章にする
function specAnswerMessage(questions, answers, note, auto) {
  const lines = [tr('仕様の質問への答えです。'), ''];
  questions.forEach((q, i) => {
    lines.push(`${i + 1}. ${q.question}`, `   → ${(!auto && answers[q.question]) || SPEC_AUTO}`);
  });
  if (note) lines.push('', tr('補足: {note}', { note }));
  return lines.join('\n');
}
async function sendSpecAnswer(form, c, auto) {
  const qs = specQuestions(c);
  if (!qs) return;
  const answers = auto ? {} : collectAnswers(form, qs);
  const note = form.querySelector('.q-note').value.trim();
  if (!auto && !note && !Object.values(answers).some(Boolean)) return toast(tr('どれかの質問に答えてください（すべて任せるときは「おまかせで進める」）'));
  const msg = specAnswerMessage(qs, answers, note, auto);
  return run(() => api.send(c.id, msg, null).then(() => true), auto ? tr('おまかせで進めてもらいます') : tr('回答を送りました'));
}

// ---- コンフリクト ----
function conflictBoxHtml(c) {
  const busy = c.status === 'running' || c.status === 'queued';
  const who = esc(agentShort(agentOf(c)));
  if (c.conflict) {
    const k = c.conflict;
    const files = (k.unresolved && k.unresolved.length ? k.unresolved : k.files) || [];
    if (k.subtask) return subConflictBoxHtml(c, files, busy, who);
    let actions;
    if (k.resolving && busy) actions = tr('<p class="muted small">{who} がコンフリクトを解消しています…（ログで進み具合を見られます）</p>', { who });
    else if (k.manual)
      actions = tr('<p class="small">タスクの worktree で、上のファイルの <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt;</code> 〜 <code>&gt;&gt;&gt;&gt;&gt;&gt;&gt;</code> を直してください。</p>\n        <div class="cf-actions"><button class="btn" data-cact="open">フォルダを開く</button><button class="btn primary" data-cact="complete">解消した（取り込みを完了）</button><button class="btn" data-cact="agent">{who} に任せる</button><button class="btn ghost" data-cact="abort">取り込みを中止</button></div>', { who });
    else if (k.pr)
      actions = prTr(c, tr('<div class="cf-actions"><button class="btn primary" data-cact="agent">{who} に解消してもらう</button><button class="btn" data-cact="manual">自分で解消する</button>{v}<button class="btn ghost" data-cact="dismiss">閉じる</button></div>\n        <p class="muted small">どちらも、origin/{target} をこのタスクのブランチに取り込んで解消します。解消できたら「PR を更新」で push すると、PR のコンフリクトがなくなります。</p>'), { who, v: (c.prUrl ? prTr(c, tr('<button class="btn ghost" data-cact="openPr">GitHub で見る</button>')) : ''), target: (esc(k.target)) });
    else
      actions = tr('<div class="cf-actions"><button class="btn primary" data-cact="agent">{who} に解消してもらう</button><button class="btn" data-cact="manual">自分で解消する</button><button class="btn ghost" data-cact="dismiss">閉じる</button></div>\n        <p class="muted small">どちらも、{target} をこのタスクのブランチに取り込んで解消します。{target} 自体は解消が終わってマージするまで変わりません。</p>', { who, target: (esc(k.target)) });
    if (k.catchUp && !k.manual && !(k.resolving && busy))
      actions = tr('<div class="cf-actions"><button class="btn primary" data-cact="agent">{who} に解消してもらう</button><button class="btn" data-cact="manual">自分で解消する</button><button class="btn ghost" data-cact="abort">取り込みを中止</button><button class="btn ghost" data-cact="dismiss">閉じる</button></div>', { who });
    if (k.catchUp && k.rebase && k.manual) actions = actions.replace(/<p class="small">[\s\S]*?<\/p>/, tr('<p class="small">タスクの worktree で、上のファイルのコンフリクトを直して <code>git add</code> し、<code>git rebase --continue</code> で rebase を最後まで進めてから「解消した」を押してください。</p>'));
    const head = k.catchUp ? (k.rebase ? tr('{target} の上に rebase しているところで、コンフリクトしました', { target: esc(k.target) }) : tr('{target} に追いつこうとしたところ、コンフリクトしました', { target: esc(k.target) })) : null;
    return `<div class="cf-box">
      <b>${icon('alert')}${head ? head : k.pr ? prTr(c, tr('PR が {target} とコンフリクトしています'), { target: (esc(k.target)) }) : tr('{target} とコンフリクトしています', { target: (esc(k.target)) })}${k.unresolved && k.unresolved.length ? tr('（まだ残っています）') : ''}</b>
      ${files.length ? `<ul class="cf-files">${files.map((f) => `<li class="mono">${esc(f)}</li>`).join('')}</ul>` : tr('<p class="muted small">コンフリクトしているファイルは、解消を始めると表示されます。</p>')}
      ${actions}
    </div>`;
  }
  if (c.conflictResolved && !busy && (c.status === 'review' || c.status === 'failed')) {
    const r = c.conflictResolved;
    if (r.pr)
      return prTr(c, tr('<div class="cf-box ok"><b>{v}origin/{target} を取り込んで、コンフリクトを解消しました</b>\n      <p class="small">差分タブで解消の内容を確かめてから、PR を更新（push）してください。</p>\n      <div class="cf-actions"><button class="btn primary" data-cact="pushPr">PR を更新（push）</button><button class="btn ghost" data-cact="dismiss">閉じる</button></div></div>'), { v: (icon('check')), target: (esc(r.target)) });
    const mergeLabel = r.push ? tr('{target} にマージして push', { target: esc(r.target) }) : tr('{target} にマージ', { target: esc(r.target) });
    return tr('<div class="cf-box ok"><b>{v}{target} を取り込んで、コンフリクトを解消しました</b>\n      <p class="small">差分タブで解消の内容を確かめてから、マージしてください。</p>\n      <div class="cf-actions"><button class="btn primary" data-cact="remerge">{merge}</button><button class="btn ghost" data-cact="dismiss">閉じる</button></div></div>', { v: (icon('check')), target: (esc(r.target)), merge: mergeLabel });
  }
  return '';
}

// ベースブランチ（main など）が進んだとき: 「◯ コミット遅れ・コンフリクトの見込み」と、追いつくボタン
function baseSyncShown(c) {
  const b = c && c.baseSync;
  return !!(b && b.behind > 0 && !c.conflict && !c.mergeQueue && c.worktreePath && (c.status === 'review' || c.status === 'failed'));
}
function baseSyncText(c) {
  const b = c.baseSync;
  const v = { base: b.base, n: b.behind };
  if (b.conflict === true) return tr('{base} から {n} コミット遅れ・コンフリクトの見込みあり', v);
  if (b.conflict === false) return tr('{base} から {n} コミット遅れ・コンフリクトなしで取り込めます', v);
  return tr('{base} から {n} コミット遅れ', v);
}
function baseSyncCardHtml(c) {
  if (!baseSyncShown(c)) return '';
  const b = c.baseSync;
  const tip = b.conflict && (b.files || []).length ? tr('ぶつかりそうなファイル: {v}', { v: b.files.join(', ') }) : tr('開いて「追いつく」を押すと、ベースブランチの新しいコミットを取り込みます');
  return `<div class="card-sub card-behind${b.conflict ? ' card-act' : ''}" title="${esc(tip)}">${icon('branch')}<span>${esc(baseSyncText(c))}</span></div>`;
}
function catchUpBoxHtml(c) {
  if (!baseSyncShown(c) || c.status === 'running' || c.status === 'queued' || isSubtaskChild(c)) return '';
  const b = c.baseSync;
  const who = esc(agentShort(agentOf(c)));
  const prOpen = !!(c.prUrl && c.prState === 'OPEN');
  const files = b.conflict && (b.files || []).length ? `<ul class="cf-files">${b.files.map((f) => `<li class="mono">${esc(f)}</li>`).join('')}</ul>` : '';
  const rebaseTitle = prOpen ? prTr(c, tr('PR を出したブランチは、rebase すると強制 push が必要になるので merge で追いついてください')) : tr('{base} の上に、このブランチのコミットを積み直します', { base: b.base });
  return `<div class="cf-box${b.conflict ? '' : ' ok'} catchup-box">
      <b>${icon('branch')}${esc(baseSyncText(c))}</b>
      ${files}
      <div class="cf-actions"><button class="btn primary" data-cact="catchMerge" title="${esc(tr('{base} をこのブランチにマージします', { base: b.base }))}">${tr('merge で追いつく')}</button><button class="btn" data-cact="catchRebase" title="${esc(rebaseTitle)}"${prOpen ? ' disabled' : ''}>${tr('rebase で追いつく')}</button></div>
      <p class="muted small">${tr('ほかのタスクが {base} にマージされました。コンフリクトしたときは {who} に直してもらいます。', { base: esc(b.base), who })}</p>
    </div>`;
}

// ---------- 同じファイルを触っているタスクの衝突予告（マージ前・作業中） ----------
// ほかのタスクを指す名前（Issue があれば #15 など、なければタイトル）
function overlapLabel(o) {
  if (!o) return tr('相手のタスク');
  if (o.issue) return IssueRef.keyOf(o.issue);
  const t = String(o.title || '').trim();
  return tr('「{name}」', { name: t.length > 24 ? `${t.slice(0, 23)}…` : t });
}
// 重なっているところの短い説明: 「auth.js」「auth.js の login()」「auth.js ほか 2 ファイル」
function overlapWhere(files) {
  const f = (files || [])[0];
  if (!f) return '';
  const name = f.file.split('/').pop();
  const head = f.funcs && f.funcs.length ? tr('{file} の {func}()', { file: name, func: f.funcs[0] }) : name;
  return files.length > 1 ? tr('{v} ほか {n} ファイル', { v: head, n: files.length - 1 }) : head;
}
// まだ「そのまま続ける」を選んでいない重なり（相手がボードにいるもの）
function activeOverlaps(c) {
  if (!c || c.overlapHold) return [];
  return (c.overlaps || []).filter((x) => !x.acked && card(x.with));
}
// このタスクのマージを待っているタスク
function overlapWaiters(c) {
  return c ? (state.board.cards || []).filter((x) => x.overlapHold && x.overlapHold.with === c.id) : [];
}
function overlapText(c, x) {
  return tr('{other} と {where} が重なっています', { other: overlapLabel(card(x.with)), where: overlapWhere(x.files) });
}
function overlapCardHtml(c) {
  const h = c.overlapHold;
  if (h) return `<div class="card-sub card-overlap">${icon('pause')}<span>${esc(tr('{other} のマージを待っています', { other: overlapLabel(card(h.with)) }))}</span></div>`;
  const waiters = overlapWaiters(c);
  const list = activeOverlaps(c);
  const lines = [];
  if (list.length) {
    const more = list.length > 1 ? tr('（ほか {n} 件のタスク）', { n: list.length - 1 }) : '';
    const tip = list.map((x) => `${overlapLabel(card(x.with))}: ${x.files.map((f) => f.file + (f.funcs.length ? ` (${f.funcs.map((n) => `${n}()`).join(', ')})` : '')).join(', ')}`).join('\n');
    lines.push(`<div class="card-sub card-overlap card-act" title="${esc(tip)}">${icon('conflict')}<span>${esc(overlapText(c, list[0]) + more)}</span></div>`);
  }
  if (waiters.length) lines.push(`<div class="card-sub card-overlap">${icon('merge')}<span>${esc(tr('{other} がこのタスクのマージを待っています', { other: waiters.map((w) => overlapLabel(w)).join(tr('・')) }))}</span></div>`);
  return lines.join('');
}
// マージボタン: レビュー中のタスクだけ押せる
function overlapMergeBtn(target, label) {
  const ok = target && (target.status === 'review' || target.status === 'failed') && !target.conflict && !target.mergeQueue;
  const why = !target ? '' : target.status === 'running' || target.status === 'queued' ? tr('動いている間はマージできません。終わるのを待つか、待たせてください') : !ok ? tr('今はマージできません') : tr('マージの画面を開きます');
  return `<button class="btn" data-cact="ovMerge" data-cid="${esc(target.id)}" title="${esc(why)}"${ok ? '' : ' disabled'}>${icon('merge')}${esc(label)}</button>`;
}
function overlapWaitBtn(target, other, label) {
  const ok = !target.overlapHold && !target.mergeQueue && !(other.overlapHold && other.overlapHold.with === target.id);
  const tip = target.status === 'running' || target.status === 'queued' ? tr('いま止めて、相手がマージされたら自動で続けます') : tr('相手がマージされるまで待ちます');
  return `<button class="btn" data-cact="ovWait" data-cid="${esc(target.id)}" data-with="${esc(other.id)}" title="${esc(tip)}"${ok ? '' : ' disabled'}>${icon('pause')}${esc(label)}</button>`;
}
function overlapBoxHtml(c) {
  if (isChat(c)) return '';
  const out = [];
  const h = c.overlapHold;
  if (h) {
    const o = card(h.with);
    const other = overlapLabel(o);
    out.push(`<div class="cf-box ok ov-box">
      <b>${icon('pause')}${esc(tr('{other} のマージを待っています', { other }))}</b>
      ${(h.files || []).length ? `<ul class="cf-files">${h.files.map((f) => `<li class="mono">${esc(f)}</li>`).join('')}</ul>` : ''}
      <p class="muted small">${esc(h.stopped || (h.pending && h.pending.prompt) ? tr('{other} がマージされるか完了したら、自動で続きを動かします。', { other }) : tr('{other} がマージされるか完了したら、待つのをやめます。', { other }))}</p>
      <div class="cf-actions"><button class="btn primary" data-cact="ovRelease">${icon('play')}${esc(tr('待つのをやめて続ける'))}</button>${o ? `<button class="btn ghost" data-cact="ovOpen" data-cid="${esc(o.id)}">${esc(tr('{other} を開く', { other }))}</button>` : ''}</div>
    </div>`);
  }
  for (const x of activeOverlaps(c)) {
    const o = card(x.with);
    const other = overlapLabel(o);
    const files = x.files.map((f) => `<li class="mono">${esc(f.file)}${f.funcs.length ? ` <span class="muted">${esc(f.funcs.map((n) => `${n}()`).join(', '))}</span>` : ''}</li>`).join('');
    out.push(`<div class="cf-box ov-box">
      <b>${icon('conflict')}${esc(overlapText(c, x))}</b>
      <p class="muted small">${esc(tr('どちらも、マージ前のこのファイルを変えています（関数名は、両方で同じ関数を触っているもの）。このままだと、あとからマージする方でコンフリクトしやすくなります。'))}</p>
      <ul class="cf-files">${files}</ul>
      <div class="ov-row"><span class="muted small">${esc(tr('片方を待たせる'))}</span>${overlapWaitBtn(c, o, tr('このタスク'))}${overlapWaitBtn(o, c, other)}</div>
      <div class="ov-row"><span class="muted small">${esc(tr('先に片方をマージ'))}</span>${overlapMergeBtn(c, tr('このタスク'))}${overlapMergeBtn(o, other)}</div>
      <div class="cf-actions"><button class="btn ghost" data-cact="ovContinue" data-with="${esc(o.id)}" title="${esc(tr('今の重なりは知らせません。重なるファイルが増えたら、また知らせます'))}">${esc(tr('そのまま続ける'))}</button><button class="btn ghost" data-cact="ovOpen" data-cid="${esc(o.id)}">${esc(tr('{other} を開く', { other }))}</button></div>
    </div>`);
  }
  const waiters = overlapWaiters(c);
  if (waiters.length) {
    const names = waiters.map((w) => overlapLabel(w)).join(tr('・'));
    out.push(`<div class="cf-box ok ov-box">
      <b>${icon('merge')}${esc(tr('{other} がこのタスクのマージを待っています', { other: names }))}</b>
      <p class="muted small">${esc(tr('このタスクをマージ（または完了）すると、待っているタスクが自動で続きます。'))}</p>
      <div class="cf-actions">${overlapMergeBtn(c, tr('このタスクをマージ'))}</div>
    </div>`);
  }
  return out.join('');
}
async function overlapAction(c, act, el) {
  const withId = el && el.dataset.with;
  if (act === 'ovOpen') return card(c.id) && select(c.id);
  if (act === 'ovMerge') {
    if (state.selected !== c.id) await select(c.id);
    return openMerge(c);
  }
  if (act === 'ovWait') {
    const r = await run(() => api.waitForOverlap(c.id, withId));
    if (r) toast(r.stopped ? tr('{task} を止めて、{other} のマージを待たせました', { task: overlapLabel(c), other: overlapLabel(card(withId)) }) : tr('{task} に {other} のマージを待たせました', { task: overlapLabel(c), other: overlapLabel(card(withId)) }), 'ok');
    return;
  }
  if (act === 'ovRelease') return run(() => api.releaseOverlapHold(c.id));
  if (act === 'ovContinue') return run(() => api.continueOverlap(c.id, withId));
}

// サブタスクを親のブランチにマージしたときのコンフリクト（親のカードに出す。サブタスクのカードにも、親を操作するボタンとして出す）
function subConflictBoxHtml(c, files, busy, who) {
  const k = c.conflict;
  const item = (c.subtasks?.items || []).find((x) => x.cardId === k.subtask);
  const kid = card(k.subtask);
  const name = esc(item ? item.title : kid ? kid.title : k.target);
  const kidWho = esc(kid ? whoShort(agentOf(kid), kid.persona) : who);
  const kidBusy = !!kid && (kid.status === 'running' || kid.status === 'queued');
  const openSub = kid ? tr('<button class="btn ghost" data-cact="openSub">サブタスクを開く</button>') : '';
  let actions;
  if (k.resolving && busy) actions = tr('<p class="muted small">{who} がコンフリクトを解消しています…（ログで進み具合を見られます）。解消できたら、残りのサブタスクへ自動で進みます。</p>', { who });
  else if (k.inChild)
    actions = tr('<p class="small">{v}</p>\n      <div class="cf-actions"><button class="btn" data-cact="retry" title="親のブランチへのマージを、今のサブタスクのブランチでもう一度試します">マージをやり直す</button>{openSub}<button class="btn" data-cact="agent">親のタスクの {who} に解消してもらう</button></div>', { v: kidBusy ? tr('サブタスクの {kidWho} が、親のブランチを取り込んでコンフリクトを解消しています…。終わると、親のブランチへのマージを自動でやり直します。', { kidWho }) : tr('サブタスクの側で解消してもらうところです。サブタスクの作業が終わると、親のブランチへのマージを自動でやり直します。止まっているときは、サブタスクを開いて追加の指示を送るか、「マージをやり直す」を押してください。'), openSub, who });
  else if (k.manual)
    actions = tr('<p class="small">親のタスクの worktree で、上のファイルの <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt;</code> 〜 <code>&gt;&gt;&gt;&gt;&gt;&gt;&gt;</code> を直してください。解消したら、残りのサブタスクへ進みます。</p>\n      <div class="cf-actions"><button class="btn" data-cact="open">フォルダを開く</button><button class="btn primary" data-cact="complete">解消した（取り込みを完了）</button><button class="btn" data-cact="agent">{who} に任せる</button><button class="btn" data-cact="retry" title="取り込みを中止して、マージをもう一度試します">マージをやり直す</button></div>', { who });
  else
    actions = tr('<div class="cf-actions"><button class="btn primary" data-cact="agent">親のタスクの {who} に解消してもらう</button><button class="btn" data-cact="child"{dis}>サブタスクの {kidWho} に解消してもらう</button><button class="btn" data-cact="manual">自分で解消する</button><button class="btn" data-cact="retry" title="サブタスクの側で直したあとに、マージをもう一度試します">マージをやり直す</button>{openSub}</div>', { who, kidWho, dis: kid && !kidBusy ? '' : ' disabled', openSub });
  const hint = k.resolving && busy ? '' : tr('<p class="muted small">親のタスクの下の欄から、文章で解消のしかたを指示することもできます（取り込みの途中の状態にしてから {who} に渡し、解消できたら残りのサブタスクへ自動で進みます）。サブタスクを開いて指示し、サブタスクの側で直したときは、終わると自動でマージをやり直します。</p>', { who });
  return `<div class="cf-box">
      <b>${icon('alert')}${tr('サブタスク「{name}」を親のブランチにマージしたところ、コンフリクトしました', { name })}${k.unresolved && k.unresolved.length ? tr('（まだ残っています）') : ''}</b>
      ${files.length ? `<ul class="cf-files">${files.map((f) => `<li class="mono">${esc(f)}</li>`).join('')}</ul>` : ''}
      ${actions}
      ${hint}
    </div>`;
}
// サブタスクのカード: 親へのマージでコンフリクトしているときは、親の「コンフリクト」の欄をここにも出す（ボタンは親のカードを操作する）
function subtaskConflictHtml(k) {
  const p = subtaskParent(k);
  if (!p || !p.conflict || p.conflict.subtask !== k.id) return '';
  const box = conflictBoxHtml(p);
  return box ? box.replace(/data-cact="openSub"[^>]*>[^<]*<\/button>/, `data-cact="openParent">${tr('親のタスクを開く')}</button>`).replace(/data-cact="/g, `data-cid="${esc(p.id)}" data-cact="`) : '';
}

async function conflictAction(c, act, el) {
  if (act.startsWith('ov')) return overlapAction(c, act, el);
  if (act === 'catchMerge' || act === 'catchRebase') {
    const mode = act === 'catchRebase' ? 'rebase' : 'merge';
    const base = (c.baseSync && c.baseSync.base) || c.baseBranch;
    const r = await runBusy(tr('{base} に追いついています…', { base }), () => api.catchUpBase(c.id, mode));
    if (!r) return;
    if (r.agent) toast(tr('コンフリクトしたので、{who} に解消を頼みました', { who: agentShort(agentOf(c)) }), 'ok');
    else if (r.resolved || r.upToDate) toast(tr('{base} に追いつきました', { base }), 'ok');
    return;
  }
  if (act === 'openSub') return c.conflict && card(c.conflict.subtask) ? select(c.conflict.subtask, { subFrom: c.id }) : undefined;
  if (act === 'openParent') return select(c.id);
  if (act === 'retry') return runBusy(tr('マージをやり直しています…'), () => api.retrySubtaskMerge(c.id), tr('マージをやり直しました'));
  if (act === 'child') return runBusy(tr('サブタスクに解消を頼んでいます…'), () => api.resolveSubtaskConflictInChild(c.id), tr('サブタスクに解消を頼みました。終わると、マージを自動でやり直します'));
  if (act === 'agent') {
    const who = agentShort(agentOf(c));
    return runBusy(tr('{who} に解消を頼んでいます…', { who }), () => api.resolveConflict(c.id, 'agent'), tr('{who} に解消を頼みました', { who }));
  }
  if (act === 'manual') {
    const r = await runBusy(tr('コンフリクトした状態を作っています…'), () => api.resolveConflict(c.id, 'manual'));
    if (r && r.manual) {
      toast(tr('worktree にコンフリクトした状態を作りました。エディタで直してください'), 'ok');
      run(() => api.open(c.id));
    } else if (r && r.resolved) toast(tr('コンフリクトなしで取り込めました'), 'ok');
    return;
  }
  if (act === 'open') return run(() => api.open(c.id));
  if (act === 'complete') return runBusy(tr('取り込みを完了しています…'), () => api.completeConflict(c.id), tr('取り込みを完了しました'));
  if (act === 'abort') return runBusy(tr('取り込みを中止しています…'), () => api.abortConflict(c.id), tr('取り込みを中止しました'));
  if (act === 'dismiss') return run(() => api.dismissConflict(c.id));
  if (act === 'openPr') return c.prUrl && api.openExternal(c.prUrl);
  if (act === 'pushPr') {
    const res = await runBusy(prTr(c, tr('PR を更新しています…')), () => api.createPr(c.id, { base: c.conflictResolved.target, keep: true }));
    if (res && res.url) toast(prTr(c, tr('PR を更新しました。GitHub でコンフリクトがなくなったか確かめます')), 'ok');
    return;
  }
  if (act === 'remerge') {
    const r = c.conflictResolved;
    const res = await runBusy(r.push ? tr('{target} にマージして push しています…', { target: (r.target) }) : tr('{target} にマージしています…', { target: (r.target) }), () => api.merge(c.id, { target: r.target, push: r.push, keep: r.keep }));
    if (res && res.merged) toast(tr('{target} にマージしました{v}', { target: (r.target), v: (r.push ? tr('（origin にも push しました）') : '') }), 'ok');
    else if (res && res.conflict) toast(tr('まだコンフリクトしています。もう一度解消してください'));
  }
}

// フォームから回答を集める（複数選択は「, 」でつなぐ）
function collectAnswers(form, questions) {
  if (!questions) return null;
  const answers = {};
  questions.forEach((q, i) => {
    const item = form.querySelector(`.q-item[data-qi="${i}"]`);
    const other = item.querySelector('.q-other').value.trim();
    const picked = [...item.querySelectorAll('input[type=radio]:checked, input[type=checkbox]:checked')].map((x) => x.value);
    const vals = picked.filter((v) => v !== '__other__');
    if (other && (picked.includes('__other__') || !vals.length || q.multiSelect)) vals.push(other);
    answers[q.question] = vals.join(', ');
  });
  return answers;
}

async function sendAnswer(cardId, reqId, answers) {
  return run(() => api.answerQuestion(cardId, reqId, answers).then(() => true), answers ? tr('回答しました') : tr('そのまま続けてもらいます'));
}

// 人がやることのリスト（src/human-tasks.js。エージェントの返事と差分から抜き出したもの）。マージ・完了したあとも残す
const humanTasksOf = (c) => ((c && c.humanTasks) || []).filter((x) => x && x.id);
const humanLeft = (c) => humanTasksOf(c).filter((x) => !x.done);
const CARD_HUMAN_MAX = 3; // ボードのカードに並べる数
// ボードのカード: まだ済んでいない人の作業を、その場でチェックできるリストにする
function cardHumanHtml(c) {
  const left = humanLeft(c);
  if (!left.length || isChat(c)) return '';
  const rows = left
    .slice(0, CARD_HUMAN_MAX)
    .map((x) => `<label class="ht-row" title="${esc(x.detail ? `${x.text}\n${x.detail}` : x.text)}"><input type="checkbox" data-htdone="${esc(x.id)}" data-card="${esc(c.id)}"><span>${esc(x.text)}</span></label>`)
    .join('');
  const more = left.length > CARD_HUMAN_MAX ? `<div class="ht-more">${esc(tr('ほか {n} 件', { n: left.length - CARD_HUMAN_MAX }))}</div>` : '';
  return `<div class="card-human${c.status === 'done' ? ' after-merge' : ''}"><div class="ht-head">${icon('users')}<span>${esc(tr('人の作業 あと {n} 件', { n: left.length }))}</span></div>${rows}${more}</div>`;
}
// 詳細の「情報」タブ: 人がやることのチェックリスト（チェック・消す・足す）
function humanTasksDetailHtml(c) {
  if (isChat(c)) return '';
  const all = humanTasksOf(c);
  const done = all.length - humanLeft(c).length;
  const rows = all
    .map((x) => {
      const from = x.source === 'diff' ? ` <span class="ht-src">${esc(tr('差分から'))}</span>` : '';
      return `<li class="ht-item${x.done ? ' done' : ''}"><div class="ht-line"><label><input type="checkbox" data-htdone="${esc(x.id)}" data-card="${esc(c.id)}"${x.done ? ' checked' : ''}><span class="ht-text">${esc(x.text)}</span></label>${from}<button type="button" class="icon ht-del" data-htdel="${esc(x.id)}" title="${esc(tr('リストから消す'))}">✕</button></div>${x.detail ? `<div class="ht-detail">${esc(x.detail)}</div>` : ''}</li>`;
    })
    .join('');
  const head = all.length ? `<span class="muted small">${esc(tr('済み {done} / {all} 件', { done, all: all.length }))}</span>` : '';
  return `<div class="d-human"><div class="t-head"><b>${icon('users')}${esc(tr('人がやること'))}</b> ${head}</div>
    <div class="muted small">${esc(tr('本番の環境変数・マイグレーション・管理画面の設定など、コードの外で人の手が必要な作業です。エージェントの返事と差分から抜き出します。マージしたあとも残るので、済んだらチェックを付けてください。'))}</div>
    ${rows ? `<ul class="ht-list">${rows}</ul>` : ''}
    <form class="ht-add" data-htadd="${esc(c.id)}"><input type="text" maxlength="200" placeholder="${esc(tr('人の作業を足す（例: 本番の環境変数 STRIPE_KEY を足す）'))}"><button class="btn small" type="submit">${esc(tr('足す'))}</button></form></div>`;
}

// 優先度（高・中・低）。判断は src/priority.js。カードには「中」以外だけ印を出す
const PRIORITY_LABEL = { high: tr('優先度: 高'), normal: tr('優先度: 中'), low: tr('優先度: 低') };
const PRIORITY_SHORT = { high: tr('高'), normal: tr('中'), low: tr('低') };
function priorityChipHtml(c) {
  const p = Priority.clean(c.priority);
  if (p === Priority.DEFAULT || isChat(c)) return '';
  return `<span class="prio-chip prio-${p}" title="${esc(PRIORITY_LABEL[p])}">${p === 'high' ? '↑' : '↓'}${esc(PRIORITY_SHORT[p])}</span>`;
}
function priorityOptionsHtml(sel) {
  const cur = Priority.clean(sel);
  return Priority.LEVELS.map((p) => `<option value="${p}" ${p === cur ? 'selected' : ''}>${esc(PRIORITY_SHORT[p])}</option>`).join('');
}
// 待機中のタスクを、優先度の低い実行中のタスクに席を譲ってもらって今すぐ始められるか（同時に動かす数の上限で待っているとき）
function canStartNow(c) {
  if (!c || c.status !== 'queued' || isChat(c)) return false;
  // 席を譲れるのは、ほかのリポジトリで動いているタスクも同じ（src/agent.js の startNow は全部のリポジトリから選ぶ）
  const running = allCards().filter((x) => x.status === 'running' && !isChat(x));
  // 上限は全部のリポジトリで共有（ほかのリポジトリで動いている分も数える）
  if (Math.max(running.length, globalRunning()) < (Number(state.board.settings.maxParallel) || 1)) return false;
  const yieldable = running.filter((x) => !x.afterDone && !x.yielding && !x.conflict);
  return !!Priority.pickYield(yieldable, c.priority);
}

function cardHtml(c) {
  const waiting = needsYou(c);
  const [bcls] = badgeFor(c);
  const since = c.status === 'running' ? c.startedAt : null;
  // 自分の操作が要るカードは同じ色でそろえる。承認と質問はエージェントが止まって待っているので、目立たせる
  const look = bcls === 'conflict' && waiting ? 'conflicting' : needsYouLook(c) ? `needs-you${(c.questions || []).length || (c.permissions || []).length ? ' blocking' : ''}` : '';
  const fam = familyOf(c);
  return `
    <div class="card s-${c.status} ${isChat(c) ? 'chat' : ''} ${look} ${state.selected === c.id ? 'selected' : ''}${fam ? ` fam${fam.child ? ' fam-child' : ' fam-parent'}` : ''}" ${fam ? `style="--fam:${fam.color}"` : ''} draggable="${canDragCard(c) || CycleView.canDrag(c)}" data-id="${c.id}">
      ${fam && fam.child ? parentRowHtml(fam.parent) : ''}
      <div class="card-top">
        ${badgeHtml(c)}
        ${priorityChipHtml(c)}
        ${isPoppedOut(c.id) ? Popout.cardMarkHtml(icon) : ''}
        ${isUnreadChat(c) ? tr('<span class="unread-chip" title="まだ読んでいない返事があります">未読</span>') : ''}
        ${since ? `<span class="elapsed" data-since="${since}">${elapsed(since)}</span>` : ''}
      </div>
      <div class="card-title">${c.issue ? tr('<a class="issue-chip" data-url="{url}" title="Issue を開く">{key}</a> {v}', { url: (esc(c.issue.url)), key: (esc(IssueRef.keyOf(c.issue))), v: (esc(IssueRef.stripKey(c.title, c.issue))) }) : esc(c.title)}</div>
      ${orchChipsHtml(c)}
      ${CycleView.chipsHtml(c)}
      ${proposalChipHtml(c)}
      ${c.readOnly ? tr('<div class="card-skill-row"><span class="readonly-chip" title="ソースを変更しないタスク: worktree を作らず、ファイルを書き換えるツールを止めて動かします。確かめたら「完了にする」で完了にします">{v}ソース変更なし</span></div>', { v: (icon('lock')) }) : ''}
      ${c.skill ? tr('<div class="card-skill-row"><span class="skill-chip small" title="最初の指示で使うスキル">{v}/{skill}</span></div>', { v: (icon('zap')), skill: (esc(c.skill)) }) : ''}
      ${c.error && c.status === 'failed' ? `<div class="card-err">${icon('alert')}<span>${esc(c.error)}</span></div>` : ''}
      ${c.mergeQueueError && !c.mergeQueue && (c.status === 'review' || c.status === 'failed') ? `<div class="card-err" title="${esc(c.mergeQueueError)}">${icon('alert')}<span>${esc(tr('マージキューから外れました: {reason}', { reason: c.mergeQueueError.split('\n')[0] }))}</span></div>` : ''}
      ${showCardSprite(c) ? spriteCanvasHtml(c, 'mini') : ''}
      ${cardEtaHtml(c)}
      ${cardChecklistHtml(c)}
      ${cardTestsHtml(c)}
      ${cardHumanHtml(c)}
      ${cardBgHtml(c)}
      ${isChat(c) && c.lastMessage && !waiting ? `<div class="card-msg">${esc(plainText(c.lastMessage))}</div>` : ''}
      ${isSpecPending(c) ? tr('<div class="card-msg card-spec">{v}内容が詰まっていないので、開発を開始できません。開いて質問に答えてください</div>', { v: (icon('note')) }) : ''}
      ${hasPlanPending(c) ? tr('<div class="card-msg card-spec">{v}実装の前の計画が出ています。開いて、OK・直す・やめるを選んでください</div>', { v: (icon('flag')) }) : ''}
      ${hasSubtaskProposal(c) ? tr('<div class="card-msg card-spec">{v}サブタスクに分けて進めることを提案しています。開いて、サブタスクでやるかを選んでください</div>', { v: (icon('branch')) }) : ''}
      ${baseSyncCardHtml(c)}
      ${overlapCardHtml(c)}
      ${cardRiskHtml(c)}
      ${subtasksRunning(c) ? `<div class="card-msg card-sub${subNeedsYou(c) ? ' card-act' : ''}">${icon('branch')}<span>${esc(subPhaseText(c))}</span></div>` : ''}
      ${c.budgetHold ? `<div class="card-msg card-act">${icon('pause')}<span>${esc(tr('予算の上限で止めました。開いて、続けるかを選んでください'))}</span></div>` : ''}
      ${c.yielding ? `<div class="card-msg">${icon('pause')}<span>${esc(tr('優先度の高いタスクに席を譲るため、一時停止しています…'))}</span></div>` : ''}
      ${c.paused && c.status === 'queued' ? `<div class="card-msg">${icon('pause')}<span>${esc(tr('優先度の高いタスクに席を譲って一時停止中です。席が空いたら、続きから自動で再開します'))}</span></div>` : ''}
      ${isInterrupted(c) ? tr('<div class="int-quick"><button class="btn small primary" data-resume="{id}" title="中断したところから続けます">{v}再開</button></div>', { id: (c.id), v: (icon('play')) }) : ''}
      ${canCompleteNoGit(c) ? tr('<div class="int-quick"><button class="btn small primary" data-complete="{id}" title="{COMPLETE_TITLE}">{v}完了にする</button></div>', { id: (c.id), COMPLETE_TITLE, v: (icon('check')) }) : ''}
      ${proposalActionsHtml(c)}
      ${questionCompactHtml(c)}
      ${permissionBlock(c, true)}
      <div class="card-meta">
        ${c.branch ? `<span title="${esc(c.branch)}">${icon('branch')}${esc(c.branch.replace(/^agent\//, ''))}</span>` : ''}
        ${c.costUsd ? `<span class="card-cost">$${c.costUsd.toFixed(2)}</span>` : ''}
      </div>
    </div>`;
}

// 差分の「危ないところ」（renderer/diff-risk.js。c.risk はアプリ本体がレビュー待ちの差分から作る）
function cardRiskHtml(c) {
  const r = c.risk;
  if (!r || !r.reasons || !r.reasons.length || !(c.status === 'review' || c.status === 'failed')) return '';
  const tip = [tr('注意して見るところ（差分のタブで印を付けています）'), ...DiffRisk.detailLines(r)].join('\n');
  return `<div class="card-skill-row"><span class="risk-chip lvl-${esc(r.level)}" title="${esc(tip)}">${icon('alert')}${esc(DiffRisk.summary(r))}</span></div>`;
}

// 進捗の見える化（renderer/agent-sprite.js）: エージェントのロボットと TODO の進み具合を Canvas で動かす
const SPRITE_LABEL = {
  edit: tr('ファイルを編集中'),
  read: tr('ファイルを読んでいます'),
  run: tr('コマンドを実行中'),
  search: tr('コードを検索中'),
  web: tr('Web を調べています'),
  plan: tr('TODO を整理中'),
  agent: tr('サブエージェントに依頼中'),
  tool: tr('ツールを実行中'),
};
function spriteMood(c) {
  const attention = (c.permissions || []).length ? 'perm' : needsYou(c) || isSpecPending(c) ? 'ask' : null;
  const orchestrating = !attention && subtasksRunning(c) && (c.status === 'review' || c.status === 'failed');
  const status = c.relay && c.relay.waiting && c.status === 'review' ? 'queued' : c.status;
  return AgentSprite.moodOf({ status, attention, activity: c.activity, startedAt: c.startedAt, orchestrating });
}
function spriteInfo(c) {
  const { mood, tool } = spriteMood(c);
  // 追加指示で続けているときは、前の実行の終わった TODO でバーを埋めない（今回の進み具合を出す）
  const staleTodos = (c.status === 'running' || c.status === 'queued') && typeof ProgressEta !== 'undefined' && ProgressEta.staleTodos(c);
  const progress = AgentSprite.progressOf(c.todos && !staleTodos ? c.todos.items : null);
  // TODO がないときは、エージェントが報告した進み具合でバーを埋める
  const est = !progress.total && typeof ProgressEta !== 'undefined' ? ProgressEta.cardPct(c) : null;
  if (est) progress.reported = est.pct;
  let label;
  if (mood === 'work') label = SPRITE_LABEL[tool] || SPRITE_LABEL.tool;
  else if (mood === 'think') label = tr('考え中…');
  else if (mood === 'wait') label = tool === 'perm' ? tr('承認を待っています') : tool === 'review' ? tr('あなたの確認待ち') : tr('あなたの返事を待っています');
  else if (mood === 'queued') label = tr('順番を待っています');
  else if (mood === 'done') label = tr('完了！');
  else if (mood === 'fail') label = tr('止まってしまいました');
  else label = tr('開始を待っています');
  const detail = progress.now ? `▶ ${progress.now}` : c.lastMessage && mood !== 'done' ? plainText(c.lastMessage) : '';
  const { kind, color } = AgentSprite.characterFor({ agent: agentOf(c), persona: c.persona, character: c.character });
  // 受け渡しのアニメのあいだは、ひとことを入れ替える
  const hand = AgentSprite.handoffActive(c.id) ? handoffTypes.get(c.id) : null;
  if (hand) label = hand === 'sendback' ? tr('差し戻されて戻ってきました') : tr('バトンを渡しました');
  const scene = AgentSprite.sceneFor(state.board.settings && state.board.settings.progressScene, c.id);
  return { mood, tool, label, detail, progress, kind, color, scene };
}
// ボードのカードに出すのは、始めたあとのタスク（実行中・待ち・レビュー・完了・失敗）。
// カードではチャットの最後の一言の代わりに、このロボットを出す（チャットのカードは一言のまま）
// 設定の「進捗のアニメーション」の選択肢（並びは AgentSprite.SCENE_SETTINGS と同じ）
const PROGRESS_SCENES = [
  ['random', tr('ランダム（タスクごとに変わる）')],
  ['quest', tr('冒険（旗の並ぶ道を進む）')],
  ['dance', tr('ダンス（スポットライトの下で踊る）')],
  ['garden', tr('ガーデニング（TODO ごとに花が咲く）')],
  ['space', tr('宇宙（ロケットで星をめぐる）')],
];
// カードの「60%・あと約8分」（ロボットの下のバーの横）。毎秒の更新で書き直す（data-eta）
function cardEtaHtml(c) {
  if (isChat(c)) return '';
  const t = etaText(c);
  return t ? tr('<div class="card-eta" title="レビュー待ちまでの見込み（ここまでにかかった時間と進み具合から割り出しています）"><span class="eta" data-eta="{id}">{t}</span></div>', { id: esc(c.id), t: esc(t) }) : '';
}
function showCardSprite(c) {
  return !isChat(c) && c.status !== 'todo';
}
function spriteCanvasHtml(c, kind) {
  return `<canvas class="agent-sprite ${kind}" data-sprite="${kind}" data-id="${esc(c.id)}" aria-hidden="true"></canvas>`;
}

// マージキュー（マージの順番待ち）: 同じリポジトリのキューで何番目か（1から）
function mergeQueuePos(c) {
  if (!c || !c.mergeQueue) return 0;
  const list = state.board.cards.filter((x) => x.mergeQueue && x.repoPath === c.repoPath).sort((a, b) => a.mergeQueue.at - b.mergeQueue.at);
  return list.indexOf(c) + 1;
}
function mergeQueueText(c) {
  const q = c.mergeQueue;
  if (!q) return '';
  if (q.state !== 'running') return tr('マージキュー {n} 番目', { n: mergeQueuePos(c) });
  if (q.step === 'setup') return tr('マージキュー: テスト中（セットアップ）');
  if (q.step === 'run') return tr('マージキュー: テスト中（実行スクリプト）');
  if (q.step === 'merge') return tr('マージキュー: マージ中');
  return tr('マージキュー: {target} に追いついています', { target: q.target });
}
// 完了まで自動で進めるタスクの今の段階（c.autopilot.stage）
function autopilotText(c) {
  const a = c.autopilot;
  if (!a) return '';
  const names = {
    build: tr('自動: 作業中'),
    test: tr('自動: テスト中'),
    review: tr('自動: レビュー中'),
    pr: prTr(c, tr('自動: PR を作成中')),
    ci: tr('自動: CI を待っています'),
    merging: tr('自動: マージ中'),
    done: tr('自動: マージまで完了'),
    stopped: tr('自動: 止まっています'),
  };
  return names[a.stage] || tr('完了まで自動');
}
function autopilotChipHtml(c) {
  const a = c.autopilot;
  if (!a) return '';
  const stopped = a.stage === 'stopped';
  const title = stopped ? tr('自動で進められなくなったので、止めて人に渡しました: {reason}', { reason: a.reason || '' }) : tr('完了まで自動で進めるタスクです。仕様の確認の質問だけ人が答え、そのあとはテスト・レビュー・PR・CI を通して自動でマージします');
  return `<span class="orch-chip autopilot${stopped ? ' stopped' : ''}${['test', 'review', 'pr', 'ci', 'merging'].includes(a.stage) ? ' active' : ''}" title="${esc(title)}">${icon(stopped ? 'alert' : 'play')}${esc(autopilotText(c))}</span>`;
}
function mergeQueueChipHtml(c) {
  if (!c.mergeQueue) return '';
  return `<span class="orch-chip mqueue${c.mergeQueue.state === 'running' ? ' active' : ''}" title="${esc(tr('順番が来たら {target} に追いついて、テスト（セットアップ・実行のスクリプト）が通ったらマージします', { target: c.mergeQueue.target }))}">${icon('merge')}${esc(mergeQueueText(c))}</span>`;
}

// カードに出すエージェント・Pipeline・競争の印
function orchChipsHtml(c) {
  const chips = [];
  if (c.relay && c.relay.waiting) {
    const n = FlowModel.nodeOf(c.relay.flow, c.relay.waiting.node);
    chips.push(tr('<span class="orch-chip relay" title="Pipeline: 並列の枝が、それぞれ別の worktree で動いています。すべて終わったら合流でマージします">{v}並列「{v2}」の枝 {n} 本を待機中</span>', { v: (icon('pipeline')), v2: (esc((n && n.label) || '')), n: (c.relay.waiting.children.length) }));
  } else if (c.relay) {
    const b = c.relay.branchOf;
    chips.push(`<span class="orch-chip relay" title="${b ? tr('Pipelineの並列の枝: 合流で元のタスクにマージします') : tr('Pipeline: フローチャートの工程ごとに、エージェントが作業を引き継ぎます')}">${icon('pipeline')}${b ? tr('枝{v} · ', { v: (b.index + 1) }) : ''}${c.relay.index + 1}/${c.relay.steps.length} ${esc(FlowModel.displayText(c.relay.steps[c.relay.index].label, 'step'))} · ${personaIcon(c.persona, agentOf(c))} ${esc(whoShort(agentOf(c), c.persona))}</span>`);
  }
  else if (c.persona) chips.push(`<span class="orch-chip agent persona" style="--pc:${esc(c.persona.color || '#6366f1')}" title="${esc(c.persona.description || tr('カスタムエージェント'))}">${personaIcon(c.persona, agentOf(c))}${esc(whoLabel(agentOf(c), c.persona))}</span>`);
  else chips.push(`<span class="orch-chip agent">${agentIcon(agentOf(c))}${esc(agentLabel(agentOf(c)))}</span>`);
  if (c.slack) chips.push(`<span class="orch-chip slack" title="${esc(tr('Slack の {user} が {channel} から頼んだタスクです', { user: c.slack.userName ? `@${c.slack.userName}` : c.slack.user, channel: c.slack.channelName ? `#${c.slack.channelName}` : c.slack.channel }))}">Slack · ${esc(c.slack.userName || c.slack.user)}</span>`);
  if (c.scheduleId) chips.push(tr('<span class="orch-chip schedule" title="スケジュール「{v}」から作られたタスクです">{v2}{v3}</span>', { v: (esc(c.scheduleTitle || '')), v2: (icon('calendar')), v3: (esc(c.scheduleTitle || tr('スケジュール'))) }));
  if (c.compete) {
    const n = competitors(c).length;
    chips.push(c.compete.adopted ? tr('<span class="orch-chip compete">{v}採用した案</span>', { v: (icon('flag')) }) : tr('<span class="orch-chip compete" title="同じタスクを複数のエージェントで解いています">{v}競争 {n}案</span>', { v: (icon('flag')), n }));
  }
  const sub = subtaskChipHtml(c);
  if (sub) chips.push(sub);
  if (c.mergeQueue) chips.push(mergeQueueChipHtml(c));
  if (c.autopilot && c.status !== 'done') chips.push(autopilotChipHtml(c));
  return (chips.length ? `<div class="card-skill-row">${chips.join('')}</div>` : '') + (c.relay && !isChat(c) ? relayBarHtml(c) : '') + (c.subtasks && !isChat(c) ? subtaskBarHtml(c) : '');
}
function competitors(c) {
  if (!c || !c.compete) return c ? [c] : [];
  return state.board.cards.filter((x) => x.compete && x.compete.group === c.compete.group).sort((a, b) => a.compete.index - b.compete.index);
}

// 遠隔操作（クライアント）で接続中なら、その接続の情報。ボード・リポジトリ・作業ディレクトリはホストのもの
function remoteClient() {
  const rs = state.board.remoteSession;
  return rs && rs.role === 'client' ? rs.client || {} : null;
}
// 接続先のホストの呼び名（SSH なら user@host、直接なら host:port）
function remoteHostLabel(c = remoteClient()) {
  if (!c) return '';
  if (c.mode === 'direct') return `${c.host}:${c.port}`;
  return c.sshHost ? (c.sshUser ? `${c.sshUser}@${c.sshHost}` : c.sshHost) : tr('ホスト');
}

// 遠隔操作中に、画面で見ているのがホストのタブか（false ならこのマシンのタブ）
function viewingHost() {
  const rc = remoteClient();
  return !!rc && rc.view !== 'local';
}
// リポジトリを追加するときに選んだ側（遠隔操作中だけ。'host' / 'local'）
function repoTargetHost() {
  return !!remoteClient() && state.repoTarget !== 'local';
}
// api に渡す、どちらの側で行うかの印（遠隔操作中だけ）
function targetOpts() {
  return remoteClient() ? { target: repoTargetHost() ? 'host' : 'local' } : {};
}

// 左上のリポジトリのタブ（側ごとに MAX_REPO_TABS まで）
// 遠隔操作中は、ホストのタブ（接続先の名前付き）と、このマシンのタブを並べる。このマシンのタブはホストには出ない
const MAX_REPO_TABS = 5; // src/store.js と同じ
function repoTabsList() {
  const repo = state.board.settings.repoPath || '';
  const host = viewingHost();
  const list = (state.board.repoTabs || []).filter((t) => t && t.path).map((t) => ({ ...t, remote: !!t.remote, active: 'active' in t ? !!t.active : t.path === repo }));
  if (repo && !list.some((t) => t.active)) list.push({ path: repo, running: 0, attention: 0, review: 0, remote: host, active: true });
  return list;
}
// 側ごとのタブ（remote: true ならホスト）
function sideTabs(remote) {
  return repoTabsList().filter((t) => t.remote === !!remote);
}
// 今見ている側のタブ（遠隔操作中は、ホストかこのマシンの片方。ボードのカードはその側のものだけ届く）
function viewTabs() {
  return remoteClient() ? sideTabs(viewingHost()) : repoTabsList();
}
// リポジトリの色（全部のリポジトリのボード・タブ・承認と質問・タイムラインで同じ色）。見ている側のタブどうしは重ならない
function repoColor(path) {
  return AllBoardModel.colorsFor(viewTabs().map((t) => t.path))(path);
}
// 見ている側のタブで開いている、全部のリポジトリのカード（今のリポジトリ＋ほかのタブ）
function allCards() {
  const own = state.board.cards || [];
  const ids = new Set(own.map((c) => c.id));
  return own.concat((state.board.tabCards || []).filter((c) => c && !ids.has(c.id)));
}
// 動いているタスクの数（同時に動かす数の上限は全部のリポジトリで共有するので、全部を数える。古いホストは今のリポジトリだけ）
function globalRunning() {
  if (Number.isFinite(state.board.runningAll)) return state.board.runningAll;
  return allCards().filter((c) => c.status === 'running' && !isChat(c)).length;
}
// ほかのリポジトリのカードを開く（そのリポジトリのタブに切り替えてから）
async function openCardInRepo(id, repoPath) {
  // 別ウィンドウで出しているタスクは、タブを切り替えずにそのウィンドウを前に出す
  if (isPoppedOut(id)) return focusPopout(id);
  try {
    if (repoPath && repoPath !== state.board.settings.repoPath) {
      const tabs = (state.board.repoTabs || []).map((t) => t.path);
      const opts = remoteClient() ? { remote: !!viewingHost() } : {};
      if (tabs.includes(repoPath)) await api.switchRepoTab(repoPath, opts);
      else await api.openRepo(repoPath, opts);
      await afterRepoChanged();
    }
    setView('kanban');
    if (card(id)) select(id);
    else toast(tr('タスクが見つかりません'));
  } catch (e) {
    toast((e && e.message) || String(e));
  }
}
function renderRepoTabs() {
  const rc = remoteClient();
  const el = $('repoTabs');
  const onHost = viewingHost();
  el.classList.toggle('remote', !!rc);
  const host = rc ? remoteHostLabel(rc) : '';
  const hostHtml = rc ? tr('<span class="repo-host" title="接続先（{host}）のリポジトリです。エージェントはホストのフォルダで動きます">{v}<span class="repo-host-name">{host}</span></span>', { host: (esc(host)), v: (icon('monitor')) }) : '';
  const tabs = repoTabsList();
  if (!tabs.length) {
    el.innerHTML = tr('{hostHtml}<button class="repo" id="repoPick" title="{v}">{v2}リポジトリを選ぶ</button>', { hostHtml, v: (rc ? tr('接続先（{host}）か、このマシンのリポジトリを選びます', { host: (esc(host)) }) : tr('リポジトリを選ぶ')), v2: (icon('folder')) });
    $('repoPick').onclick = () => chooseRepo({ tab: 'replace' });
    return;
  }
  // 見ている側のタブが2つ以上なら、タブにリポジトリの色を付け、左に「すべて」（全部のリポジトリのボード）を出す
  const mine = viewTabs();
  const colored = mine.length > 1;
  const allHtml = colored ? `<button class="repo-tab-all${state.view === 'all' ? ' active' : ''}" id="repoTabAll" type="button" aria-pressed="${state.view === 'all'}" title="${esc(tr('全部のリポジトリのカードを、1枚のボードで見ます'))}">${icon('layers')}<span>${esc(tr('すべて'))}</span></button>` : '';
  const tabHtml = (t) => {
    const on = t.active && state.view !== 'all';
    const own = tabs.filter((x) => x.remote === t.remote);
    const badges = on
      ? ''
      : `${t.attention ? tr('<span class="repo-tab-badge warn" title="あなたの対応を待っているタスクが {attention} 件あります">{attention}</span>', { attention: (t.attention) }) : ''}${t.running ? tr('<span class="repo-tab-badge run" title="動いているタスクが {running} 件あります">{running}</span>', { running: (t.running) }) : ''}${t.review ? tr('<span class="repo-tab-badge review" title="レビュー中のタスクが {review} 件あります">{review}</span>', { review: (t.review) }) : ''}`;
    const where = rc ? (t.remote ? tr('接続先（{host}）のリポジトリ\n', { host }) : tr('このマシンのリポジトリ\n')) : '';
    const tip = on ? tr('{where}{path}\nクリックで、このタブのリポジトリを切り替えます', { where, path: (t.path) }) : tr('{where}{path}\nクリックでこのリポジトリに切り替えます', { where, path: (t.path) });
    const tipAll = t.noGit ? tr('{tip}\n（git で管理していないフォルダ。タスクはこのフォルダで直接動きます）', { tip }) : tip;
    return `<div class="repo-tab${on ? ' active' : ''}${rc && !t.remote ? ' local' : ''}" data-path="${esc(t.path)}" data-remote="${t.remote ? '1' : ''}" role="tab" aria-selected="${on}">
          <button class="repo-tab-main" title="${esc(tipAll)}">${colored ? `<span class="repo-dot" style="--repo:${repoColor(t.path)}"></span>` : icon('folder')}<span class="repo-tab-name">${esc(repoFolderName(t.path))}</span>${badges}</button>
          ${own.length > 1 || (rc && tabs.length > 1) ? tr('<button class="repo-tab-close" title="タブを閉じる（動いているタスクは止まりません）" aria-label="タブを閉じる">{v}</button>', { v: (icon('x')) }) : ''}
        </div>`;
  };
  const hostTabs = tabs.filter((t) => t.remote);
  const localTabs = tabs.filter((t) => !t.remote);
  // 追加できるのは、どちらかの側にまだ空きがあるとき
  const full = rc ? hostTabs.length >= MAX_REPO_TABS && localTabs.length >= MAX_REPO_TABS : tabs.length >= MAX_REPO_TABS;
  const localHtml = rc && localTabs.length ? tr('<span class="repo-host local" title="このマシンのリポジトリです。ホストには表示されません">{v}<span class="repo-host-name">このマシン</span></span>', { v: (icon('folder')) }) : '';
  el.innerHTML =
    allHtml +
    (rc ? (hostTabs.length ? hostHtml + hostTabs.map(tabHtml).join('') : '') + localHtml + localTabs.map(tabHtml).join('') : tabs.map(tabHtml).join('')) +
    tr('<button class="repo-tab-add" id="repoTabAdd" {v} title="{v2}" aria-label="新しいタブでリポジトリを開く">{v3}</button>', { v: (full ? 'disabled' : ''), v2: (full ? tr('タブは {MAX_REPO_TABS} つまでです。タブを閉じてから開いてください', { MAX_REPO_TABS }) : tr('新しいタブでリポジトリを開く')), v3: (icon('plus')) });
  el.querySelectorAll('.repo-tab').forEach((tab) => {
    const p = tab.dataset.path;
    const remote = !!tab.dataset.remote;
    const active = tab.classList.contains('active');
    // 全部のリポジトリのボードを見ているときは、押したタブのリポジトリのボードに戻る
    tab.querySelector('.repo-tab-main').onclick = () => (state.view === 'all' ? (setView('kanban'), p !== state.board.settings.repoPath && switchRepoTab(p, remote)) : active ? chooseRepo({ tab: 'replace', target: remote ? 'host' : 'local' }) : switchRepoTab(p, remote));
    const x = tab.querySelector('.repo-tab-close');
    if (x) x.onclick = (e) => (e.stopPropagation(), closeRepoTab(p, remote, active));
  });
  if ($('repoTabAll')) $('repoTabAll').onclick = () => setView(state.view === 'all' ? 'kanban' : 'all');
  $('repoTabAdd').onclick = () => !full && chooseRepo({ tab: 'new', target: rc ? (onHost && hostTabs.length < MAX_REPO_TABS) || localTabs.length >= MAX_REPO_TABS ? 'host' : 'local' : undefined });
}

// リポジトリを開いた・切り替えたあとに、ボードを読み直す
async function afterRepoChanged() {
  closeModal();
  closeDetail();
  state.board = await api.getBoard();
  renderBoard();
  checkEnv();
}
// remote: 遠隔操作中に、ホストのタブ（true）か、このマシンのタブ（false）か
async function switchRepoTab(dir, remote) {
  if (await run(() => api.switchRepoTab(dir, remoteClient() ? { remote: !!remote } : {}))) await afterRepoChanged();
}
async function closeRepoTab(dir, remote, wasCurrent) {
  // 遠隔操作中は、もう片方の側にタブが残るなら、その側の最後のタブも閉じられる
  const r = await run(() => api.closeRepoTab(dir, remoteClient() ? { remote: !!remote, allowEmpty: sideTabs(remote).length <= 1 && sideTabs(!remote).length > 0 } : {}));
  if (r === undefined) return;
  // 片方の側の最後のタブを閉じたとき（r が ''）は、見ている側がもう片方に移るので読み直す
  if (wasCurrent || r === '') return afterRepoChanged();
  state.board = await api.getBoard();
  renderBoard();
}

function renderRemoteInfo() {
  renderRepoTabs();
  const el = $('remoteInfo');
  const rs = state.board.remoteSession;
  el.classList.remove('resume', 'error', 'icon-only');
  el.removeAttribute('tabindex');
  el.removeAttribute('role');
  el.removeAttribute('aria-label');
  el.onkeydown = null;
  const target = (c) => (c.mode === 'direct' ? `${c.host}:${c.port}` : `SSH ${c.sshHost}`);
  if (rs?.role === 'local' && rs.client?.reconnecting) {
    // 前回の接続を裏で再開している
    const r = rs.client.reconnecting;
    el.classList.remove('hidden', 'host');
    el.textContent = tr('前回の接続を再開中… → {v}（{attempt}/{max}）', { v: (target(rs.client)), attempt: (r.attempt), max: (r.max) });
    el.title = tr('{v}クリックで RC設定を開きます（やめることもできます）', { v: (r.lastError ? tr('前回の失敗: {lastError}\n', { lastError: (r.lastError) }) : '') });
    el.onclick = () => openRemoteSettings();
    return;
  }
  if (rs?.role === 'local' && rs.client?.canResume) {
    // ワンクリックで前回の接続を再開する
    el.classList.remove('hidden', 'host');
    el.classList.add('resume');
    el.classList.toggle('error', !!rs.client.resumeError);
    el.textContent = tr('↻ 前回の接続を再開 → {v}', { v: (target(rs.client)) });
    el.title = tr('{v}保存したトークンで、前回と同じホストにつなぎます', { v: (rs.client.resumeError ? tr('つながりませんでした: {resumeError}\n', { resumeError: (rs.client.resumeError) }) : '') });
    el.onclick = () => runBusy(rs.client.mode === 'direct' ? tr('前回の接続を再開しています…') : tr('SSH トンネルを張って、前回の接続を再開しています…'), () => api.remoteResume());
    return;
  }
  if (!rs || rs.role === 'local') {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.classList.remove('hidden');
  el.classList.toggle('host', rs.role === 'host');
  if (rs.role === 'client') {
    const c = rs.client;
    // 画面を広く使うため、アイコンだけにする。つないでいる先（IP）はツールチップ（フォーカスでも）に出す
    const label = c.mode === 'direct' ? tr('遠隔操作中 → {host}:{port}', { host: (c.host), port: (c.port) }) : tr('遠隔操作中 → SSH {sshHost}', { sshHost: (c.sshHost) });
    el.innerHTML = icon('monitor');
    el.classList.add('icon-only');
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', label);
    el.onkeydown = (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openRemoteSettings());
    el.title = `${label}\n${c.view === 'local' ? tr('このマシンのタブを表示しています（ホストのタブは左上から切り替えられます）。クリックで RC設定を開きます') : tr('ホストのボードを表示・操作しています。クリックで RC設定を開きます')}`;
  } else {
    const code = rs.host.pairCode ? tr(' ・ コード {pairCode}', { pairCode: (rs.host.pairCode) }) : '';
    el.textContent = tr('ホスト待ち受け :{port}{code}', { port: (rs.host.port), code });
    el.title = tr('このマシンで遠隔ホストとして待ち受けています。クリックで RC設定を開きます');
  }
  el.onclick = () => openRemoteSettings();
}

// 表示する画面（カンバン管理 / タスクスケジューラ / タイムライン / 設定）を DOM に反映する
function applyView() {
  $('board').classList.toggle('hidden', state.view !== 'kanban');
  $('inboxView').classList.toggle('hidden', state.view !== 'inbox');
  $('inboxBtn').classList.toggle('active', state.view === 'inbox');
  $('schedulerView').classList.toggle('hidden', state.view !== 'scheduler');
  $('awayView').classList.toggle('hidden', state.view !== 'away');
  $('timelineView').classList.toggle('hidden', state.view !== 'timeline');
  $('allBoardView').classList.toggle('hidden', state.view !== 'all');
  $('settingsView').classList.toggle('hidden', state.view !== 'settings');
  document.querySelectorAll('#navMenu [data-view]').forEach((b) => {
    const on = b.dataset.view === state.view;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}

function setView(view) {
  const next = AppView.normalizeView(view);
  if (next === state.view) return;
  // 未保存の値は確認なしで捨てる
  if (state.view === 'settings') clearSettingsView();
  state.view = next;
  AppView.saveView(localStorage, next);
  applyView();
  // タスク詳細はカンバンの横に開くものなので、ほかの画面では閉じる
  if (next !== 'kanban' && state.selected) closeDetail();
  else renderBoard();
}

// スケジューラ画面を描く。scheduler-view.js が読み込めていなくても、ほかの画面は止めない
function renderSchedulerView() {
  if (typeof window.SchedulerView?.render === 'function') window.SchedulerView.render();
  else $('schedulerView').innerHTML = tr('<div class="empty-state"><h2>タスクスケジューラを読み込めませんでした</h2><p>アプリを開き直しても直らないときは、最新の版に更新してください。</p></div>');
}

// タイムライン画面を描く。timeline-view.js が読み込めていなくても、ほかの画面は止めない
function renderTimelineView() {
  if (typeof window.TimelineView?.render === 'function') window.TimelineView.render();
  else $('timelineView').innerHTML = tr('<div class="empty-state"><h2>タイムラインを読み込めませんでした</h2><p>アプリを開き直しても直らないときは、最新の版に更新してください。</p></div>');
}

// 全部のリポジトリのボード（renderer/all-board-view.js）。読み込めていなくても、ほかの画面は止めない
function renderAllBoardView() {
  if (typeof window.AllBoardView?.render === 'function') window.AllBoardView.render();
  else $('allBoardView').innerHTML = tr('<div class="empty-state"><h2>全部のリポジトリのボードを読み込めませんでした</h2><p>アプリを開き直しても直らないときは、最新の版に更新してください。</p></div>');
}

// 承認と質問の画面（renderer/inbox-view.js）。読み込めていなくても、ほかの画面は止めない
function renderInboxView() {
  if (typeof window.InboxView?.render === 'function') window.InboxView.render();
  else $('inboxView').innerHTML = tr('<div class="empty-state"><h2>承認と質問の画面を読み込めませんでした</h2><p>アプリを開き直しても直らないときは、最新の版に更新してください。</p></div>');
}
// 上の「承認と質問」ボタンの件数（全部のリポジトリ）
function renderInboxBtn() {
  const n = typeof window.InboxView?.count === 'function' ? window.InboxView.count(state.board) : 0;
  const el = $('inboxCount');
  el.textContent = n > 99 ? '99+' : String(n);
  el.classList.toggle('hidden', !n);
  $('inboxBtn').classList.toggle('has-items', n > 0);
}
// 承認と質問の画面とカンバンを行き来する
function toggleInboxView() {
  setView(state.view === 'inbox' ? 'kanban' : 'inbox');
}
// 「留守のあいだ」の画面を描く。away-view.js が読み込めていなくても、ほかの画面は止めない
function renderAwayView() {
  if (typeof window.AwayView?.render === 'function') window.AwayView.render();
  else $('awayView').innerHTML = tr('<div class="empty-state"><h2>「留守のあいだ」を読み込めませんでした</h2><p>アプリを開き直しても直らないときは、最新の版に更新してください。</p></div>');
}

// タスクの内容をコピーして、スケジュールの登録画面を開く
function openScheduleEditor(c) {
  if (typeof window.SchedulerView?.openEditor !== 'function') return toast(tr('タスクスケジューラを読み込めませんでした'));
  setView('scheduler');
  window.SchedulerView.openEditor({ fromCard: c });
}

function renderBoard() {
  const { settings, cards } = state.board;
  Fx.configure(settings);
  if (POPOUT_ID) return; // 別ウィンドウにはボードを出さない
  renderInterruptBanner();
  renderRemoteInfo();
  // Claude Code を使わない設定なら、Claude Code の会話の一覧は出さない
  $('sessionsBtn').classList.toggle('hidden', !enabledAgents(settings).includes('claude'));
  $('digestBtn').classList.toggle('hidden', settings.digestEnabled !== true); // 日・週のまとめ（設定でオンのときだけ）
  // 会話は同時実行数に数えない
  const running = cards.filter((c) => c.status === 'running' && !isChat(c)).length;
  renderNotifications();
  renderChatBtn();
  renderLaterBtn();
  // 同時に動かす数の上限は全部のリポジトリで共有するので、全部のリポジトリの動いている数を出す
  $('runInfo').textContent = tr('実行中 {running}/{v}', { running: Math.max(running, globalRunning()), v: (settings.maxParallel || 1) });
  renderPlayInfo();
  renderInboxBtn();
  if (state.view === 'inbox') return renderInboxView();
  window.AwayView?.renderBanner();
  if (state.view === 'scheduler') return renderSchedulerView();
  if (state.view === 'away') return renderAwayView();
  if (state.view === 'timeline') return renderTimelineView();
  if (state.view === 'all') return renderAllBoardView();
  if (state.view === 'settings') return renderSettingsViewIfStale();

  if (!settings.repoPath) {
    $('board').className = 'board';
    $('board').innerHTML = viewingHost()
      ? tr('<div class="empty-state"><h2>接続先（{v}）でリポジトリを選んでください</h2><p>遠隔操作中は、ホストのリポジトリでエージェントが動きます。ホストの最近開いたリポジトリや、ホストのフォルダから選べます。</p><button class="btn primary" id="emptyRepo">ホストのリポジトリを選ぶ</button></div>', { v: (esc(remoteHostLabel())) })
      : tr('<div class="empty-state"><h2>まずリポジトリを選んでください</h2><p>タスクごとにこのリポジトリの git worktree を作って、エージェント（Claude Code / Codex CLI / Antigravity CLI / Gemini CLI / Cursor CLI）を並列に動かします。</p><button class="btn primary" id="emptyRepo">リポジトリを選ぶ・クローン・新規作成</button></div>');
    $('emptyRepo').onclick = chooseRepo;
    return;
  }
  // 作り直すとスクロールが先頭に戻るので、ボードと各列の位置を覚えておいて戻す
  const boardEl = $('board');
  const boardScroll = [boardEl.scrollLeft, boardEl.scrollTop];
  // 状態が変わって列を移ったカードを、前の位置から動かす（FLIP）ために、描き直す前の位置を覚える
  const motionBefore = Motion.snapshot(boardEl);
  const colScroll = {};
  const scrollKey = (sec, list) => `${sec.dataset.col}|${sec.dataset.lane || ''}|${list.closest('[data-slot]')?.dataset.slot || ''}`;
  boardEl.querySelectorAll('.column[data-col]').forEach((sec) => {
    sec.querySelectorAll('.cards').forEach((list) => (colScroll[scrollKey(sec, list)] = list.scrollTop));
  });
  // サブタスクのカードもボードに出す（どの親のサブタスクかは、カードの「親」の行と左の色の帯で分かる）
  // あとでに置いたタスクは列に出さない（上の「あとで」の置き場に出す）
  const boardCards = cards.filter((c) => !isChat(c) && !c.later);
  // スプリント: 上のタブ・左のサイドバーでは選んだスプリントのタスクだけ、スイムレーンではスプリントごとの段に分ける
  const cv = CycleView.mode();
  boardEl.className = `board cv-${cv}`;
  const cols = boardColumns();
  boardEl.style.setProperty('--cols', String(cols.length || 1));
  if (cv === 'lanes') boardEl.innerHTML = CycleView.chromeHtml(boardCards) + CycleView.lanesHtml(boardCards, cols, columnCards, (list, col) => columnInnerHtml(list, col, false));
  else {
    const shown = boardCards.filter(CycleView.inView);
    boardEl.innerHTML = CycleView.chromeHtml(boardCards) + cols.map((col) => {
      const list = columnCards(shown, col);
      return `
      <section class="column${col.lanes.length > 1 ? ' has-slots' : ''}" data-col="${esc(col.key)}">
        <header title="${esc(col.description)}"><span>${col.label}</span>${colAttnHtml(list)}<span class="count">${list.length}</span></header>
        ${columnInnerHtml(list, col, true)}
      </section>`;
    }).join('');
  }
  CycleView.bindChrome();
  boardEl.querySelectorAll('.column[data-col]').forEach((sec) => {
    sec.querySelectorAll('.cards').forEach((list) => {
      const top = colScroll[scrollKey(sec, list)];
      if (top) list.scrollTop = top;
    });
  });
  [boardEl.scrollLeft, boardEl.scrollTop] = boardScroll;
  Motion.play(boardEl, motionBefore);
  // ドラッグ中に描き直したら、落とせる列の印を付け直す
  if (boardDragId) markDropTargets();
  AgentSprite.drawNow();
}

// その列に出すカード（列とレーンの条件で振り分ける。サブタスクを動かしている親は「実行中」の段階）
function columnCards(list, col) {
  const cfg = boardConfig();
  return groupFamilies(list.filter((c) => (BoardColumns.placeOf(cfg, c) || {}).col === col.key).sort(byAttention));
}
// 同じ列（レーン）に親がいるサブタスクは、親のすぐ下に並べる（並びの順はそのまま）
function groupFamilies(sorted) {
  const ids = new Set(sorted.map((c) => c.id));
  const kidsOf = new Map();
  const rest = [];
  for (const c of sorted) {
    const p = boardParentOf(c);
    if (p && ids.has(p.id)) {
      if (!kidsOf.has(p.id)) kidsOf.set(p.id, []);
      kidsOf.get(p.id).push(c);
    } else rest.push(c);
  }
  if (!kidsOf.size) return sorted;
  const out = [];
  const add = (c, depth) => {
    out.push(c);
    if (depth < 5) for (const k of kidsOf.get(c.id) || []) add(k, depth + 1);
  };
  for (const c of rest) add(c, 0);
  return out.length === sorted.length ? out : sorted;
}
// 列の中身。レーンが2つ以上あれば、上下に区切って出す（withEmpty: 空のときに「なし」を出す）
function columnInnerHtml(list, col, withEmpty) {
  const empty = () => (withEmpty ? emptyColumnHtml(col) : '');
  if (col.lanes.length <= 1) return `<div class="cards">${list.map(cardHtml).join('') || empty()}</div>`;
  const cfg = boardConfig();
  const laneOf = new Map(list.map((c) => [c.id, (BoardColumns.placeOf(cfg, c) || {}).lane]));
  return `<div class="col-slots">${col.lanes
    .map((l) => {
      const cs = list.filter((c) => laneOf.get(c.id) === l.id);
      return `<div class="col-slot" data-slot="${esc(l.id)}">
        <div class="slot-head" title="${esc(l.description)}"><span>${esc(l.name)}</span><span class="count">${cs.length}</span></div>
        <div class="cards">${cs.map(cardHtml).join('') || empty()}</div>
      </div>`;
    })
    .join('')}</div>`;
}

// 空の列: 待っているロボットと、次にやることのひとこと
function emptyColumnHtml(col) {
  const hint = {
    todo: tr('「＋ 新しいタスク」で、エージェントに最初の仕事を頼みましょう'),
    running: tr('Todo のカードをここへドラッグすると、エージェントが動き出します'),
    review: tr('エージェントの作業が終わると、ここで確かめてもらうのを待ちます'),
    done: tr('レビューが済んでマージしたタスクが、ここに並びます'),
  }[col.stage] || tr('カードが来るのを待っています');
  return `<div class="col-empty mo-empty">${Motion.robotSvg()}<span class="mo-hint">${esc(hint)}</span></div>`;
}

// 対応が必要なものを上に、あとは新しい順
function byAttention(a, b) {
  return (needsYou(b) ? 1 : 0) - (needsYou(a) ? 1 : 0) || b.createdAt - a.createdAt;
}

// 返事が来たのに、まだ開いていない会話か（開いている会話は、見たものとして扱う）
function isUnreadChat(c) {
  return isChat(c) && !!c.unread && c.status !== 'running' && c.status !== 'queued' && state.selected !== c.id;
}
function isReplyingChat(c) {
  return isChat(c) && (c.status === 'running' || c.status === 'queued');
}

// 「会話」ボタン: 会話の数と、返事を待っている・返答中・未読の会話があるかを、数と色で出す
function renderChatBtn() {
  const chats = state.board.cards.filter(isChat);
  const waiting = chats.filter(needsYou).length;
  const unread = chats.filter(isUnreadChat).length;
  const replying = chats.filter(isReplyingChat).length;
  const n = $('chatCount');
  n.textContent = String(waiting || unread || replying || chats.length);
  n.classList.toggle('hidden', !chats.length);
  n.classList.toggle('warn', !!waiting);
  n.classList.toggle('unread', !waiting && !!unread);
  n.classList.toggle('replying', !waiting && !unread && !!replying);
  const btn = $('chatBtn');
  btn.classList.toggle('has-unread', !!unread);
  btn.classList.toggle('has-replying', !!replying);
  const notes = [
    waiting && tr('あなたの対応を待っている会話が {waiting} 件', { waiting }),
    unread && tr('まだ読んでいない返事が {unread} 件', { unread }),
    replying && tr('返答中の会話が {replying} 件', { replying }),
  ].filter(Boolean);
  btn.title = notes.length ? tr('{notes}あります', { notes: notes.join(tr('、')) }) : tr('タスクを作らずに、このリポジトリについてエージェントと話します');
  if (state.chatListOpen) drawChatList();
}

// 開いている会話に返事が来ていたら、読んだことにする
// 既読にできなかった会話（遠隔の接続先のアプリが古いなど）。既読はおまけなので、
// エラーにはせず一度だけ知らせ、画面が描き直されるたびに試し直さない
const markSeenFailed = new Set();
function markSeenIfOpen() {
  const c = card(state.selected);
  if (!c || !isChat(c) || !c.unread || c.status === 'running' || c.status === 'queued' || document.hidden) return;
  if (markSeenFailed.has(c.id)) return;
  api.markSeen(c.id).catch(() => {
    markSeenFailed.add(c.id);
    toast(tr('この会話は既読にできませんでした（接続先のアプリが古いと、遠隔からは既読にできません）'), 'info');
  });
}
document.addEventListener('visibilitychange', markSeenIfOpen);

// ボード上のクリック・ドラッグ（イベント委譲）
$('board').addEventListener('click', boardClick);
function boardClick(e) {
  // カードの「人の作業」: その場でチェックを付ける（カードは開かない）
  const ht = e.target.closest('.card-human');
  if (ht) {
    e.stopPropagation();
    const box = e.target.closest('input[data-htdone]');
    if (box) run(() => api.setHumanTask(box.dataset.card, box.dataset.htdone, box.checked));
    return;
  }
  // サブタスクのカードの「親」の行: 親のタスクを開く
  const op = e.target.closest('[data-open-card]');
  if (op) {
    e.stopPropagation();
    if (card(op.dataset.openCard)) select(op.dataset.openCard);
    return;
  }
  const rs = e.target.closest('[data-resume]');
  if (rs) {
    e.stopPropagation();
    runBusy(tr('再開しています…'), () => api.resume(rs.dataset.resume), tr('再開しました'));
    return;
  }
  const cp = e.target.closest('[data-complete]');
  if (cp) {
    e.stopPropagation();
    completeNoGit(card(cp.dataset.complete));
    return;
  }
  const pa = e.target.closest('[data-proposal-accept]');
  if (pa) {
    e.stopPropagation();
    acceptProposal(pa.dataset.proposalAccept);
    return;
  }
  const pd = e.target.closest('[data-proposal-dismiss]');
  if (pd) {
    e.stopPropagation();
    dismissProposal(pd.dataset.proposalDismiss);
    return;
  }
  const tf = e.target.closest('[data-testfix]');
  if (tf) {
    e.stopPropagation();
    run(() => api.fixTests(tf.dataset.testfix, tf.dataset.src, ''));
    return;
  }
  const qp = e.target.closest('[data-qpick], [data-qopen]');
  if (qp) {
    e.stopPropagation();
    const box = qp.closest('.qbox');
    if (qp.dataset.qopen) return select(box.dataset.card);
    const c = card(box.dataset.card);
    const req = c && (c.questions || []).find((r) => r.id === box.dataset.req);
    if (req) sendAnswer(c.id, req.id, { [req.questions[0].question]: qp.dataset.qpick });
    return;
  }
  const btn = e.target.closest('[data-decision]');
  if (btn) {
    e.stopPropagation();
    const p = btn.closest('.perm');
    answer(p.dataset.card, p.dataset.req, btn.dataset.decision, '');
    return;
  }
  const chip = e.target.closest('.issue-chip');
  if (chip) {
    e.stopPropagation();
    run(() => api.openExternal(chip.dataset.url));
    return;
  }
  const el = e.target.closest('.card');
  if (el) return select(el.dataset.id);
  if (state.selected && boardPressedOnBackground && AppView.isBoardBackground(e.target)) closeDetailOrBack();
}
// カードの上で押している間にボードが描き直されると、click はボード自体に届くことがある。
// それで詳細が閉じないように、押し始めの場所も見る
let boardPressedOnBackground = false;
$('board').addEventListener('mousedown', (e) => {
  boardPressedOnBackground = AppView.isBoardBackground(e.target);
});
// ボードのドラッグ&ドロップ: 列を動かして状態を変える（Todo → 実行中で開始、レビュー ⇄ 完了。マージとは切り離す）
function canDragCard(c) {
  return BoardColumns.canDrag(c) && !isSubtaskChild(c);
}
// カードが今いる列とレーン
function boardPlaceOf(c) {
  return (c && BoardColumns.placeOf(boardConfig(), c)) || { col: '', lane: '' };
}
// その列（とレーン）へ動かせるか（動かせない列は、落とす場所として光らせない）。
// 別の列へは列の設定の「次に進んでよい列」だけ。同じ列の中のレーンは、いつでも動かせる
function canDropCard(c, to, slot) {
  return !!c && !isSubtaskChild(c) && BoardColumns.canPlace(boardConfig(), c, to, slot || null);
}
let boardDragId = null;
let boardDragLane = null; // スイムレーンで、ドラッグを始めた段（スプリントの ID か 'none'）
let boardDragGrab = null; // カードのどこを掴んだか（置いたあと、落とした位置から動かすのに使う）
let boardDragFrom = ''; // ドラッグを始めた場所（Motion.placeKey）
$('board').addEventListener('dragstart', (e) => {
  const el = e.target.closest('.card');
  if (!el) return;
  boardDragId = el.dataset.id;
  boardDragLane = el.closest('[data-lane]')?.dataset.lane || null;
  e.dataTransfer.setData('text/plain', el.dataset.id);
  // 持ち上げたカードは少し傾けて影を濃くする。落とせる列には印を付ける
  boardDragGrab = Motion.liftCard(e, el);
  boardDragFrom = Motion.placeKey(el);
  markDropTargets();
});
$('board').addEventListener('dragend', () => {
  boardDragId = null;
  boardDragLane = null;
  clearDropTargets();
  $('board').querySelectorAll('.column.drop, .col-slot.drop, [data-cycle-drop].drop').forEach((x) => x.classList.remove('drop'));
});
// ドラッグ中: 落とせる列（どれかのレーンに落とせればよい）に印を付ける。見た目だけで、落とせるかは dragover で決める
function markDropTargets() {
  const c = card(boardDragId);
  const boardEl = $('board');
  boardEl.classList.add('mo-drag-active');
  boardEl.querySelectorAll('.column[data-col]').forEach((col) => {
    const slots = [...col.querySelectorAll('[data-slot]')];
    const ok = slots.length ? slots.some((s) => boardDropPlan(c, col, s)) : !!boardDropPlan(c, col, null);
    col.classList.toggle('mo-can-drop', ok);
  });
  // 描き直したあとも、元の場所は「抜けた跡」に見せる
  if (c) boardEl.querySelector(`.card[data-id="${CSS.escape(c.id)}"]`)?.classList.add('mo-dragging');
}
function clearDropTargets() {
  const boardEl = $('board');
  boardEl.classList.remove('mo-drag-active');
  boardEl.querySelectorAll('.mo-can-drop').forEach((x) => x.classList.remove('mo-can-drop'));
  boardEl.querySelectorAll('.card.mo-dragging').forEach((x) => x.classList.remove('mo-dragging'));
}
// ドラッグ中にボードが描き直されると、掴んだカードが外れて dragend がボードまで届かないことがある。
// ドラッグ中はマウスの移動が来ないので、来たらドラッグは終わっている。印が残らないように片付ける
document.addEventListener('mousemove', () => {
  if (!$('board').classList.contains('mo-drag-active')) return;
  boardDragId = null;
  boardDragLane = null;
  clearDropTargets();
  $('board').querySelectorAll('.column.drop, .col-slot.drop').forEach((x) => x.classList.remove('drop'));
});
// 落とす先の列（スイムレーンでは段も）に動かせるか: 列の移動・段の移動のどちらかがあり、どちらも動かせること
function boardDropPlan(c, col, slotEl) {
  if (!c || !col) return null;
  const to = col.dataset.col;
  const lane = col.dataset.lane;
  const slot = (slotEl && col.contains(slotEl) && slotEl.dataset.slot) || null;
  const from = boardPlaceOf(c);
  const moveCol = from.col !== to || (!!slot && slot !== from.lane);
  const moveLane = !!lane && lane !== boardDragLane;
  if (moveCol && !canDropCard(c, to, slot)) return null;
  if (moveLane && !CycleView.canLaneDrop(c, boardDragLane, lane)) return null;
  return moveCol || moveLane ? { moveCol, moveLane, to, slot, lane } : null;
}
// 落とす先として光らせるところ（レーンがあればレーン、なければ列）
function dropHighlight(col, slotEl) {
  return slotEl && col.contains(slotEl) ? slotEl : col;
}
$('board').addEventListener('dragover', (e) => {
  const c = card(boardDragId);
  // タブ・サイドバーのスプリントへ落とすと、そのスプリントに入れる（「未割り当て」なら外す）
  const cy = e.target.closest('[data-cycle-drop]');
  if (cy) {
    if (CycleView.canDropOn(c, cy.dataset.cycleDrop)) {
      e.preventDefault();
      cy.classList.add('drop');
    }
    return;
  }
  const col = e.target.closest('.column[data-col]');
  const slotEl = e.target.closest('[data-slot]');
  if (col && boardDropPlan(c, col, slotEl)) {
    e.preventDefault();
    col.querySelectorAll('.col-slot.drop').forEach((x) => x !== slotEl && x.classList.remove('drop'));
    dropHighlight(col, slotEl).classList.add('drop');
  }
});
$('board').addEventListener('dragleave', (e) => {
  const col = e.target.closest('.col-slot, .column, [data-cycle-drop]');
  if (col && !col.contains(e.relatedTarget)) col.classList.remove('drop');
});
$('board').addEventListener('drop', async (e) => {
  const c = card(e.dataTransfer.getData('text/plain'));
  const cy = e.target.closest('[data-cycle-drop]');
  if (cy) {
    e.preventDefault();
    cy.classList.remove('drop');
    boardDragId = null;
    clearDropTargets();
    Fx.sound('click');
    return CycleView.dropOn(c, cy.dataset.cycleDrop);
  }
  const col = e.target.closest('.column[data-col]');
  if (!col) return;
  e.preventDefault();
  col.classList.remove('drop');
  col.querySelectorAll('.col-slot.drop').forEach((x) => x.classList.remove('drop'));
  const plan = boardDropPlan(c, col, e.target.closest('[data-slot]'));
  const from = boardDragLane;
  boardDragId = null;
  clearDropTargets();
  if (!plan) return;
  // 置いた音を鳴らし、次に新しい列で描いたとき、落とした位置から動かして弾ませる
  Fx.sound('click');
  if (c && boardDragGrab) Motion.expectLanding(c.id, boardDragFrom, { left: e.clientX - boardDragGrab.dx, top: e.clientY - boardDragGrab.dy });
  if (plan.moveLane) await CycleView.moveLane(c, from, plan.lane);
  if (plan.moveCol) moveCardTo(c, plan.to, plan.slot);
});
// カードを列（とレーン）へ動かす。段階が変わるときは、今までと同じ動き（Todo → 実行中で開始、レビュー ⇄ 完了）
async function moveCardTo(c, toCol, slot) {
  const to = boardConfig().columns.find((x) => x.id === toCol);
  if (!to) return;
  const from = BoardColumns.stageOf(c);
  const name = to.name;
  if (to.stage === 'running' && from === 'todo') return runBusy(tr('タスクを開始しています…'), () => api.placeCard(c.id, toCol, slot));
  if (to.stage === 'done' && from !== 'done' && !isNoGit(c) && c.worktreePath && !confirm(tr('「{title}」を、マージせずに完了にします。worktree とブランチ {v} は残すので、あとで「レビュー」の列へ戻して続けられます。よろしいですか？', { title: (c.title), v: (c.branch || '') }))) return;
  return runBusy(tr('列を動かしています…'), () => api.placeCard(c.id, toCol, slot), tr('「{name}」へ動かしました', { name }));
}

async function answer(cardId, reqId, decision, message) {
  await run(() => api.answerPermission(cardId, reqId, decision, message), decision === 'deny' ? tr('拒否しました') : tr('許可しました'));
}

// ---- アプリの終了で中断されたタスク ----
// ---------------- 予算（金額・時間）の上限（renderer/budget.js） ----------------

function budgetLimitsOf(c) {
  return Budget.limitsOf(c, state.board.settings);
}

const usdText = (v) => `$${(Number(v) || 0).toFixed(2)}`;

// 進捗タブの「予算」の行（会話には出さない）
function budgetRowHtml(c) {
  if (isChat(c)) return '';
  const l = budgetLimitsOf(c);
  const fromProject = (f, on) => (on && f === 'project' ? ` <span class="muted small">${esc(tr('（プロジェクトの設定）'))}</span>` : '');
  const usd = l.usd ? `${usdText(c.costUsd)} / ${usdText(l.usd)}` : tr('金額の上限なし');
  const ran = durText(Budget.runMsOf(c)) || tr('1分未満');
  const mins = l.minutes ? `${ran} / ${tr('{m}分', { m: l.minutes })}` : tr('時間の目安なし');
  return `<dt>${esc(tr('予算'))}</dt><dd>${esc(usd)}${fromProject(l.usdFrom, l.usd)} · ${esc(mins)}${fromProject(l.minutesFrom, l.minutes)} <button class="btn small ghost" data-act="editBudget">${esc(tr('変更'))}</button></dd>`;
}

// 金額の上限で止めたときの表示（チャットの最後）
function budgetBoxHtml(c) {
  const h = c.budgetHold;
  if (!h || isChat(c)) return '';
  const l = budgetLimitsOf(c);
  const spent = Number(c.costUsd) || 0;
  const over = l.usd > 0 && spent >= l.usd;
  const value = over ? Budget.suggestRaise(spent, l.usd) : l.usd;
  const note = h.pending ? tr('次の作業（Pipeline の次の工程・追加指示など）は、まだ始めていません。') : h.stopped ? tr('エージェントを作業の途中で止めました。') : '';
  return `<div class="int-box budget-box">
    <b>${icon('pause')}${esc(tr('予算の上限に届いたので止めました'))}</b>
    <p class="small">${esc(tr('このタスクの金額: {spent}（上限 {limit}）', { spent: usdText(spent), limit: l.usd ? usdText(l.usd) : tr('なし') }))} ${esc(note)}</p>
    <p class="small">${esc(tr('新しい上限を入れて「上限を変えて続ける」を押すと、止めたところから続けます。0 にすると上限なしです。'))}</p>
    <div class="cf-actions"><label class="budget-raise">${esc(tr('新しい上限'))} $<input id="budgetRaise" type="number" min="0" step="0.5" value="${esc(value || 0)}" /></label><button class="btn primary" data-act="continueBudget">${icon('play')}${esc(tr('上限を変えて続ける'))}</button><button class="btn ghost" data-act="dismissBudget" title="${esc(tr('続けずに、この表示だけ消します（上限に届いたままなら、次に動かすときにまた止めます）'))}">${esc(tr('止めたままにする'))}</button></div>
  </div>`;
}

// タスクごとの上限を変えるダイアログ
// ---- タスクの振り返り（GIF・スライド。src/recap.js） ----
// 作業が終わった（レビュー待ち・完了・エラー）タスクだけ。会話は対象にしない
function canRecap(c) {
  return !!c && !isChat(c) && !!api.recap && ['review', 'done', 'failed'].includes(c.status);
}
const RECAP_HIDE_KEY = 'recapHide';
function recapHidePrefs() {
  try {
    const v = JSON.parse(localStorage.getItem(RECAP_HIDE_KEY) || '{}');
    return { hideCost: v.hideCost === true, hidePrompt: v.hidePrompt === true };
  } catch {
    return { hideCost: false, hidePrompt: false };
  }
}
function openRecapDialog(c) {
  const p = recapHidePrefs();
  openModal(
    `<h2>${icon('image')}${esc(tr('タスクの振り返り'))}</h2>
     <p class="muted small">${esc(tr('指示 → 主な操作 → 画面の変化 → マージ を、GIF とスライドにまとめます。PR の説明やチームへの共有、SNS への投稿に使えます。画面の比較で撮った画像がないときは、画面の変化の代わりに変更の要約を入れます。'))}</p>
     <label class="check"><input type="checkbox" id="rcHideCost" ${p.hideCost ? 'checked' : ''} /> ${esc(tr('費用を隠す'))}</label>
     <label class="check"><input type="checkbox" id="rcHidePrompt" ${p.hidePrompt ? 'checked' : ''} /> ${esc(tr('指示の本文を隠す（タイトルだけにする）'))}</label>
     <div id="rcPreview" class="recap-preview"></div>
     <div class="modal-actions">
       <button class="btn ghost" id="rcClose">${esc(tr('閉じる'))}</button>
       <button class="btn" id="rcShow" hidden>${esc(tr('PNG のフォルダを開く'))}</button>
       <button class="btn" id="rcSaveHtml" hidden>${esc(tr('スライドを保存…'))}</button>
       <button class="btn" id="rcSaveGif" hidden>${esc(tr('GIF を保存…'))}</button>
       <button class="btn primary" id="rcMake">${esc(tr('作る'))}</button>
     </div>`,
    () => {
      const draw = (r) => {
        const has = !!(r && r.gifUrl);
        $('rcPreview').innerHTML = has
          ? `<img src="${esc(r.gifUrl)}" alt="${esc(tr('振り返りの GIF'))}" /><div class="muted small">${esc(tr('GIF {size} · スライド {n} 枚 · {at}', { size: `${Math.max(1, Math.round(r.size / 1024))} KB`, n: r.slides.length, at: new Date(r.at).toLocaleString(I18n.locale()) }))}</div>`
          : '';
        for (const id of ['rcShow', 'rcSaveHtml', 'rcSaveGif']) $(id).hidden = !has;
        $('rcMake').textContent = has ? tr('作り直す') : tr('作る');
      };
      api.recapResult(c.id).then(draw).catch(() => draw(null));
      $('rcClose').onclick = closeModal;
      $('rcMake').onclick = async () => {
        const opts = { hideCost: $('rcHideCost').checked, hidePrompt: $('rcHidePrompt').checked };
        localStorage.setItem(RECAP_HIDE_KEY, JSON.stringify(opts));
        const r = await runBusy(tr('振り返りを作っています…'), () => api.recap(c.id, opts), tr('振り返りを作りました'));
        if (r && $('rcPreview')) draw(r);
      };
      const save = async (kind) => {
        const r = await run(() => api.recapSave(c.id, kind));
        if (r && r.path) toast(tr('{file} に保存しました', { file: r.path }), 'ok');
      };
      $('rcSaveGif').onclick = () => save('gif');
      $('rcSaveHtml').onclick = () => save('html');
      $('rcShow').onclick = () => run(() => api.recapShow(c.id));
    },
  );
}

function openBudgetDialog(c) {
  const s = state.board.settings;
  const own = (k) => (c[k] === undefined || c[k] === null ? '' : String(c[k]));
  const proj = tr('プロジェクトの設定: 金額 {usd}・時間 {min}', { usd: Budget.cleanUsd(s.budgetUsd) ? usdText(s.budgetUsd) : tr('上限なし'), min: Budget.cleanMinutes(s.budgetMinutes) ? tr('{m}分', { m: Budget.cleanMinutes(s.budgetMinutes) }) : tr('目安なし') });
  openModal(
    `<h2>${esc(tr('予算の上限'))}</h2>
     <p class="muted small">${esc(tr('空欄にすると、プロジェクトの設定に従います。0 にすると、このタスクだけ上限なしにします。'))}<br />${esc(proj)}</p>
     <label class="field"><span>${esc(tr('金額の上限（USD）。このタスクの金額が届いたら、エージェントを止めて確認します'))}</span><input id="bUsd" type="number" min="0" step="0.5" value="${esc(own('budgetUsd'))}" placeholder="${esc(tr('プロジェクトの設定'))}" /></label>
     <label class="field"><span>${esc(tr('時間の目安（分）。このタスクが動いた時間の合計が超えたら知らせます（止めません）'))}</span><input id="bMin" type="number" min="0" step="1" value="${esc(own('budgetMinutes'))}" placeholder="${esc(tr('プロジェクトの設定'))}" /></label>
     <div class="modal-actions"><button class="btn ghost" id="bCancel">${esc(tr('キャンセル'))}</button><button class="btn primary" id="bOk">${esc(tr('保存'))}</button></div>`,
    () => {
      $('bUsd').focus();
      $('bCancel').onclick = closeModal;
      $('bOk').onclick = () => {
        const val = (id) => ($(id).value.trim() === '' ? null : Number($(id).value));
        closeModal();
        run(() => api.setBudget(c.id, { usd: val('bUsd'), minutes: val('bMin') }));
      };
    },
  );
}

function interruptedBoxHtml(c) {
  const it = c.interrupted;
  const how = it.kind === 'queued' ? tr('待機中だった指示を、そのままもう一度渡して始めます。') : c.sessionId ? tr('同じ会話の続きとして、中断したところから作業を続けてもらいます。') : tr('最後に渡した指示で、もう一度始めます。');
  return tr('<div class="int-box">\n    <b>{v}アプリの終了で中断されました</b>{v2}\n    <p class="small">{how}別の指示で続けたいときは、下の欄から追加指示を送ってください。</p>\n    <div class="cf-actions"><button class="btn primary" data-act="resume">{v3}再開</button><button class="btn ghost" data-act="dismissInterrupted" title="再開せずに、中断の表示だけ消します">再開しない</button></div>\n  </div>', { v: (icon('pause')), v2: (it.at ? tr('<span class="muted small">（{at}）</span>', { at: esc(new Date(it.at).toLocaleString(I18n.locale())) }) : ''), how: (esc(how)), v3: (icon('play')) });
}

// 前回の終了で中断されたタスクがあれば、ボードの上に「すべて再開」を出す
function renderInterruptBanner() {
  const el = $('interruptBanner');
  const list = state.board.cards.filter(isInterrupted);
  if (!list.length || state.interruptDismissed) {
    el.classList.add('hidden');
    return;
  }
  el.innerHTML = tr('<span>{v}前回アプリを終了したときに、<b>{n} 件</b>のタスクが中断されました。</span>\n    <button class="btn small primary" id="resumeAllBtn">{v2}すべて再開</button>\n    <button class="btn small ghost" id="interruptLater">あとで</button>', { v: (icon('pause')), n: (list.length), v2: (icon('play')) });
  el.classList.remove('hidden');
  $('resumeAllBtn').onclick = () => runBusy(tr('タスクを再開しています…'), () => api.resumeAll().then((n) => tr('{n} 件のタスクを再開しました', { n }))).then((m) => m && toast(m, 'ok'));
  $('interruptLater').onclick = () => {
    state.interruptDismissed = true;
    renderInterruptBanner();
  };
}

// ---------------- 詳細パネル ----------------

// 作ったカードがまだ手元のボードに無ければ、ボードを読み直す。
// board:changed は少し遅れて届く（遠隔操作中はホストからの中継なので、遅れたり届かなかったりもする）ので、それを待たずに一覧へ出す
async function refreshBoardFor(ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  if (!list.length || list.every((id) => card(id))) return;
  const board = await run(() => api.getBoard());
  if (!board) return;
  state.board = board;
  renderBoard();
}

// 作ったカードを開く（一覧にまだ無ければ、読み直してから）
async function selectNew(id) {
  await refreshBoardFor(id);
  if (card(id)) select(id);
}

async function select(id, { subFrom = null } = {}) {
  // 別ウィンドウで出しているタスクは、そのウィンドウを前に出す
  if (state.poppedOut?.has(id)) return void focusPopout(id);
  // 別ウィンドウの中でほかのタスク（サブタスクなど）を開いたら、どのタスクを出しているかを本体に知らせる
  if (state.popoutId && id !== state.selected) api.setPopoutCard(id).catch(() => {});
  setView('kanban'); // 通知や履歴からスケジューラ画面で開いても、カードが見えるようにする
  state.selected = id;
  state.headSig = '';
  // サブタスクを親の「サブタスク」タブから開いたときは、閉じると親に戻る
  state.subFrom = subFrom && card(subFrom) ? subFrom : null;
  if (state.chatListOpen) closeModal();
  // 会話と、親の「サブタスク」タブから開いたサブタスクは、右からのスライドではなく、画面の中央にモーダルで開く
  const chatModal = !state.popoutId && (isChat(card(id)) || !!state.subFrom);
  $('detail').classList.toggle('as-modal', chatModal);
  $('detailBackdrop').classList.toggle('hidden', !chatModal);
  $('detail').classList.remove('hidden', 'closing');
  $('followInput').value = '';
  followAttach.clear();
  state.followSkill = null;
  state.followAgent = null; // 追加の指示で替えるエージェント・モデルも、開き直したら今のままに戻す
  state.followModel = null;
  // 質問への回答はチャットの最後に、承認はログの最後に出すので、そのときはそのタブで開く
  const need = hasChatActions(card(id)) ? 'chat' : hasLogActions(card(id)) ? 'log' : null;
  if (need && state.tab !== need) setTab(need);
  renderBoard();
  renderDetailHead();
  updateBtwTab(card(id));
  updateTabsFor(card(id));
  globalThis.TerminalView?.boardChanged(); // 画面下のターミナルのパネルの「このタスク」ボタン
  markSeenIfOpen();
  if (!state.logs.has(id)) {
    // 読み込みのあいだに logsVersion が進んでも、古いログを新しい版だと扱わない
    const seen = card(id) ? card(id).logsVersion : undefined;
    const logs = await readLogs(id, seen);
    // 新しい読みに引き継がれたら、捨てた結果では保存も描画もしない
    if (logs === 'superseded') return;
    // 配列が返ったときだけ保存する。失敗はマップに置かず、次に開いたときに読み直す。
    // 先に成功した読みを、あとから届いた失敗や古い結果で消さない
    if (Array.isArray(logs) && (!state.logs.has(id) || state.logsVersion.get(id) === seen)) {
      state.logs.set(id, logs);
      state.logsVersion.set(id, seen);
    }
  }
  if (card(id)) await ensureLogsFresh(card(id));
  // 読み直しているあいだに別のカードを開いていたら、そちらの描画を上書きしない
  if (state.selected !== id) return;
  renderDetailBody();
}

// 状態によって使えないタブは隠す（会話・git で管理していないフォルダ・開始前・動いていないときの btw。決め方は AppView.hiddenDetailTabs）
function updateTabsFor(c) {
  const hide = AppView.hiddenDetailTabs(c, { noRepo: isChat(c) || isNoGit(c) });
  document.querySelectorAll('#tabs .tab').forEach((t) => {
    if (t.dataset.tab !== 'subtasks') t.classList.toggle('hidden', hide.includes(t.dataset.tab));
  });
  if (hide.includes(state.tab)) setTab('chat');
  // 「サブタスク」タブは、サブタスクがあるタスクにだけ出す
  const subs = hasSubtasks(c);
  $('subtasksTab').classList.toggle('hidden', !subs);
  // 「画面」タブは、画面の比較を ON にしたプロジェクトか、前に撮った結果があるタスクにだけ出す
  const vc = CompareView.visible(c, state.board.settings) && !hide.includes('worktree');
  // 「動作確認」タブは、動作確認を ON にしたプロジェクトか、前に録画したタスクにだけ出す
  const av = VerifyView.visible(c, state.board.settings) && !hide.includes('worktree');
  $('verifyTab').classList.toggle('hidden', !av);
  if (!av && state.tab === 'verify') setTab('chat');
  $('compareTab').classList.toggle('hidden', !vc);
  if (!vc && state.tab === 'compare') setTab('chat');
  if (!subs && state.tab === 'subtasks') setTab('progress');
  if (subs && state.subTabFor === c.id) {
    state.subTabFor = null;
    setTab('subtasks');
  }
}

function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('#tabs .tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
  // 内蔵ブラウザは読み込み直さないよう、タブの中身（#detailBody）とは別の場所（#browserPane）に置いたままにする
  $('detailBody').classList.toggle('hidden', tab === 'browser');
  BrowserView.show(tab === 'browser' && !!state.selected);
}

function closeDetail() {
  // 別ウィンドウでは、詳細を閉じる＝ウィンドウを閉じる
  if (POPOUT_ID) return void api.closePopout().catch(() => window.close());
  state.selected = null;
  state.subFrom = null;
  BrowserView.show(false);
  const panel = $('detail');
  // スライドで開いているパネルは右へ抜けてから隠す（animationend で hidden にする）。モーダルはすぐ閉じる
  if (panel.classList.contains('as-modal')) panel.classList.add('hidden');
  else if (!panel.classList.contains('hidden')) panel.classList.add('closing');
  panel.classList.remove('as-modal');
  $('detailBackdrop').classList.add('hidden');
  renderBoard();
  globalThis.TerminalView?.boardChanged(); // 画面下のターミナルのパネルの「このタスク」ボタン
}
// 別ウィンドウで出しているタスクのウィンドウを前に出す
function focusPopout(id) {
  return run(() => api.openPopout(id));
}
// このタスクを別のウィンドウで開き、メインの詳細パネルは閉じてボードを見えるようにする
async function popOutDetail(id) {
  const r = await run(() => api.openPopout(id));
  if (!r) return;
  poppedOut.add(id); // popout:changed より先に押し直されても、もう1つ開かない
  if (state.selected === id) closeDetail();
}
// 別ウィンドウを閉じて、メインのウィンドウの詳細パネルで開き直す
function popInDetail() {
  run(() => api.closePopout({ back: true }));
}
// ✕・背景・ボードの余白・Esc で閉じる: 親から開いたサブタスクなら、親のタスクの詳細（サブタスクタブ）に戻る
function closeDetailOrBack() {
  const back = state.subFrom && card(state.subFrom) ? state.subFrom : null;
  if (!back) return closeDetail();
  state.subFrom = null;
  setTab('subtasks');
  select(back);
}

// Pipelineの工程の状態（ワークフロー表示用）
const RELAY_STATE = {
  pending: [tr('・{text}', { text: '' }), tr('待ち')],
  queued: ['…', tr('待機中')],
  running: ['▶', tr('実行中')],
  question: ['?', tr('質問中')],
  waiting: ['!', tr('承認待ち')],
  awaiting: ['?', tr('回答待ち')],
  spec: ['?', tr('仕様の確認')],
  conflict: ['!', tr('コンフリクト')],
  interrupted: ['‖', tr('中断')],
  stopped: ['■', tr('停止')],
  failed: ['✕', tr('失敗')],
  skipped: ['–', tr('スキップ')],
  done: ['✓', tr('完了')],
};
function relayStepState(c, i) {
  const r = c.relay;
  const ran = (r.history || []).some((h) => h.index === i);
  // 並列の枝を待っているあいだは、枝のタスクで動いている工程の状態を見せる
  if (r.waiting) {
    for (const id of r.waiting.children) {
      const k = state.board.cards.find((x) => x.id === id);
      if (k && k.relay && k.relay.index === i) return k.relay.atJoin ? 'done' : relayStepState(k, i);
    }
    return ran ? 'done' : 'pending';
  }
  // 分岐で飛ばした工程・Pipelineを終えたあとの、まだ動かしていない工程は「スキップ」
  if (i !== r.index) return ran ? 'done' : r.done ? 'skipped' : 'pending';
  const b = badgeFor(c)[0];
  if (b === 'review') return r.done || r.atJoin ? 'done' : 'stopped'; // 途中の工程で止まっている（停止したとき・分岐の行き先がないとき）
  if (b === 'todo') return 'pending';
  return RELAY_STATE[b] ? b : 'done';
}
function durText(ms) {
  if (!(ms > 0)) return '';
  // elapsed() の文言を切り取るのは、訳すと「分」が残らず壊れる。秒を除いた表示を別に作る
  const s = Math.floor(ms / 1000);
  if (s < 60) return tr('{s}秒', { s });
  if (s < 3600) return tr('{m}分', { m: (Math.floor(s / 60)) });
  return tr('{h}時間{m}分', { h: (Math.floor(s / 3600)), m: (Math.floor((s % 3600) / 60)) });
}
function hhmm(t) {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ボードのカード: 工程の数だけ区切った進み具合のバー
function relayBarHtml(c) {
  const r = c.relay;
  const segs = r.steps.map((st, i) => {
    const stt = relayStepState(c, i);
    return tr('<span class="rb-seg rs-{stt}" title="{n}. {label}（{who}）: {state}"></span>', {
      stt,
      n: i + 1,
      label: esc(FlowModel.displayText(st.label, 'step')),
      who: esc(whoShort(st.agent, st.persona)),
      state: esc(RELAY_STATE[stt][1]),
    });
  });
  return `<div class="relay-bar">${segs.join('')}</div>`;
}

// 分岐・並列・合流などの行き先。種別名と、それと同じ既定の名前は訳す。付けた名前はそのまま
function flowGoto(n) {
  if (!n || !n.type) return '';
  const typeName = FlowModel.TYPE_LABEL[n.type] || '';
  const shown = FlowModel.labelOf(n) || '';
  return tr('{v}「{v2}」へ', { v: tr(typeName), v2: FlowModel.displayText(shown, n.type) });
}

// 戻す地点。戻せるかの判定はしない（blocked と points は publicCards が渡す）
function rewindView(c) {
  const raw = c && c.rewind;
  const points = [];
  if (raw && typeof raw === 'object' && Array.isArray(raw.points)) {
    for (const p of raw.points) {
      if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id) continue;
      points.push({
        id: p.id,
        at: typeof p.at === 'number' && Number.isFinite(p.at) ? p.at : null,
        seq: typeof p.seq === 'number' && Number.isFinite(p.seq) ? p.seq : null,
        label: typeof p.label === 'string' ? p.label : '',
        stepIndex: Number.isInteger(p.stepIndex) && p.stepIndex >= 0 ? p.stepIndex : null,
        stepStart: p.stepStart === true,
        agent: typeof p.agent === 'string' ? p.agent : '',
      });
    }
  }
  const blocked = raw && typeof raw === 'object' && typeof raw.blocked === 'string' && raw.blocked.trim() ? raw.blocked.trim() : null;
  return { blocked, points };
}
// 工程の最初の実行。points は古い順。seq が小さいものを優先し、同じなら先に来たもの
function rewindStepPoint(points, stepIndex) {
  let best = null;
  for (const p of points || []) {
    if (!p.stepStart || p.stepIndex !== stepIndex) continue;
    if (!best) {
      best = p;
      continue;
    }
    const bs = best.seq == null ? Infinity : best.seq;
    const ps = p.seq == null ? Infinity : p.seq;
    if (ps < bs) best = p;
  }
  return best;
}
function rewindButtonHtml(point, verb, blocked) {
  const title = blocked ? ` title="${esc(blocked.replace(/\s+/g, ' ').trim())}"` : '';
  return tr('<button type="button" class="btn small ghost rw-btn" data-act="rewind" data-cp="{id}"{disabled}{title}>{verb}</button>', {
    id: esc(point.id),
    disabled: blocked ? ' disabled' : '',
    title,
    verb,
  });
}
function rewindStepHtml(view, stepIndex) {
  if (!view || !Array.isArray(view.points)) return '';
  const point = rewindStepPoint(view.points, stepIndex);
  if (!point) return '';
  return `<div class="rf-rewind">${rewindButtonHtml(point, tr('ここからやり直す'), view.blocked)}</div>`;
}
function rewindFlowNote(view, stepCount) {
  if (!view || !view.blocked) return '';
  const n = Number.isInteger(stepCount) && stepCount > 0 ? stepCount : 0;
  for (let i = 0; i < n; i++) {
    if (rewindStepPoint(view.points, i)) return tr('<p class="rf-rewind-note">{reason}</p>', { reason: esc(view.blocked) });
  }
  return '';
}
function rewindConfirmMessage(point) {
  const name = point && point.label ? tr('「{name}」', { name: point.label }) : tr('この時点');
  return tr('{name}に戻しますか？\nあとの変更は捨てられ、元に戻せません。戻したら、すぐに動き始めます。', { name });
}
async function rewindCard(c, checkpointId) {
  if (isBusy()) return;
  if (!c || typeof checkpointId !== 'string' || !checkpointId) return;
  const view = rewindView(c);
  if (view.blocked) return;
  const point = view.points.find((p) => p.id === checkpointId);
  if (!point) return;
  if (!confirm(rewindConfirmMessage(point))) return;
  await runBusy(tr('戻しています…'), () => api.rewind(c.id, point.id), tr('戻しました'));
}
// 進捗タブの「履歴」。points は古い順なので、画面では逆（新しい順）に出す
function rewindHistoryHtml(c) {
  const view = rewindView(c);
  if (!view.points.length) return '';
  const note = view.blocked ? tr('<p class="rw-blocked">{reason}</p>', { reason: esc(view.blocked) }) : '';
  const rows = view.points.slice().reverse().map((p) => {
    const bits = [];
    if (p.at != null) bits.push(`<span class="rw-t">${esc(hhmm(p.at))}</span>`);
    bits.push(`<span class="rw-x">${esc(p.label || tr('（名前なし）'))}</span>`);
    if (p.agent) bits.push(`<span class="rw-who">${esc(agentShort(p.agent))}</span>`);
    if (p.stepStart) bits.push(`<span class="rw-start">${esc(tr('工程の最初'))}</span>`);
    if (p.seq != null) bits.push(`<span class="rw-seq">#${esc(p.seq)}</span>`);
    return `<li><span class="rw-main">${bits.join('')}</span>${rewindButtonHtml(p, tr('ここに戻す'), view.blocked)}</li>`;
  }).join('');
  return tr('<section class="pg-sec pg-history"><div class="pg-sec-head"><b>{v}履歴</b> <span class="muted small">新しい順</span></div>{note}<ul class="pg-rewind">{rows}</ul></section>', { v: icon('clock'), note, rows });
}
// 同じ版の api.logs は1本だけ。run() は使わない（失敗のたびにトーストを出さない）。
// 失敗や配列でない結果は fail。別の版の読みが始まったあとの結果は superseded。
function readLogs(id, version) {
  const cur = state.logsLoading.get(id);
  if (cur && cur.version === version) return cur.promise;
  let done;
  const promise = new Promise((resolve) => { done = resolve; });
  const flight = { version, promise };
  state.logsLoading.set(id, flight);
  (async () => {
    let logs;
    try {
      logs = await api.logs(id);
    } catch {
      logs = undefined;
    }
    // 版が進んで別の読みに替わったときだけ、この結果は使わない
    if (state.logsLoading.get(id) !== flight) {
      done('superseded');
      return;
    }
    state.logsLoading.delete(id);
    done(Array.isArray(logs) ? logs : 'fail');
  })();
  return promise;
}
// logsVersion が変わっていたら、読み込み済みのログを取り直す。
// 同じ版の読みが既にあれば、その Promise を待つ。失敗したときはログも版も変えず、次の更新で静かにやり直す。
async function ensureLogsFresh(c) {
  if (!c || !state.logs.has(c.id)) return;
  if (state.logsVersion.get(c.id) === c.logsVersion) return;
  const version = c.logsVersion;
  const logs = await readLogs(c.id, version);
  if (logs === 'superseded' || !Array.isArray(logs)) return;
  const now = card(c.id);
  if (!now || now.logsVersion !== version) {
    if (now) await ensureLogsFresh(now);
    return;
  }
  state.logs.set(now.id, logs);
  state.logsVersion.set(now.id, version);
  afterLogsReloaded(now.id);
}
function afterLogsReloaded(id) {
  if (state.selected !== id) return;
  if (state.tab === 'log' || state.tab === 'chat') renderDetailBody();
  else if (state.tab === 'progress') {
    const body = $('detailBody');
    if (body) body.dataset.progressSig = '';
    scheduleProgress();
  }
}

// 詳細: Pipelineの工程をワークフローの形で見せる（状態・エージェント・時間・金額・前の工程の報告）
function relayFlowHtml(c) {
  if (!c.relay || isChat(c)) return '';
  const r = c.relay;
  const rw = rewindView(c);
  const hist = new Map((r.history || []).map((h) => [h.index, h])); // 同じ工程を何度か動かしたら、最後の回
  const runs = (i) => (r.history || []).filter((h) => h.index === i).length + (i === r.index && !r.waiting && !r.atJoin ? 1 : 0);
  const doneN = r.steps.filter((_, i) => relayStepState(c, i) === 'done').length;
  const loopN = Object.values(r.counts || {}).reduce((a, b) => a + b, 0);
  const nodes = r.steps.map((st, i) => {
    const stt = relayStepState(c, i);
    const [mark, label] = RELAY_STATE[stt]; // icon() を隠さないよう、別の名前にする
    // 今の工程は、今の回の情報を見せる（今の回は履歴にまだない。前の回の報告は残す）
    const h = i === r.index && !r.waiting && !r.atJoin ? null : hist.get(i);
    const prev = hist.get(i);
    const info = [];
    const n = runs(i);
    if (n > 1) info.push(tr('{n}回目', { n }));
    if (h) {
      if (h.startedAt && h.at) info.push(`${icon('clock')}${durText(h.at - h.startedAt) || tr('1分未満')}`);
      if (h.costUsd) info.push(`$${h.costUsd.toFixed(3)}`);
    } else if (i === r.index && r.stepStartedAt && !r.waiting) {
      if (stt === 'running') info.push(tr('{v}<span class="elapsed" data-since="{stepStartedAt}">{v2}</span>（{v3} から）', { v: (icon('clock')), stepStartedAt: (r.stepStartedAt), v2: (elapsed(r.stepStartedAt)), v3: (hhmm(r.stepStartedAt)) }));
      else info.push(tr('{v} に開始', { v: (hhmm(r.stepStartedAt)) }));
      const cost = (c.costUsd || 0) - (r.stepCostStart || 0);
      if (cost > 0) info.push(`$${cost.toFixed(3)}`);
    }
    // すぐあとが分岐の工程: 期待値ごとの行き先と、最後の判定の値・ループで戻った回数
    const judge = FlowModel.judgeOf(r.flow, st.id);
    const back = FlowModel.backEdges(r.flow);
    const tgt = (e) => {
      const n = FlowModel.nodeOf(r.flow, e.to);
      if (!n || n.type === 'end') return tr('終了');
      if (n.type === 'step') {
        const nstep = r.steps.findIndex((x) => x.id === n.id) + 1;
        return back.has(e.id) ? tr('工程{n}に戻る', { n: nstep }) : tr('工程{n}へ', { n: nstep });
      }
      return flowGoto(n);
    };
    const result = (i === r.index && r.lastResult) || (prev && prev.result);
    const judgeHtml = judge
      ? tr('<div class="rf-info">分岐「{label}」: {v}{v2}</div>', { label: (esc(FlowModel.shownLabel(judge.node))), v: (FlowModel.outEdges(r.flow, judge.node.id)
          .map((e) => `${esc(e.value || tr('それ以外'))}${e.value && e.else ? tr('（それ以外も）') : ''} → ${esc(tgt(e))}${back.has(e.id) && (r.counts || {})[e.id] ? tr('（戻った回数 {v}/{v2}）', { v: (r.counts[e.id]), v2: (e.maxLoops || 3) }) : ''}`)
          .join(tr(' ・ '))), v2: (result ? ` <span class="rf-verdict v-${result === 'fail' ? 'fail' : result === 'pass' ? 'pass' : 'other'}">${esc(result === 'fail' ? tr('差し戻し') : result === 'pass' ? tr('合格') : result)}</span>` : '') })
      : '';
    const key = `${c.id}:${i}`;
    const report = prev && String(prev.report || '').trim()
      ? tr('<details class="rf-report" data-rkey="{key}" {open}><summary>{summary}</summary><div class="rf-report-body">{report}</div></details>', { key: (esc(key)), open: (state.relayOpen.has(key) ? 'open' : ''), summary: ((r.history || []).filter((x) => x.index === i).length > 1 ? tr('最後に次の工程へ渡した報告') : tr('次の工程へ渡した報告')), report: (esc(prev.report)) })
      : '';
    return `<li class="rf-node rs-${stt} ${i === r.index && !r.waiting ? 'cur' : ''}">
      <span class="rf-dot">${mark}</span>
      <div class="rf-body">
        <div class="rf-head"><b>${i + 1}. ${esc(FlowModel.displayText(st.label, 'step'))}</b>${h && h.branch ? tr(' <span class="rf-branch">並列の枝</span>') : ''} <span class="rf-agent">${personaIcon(st.persona, st.agent)}${esc(whoLabel(st.agent, st.persona))}${st.model ? ` / ${esc(st.model)}` : ''}</span> <span class="rf-state">${label}</span></div>
        ${info.length ? `<div class="rf-info">${info.join(tr(' ・ '))}</div>` : ''}
        ${judgeHtml}
        ${st.instruction ? `<div class="rf-inst" title="${esc(st.instruction)}">${esc(st.instruction)}</div>` : ''}
        ${report}
        ${rewindStepHtml(rw, i)}
      </div>
    </li>`;
  });
  return tr('<div class="relay-flow"><div class="rf-title">{v}Pipeline{v2} <span class="muted small">{doneN}/{length} 工程が完了{v3}{v4}</span></div>{v5}<ol class="rf-list">{v6}</ol></div>', { v: (icon('pipeline')), v2: (r.pipeline && r.pipeline.name && r.pipeline.name !== 'Pipeline' ? tr('「{name}」', { name: esc(r.pipeline.name) }) : ''), doneN, length: (r.steps.length), v3: (loopN ? tr('・ループ {loopN} 回', { loopN }) : ''), v4: (r.limitReached ? tr('・ループの上限で終了') : ''), v5: (relayWaitHtml(c) + rewindFlowNote(rw, r.steps.length)), v6: (nodes.join('')) });
}

// ---------------- サブタスク ----------------
// 親のタスクのブランチから分けて動かし、終わったものから親のブランチにマージする。サブタスクのカードもボードに出し、親のカードと同じ色の帯と「親」の行で紐づきを示す
// サブタスクに分けられるタスクか（git のふつうのタスク。Pipeline・競争・会話・サブタスク自身は分けない）
const canHaveSubtasks = (c) => !!c && !isChat(c) && !isNoGit(c) && !c.relay && !c.compete && !c.subtaskOf;
const hasSubtasks = (c) => !!(c && c.subtasks && c.subtasks.items.length);
const subtaskParent = (c) => (c && c.subtaskOf ? card(c.subtaskOf.parent) || null : null);
// 親が残っているサブタスクのカード。ボードには出すが、列の移動・マージは親のサブタスクタブ（または「取り込む」）で行う
const isSubtaskChild = (c) => !!subtaskParent(c);
// サブタスクを動かしているあいだ（親は「実行中」の列に置く）
const subtasksRunning = (c) => !!(c && c.subtasks && c.subtasks.phase === 'run');
// 親のマージ・PR を止めているか（サブタスクが終わって、仕上げが済むまで）
const subtasksBlockMerge = (c) => !!(c && c.subtasks && (c.subtasks.phase === 'run' || (c.subtasks.phase === 'plan' && c.status !== 'todo')));
const hasSubtaskProposal = (c) => !!(c && c.subtaskProposal && (c.status === 'review' || c.status === 'failed'));
// 実装の前の計画が出て、人の OK・直す・やめるを待っているか
const hasPlanPending = (c) => !!(c && c.planGate && c.planGate.state === 'pending' && (c.status === 'review' || c.status === 'failed'));
// 計画を挟んだ理由（設定: 毎回 / リスクが高そう / カードで印を付けた）
function planReasonText(g) {
  if (!g) return '';
  if (g.reason === 'always') return tr('このプロジェクトでは、毎回計画を挟みます');
  if (g.reason === 'flagged') return tr('このタスクに「計画を見てから実装する」の印が付いています');
  const kinds = ((g.risk && g.risk.kinds) || []).map((k) => PLAN_RISK_LABEL[k] ? PLAN_RISK_LABEL[k]() : k);
  return tr('指示の文から、リスクが高そうなタスクと判定しました（{v}）', { v: kinds.join(tr('・')) });
}
const PLAN_RISK_LABEL = { migration: () => tr('マイグレーション'), delete: () => tr('データの削除'), auth: () => tr('認証'), money: () => tr('お金'), secret: () => tr('秘密情報'), config: () => tr('設定ファイル'), api: () => tr('公開 API') };
// 計画の確認の箱: 計画の文はその場で書き換えられる。指摘を書いて作り直してもらうこともできる
function planBoxHtml(c) {
  const g = c.planGate;
  const who = esc(agentShort(agentOf(c)));
  return tr('<div class="sub-box plan-box" id="planBox"><b>{v}{who} が、実装の前の計画を出しました（{n} 回目）</b>\n    <small>{reason}。計画を確かめて、OK なら実装に進みます。計画の文はここで直接書き換えられます（書き換えて OK すると、書き換えた計画で実装します）。</small>\n    <textarea id="planText" class="plan-text" rows="14" spellcheck="false">{text}</textarea>\n    <textarea id="planFeedback" class="plan-feedback" rows="2" placeholder="直してほしい点（「直してもらう」で、{who} に計画を作り直してもらいます）"></textarea>\n    <div class="d-actions"><button class="btn primary" data-sact="planOk">{v2}OK・この計画で実装する</button><button class="btn" data-sact="planRevise">直してもらう</button><button class="btn ghost" data-sact="planCancel">やめる</button></div></div>', { v: (icon('flag')), who, n: (g.round || 1), reason: (esc(planReasonText(g))), text: (esc(g.text || '')), v2: (icon('play')) });
}
async function planAction(c, act) {
  if (act === 'planOk') {
    const text = $('planText') ? $('planText').value : undefined;
    if (typeof text === 'string' && !text.trim()) return toast(tr('計画が空です'));
    return runBusy(tr('実装を始めています…'), () => api.approvePlan(c.id, text), tr('計画を OK しました。実装を始めます'));
  }
  if (act === 'planRevise') {
    const fb = $('planFeedback') ? $('planFeedback').value.trim() : '';
    if (!fb) {
      $('planFeedback')?.focus();
      return toast(tr('直してほしい点を書いてください'));
    }
    return runBusy(tr('計画を作り直してもらっています…'), () => api.revisePlan(c.id, fb), tr('計画を作り直してもらいます'));
  }
  if (act === 'planCancel') {
    if (!confirm(tr('実装をせずに、このタスクをやめます。よろしいですか？'))) return;
    return runBusy(tr('やめています…'), () => api.cancelPlan(c.id), tr('計画の段階でやめました'));
  }
}
// 親のブランチに取り込める状態のサブタスクか
function subtaskReady(k) {
  return !!k && !!k.worktreePath && (k.status === 'review' || k.status === 'failed') && !k.awaitingReply && !isSpecPending(k) && !k.conflict && !isInterrupted(k) && !(k.questions || []).length && !(k.permissions || []).length;
}
// サブタスクのカードの、親の一覧の項目
function subItemOf(k) {
  const p = subtaskParent(k);
  return p ? p.subtasks.items.find((x) => x.cardId === k.id) : null;
}
// 終わったら「取り込む」を押してからマージするサブタスクか（「確かめてからマージ」・サブタスクだけ開始したもの）
function subtaskChecked(k) {
  const p = subtaskParent(k);
  const item = subItemOf(k);
  return !!p && (p.subtasks.merge === 'review' || !!(item && item.manual));
}
// あなたの確認を待っているサブタスクか
function subtaskNeedsCheck(k) {
  return subtaskChecked(k) && !(k.subtaskOf && k.subtaskOf.approved) && subtaskReady(k) && k.status === 'review';
}
function subKids(c) {
  return c && c.subtasks ? c.subtasks.items.filter((x) => x.cardId && x.state === 'running').map((x) => card(x.cardId)).filter(Boolean) : [];
}
function subNeedsYou(c) {
  return subKids(c).some((k) => needsYou(k) || subtaskNeedsCheck(k));
}
const SUB_EXTRA_STATE = { check: ['!', tr('確認待ち')], merging: ['…', tr('マージ待ち')], mergedWait: ['✓', tr('取り込み済み')], closed: ['✓', tr('完了（取り込まず）')] };
const subStateInfo = (s) => SUB_EXTRA_STATE[s] || RELAY_STATE[s] || RELAY_STATE.pending;
// サブタスクひとつの状態（バーと進捗で共通）
function subItemState(c, x) {
  if (x.state === 'merged') return 'done';
  if (x.state === 'done') return 'closed';
  if (x.state === 'review') return 'mergedWait';
  if (x.state === 'skipped') return 'skipped';
  const k = x.cardId ? card(x.cardId) : null;
  if (x.state !== 'running' || !k) return 'pending';
  if (subtaskNeedsCheck(k)) return 'check';
  if (k.status === 'review' && subtaskReady(k)) return c.conflict && c.conflict.subtask === k.id ? 'conflict' : 'merging';
  const b = badgeFor(k)[0];
  if (b === 'todo') return 'queued';
  if (b === 'review') return 'stopped';
  return RELAY_STATE[b] ? b : 'running';
}
function subCounts(c) {
  const items = c.subtasks.items;
  const merged = items.filter((x) => x.state === 'merged').length;
  const closed = items.filter((x) => x.state === 'done').length;
  const skipped = items.filter((x) => x.state === 'skipped').length;
  const running = items.filter((x) => x.state === 'running' || x.state === 'review').length;
  // done: 完了の列に入っているもの（マージした・取り込まずに完了にした）
  return { total: items.length, merged, done: merged + closed, skipped, running, pending: items.length - merged - closed - skipped - running };
}
// サブタスクタブの列（ドラッグ&ドロップで状態を変える）
const SUB_COLUMNS = [
  { key: 'todo', label: tr('未着手') },
  { key: 'running', label: tr('作業中') },
  { key: 'review', label: tr('レビュー') },
  { key: 'done', label: tr('完了') },
];
function subItemColumn(x) {
  if (['merged', 'done', 'skipped'].includes(x.state)) return 'done';
  if (x.state === 'review') return 'review';
  if (x.state === 'pending') return 'todo';
  const k = x.cardId ? card(x.cardId) : null;
  return k && (k.status === 'review' || k.status === 'failed') ? 'review' : 'running';
}
// そのサブタスクを、その列へ動かせるか
function canDropSub(c, x, to) {
  if (!c || !x || c.status === 'running' || c.status === 'queued' || c.status === 'done') return false;
  const from = subItemColumn(x);
  if (from === to) return false;
  if (from === 'todo') return to === 'running' || (to === 'done' && c.status !== 'todo');
  if (c.status === 'todo') return false;
  if (from === 'review') return to === 'done' || (to === 'todo' && x.state === 'review');
  if (from === 'done') return to === 'todo' || (to === 'review' && x.state === 'merged' && !!x.merged);
  return false;
}
// 親のカードの今の段階
function subPhaseText(c) {
  const st = c.subtasks;
  const n = subCounts(c);
  if (st.phase === 'plan') return c.status === 'todo' ? tr('開始すると、順番（直列・並列）を決めてから動かします。サブタスクだけ開始することもできます') : tr('順番（直列・並列）を決めています');
  if (st.phase === 'done') return c.status === 'running' || c.status === 'queued' ? tr('すべて完了しました。全体の仕上げをしています') : tr('すべて完了しました');
  if (c.conflict && c.conflict.subtask) return c.conflict.inChild ? tr('サブタスクの側で、マージのコンフリクトを解消しています') : c.conflict.resolving ? tr('サブタスクのマージのコンフリクトを解消しています') : tr('サブタスクのマージでコンフリクトしています。チャットの「コンフリクト」の欄から解消してください');
  return st.auto === false
    ? tr('手で進めています ・ 作業中 {running}・あと {pending}', { running: n.running, pending: n.pending })
    : tr('作業中 {running}・あと {pending}', { running: n.running, pending: n.pending });
}
// ボードのカード: サブタスクの数だけ区切った進み具合のバー
function subtaskBarHtml(c) {
  const segs = c.subtasks.items.map((x) => {
    const s = subItemState(c, x);
    return `<span class="rb-seg rs-${s}" title="${esc(x.title)}: ${esc(subStateInfo(s)[1])}"></span>`;
  });
  return `<div class="relay-bar sub-bar">${segs.join('')}</div>`;
}
// ボードのカードに「サブタスク」を出す。手動のサブタスクと、Pipeline の並列の枝
function subtaskChipHtml(c) {
  if (c.subtaskOf) {
    const p = subtaskParent(c);
    return p ? tr('<span class="orch-chip sub" title="「{title}」のサブタスク">{v}サブタスク</span>', { title: (esc(p.title)), v: (icon('branch')) }) : '';
  }
  if (AppView.isPipelineSubtask(c)) {
    const p = card(c.relay.branchOf.parent);
    return p
      ? tr('<span class="orch-chip sub" title="「{title}」のサブタスク（Pipeline の並列の枝）">{v}サブタスク</span>', { title: esc(p.title), v: icon('branch') })
      : tr('<span class="orch-chip sub" title="Pipeline の並列の枝のサブタスク">{v}サブタスク</span>', { v: icon('branch') });
  }
  if (!c.subtasks) return '';
  const n = subCounts(c);
  const check = subKids(c).filter(subtaskNeedsCheck).length;
  return tr('<span class="orch-chip sub" title="サブタスクに分けて進めています（{v}）">{v2}サブタスク {done}/{skipped} 完了{v3}</span>', { v: (esc(subPhaseText(c))), v2: (icon('branch')), done: (n.done), skipped: (n.total - n.skipped), v3: (check ? tr('・確認待ち {check}', { check }) : '') });
}
// 親子の色: 親のカードの ID から色を決め、親とそのサブタスク（Pipeline の並列の枝も）のカードの左の帯にそろえて出す
function familyColor(id) {
  let h = 0;
  for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 70% 55%)`;
}
// サブタスク・並列の枝の親のカード（親がボードにいなければ null）
function boardParentOf(c) {
  if (!c) return null;
  if (c.subtaskOf) return subtaskParent(c);
  if (AppView.isPipelineSubtask(c)) return card(c.relay.branchOf.parent) || null;
  return null;
}
// カードが親子のどちらか: { child, parent, color }。サブタスクを動かしている（動かした）親も色を付ける
function familyOf(c) {
  const p = boardParentOf(c);
  if (p) return { child: true, parent: p, color: familyColor(p.id) };
  const kids = state.board.cards.some((k) => k !== c && boardParentOf(k) === c);
  return kids ? { child: false, parent: c, color: familyColor(c.id) } : null;
}
// サブタスクのカードの「親」の行（押すと親のタスクを開く）
function parentRowHtml(p) {
  const title = p.issue ? `${IssueRef.keyOf(p.issue)} ${IssueRef.stripKey(p.title, p.issue)}` : p.title;
  return tr('<div class="card-parent" data-open-card="{id}" title="親のタスクを開く: {title}"><span class="fam-dot"></span><span class="cp-label">親</span><span class="cp-title">{title}</span></div>', { id: esc(p.id), title: esc(title) });
}
// サブタスクのタスク: 親のタスクと、マージのしかた（進捗タブに出す）
function subtaskChildHtml(c) {
  const p = subtaskParent(c);
  if (!p) return '';
  const how = subtaskChecked(c)
    ? tr('「<a href="#" data-open-card="{id}">{title}</a>」のサブタスクです。ブランチ {branch} から分けて作業し、終わったら、確かめてから（「取り込む」を押してから）親のブランチにマージします。', { id: esc(p.id), title: esc(p.title), branch: esc(p.branch || '') })
    : tr('「<a href="#" data-open-card="{id}">{title}</a>」のサブタスクです。ブランチ {branch} から分けて作業し、終わったら自動で親のブランチにマージします。', { id: esc(p.id), title: esc(p.title), branch: esc(p.branch || '') });
  return `<div class="sub-box"><div class="rh-row">${icon('branch')}<span>${how}</span></div>\n    ${subtaskApproveHtml(c)}</div>`;
}
// サブタスクのタスク: 確かめてから取り込むときの「親のタスクに取り込む」（チャットの最後と進捗タブに出す）
function subtaskApproveHtml(c) {
  if (!subtaskNeedsCheck(c)) return '';
  return tr('<div class="d-actions"><button class="btn primary" data-sact="approve" data-sid="{id}">{v}親のタスクに取り込む</button><small class="muted">差分タブで変更を確かめてから取り込んでください。直してほしいときは、下の欄から追加の指示を送れます。</small></div>', { id: (esc(c.id)), v: (icon('merge')) });
}
// サブタスクを任せるエージェントを選ぶ欄（空は親と同じエージェント。使うエージェントと、元の CLI が使う設定のカスタムエージェント）
function subAgentSelectHtml(x) {
  const on = enabledAgents();
  const cur = x.delegate || '';
  const opts = [`<option value="">${esc(tr('親と同じエージェント'))}</option>`];
  for (const a of on) opts.push(`<option value="${esc(a)}"${cur === a ? ' selected' : ''}>${esc(agentLabel(a))}${cur === a && x.model ? esc(tr('（{model}）', { model: x.model })) : ''}</option>`);
  for (const ca of customAgents().filter((ca) => on.includes(ca.agent))) {
    const ref = `${CUSTOM_PREFIX}${ca.id}`;
    opts.push(`<option value="${esc(ref)}"${cur === ref ? ' selected' : ''}>${esc(whoLabel(ca.agent, ca))}</option>`);
  }
  // 今は選べないもの（消した・使わない設定にした）も、選んだままなら残しておく
  if (cur && !on.includes(cur) && !customAgents().some((ca) => `${CUSTOM_PREFIX}${ca.id}` === cur && on.includes(ca.agent))) opts.push(`<option value="${esc(cur)}" selected>${esc(cur)}</option>`);
  return `<select class="sub-agent" title="${esc(tr('このサブタスクを任せるエージェント'))}" data-delegate="${esc(cur)}" data-model="${esc(x.model || '')}">${opts.join('')}</select>`;
}
// まだ始めていないサブタスクを任せるエージェントの呼び名（任せる先がなければ空）
function delegateShort(x) {
  if (!x || !x.delegate) return '';
  if (isCustomRef(x.delegate)) {
    const ca = findCustomAgent(x.delegate);
    return ca ? ca.name : '';
  }
  return x.model ? tr('{name}（{model}）', { name: agentShort(x.delegate), model: x.model }) : agentShort(x.delegate);
}
// サブタスクの一覧を編集する欄（提案を直す・開始前に決める）
function subRowHtml(x, title = new Map(), showAfter = false) {
  return tr('<div class="sub-row" data-key="{v}" data-after="{v2}" data-issue="{v3}">\n      <div class="sub-row-head"><input class="sub-title" placeholder="サブタスクの名前" value="{v4}" />{v5}<button class="icon" type="button" data-sact="remove" title="このサブタスクを外す">✕</button></div>\n      <textarea class="sub-prompt" rows="3" placeholder="このサブタスクでやること">{v6}</textarea>\n      {v7}\n    </div>', { v: (esc(x.key || '')), v2: (esc(JSON.stringify(x.after || []))), v3: (esc(x.issue ? JSON.stringify(x.issue) : '')), v4: (esc(x.title || '')), v5: (x.issue ? `<span class="muted small">${esc(IssueRef.keyOf(x.issue))}</span>` : '') + subAgentSelectHtml(x), v6: (esc(x.prompt || '')), v7: (showAfter && x.after && x.after.length ? tr('<small class="muted">{v} のあとに始めます</small>', { v: quoteNames(x.after.map((a) => esc(title.get(a) || a))) }) : '') });
}
function subEditorHtml(items, { showAfter = false } = {}) {
  const title = new Map(items.map((x) => [x.key, x.title]));
  return tr('<div class="sub-editor"><div class="sub-rows">{v}</div><button class="btn small" type="button" data-sact="add">{v2}サブタスクを足す</button></div>', { v: (items.map((x) => subRowHtml(x, title, showAfter)).join('')), v2: (icon('plus')) });
}
function subRowsFrom(root) {
  return [...root.querySelectorAll('.sub-row')]
    .map((r, i) => {
      let after = [];
      let issue = null;
      try {
        after = JSON.parse(r.dataset.after || '[]');
        issue = r.dataset.issue ? JSON.parse(r.dataset.issue) : null;
      } catch {
        /* 読めなければ無し */
      }
      const keep = new Set([...root.querySelectorAll('.sub-row')].map((x) => x.dataset.key).filter(Boolean));
      const sel = r.querySelector('.sub-agent');
      const delegate = sel ? sel.value : '';
      // モデルは、任せる先を変えなかったときだけ引き継ぐ（「claude-opus」の opus など）
      const model = sel && delegate && delegate === sel.dataset.delegate ? sel.dataset.model : '';
      return { key: r.dataset.key || `n${i + 1}`, title: r.querySelector('.sub-title').value.trim(), prompt: r.querySelector('.sub-prompt').value.trim(), after: after.filter((a) => keep.has(a)), ...(issue ? { issue } : {}), ...(delegate ? { delegate } : {}), ...(model ? { model } : {}) };
    })
    .filter((x) => x.title || x.prompt);
}
function subMergeSelectHtml(id, value) {
  return tr('<label class="field sub-merge"><span>サブタスクが終わったら</span><select id="{id}"><option value="auto"{v}>自動で親のブランチにマージする</option><option value="review"{v2}>確かめてからマージする（サブタスクごとに「取り込む」を押す）</option></select></label>', { id, v: (value !== 'review' ? ' selected' : ''), v2: (value === 'review' ? ' selected' : '') });
}
// サブタスクの提案: 直してから「サブタスクでやる」か、「分けずに進める」
function subtaskProposalHtml(c) {
  const who = esc(agentShort(agentOf(c)));
  const items = c.subtaskProposal.items;
  return tr('<div class="sub-box sub-proposal" id="subProposal"><b>{v}{who} が、{n} 個のサブタスクに分けて進めることを提案しています</b>\n    <small>それぞれ、このタスクのブランチから分けたブランチで別のエージェントが作業し、終わったものからこのブランチにマージします。すべてマージしたら、{who} が全体を仕上げてからレビューに回します。名前や指示は直せます。</small>\n    {v2}\n    {v3}\n    {v4}\n    <div class="d-actions"><button class="btn primary" data-sact="accept">{v5}サブタスクでやる</button><button class="btn" data-sact="decline">分けずに進める</button></div>\n    <small>ほかの分け方にしてほしいときは、下の欄に文章で書いて送ってください。</small></div>', { v: (icon('branch')), who, n: (items.length), v2: (subEditorHtml(items, { showAfter: true })), v3: (subMergeSelectHtml('subMerge', (state.board.settings || {}).subtaskMerge)), v4: (c.issue && issueProviderInfo(IssueRef.providerOf(c.issue)).canSubIssue ? tr('<label class="check"><input type="checkbox" id="subIssues" /> {label} にもサブIssue を作って、{key} にぶら下げる</label>', { label: (esc(issueProviderInfo(IssueRef.providerOf(c.issue)).label)), key: (esc(IssueRef.keyOf(c.issue))) }) : ''), v5: (icon('play')) });
}
// サブタスク1つの金額（動いているものはカードの、終わったものは記録した金額）
function subItemCost(x) {
  const k = x.cardId && x.state === 'running' ? card(x.cardId) : null;
  return (k ? k.costUsd : x.costUsd) || 0;
}
// 親のタスクとサブタスクを合わせた金額
function subTotalCost(c) {
  return (c.subtasks ? c.subtasks.items : []).reduce((sum, x) => sum + subItemCost(x), c.costUsd || 0);
}
const subDonePct = (n) => (n.total - n.skipped ? Math.round((n.done / (n.total - n.skipped)) * 100) : 0);
// 進捗タブ: サブタスクのタスクなら親のタスクとマージのしかた、親のタスクなら全体の進み具合と今動いているサブタスク
function subtaskProgressHtml(c) {
  if (c.subtaskOf) {
    const p = subtaskParent(c);
    return p ? `<section class="pg-sec">${subtaskChildHtml(c)}</section>` : '';
  }
  if (!hasSubtasks(c)) return '';
  const n = subCounts(c);
  const pct = subDonePct(n);
  const counts = joinMid([
    n.done ? tr('完了 {n}', { n: n.done }) : '',
    n.running ? tr('作業中 {n}', { n: n.running }) : '',
    n.pending ? tr('未着手 {n}', { n: n.pending }) : '',
    n.skipped ? tr('破棄 {n}', { n: n.skipped }) : '',
  ].filter(Boolean));
  const active = c.subtasks.items.filter((x) => x.state === 'running' || x.state === 'review').map((x) => {
    const [mark, label] = subStateInfo(subItemState(c, x));
    return `<li><span class="td-mark" title="${esc(label)}">${mark}</span><span class="td-text">${esc(x.title)}</span> <span class="muted small">${esc(label)}</span></li>`;
  });
  return tr('<section class="pg-sec"><div class="pg-sec-head"><b>全体の進捗</b> <span class="muted small">サブタスク {done}/{skipped} 完了（{pct}%）</span></div>\n    <div class="pg-bar" title="{pct}%"><span style="width:{pct}%"></span></div>\n    <div class="muted small">{counts} ・ {v}</div>\n    {v2}\n  </section>', { done: (n.done), skipped: (n.total - n.skipped), pct, counts: (esc(counts)), v: (esc(subPhaseText(c))), v2: (active.length ? `<ul class="pg-todos pg-active">${active.join('')}</ul>` : '') });
}
// サブタスクのフローチャート（読み取り専用）: 開始 → サブタスク（並列は横に並べ、順番は線でつなぐ）→ 終了
// 状態の色は Pipeline のフローチャートと同じ。サブタスクをクリックすると詳細を開く（bindSubChart）
const SUB_DONE_LIKE = new Set(['mergedWait', 'closed']);
function subtaskChartHtml(c) {
  if (!hasSubtasks(c) || typeof FlowView === 'undefined' || !FlowView.subtaskFlow) return '';
  const st = c.subtasks;
  const flow = FlowView.subtaskFlow(st.items);
  const states = new Map();
  const byNode = new Map();
  for (const x of st.items) {
    const id = FlowView.subNodeId(x.key);
    byNode.set(id, x);
    states.set(id, subItemState(c, x));
  }
  const started = st.phase !== 'plan' || st.items.some((x) => x.state !== 'pending');
  states.set('__start', started ? 'done' : 'pending');
  states.set('__end', st.phase === 'done' ? (c.status === 'running' || c.status === 'queued' ? 'running' : 'done') : 'pending');
  const marks = {};
  const labels = {};
  for (const [k, [m, l]] of Object.entries({ ...RELAY_STATE, ...SUB_EXTRA_STATE })) (marks[k] = m), (labels[k] = l);
  const svg = FlowView.html(flow, states, {
    marks,
    labels,
    doneLike: SUB_DONE_LIKE,
    zoom: state.chartZoom,
    ariaLabel: tr('サブタスクのフローチャート'),
    stepInfo: (n) => {
      const x = byNode.get(n.id);
      if (!x) return {};
      const k = x.cardId && x.state === 'running' ? card(x.cardId) : null;
      const who = k ? whoShort(agentOf(k), k.persona) : x.agent ? agentShort(x.agent) : delegateShort(x);
      return { title: x.title, sub: who, tip: [who, k && k.lastMessage ? plainText(k.lastMessage) : ''].filter(Boolean).join('\n') };
    },
  });
  if (!svg) return '';
  return tr('<div class="pg-chart-wrap sub-chart"><div class="pg-chart">{svg}</div><div class="zoom-host">{v}</div></div><div class="pg-legend muted small"><span class="lg lg-done">完了</span><span class="lg lg-run">実行中</span><span class="lg lg-warn">止まっている・待っている</span><span class="lg lg-pending">これから</span><span class="lg lg-skip">スキップ</span> ・ サブタスクをクリックすると詳細を開きます</div>', { svg, v: chartZoomBar() });
}
function subtaskChartSectionHtml(c) {
  const chart = subtaskChartHtml(c);
  return chart ? tr('<section class="pg-sec"><div class="pg-sec-head"><b>{v}サブタスクのフローチャート</b></div>{chart}</section>', { v: icon('pipeline'), chart }) : '';
}
// フローチャートのサブタスクをクリックすると、サブタスクの詳細を開く（描き直すたびに付け直す）
function bindSubChart(c, view) {
  view.querySelectorAll('.sub-chart .fv-node.t-step[data-node]').forEach((g) => {
    g.style.cursor = 'pointer';
    g.onclick = () => {
      const p = card(c.id);
      const key = String(g.dataset.node || '').replace(/^s:/, '');
      const x = p && p.subtasks ? p.subtasks.items.find((y) => y.key === key) : null;
      if (x) openSubtaskDetail(p, x);
    };
  });
}
// チャットの最後: サブタスクを動かしているあいだの進み具合と、サブタスクタブへのボタン
function subtaskChatBoxHtml(c) {
  if (!hasSubtasks(c) || c.subtaskOf) return '';
  const st = c.subtasks;
  if (st.phase === 'plan' && c.status === 'todo') return '';
  const n = subCounts(c);
  const pct = subDonePct(n);
  return tr('<div class="sub-box sub-chat-box"><div class="pg-sec-head"><b>{v}サブタスク {done}/{total} 完了（{pct}%）</b> <span class="muted small">{phase}</span></div>\n    <div class="pg-bar" title="{pct}%"><span style="width:{pct}%"></span></div>\n    <div class="d-actions"><button class="btn small" data-sact="openTab" type="button">{v2}サブタスクの進捗を見る</button></div></div>', { v: icon('branch'), done: n.done, total: n.total - n.skipped, pct, phase: esc(subPhaseText(c)), v2: icon('pipeline') });
}
// サブタスクタブを開く
function openSubtasksTab() {
  setTab('subtasks');
  renderDetailHead();
  renderDetailBody();
}
// サブタスクタブ: サブタスクの一覧（状態・担当・金額・マージしたものの報告）
function subtaskListHtml(c) {
  if (!hasSubtasks(c)) return '';
  const n = subCounts(c);
  const st = c.subtasks;
  const pct = subDonePct(n);
  const auto = st.phase === 'run' && st.auto === false && n.pending && c.status !== 'running' && c.status !== 'queued' && !c.conflict
    ? tr(' <button class="btn small" data-sact="auto" type="button" title="まだ始めていないサブタスクを、順番（目安）どおりに自動で始めます">{v}残りを自動で進める</button>', { v: (icon('play')) })
    : '';
  return tr('<section class="pg-sec"><div class="pg-sec-head"><b>{v}サブタスク</b> <span class="muted small">{done}/{skipped} 完了{v2}{v3} ・ {v4} ・ {v5}</span>{auto}</div>\n    <div class="pg-bar" title="{pct}%"><span style="width:{pct}%"></span></div>\n    {v6}</section>', { v: (icon('branch')), done: (n.done), skipped: (n.total - n.skipped), v2: (n.merged !== n.done ? tr('（マージ {merged}）', { merged: (n.merged) }) : ''), v3: (n.skipped ? tr('・破棄 {skipped}', { skipped: (n.skipped) }) : ''), v4: (esc(subPhaseText(c))), v5: (st.merge === 'review' ? tr('確かめてからマージ') : tr('自動でマージ')), auto, pct, v6: (subBoardHtml(c)) }) + subtaskChartSectionHtml(c);
}
// サブタスクタブ: サブタスクのかんばん（未着手 / 作業中 / レビュー / 完了）
function subBoardHtml(c) {
  const st = c.subtasks;
  const title = new Map(st.items.map((x) => [x.key, x.title]));
  const startable = c.status !== 'running' && c.status !== 'queued' && c.status !== 'done' && !c.conflict;
  const cols = SUB_COLUMNS.map((col) => {
    const items = st.items.filter((x) => subItemColumn(x) === col.key);
    const rows = items.map((x) => {
      const s = subItemState(c, x);
      const [mark, label] = subStateInfo(s);
      const k = x.cardId && x.state === 'running' ? card(x.cardId) : null;
      const info = [];
      if (x.issue) info.push(`<a class="issue-chip" data-url="${esc(x.issue.url)}">${esc(IssueRef.keyOf(x.issue))}</a>`);
      if (x.after && x.after.length) info.push(tr('<span class="muted small" title="自動で進めるときの順番です。サブタスクだけ開始するときは、順番に関係なく始められます">{v} のあと（目安）</span>', { v: quoteNames(x.after.map((a) => esc(title.get(a) || a))) }));
      if (x.manual) info.push(tr('<span class="muted small">個別に開始</span>'));
      if (k) info.push(`<span class="rf-agent">${personaIcon(k.persona, agentOf(k))}${esc(whoShort(agentOf(k), k.persona))}</span>`);
      else if (x.agent) info.push(`<span class="rf-agent">${esc(agentShort(x.agent))}</span>`);
      const cost = k ? k.costUsd : x.costUsd;
      if (cost) info.push(`<span class="muted small">$${cost.toFixed(3)}</span>`);
      const name = esc(x.title);
      const acts = [];
      if (x.state === 'pending' && startable) acts.push(tr('<button class="btn small" data-sact="startOne" data-key="{key}" type="button" title="ほかのサブタスクは動かさずに、このサブタスクだけを開始します">{v}開始</button>', { key: (esc(x.key)), v: (icon('play')) }));
      if (s === 'conflict') acts.push(tr('<button class="btn small primary" data-sact="openSub" data-key="{key}" type="button" title="親のブランチへのマージでコンフリクトしています。開いて解消のしかたを選びます">{v}コンフリクトを解消</button>', { key: (esc(x.key)), v: (icon('alert')) }));
      if (k && subtaskNeedsCheck(k)) acts.push(tr('<button class="btn small primary" data-sact="approve" data-sid="{id}" type="button" title="差分を確かめたら、親のタスクのブランチに取り込みます">{v}取り込む</button>', { id: (esc(k.id)), v: (icon('merge')) }));
      const msg = k && k.lastMessage ? `<div class="rf-info">${esc(plainText(k.lastMessage))}</div>` : '';
      const rkey = `${c.id}:sub:${x.key}`;
      const report = x.report && !k ? tr('<details class="rf-report" data-rkey="{rkey}" {v}><summary>サブタスクの報告</summary><div class="rf-report-body">{report}</div></details>', { rkey: (esc(rkey)), v: (state.relayOpen.has(rkey) ? 'open' : ''), report: (esc(x.report)) }) : '';
      const drag = SUB_COLUMNS.some((to) => canDropSub(c, x, to.key));
      return tr('<div class="sb-item rs-{s}" draggable="{drag}" data-key="{key}" title="クリックで詳細を開きます{v}"><div class="sb-head"><span class="rf-dot" title="{label}">{mark}</span><b>{name}</b></div><div class="sb-info"><span class="rf-state">{label}</span>{v2}</div>{msg}{v3}{report}</div>', { s, drag, key: (esc(x.key)), v: (drag ? tr('（ドラッグで状態を変えられます）') : ''), label: (esc(label)), mark, name, v2: (info.join('')), msg, v3: (acts.length ? `<div class="sb-acts">${acts.join('')}</div>` : ''), report });
    });
    return `<div class="sb-col" data-scol="${col.key}"><div class="sb-col-head"><span>${col.label}</span><span class="count">${items.length}</span></div><div class="sb-items">${rows.join('') || tr('<div class="col-empty">なし</div>')}</div></div>`;
  });
  return `<div class="sub-board">${cols.join('')}</div>`;
}
// サブタスクのかんばんのドラッグ&ドロップ（描き直すたびに付け直す）
function bindSubBoard(c, view) {
  const board = view.querySelector('.sub-board');
  if (!board) return;
  let dragKey = null;
  const itemOf = (key) => (card(c.id)?.subtasks?.items || []).find((x) => x.key === key);
  board.addEventListener('dragstart', (e) => {
    const el = e.target.closest('.sb-item');
    if (!el) return;
    dragKey = el.dataset.key;
    e.dataTransfer.setData('text/plain', dragKey);
  });
  board.addEventListener('dragend', () => {
    dragKey = null;
    board.querySelectorAll('.sb-col.drop').forEach((x) => x.classList.remove('drop'));
  });
  board.addEventListener('dragover', (e) => {
    const col = e.target.closest('.sb-col');
    if (col && canDropSub(card(c.id), itemOf(dragKey), col.dataset.scol)) {
      e.preventDefault();
      col.classList.add('drop');
    }
  });
  board.addEventListener('dragleave', (e) => {
    const col = e.target.closest('.sb-col');
    if (col && !col.contains(e.relatedTarget)) col.classList.remove('drop');
  });
  board.addEventListener('drop', (e) => {
    const col = e.target.closest('.sb-col');
    if (!col) return;
    e.preventDefault();
    col.classList.remove('drop');
    const key = e.dataTransfer.getData('text/plain');
    dragKey = null;
    moveSubTo(card(c.id), itemOf(key), col.dataset.scol);
  });
  // カードをクリックすると、サブタスクの詳細をモーダルで開く（ボタン・リンク・報告の開け閉めは除く）
  board.addEventListener('click', (e) => {
    if (e.target.closest('button, a, details, summary, input, textarea, select')) return;
    const el = e.target.closest('.sb-item');
    if (!el) return;
    const p = card(c.id);
    const x = itemOf(el.dataset.key);
    if (p && x) openSubtaskDetail(p, x);
  });
}
// サブタスクの詳細: カードがある（作業中・レビュー）ときは、タスクの詳細と同じものをモーダルで開く。
// 閉じると親のタスクの詳細（サブタスクタブ）に戻る。カードがない（未着手・完了）ときは、やることと報告をモーダルで見せる
// 未着手のサブタスクは「編集」で名前とやることを変えられる（editing: true で入力欄を出す）
function openSubtaskDetail(p, x, { editing = false } = {}) {
  const k = x.cardId && x.state === 'running' ? card(x.cardId) : null;
  if (k) return select(k.id, { subFrom: p.id });
  const editable = x.state === 'pending';
  if (!editable) editing = false;
  const [mark, label] = subStateInfo(subItemState(p, x));
  const title = new Map(p.subtasks.items.map((y) => [y.key, y.title]));
  const startable = x.state === 'pending' && p.status !== 'running' && p.status !== 'queued' && p.status !== 'done' && !p.conflict;
  const rows = [tr('<dt>状態</dt><dd><span class="rf-state">{label}</span></dd>', { label: (esc(label)) })];
  if (x.issue) rows.push(`<dt>Issue</dt><dd><a class="issue-chip" data-url="${esc(x.issue.url)}">${esc(IssueRef.keyOf(x.issue))}</a> ${esc(x.issue.title || '')}</dd>`);
  if (x.after && x.after.length) rows.push(tr('<dt>順番（目安）</dt><dd>{v} のあと</dd>', { v: quoteNames(x.after.map((a) => esc(title.get(a) || a))) }));
  if (x.agent) rows.push(tr('<dt>エージェント</dt><dd>{v}</dd>', { v: (esc(agentLabel(x.agent))) }));
  if (x.branch) rows.push(tr('<dt>ブランチ</dt><dd>{branch}</dd>', { branch: (esc(x.branch)) }));
  if (x.merged) rows.push(tr('<dt>マージ</dt><dd>親のブランチ {v} にマージ済み{v2}</dd>', { v: (esc(p.branch || '')), v2: (x.mergedAt ? tr('（{at}）', { at: esc(hhmm(x.mergedAt)) }) : '') }));
  if (x.costUsd) rows.push(tr('<dt>コスト</dt><dd>${v}</dd>', { v: (x.costUsd.toFixed(3)) }));
  openModal(
    tr('<div class="sub-modal rs-{v}">\n      <div class="d-title-row"><span class="rf-dot" title="{label}">{mark}</span>{v2}<button class="icon" id="subModalClose" title="閉じる">✕</button></div>\n      <p class="muted small">「{title}」のサブタスク{v3}</p>\n      <dl class="d-meta">{v4}</dl>\n      <div class="pg-sec-head"><b>やること</b></div>\n      {v5}\n      {v6}\n      <div class="modal-actions">{v7}</div>\n    </div>', { v: (subItemState(p, x)), label: (esc(label)), mark, v2: (editing ? tr('<input id="subEditTitle" class="sub-edit-title" placeholder="サブタスクの名前" value="{title}" />', { title: (esc(x.title)) }) : `<h2 class="d-title">${esc(x.title)}</h2>`), title: (esc(p.title)), v3: (x.state === 'pending' ? tr('です。まだ始めていません') : tr('です。作業は終わっていて、サブタスクのカードは片付けました')), v4: (rows.join('')), v5: (editing ? tr('<textarea id="subEditPrompt" class="sub-edit-prompt" rows="14" placeholder="このサブタスクでやること（Markdown で書けます）">{v}</textarea>', { v: (esc(x.prompt || '')) }) : x.prompt ? mdHtml(x.prompt) : tr('<p class="muted small">（書かれていません）</p>')), v6: (x.report && !editing ? tr('<div class="pg-sec-head"><b>サブタスクの報告</b></div>{v}', { v: (mdHtml(x.report)) }) : ''), v7: (editing
          ? tr('<button class="btn primary" id="subModalSave">保存</button><button class="btn ghost" id="subModalCancel">やめる</button>')
          : tr('{v}{v2}<button class="btn ghost" id="subModalOk">閉じる</button>', { v: (editable ? tr('<button class="btn" id="subModalEdit" title="サブタスクの名前とやることを変えます">{v}編集</button>', { v: (icon('note')) }) : ''), v2: (startable ? tr('<button class="btn primary" id="subModalStart" title="ほかのサブタスクは動かさずに、このサブタスクだけを開始します">{v}このサブタスクだけ開始</button>', { v: (icon('play')) }) : '') })) }),
    () => {
      $('subModalClose').onclick = closeModal;
      if (editing) {
        $('subEditTitle').focus();
        $('subModalCancel').onclick = () => openSubtaskDetail(p, x);
        $('subModalSave').onclick = async () => {
          const saved = await runBusy(tr('保存しています…'), () => api.editSubtask(p.id, x.key, { title: $('subEditTitle').value, prompt: $('subEditPrompt').value }), tr('保存しました'));
          if (!saved) return;
          const np = card(p.id) || p;
          openSubtaskDetail(np, (np.subtasks?.items || []).find((y) => y.key === x.key) || { ...x, ...saved });
        };
        return;
      }
      $('subModalOk').onclick = closeModal;
      if ($('subModalEdit')) $('subModalEdit').onclick = () => openSubtaskDetail(p, x, { editing: true });
      $('modalBox').querySelectorAll('.issue-chip').forEach((a) => (a.onclick = () => run(() => api.openExternal(a.dataset.url))));
      if ($('subModalStart')) $('subModalStart').onclick = () => {
        closeModal();
        runBusy(tr('サブタスク「{title}」を開始しています…', { title: (x.title) }), () => api.startSubtaskOnly(p.id, x.key), tr('サブタスクを開始しました'));
      };
    },
  );
}
async function moveSubTo(c, x, to) {
  if (!canDropSub(c, x, to)) return;
  const from = subItemColumn(x);
  if (to === 'running') return runBusy(tr('サブタスク「{title}」を開始しています…', { title: (x.title) }), () => api.startSubtaskOnly(c.id, x.key), tr('サブタスクを開始しました'));
  if (to === 'done' && from === 'review' && x.state === 'running' && !confirm(tr('サブタスク「{title}」を、親のブランチに取り込まずに完了にします。このサブタスクの変更（worktree とブランチ）は消えます。よろしいですか？', { title: (x.title) }))) return;
  if (to === 'todo' && !confirm(tr('サブタスク「{title}」を未着手に戻します。{v}よろしいですか？', { title: (x.title), v: (x.merged ? tr('前にマージした変更は親のブランチに残ります。') : '') }))) return;
  return runBusy(tr('サブタスクを動かしています…'), () => api.moveSubtask(c.id, x.key, to), tr('動かしました'));
}
function subKidsSig(c) {
  if (c.subtaskOf) {
    const p = subtaskParent(c);
    const item = subItemOf(c);
    return p ? [p.id, p.subtasks.merge, p.branch, c.subtaskOf.approved, !!(item && item.manual), p.conflict && p.conflict.subtask === c.id ? [p.conflict, p.status] : null] : null;
  }
  return subKids(c).map((k) => [k.id, k.status, k.awaitingReply, k.specState, !!k.conflict, (k.permissions || []).length, (k.questions || []).length, k.lastMessage, k.costUsd]);
}
// 詳細の上のサブタスクの操作（提案に答える・取り込む・編集の行を足す/外す）
async function subtaskAction(c, el) {
  const act = el.dataset.sact;
  if (act === 'planOk' || act === 'planRevise' || act === 'planCancel') return planAction(c, act);
  if (act === 'openTab') return openSubtasksTab();
  if (act === 'openSub') {
    const x = (c.subtasks?.items || []).find((y) => y.key === el.dataset.key);
    return x ? openSubtaskDetail(c, x) : undefined;
  }
  if (act === 'add') {
    const rows = el.closest('.sub-editor').querySelector('.sub-rows');
    rows.insertAdjacentHTML('beforeend', subRowHtml({ key: '', title: '', prompt: '', after: [] }));
    rows.lastElementChild?.querySelector('.sub-title')?.focus();
    return;
  }
  if (act === 'remove') return el.closest('.sub-row').remove();
  if (act === 'approve') return runBusy(tr('親のタスクのブランチに取り込んでいます…'), () => api.approveSubtask(el.dataset.sid), tr('取り込みました'));
  if (act === 'startOne') return runBusy(tr('サブタスクを開始しています…'), () => api.startSubtaskOnly(c.id, el.dataset.key), tr('サブタスクを開始しました'));
  if (act === 'auto') return runBusy(tr('残りのサブタスクを進めています…'), () => api.autoRunSubtasks(c.id), tr('残りを自動で進めます'));
  if (act === 'decline') return runBusy(tr('分けずに進めてもらいます…'), () => api.declineSubtasks(c.id), tr('分けずに進めてもらいます'));
  if (act === 'accept') {
    const box = $('subProposal');
    const items = subRowsFrom(box);
    if (!items.length) return toast(tr('サブタスクを1つ以上入れてください'));
    const createIssues = !!($('subIssues') && $('subIssues').checked);
    if (createIssues && !confirm(tr('{label} に {n} 件のサブIssue を作って、{key} にぶら下げます。よろしいですか？', { label: issueProviderInfo(IssueRef.providerOf(c.issue)).label, n: (items.filter((x) => !x.issue).length), key: IssueRef.keyOf(c.issue) }))) return;
    return runBusy(createIssues ? tr('サブIssue を作って、サブタスクを始めています…') : tr('サブタスクを始めています…'), () => api.acceptSubtasks(c.id, { items, merge: $('subMerge').value, createIssues }).then(() => true), tr('サブタスクを始めました')).then((ok) => {
      // 始めたら、進み具合を追えるようにサブタスクタブを開く（ほかのカードを開いていたら切り替えない）
      if (!ok || state.selected !== c.id) return;
      if (hasSubtasks(card(c.id))) openSubtasksTab();
      else state.subTabFor = c.id; // ボードの更新がまだ届いていない: 届いたら開く（updateTabsFor）
    });
  }
}

// 「進捗」タブ: エージェントの TODO・Pipelineのフローチャート・戻す履歴・最近の作業
const TODO_MARK = { completed: ['✓', tr('完了')], in_progress: ['▶', tr('作業中')], pending: ['○', tr('これから')], cancelled: ['–', tr('取りやめ')] };
function todoListHtml(todos, title) {
  const items = (todos && todos.items) || [];
  if (!items.length) return '';
  const live = items.filter((t) => t.status !== 'cancelled');
  const doneN = live.filter((t) => t.status === 'completed').length;
  const pct = live.length ? Math.round((doneN / live.length) * 100) : 0;
  return tr('<section class="pg-sec">\n    <div class="pg-sec-head"><b>{v}</b> <span class="muted small">{doneN}/{length} 完了{v2}</span></div>\n    <div class="pg-bar" title="{pct}%"><span style="width:{pct}%"></span></div>\n    <ul class="pg-todos">{v3}</ul>\n  </section>', { v: (title || 'TODO'), doneN, length: (live.length), v2: (todos.at ? tr('・{v} に更新', { v: (hhmm(todos.at)) }) : ''), pct, v3: (items.map((t) => `<li class="td-${t.status}"><span class="td-mark" title="${TODO_MARK[t.status][1]}">${TODO_MARK[t.status][0]}</span><span class="td-text">${esc(t.text)}</span></li>`).join('')) });
}
// 最近の作業（ログの最後のツールの呼び出し・返事）
function recentWorkHtml(c) {
  const logs = state.logs.get(c.id) || [];
  const out = [];
  for (let i = logs.length - 1; i >= 0 && out.length < 8; i--) {
    const e = logs[i];
    if (!e || (e.kind !== 'tool' && e.kind !== 'text' && e.kind !== 'error' && e.kind !== 'result')) continue;
    const txt = String(e.text || '').replace(/\s+/g, ' ').trim();
    if (!txt) continue;
    out.push(`<li class="rw-${e.kind}"><span class="rw-t">${e.t ? hhmm(e.t) : ''}</span><span class="rw-x">${esc(txt.length > 160 ? `${txt.slice(0, 159)}…` : txt)}</span></li>`);
  }
  if (!out.length) return '';
  return tr('<section class="pg-sec"><div class="pg-sec-head"><b>最近の作業</b> <span class="muted small">新しい順（くわしくは「ログ」で見られます）</span></div><ul class="pg-recent">{v}</ul></section>', { v: (out.join('')) });
}
// Pipelineのフローチャート（読み取り専用）。終わった工程・今の工程・通った線に色を付ける
function relayChartHtml(c) {
  const r = c.relay;
  if (!r || !r.flow || typeof FlowView === 'undefined') return '';
  const idx = new Map(r.steps.map((st, i) => [st.id, i]));
  const states = FlowView.nodeStates(r.flow, (id) => (idx.has(id) ? relayStepState(c, idx.get(id)) : null), {
    started: !!(r.history || []).length || !!r.stepStartedAt || c.status !== 'todo',
    finished: !!r.done && !r.waiting && relayStepState(c, r.index) === 'done',
  });
  const marks = {};
  const labels = {};
  for (const [k, [m, l]] of Object.entries(RELAY_STATE)) (marks[k] = m), (labels[k] = l);
  const svg = FlowView.html(r.flow, states, {
    marks,
    labels,
    counts: r.counts,
    current: !r.waiting && !r.done && r.steps[r.index] ? r.steps[r.index].id : null,
    zoom: state.chartZoom,
    stepInfo: (n) => {
      const i = idx.get(n.id);
      const st = i == null ? null : r.steps[i];
      if (!st) return {};
      return { title: `${i + 1}. ${FlowModel.displayText(st.label, 'step')}`, sub: whoShort(st.agent, st.persona), tip: whoLabel(st.agent, st.persona) + (st.model ? ` / ${st.model}` : '') };
    },
  });
  if (!svg) return '';
  return tr('<div class="pg-chart-wrap"><div class="pg-chart">{svg}</div><div class="zoom-host">{v}</div></div><div class="pg-legend muted small"><span class="lg lg-done">完了</span><span class="lg lg-run">実行中</span><span class="lg lg-warn">止まっている・待っている</span><span class="lg lg-pending">これから</span><span class="lg lg-skip">スキップ</span></div>', { svg, v: (chartZoomBar()) });
}
// 進捗タブのフローチャートの拡大・縮小（state.chartZoom が null のときは、枠の幅に収める）
function chartZoomBar() {
  return state.chartZoom == null ? Zoom.toolbarHtml(1, tr('全体')) : Zoom.toolbarHtml(state.chartZoom);
}
// 今の見た目の倍率（枠に収めているときは、実際に縮んでいる割合）
function chartZoomNow(svg) {
  if (state.chartZoom != null) return state.chartZoom;
  const vw = svg.viewBox && svg.viewBox.baseVal ? svg.viewBox.baseVal.width : 0;
  return vw ? svg.getBoundingClientRect().width / vw : 1;
}
// 描き直さずに、いまの SVG の大きさだけ変える（次に描き直すときも同じ倍率で描く）
function setChartZoom(chart, z, at) {
  const svg = chart.querySelector('svg.fv');
  if (!svg) return;
  const z0 = chartZoomNow(svg);
  const vb = svg.viewBox.baseVal;
  if (z == null) {
    state.chartZoom = null;
    svg.setAttribute('width', vb.width);
    svg.setAttribute('height', vb.height);
    svg.setAttribute('style', 'max-width:100%;height:auto');
    chart.scrollLeft = 0;
    chart.scrollTop = 0;
  } else {
    const z1 = Zoom.clamp(z);
    const p = at || { x: chart.clientWidth / 2, y: chart.clientHeight / 2 };
    const s = Zoom.anchor(chart.scrollLeft, chart.scrollTop, p.x, p.y, z0, z1);
    state.chartZoom = z1;
    svg.removeAttribute('style');
    svg.setAttribute('width', Math.round(vb.width * z1));
    svg.setAttribute('height', Math.round(vb.height * z1));
    chart.scrollLeft = s.left;
    chart.scrollTop = s.top;
  }
  const host = chart.parentElement.querySelector('.zoom-host');
  if (host) host.innerHTML = chartZoomBar();
}
function bindChartZoom(view) {
  const chart = view.querySelector('.pg-chart');
  if (!chart) return;
  const host = chart.parentElement.querySelector('.zoom-host');
  if (host)
    host.onclick = (ev) => {
      const b = ev.target.closest('[data-zoom]');
      if (!b) return;
      const k = b.dataset.zoom;
      const svg = chart.querySelector('svg.fv');
      if (k === 'fit') setChartZoom(chart, null);
      else if (k === 'reset') setChartZoom(chart, 1);
      else if (svg) setChartZoom(chart, Zoom.step(chartZoomNow(svg), k === 'in' ? 1 : -1));
    };
  Zoom.bindWheel(chart, { get: () => { const svg = chart.querySelector('svg.fv'); return svg ? chartZoomNow(svg) : 1; }, set: (z, at) => setChartZoom(chart, z, at) });
}
// 進捗タブの「レビュー待ちまでの見込み」: 全体の % と残りの時間（親・Pipeline は今のエージェントの分も）
const ETA_SOURCE = { todo: tr('TODO の完了数から'), report: tr('エージェントの報告から'), subtasks: tr('サブタスクの進み具合から'), relay: tr('Pipeline の工程の進み具合から') };
function etaProgressHtml(c) {
  const e = etaOf(c);
  if (!e) {
    return c.status === 'running' ? tr('<section class="pg-sec"><div class="pg-sec-head"><b>レビュー待ちまでの見込み</b></div><p class="muted small pg-note">エージェントが TODO を作るか、進み具合を報告すると、ここに進み具合と残りの時間の見込みが出ます。</p></section>') : '';
  }
  const o = e.overall;
  const cur = e.current
    ? `<div class="muted small">${tr('今のエージェント: {v}', { v: `<span class="eta" data-eta="${esc(c.id)}" data-eta-part="current">${esc(tr('{pct}%・{v}', { pct: e.current.pct, v: remainingText(e.current.remainingMs) }))}</span>` })}</div>`
    : '';
  return tr('<section class="pg-sec pg-eta"><div class="pg-sec-head"><b>レビュー待ちまでの見込み</b> <span class="muted small">{src}・ここまでにかかった時間から割り出しています</span></div>\n    <div class="pg-bar" title="{pct}%"><span style="width:{pct}%"></span></div>\n    <div class="pg-eta-now">{v}</div>\n    {cur}\n  </section>', { src: esc(ETA_SOURCE[o.source] || ''), pct: o.pct, v: `<span class="eta" data-eta="${esc(c.id)}">${esc(tr('{pct}%・{v}', { pct: o.pct, v: remainingText(o.remainingMs) }))}</span>`, cur });
}
function progressHtml(c) {
  const s = c.status;
  const live = s === 'running' || s === 'queued';
  const [bcls, blabel] = badgeFor(c);
  const rows = [];
  rows.push(tr('<dt>状態</dt><dd><span class="badge b-{bcls}">{blabel}</span>{v}</dd>', { bcls, blabel: (esc(blabel)), v: (c.lastMessage && live ? ` <span class="muted small">${esc(c.lastMessage)}</span>` : '') }));
  if (c.startedAt && s !== 'todo') rows.push(`<dt>${live ? tr('開始') : tr('最後に開始')}</dt><dd>${hhmm(c.startedAt)}${s === 'running' ? tr('（<span class="elapsed" data-since="{since}">{elapsed}</span>）', { since: esc(c.startedAt), elapsed: esc(elapsed(c.startedAt)) }) : ''}</dd>`);
  if (!isChat(c) || c.persona) rows.push(tr('<dt>エージェント</dt><dd>{v}{v2}</dd>', { v: (personaIcon(c.persona, agentOf(c))), v2: (esc(whoLabel(agentOf(c), c.persona))) }));
  const cost = hasSubtasks(c) ? subTotalCost(c) : c.costUsd;
  if (cost) rows.push(tr('<dt>コスト</dt><dd>${v}{v2}</dd>', { v: (cost.toFixed(3)), v2: (hasSubtasks(c) ? tr(' <span class="muted small">サブタスクを含む</span>') : '') }));
  rows.push(budgetRowHtml(c));
  const parts = [`<section class="pg-sec"><dl class="d-meta pg-summary">${rows.join('')}</dl></section>`];
  if (s !== 'todo') parts.push(`<section class="pg-sec pg-stage">${spriteCanvasHtml(c, 'stage')}</section>`);
  if (!isChat(c)) parts.push(etaProgressHtml(c));
  parts.push(bgProgressHtml(c));
  // 競争の候補（採用・比べてもらう）
  const compete = competeBoxHtml(c);
  if (compete) parts.push(`<section class="pg-sec">${compete}</section>`);
  if (s === 'todo') parts.push(tr('<p class="muted small pg-note">まだ開始していません。開始すると、ここで進み具合を見られます。</p>'));
  parts.push(subtaskProgressHtml(c));
  if (!c.subtaskOf) parts.push(subtaskChartSectionHtml(c));
  if (c.relay && !isChat(c)) {
    parts.push(tr('<section class="pg-sec"><div class="pg-sec-head"><b>{v}フローチャート</b></div>{v2}</section>', { v: (icon('pipeline')), v2: (relayChartHtml(c)) }));
    parts.push(`<section class="pg-sec">${relayFlowHtml(c)}</section>`);
  }
  parts.push(rewindHistoryHtml(c));
  // 今のエージェントの TODO（並列の枝を待っているときは、枝ごと）
  const kids = c.relay && c.relay.waiting ? c.relay.waiting.children.map((id) => card(id)).filter(Boolean) : [];
  if (kids.length) for (const k of kids) parts.push(todoListHtml(k.todos, tr('枝「{label}」の TODO', { label: (esc(k.relay.branchOf.label)) })));
  else if (c.todos && c.todos.items && c.todos.items.length) parts.push(todoListHtml(c.todos, c.relay && c.relay.steps[c.relay.index] ? tr('工程「{v}」の TODO', { v: (esc(c.relay.steps[c.relay.index].label)) }) : tr('{v} の TODO', { v: (esc(whoShort(agentOf(c), c.persona))) })));
  else if (live) parts.push(tr('<p class="muted small pg-note">エージェントが作業の TODO を作ると、ここに出ます（作らないこともあります）。</p>'));
  parts.push(recentWorkHtml(c));
  return parts.filter(Boolean).join('');
}
// 開始する前は、進捗の下でタイトルと最初の指示を編集できる（指示は「チャット」の上でも見られます）
function bindPromptEdit(c) {
  const box = $('progressEdit');
  if (!box) return;
  box.innerHTML = tr('<section class="pg-sec">\n      <div class="pg-sec-head"><b>開始する前に編集</b></div>\n      <label class="field"><span>タイトル</span><input id="editTitle" value="{title}" /></label>\n      <div class="field"><span>最初の指示</span><div id="editSkill" class="skill-slot"></div><textarea id="editPrompt" rows="10">{prompt}</textarea><div id="editAttachNow"></div><div id="editAttach" class="attach-bar"></div></div>\n      <button class="btn primary" id="saveEdit">保存</button>\n    </section>\n    <div id="subEditSlot"></div>', { title: (esc(c.title)), prompt: (esc(c.prompt)) });
  let editSkill = c.skill || null;
  const drawEditSkill = () => renderSkillSlot('editSkill', editSkill, (v) => ((editSkill = v), drawEditSkill()), { disabled: false, agent: agentOf(c) });
  drawEditSkill();
  // 付いている添付ファイル（× で外す。保存したときに外れる）と、新しく足す添付ファイル
  // 一覧は保存したあとにホストから届いた内容で描き直す（renderProgress から _sync で呼ぶ）
  const removed = new Set();
  let nowSig = null;
  const drawNow = () => {
    const el = $('editAttachNow');
    if (!el) return;
    const now = ((card(c.id) || c).attachments || []).filter((a) => !removed.has(a.path));
    const sig = JSON.stringify(now.map((a) => a.path));
    if (sig === nowSig) return;
    nowSig = sig;
    el.innerHTML = now.length
      ? tr('<small class="muted">添付ファイル</small>{v}', { v: `<div class="attach-files">${now.map((a) => tr('<span class="attach-chip" title="{path}">{v}<span class="attach-name">{name}</span><span class="muted">{size}</span><button type="button" class="chip-x" data-path="{path}" title="添付を外す">×</button></span>', { path: esc(a.path || a.name), v: icon(IMG_TYPES.has(a.mediaType) ? 'image' : 'file'), name: esc(a.name), size: fmtBytes(a.size || 0) })).join('')}</div>` })
      : '';
    el.querySelectorAll('.chip-x').forEach((b) => {
      b.onclick = () => {
        removed.add(b.dataset.path);
        drawNow();
      };
    });
  };
  drawNow();
  const editAttach = attachField({ box: $('editAttach'), input: $('editPrompt'), drop: $('editPrompt').closest('.field') });
  const editAssist = PromptAssistView.bind($('editPrompt'), { cardId: () => c.id, attach: editAttach });
  $('saveEdit').onclick = async () => {
    const files = editAttach.list();
    const ok = await runBusy(tr('保存しています…'), () => api.updateCard({ id: c.id, title: $('editTitle').value, prompt: editAssist.expand($('editPrompt').value), skill: editSkill || '', attachments: files.length ? files : undefined, removeAttachments: removed.size ? [...removed] : undefined }).then(() => true), tr('保存しました'));
    if (ok) {
      // 外したものはホストでも外れたので、一覧はホストから届く内容に任せる（入力中のタイトル・指示はそのまま）
      removed.clear();
      editAttach.clear();
      nowSig = null;
      drawNow();
    }
  };
  $('editAttachNow')._sync = drawNow;
}
// 開始する前にサブタスクを足す・直す欄（サブタスクがあれば「サブタスク」タブ、なければ「進捗」タブに出す）
function bindSubEdit(c, slot) {
  slot.innerHTML = tr('<section class="pg-sec" id="subEdit">\n      <div class="pg-sec-head"><b>{v}サブタスクを編集</b> <span class="muted small">分けて進めるときに足します。順番（直列・並列）は、開始したときに {v2} が決めます</span></div>\n      {v3}\n      {v4}\n      <button class="btn" id="saveSubtasks">サブタスクを保存</button>\n    </section>', { v: (icon('branch')), v2: (esc(agentShort(agentOf(c)))), v3: (subEditorHtml(c.subtasks ? c.subtasks.items : [])), v4: (subMergeSelectHtml('editSubMerge', c.subtasks ? c.subtasks.merge : (state.board.settings || {}).subtaskMerge)) });
  const subBox = $('subEdit');
  subBox.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sact]');
    if (b) subtaskAction(c, b);
  });
  $('saveSubtasks').onclick = () => {
    const items = subRowsFrom(subBox);
    runBusy(tr('保存しています…'), () => api.setSubtasks(c.id, { items, merge: $('editSubMerge').value }), items.length ? tr('サブタスクを {n} 個にしました', { n: (items.length) }) : tr('サブタスクをやめました'));
  };
}
// 進捗タブの編集欄: サブタスクがないときだけ、ここで足せるようにする（タイトルと指示の入力中の内容は消さない）
function syncProgressSubEdit(c) {
  const slot = $('subEditSlot');
  if (!slot) return;
  const want = canHaveSubtasks(c) && !hasSubtasks(c);
  if (want === !!slot.firstChild) return;
  slot.innerHTML = '';
  if (want) bindSubEdit(c, slot);
}
// force: 作り直す（タブを開いたとき）。そうでなければ、中身が変わったときだけ描き直す（開いている報告・スクロールは保つ）
function renderProgress(c, { force = false } = {}) {
  const body = $('detailBody');
  const editable = c.status === 'todo' && !isChat(c);
  if (force || !$('progressView') || body.dataset.progressCard !== c.id || body.dataset.progressEdit !== String(editable)) {
    body.innerHTML = `<div class="pad progress"><div id="progressView"></div>${editable ? '<div id="progressEdit"></div>' : ''}</div>`;
    body.dataset.progressCard = c.id;
    body.dataset.progressEdit = String(editable);
    body.dataset.progressSig = '';
    if (editable) bindPromptEdit(c);
  }
  syncProgressSubEdit(c);
  $('editAttachNow')?._sync?.();
  const html = progressHtml(c);
  // 経過時間は1秒ごとに書き換わるので、比べるときは除く
  const sig = html.replace(/(<span class="elapsed"[^>]*>)[^<]*/g, '$1');
  if (body.dataset.progressSig === sig) return;
  body.dataset.progressSig = sig;
  const view = $('progressView');
  // 描き直しても、フローチャートのスクロール位置は保つ
  const oldChart = view.querySelector('.pg-chart');
  const scroll = oldChart ? [oldChart.scrollLeft, oldChart.scrollTop] : null;
  view.innerHTML = html;
  bindChartZoom(view);
  const chart = view.querySelector('.pg-chart');
  if (chart && scroll) [chart.scrollLeft, chart.scrollTop] = scroll;
  bindProgressView(c, view);
  AgentSprite.drawNow();
}
// 進捗タブ・サブタスクタブの中身のボタンやリンク（描き直すたびに付け直す）
function bindProgressView(c, view) {
  view.querySelectorAll('details[data-rkey]').forEach((d) => (d.ontoggle = () => (d.open ? state.relayOpen.add(d.dataset.rkey) : state.relayOpen.delete(d.dataset.rkey))));
  view.querySelectorAll('[data-open-card]').forEach((a) => (a.onclick = (e) => (e.preventDefault(), card(a.dataset.openCard) && select(a.dataset.openCard))));
  view.querySelectorAll('[data-sact]').forEach((b) => (b.onclick = () => subtaskAction(c, b)));
  bindSubBoard(c, view);
  bindSubChart(c, view);
  view.onclick = (e) => {
    if (e.target.closest('[data-act], [data-goto], [data-cact]')) detailAction(e);
  };
  view.querySelectorAll('.issue-chip').forEach((a) => (a.onclick = () => run(() => api.openExternal(a.dataset.url))));
}
// サブタスクタブ。force や描き直しの考え方は renderProgress と同じ
function renderSubtasksTab(c, { force = false } = {}) {
  const body = $('detailBody');
  const editable = c.status === 'todo' && canHaveSubtasks(c);
  if (force || !$('subtasksView') || body.dataset.subtasksCard !== c.id || body.dataset.subtasksEdit !== String(editable)) {
    body.innerHTML = `<div class="pad progress"><div id="subtasksView"></div>${editable ? '<div id="subtasksEdit"></div>' : ''}</div>`;
    body.dataset.subtasksCard = c.id;
    body.dataset.subtasksEdit = String(editable);
    body.dataset.subtasksSig = '';
    if (editable) bindSubEdit(c, $('subtasksEdit'));
  }
  const html = subtaskListHtml(c);
  if (body.dataset.subtasksSig === html) return;
  body.dataset.subtasksSig = html;
  const view = $('subtasksView');
  const oldChart = view.querySelector('.pg-chart');
  const scroll = oldChart ? [oldChart.scrollLeft, oldChart.scrollTop] : null;
  view.innerHTML = html;
  bindChartZoom(view);
  const chart = view.querySelector('.pg-chart');
  if (chart && scroll) [chart.scrollLeft, chart.scrollTop] = scroll;
  bindProgressView(c, view);
}
// ログが届くたびに描き直すと重いので、まとめて描き直す
let progressTimer = null;
function scheduleProgress() {
  if (progressTimer) return;
  progressTimer = setTimeout(() => {
    progressTimer = null;
    const c = card(state.selected);
    if (c && state.tab === 'progress') renderProgress(c);
    else if (c && state.tab === 'subtasks') renderSubtasksTab(c);
  }, 300);
}

// 並列の枝のタスクの状態が変わったら、元のタスクの詳細も描き直す
function relayKidsSig(c) {
  const w = c.relay && c.relay.waiting;
  if (!w) return null;
  return w.children.map((id) => {
    const k = card(id);
    return k ? [id, k.status, k.awaitingReply, k.relay && k.relay.index, k.relay && k.relay.atJoin, (k.permissions || []).length] : [id];
  });
}

// 詳細: 並列の枝を待っているあいだの、枝ごとの状態（押すと枝のタスクを開く）。枝のタスクなら、元のタスク
function relayWaitHtml(c) {
  const r = c.relay;
  if (r.branchOf) {
    const p = state.board.cards.find((x) => x.id === r.branchOf.parent);
    const into = p
      ? tr('合流で <a href="#" data-open-card="{id}">{title}</a> にマージします。', { id: esc(p.id), title: esc(p.title) })
      : tr('合流で元のタスクにマージします。');
    const tail = r.atJoin ? tr('（この枝は終わり、ほかの枝を待っています）') : '';
    return `<div class="rf-wait">${tr('並列の枝 {n}「{label}」です。', { n: r.branchOf.index + 1, label: esc(r.branchOf.label) })}${into}${tail}</div>`;
  }
  if (!r.waiting) return '';
  const n = FlowModel.nodeOf(r.flow, r.waiting.node);
  const kids = r.waiting.children.map((id) => {
    const k = state.board.cards.find((x) => x.id === id);
    if (!k) return tr('<li>（削除された枝）</li>');
    const st = k.relay.atJoin ? (r.waiting.merged.includes(k.id) ? tr('マージ済み') : tr('合流待ち')) : badgeFor(k)[1];
    return tr('<li><a href="#" data-open-card="{id}">{label}</a>（{who}・{st}）</li>', { id: esc(k.id), label: esc(k.relay.branchOf.label), who: esc(agentShort(agentOf(k))), st: esc(st) });
  });
  return tr('<div class="rf-wait">並列「{v}」の枝を、それぞれ別の worktree で動かしています。すべて終わったら、このブランチにマージして先へ進みます。<ul>{v2}</ul></div>', { v: (esc((n && n.label) || '')), v2: (kids.join('')) });
}

// 詳細: 競争の候補（同じタスクをほかのエージェントで解いたもの）
function competeBoxHtml(c) {
  if (!c.compete || isChat(c)) return '';
  if (c.compete.adopted) return '';
  const list = competitors(c);
  if (list.length < 2) return '';
  const busy = list.some((x) => x.status === 'running' || x.status === 'queued' || x.status === 'todo');
  const rows = list
    .map((x) => {
      const [bcls, blabel] = badgeFor(x);
      return `<button class="compete-item ${x.id === c.id ? 'cur' : ''}" data-goto="${x.id}"><span class="badge b-${bcls}">${blabel}</span> <b>${personaIcon(x.persona, agentOf(x))}${esc(whoLabel(agentOf(x), x.persona))}</b> <span class="muted small">${esc(x.lastMessage || '')}</span></button>`;
    })
    .join('');
  const canAdopt = c.status === 'review' || c.status === 'failed';
  return tr('<div class="compete-box"><b>{v}競争: 同じタスクを {length} つのエージェントで解いています</b>\n    <div class="compete-list">{rows}</div>\n    <small>{v2}差分タブでそれぞれの変更を見比べて、よいものを採用してください。採用すると、ほかの候補は worktree とブランチごと破棄します。</small>\n    <div class="d-actions">\n      {v3}\n      <button class="btn" data-act="compare" {v4}>{v5}{v6}{v7} に比べてもらう</button>\n      {v8}\n    </div></div>', { v: (icon('flag')), length: (list.length), rows, v2: (busy ? tr('まだ動いている候補があります。') : tr('すべての候補が終わりました。')), v3: (canAdopt ? tr('<button class="btn primary" data-act="adopt">{v}この案（{v2}）を採用</button>', { v: (icon('flag')), v2: (esc(agentShort(agentOf(c)))) }) : ''), v4: (busy ? tr('title="終わっていない候補は、その時点の内容で比べます"') : ''), v5: (icon('compare')), v6: (agentIcon(defaultAgent())), v7: (esc(agentShort(defaultAgent()))), v8: (c.compete.compareChat && card(c.compete.compareChat) ? tr('<button class="btn ghost" data-goto="{compareChat}">比較の会話を開く</button>', { compareChat: (c.compete.compareChat) }) : '') });
}

// 詳細のいちばん上のタイトルを、その場で書き換える（Enter・欄の外で保存、Esc でやめる）。開始したあとでも変えられる
function startTitleEdit(id) {
  const c = card(id);
  const h = $('detailTitleText');
  if (!c || !h || state.titleEdit) return;
  state.titleEdit = id;
  const input = document.createElement('input');
  input.className = 'd-title-input';
  input.id = 'detailTitleInput';
  input.value = c.title;
  input.setAttribute('aria-label', tr('タイトル'));
  h.replaceWith(input);
  $('renameTitle').hidden = true;
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const title = input.value.trim();
    state.titleEdit = null;
    state.headSig = null; // 元の表示に描き直す
    if (save && title && title !== c.title) {
      try {
        await api.updateCard({ id, title });
      } catch (err) {
        toast(err.message || String(err), 'error');
      }
    }
    if (state.selected === id) renderDetailHead();
  };
  input.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return; // 日本語の変換を確定する Enter では保存しない
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  };
  input.onblur = () => finish(true);
}

// ---- エディタで開く（VS Code・Cursor・JetBrains） ----
// 使えるエディタはこのマシンで探す（遠隔操作中にホストのタブを見ているときは、ホストのフォルダなので出さない）
const EDITOR_PREF_KEY = 'wtk.preferredEditor';
const editorUi = { list: null, loading: false, at: 0, preferred: localStorage.getItem(EDITOR_PREF_KEY) || '' };

function loadEditors({ force = false } = {}) {
  if (editorUi.loading || (!force && editorUi.list && Date.now() - editorUi.at < 60000)) return;
  if (!api.listEditors) return;
  editorUi.loading = true;
  api.listEditors()
    .then((list) => {
      editorUi.list = Array.isArray(list) ? list : [];
      editorUi.at = Date.now();
    })
    .catch(() => {})
    .finally(() => {
      editorUi.loading = false;
      if (state.selected) renderDetailHead();
    });
}

function preferredEditor() {
  const list = editorUi.list || [];
  return list.find((e) => e.id === editorUi.preferred) || list[0] || null;
}

function editorButtonHtml() {
  if (viewingHost()) return '';
  loadEditors();
  const list = editorUi.list || [];
  if (!list.length) return '';
  const cur = preferredEditor();
  const main = `<button class="btn ghost editor-open" data-act="editor" data-editor="${esc(cur.id)}" title="${esc(tr('この worktree を {name} で開きます。直したところは、次の追加指示でエージェントに伝えます', { name: cur.label }))}">${icon('code')}${esc(tr('{name} で開く', { name: cur.label }))}</button>`;
  if (list.length < 2) return main;
  const opts = list.map((e) => `<option value="${esc(e.id)}"${e.id === cur.id ? ' selected' : ''}>${esc(e.label)}</option>`).join('');
  return `<span class="editor-split">${main}<select class="editor-pick" data-editor-pick title="${esc(tr('開くエディタを選ぶ'))}" aria-label="${esc(tr('開くエディタを選ぶ'))}">${opts}</select></span>`;
}

function openInEditor(c, id) {
  if (!c || !id) return;
  editorUi.preferred = id;
  localStorage.setItem(EDITOR_PREF_KEY, id);
  run(() => api.openInEditor(c.id, id));
}

function renderDetailHead() {
  const c = card(state.selected);
  if (!c) return closeDetailOrBack();
  const sig = JSON.stringify([c.conflict, c.conflictResolved, c.baseSync, c.status, c.title, c.error, c.branch, c.worktreePath, c.costUsd, c.permissions, c.alwaysAllow, c.mergedInto, c.pushedTo, c.prUrl, c.prBase, c.prState, c.prMergeable, c.prChecks, c.ciFix, c.testReport && [c.testReport.script, c.testReport.ci].map((r) => r && [r.at, r.passed, r.failed, r.failedTests, r.newFailed]), c.testFix, c.doneChecklist && [c.doneChecklist.at, c.doneChecklist.items], c.prReview, c.reviewFix, state.board.settings.integration, c.sessionId, c.forkNext, c.sessions, c.questions, c.awaitingReply, c.specState, c.specQuestions, c.planGate, c.interrupted, c.agent, c.relay, c.compete, competitors(c).map((x) => [x.id, x.status, x.branch]), relayKidsSig(c), c.subtasks, c.subtaskProposal, c.subtaskOf, subKidsSig(c), c.cycleIds, state.board.cycles, c.mergeQueue, c.mergeQueueError, mergeQueuePos(c), c.autopilot, editorUi.list, editorUi.preferred, viewingHost(), c.later, c.humanTasks, c.proposal]);
  if (sig === state.headSig) return;
  state.headSig = sig;
  const s = c.status;
  const chat = isChat(c);
  const btns = chat ? [
    isInterrupted(c) && tr('<button class="btn primary" data-act="resume" title="中断したところから続けます">{v}再開</button>', { v: (icon('play')) }),
    (s === 'running' || s === 'queued') && tr('<button class="btn" data-act="stop">{v}停止</button>', { v: (icon('stop')) }),
    c.sessionId && s !== 'running' && s !== 'queued' &&
      tr('<button class="btn" data-act="toTask" title="この会話の続きとして、worktree で作業するタスクを作ります（会話はそのまま残ります）">{v}タスクにする</button>', { v: (icon('note')) }),
    tr('<button class="btn danger" data-act="discard">削除</button>'),
  ].filter(Boolean) : [
    isInterrupted(c) && tr('<button class="btn primary" data-act="resume" title="中断したところから続けます">{v}再開</button>', { v: (icon('play')) }),
    isProposal(c) && `<button class="btn primary" data-act="acceptProposal" title="${esc(tr('Todo のタスクにします。開始は、いつものように「開始」を押してから'))}">${icon('check')}${esc(tr('タスクにする'))}</button>`,
    isProposal(c) && `<button class="btn ghost" data-act="dismissProposal" title="${esc(tr('この提案を消します。同じ提案はもう出しません'))}">${esc(tr('見送る'))}</button>`,
    s === 'todo' && !isInterrupted(c) && !isProposal(c) && tr('<button class="btn primary" data-act="start">{v}開始</button>', { v: (icon('play')) }),
    (s === 'running' || s === 'queued') && tr('<button class="btn" data-act="stop">{v}停止</button>', { v: (icon('stop')) }),
    (s === 'review' || s === 'failed') && isNoGit(c) &&
      tr('<button class="btn primary" data-act="complete" title="{COMPLETE_TITLE}">{v}完了にする</button>', { COMPLETE_TITLE, v: (icon('check')) }),
    c.mergeQueue && `<span class="orch-chip mqueue${c.mergeQueue.state === 'running' ? ' active' : ''}">${icon('merge')}${esc(mergeQueueText(c))}</span>`,
    c.autopilot && s !== 'done' && autopilotChipHtml(c),
    c.autopilot && c.autopilot.stage === 'stopped' && (s === 'review' || s === 'failed') && !c.conflict && `<button class="btn" data-act="autopilotResume" title="${esc(tr('回数を数え直して、もう一度完了まで自動で進めます'))}">${icon('play')}${esc(tr('自動を再開'))}</button>`,
    c.mergeQueue && !(c.mergeQueue.state === 'running' && c.mergeQueue.step === 'merge') && tr('<button class="btn" data-act="unqueueMerge">キューから外す</button>'),
    (s === 'review' || s === 'failed') && c.worktreePath && !c.mergeQueue && !isSubtaskChild(c) && !subtasksBlockMerge(c) &&
      (state.board.settings.integration === 'pr'
        ? `<button class="btn primary" data-act="pr">${icon('pr')}${c.prUrl ? prTr(c, tr('PR を更新…')) : prTr(c, tr('PR を作成…'))}</button>`
        : tr('<button class="btn primary" data-act="merge">{v}マージ…</button>', { v: (icon('merge')) })),
    canCompleteWithoutMerge(c) && tr('<button class="btn" data-act="complete" title="{COMPLETE_GIT_TITLE}">{v}完了にする</button>', { COMPLETE_GIT_TITLE, v: (icon('check')) }),
    // 完了したタスクは開き直さない。修正は別のタスクにする（このタスクのやりとりを引き継ぐ）
    s === 'done' && tr('<button class="btn" data-act="fixTask" title="このタスクのやりとり（完了後の会話も含む）を引き継いで、修正のための新しいタスクを作ります">{v}修正タスクを作る</button>', { v: (icon('wrench')) }),
    (c.worktreePath || isNoGit(c)) && tr('<button class="btn ghost" data-act="open">フォルダを開く</button>'),
    (c.worktreePath || isNoGit(c)) && editorButtonHtml(),
    c.later && `<span class="orch-chip later" title="${esc(tr('ボードの列から外して置いています'))}">${icon('clock')}${esc(laterWhenText(c.later.at))}</span>`,
    c.later && tr('<button class="btn" data-act="unlater" title="ボードの列に今すぐ戻します">{v}今すぐ戻す</button>', { v: (icon('play')) }),
    (c.later || !Later.parkError(c)) && `<button class="btn ghost" data-act="later" title="${esc(tr('すぐには進めず、ボードの列から外して置いておきます。決めた日時になったら列に戻して知らせます'))}">${icon('clock')}${c.later ? tr('戻す日時を変える') : tr('あとで')}</button>`,
    CycleView.detailButtonHtml(c),
    canRecap(c) && `<button class="btn ghost" data-act="recap" title="${esc(tr('このタスクの流れ（指示 → 主な操作 → 画面の変化 → マージ）を、GIF とスライドにまとめます'))}">${icon('image')}${esc(tr('振り返り'))}</button>`,
    AppView.canSchedule(c) && tr('<button class="btn ghost" data-act="schedule" title="このタスクの内容をコピーして、スケジュールに登録します（添付ファイルはコピーしません）">{v}スケジュール登録</button>', { v: (icon('calendar')) }),
    // 完了したタスク（完了後の会話の途中も含む）は削除できない
    s !== 'done' && !c.afterDone && !isProposal(c) && tr('<button class="btn danger" data-act="discard">破棄</button>'),
  ].filter(Boolean);
  // タイトルを書き換えている途中は、タイトルの段を描き直さない（入力が消えないように）
  if (state.titleEdit && state.titleEdit !== c.id) state.titleEdit = null; // 書き換えの途中でほかのタスクを開いた
  if (state.titleEdit !== c.id) {
    $('detailTitle').innerHTML = tr('\n    <div class="d-title-row">\n      <span class="badge b-{v}">{v2}</span>\n      <h2 class="d-title" id="detailTitleText" title="{title}">{title}</h2>\n      <button class="icon" id="renameTitle" title="タイトルを変える">{v3}</button>\n      {popout}<button class="icon" id="closeDetail" title="{closeTitle}">✕</button>\n    </div>', { popout: Popout.titleButtonHtml(!!POPOUT_ID, icon), closeTitle: esc(Popout.closeTitle(!!POPOUT_ID)), v: (badgeFor(c)[0] + (BADGE_TONE[badgeFor(c)[0]] ? ` tone-${BADGE_TONE[badgeFor(c)[0]]}` : '')), v2: (badgeFor(c)[1]), title: (esc(c.title)), v3: (icon('note')) });
    $('renameTitle').onclick = () => startTitleEdit(c.id);
    $('detailTitleText').ondblclick = () => startTitleEdit(c.id);
  }
  // 上の段はボタンだけ（1行・高さは固定）。Pipeline・全体の進み具合と競争は「進捗」タブ、サブタスクの一覧は「サブタスク」タブ、
  // 中断・エラー・コンフリクト・サブタスクの提案は「チャット」タブの最後に出す
  $('detailHead').innerHTML = `<div class="d-actions">${btns.join('')}</div>`;
  $('closeDetail').onclick = closeDetailOrBack;
  if ($('popoutDetail')) $('popoutDetail').onclick = () => (POPOUT_ID ? popInDetail() : popOutDetail(c.id));
  if (POPOUT_ID) document.title = Popout.windowTitle(c);
  if (state.tab === 'info') renderInfo(c);
  drawLogActions(c);
  const canFollow = canSendFollow(c);
  $('followInput').disabled = !canFollow;
  drawFollowSkill();
  followAttach.sync();
  $('followBtn').disabled = !canFollow;
  $('followInput').placeholder =
    chat ? (canFollow ? tr('メッセージを送る（Ctrl/⌘ + Enter で送信）。同じ会話の続きとして話せます') : tr('返事が来たら、続きを話せます'))
    : waitingBackground(c) ? tr('{v} はバックグラウンドの作業が終わるのを待っています。ここに書いて送ると、待たずにすぐ渡します（Ctrl/⌘ + Enter で送信）', { v: (agentShort(agentOf(c))) })
    : waitingAnswer(c) ? tr('{v} が質問しています。選択肢で答えるか、ここにメッセージを書いて送ると、質問への返事として渡します（Ctrl/⌘ + Enter で送信）', { v: (agentShort(agentOf(c))) })
    : canFollow && isSpecPending(c) ? tr('質問への答えを書く（Ctrl/⌘ + Enter で送信）。分からないところは「おまかせ」と書いてもかまいません')
    : canFollow && c.awaitingReply ? tr('{v} への回答を書く（Ctrl/⌘ + Enter で送信）', { v: (agentShort(agentOf(c))) })
    : s === 'done' ? tr('完了したタスクについて話す（Ctrl/⌘ + Enter で送信）。ファイルは変えずに答えます。修正が必要なときは「修正タスクを作る」から別のタスクにしてください')
    : c.afterDone ? tr('返事が来たら、続きを話せます')
    : canFollow ? tr('追加の指示を送る（Ctrl/⌘ + Enter で送信）。同じセッションの続きとして動きます')
    : s === 'todo' ? tr('開始すると、終わったあとに追加の指示を送れます')
    : tr('エージェントの作業中は送れません');
}

// 詳細の「情報」タブの上: AI の改善の提案から作ったタスクなら、どこから・なぜ提案したか
function proposalInfoHtml(c) {
  const p = c && c.proposal;
  if (!p) return '';
  const by = p.by ? agentShort(p.by) : 'AI';
  const note = isProposal(c) ? tr('まだ選んでいない提案です。「タスクにする」を押すと Todo のタスクになり、開始できるようになります') : tr('提案からタスクにしました');
  return `<div class="proposal-info">
    <div class="proposal-info-head">${icon('zap')}<b>${esc(tr('AI の提案'))}</b><span class="muted small">${esc(tr('{by} が「{source}」から提案', { by, source: proposalSourceLabel(p.source) }))}${p.at ? ` · ${esc(timeAgo(p.at))}` : ''}</span></div>
    ${p.reason ? `<p>${esc(p.reason)}</p>` : ''}
    <p class="muted small">${esc(note)}</p>
  </div>`;
}

// 詳細の「情報」タブ: エージェント・会話・ブランチ・worktree・PR・コストなど
function detailMetaHtml(c) {
  const s = c.status;
  const chat = isChat(c);
  return proposalInfoHtml(c) + checklistDetailHtml(c) + testsDetailHtml(c) + humanTasksDetailHtml(c) + priorityDetailHtml(c) + tr('<dl class="d-meta">\n      {v}\n      {v2}\n      <dt>モデル</dt><dd>{v3}</dd>\n      {v4}\n      {v5}\n      {v6}\n      {v7}\n      {v8}\n      {v9}\n      {v10}\n      {v11}\n      {v12}\n      {v13}\n    </dl>', { v: (c.issue ? `<dt>Issue</dt><dd><a class="issue-chip" data-url="${esc(c.issue.url)}">${esc(IssueRef.keyOf(c.issue))}</a> ${esc(c.issue.url)}</dd>` : ''), v2: (!chat || c.persona ? tr('<dt>エージェント</dt><dd>{v}{v2}{v3}</dd>', { v: (personaIcon(c.persona, agentOf(c))), v2: (esc(whoLabel(agentOf(c), c.persona))), v3: (c.persona && c.persona.description ? ` <span class="muted small">${esc(c.persona.description)}</span>` : '') }) : ''), v3: (c.model ? esc(c.model) : settingsModel(agentOf(c)) ? tr('{v} <span class="muted small">（設定の既定）</span>', { v: (esc(settingsModel(agentOf(c)))) }) : tr('<span class="muted small">CLI の既定</span>')), v4: (sessionRowHtml(c)), v5: (chat ? tr('<dt>場所</dt><dd class="mono">{repoPath} <span class="muted small">（worktree は作りません）</span></dd>', { repoPath: (esc(c.repoPath)) }) : ''), v6: (!chat && c.readOnly ? tr('<dt>場所</dt><dd class="mono">{repoPath} <span class="muted small">（ソースを変更しないタスク。worktree は作らず、ファイルを書き換えるツールを止めて、このフォルダで動かします。作ったものはチャットに出ます）</span></dd>', { repoPath: (esc(c.repoPath)) }) : ''), v7: (!chat && isNoGit(c) && !c.readOnly ? tr('<dt>場所</dt><dd class="mono">{repoPath} <span class="muted small">（git で管理していないフォルダ。worktree は作らず、このフォルダで直接動かします）</span></dd>', { repoPath: (esc(c.repoPath)) }) : ''), v8: (c.branch ? tr('<dt>ブランチ</dt><dd>{branch} ← {baseBranch}</dd>', { branch: (esc(c.branch)), baseBranch: (esc(c.baseBranch)) }) : ''), v9: (c.worktreePath ? `<dt>worktree</dt><dd class="mono">${esc(c.worktreePath)}</dd>` : ''), v10: (c.prUrl ? `<dt>${prTr(c, 'PR')}</dt><dd><a class="issue-chip" data-url="${esc(c.prUrl)}">${esc(c.prUrl)}</a>${c.prBase ? ` → ${esc(c.prBase)}` : ''}${c.prState === 'MERGED' ? tr('（マージ済み）') : c.prState === 'CLOSED' ? tr('（閉じられました）') : ''}${c.prState === 'OPEN' && c.prMergeable === 'CONFLICTING' ? tr(' <span class="badge b-conflict">コンフリクト</span>{v}', { v: (c.worktreePath && !c.conflict && (s === 'review' || s === 'failed') ? tr(' <button class="btn small" data-act="prConflict">解消する</button>') : '') }) : ''}${ciBadgeHtml(c, s)}${reviewBadgeHtml(c, s)}</dd>` : ''), v11: ((c.mergedInto || []).length ? tr('<dt>マージ済み</dt><dd>{v}</dd>', { v: (c.mergedInto.map((b) => esc(b) + ((c.pushedTo || []).includes(b) ? tr('（origin にも push 済み）') : '')).join(', ')) }) : ''), v12: (c.costUsd ? tr('<dt>コスト</dt><dd>${v}</dd>', { v: (c.costUsd.toFixed(3)) }) : ''), v13: ((c.alwaysAllow || []).length ? tr('<dt>常に許可</dt><dd>{v}</dd>', { v: (c.alwaysAllow.map(esc).join(', ')) }) : '') });
}

// 情報タブの優先度: 変える欄と、待機中なら「今すぐ始める」
function priorityDetailHtml(c) {
  if (isChat(c)) return '';
  const now = canStartNow(c)
    ? ` <button class="btn small" data-act="startNow" title="${esc(tr('優先度の低い実行中のタスクを一時停止して、このタスクに席を譲ってもらいます。止めたタスクは、席が空いたら続きから自動で再開します'))}">${icon('play')}${esc(tr('低い優先度のタスクを一時停止して、今すぐ始める'))}</button>`
    : '';
  return `<dl class="d-meta"><dt>${esc(tr('優先度'))}</dt><dd><select id="dPriority" class="prio-select">${priorityOptionsHtml(c.priority)}</select>${now}</dd></dl>`;
}

function renderInfo(c) {
  const body = $('detailBody');
  body.innerHTML = `<div class="pad">${detailMetaHtml(c)}</div>`;
  const dp = $('dPriority');
  if (dp) dp.onchange = () => run(() => api.setPriority(c.id, dp.value), tr('優先度を変えました'));
  const ds = $('dSession');
  if (ds) {
    ds.onchange = async () => {
      const v = ds.value;
      if (v === '__pick__') {
        state.headSig = '';
        renderDetailHead(); // 選択を元に戻す（情報タブも描き直す）
        return openSessionPicker(c);
      }
      const sess = v === '__new__' ? { mode: 'new' } : { mode: 'resume', id: v };
      await run(() => api.setSession(c.id, sess), v === '__new__' ? tr('次は新しい会話で始めます') : tr('次はこの会話の続きで始めます'));
    };
  }
}

// 情報タブの中のリンク・ボタン
$('detailBody').addEventListener('click', (e) => {
  if (state.tab !== 'info') return;
  const chip = e.target.closest('.issue-chip');
  if (chip) return run(() => api.openExternal(chip.dataset.url));
  const c = card(state.selected);
  if (c && e.target.closest('[data-act="prConflict"]')) run(() => api.reopenPrConflict(c.id));
  const hd = e.target.closest('input[data-htdone]');
  if (hd) run(() => api.setHumanTask(hd.dataset.card, hd.dataset.htdone, hd.checked));
  const hx = e.target.closest('[data-htdel]');
  if (c && hx) run(() => api.removeHumanTask(c.id, hx.dataset.htdel));
});
// 情報タブの「人がやること」に、自分で作業を足す
$('detailBody').addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-htadd]');
  if (!form) return;
  e.preventDefault();
  const input = form.querySelector('input');
  const text = input.value.trim();
  if (!text) return;
  run(() => api.addHumanTask(form.dataset.htadd, text)).then((r) => {
    if (r) input.value = '';
  });
});

// ログの最後の、承認・質問・仕様の確認のフォーム
$('detailBody').addEventListener('input', (e) => {
  if (!e.target.classList.contains('q-other')) return;
  const box = e.target.closest('.q-opt')?.querySelector('input[type=radio], input[type=checkbox]');
  if (box && e.target.value.trim()) box.checked = true;
});
$('detailBody').addEventListener('click', (e) => {
  if (e.target.closest('.log-actions')) logActionClick(e);
  // チャットの「!」で動かしているコマンドを止める
  if (e.target.closest('[data-shell-stop]') && state.selected) run(() => api.stop(state.selected));
});
// 質問のすぐ下の回答欄でも、Ctrl/⌘ + Enter で送る
$('detailBody').addEventListener('keydown', (e) => {
  const box = e.target.closest('.reply-qform .q-note');
  if (!box || e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey || !(e.metaKey || e.ctrlKey)) return;
  e.preventDefault();
  const form = box.closest('.qform');
  const c = card(form.dataset.card);
  if (c) sendReplyAnswer(form, c);
});
function logActionClick(e) {
  const ad = e.target.closest('[data-adract]');
  if (ad) {
    const c = card(state.selected);
    if (c) adrAction(c, ad);
    return;
  }
  const ln = e.target.closest('[data-lnact]');
  if (ln) {
    const c = card(state.selected);
    if (c) learningsAction(c, ln);
    return;
  }
  const fx = e.target.closest('[data-fixact]');
  if (fx) {
    const c = card(state.selected);
    if (c) fixTaskAction(c, fx.dataset.fixact, fx);
    return;
  }
  const sa = e.target.closest('[data-sact]');
  if (sa) {
    const c = card(state.selected);
    if (c) subtaskAction(c, sa);
    return;
  }
  const cp = e.target.closest('[data-complete]');
  if (cp) return completeNoGit(card(cp.dataset.complete));
  const op = e.target.closest('[data-act-open]');
  if (op) return run(() => api.open(op.dataset.actOpen));
  const rq = e.target.closest('[data-rqact]');
  if (rq) {
    const form = rq.closest('.qform');
    const c = card(form.dataset.card);
    if (c) sendReplyAnswer(form, c);
    return;
  }
  const sq = e.target.closest('[data-sqact]');
  if (sq) {
    const form = sq.closest('.qform');
    const c = card(form.dataset.card);
    if (c) sendSpecAnswer(form, c, sq.dataset.sqact === 'auto');
    return;
  }
  const qa = e.target.closest('[data-qact]');
  if (qa) {
    const form = qa.closest('.qform');
    const c = card(form.dataset.card);
    if (!c) return;
    if (qa.dataset.qact === 'skip') return sendAnswer(c.id, form.dataset.req, null);
    const req = (c.questions || []).find((r) => r.id === form.dataset.req);
    const answers = collectAnswers(form, req && req.questions);
    const empty = Object.entries(answers || {}).find(([, v]) => !v);
    if (empty) toast(tr('「{v}」に答えてください', { v: (empty[0]) }));
    else sendAnswer(c.id, form.dataset.req, answers);
    return;
  }
  const dec = e.target.closest('[data-decision]');
  if (dec) {
    const p = dec.closest('.perm');
    answer(p.dataset.card, p.dataset.req, dec.dataset.decision, p.querySelector('.deny-reason')?.value || '');
    return;
  }
  // 中断・コンフリクトのボタン、サブタスクの親を開くリンク
  const oc = e.target.closest('[data-open-card]');
  if (oc) {
    e.preventDefault();
    if (card(oc.dataset.openCard)) select(oc.dataset.openCard);
    return;
  }
  if (e.target.closest('[data-act], [data-goto], [data-cact]')) detailAction(e);
}
$('detailHead').addEventListener('click', (e) => detailAction(e));
// エディタを選び直したら、そのエディタで開く（次からはそれを使う）
$('detailHead').addEventListener('change', (e) => {
  const pick = e.target.closest('[data-editor-pick]');
  if (!pick) return;
  state.headSig = '';
  openInEditor(card(state.selected), pick.value);
  renderDetailHead();
});
// 詳細のボタン（上の段・チャットの最後・進捗タブ）
async function detailAction(e) {
  const sa = e.target.closest('[data-sact]');
  if (sa) {
    const c = card(state.selected);
    if (c) subtaskAction(c, sa);
    return;
  }
  const ca = e.target.closest('[data-cact]');
  if (ca) {
    const c = card(ca.dataset.cid || state.selected); // サブタスクのカードに出した親のコンフリクトは、親のカードを操作する
    if (c) conflictAction(c, ca.dataset.cact, ca);
    return;
  }
  const chip = e.target.closest('.issue-chip');
  if (chip) return run(() => api.openExternal(chip.dataset.url));
  const go = e.target.closest('[data-goto]');
  if (go) return select(go.dataset.goto);
  const btn = e.target.closest('[data-act]');
  const act = btn?.dataset.act;
  const c = card(state.selected);
  if (!act || !c) return;
  if (act === 'rewind') {
    if (btn.disabled) return;
    return rewindCard(c, btn.dataset.cp);
  }
  if (act === 'start') runBusy(tr('タスクを開始しています…'), () => api.start(c.id));
  if (act === 'acceptProposal') acceptProposal(c.id);
  if (act === 'dismissProposal') dismissProposal(c.id);
  if (act === 'resume') runBusy(tr('再開しています…'), () => api.resume(c.id), tr('再開しました'));
  if (act === 'dismissInterrupted') run(() => api.dismissInterrupted(c.id));
  if (act === 'later') openLaterDialog(c);
  if (act === 'unlater') run(() => api.returnLater(c.id), tr('ボードの列に戻しました'));
  if (act === 'editBudget') openBudgetDialog(c);
  if (act === 'continueBudget') {
    const v = $('budgetRaise') ? $('budgetRaise').value.trim() : '';
    runBusy(tr('続けています…'), () => api.continueBudget(c.id, v === '' ? {} : { usd: Number(v) }), tr('上限を変えて続けました'));
  }
  if (act === 'dismissBudget') run(() => api.dismissBudget(c.id));
  if (act === 'stop') runBusy(tr('停止しています…'), () => api.stop(c.id));
  if (act === 'startNow') runBusy(tr('席を空けています…'), () => api.startNow(c.id), tr('優先度の低いタスクを一時停止しました。止まったら、このタスクを始めます'));
  if (act === 'open') run(() => api.open(c.id));
  if (act === 'editor') openInEditor(c, btn.dataset.editor);
  if (act === 'merge') openMerge(c);
  if (act === 'autopilotResume') {
    run(() => api.autopilotResume(c.id));
    return;
  }
  if (act === 'unqueueMerge') {
    const running = c.mergeQueue && c.mergeQueue.state === 'running';
    if (running && !confirm(tr('マージキューで処理しているところです。動いているテストを止めて、キューから外しますか？'))) return;
    run(() => api.unqueueMerge(c.id));
    return;
  }
  if (act === 'complete') {
    await completeNoGit(c);
    return;
  }
  if (act === 'pr') openPr(c);
  if (act === 'prConflict') run(() => api.reopenPrConflict(c.id));
  if (act === 'ciFix') run(() => api.fixCi(c.id));
  if (act === 'testFix') run(() => api.fixTests(c.id, btn.dataset.src, btn.dataset.name || ''));
  if (act === 'reviewFix') run(() => api.fixReviewComments(c.id));
  if (act === 'toTask') newTask({ fromChat: c });
  if (act === 'fixTask') newTask({ fromChat: c, ...(c.fixTaskProposal ? fixTaskDraft(c) : {}) });
  if (act === 'adopt') {
    const others = competitors(c).filter((x) => x.id !== c.id && x.status !== 'done' && !x.afterDone);
    const msg = others.length
      ? tr('{v} の案を採用しますか？\nほかの候補（{v2}）は worktree とブランチごと破棄され、元に戻せません。', { v: (agentLabel(agentOf(c))), v2: joinMid(others.map((x) => agentShort(agentOf(x)))) })
      : tr('{v} の案を採用しますか？\nほかの候補は完了しているので、破棄せずに残します。', { v: (agentLabel(agentOf(c))) });
    if (confirm(msg)) await runBusy(tr('ほかの候補を破棄しています…'), () => api.adoptCompetitor(c.id), prTr(c, tr('この案を採用しました。マージ（または PR の作成）で取り込めます')));
    return;
  }
  if (act === 'compare') {
    const id = await runBusy(tr('比べてもらう会話を始めています…'), () => api.compareCompetitors(c.id));
    if (id) selectNew(id);
    return;
  }
  if (act === 'schedule') return openScheduleEditor(c);
  if (act === 'recap') return openRecapDialog(c);
  if (act === 'cycles') return CycleView.openCardCycles(c);
  if (act === 'discard' && isChat(c)) {
    if (confirm(tr('会話「{title}」をボードから削除しますか？\n{v}', { title: (c.title), v: (agentOf(c) === 'claude' ? tr('（Claude Code の会話の記録は残るので、あとで「既存の会話」から引き継げます）') : '') }))) {
      await runBusy(tr('削除しています…'), () => api.discard(c.id), tr('削除しました'));
      closeDetail();
    }
    return;
  }
  if (act === 'discard') {
    if (c.status === 'done' || c.afterDone) return toast(tr('完了したタスクは削除できません'));
    if (isNoGit(c)) {
      const note = c.readOnly ? tr('ソースを変更しないタスクなので、フォルダのファイルはそのままです。') : tr('フォルダの中で変えたファイルはそのまま残ります（git で管理していないので、元には戻しません）。');
      if (confirm(tr('「{title}」をボードから削除しますか？\n{note}', { title: (c.title), note }))) {
        await runBusy(tr('削除しています…'), () => api.discard(c.id), tr('削除しました'));
        closeDetail();
      }
      return;
    }
    if (confirm(tr('「{title}」を破棄しますか？\nworktree とブランチ {v} も削除され、元に戻せません。', { title: (c.title), v: (c.branch || '') }))) {
      await runBusy(tr('worktree とブランチを削除しています…'), () => api.discard(c.id), tr('破棄しました'));
      closeDetail();
    }
  }
}

document.querySelectorAll('#tabs .tab').forEach((t) =>
  t.addEventListener('click', () => {
    setTab(t.dataset.tab);
    renderDetailHead();
    renderDetailBody();
  }),
);

// ログはチャットの形で見せる（Claude Desktop のように、あなたの指示は右の吹き出し、エージェントの返事は左）。
// Claude の返事やあなたの指示は Markdown として整えて表示する（ツールの出力などはそのまま）
const logTime = (e) => (e && e.t ? new Date(e.t).toLocaleTimeString(I18n.locale()) : '');
function mdHtml(text) {
  return typeof Markdown !== 'undefined' ? `<div class="md">${Markdown.render(text || '')}</div>` : `<div class="c-plain">${esc(text || '')}</div>`;
}
function skillChip(e) {
  return e.skill ? `<div class="c-skill"><span class="skill-chip small">${icon('zap')}/${esc(e.skill)}</span></div>` : '';
}
function chatHeadHtml(agent, e, persona) {
  return `<div class="c-head"><span class="c-avatar">${personaIcon(persona, agent)}</span><b class="c-name">${esc(whoShort(agent, persona))}</b><span class="c-time">${esc(logTime(e))}</span></div>`;
}
// 返事の頭に出すプロフィール（Pipelineは工程ごとに変わるので出さない）
function chatPersonaOf(c) {
  return c && c.persona && !c.relay ? c.persona : null;
}
// ツールの呼び出し「名前  引数の要約」を名前と引数に分ける
function splitTool(text) {
  const t = String(text || '');
  const i = t.indexOf('  ');
  return i < 0 ? [t, ''] : [t.slice(0, i), t.slice(i + 2)];
}
const NOTE_ICON = { result: 'checkCircle', error: 'alert', question: 'question', permission: 'lock', stderr: 'terminal' };
function chatItemHtml(it, agent, open, persona) {
  const e = it.entry;
  const pp = (it.agent || agent) === agent ? persona : null;
  if (it.type === 'user') {
    return `<div class="c-row c-user" title="${esc(logTime(e))}"><div class="c-bubble">${skillChip(e)}${mdHtml(e.text)}${logImagesHtml(e.images)}${attachFilesHtml(e.attachments)}</div></div>`;
  }
  if (it.type === 'assistant') {
    return `<div class="c-row c-agent">${it.head ? chatHeadHtml(it.agent || agent, e, pp) : ''}<div class="c-text" title="${esc(logTime(e))}">${mdHtml(e.text)}${logImagesHtml(e.images)}</div></div>`;
  }
  if (it.type === 'tool') {
    const r = it.result;
    const [name, arg] = e ? splitTool(e.text) : [tr('ツールの結果'), ''];
    const err = r && r.kind === 'tool_error';
    const st = err ? tr('<span class="c-tool-st">エラー</span>') : '';
    const out = r && r.text ? `<pre class="c-tool-out">${esc(r.text)}</pre>` : r ? tr('<div class="c-tool-out muted small">（出力はありません）</div>') : tr('<div class="c-tool-out muted small">（結果はまだありません）</div>');
    return `<div class="c-row c-agent c-toolrow">${it.head ? chatHeadHtml(it.agent || agent, e || r, pp) : ''}<details class="c-tool${err ? ' err' : ''}"${open ? ' open' : ''}><summary title="${esc(logTime(e || r))}">${icon('wrench')}<span class="c-tool-name">${esc(name)}</span><span class="c-tool-arg">${esc(arg)}</span>${st}</summary>${out}</details>${r ? logImagesHtml(r.images) : ''}</div>`;
  }
  if (it.type === 'shots') return chatShotsHtml(it);
  if (it.type === 'shell') return chatShellHtml(it);
  // システムのお知らせ・完了・エラー・承認・質問などは、会話の間に小さく挟む
  const k = e.kind;
  const body = k === 'question' ? mdHtml(e.text) : k === 'result' ? mdHtml(e.text) : `<span class="c-note-x">${esc(e.text)}</span>`;
  return `<div class="c-note k-${esc(k)}" title="${esc(LOG_LABEL[k] || k)} ${esc(logTime(e))}">${NOTE_ICON[k] ? icon(NOTE_ICON[k]) : ''}${body}${logImagesHtml(e.images)}</div>`;
}
// チャットの「!」で動かしたコマンドの終わり方（終わっていなければ ''）
function shellEndText(end) {
  if (!end) return '';
  if (end.interrupted) return tr('アプリの終了で止まりました');
  if (end.error) return tr('実行できませんでした: {error}', { error: end.error });
  if (end.timedOut) return tr('時間がかかりすぎたので止めました');
  if (end.stopped) return tr('止めました');
  if (end.code === null || end.code === undefined) return tr('シグナル {signal} で終わりました', { signal: end.signal || '?' });
  return tr('終了コード {code}', { code: end.code });
}
// チャットの「!」で動かしたコマンドと、その出力（動いているあいだは少しずつ増える）
function chatShellHtml(it) {
  const e = it.entry || it.end || {};
  const end = it.end;
  const bad = !!end && end.code !== 0;
  const st = end
    ? `<span class="c-shell-st${bad ? ' bad' : ''}">${esc(shellEndText(end))}</span>`
    : `<span class="c-shell-st run">${esc(tr('実行中…'))}</span><button class="btn ghost small" data-shell-stop title="${esc(tr('このコマンドを止めます'))}">${esc(tr('止める'))}</button>`;
  const out = it.output ? `<pre class="c-shell-out">${esc(it.output)}</pre>` : `<div class="c-shell-out muted small">${esc(end ? tr('（出力はありません）') : tr('（出力を待っています）'))}</div>`;
  const cmd = it.entry ? `<code class="c-shell-cmd">$ ${esc(it.entry.text)}</code>` : `<span class="c-shell-cmd muted">${esc(tr('コマンドの出力'))}</span>`;
  return `<div class="c-row c-shell${bad ? ' err' : ''}" title="${esc(logTime(e))}"><div class="c-shell-head">${icon('terminal')}${cmd}${st}</div>${out}${end && end.truncated ? `<div class="muted small">${esc(tr('出力が長いので、途中から先は省きました'))}</div>` : ''}</div>`;
}
// チャットタブ: やり取りのまとまりで、エージェントが最後に撮った画像（スクリーンショットなど）。
// それより前に撮った画像は「途中の画像」として折りたたむ
function chatShotsHtml(it) {
  const more = it.earlier && it.earlier.length
    ? `<details class="c-shots-more"><summary>${esc(tr('途中の画像（{n} 枚）', { n: it.earlier.length }))}</summary>${logImagesHtml(it.earlier)}</details>`
    : '';
  return `<div class="c-row c-agent c-shots"><div class="c-shots-head">${icon('image')}<span>${esc(tr('最後に撮った画像'))}</span></div>${logImagesHtml(it.images)}${more}</div>`;
}
function renderChatLog(body, c, logs) {
  const agent = agentOf(c);
  const items = ChatLog.build(logs, agent);
  state.chat = { id: c.id, items };
  body.innerHTML = `<div class="chat-log">${items.map((it) => chatItemHtml(it, agent, false, chatPersonaOf(c))).join('')}</div><div id="logActions" class="log-actions"></div>`;
  drawLogActions(c, true);
}

// ログの最後に出す、あなたの操作が必要なもの（承認）。質問への回答はチャットタブに出す
function logActionsHtml(c) {
  const parts = [permissionBlock(c, false)];
  if (hasChatActions(c)) parts.push(chatPending(c) ? tr('<div class="d-awaiting"><b>{v}{v2} が質問しています</b><small>「チャット」タブで答えてください。</small></div>', { v: (icon('question')), v2: (esc(agentShort(agentOf(c)))) }) : tr('<div class="d-awaiting"><b>{v}あなたの操作を待っています</b><small>「チャット」タブの最後で確かめてください。</small></div>', { v: (icon('alert')) }));
  parts.push(completeBoxHtml(c));
  return parts.join('');
}
// git で管理していないフォルダのタスクが終わったら、チャット・ログの最後に「完了にする」を出す
function completeBoxHtml(c) {
  if (!canCompleteNoGit(c)) return '';
  return tr('<div class="d-complete"><b>{v}{v2}</b>\n    <small>git で管理していないフォルダなので、マージや PR はありません。フォルダの中身を確かめて、よければ完了にしてください。直してほしいときは、下の欄から追加の指示を送れます。</small>\n    <div class="cf-actions"><button class="btn primary" data-complete="{id}" title="{COMPLETE_TITLE}">{v}完了にする</button><button class="btn ghost" data-act-open="{id}">フォルダを開く</button></div></div>', { v: (icon('check')), v2: (c.status === 'failed' ? tr('エージェントが失敗で終わりました') : tr('作業が終わりました')), id: (c.id), COMPLETE_TITLE });
}
// チャットの最後に出す、あなたの操作が必要なもの（途中の質問の回答・仕様の確認・回答待ちの案内）
function chatActionsHtml(c) {
  const s = c.status;
  const who = esc(agentShort(agentOf(c)));
  const spec = isSpecPending(c);
  const parts = [
    isInterrupted(c) ? interruptedBoxHtml(c) : c.error ? `<div class="d-error">${esc(c.error)}</div>` : '',
    budgetBoxHtml(c),
    conflictBoxHtml(c),
    subtaskConflictHtml(c),
    catchUpBoxHtml(c),
    overlapBoxHtml(c),
    subtaskApproveHtml(c),
    subtaskChatBoxHtml(c),
    questionFormHtml(c),
    spec
      ? tr('<div class="d-awaiting d-spec"><b>{v}内容が詰まっていないので、開発を開始できません</b><small>{where}</small></div>{form}', { v: (icon('note')), where: (specQuestions(c) ? tr('このすぐ下のフォーム（または下の欄）で、上の {who} の質問に答えて仕様を詰めてください。仕様が詰まると、決まった仕様をまとめてから開発を始めます。', { who }) : tr('下の欄で、上の {who} の質問に答えて仕様を詰めてください。仕様が詰まると、決まった仕様をまとめてから開発を始めます。', { who })), form: (specFormHtml(c)) })
      : hasPlanPending(c)
        ? planBoxHtml(c)
      : hasSubtaskProposal(c)
        ? subtaskProposalHtml(c)
      : c.awaitingReply && (s === 'review' || s === 'failed')
        ? tr('<div class="d-awaiting"><b>{v}{who} が質問しています</b><small>このすぐ下の欄（または画面のいちばん下の入力欄）に答えを書いて送ると、同じ会話の続きから進めます。</small></div>{v2}', { v: (icon('chat')), who, v2: (replyFormHtml(c)) })
        : '',
    backgroundBoxHtml(c),
    completeBoxHtml(c),
    fixTaskBoxHtml(c),
    learningsBoxHtml(c),
    adrBoxHtml(c),
  ];
  return parts.join('');
}
// ターンを終えて、バックグラウンドの作業を待っているときの知らせ（待っている作業の一覧と、メッセージを送れること）
function backgroundBoxHtml(c) {
  if (!waitingBackground(c)) return '';
  const tasks = bgTasksOf(c);
  const list = tasks.length ? bgTaskListHtml(tasks) : '';
  return tr('<div class="d-awaiting d-bg"><b>{v}バックグラウンドの作業が終わるのを待っています</b><small>終わると、{who} が続きを進めます。待っているあいだも、下の欄からメッセージを送れます（すぐに渡します）。</small>{list}</div>', { v: (icon('clock')), who: (esc(agentShort(agentOf(c)))), list });
}
// エージェントが裏で動かしている作業（run_in_background のコマンド・Monitor・バックグラウンドのサブエージェントなど）。
// 実行中のあいだだけ（ターンの途中も、ターンを終えて待っているときも）
function bgTasksOf(c) {
  if (!c || c.status !== 'running') return [];
  return (c.bgTasks || []).filter((t) => t && (t.description || t.id));
}
// 作業の種類（Claude Code の task_type）を読める名前にする。知らない種類はそのまま出す
function bgTypeLabel(type) {
  const t = String(type || '');
  if (!t) return '';
  if (/bash|shell|command/i.test(t)) return tr('コマンド');
  if (/monitor/i.test(t)) return tr('監視');
  if (/remote/i.test(t) && /agent/i.test(t)) return tr('リモートのエージェント');
  if (/agent/i.test(t)) return tr('サブエージェント');
  return t;
}
// 裏の作業の一覧（説明・種類・経過時間）。経過時間は .elapsed なので、毎秒の更新で進む
function bgTaskListHtml(tasks) {
  return `<ul class="bg-tasks">${tasks
    .map((t) => {
      const type = bgTypeLabel(t.type);
      return `<li><span class="bg-desc">${esc(t.description || t.id)}</span>${type ? `<span class="bg-type">${esc(type)}</span>` : ''}${t.startedAt ? `<span class="elapsed bg-elapsed" data-since="${esc(t.startedAt)}">${esc(elapsed(t.startedAt))}</span>` : ''}</li>`;
    })
    .join('')}</ul>`;
}
// ボードのカードに出す「裏で N 件」
function cardBgHtml(c) {
  const tasks = bgTasksOf(c);
  if (!tasks.length) return '';
  const since = Math.min(...tasks.map((t) => t.startedAt || Date.now()));
  const title = tasks.map((t) => (t.type ? tr('{desc}（{type}）', { desc: t.description || t.id, type: bgTypeLabel(t.type) }) : t.description || t.id)).join('\n');
  return `<div class="card-bg" title="${esc(title)}">${icon('clock')}<span>${esc(tr('裏で {n} 件', { n: tasks.length }))}</span><span class="elapsed" data-since="${esc(since)}">${esc(elapsed(since))}</span></div>`;
}
// 進捗タブの「バックグラウンドの作業」
function bgProgressHtml(c) {
  const tasks = bgTasksOf(c);
  if (!tasks.length) return '';
  return `<section class="pg-sec pg-bg"><div class="pg-sec-head"><b>${icon('clock')}${esc(tr('バックグラウンドの作業（{n} 件）', { n: tasks.length }))}</b></div>${bgTaskListHtml(tasks)}</section>`;
}
// 完了したタスクについての会話のあと、チャットの最後に出す「修正タスクを作る」（押すとすぐにカードを作る）
// エージェントが修正タスクの案（```fix-task）を付けていればその内容で、なければ会話の内容をもとに直すタスクにする
const fixTaskReady = (c) => !!c && !isChat(c) && c.status === 'done' && !c.afterDone && !!(c.fixTaskProposal || c.afterDoneAt);
// 今の案（または最後の会話）のあとに、このタスクから作った修正タスク
function madeFixTask(c) {
  const since = Math.max((c.fixTaskProposal && c.fixTaskProposal.at) || 0, c.afterDoneAt || 0);
  return state.board.cards.filter((x) => x.fromChat === c.id && x.createdAt >= since).sort((a, b) => b.createdAt - a.createdAt)[0] || null;
}
// 「学んだこと」の提案（承認すると .worktree-kanban/notes.md に足して、次からのタスクに渡す）
const pendingLearnings = (c) => ((c && c.learnings) || []).filter((x) => x.state === 'pending');
function learningsBoxHtml(c) {
  const items = pendingLearnings(c);
  if (!items.length) return '';
  const rows = items.map((x) => tr('<div class="ln-item" data-lid="{id}"><textarea class="ln-text" rows="2" maxlength="300">{text}</textarea><div class="cf-actions"><button class="btn small primary" data-lnact="add" data-lid="{id}">承認して足す</button><button class="btn small ghost" data-lnact="skip" data-lid="{id}">見送る</button></div></div>', { id: esc(x.id), text: esc(x.text) })).join('');
  return tr('<div class="d-fix d-learn"><b>{v}このリポジトリで学んだこと（{n} 件の提案）</b><small>{who} が、次からのタスクで同じところでつまずかないように書き残しました。承認すると {file} に足し、次からのタスクの最初の指示に添えて渡します。文は直してから承認できます。</small>{rows}{all}</div>', { v: icon('bulb'), n: items.length, who: esc(agentShort(agentOf(c))), file: '<code>.worktree-kanban/notes.md</code>', rows, all: items.length > 1 ? tr('<div class="cf-actions"><button class="btn small" data-lnact="addAll">すべて承認して足す</button></div>') : '' });
}
// 設計の判断の記録（ADR）の下書き（承認すると worktree の docs/adr に書いて、このブランチにコミットする）
const pendingAdr = (c) => (c && c.adr && c.adr.state === 'pending' ? c.adr : null);
function adrFieldsHtml(a, prefix) {
  return `<label class="field"><span>${esc(tr('題名'))}</span><input class="adr-title" id="${prefix}AdrTitle" maxlength="120" value="${esc(a.title)}" /></label>
    <label class="field"><span>${esc(tr('本文（Markdown）'))}</span><textarea class="adr-body" id="${prefix}AdrBody" rows="12">${esc(a.body)}</textarea></label>`;
}
function adrBoxHtml(c) {
  const a = pendingAdr(c);
  if (!a) return '';
  const note = a.rel ? tr('承認すると {file} を書き直して、このブランチにコミットします。', { file: a.rel }) : tr('承認すると、ADR の置き場所に連番のファイルで書いて、このブランチにコミットします（マージや PR に含まれます）。');
  return `<div class="d-fix d-adr"><b>${icon('note')}${esc(tr('設計の判断の記録（ADR）の下書き'))}</b><small>${esc(tr('{who} が、このタスクで決めた設計の判断を書きました。', { who: agentShort(agentOf(c)) }))}${esc(note)}${esc(tr('題名と本文は直してから承認できます。'))}</small>
    ${adrFieldsHtml(a, 'd')}
    <div class="cf-actions"><button class="btn small primary" data-adract="approve">${esc(tr('承認してコミット'))}</button><button class="btn small ghost" data-adract="dismiss">${esc(tr('残さない'))}</button></div></div>`;
}
async function adrAction(c, btn) {
  if (btn.disabled) return;
  const approve = btn.dataset.adract === 'approve';
  const box = btn.closest('.d-adr');
  const title = box ? box.querySelector('.adr-title').value : undefined;
  const body = box ? box.querySelector('.adr-body').value : undefined;
  btn.disabled = true;
  const r = await run(() => api.settleAdr(c.id, { approve, title, body }));
  btn.disabled = false;
  if (r && approve) toast(r.committed ? tr('ADR を {file} に書いてコミットしました', { file: r.rel }) : tr('ADR は前と同じ中身だったので、コミットしませんでした'), 'ok');
}
// マージ・PR の画面に出す ADR の下書き（その場で承認か「残さない」を選ぶ）
function adrChoiceHtml(c, prefix) {
  const a = pendingAdr(c);
  if (!a) return '';
  return `<div class="adr-choice"><b>${esc(tr('承認待ちの ADR の下書きがあります'))}</b>
    <label class="check"><input type="radio" name="${prefix}AdrAct" value="approve" checked /> ${esc(tr('承認して、コミットしてから進める'))}</label>
    <label class="check"><input type="radio" name="${prefix}AdrAct" value="dismiss" /> ${esc(tr('残さない'))}</label>
    <label class="check"><input type="radio" name="${prefix}AdrAct" value="later" /> ${esc(tr('今は決めない（ADR は含めない）'))}</label>
    <details class="adr-edit"><summary>${esc(a.title)}</summary>${adrFieldsHtml(a, prefix)}</details></div>`;
}
function readAdrChoice(c, prefix) {
  if (!pendingAdr(c)) return undefined;
  const el = document.querySelector(`input[name="${prefix}AdrAct"]:checked`);
  const act = el ? el.value : 'approve';
  if (act === 'later') return undefined;
  if (act === 'dismiss') return { approve: false };
  return { approve: true, title: $(`${prefix}AdrTitle`).value, body: $(`${prefix}AdrBody`).value };
}
async function learningsAction(c, btn) {
  if (btn.disabled) return;
  const act = btn.dataset.lnact;
  const box = btn.closest('.d-learn');
  const texts = {};
  for (const el of box ? box.querySelectorAll('.ln-item') : []) texts[el.dataset.lid] = el.querySelector('.ln-text').value;
  const ids = act === 'addAll' ? pendingLearnings(c).map((x) => x.id) : [btn.dataset.lid];
  btn.disabled = true;
  const r = await run(() => api.settleLearnings(c.id, { ids, approve: act !== 'skip', texts }));
  btn.disabled = false;
  if (r && act !== 'skip') toast(r.added && r.added.length ? tr('{file} に足しました', { file: '.worktree-kanban/notes.md' }) : tr('同じことがもうメモにあったので、足しませんでした'), 'ok');
}
function fixTaskDraft(c) {
  const p = c.fixTaskProposal;
  return {
    title: (p && p.title) || tr('修正: {title}', { title: c.title }),
    prompt: p ? p.prompt : tr('完了したタスクのあとの会話で話した内容をもとに、修正してください。'),
  };
}
function fixTaskBoxHtml(c) {
  if (!fixTaskReady(c)) return '';
  const made = madeFixTask(c);
  if (made) {
    return tr('<div class="d-fix"><b>{v}修正タスク「{title}」を作りました</b><div class="cf-actions"><button class="btn" data-fixact="goto" data-id="{id}">修正タスクを開く</button><button class="btn ghost" data-fixact="edit">もう1つ作る…</button></div></div>', { v: icon('wrench'), title: esc(made.title), id: esc(made.id) });
  }
  const d = fixTaskDraft(c);
  const note = c.fixTaskProposal
    ? tr('{who} の案で修正タスクを作り、すぐに開始します。このタスクのやりとり（完了後の会話も含む）を引き継ぎます。', { who: esc(agentShort(agentOf(c))) })
    : tr('完了後の会話の内容をもとに修正タスクを作り、すぐに開始します。このタスクのやりとり（完了後の会話も含む）を引き継ぎます。');
  return tr('<div class="d-fix"><b>{v}修正が必要なら、このまま修正タスクにできます</b><small>{note}</small><div class="d-fix-title">{title}</div><div class="cf-actions"><button class="btn primary" data-fixact="create">{v}修正タスクを作る</button><button class="btn ghost" data-fixact="edit">内容を直してから作る…</button></div></div>', { v: icon('wrench'), note, title: esc(d.title) });
}
async function fixTaskAction(c, act, btn) {
  if (act === 'goto') return select(btn.dataset.id);
  const d = fixTaskDraft(c);
  if (act === 'edit') return newTask({ fromChat: c, title: d.title, prompt: d.prompt });
  if (act !== 'create' || btn.disabled) return;
  btn.disabled = true;
  const persona = c.persona && findCustomAgent(c.persona.id) && !c.relay ? CUSTOM_PREFIX + c.persona.id : '';
  const agent = persona || (enabledAgents().includes(agentOf(c)) ? agentOf(c) : undefined);
  const id = await runBusy(tr('修正タスクを作っています…'), () =>
    api.createCard({ title: d.title, prompt: d.prompt, autoStart: true, session: { mode: 'new' }, skill: state.board.settings.defaultSkill || null, agent, model: agent && !persona ? c.model || '' : undefined, fromChat: c.id, cycleIds: CycleModel.cardCycleIds(c, state.board.cards) }),
  );
  btn.disabled = false;
  if (id) selectNew(id);
}
function hasLogActions(c) {
  return !!(c && (c.permissions || []).length);
}
// エージェントからの質問・提案（答えを待っている）
function chatPending(c) {
  return !!(c && ((c.questions || []).length || isSpecPending(c) || hasPlanPending(c) || hasSubtaskProposal(c) || (c.awaitingReply && (c.status === 'review' || c.status === 'failed'))));
}
function hasChatActions(c) {
  return !!(c && (chatPending(c) || isInterrupted(c) || budgetBoxHtml(c) || conflictBoxHtml(c) || subtaskConflictHtml(c) || subtaskNeedsCheck(c) || pendingLearnings(c).length || pendingAdr(c) || activeOverlaps(c).length));
}
// 中身が変わったときだけ描き直す（選びかけのラジオや入力中の文字を消さない）
function drawLogActions(c, force) {
  const tab = $('logTab');
  const attn = hasLogActions(c);
  tab.classList.toggle('attn', attn);
  tab.title = attn ? tr('ログの最後に、承認が必要なものがあります') : '';
  const ctab = $('chatTab');
  const cattn = hasChatActions(c);
  ctab.classList.toggle('attn', cattn);
  ctab.title = cattn ? (chatPending(c) ? tr('チャットの最後に、答えてほしい質問があります') : tr('チャットの最後に、あなたの操作を待っているものがあります')) : CHAT_TAB_TITLE;
  if (state.tab === 'chat') updateChatTab(c);
  if (state.tab !== 'log' && state.tab !== 'chat') return;
  const box = $('logActions');
  if (!box) return;
  const html = state.tab === 'chat' ? chatActionsHtml(c) : logActionsHtml(c);
  if (!force && box.dataset.card === c.id && box.dataset.tab === state.tab && box.dataset.html === html) return;
  const body = $('detailBody');
  const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 60;
  const grew = !box.dataset.html && html;
  box.dataset.card = c.id;
  box.dataset.tab = state.tab;
  box.dataset.html = html;
  box.innerHTML = html;
  box.classList.toggle('hidden', !html);
  // 新しく承認や質問が出たら、見えるところまで送る
  if (atBottom || grew) body.scrollTop = body.scrollHeight;
}
// 実行中に届いたログを1件ずつ足す（ツールの結果は、呼び出しの折りたたみの中に入れ直す）
function appendChatLog(body, c, entry) {
  const box = body.querySelector('.chat-log');
  if (!box || !state.chat || state.chat.id !== c.id) return renderChatLog(body, c, state.logs.get(c.id) || []);
  const agent = agentOf(c);
  const { op, item } = ChatLog.push(state.chat.items, entry, agent);
  const lastEl = box.lastElementChild;
  if (op === 'replace' && lastEl) {
    const open = !!lastEl.querySelector('details[open]');
    lastEl.outerHTML = chatItemHtml(item, agent, open, chatPersonaOf(c));
  } else box.insertAdjacentHTML('beforeend', chatItemHtml(item, agent, false, chatPersonaOf(c)));
}

// 「チャット」タブ: 指示・途中の質問と、エージェントの返事（途中の返事も含む）を並べる（ツールの呼び出しや結果は出さない）
const CHAT_TAB_TITLE = tr('指示や質問と、エージェントの返事（途中の返事も含む）を見ます（ツールの結果などは「ログ」で見られます）');
function chatItemsHtml(c) {
  const agent = agentOf(c);
  const running = c.status === 'running';
  const items = ChatLog.final(state.logs.get(c.id) || [], agent, running);
  const html = items.map((it) => chatItemHtml(it, agent, false, chatPersonaOf(c))).join('');
  const working = running ? tr('<div class="c-note k-working">{v}<span class="c-note-x">{v2} が作業しています…（ツールの動きは「ログ」で見られます）</span></div>', { v: (icon('clock')), v2: (esc(whoShort(agent, chatPersonaOf(c)))) }) : '';
  if (!html && !working) {
    return `<div class="muted pad">${isChat(c) ? tr('まだ会話はありません。') : tr('まだ返事はありません。「開始」を押すと {v} が動き出します。', { v: (agentLabel(agent)) })}</div>`;
  }
  return html + working;
}
function renderChatTab(body, c) {
  state.chat = null;
  const html = chatItemsHtml(c);
  state.chatView = { id: c.id, html };
  body.innerHTML = `<div class="chat-log" id="chatItems">${html}</div><div id="logActions" class="log-actions"></div>`;
  drawLogActions(c, true);
}
// 新しいログや状態の変化で、表示が変わったときだけ描き直す
function updateChatTab(c) {
  const box = $('chatItems');
  if (!box || !state.chatView || state.chatView.id !== c.id) return;
  const html = chatItemsHtml(c);
  if (html === state.chatView.html) return;
  const body = $('detailBody');
  const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 60;
  state.chatView.html = html;
  box.innerHTML = html;
  if (atBottom) body.scrollTop = body.scrollHeight;
}

// ツールの結果に入っていた画像（スクリーンショットなど）。クリックで大きく表示する
const IMG_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
function logImagesHtml(images) {
  if (!Array.isArray(images) || !images.length) return '';
  const items = images.map((im) => {
    if (im && IMG_TYPES.has(im.mediaType) && typeof im.data === 'string' && /^[A-Za-z0-9+/]+=*$/.test(im.data)) {
      const img = tr('<img class="log-img" src="data:{mediaType};base64,{data}" alt="画像" title="クリックで大きく表示" />', { mediaType: (im.mediaType), data: (im.data) });
      return `<span class="log-img-wrap">${img}<button type="button" class="log-img-dl" title="${esc(tr('画像をダウンロード'))}" aria-label="${esc(tr('画像をダウンロード'))}">${icon('download')}</button></span>`;
    }
    return tr('<span class="log-img-omitted">{v}画像（{v2}）</span>', { v: (icon('image')), v2: (esc((im && im.omitted) || tr('表示できません'))) });
  });
  return `<div class="log-imgs">${items.join('')}</div>`;
}

// 画像をファイルに保存する（data: の URL をそのままダウンロードする。保存先はいつものダウンロードと同じく選べる）
const IMG_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
function imageFileName(src, d = new Date()) {
  const m = /^data:([^;,]+)/.exec(src || '');
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `image-${stamp}.${(m && IMG_EXT[m[1]]) || 'png'}`;
}
function downloadImage(src) {
  if (!/^data:image\//.test(src || '')) return;
  const a = document.createElement('a');
  a.href = src;
  a.download = imageFileName(src);
  document.body.appendChild(a);
  a.click();
  a.remove();
}

document.addEventListener('click', (ev) => {
  const dl = ev.target.closest && ev.target.closest('.log-img-dl');
  if (dl) {
    ev.preventDefault();
    ev.stopPropagation();
    const src = dl.dataset.src || (dl.parentElement && dl.parentElement.querySelector('img') ? dl.parentElement.querySelector('img').src : '');
    downloadImage(src);
    return;
  }
  const img = ev.target.closest && ev.target.closest('.log-img');
  if (img) {
    const ov = document.createElement('div');
    ov.className = 'img-overlay';
    ov.title = tr('クリックで閉じる');
    const big = document.createElement('img');
    big.src = img.src;
    ov.appendChild(big);
    // 大きく表示しているときも保存できるようにする
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'log-img-dl img-overlay-dl';
    save.dataset.src = img.src;
    save.innerHTML = `${icon('download')}<span>${esc(tr('ダウンロード'))}</span>`;
    ov.appendChild(save);
    ov.onclick = (e) => {
      if (!e.target.closest('.img-overlay-dl')) ov.remove();
    };
    document.body.appendChild(ov);
  }
});
// 拡大表示中の Esc は拡大を閉じるだけにする（詳細パネルまで閉じない）
document.addEventListener(
  'keydown',
  (ev) => {
    const ovs = document.querySelectorAll('.img-overlay');
    if (ev.key !== 'Escape' || !ovs.length) return;
    ovs.forEach((o) => o.remove());
    ev.stopImmediatePropagation();
  },
  true,
);

// ---------------- 差分タブ（GitHub 風: 左にファイルツリー、右にファイルごとの差分） ----------------

const DIFF_STATUS = { A: [tr('追加'), 'fa'], M: [tr('変更'), 'fm'], D: [tr('削除'), 'fd'], R: [tr('名前変更'), 'fr'] };
const DIFF_BIG = 600; // これより行数が多いファイルは最初は折りたたむ
// 折りたたみ・表示状態（更新しても保つ）
// split: 左右に並べて表示する（次に開いたときも同じ表示にする）。full: 画面に大きくモーダルで出す
const DIFF_SPLIT_KEY = 'agent-kanban.diffSplit';
const diffUi = { cardId: null, collapsedDirs: new Set(), collapsedFiles: new Set(), openedBig: new Set(), tree: true, active: null, split: localStorage.getItem(DIFF_SPLIT_KEY) === '1', full: false, files: [], risk: null, comments: new Map(), form: null, nextComment: 1, sending: false, asking: false, tourOn: true, step: 0, tourSig: '', qsig: '', redraw: null };

function diffTreeHtml(node, depth) {
  const pad = (d) => `style="padding-left:${8 + d * 14}px"`;
  let html = '';
  for (const d of node.dirs) {
    const closed = diffUi.collapsedDirs.has(d.path);
    html += `<li class="dv-dir ${closed ? 'closed' : ''}"><div class="dv-row" data-dir="${esc(d.path)}" ${pad(depth)} title="${esc(d.path)}"><span class="dv-caret">▾</span><span class="dv-ico">${icon('folder')}</span><span class="dv-name">${esc(d.name)}</span></div>
      <ul>${diffTreeHtml(d, depth + 1)}</ul></li>`;
  }
  for (const f of node.files) {
    const [, cls] = DIFF_STATUS[f.file.status] || ['', 'fm'];
    const nums = f.file.binary ? '' : `<span class="dv-n"><span class="add">+${f.file.add}</span> <span class="del">-${f.file.del}</span></span>`;
    html += `<li><div class="dv-row dv-file ${diffUi.active === f.file.path ? 'active' : ''}" data-file="${f.index}" ${pad(depth)} title="${esc(f.file.path)}"><span class="dv-dot ${cls}"></span><span class="dv-name">${esc(f.name)}</span>${diffRiskMark(f.file.path)}${nums}</div></li>`;
  }
  return html;
}

// 左右に並べた表示（左が元、右が変更後）
// ---- 行コメント: カードごとの下書き。送るまで貯めて、まとめて追加指示にする（アプリを閉じると消える） ----
// form: 今開いている入力欄（{ path, side, line, code, id, text, mode, qa }。id があれば既存のコメントの編集）
// mode: 'fix' は「直させる」コメント（貯めて送る）、'ask' は「質問」（コードを変えずに、すぐ聞いて答えを行の横に出す）
// qa: 質問から「直させる」に切り替えたときの、前の質問と答え（送る指示に添える）
const diffComments = () => diffUi.comments.get(diffUi.cardId) || [];
// 質問と答えはカードに入っている（答えはメインプロセスで作るので、アプリを開き直しても残る）
const diffQuestions = () => (card(diffUi.cardId) || {}).diffQuestions || [];
const diffQuestionSig = () => diffQuestions().map((q) => `${q.id}:${q.state}`).join(',');

function diffCommentBtn(l) {
  const { side, line } = DiffComments.lineRef(l);
  return `<button class="dv-cadd" type="button" data-side="${side}" data-line="${line}" title="${tr('この行にコメント・質問')}" aria-label="${tr('この行にコメント・質問')}">+</button>`;
}

function diffCommentFormHtml(f) {
  const ask = f.mode === 'ask';
  // 新しく書くときだけ「直させる」と「質問する」を選べる（書いたコメントの編集は「直させる」のまま）
  const modes = f.id
    ? ''
    : `<div class="dv-cmode" role="group" aria-label="${tr('コメントの種類')}"><button class="btn small ghost ${ask ? '' : 'on'}" type="button" data-dc="mode" data-mode="fix" title="${tr('直してほしいことを書きます。貯めておいて、まとめてエージェントに送ります')}">${tr('直させる')}</button><button class="btn small ghost ${ask ? 'on' : ''}" type="button" data-dc="mode" data-mode="ask" title="${tr('コードは変えずに、なぜこうしたのかを聞きます。答えはこの行の下に出ます')}">${tr('質問する')}</button></div>`;
  const qa = !ask && f.qa && f.qa.answer ? `<div class="dv-cqa muted">${tr('前の質問と答えも一緒に送ります')}</div>` : '';
  const ph = ask ? tr('なぜこうしたのかを聞く（コードは変えません。Ctrl/⌘ + Enter で質問）') : tr('コメントを書く（Ctrl/⌘ + Enter で追加）');
  const label = ask ? tr('質問する') : f.id ? tr('保存') : tr('コメントを追加');
  return `<div class="dv-cbox dv-cform ${ask ? 'ask' : ''}">${modes}<textarea id="diffCommentInput" rows="3" placeholder="${ph}">${esc(f.text)}</textarea>${qa}
    <div class="dv-cacts"><button class="btn small ghost" type="button" data-dc="cancel">${tr('キャンセル')}</button><button class="btn small primary" type="button" data-dc="save" ${ask && diffUi.asking ? 'disabled' : ''}>${label}</button></div></div>`;
}

function diffCommentBoxHtml(x) {
  const qa = x.qa && x.qa.answer ? `<div class="dv-cqa muted">${tr('質問から切り替えたコメント（前の質問と答えも一緒に送ります）')}</div>` : '';
  return `<div class="dv-cbox" data-cid="${x.id}"><div class="dv-ctext">${esc(x.text)}</div>${qa}
    <div class="dv-cacts"><button class="btn small ghost" type="button" data-dc="edit">${tr('編集')}</button><button class="btn small ghost" type="button" data-dc="delete">${tr('削除')}</button></div></div>`;
}

function diffQuestionBoxHtml(q) {
  const who = q.agent ? agentLabel(q.agent) : '';
  let answer;
  if (q.state === 'running') answer = `<div class="dv-qwait"><span class="spinner"></span><span>${tr('答えを考えています…（コードは変えません）')}</span></div>`;
  else if (q.state === 'error') answer = `<div class="dv-qerr">${tr('答えを出せませんでした: {error}', { error: esc(q.error || '') })}</div>`;
  else answer = `<div class="dv-qans">${who ? `<div class="dv-qwho">${esc(who)}</div>` : ''}<div class="dv-ctext">${esc(q.answer)}</div></div>`;
  const acts = [
    q.state === 'error' ? `<button class="btn small ghost" type="button" data-dq="retry">${tr('もう一度聞く')}</button>` : '',
    q.state === 'done' ? `<button class="btn small" type="button" data-dq="fix" title="${tr('この質問を「直させる」コメントにします（前の質問と答えも一緒に送ります）')}">${tr('直させる')}</button>` : '',
    `<button class="btn small ghost" type="button" data-dq="delete">${tr('削除')}</button>`,
  ].join('');
  return `<div class="dv-cbox dv-qbox" data-qid="${esc(q.id)}"><div class="dv-qq"><span class="dv-qtag">${tr('質問')}</span><span class="dv-ctext">${esc(q.question)}</span></div>${answer}
    <div class="dv-cacts">${acts}</div></div>`;
}

// その行の下に出す行（書いたコメントと、開いている入力欄）
function diffCommentRows(path, l, colspan) {
  const key = DiffComments.keyOf(path, DiffComments.lineRef(l));
  const f = diffUi.form;
  const here = f && DiffComments.keyOf(f.path, f) === key ? f : null;
  const asked = diffQuestions()
    .filter((q) => DiffComments.keyOf(q.path, q) === key && q.code === l.text)
    .map(diffQuestionBoxHtml);
  const boxes = diffComments()
    .filter((x) => DiffComments.keyOf(x.path, x) === key && x.code === l.text)
    .map((x) => (here && here.id === x.id ? diffCommentFormHtml(here) : diffCommentBoxHtml(x)));
  if (here && !here.id) boxes.push(diffCommentFormHtml(here));
  boxes.unshift(...asked);
  return boxes.length ? `<tr class="dv-crow"><td colspan="${colspan}">${boxes.join('')}</td></tr>` : '';
}

function drawDiffCommentBar(c) {
  const bar = $('diffCommentBar');
  if (!bar) return;
  const list = diffComments();
  // 差分が変わって、もう行に出せない質問（答えは読めるように、ここに出す）
  const lostQ = DiffComments.orphans(diffUi.files, diffQuestions());
  bar.classList.toggle('hidden', !list.length && !lostQ.length);
  if (!list.length && !lostQ.length) {
    bar.innerHTML = '';
    return;
  }
  const lostQHtml = lostQ.length
    ? `<div class="dv-corphans"><b>${tr('差分から消えた行への質問')}</b>${lostQ
        .map((q) => `<div class="dv-corphan dv-qorphan" data-qid="${esc(q.id)}"><code>${esc(`${q.path}:${q.line}`)}</code><span title="${esc(q.answer || q.error || '')}">${esc(q.question)}</span><button class="btn small ghost" type="button" data-dq="delete">${tr('削除')}</button></div>`)
        .join('')}</div>`
    : '';
  if (!list.length) {
    bar.innerHTML = lostQHtml;
    return;
  }
  const can = canSendFollow(c);
  const lost = DiffComments.orphans(diffUi.files, list);
  const lostHtml = lost.length
    ? `<div class="dv-corphans"><b>${tr('差分から消えた行へのコメント（このまま送れます）')}</b>${lost
        .map((x) => `<div class="dv-corphan" data-cid="${x.id}"><code>${esc(`${x.path}:${x.line}`)}</code><span>${esc(x.text)}</span><button class="btn small ghost" type="button" data-dc="delete">${tr('削除')}</button></div>`)
        .join('')}</div>`
    : '';
  bar.innerHTML = `<div class="dv-cbar-row"><span>${tr('コメント {n} 件', { n: list.length })}</span>${can ? '' : `<small class="muted">${tr('エージェントの作業中は送れません')}</small>`}<span class="spacer"></span>
    <button class="btn small primary" type="button" data-dc="send" ${can ? '' : 'disabled'}>${icon('send')}${tr('エージェントに送る')}</button></div>${lostHtml}${lostQHtml}`;
}

async function sendDiffComments(c, rerender) {
  const list = diffComments();
  if (!list.length || diffUi.sending) return;
  diffUi.sending = true;
  const ok = await run(() => api.send(c.id, DiffComments.buildMessage(list), null).then(() => true));
  diffUi.sending = false;
  if (!ok) return; // 送れなかったら、下書きは残す
  diffUi.comments.delete(c.id);
  if (diffUi.form && diffUi.form.id) diffUi.form = null;
  if (diffUi.cardId === c.id && state.tab === 'diff') rerender();
}

function saveDiffCommentForm(rerender) {
  const f = diffUi.form;
  if (!f || !f.text.trim()) return;
  if (f.mode === 'ask' && !f.id) return askDiffQuestion(f, rerender);
  const list = diffComments();
  const text = f.text.trim();
  const qa = f.qa && f.qa.answer ? { qa: f.qa } : {};
  const next = f.id
    ? list.map((x) => (x.id === f.id ? { ...x, text } : x))
    : [...list, { id: diffUi.nextComment++, path: f.path, side: f.side, line: f.line, code: f.code, text, ...qa }];
  diffUi.comments.set(diffUi.cardId, next);
  diffUi.form = null;
  rerender();
}

// 質問を送る（答えはカードの diffQuestions に入り、届いたら描き直す）
async function askDiffQuestion(f, rerender) {
  if (diffUi.asking) return;
  const cardId = diffUi.cardId;
  diffUi.asking = true;
  const ok = await run(() => api.askDiff(cardId, { path: f.path, side: f.side, line: f.line, code: f.code, question: f.text.trim() }).then(() => true));
  diffUi.asking = false;
  if (!ok) return; // 聞けなかったら、書いた質問は残す
  if (diffUi.form === f) diffUi.form = null;
  if (diffUi.cardId === cardId && state.tab === 'diff') rerender();
}

// 質問の箱のボタン（直させる・もう一度聞く・削除）
async function onDiffQuestionAct(act, qid, c, rerender) {
  const q = diffQuestions().find((x) => x.id === qid);
  if (!q) return;
  if (act === 'fix') {
    // 書きかけの入力欄があるときは、消さずにそちらへ戻す
    if (diffUi.form && diffUi.form.text.trim()) return focusDiffCommentForm();
    diffUi.form = { path: q.path, side: q.side, line: q.line, code: q.code, id: 0, text: DiffQuestion.fixDraft(q), mode: 'fix', qa: DiffQuestion.qaContext(q) };
    rerender();
    return focusDiffCommentForm();
  }
  if (act === 'retry') {
    const ok = await run(() => api.askDiff(c.id, { path: q.path, side: q.side, line: q.line, code: q.code, question: q.question }).then(() => true));
    if (ok) await run(() => api.deleteDiffQuestion(c.id, q.id));
    return;
  }
  if (act === 'delete') await run(() => api.deleteDiffQuestion(c.id, q.id));
}

function focusDiffCommentForm() {
  const input = $('diffCommentInput');
  if (!input) return;
  input.scrollIntoView({ block: 'nearest' });
  input.focus();
}

function onDiffCommentClick(e, c, files, rerender) {
  const add = e.target.closest('.dv-cadd');
  if (add) {
    // 書きかけの入力欄があるときは、消さずにそちらへ戻す
    if (diffUi.form && diffUi.form.text.trim()) return focusDiffCommentForm();
    const path = add.closest('.dv-fileblock').dataset.path;
    const ref = { side: add.dataset.side, line: Number(add.dataset.line) };
    const l = DiffComments.findLine(files.find((f) => f.path === path), ref);
    if (!l) return;
    diffUi.form = { path, ...ref, code: l.text, id: 0, text: '', mode: diffUi.lastMode || 'fix' };
    rerender();
    return focusDiffCommentForm();
  }
  const qact = e.target.closest('[data-dq]')?.dataset.dq;
  if (qact) return onDiffQuestionAct(qact, e.target.closest('[data-qid]')?.dataset.qid, c, rerender);
  const act = e.target.closest('[data-dc]')?.dataset.dc;
  if (!act) return;
  if (act === 'mode') {
    if (!diffUi.form) return;
    diffUi.form.mode = diffUi.lastMode = e.target.closest('[data-mode]').dataset.mode === 'ask' ? 'ask' : 'fix';
    rerender();
    return focusDiffCommentForm();
  }
  const id = Number(e.target.closest('[data-cid]')?.dataset.cid);
  if (act === 'send') return sendDiffComments(c, rerender);
  if (act === 'save') return saveDiffCommentForm(rerender);
  if (act === 'cancel') diffUi.form = null;
  if (act === 'edit') diffUi.form = { ...diffComments().find((x) => x.id === id) };
  if (act === 'delete') {
    const rest = diffComments().filter((x) => x.id !== id);
    if (rest.length) diffUi.comments.set(diffUi.cardId, rest);
    else diffUi.comments.delete(diffUi.cardId);
  }
  rerender();
  if (act === 'edit') focusDiffCommentForm();
}

function diffSplitHtml(file) {
  const side = (l, kind) => {
    if (!l) return '<td class="ln empty"></td><td class="code empty"></td>';
    const cls = l.type === 'ctx' ? '' : kind;
    const no = kind === 'del' ? l.oldNo : l.newNo;
    // 変わっていない行は左右で同じ行なので、右だけからコメントできるようにする
    const btn = kind === 'add' || l.type === 'del' ? diffCommentBtn(l) : '';
    return `<td class="ln ${cls}">${btn}${no ?? ''}</td><td class="code ${cls}">${esc(l.text)}</td>`;
  };
  const rows = [];
  for (const h of file.hunks) {
    rows.push(`<tr class="dv-hunk"><td class="ln"></td><td class="code" colspan="3">${esc(h.header)}</td></tr>`);
    for (const r of DiffParse.splitRows(h)) {
      if (r.type === 'meta') rows.push(`<tr class="dv-meta"><td class="ln"></td><td class="code" colspan="3">${esc(r.text)}</td></tr>`);
      else {
        rows.push(`<tr>${side(r.left, 'del')}${side(r.right, 'add')}</tr>`);
        if (r.left && r.left.type === 'del') rows.push(diffCommentRows(file.path, r.left, 4));
        if (r.right) rows.push(diffCommentRows(file.path, r.right, 4));
      }
    }
  }
  return `<table class="dv-tbl dv-split"><colgroup><col class="c-ln"><col><col class="c-ln"><col></colgroup><tbody>${rows.join('')}</tbody></table>`;
}

function diffLinesHtml(file) {
  if (file.binary) return tr('<div class="dv-note">バイナリファイルのため表示できません</div>');
  if (!file.hunks.length) {
    const why = file.status === 'R' ? tr('中身は変わらず、名前だけ変わりました') : file.meta.length ? esc(file.meta.join(' / ')) : tr('表示できる差分はありません');
    return `<div class="dv-note">${why}</div>`;
  }
  if (diffUi.split) return diffSplitHtml(file);
  const rows = [];
  for (const h of file.hunks) {
    rows.push(`<tr class="dv-hunk"><td class="ln" colspan="2"></td><td class="code">${esc(h.header)}</td></tr>`);
    for (const l of h.lines) {
      if (l.type === 'meta') {
        rows.push(`<tr class="dv-meta"><td class="ln" colspan="2"></td><td class="code">${esc(l.text)}</td></tr>`);
        continue;
      }
      const sign = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
      rows.push(`<tr class="dv-${l.type}"><td class="ln">${diffCommentBtn(l)}${l.oldNo ?? ''}</td><td class="ln">${l.newNo ?? ''}</td><td class="code"><span class="sg">${sign}</span>${esc(l.text)}</td></tr>`);
      rows.push(diffCommentRows(file.path, l, 3));
    }
  }
  return `<table class="dv-tbl"><tbody>${rows.join('')}</tbody></table>`;
}

// 差分のファイルに付ける「危ないところ」の印（diffUi.risk は今の差分から作る）
function diffRiskMark(path, withText) {
  const rs = DiffRisk.reasonsForFile(diffUi.risk, path);
  if (!rs.length) return '';
  const level = rs[0].level;
  const names = rs.map((r) => DiffRisk.labelOf(r.kind)).join(tr('・'));
  const tip = tr('注意: {names}', { names });
  return withText
    ? `<span class="risk-chip lvl-${level}" title="${esc(tip)}">${icon('alert')}${esc(names)}</span>`
    : `<span class="dv-risk-dot lvl-${level}" title="${esc(tip)}"></span>`;
}

// 差分の上に出す「どこから読むか」: 度合いの高い順に、理由と当てはまったファイル
function diffRiskHtml(files) {
  const r = diffUi.risk;
  if (!r || !r.reasons.length) return '';
  const indexOf = new Map(files.map((f, i) => [f.path, i]));
  const rows = r.reasons.map((x) => {
    const links = x.files.map((p) => `<button class="dv-risk-file" data-risk-file="${indexOf.get(p)}" title="${esc(p)}">${esc(p.split('/').pop())}</button>`).join('');
    const more = x.count > x.files.length ? `<span class="muted">${esc(tr('ほか {n} ファイル', { n: x.count - x.files.length }))}</span>` : '';
    const lines = x.kind === 'large' ? `<span class="muted">${esc(tr('{n} 行', { n: r.lines }))}</span>` : '';
    return `<li><span class="risk-chip lvl-${x.level}">${esc(DiffRisk.levelLabel(x.level))}</span><b>${esc(DiffRisk.labelOf(x.kind))}</b>${links}${more}${lines}</li>`;
  });
  return `<div class="dv-risk lvl-${r.level}"><div class="dv-risk-head">${icon('alert')}<b>${esc(DiffRisk.summary(r))}</b><span class="muted">${esc(tr('注意して見るところです。ファイル名を押すと、その差分へ移ります'))}</span></div><ul>${rows.join('')}</ul></div>`;
}

function diffFileHtml(file, index, step = 0, note = '') {
  const [label, cls] = DIFF_STATUS[file.status] || [file.status, 'fm'];
  const lines = file.hunks.reduce((n, h) => n + h.lines.length, 0);
  const big = lines > DIFF_BIG && !diffUi.openedBig.has(file.path);
  const collapsed = diffUi.collapsedFiles.has(file.path) || big;
  const name = file.status === 'R' && file.oldPath ? `${esc(file.oldPath)} → ${esc(file.newPath)}` : esc(file.path);
  const nums = file.binary ? tr('<span class="muted">バイナリ</span>') : `<span class="add">+${file.add}</span> <span class="del">-${file.del}</span>`;
  const body = big
    ? tr('<div class="dv-note">差分が大きいので折りたたんでいます（{lines} 行）<button class="btn small ghost" data-open-big="{index}">表示する</button></div>', { lines, index })
    : diffLinesHtml(file);
  return `<section class="dv-fileblock ${collapsed ? 'collapsed' : ''}" id="dvf-${index}" data-path="${esc(file.path)}">
    <header class="dv-fhead" data-toggle="${index}"><span class="dv-caret">▾</span>${step ? `<span class="dv-stepno">${step}</span>` : ''}<span class="wt-fs ${cls}">${label}</span><span class="dv-fpath" title="${esc(file.path)}">${name}</span>${diffRiskMark(file.path, true)}<span class="dv-fnums">${nums}</span>${changeBar(file.add, file.del, Math.max(file.add + file.del, 1))}</header>
    ${note ? `<div class="dv-tnote">${esc(note)}</div>` : ''}<div class="dv-fbody">${body}</div></section>`;
}

// ---- 変更の説明ツアー（読む順に並べ、ファイルごとの説明を付けて「次へ」で見ていく） ----

// 並べ替えに使えるツアー（作り直している途中・失敗したときも、前にできたものを使う）
function usableTour(c) {
  const t = c && c.diffTour;
  return t && Array.isArray(t.steps) && t.steps.length ? t : null;
}

const touring = (c) => !!(diffUi.tourOn && usableTour(c));

function diffTourListHtml(files, order, tour) {
  return order
    .map((i, n) => {
      const f = files[i];
      const [, cls] = DIFF_STATUS[f.status] || [f.status, 'fm'];
      const note = DiffTour.noteFor(tour, f.path);
      return `<li><div class="dv-row dv-file dv-step ${diffUi.active === f.path ? 'active' : ''}" data-file="${i}" data-step="${n}" title="${esc(f.path)}"><span class="dv-stepno">${n + 1}</span><span class="dv-dot ${cls}"></span><span class="dv-sbody"><span class="dv-name">${esc(f.path)}</span>${note ? `<span class="dv-snote">${esc(note)}</span>` : ''}</span></div></li>`;
    })
    .join('');
}

function diffTourBtnHtml(c) {
  const t = c.diffTour;
  if (t && t.state === 'running') return `<button class="btn small ghost" id="diffTourBtn" disabled>${tr('説明ツアーを作っています…')}</button>`;
  if (usableTour(c)) return `<button class="btn small ghost ${diffUi.tourOn ? 'on' : ''}" id="diffTourBtn" data-tour="toggle" title="${tr('読む順に並べ、ファイルごとの説明を付けて表示します')}">${tr('説明ツアー')}</button>`;
  return `<button class="btn small ghost" id="diffTourBtn" data-tour="make" title="${tr('エージェントに、変更を読む順に並べ直し、ファイルごとに1〜2行の説明を付けてもらいます')}">${tr('説明ツアーを作る')}</button>`;
}

function diffTourBarHtml(c, files, order) {
  const t = c.diffTour;
  const tour = usableTour(c);
  const err = t && t.state === 'error' && t.error ? `<div class="dv-tour-err">${tr('説明ツアーを作れませんでした: {message}', { message: esc(t.error) })} <button class="btn small ghost" data-tour="make">${tr('もう一度')}</button></div>` : '';
  if (!tour || !diffUi.tourOn) return err ? `<div class="dv-tour">${err}</div>` : '';
  const n = order.length;
  const step = Math.min(Math.max(diffUi.step, 0), n - 1);
  const f = files[order[step]];
  const note = DiffTour.noteFor(tour, f.path);
  const stale = tour.key && tour.key !== DiffTour.tourKey(files) ? `<div class="dv-tour-stale">${tr('ツアーを作ったあとで差分が変わりました。')} <button class="btn small ghost" data-tour="make">${tr('作り直す')}</button></div>` : '';
  return `<div class="dv-tour">${tour.summary ? `<div class="dv-tour-sum">${esc(tour.summary)}</div>` : ''}${stale}${err}
    <div class="dv-tour-row"><button class="btn small ghost" data-tour="prev" ${step <= 0 ? 'disabled' : ''}>${tr('← 前へ')}</button><span class="dv-tour-pos">${step + 1} / ${n}</span><button class="btn small" data-tour="next" ${step >= n - 1 ? 'disabled' : ''}>${tr('次へ →')}</button>
    <span class="dv-tour-cur"><code>${esc(f.path)}</code>${note ? ` — ${esc(note)}` : ''}</span>
    ${stale || (t && t.state === 'running') ? '' : `<button class="btn small ghost" data-tour="make" title="${tr('今の差分で、説明ツアーを作り直します')}">${tr('作り直す')}</button>`}</div></div>`;
}

function diffHtml(text, files, c) {
  if (!text.trim() || !files.length) return tr('<div class="muted pad">まだ変更はありません</div>');
  diffUi.risk = DiffRisk.analyze(files);
  const tree = DiffParse.buildTree(files);
  const tour = touring(c) ? usableTour(c) : null;
  const order = tour ? DiffTour.tourOrder(files, tour) : DiffParse.treeOrder(tree);
  const add = files.reduce((n, f) => n + f.add, 0);
  const del = files.reduce((n, f) => n + f.del, 0);
  return tr('<div class="dv {v}">\n    <div class="diff-stat"><button class="btn small ghost" id="toggleDiffTree" title="ファイルツリーの表示を切り替えます">{v2}</button>\n      <span><b>{length}</b> ファイル <span class="add">+{add}</span> <span class="del">-{del}</span></span>\n      <span class="spacer"></span>\n      <span class="dv-mode" role="group" aria-label="差分の並べ方"><button class="btn small ghost {v3}" data-diff-mode="unified" title="変更前と変更後を上下に並べます">上下</button><button class="btn small ghost {v4}" data-diff-mode="split" title="変更前を左、変更後を右に並べます">左右</button></span>\n      <button class="btn small ghost" id="diffExpandAll">すべて開く</button><button class="btn small ghost" id="diffCollapseAll">すべて閉じる</button>\n      <button class="btn small ghost" id="refreshDiff">更新</button>\n      <button class="btn small ghost" id="toggleDiffFull" title="{v5}">{v6}</button></div>\n    <div class="dv-main">\n      <nav class="dv-tree" id="diffTree"><ul>{v7}</ul></nav>\n      <div class="dv-files" id="diffFiles">{v8}</div>\n    </div></div>', { v: (diffUi.tree ? '' : 'no-tree'), v2: (icon('sidebar')), length: (files.length), add, del, v3: (diffUi.split ? '' : 'on'), v4: (diffUi.split ? 'on' : ''), v5: (diffUi.full ? tr('大きな表示を閉じます（Esc）') : tr('画面に大きく表示します')), v6: (diffUi.full ? icon('minimize') : icon('maximize')), v7: (tour ? diffTourListHtml(files, order, tour) : diffTreeHtml(tree, 0)), v8: (order.map((i, n) => (tour ? diffFileHtml(files[i], i, n + 1, DiffTour.noteFor(tour, files[i].path)) : diffFileHtml(files[i], i))).join('')) });
}

function bindDiff(body, c, files, rerender) {
  const filesEl = $('diffFiles');
  if (!filesEl) return;
  // 大きなファイルは開いたときに中身を入れ直すので、行コメントの操作は外側でまとめて受ける
  $('diffCommentBar').onclick = filesEl.onclick = (e) => onDiffCommentClick(e, c, files, rerender);
  filesEl.oninput = (e) => {
    if (e.target.id === 'diffCommentInput' && diffUi.form) diffUi.form.text = e.target.value;
  };
  onSendKey(filesEl, () => saveDiffCommentForm(rerender));
  $('toggleDiffTree').onclick = () => {
    diffUi.tree = !diffUi.tree;
    body.querySelector('.dv').classList.toggle('no-tree', !diffUi.tree);
  };
  body.querySelectorAll('[data-diff-mode]').forEach((b) => {
    b.onclick = () => {
      const split = b.dataset.diffMode === 'split';
      if (split === diffUi.split) return;
      diffUi.split = split;
      localStorage.setItem(DIFF_SPLIT_KEY, split ? '1' : '0');
      rerender();
    };
  });
  $('toggleDiffFull').onclick = () => {
    diffUi.full = !diffUi.full;
    rerender();
  };
  $('diffExpandAll').onclick = () => {
    diffUi.collapsedFiles.clear();
    files.forEach((f) => diffUi.openedBig.add(f.path));
    rerender();
  };
  $('diffCollapseAll').onclick = () => {
    files.forEach((f) => diffUi.collapsedFiles.add(f.path));
    rerender();
  };
  body.querySelectorAll('.dv-row[data-dir]').forEach((el) => {
    el.onclick = () => {
      const p = el.dataset.dir;
      if (diffUi.collapsedDirs.has(p)) diffUi.collapsedDirs.delete(p);
      else diffUi.collapsedDirs.add(p);
      el.parentElement.classList.toggle('closed');
    };
  });
  const setActive = (path) => {
    diffUi.active = path;
    body.querySelectorAll('.dv-file').forEach((x) => x.classList.toggle('active', files[x.dataset.file].path === path));
  };
  body.querySelectorAll('.dv-file').forEach((el) => {
    el.onclick = () => {
      const f = files[el.dataset.file];
      const sec = $(`dvf-${el.dataset.file}`);
      if (diffUi.collapsedFiles.delete(f.path)) sec.classList.remove('collapsed');
      setActive(f.path);
      filesEl.scrollTop = Math.max(0, sec.offsetTop - 10);
    };
  });
  body.querySelectorAll('[data-risk-file]').forEach((el) => {
    el.onclick = () => {
      const i = el.dataset.riskFile;
      const f = files[i];
      const sec = $(`dvf-${i}`);
      if (!f || !sec) return;
      if (diffUi.collapsedFiles.delete(f.path)) sec.classList.remove('collapsed');
      setActive(f.path);
      filesEl.scrollTop = Math.max(0, sec.offsetTop - 10);
    };
  });
  body.querySelectorAll('.dv-fhead').forEach((el) => {
    el.onclick = () => {
      const f = files[el.dataset.toggle];
      const sec = el.parentElement;
      const closed = sec.classList.toggle('collapsed');
      if (closed) diffUi.collapsedFiles.add(f.path);
      else {
        diffUi.collapsedFiles.delete(f.path);
        if (!diffUi.openedBig.has(f.path) && sec.querySelector('[data-open-big]')) {
          diffUi.openedBig.add(f.path);
          sec.querySelector('.dv-fbody').innerHTML = diffLinesHtml(f);
        }
      }
    };
  });
  body.querySelectorAll('[data-open-big]').forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      const f = files[b.dataset.openBig];
      diffUi.openedBig.add(f.path);
      diffUi.collapsedFiles.delete(f.path);
      const sec = b.closest('.dv-fileblock');
      sec.classList.remove('collapsed');
      sec.querySelector('.dv-fbody').innerHTML = diffLinesHtml(f);
    };
  });
}

async function renderDiff(c) {
  const body = $('detailBody');
  const same = diffUi.cardId === c.id;
  if (!same) {
    Object.assign(diffUi, { cardId: c.id, active: null });
    diffUi.collapsedDirs.clear();
    diffUi.collapsedFiles.clear();
    diffUi.openedBig.clear();
    diffUi.form = null;
  }
  diffUi.redraw = null; // 読み込み中は、前の描き方（別のタスクのことがある）で描き直さない
  if (!same) diffUi.step = 0;
  const prev = same ? $('diffFiles') : null;
  if (!prev) diffUi.full = false; // 別のタスク・別のタブから来たときは、普通の表示で開く
  const top = prev ? prev.scrollTop : 0;
  if (!prev) body.innerHTML = tr('<div class="muted pad">読み込み中…</div>');
  const d = c.worktreePath || c.status === 'done' ? await run(() => api.diff(c.id)) : '';
  if (state.selected !== c.id || state.tab !== 'diff') return;
  const text = d || '';
  const files = DiffParse.parseDiff(text);
  diffUi.files = files;
  let first = true;
  const draw = () => {
    const keep = first || !$('diffFiles') ? top : $('diffFiles').scrollTop;
    first = false;
    diffUi.redraw = draw;
    diffUi.qsig = diffQuestionSig();
    const cur = card(c.id) || c;
    diffUi.tourSig = diffTourSig(cur);
    body.innerHTML = diffHtml(text, files, cur);
    applyDiffFull(body, draw);
    const r = $('refreshDiff');
    if (r) r.onclick = () => renderDiff(card(c.id) || c);
    const stat = body.querySelector('.diff-stat');
    if (stat) {
      stat.querySelector('.spacer').insertAdjacentHTML('afterend', diffTourBtnHtml(cur));
      const order = touring(cur) ? DiffTour.tourOrder(files, usableTour(cur)) : [];
      stat.insertAdjacentHTML('afterend', `${diffTourBarHtml(cur, files, order)}<div class="dv-cbar hidden" id="diffCommentBar"></div>${diffRiskHtml(files)}`);
      bindDiffTour(body, cur, files, order, draw);
    }
    bindDiff(body, c, files, draw);
    drawDiffCommentBar(card(c.id) || c);
    if ($('diffFiles')) $('diffFiles').scrollTop = keep;
  };
  diffUi.redraw = draw;
  draw();
}

// 差分を描き直す。書きかけの入力欄にカーソルがあったら、描き直したあとも同じ所に戻す
function redrawDiffKeepingInput() {
  const input = $('diffCommentInput');
  const focused = input && document.activeElement === input;
  const sel = focused ? [input.selectionStart, input.selectionEnd] : null;
  diffUi.redraw();
  const next = $('diffCommentInput');
  if (focused && next) {
    next.focus({ preventScroll: true });
    next.setSelectionRange(sel[0], sel[1]);
  }
}

// 画面の描き直しが要るツアーの変化（作り始めた・できた・失敗した）
function diffTourSig(c) {
  const t = c && c.diffTour;
  return t ? `${c.id}:${t.state}:${t.at || 0}:${t.error || ''}` : `${c ? c.id : ''}:`;
}

function bindDiffTour(body, c, files, order, rerender) {
  const go = (step) => {
    diffUi.step = Math.min(Math.max(step, 0), order.length - 1);
    const i = order[diffUi.step];
    diffUi.active = files[i].path;
    diffUi.collapsedFiles.delete(files[i].path);
    rerender();
    const filesEl = $('diffFiles');
    const sec = $(`dvf-${i}`);
    if (filesEl && sec) filesEl.scrollTop = Math.max(0, sec.offsetTop - 10);
  };
  const bindButtons = (scope) => {
    scope.querySelectorAll('[data-tour]').forEach((b) => {
      b.onclick = async () => {
        const act = b.dataset.tour;
        if (act === 'toggle') {
          diffUi.tourOn = !diffUi.tourOn;
          return rerender();
        }
        if (act === 'make') {
          diffUi.tourOn = true;
          b.disabled = true;
          await run(() => api.diffTour(c.id));
          return;
        }
        if (act === 'prev') return go(diffUi.step - 1);
        if (act === 'next') return go(diffUi.step + 1);
      };
    });
  };
  bindButtons(body);
  // 左の一覧で選んだファイルを、今のステップにする（ファイルへの移動は bindDiff が行う）
  body.querySelectorAll('.dv-step').forEach((el) => {
    el.addEventListener('click', () => {
      diffUi.step = Number(el.dataset.step) || 0;
      const bar = body.querySelector('.dv-tour');
      if (!bar) return;
      const fresh = document.createElement('div');
      fresh.innerHTML = diffTourBarHtml(c, files, order);
      const next = fresh.firstElementChild;
      bar.replaceWith(next);
      bindButtons(next);
    });
  });
}

// 差分を画面に大きくモーダルで出す（.dv をそのまま画面いっぱいに広げ、後ろを暗くする）
function applyDiffFull(body, rerender) {
  const dv = body.querySelector('.dv');
  if (!dv) {
    diffUi.full = false;
    return;
  }
  dv.classList.toggle('full', diffUi.full);
  if (!diffUi.full) return;
  const bd = document.createElement('div');
  bd.className = 'dv-backdrop';
  bd.onmousedown = () => {
    diffUi.full = false;
    rerender();
  };
  body.prepend(bd);
  dv._closeFull = bd.onmousedown;
}
// Esc は、大きな表示を閉じるだけにする（詳細パネルは閉じない）
document.addEventListener(
  'keydown',
  (ev) => {
    if (ev.key !== 'Escape' || document.querySelector('.img-overlay') || !$('modal').classList.contains('hidden')) return;
    const dv = document.querySelector('.dv.full');
    if (!dv || !dv._closeFull) return;
    dv._closeFull();
    ev.stopImmediatePropagation();
  },
  true,
);

// ---------------- worktree タブ ----------------

const FILE_STATUS = { A: [tr('追加'), 'fa'], M: [tr('変更'), 'fm'], D: [tr('削除'), 'fd'], '?': [tr('新規'), 'fn'], T: [tr('種類変更'), 'fm'] };
function ago(t) {
  if (!t) return '';
  const ms = typeof t === 'number' ? t : Date.parse(t);
  if (!ms) return '';
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return tr('{s}秒前', { s });
  if (s < 3600) return tr('{m}分前', { m: (Math.floor(s / 60)) });
  if (s < 86400) return tr('{h}時間前', { h: (Math.floor(s / 3600)) });
  return tr('{d}日前', { d: (Math.floor(s / 86400)) });
}

function changeBar(add, del, max) {
  const w = (n) => (max ? Math.max(n ? 2 : 0, Math.round((n / max) * 60)) : 0);
  return `<span class="wt-bar"><span class="a" style="width:${w(add)}px"></span><span class="d" style="width:${w(del)}px"></span></span>`;
}

function fileListHtml(files, { showTime } = {}) {
  if (!files.length) return tr('<div class="muted small wt-empty">なし</div>');
  const max = Math.max(...files.map((f) => f.add + f.del), 1);
  // 新しく触ったファイルが上に来るようにする（未コミットのみ）
  const list = showTime ? [...files].sort((a, b) => (b.mtime || 0) - (a.mtime || 0)) : files;
  return `<ul class="wt-files">${list
    .map((f) => {
      const [label, cls] = FILE_STATUS[f.status] || [f.status, 'fm'];
      const slash = f.path.lastIndexOf('/');
      const dir = slash >= 0 ? f.path.slice(0, slash + 1) : '';
      const name = f.path.slice(slash + 1);
      const nums = f.binary ? tr('<span class="muted">バイナリ</span>') : `<span class="add">+${f.add}</span> <span class="del">-${f.del}</span>`;
      return `<li title="${esc(f.path)}"><span class="wt-fs ${cls}">${label}</span><span class="wt-path"><span class="muted">${esc(dir)}</span>${esc(name)}</span>
        ${showTime && f.mtime ? `<span class="wt-time muted">${ago(f.mtime)}</span>` : ''}<span class="wt-nums">${nums}</span>${changeBar(f.add, f.del, max)}</li>`;
    })
    .join('')}</ul>`;
}

function sumChanges(files) {
  return files.reduce((s, f) => ({ add: s.add + f.add, del: s.del + f.del }), { add: 0, del: 0 });
}

function worktreeHtml(c, data) {
  const refresh = tr('<button class="btn small ghost" id="refreshWt">更新</button>');
  const others = worktreeListHtml(c, data.worktrees || []);
  if (!data.exists) {
    const why =
      c.status === 'done'
        ? tr('マージが終わったので worktree は片付けられました。')
        : c.status === 'todo'
          ? tr('まだ worktree はありません。「開始」を押すと、このタスク専用の worktree とブランチが作られます。')
          : tr('worktree が見つかりません（削除された可能性があります）。');
    return `<div class="wt-toolbar"><span class="muted">${esc(why)}</span>${refresh}</div>${c.branch ? tr('<div class="pad small muted">ブランチ: <code>{branch}</code></div>', { branch: (esc(c.branch)) }) : ''}${others}`;
  }
  const scripts = '<div id="wtScripts"></div>';
  const s = data.status;
  const live = c.status === 'running' || c.status === 'queued';
  const cs = sumChanges(s.committed);
  const us = sumChanges(s.uncommitted);
  const latest = s.uncommitted.reduce((m, f) => Math.max(m, f.mtime || 0), 0);

  // ベース → コミット → 未コミット をつないだ縦のグラフ
  const nodes = [];
  if (s.behind > 0) nodes.push(tr('<li class="g-behind"><span class="g-dot"></span><div><b>{baseBranch}</b> はその後 <b>{behind}</b> コミット進んでいます<div class="muted small">マージ時にコンフリクトが起きることがあります</div></div></li>', { baseBranch: (esc(s.baseBranch)), behind: (s.behind) }));
  nodes.push(tr('<li class="g-base"><span class="g-dot"></span><div><span class="g-tag">ベース</span> <code>{short}</code> {subject}<div class="muted small">{v} から分岐 {v2}</div></div></li>', { short: (esc(s.base.short)), subject: (esc(s.base.subject)), v: (esc(s.baseBranch || '')), v2: (ago(s.base.date)) }));
  for (const k of s.commits) {
    nodes.push(tr('<li class="g-commit"><span class="g-dot"></span><div><code>{v}</code> {subject}<div class="muted small">{files} ファイル <span class="add">+{add}</span> <span class="del">-{del}</span> · {v2}</div></div></li>', { v: (esc(k.sha.slice(0, 7))), subject: (esc(k.subject)), files: (k.files), add: (k.add), del: (k.del), v2: (ago(k.date)) }));
  }
  if (s.uncommitted.length) {
    nodes.push(tr('<li class="g-wip {v}"><span class="g-dot"></span><div><span class="g-tag wip">{v2}</span> {length} ファイル <span class="add">+{add}</span> <span class="del">-{del}</span>{v3}</div></li>', { v: (live ? 'live' : ''), v2: (live ? tr('作業中') : tr('未コミット')), length: (s.uncommitted.length), add: (us.add), del: (us.del), v3: (latest ? tr('<div class="muted small">最後の編集 {v}</div>', { v: (ago(latest)) }) : '') }));
  } else if (live) {
    nodes.push(tr('<li class="g-wip live"><span class="g-dot"></span><div><span class="g-tag wip">作業中</span> <span class="muted">まだファイルの変更はありません</span></div></li>'));
  }
  nodes.reverse(); // 新しいものを上に

  return scripts + tr('<div class="wt-toolbar">\n      <span class="wt-sum"><b>{length}</b> コミット · <b>{length2}</b> ファイル(コミット済み) · <b>{length3}</b> ファイル(未コミット)</span>\n      {v}{refresh}</div>\n    <div class="pad wt">\n      <dl class="wt-meta">\n        <dt>場所</dt><dd><code>{path}</code></dd>\n        <dt>ブランチ</dt><dd><code>{branch}</code> ← <code>{v2}</code></dd>\n        <dt>HEAD</dt><dd><code>{short}</code> {subject}</dd>\n      </dl>\n      <h4>流れ</h4>\n      <ul class="wt-graph">{v3}</ul>\n      <h4>未コミットの変更 <span class="muted small">{v4}</span></h4>\n      {v5}\n      {v6}\n      <h4>コミット済みの変更（ベースから） <span class="muted small">{v7}</span></h4>\n      {v8}\n    </div>{others}', { length: (s.commits.length), length2: (s.committed.length), length3: (s.uncommitted.length), v: (live ? tr('<span class="muted small">自動で更新中</span>') : ''), refresh, path: (esc(s.path)), branch: (esc(s.branch)), v2: (esc(s.baseBranch || s.base.short)), short: (esc(s.head.short)), subject: (esc(s.head.subject)), v3: (nodes.join('')), v4: (s.uncommitted.length ? `+${us.add} -${us.del}` : ''), v5: (fileListHtml(s.uncommitted, { showTime: true })), v6: (s.untrackedTruncated ? tr('<div class="muted small">ほか {untrackedTruncated} 個の新規ファイルは省略しました</div>', { untrackedTruncated: (s.untrackedTruncated) }) : ''), v7: (s.committed.length ? `+${cs.add} -${cs.del}` : ''), v8: (fileListHtml(s.committed)), others });
}

// 同じリポジトリで並列に動いている worktree の一覧
function worktreeListHtml(c, list) {
  if (!list.length) return '';
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const byPath = new Map(state.board.cards.filter((x) => x.worktreePath).map((x) => [norm(x.worktreePath), x]));
  return tr('<div class="pad wt"><h4>このリポジトリの worktree（{length}）</h4><ul class="wt-list">{v}</ul></div>', { length: (list.length), v: (list
    .map((w) => {
      const owner = byPath.get(norm(w.path));
      const me = owner && owner.id === c.id;
      const label = w.main ? tr('<span class="g-tag">メイン</span>') : owner ? `<span class="badge b-${owner.status}">${STATUS_LABEL[owner.status]}</span>` : tr('<span class="badge">ほか</span>');
      return `<li class="${me ? 'me' : ''}" ${owner && !me ? `data-card="${esc(owner.id)}"` : ''}>${label}
        <span class="wt-l-title">${owner ? esc(owner.title) : esc(w.path.split(/[\\/]/).pop())}${me ? tr(' <span class="muted small">（このタスク）</span>') : ''}</span>
        <code class="muted small">${esc(w.branch || (w.detached ? 'detached' : ''))}</code></li>`;
    })
    .join('')) });
}

let wtLoading = false;
async function renderWorktree(c, { quiet } = {}) {
  const body = $('detailBody');
  if (!quiet) body.innerHTML = tr('<div class="muted pad">読み込み中…</div>');
  wtLoading = true;
  let data;
  try {
    data = quiet ? await api.worktree(c.id).catch(() => null) : await run(() => api.worktree(c.id));
  } finally {
    wtLoading = false;
  }
  if (state.selected !== c.id || state.tab !== 'worktree') return;
  if (!data) {
    if (!quiet) body.innerHTML = tr('<div class="muted pad">worktree の状況を読み込めませんでした</div>');
    return;
  }
  const top = body.scrollTop;
  body.innerHTML = worktreeHtml(card(c.id) || c, data);
  body.scrollTop = top;
  const r = $('refreshWt');
  if (r) r.onclick = () => renderWorktree(card(c.id) || c);
  body.querySelectorAll('.wt-list li[data-card]').forEach((li) => (li.onclick = () => select(li.dataset.card)));
  if (scriptView.id !== c.id) scriptView = { id: c.id, data: null, top: null };
  paintScripts();
  loadScripts(c.id);
}

// ---------- worktree のスクリプト（セットアップ・片付け・実行） ----------

const SCRIPT_LABEL = { run: tr('実行'), setup: tr('セットアップ'), teardown: tr('片付け') };
let scriptView = { id: null, data: null, top: null }; // top: 出力を手で遡っているときのスクロール位置

function scriptResultText(r) {
  const label = SCRIPT_LABEL[r.kind];
  if (r.running) return tr('{label} を実行中です…', { label });
  if (r.stopped) return tr('{label} を止めました', { label });
  if (r.timedOut) return tr('{label} は時間切れで止めました', { label });
  if (r.code === 0) return tr('{label} が終わりました', { label });
  return tr('{label} が失敗しました（{reason}）', { label, reason: r.error ? esc(r.error) : tr('終了コード {code}', { code: r.code === null ? '?' : r.code }) });
}

function scriptPortsHtml(data) {
  if (!data.port) return '';
  return `<div class="wt-script-bar muted small">${tr('このタスクのポート: {first}〜{last}（環境変数 WORKTREE_KANBAN_PORT と PORT は {first}）', { first: data.port, last: data.port + data.portCount - 1 })}</div>`;
}

function scriptPanelHtml(data) {
  return scriptPortsHtml(data) + scriptButtonsHtml(data);
}

function scriptButtonsHtml(data) {
  if (!Object.values(data.scripts).some(Boolean)) return tr('<div class="wt-script-bar muted small">設定の「ブランチと取り込み」にスクリプトを書くと、ここから動かせます。</div>');
  const r = data.run;
  const busy = !!(r && r.running);
  const buttons = ['run', 'setup', 'teardown'].filter((k) => data.scripts[k]).map((k) => `<button class="btn small ${k === 'run' ? 'primary' : 'ghost'}" data-script="${k}" ${busy ? 'disabled' : ''}>${SCRIPT_LABEL[k]}</button>`);
  const stop = busy ? `<button class="btn small danger" data-script="stop">${tr('スクリプトを止める')}</button>` : '';
  const output = r ? `<pre class="wt-script-out">${esc(r.output) || tr('（まだ出力はありません）')}</pre>` : '';
  return `<div class="wt-script-bar">${buttons.join('')}${stop}${r ? `<span class="muted small">${scriptResultText(r)}</span>` : ''}</div>${output}`;
}

function paintScripts() {
  const box = $('wtScripts');
  if (!box || !scriptView.data) return;
  const { id } = scriptView;
  box.innerHTML = scriptPanelHtml(scriptView.data);
  const pre = box.querySelector('pre');
  if (pre) {
    pre.scrollTop = scriptView.top === null ? pre.scrollHeight : scriptView.top;
    pre.onscroll = () => (scriptView.top = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 30 ? null : pre.scrollTop);
  }
  box.querySelectorAll('[data-script]').forEach((b) => {
    b.onclick = async () => {
      const kind = b.dataset.script;
      if (kind === 'teardown' && !confirm(tr('片付けスクリプトを実行しますか？ worktree は消しません。'))) return;
      const data = await run(() => (kind === 'stop' ? api.stopScript(id) : api.runScript(id, kind)));
      if (data && scriptView.id === id) {
        scriptView.data = data;
        scriptView.top = null;
        paintScripts();
      }
    };
  });
}

async function loadScripts(id) {
  const data = await api.scripts(id).catch(() => null);
  if (!data || scriptView.id !== id || state.selected !== id || state.tab !== 'worktree') return;
  scriptView.data = data;
  paintScripts();
}

// スクリプトが動いているあいだは、出力を追いかける
setInterval(() => {
  const r = scriptView.data && scriptView.data.run;
  if (r && r.running && state.tab === 'worktree' && state.selected === scriptView.id && !document.hidden) loadScripts(scriptView.id);
}, 1000);

// 実行中は worktree タブを自動で更新する
setInterval(() => {
  if (state.tab !== 'worktree' || !state.selected || wtLoading || document.hidden) return;
  const c = card(state.selected);
  if (c && (c.status === 'running' || c.status === 'queued') && c.worktreePath) renderWorktree(c, { quiet: true });
}, 4000);

const BTW_STATE = { sent: tr('送信済み'), delivered: tr('反映済み'), queued: tr('開始時に渡します'), follow: tr('終了後に追加指示'), lost: tr('届きませんでした') };
function btwListHtml(c) {
  const list = c.btw || [];
  if (!list.length) return tr('<div class="muted small">まだ送っていません</div>');
  return list
    .map((m) => `<div class="btw-item"><div class="btw-text">${esc(m.text)}</div><div class="btw-meta"><span class="btw-st st-${m.state}">${BTW_STATE[m.state] || m.state}</span> ${new Date(m.at).toLocaleTimeString(I18n.locale())}</div></div>`)
    .join('');
}

function updateBtwTab(c) {
  const n = (c && c.btw ? c.btw.length : 0);
  $('btwTab').textContent = n ? `btw (${n})` : 'btw';
  const live = c && (c.status === 'running' || c.status === 'queued');
  $('btwTab').classList.toggle('live', !!live);
  // Codex（app-server）は作業の途中に足し、ACP で動く CLI は今の作業を止めて続きから渡す。
  // Antigravity / Droid や、それが使えないときは、終了後に追加指示／待機中は開始の指示に付け足す
  const a = c ? agentOf(c) : 'claude';
  $('btwTab').title = a === 'claude'
    ? tr('実行中のエージェントに、作業を止めずにメッセージを送ります')
    : a === 'antigravity' || a === 'droid'
      ? tr('{v} では、実行中に送ると今の作業のあと追加指示として送ります（待機中なら開始するときの指示に付け足します）', { v: (agentLabel(a)) })
      : tr('{v} では、承認のやりとりができる起動のしかたで動いているときは、実行中のエージェントに渡します（Codex は作業を止めずに、ACP の CLI は今の作業を止めて続きから）。それ以外は、今の作業のあと追加指示として送ります', { v: (agentLabel(a)) });
}

function btwHelp(c) {
  if (c.rpcKind === 'codex') return tr('Codex は今の作業を止めずにメッセージを受け取ります。');
  if (c.rpcKind === 'acp') return tr('エージェントは今の作業を一度止め、メッセージを受け取ってから作業を再開します。');
  const nonClaude = agentOf(c) !== 'claude';
  return nonClaude
    ? tr('{v} では、作業の途中にはメッセージを差し込めません。実行中に送ると今の作業は続け、終わったあとに「追加指示」として送ります。待機中なら、開始するときの指示に付け足します。', { v: (agentLabel(agentOf(c))) })
    : tr('エージェントの作業を止めずに、メッセージを送れます（例:「テストも書いて」「その API は使わないで」）。Claude Code は今の作業の途中で読み、そのまま反映します。');
}

// btw のタブの下に出す案内（実行中か・質問の返事を待っているかで変わる）
function btwHint(c) {
  const live = c.status === 'running' || c.status === 'queued';
  const nonClaude = agentOf(c) !== 'claude';
  return waitingAnswer(c)
    ? tr('{v} が質問の返事を待っているので、送ると質問への返事として渡します', { v: (agentShort(agentOf(c))) })
    : !live
      ? (c.status === 'todo' ? tr('開始すると送れるようになります') : tr('作業が終わったあとは、下の「追加指示」を使ってください'))
      : c.status === 'queued'
        ? tr('待機中なので、開始するときの指示に付け足します')
        : nonClaude && !c.rpcKind
          ? tr('今の作業は続け、終わったあとに追加指示として送ります')
          : tr('送ると、すぐに実行中のエージェントに届きます');
}

async function renderDetailBody() {
  const c = card(state.selected);
  if (!c) return;
  const body = $('detailBody');
  GalleryView.unmount(); // 「ギャラリー」タブの読み込んだ中身を片付ける（タブを出すときに作り直す）
  // ターミナルは本文の高さいっぱいに出し、本文自体はスクロールさせない
  body.classList.toggle('term-mode', state.tab === 'terminal');
  if (state.tab === 'info') {
    renderInfo(c);
  } else if (state.tab === 'chat') {
    renderChatTab(body, c);
    body.scrollTop = body.scrollHeight;
  } else if (state.tab === 'log') {
    const logs = state.logs.get(c.id) || [];
    if (logs.length) renderChatLog(body, c, logs);
    else {
      state.chat = null;
      body.innerHTML = `<div class="muted pad">${isChat(c) ? tr('まだ会話はありません。') : tr('まだログはありません。「開始」を押すと {v} が動き出します。', { v: (agentLabel(agentOf(c))) })}</div><div id="logActions" class="log-actions"></div>`;
      drawLogActions(c, true);
    }
    body.scrollTop = body.scrollHeight;
  } else if (state.tab === 'diff') {
    await renderDiff(c);
  } else if (state.tab === 'worktree') {
    await renderWorktree(c);
  } else if (state.tab === 'compare') {
    await CompareView.render(c, body);
  } else if (state.tab === 'verify') {
    await VerifyView.render(c, body);
  } else if (state.tab === 'gallery') {
    GalleryView.mount(body, c.id);
  } else if (state.tab === 'browser') {
    BrowserView.show(true);
    BrowserView.render(c);
  } else if (state.tab === 'btw') {
    const live = c.status === 'running' || c.status === 'queued';
    const help = btwHelp(c);
    const hint = btwHint(c);
    body.innerHTML = tr('<div class="pad btw">\n      <p class="muted small">{help}</p>\n      <div id="btwList" class="btw-list">{v}</div>\n      <div class="composer">\n        <textarea id="btwInput" rows="3" placeholder="{v2}" {v3}></textarea>\n        <button class="composer-send" id="btwSend" title="送信（Ctrl/⌘ + Enter）" aria-label="送信" {v3}>{v4}</button>\n      </div>\n      <div class="btw-actions"><span class="muted small">{hint}</span></div>\n    </div>', { help, v: (btwListHtml(c)), v2: (live ? tr('btw: …（Ctrl/⌘ + Enter で送信）') : tr('エージェントが実行中のときに送れます')), v3: (live ? '' : 'disabled'), v4: (icon('send')), hint });
    const send = async () => {
      const text = $('btwInput').value.trim();
      if (!text) return;
      const ok = await run(() => api.btw(c.id, text).then(() => true));
      if (ok) {
        $('btwInput').value = '';
        $('btwInput').focus();
      }
    };
    $('btwSend').onclick = send;
    onSendKey($('btwInput'), send);
    if (live) $('btwInput').focus();
  } else if (state.tab === 'progress') {
    renderProgress(c, { force: true });
  } else if (state.tab === 'subtasks') {
    renderSubtasksTab(c, { force: true });
  } else if (state.tab === 'terminal') {
    // ボードが変わるたびに呼ばれても、出しているターミナルは作り直さない（terminal-view.js）
    await TerminalView.renderCardTab(body, c);
  }
}

// ---------------- 添付ファイル ----------------
// 指示の入力欄に、ファイル（画像・PDF・テキストなど）を付ける。貼り付け・ドラッグ＆ドロップ・添付ボタンで足せる。
// 中身は base64 で読んで送る（遠隔操作でもそのままホストに届く。ホストが作業フォルダの外に保存して、エージェントに渡す）

const ATTACH_MAX_FILES = 10;
const ATTACH_MAX_BYTES = 20 * 1024 * 1024; // 合わせて（1つでも）この大きさまで。ホスト側でも同じ上限で確かめる

function fmtBytes(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  if (n >= 1024) return `${Math.round(n / 1024)}KB`;
  return `${n}B`;
}

function readFileAsAttachment(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result || '');
      const i = url.indexOf(',');
      resolve({ name: file.name || 'clipboard.png', mediaType: file.type || '', size: file.size, data: i >= 0 ? url.slice(i + 1) : '' });
    };
    r.onerror = () => reject(new Error(tr('「{name}」を読めませんでした', { name: (file.name) })));
    r.readAsDataURL(file);
  });
}

/**
 * 入力欄に添付ファイルの欄を付ける
 * @param {{ box: HTMLElement, input: HTMLElement, drop?: HTMLElement, enabled?: () => boolean }} o
 *   box: 添付ボタンと添付の一覧を描く場所 / input: 貼り付けを受け取る入力欄 / drop: ドロップを受け取る場所（省略すると input）
 * @returns {{ list: () => object[], clear: () => void, render: () => void }}
 */
function attachField({ box, input, drop, enabled = () => true, initial = [] }) {
  // initial: 先に付けておくファイル [{ name, mediaType, data(base64) }]（内蔵ブラウザの「タスクにする」のスクリーンショットなど）
  let items = (initial || []).slice(0, ATTACH_MAX_FILES).map((a) => ({ ...a, size: Math.floor((String(a.data || '').length * 3) / 4) }));
  const total = () => items.reduce((n, a) => n + a.size, 0);
  const add = async (files) => {
    if (!enabled()) return;
    const list = Array.from(files || []).filter((f) => f && f.size >= 0);
    if (!list.length) return;
    for (const f of list) {
      if (items.length >= ATTACH_MAX_FILES) return toast(tr('添付できるファイルは {ATTACH_MAX_FILES} 個までです', { ATTACH_MAX_FILES }));
      if (total() + f.size > ATTACH_MAX_BYTES) return toast(tr('添付ファイルは合わせて {v} までです（「{name}」は付けられませんでした）', { v: (fmtBytes(ATTACH_MAX_BYTES)), name: (f.name) }));
      try {
        const a = await readFileAsAttachment(f);
        // クリップボードの画像は名前が同じ（image.png）なので、時刻を付けて見分けられるようにする
        if (!f.name || f.name === 'image.png') a.name = `clipboard-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}-${items.length + 1}.png`;
        items.push(a);
      } catch (err) {
        toast(err.message);
      }
    }
    render();
  };
  let shown = null; // 最後に描いたときに使えたか
  const render = () => {
    const on = enabled();
    shown = on;
    box.classList.toggle('hidden', !on);
    if (!on) return;
    box.innerHTML = tr('<button type="button" class="btn small ghost attach-pick" title="ファイルを選んで添付します（貼り付け・ドラッグ＆ドロップでも付けられます）">{v}ファイルを添付</button><input type="file" multiple class="hidden attach-input" />\n      {v2}', { v: (icon('paperclip')), v2: (items.map((a, i) => tr('<span class="attach-chip" title="{name}（{v}）">{v2}<span class="attach-name">{name}</span><span class="muted">{v}</span><button type="button" class="chip-x" data-i="{i}" title="添付を外す">×</button></span>', { name: (esc(a.name)), v: (fmtBytes(a.size)), v2: (IMG_TYPES.has(a.mediaType) ? `<img src="data:${a.mediaType};base64,${a.data}" alt="" />` : icon('file')), i })).join('')) });
    const fi = box.querySelector('.attach-input');
    box.querySelector('.attach-pick').onclick = () => fi.click();
    fi.onchange = () => add(fi.files);
    box.querySelectorAll('.chip-x').forEach((b) => {
      b.onclick = () => {
        items.splice(Number(b.dataset.i), 1);
        render();
      };
    });
  };
  input.addEventListener('paste', (e) => {
    const files = e.clipboardData && e.clipboardData.files;
    if (!enabled() || !files || !files.length) return;
    e.preventDefault();
    add(files);
  });
  const target = drop || input;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  target.addEventListener('dragover', (e) => {
    if (!enabled() || !hasFiles(e)) return;
    e.preventDefault();
    target.classList.add('attach-over');
  });
  target.addEventListener('dragleave', (e) => {
    if (!target.contains(e.relatedTarget)) target.classList.remove('attach-over');
  });
  target.addEventListener('drop', (e) => {
    target.classList.remove('attach-over');
    if (!enabled() || !hasFiles(e)) return;
    e.preventDefault();
    add(e.dataTransfer.files);
  });
  render();
  return {
    list: () => items.map(({ name, mediaType, data }) => ({ name, mediaType, data })),
    clear: () => {
      items = [];
      render();
    },
    render,
    // 文字をテキストファイルとして添付する（貼り付けたログの全文）。付けられなければ false
    addText: (name, text) => {
      if (!enabled() || items.length >= ATTACH_MAX_FILES) return false;
      const bytes = new TextEncoder().encode(String(text || ''));
      if (total() + bytes.length > ATTACH_MAX_BYTES) return false;
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      items.push({ name, mediaType: 'text/plain', size: bytes.length, data: btoa(bin) });
      render();
      return true;
    },
    removeByName: (name) => {
      items = items.filter((a) => a.name !== name);
      render();
    },
    // 使える・使えないが変わったときだけ描き直す（ファイルを選んでいる途中に、ボタンを作り直さない）
    sync: () => {
      if (enabled() !== shown) render();
    },
  };
}

// ログ・指示のタブに出す、画像以外の添付ファイルの一覧（画像は logImagesHtml で出す）
function attachFilesHtml(atts, { all = false } = {}) {
  const list = (Array.isArray(atts) ? atts : []).filter((a) => a && (all || !IMG_TYPES.has(a.mediaType)));
  if (!list.length) return '';
  return `<div class="attach-files">${list.map((a) => `<span class="attach-chip" title="${esc(a.path || a.name)}">${icon(IMG_TYPES.has(a.mediaType) ? 'image' : 'file')}<span class="attach-name">${esc(a.name)}</span><span class="muted">${fmtBytes(a.size || 0)}</span></span>`).join('')}</div>`;
}

// 追加指示を送れる状態か（完了したタスクにも送れる。送ると、タスクは完了のまま、ファイルを変えずに話す）
// 実行中でも、選択肢の質問の返事を待って止まっているときは送れる（質問への返事として渡す）
// ターンを終えて、バックグラウンドの作業（run_in_background のコマンドなど）が終わるのを待っているときも送れる（次のメッセージとしてすぐ渡す）
function canSendFollow(c) {
  return !!c && (c.status === 'review' || c.status === 'failed' || c.status === 'done' || waitingAnswer(c) || waitingBackground(c));
}

// 実行中に、ターンを終えてバックグラウンドの作業が終わるのを待っているか
function waitingBackground(c) {
  return !!c && c.status === 'running' && !!c.bgWaiting && !(c.questions || []).length;
}

// 実行中に、エージェントが選択肢の質問の返事を待っているか
function waitingAnswer(c) {
  return !!c && c.status === 'running' && !!(c.questions || []).length;
}

function drawFollowSkill() {
  const c = card(state.selected);
  const can = canSendFollow(c);
  drawFollowAgent(c);
  // 質問への返事として渡すときは、スキルは使わない。スキルの一覧は、この指示を任せるエージェントのもの
  renderSkillSlot('followSkill', state.followSkill, (v) => ((state.followSkill = v), drawFollowSkill()), { disabled: !can || waitingAnswer(c), agent: c ? followAgentOf(c) : null });
}

// ---- 追加の指示で、エージェント・モデルを替える ----
// state.followAgent: 選んだエージェント（「codex」「custom:<ID>」。null は今のまま） / state.followModel: 入れたモデル（null は今のまま）
// カードの今のエージェント（カスタムエージェントなら「custom:<ID>」）
function cardAgentRef(c) {
  return c.persona && c.persona.id ? `${CUSTOM_PREFIX}${c.persona.id}` : agentOf(c);
}
function followAgentRef(c) {
  return state.followAgent || cardAgentRef(c);
}
// この指示を任せるエージェントの CLI
function followAgentOf(c) {
  const ref = followAgentRef(c);
  if (!isCustomRef(ref)) return ref;
  const ca = findCustomAgent(ref);
  return ca ? ca.agent : agentOf(c);
}
// 追加の指示でエージェントを替えられるか（Pipelineの途中・完了したタスク・質問への返事・バックグラウンド待ちでは替えない）
function canSwitchFollowAgent(c) {
  if (!c || !canSendFollow(c) || waitingAnswer(c) || waitingBackground(c)) return false;
  if (c.status === 'done' && !isChat(c)) return false;
  if (c.relay && !c.relay.done) return false;
  return !(c.subtasks && c.subtasks.phase === 'run');
}
function drawFollowAgent(c) {
  const slot = $('followAgent');
  if (!slot) return;
  if (!canSwitchFollowAgent(c)) {
    slot.innerHTML = '';
    return;
  }
  // 選んでいる・入力しているあいだは描き直さない（入力中の文字を消さない）
  if (slot.contains(document.activeElement) && slot.dataset.card === c.id) return;
  slot.dataset.card = c.id;
  const on = enabledAgents();
  const cur = cardAgentRef(c);
  const sel = followAgentRef(c);
  const opt = (v, label) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(v === cur ? tr('{name}（今のまま）', { name: label }) : label)}</option>`;
  const plain = AGENTS.filter(([a]) => on.includes(a) || a === cur).map(([a, l]) => opt(a, l)).join('');
  const cas = customAgents().filter((ca) => on.includes(ca.agent) || `${CUSTOM_PREFIX}${ca.id}` === cur);
  const custom = cas.length ? `<optgroup label="${esc(tr('カスタムエージェント'))}">${cas.map((ca) => opt(`${CUSTOM_PREFIX}${ca.id}`, whoLabel(ca.agent, ca))).join('')}</optgroup>` : '';
  // 今のカスタムエージェントが消えていても、今のままを選べるようにする
  const lost = isCustomRef(cur) && !cas.some((ca) => `${CUSTOM_PREFIX}${ca.id}` === cur) ? opt(cur, whoLabel(agentOf(c), c.persona)) : '';
  const model = state.followModel !== null && state.followModel !== undefined ? state.followModel : sel === cur ? c.model || '' : '';
  const hint = settingsModel(followAgentOf(c));
  slot.innerHTML = `<label class="fa-field" title="${esc(tr('この追加の指示から、エージェントを替えられます。替えると、ここまでのやりとりの要点を引き継いで続けます'))}">${icon('bot')}<select id="followAgentSel">${lost}${plain}${custom}</select></label>
    <input id="followModel" class="fa-model" autocomplete="off" spellcheck="false" value="${esc(model)}" placeholder="${esc(hint ? tr('モデル（空なら {model}）', { model: hint }) : tr('モデル（空なら設定の既定）'))}" title="${esc(tr('この追加の指示から使うモデル'))}" />`;
  $('followAgentSel').onchange = (e) => {
    const v = e.target.value;
    state.followAgent = v === cur ? null : v;
    // エージェントを替えたら、モデルはそのエージェントのもの（カスタムエージェントなら、そのモデル）にする
    const ca = isCustomRef(v) ? findCustomAgent(v) : null;
    state.followModel = v === cur ? null : ca ? ca.model || '' : '';
    slot.dataset.card = '';
    drawFollowSkill();
  };
  $('followModel').oninput = (e) => {
    state.followModel = e.target.value;
  };
}
// 送るときに付けるエージェント・モデルの指定（替えないなら空）
function followSwitchOpts(c) {
  if (!canSwitchFollowAgent(c)) return {};
  const out = {};
  if (state.followAgent && state.followAgent !== cardAgentRef(c)) out.agent = state.followAgent;
  const m = state.followModel === null || state.followModel === undefined ? null : String(state.followModel).trim();
  if (out.agent) out.model = m || '';
  else if (m !== null && m !== (c.model || '')) out.model = m;
  return out;
}
function resetFollowAgent() {
  state.followAgent = null;
  state.followModel = null;
  const slot = $('followAgent');
  if (slot) slot.dataset.card = '';
}

// 入力欄で Ctrl/⌘ + Enter を押したら送る（Claude Desktop のように）。
// Shift + Enter と Enter だけはふつうに改行する。日本語の変換中の Enter は送らない
function onSendKey(el, send) {
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    if (e.shiftKey || !(e.metaKey || e.ctrlKey)) return;
    e.preventDefault();
    send();
  });
}

// 会話のメッセージにも、タスクの追加の指示（質問への返事・完了後の会話も）にも、添付ファイルを付けられる
const followAttach = attachField({
  box: $('followAttach'),
  input: $('followInput'),
  drop: $('detailFoot'),
  enabled: () => canSendFollow(card(state.selected)),
});
// 追加の指示の欄でも、@ でファイル・関数、# でタスク・Issue を補完し、貼り付けたログを要点だけにする
const followAssist = PromptAssistView.bind($('followInput'), { cardId: () => state.selected, attach: followAttach });

async function sendFollow() {
  const c = card(state.selected);
  const msg = followAssist.expand($('followInput').value.trim());
  if (!c || !msg) return;
  const files = followAttach.list();
  const sw = followSwitchOpts(c);
  const ok = await run(() => api.send(c.id, msg, waitingAnswer(c) ? null : state.followSkill, files.length ? files : undefined, Object.keys(sw).length ? sw : undefined).then(() => true));
  if (ok) {
    $('followInput').value = '';
    followAttach.clear();
    followAssist.reset();
    state.followSkill = null; // スキルはその1回だけ
    resetFollowAgent(); // 替えたエージェントは、カードの今のエージェントになる
    drawFollowSkill();
  }
}
$('followBtn').onclick = sendFollow;
onSendKey($('followInput'), sendFollow);

// 詳細の「ブラウザ」タブ（内蔵ブラウザとデザインモード）
PromptAssistView.init({ api, icon, esc, cards: () => state.board.cards || [], enabled: () => state.board.settings.promptAssist !== false, statusLabel: (c) => badgeFor(c)[1] || '' });
BrowserView.init({ api, icon, esc, toast, run, card, canSendFollow, viewingHost, newTask: (o) => newTask(o), openModal, closeModal });
CompareView.init({ api, icon, esc, run, settings: () => state.board.settings || {} });
VerifyView.init({ api, esc, settings: () => state.board.settings || {} });

// ---------------- モーダル ----------------

function openModal(html, onReady) {
  state.chatListOpen = false;
  $('modalBox').className = 'modal-box'; // 前のダイアログが付けた大きさのクラス（成果物のギャラリーなど）を外す
  $('modalBox').classList.remove('search-modal'); // 検索の画面の印（ほかのダイアログには残さない）
  state.laterListOpen = false;
  $('modalBox').innerHTML = html;
  $('modal').classList.remove('hidden');
  onReady?.();
}
function closeModal() {
  // 設定画面の上の Issue ダイアログで gh にログインしたかもしれないので、後ろの gh の欄も確かめ直す
  const ghDialog = state.view === 'settings' && !$('modal').classList.contains('hidden') && $('modal').querySelector('#ghPanel');
  if (!$('modal').classList.contains('hidden')) globalThis.Motion?.fadeOut($('modal')); // 閉じる動き（写しをフェードで消す）
  $('modal').classList.add('hidden');
  state.chatListOpen = false;
  state.laterListOpen = false;
  if (ghDialog) refreshGh();
}
$('modal').addEventListener('mousedown', (e) => {
  if (e.target === $('modal')) closeModal();
});
// 承認と質問の画面のキー操作（Y・N・A など）。ダイアログが開いているときは使わない
document.addEventListener('keydown', (e) => {
  if (state.view !== 'inbox' || !$('modal').classList.contains('hidden') || typeof window.InboxView?.onKey !== 'function') return;
  if (window.InboxView.onKey(e)) e.preventDefault();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('skillPicker').classList.contains('hidden')) $('skillPicker').classList.add('hidden');
  else if (!$('modal').classList.contains('hidden')) closeModal();
  else if (state.selected && (!POPOUT_ID || state.subFrom)) closeDetailOrBack(); // 別ウィンドウは Esc では閉じない
});

// エージェントの注意書き（Claude Code 以外は、CLI の作りの都合でできないことがある）
//   Codex は app-server、Cursor・Gemini・OpenCode・Copilot は ACP（Amp・Pi はアダプタ）で動かすと、使える機能が増える
function agentLimitHint(a) {
  if (a === 'claude') return '';
  const agent = agentLabel(a);
  if (a === 'codex') return tr('{agent} は、カードでの承認・選択肢の質問・作業途中へのメッセージ差し込み（btw）に対応しています（「計画だけ」「すべて自動で許可」のときは CLI 側の許可で動き、btw は終了後の追加指示になります）。使った金額の表示と、既存の会話の引き継ぎには対応していません。', { agent });
  if (a === 'cursor') return tr('{agent} は、カードでの承認・選択肢の質問・使った金額の表示（CLI が知らせるとき）に対応しています。btw は、今の作業を止めて、メッセージを足した指示で続けます。既存の会話の引き継ぎには対応していません。', { agent });
  if (a === 'gemini' || a === 'opencode' || a === 'copilot') return tr('{agent} は、ACP に対応した版なら、カードでの承認・使った金額の表示（CLI が知らせるとき）に対応します。btw は、今の作業を止めて、メッセージを足した指示で続けます。選択肢の質問と、既存の会話の引き継ぎには対応していません。ACP に対応していない版では、権限は CLI 側で許可し、btw は終了後の追加指示として送ります。', { agent });
  if (a === 'amp' || a === 'pi') return tr('{agent} は、「すべて自動で許可」のときに {cmd} が入っていれば ACP で動かし、使った金額の表示（知らせるとき）と btw（今の作業を止めて続ける）に対応します。カードでの承認・選択肢の質問・既存の会話の引き継ぎには対応していません。権限は設定の権限モードに合わせて CLI 側で許可します。', { agent, cmd: `${a}-acp` });
  return tr('{agent} は CLI の作りの都合で、カードでの承認・選択肢の質問・作業途中へのメッセージ差し込み・既存の会話の引き継ぎに対応していません（btw は終了後の追加指示として送られます）。権限は設定の権限モードに合わせて CLI 側で許可します。', { agent });
}

// Pipelineのフローの要点（工程の並び・直すところ・最初の工程・分岐などの数）
function relayFlowInfo(flow) {
  if (!flow || !Array.isArray(flow.nodes)) return { steps: [], errors: [tr('フローチャートがありません')], first: null, ifs: 0, pars: 0, loops: 0 };
  const start = FlowModel.startNode(flow);
  const e = start && FlowModel.outEdges(flow, start.id)[0];
  const count = (t) => flow.nodes.filter((n) => n.type === t).length;
  return { steps: FlowModel.orderSteps(flow), errors: FlowModel.validateFlow(flow), first: e ? FlowModel.nodeOf(flow, e.to) : null, ifs: count('if'), pars: count('parallel'), loops: FlowModel.backEdges(flow).size };
}
// プルダウンに出す Pipeline の名前（上限の長さで切る。名前がなければ「Pipeline」）
function pipelineShortName(p) {
  const n = [...String((p && p.name) || '').replace(/\s+/g, ' ').trim()];
  return n.length ? n.slice(0, PipelinePack.PIPELINE_NAME_MAX).join('').trim() : 'Pipeline';
}
function relayFlowLabel(info) {
  const extra = [info.ifs && tr('分岐{n}', { n: info.ifs }), info.pars && tr('並列{n}', { n: info.pars }), info.loops && tr('ループ{n}', { n: info.loops })].filter(Boolean).join(tr('・'));
  return (info.steps.map((x) => `${FlowModel.displayText(x.label, 'step')}(${whoShort(stepWho(x).agent, stepWho(x).persona)})`).join(' → ') || tr('未設定')) + (extra ? tr('（{extra}）', { extra }) : '');
}
// 設定: Pipelineのフローの要約
function relayFlowSummaryHtml(flow, enabled, cas = customAgents()) {
  const info = relayFlowInfo(flow);
  const steps = info.steps
    .map((x, i) => {
      const w = stepWho(x, cas);
      const model = w.model || x.model;
      return `<li><span class="relay-no">${i + 1}</span> ${personaIcon(w.persona, w.agent)}<b>${esc(FlowModel.displayText(x.label, 'step'))}</b> <span class="muted">${esc(whoLabel(w.agent, w.persona))}${model ? ` / ${esc(model)}` : ''}${w.missing ? tr('（カスタムエージェントが見つかりません）') : enabled.includes(w.agent) ? '' : tr('（使わない設定）')}</span>${x.instruction ? `<div class="muted small rs-inst">${esc(x.instruction)}</div>` : ''}</li>`;
    })
    .join('');
  const extra = [info.ifs && tr('分岐（if） {n}', { n: info.ifs }), info.pars && tr('並列 {n}', { n: info.pars }), info.loops && tr('ループ {n}', { n: info.loops })].filter(Boolean).join(tr(' ・ '));
  return `${steps ? `<ol class="relay-sum-list">${steps}</ol>` : `<div class="muted small">${tr('工程がありません')}</div>`}
    ${extra ? `<div class="small muted">${esc(extra)}</div>` : ''}
    ${info.errors.length ? `<div class="relay-sum-err small">${icon('alert')}${tr('直すところがあります: {error}', { error: esc(info.errors[0]) })}${info.errors.length > 1 ? tr(' ほか {n} 件', { n: info.errors.length - 1 }) : ''}</div>` : ''}`;
}

// Pipeline が使えるか（フローに直すところがない・工程のエージェントを使える）
function pipelineState(p, on = enabledAgents(), cas = customAgents()) {
  const info = relayFlowInfo(p.flow);
  const off = !info.steps.length || info.errors.length > 0 || info.steps.some((x) => stepWho(x, cas).missing || !on.includes(stepWho(x, cas).agent));
  return { p, info, off };
}
// タスクを動かすエージェントを選ぶ欄（1つのエージェント・カスタムエージェント・Pipeline・競争）。使う設定のエージェントだけ出す
// orchestration: false なら、1つのエージェントだけを選ぶ（会話など）
function agentFieldHtml(idp, value, { orchestration = true } = {}) {
  const s = state.board.settings;
  const on = enabledAgents(s);
  const cas = customAgents(s);
  // Pipeline・競争はいくつでも作れる。それぞれ使えるかを見る
  const pipes = orchestration ? pipelines(s).map((p) => pipelineState(p, on, cas)) : [];
  const comps = orchestration ? competes(s).map((x) => ({ x, names: competeNames(s, x) })) : [];
  const usable = (v) =>
    isRelayRef(v) ? pipes.some((x) => !x.off && RELAY_PREFIX + x.p.id === (v === 'relay' ? RELAY_PREFIX + ((defaultPipeline(s) || {}).id || '') : v))
    : isCompeteRef(v) ? comps.some((c) => c.names.length >= 2 && COMPETE_PREFIX + c.x.id === (v === 'compete' ? COMPETE_PREFIX + ((competes(s)[0] || {}).id || '') : v))
    : true;
  // 「relay」「compete」だけの値（前の版のスケジュールなど）は、既定の Pipeline・先頭の競争にする
  const norm = (v) => (v === 'relay' && defaultPipeline(s) ? RELAY_PREFIX + defaultPipeline(s).id : v === 'compete' && competes(s)[0] ? COMPETE_PREFIX + competes(s)[0].id : v);
  // 最初から選んでおくもの（設定の「新しいタスク・会話で最初から選んでおくもの」。使えない状態なら、1つのエージェント）
  const preset = orchestration ? defaultTaskRef(s) : defaultAgentRef(s);
  const v = norm(value) || (usable(preset) ? preset : defaultAgentRef(s));
  const opt = (val, label, disabled, title) => `<option value="${esc(val)}" ${val === v && !disabled ? 'selected' : ''} ${disabled ? 'disabled' : ''}${title ? ` title="${esc(title)}"` : ''}>${esc(label)}</option>`;
  const plain = AGENTS.filter(([a]) => on.includes(a)).map(([a, l]) => opt(a, l)).join('');
  const custom = cas.length
    ? `<optgroup label="${esc(tr('カスタムエージェント'))}">${cas.map((ca) => opt(CUSTOM_PREFIX + ca.id, tr('{icon}{name}（{agent}{model}）{off}', { icon: ca.icon ? `${ca.icon} ` : '', name: ca.name, agent: agentShort(ca.agent), model: ca.model ? ` / ${ca.model}` : '', off: on.includes(ca.agent) ? '' : tr('（使わない設定）') }), !on.includes(ca.agent))).join('')}</optgroup>`
    : '';
  const relayOpts = pipes
    // 長いと他の欄が見切れるので、名前（15文字まで）だけを出す。工程の並びは選んだときに下の説明に出す
    .map(({ p, info, off }) => opt(RELAY_PREFIX + p.id, tr('{name}{mark}', { name: pipelineShortName(p), mark: info.errors.length ? tr('（要修正）') : off ? tr('（使えません）') : '' }), off, tr('{name}: {flow}{why}', { name: p.name, flow: relayFlowLabel(info), why: info.errors.length ? tr('（設定のフローチャートを直してください）') : off ? tr('（設定で工程のエージェントを使う設定にしてください）') : '' })))
    .join('');
  const competeOpts = comps
    .map(({ x, names }) => opt(COMPETE_PREFIX + x.id, names.length >= 2 ? tr('{name}: {names}', { name: x.name, names: names.join(tr('・')) }) : tr('{name}（設定で使うエージェントを2つ以上選んでください）', { name: x.name }), names.length < 2))
    .join('');
  return `<label class="field"><span>${tr('エージェント')}</span>
    <select id="${idp}Agent">
      <optgroup label="${esc(tr('1つのエージェントで動かす'))}">${plain}</optgroup>
      ${custom}
      ${relayOpts ? `<optgroup label="Pipeline">${relayOpts}</optgroup>` : ''}
      ${competeOpts ? `<optgroup label="${esc(tr('競争'))}">${competeOpts}</optgroup>` : ''}
    </select>
    <small id="${idp}AgentHint" class="muted"></small></label>`;
}
// 選んだ Pipeline の説明（名前と工程の並び。プルダウンには名前だけを出すので、ここで中身を見せる）
function relayHint(p) {
  if (!p) return tr('選んだ Pipeline が見つかりません。選び直してください。');
  const info = relayFlowInfo(p.flow);
  const why = info.errors.length ? tr('（設定のフローチャートを直してください）') : '';
  return tr('Pipeline「{name}」: {flow}{why}。', { name: p.name || 'Pipeline', flow: relayFlowLabel(info), why });
}
// onChange(agent): 選び直したときに呼ぶ（会話の欄の出し分けなど）
function bindAgentField(idp, onChange) {
  const sel = $(`${idp}Agent`);
  const hint = () => {
    const v = sel.value;
    $(`${idp}AgentHint`).textContent =
      isRelayRef(v) ? relayHint(pipelineOfRef(v)) + tr('設定のフローチャートに沿って、工程ごとにエージェントが作業を引き継ぎます（前の工程の報告を次に渡します。分岐・ループ・並列もフローのとおりに動きます）。フローチャートは「設定」で変えられます。')
      : isCompeteRef(v) ? tr('競争「{name}」: エージェントごとにカードと worktree を作って並列に解きます。終わったら差分を見比べ、よい案を採用してマージします。', { name: (competeOfRef(v) || {}).name || tr('競争') })
      : isCustomRef(v) ? customHint(findCustomAgent(v))
      : agentLimitHint(v);
    onChange?.(v);
  };
  sel.onchange = hint;
  hint();
}
// カスタムエージェントを選んだときの説明（プロフィール・モデル）
function customHint(ca) {
  if (!ca) return tr('カスタムエージェントが見つかりません。選び直してください。');
  const parts = [tr('{agent} を「{name}」のプロフィールで動かします（モデル: {model}）。', { agent: agentLabel(ca.agent), name: ca.name, model: ca.model || settingsModel(ca.agent) || tr('CLI の既定') })];
  if (ca.description) parts.push(ca.description);
  const lim = agentLimitHint(ca.agent);
  if (lim) parts.push(lim);
  return parts.join(' ');
}
// 競争させる顔ぶれの名前（その競争の、使う設定のふつうのエージェントと、このプロジェクトのカスタムエージェント）
function competeNames(s = state.board.settings || {}, set = competes(s)[0], on = enabledAgents(s), cas = customAgents(s)) {
  if (!set) return [];
  const plain = (set.agents || []).filter((a) => on.includes(a)).map(agentShort);
  const custom = (set.customAgents || []).map((id) => findCustomAgent(id, cas)).filter((ca) => ca && on.includes(ca.agent)).map((ca) => ca.name);
  return [...plain, ...custom];
}
// 既存の会話（Claude Code の会話）を選べるのは、最初に動くのが Claude Code のときだけ
function firstAgentOf(v) {
  const s = state.board.settings;
  if (isRelayRef(v)) {
    const first = relayFlowInfo((pipelineOfRef(v, s) || {}).flow).first;
    return first ? stepWho(first).agent : '';
  }
  if (isCompeteRef(v)) return ((competeOfRef(v, s) || {}).agents || []).includes('claude') && enabledAgents(s).includes('claude') ? 'claude' : '';
  if (isCustomRef(v)) return (findCustomAgent(v) || {}).agent || '';
  return v;
}
// ---------------- モデルを選ぶ欄（タスク・会話を作るとき） ----------------

// 設定のエージェントごとの既定のモデルの名前（キー）と、入力欄に出す候補
const MODEL_KEY = { claude: 'model', codex: 'codexModel', antigravity: 'antigravityModel', gemini: 'geminiModel', cursor: 'cursorModel', opencode: 'opencodeModel', copilot: 'copilotModel', amp: 'ampModel', pi: 'piModel', droid: 'droidModel' };
const MODEL_SUGGEST = {
  claude: ['opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1'],
  codex: ['gpt-5-codex', 'gpt-5'],
  antigravity: ['gemini-4-argon-high', 'gemini-3.8-flash-high'],
  gemini: ['gemini-2.5-pro', 'gemini-3.5-flash'],
  cursor: ['gpt-5', 'sonnet-4.5', 'opus-4.1'],
  opencode: ['anthropic/claude-sonnet-4-5', 'openai/gpt-5'],
  copilot: ['gpt-5', 'claude-sonnet-4.5', 'auto'],
  amp: ['high', 'medium', 'low', 'ultra'],
  pi: ['claude-sonnet-4-5', 'gpt-5'],
  droid: ['claude-sonnet-4-5-20250929', 'gpt-5-codex'],
};
function settingsModel(agent, s = state.board.settings || {}) {
  return String(s[MODEL_KEY[agent] || 'model'] || '').trim();
}
function modelFieldHtml(idp, value = '') {
  return `<label class="field"><span>${tr('モデル（空なら設定の既定）')}</span>
    <input id="${idp}Model" list="${idp}ModelList" autocomplete="off" spellcheck="false" value="${esc(value)}" /><datalist id="${idp}ModelList"></datalist>
    <small id="${idp}ModelHint" class="muted"></small></label>`;
}
// エージェントを選び直したら、候補と既定の表示を合わせる。Pipeline・競争はエージェントが複数なので、設定のモデルを使う（欄を隠す）
function updateModelField(idp, agent) {
  const input = $(`${idp}Model`);
  if (!input) return;
  // カスタムエージェントは、そのエージェントのモデルを使う
  const multi = isRelayRef(agent) || isCompeteRef(agent) || isCustomRef(agent);
  input.closest('.field').classList.toggle('hidden', multi);
  if (multi) return;
  const def = settingsModel(agent);
  input.placeholder = def ? tr('例: {model}（設定の既定）', { model: def }) : tr('例: {model}', { model: (MODEL_SUGGEST[agent] || [])[0] || '' });
  $(`${idp}ModelList`).innerHTML = (MODEL_SUGGEST[agent] || []).map((m) => `<option value="${esc(m)}"></option>`).join('');
  $(`${idp}ModelHint`).textContent = tr('{agent} に渡すモデルです。空なら{fallback}を使います。', { agent: agentLabel(agent), fallback: def ? tr('設定の「{model}」', { model: def }) : tr(' CLI の既定のモデル') });
}
// 送るモデル（Pipeline・競争のときは送らない）
function readModelField(idp, agent) {
  if (isRelayRef(agent) || isCompeteRef(agent) || isCustomRef(agent)) return undefined;
  return ($(`${idp}Model`)?.value || '').trim() || undefined;
}

function toggleSessionField(idp, agent) {
  const box = $(`${idp}Session`)?.closest('.field');
  if (box) box.classList.toggle('hidden', agent !== 'claude');
}

// 「新しいタスク」の「詳しい設定」の開け閉め。開いたかどうかを覚えておき、次に開いたときも同じにする。
// 会話や完了したタスクから続けるときは、引き継ぐ会話・モデルを確かめられるように開いておく
const MORE_OPTS_KEY = 'agent-kanban.newTaskMore';
function bindMoreOpts(el, forceOpen) {
  if (!el) return;
  let saved = false;
  try {
    saved = localStorage.getItem(MORE_OPTS_KEY) === '1';
  } catch {
    /* 覚えられないだけ */
  }
  el.open = forceOpen || saved;
  el.addEventListener('toggle', () => {
    try {
      localStorage.setItem(MORE_OPTS_KEY, el.open ? '1' : '0');
    } catch {
      /* 覚えられないだけ */
    }
  });
}

function newTask(opts = {}) {
  if (!state.board.settings.repoPath) return chooseRepo();
  const from = opts.fromChat;
  const fromDone = from && !isChat(from);
  // 全部のリポジトリのボードを見ているときは、どのリポジトリに作るかを選べるようにする
  const repoChoices = state.view === 'all' && !from ? viewTabs() : [];
  const repoFieldHtml = repoChoices.length > 1
    ? `<label class="field"><span>${tr('リポジトリ')}</span><select id="nRepo">${repoChoices.map((t) => `<option value="${esc(t.path)}"${t.path === state.board.settings.repoPath ? ' selected' : ''}>${esc(repoFolderName(t.path))}</option>`).join('')}</select><small>${tr('タスクを作るリポジトリを選びます')}</small></label>`
    : '';
  openModal(
    `<h2>${fromDone ? tr('修正タスク') : tr('新しいタスク')}</h2>
     ${from ? '' : taskModeTabsHtml('text')}
     ${fromDone ? `<p class="muted small">${tr('完了したタスク「{title}」の修正として、新しいタスクを始めます（元のタスクのやりとりをエージェントが引き継ぎます。元のタスクはそのまま残ります）。', { title: esc(from.title) })}</p>`
     : from ? `<p class="muted small">${tr('会話「{title}」の続きとして、タスクを始めます（会話の内容をエージェントが引き継ぎます。会話そのものはそのまま残ります）。', { title: esc(from.title) })}</p>` : ''}
     ${repoFieldHtml}
     <label class="field"><span>${tr('タイトル（省略すると指示の1行目）')}</span><input id="nTitle" placeholder="${esc(tr('例: ログイン画面にパスワード表示ボタンを追加'))}" /></label>
     ${agentFieldHtml('n', from && from.persona && findCustomAgent(from.persona.id) && !from.relay ? CUSTOM_PREFIX + from.persona.id : from && enabledAgents().includes(agentOf(from)) ? agentOf(from) : undefined)}
     <label class="field"><span>${tr('優先度')}</span><select id="nPriority">${priorityOptionsHtml(fromDone ? from.priority : '')}</select><small>${tr('同時に動かす数の上限に達しているときは、優先度の高いタスクから始めます')}</small></label>
     <div class="field"><span>${tr('エージェントへの指示')}</span><div id="nSkill" class="skill-slot"></div><textarea id="nPrompt" rows="10" placeholder="${esc(tr('やってほしいことを具体的に書いてください。テストの実行方法なども書いておくと確実です。画像やファイルは貼り付け・ドラッグ＆ドロップでも添付できます。'))}"></textarea><div id="nAttach" class="attach-bar"></div><div id="nVoice" class="voice-slot"></div><div id="nLint" class="prompt-lint hidden" aria-live="polite"></div></div>
     <div id="nEstimate" class="estimate hidden" aria-live="polite"></div>
     <details class="more-opts" id="nMore">
       <summary>${icon('settings')}<span>${tr('詳しい設定')}</span><small class="muted">${tr('モデル・引き継ぐ会話・スプリント・ソースを変えないタスク')}</small></summary>
       ${modelFieldHtml('n', from && enabledAgents().includes(agentOf(from)) ? from.model || '' : '')}
       ${sessionFieldHtml('n')}
       ${CycleView.fieldHtml('n', fromDone ? CycleModel.cardCycleIds(from, state.board.cards) : CycleView.newTaskIds())}
       <label class="check" title="${esc(tr('SQL を作るだけ・調べるだけなど、ソースコードを変えないタスクにします。worktree とブランチは作らず、リポジトリのフォルダでファイルを書き換えるツールを止めて動かします。作ったものはチャットの返事に出るので、確かめてから「完了にする」を押します'))}"><input type="checkbox" id="nReadOnly" /> ${tr('ソースを変更しない（調べもの・SQL などの生成だけ）')}</label>
     </details>
     ${(state.board.settings || {}).planGate === 'flagged' ? `<label class="check" title="${esc(tr('コードを書き始める前に、エージェントが「変えるファイル・やり方・確かめ方」の計画を出します。OK すると実装に進みます'))}"><input type="checkbox" id="nPlanReview" /> ${tr('計画を見てから実装する')}</label>` : ''}
     <label class="check"><input type="checkbox" id="nStart" checked /> ${tr('作成したらすぐに開始する')}</label>
     <div class="modal-actions"><button class="btn ghost" id="nCancel">${tr('キャンセル')}</button><button class="btn" id="nLater" title="${esc(tr('すぐには始めず、ボードの列から外して「あとで」に置いておきます（思いついたことをためておけます）。戻す日時はこのあと選べます'))}">${icon('clock')}${tr('あとでに置く')}</button><button class="btn primary" id="nOk">${tr('作成（Ctrl/⌘ + Enter）')}</button></div>`,
    () => {
      if (!from) bindTaskModeTabs();
      bindMoreOpts($('nMore'), !!from);
      $('nPrompt').focus();
      if (!from && opts.title) $('nTitle').value = opts.title;
      if (!from && opts.prompt) {
        // 添えた内容の前に、やってほしいことを書けるように、カーソルを先頭に置く
        $('nPrompt').value = opts.prompt;
        $('nPrompt').setSelectionRange(0, 0);
        $('nPrompt').scrollTop = 0;
      }
      if (from) $('nPrompt').value = opts.prompt || (fromDone ? `${tr('完了したタスクの内容をもとに、次の点を修正してください。')}\n\n` : tr('ここまでの会話の内容をもとに、作業を進めてください。'));
      if (fromDone) $('nTitle').value = opts.title || tr('修正: {title}', { title: from.title });
      // Claude Code の会話なら会話そのものを引き継ぐ。それ以外の会話・完了したタスクは、やりとりを指示に添えて渡す
      const fromClaude = from && !fromDone && agentOf(from) === 'claude';
      fillSessionField('n', fromClaude ? { id: from.sessionId, title: tr('会話: {title}', { title: from.title }) } : undefined);
      bindAgentField('n', (v) => {
        toggleSessionField('n', fromClaude || !from ? firstAgentOf(v) : '');
        updateModelField('n', v);
      });
      let skill = state.board.settings.defaultSkill || null;
      const drawSkill = () => renderSkillSlot('nSkill', skill, (v) => ((skill = v), drawSkill()), { agent: () => skillAgentOf($('nAgent').value) });
      drawSkill();
      $('nAgent').addEventListener('change', drawSkill);
      const att = attachField({ box: $('nAttach'), input: $('nPrompt'), drop: $('nPrompt').closest('.field'), initial: opts.attachments });
      const assist = PromptAssistView.bind($('nPrompt'), { attach: att });
      bindEstimate();
      bindPromptLint({ box: $('nLint'), input: $('nPrompt'), titleInput: $('nTitle'), exclude: from ? from.id : null });
      bindVoiceInput({ slot: $('nVoice'), input: $('nPrompt') });
      const submit = async (later = false) => {
        const files = att.list();
        const repo = $('nRepo') && $('nRepo').value;
        if (repo && repo !== state.board.settings.repoPath) {
          // 選んだリポジトリのタブに切り替えてから作る（「すべて」の画面のまま）
          const t = repoChoices.find((x) => x.path === repo);
          if ((await run(() => api.switchRepoTab(repo, remoteClient() ? { remote: !!(t && t.remote) } : {}))) === undefined) return;
          state.board = await api.getBoard();
        }
        const id = await runBusy(tr('タスクを作成しています…'), () => api.createCard({ title: $('nTitle').value, prompt: assist.expand($('nPrompt').value), autoStart: !later && $('nStart').checked, session: readSessionField('n'), skill: skillsOnFor(skillAgentOf($('nAgent').value)) ? skill : null, agent: $('nAgent').value, model: readModelField('n', $('nAgent').value), fromChat: from ? from.id : undefined, attachments: files.length ? files : undefined, readOnly: $('nReadOnly').checked || undefined, planReview: ($('nPlanReview') && $('nPlanReview').checked) || undefined, cycleIds: CycleView.readField('n'), priority: $('nPriority').value }));
        if (!id) return;
        opts.onCreated?.(id);
        if (later) {
          // まず時刻を決めずに置いておき、続けて戻す日時を選んでもらう（閉じてもあとでに置いたまま）
          if ((await run(() => api.setLater(id, null))) === undefined) {
            closeModal();
            return selectNew(id);
          }
          await refreshBoardFor([id]);
          const c = card(id);
          if (c) openLaterDialog(c, { justParked: true });
          else closeModal();
          return;
        }
        closeModal();
        selectNew(id);
      };
      $('nOk').onclick = () => submit();
      $('nLater').onclick = () => submit(true);
      $('nCancel').onclick = closeModal;
      $('nPrompt').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
      });
    },
  );
}

// 始める前の見積もり。前に完了した似たタスクから「だいたい 15 分・$0.8・差し戻し率 30%」を出す
// 大きいときは、サブタスクに分ける（指示に一言足す）・より強いモデルを使う（詳しい設定のモデルの欄を開く）を勧める
const splitNote = () => tr('大きな作業なので、独立した作業ごとにサブタスクに分けて進めてください。');
function estimateSummary(e) {
  const parts = [];
  if (e.minutes != null) parts.push(tr('約 {n} 分', { n: e.minutes }));
  if (e.usd != null) parts.push(`$${e.usd}`);
  if (e.sendBackRate != null) parts.push(tr('差し戻し率 {n}%', { n: Math.round(e.sendBackRate * 100) }));
  return parts.join(' · ');
}
function estimateHtml(e, { canModel = true, splitAdded = false } = {}) {
  const sum = estimateSummary(e);
  if (!sum) return '';
  const names = e.similar.map((x) => `「${esc(x.title)}」`).join(tr('、'));
  const tips = [];
  if (e.suggestSplit) tips.push(tr('大きな作業になりそうです。サブタスクに分けると、速く・確実に進められます。'));
  if (e.suggestStrongerModel && canModel) tips.push(e.suggestSplit ? tr('より強いモデルを使うのもおすすめです。') : tr('似たタスクは差し戻しが多めでした。より強いモデルを使うのがおすすめです。'));
  const btns = [
    e.suggestSplit && !splitAdded ? `<button class="btn small" data-est="split">${tr('サブタスクに分けるよう指示に足す')}</button>` : '',
    e.suggestStrongerModel && canModel ? `<button class="btn small" data-est="model">${tr('モデルを選ぶ')}</button>` : '',
  ].join('');
  return `<div class="est-head">${icon('clock')}<b>${tr('見積もり: {sum}', { sum: esc(sum) })}</b></div>
    <small class="muted">${tr('前に完了した似たタスク {n} 件から（{names}）', { n: e.count, names })}</small>
    ${tips.length ? `<div class="est-tip${e.suggestSplit ? ' big' : ''}">${tips.join(' ')}</div>` : ''}
    ${btns ? `<div class="est-actions">${btns}</div>` : ''}`;
}
// 作る画面のタイトル・指示が変わったら、少し待ってから見積もり直す
function bindEstimate() {
  const box = $('nEstimate');
  if (!box || !api.estimateTask) return;
  let timer = null;
  let seq = 0;
  let last = null;
  const draw = () => {
    const html = last ? estimateHtml(last, { canModel: !!readModelFieldVisible('n'), splitAdded: $('nPrompt').value.includes(splitNote()) }) : '';
    box.innerHTML = html;
    box.classList.toggle('hidden', !html);
  };
  const run = async () => {
    const my = ++seq;
    let e = null;
    try {
      e = await api.estimateTask({ title: $('nTitle').value, prompt: $('nPrompt').value });
    } catch {
      e = null; // 古い版のホストなど、見積もりを出せないときは出さない
    }
    if (my !== seq || !$('nEstimate')) return;
    last = e;
    draw();
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(run, 400);
  };
  $('nTitle').addEventListener('input', later);
  $('nPrompt').addEventListener('input', later);
  $('nAgent')?.addEventListener('change', draw);
  box.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-est]');
    if (!b) return;
    if (b.dataset.est === 'split') {
      const p = $('nPrompt');
      p.value = `${p.value.replace(/\s+$/, '')}\n\n${splitNote()}`;
      draw();
    } else if (b.dataset.est === 'model') {
      $('nMore').open = true;
      $('nModel')?.focus();
    }
  });
  if ($('nTitle').value || $('nPrompt').value) run();
}
// モデルの欄を出しているか（Pipeline・競争・カスタムエージェントのときは隠している）
const readModelFieldVisible = (idp) => $(`${idp}Model`) && !$(`${idp}Model`).closest('.field').classList.contains('hidden');
// 指示の点検: 書いているあいだに、足りない点（完了の条件・対象・あいまいな言葉）を軽く指摘し、
// 似た過去のタスクの指示から書き足す案を出す（判断は renderer/prompt-lint.js）。
// 打つたびではなく、手を止めたときに出す。「×」で閉じたら、このダイアログではもう出さない。設定で止められる
const PROMPT_LINT_DELAY = 600;
function promptLintIssueText(x) {
  if (x.id === 'done') return tr('完了の条件がありません。どうなれば完了か（例: どのテストが通ればよいか・画面がどう動けばよいか）を書くと、エージェントが確かめてから終われます');
  if (x.id === 'target') return tr('対象があいまいです。触るファイル・関数・画面などの場所を書くと、探し回らずに済みます');
  return tr('あいまいな言葉があります（{words}）。どうしてほしいかを具体的に書くと、思った通りになりやすくなります', { words: x.words.map((w) => `「${esc(w)}」`).join(tr('、')) });
}
function bindPromptLint({ box, input, titleInput, exclude }) {
  if (!box || !input || typeof PromptLint === 'undefined' || state.board.settings.promptLint === false) return;
  let timer = null;
  let closed = false;
  const draw = () => {
    if (closed) return;
    const issues = PromptLint.check(input.value);
    if (!issues.length) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    const pool = state.board.cards.filter((c) => !isChat(c) && c.id !== exclude && c.prompt);
    const sugg = PromptLint.suggest(input.value, pool, { title: titleInput ? titleInput.value : '', issues });
    box.innerHTML = `<div class="pl-head">${icon('zap')}<b>${tr('指示の点検')}</b><button type="button" class="pl-close" data-pl-close title="${esc(tr('このダイアログでは点検を出さない'))}" aria-label="${esc(tr('閉じる'))}">×</button></div>
      <ul class="pl-issues">${issues.map((x) => `<li>${promptLintIssueText(x)}</li>`).join('')}</ul>
      ${sugg
        .map(
          (s) => `<div class="pl-sugg"><div class="muted small">${tr('似た過去のタスク「{title}」の指示から', { title: esc(s.card.title) })}</div>
        ${s.lines.map((l) => `<div class="pl-line"><span class="pl-kind">${l.kind === 'done' ? tr('完了の条件') : tr('対象')}</span><span class="pl-text">${esc(l.text)}</span><button type="button" class="btn ghost small" data-pl-add="${esc(l.text)}">${tr('書き足す')}</button></div>`).join('')}</div>`,
        )
        .join('')}`;
    box.classList.remove('hidden');
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(draw, PROMPT_LINT_DELAY);
  });
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-pl-close]')) {
      closed = true;
      clearTimeout(timer);
      box.classList.add('hidden');
      return;
    }
    const add = e.target.closest('[data-pl-add]');
    if (!add) return;
    input.value = PromptLint.appendLine(input.value, add.dataset.plAdd);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    draw();
  });
}

// 音声で指示する（PC）: マイクのボタンで録音し、この PC の Whisper で文字にして（main の voice:transcribe）、
// 手元で整えて（renderer/voice-text.js）指示の欄の最後に足す。足したら input を起こすので、指示の点検がそのまま動く。
// Whisper が見つからないときはマイクのボタンを出さず、OS の音声入力の使い方を案内する
const VOICE_MAX_MS = 5 * 60 * 1000; // 録音はこの長さで自動で止める
function voiceUnavailableText(st) {
  const os = st && st.platform === 'darwin' ? tr('Mac は fn キー（地球儀キー）を2回押すと、OS の音声入力で指示の欄に話せます。') : st && st.platform === 'win32' ? tr('Windows は Win + H キーで、OS の音声入力で指示の欄に話せます。') : tr('OS の音声入力が使えるときは、それで指示の欄に話せます。');
  const why =
    st && st.reason === 'model'
      ? tr('whisper.cpp は見つかりましたが、モデル（ggml-*.bin）が見つかりません。設定の「全般」の「音声入力」でモデルの場所を入れてください。')
      : st && st.reason === 'ffmpeg'
        ? tr('Whisper は見つかりましたが、録音を変換する ffmpeg が見つかりません。ffmpeg を入れてください。')
        : tr('この PC で声を文字にするには、Whisper（whisper.cpp の whisper-cli か、Python の whisper）と ffmpeg を入れてください。入れると、ここにマイクのボタンが出ます。');
  return `${os} ${why}`;
}
function bindVoiceInput({ slot, input }) {
  if (!slot || !input || !api.voiceStatus || typeof VoiceText === 'undefined') return;
  api
    .voiceStatus()
    .then((st) => {
      if (!slot.isConnected) return;
      if (!st || !st.available || !navigator.mediaDevices || typeof MediaRecorder === 'undefined') {
        slot.innerHTML = `<button type="button" class="voice-btn ghost" data-voice-help title="${esc(tr('音声で入力するには'))}">${icon('mic')}<span>${tr('音声で入力するには')}</span></button><div class="voice-help muted small hidden">${esc(voiceUnavailableText(st))}</div>`;
        slot.querySelector('[data-voice-help]').onclick = () => slot.querySelector('.voice-help').classList.toggle('hidden');
        return;
      }
      drawVoiceRecorder(slot, input);
    })
    .catch(() => {});
}
function drawVoiceRecorder(slot, input) {
  slot.innerHTML = `<button type="button" class="voice-btn" data-voice title="${esc(tr('話した内容を、この PC の Whisper で文字にして指示に足します'))}">${icon('mic')}<span class="voice-label">${tr('音声で入力')}</span></button><span class="voice-status muted small" aria-live="polite"></span>`;
  const btn = slot.querySelector('[data-voice]');
  const label = slot.querySelector('.voice-label');
  const status = slot.querySelector('.voice-status');
  let rec = null;
  let stream = null;
  let chunks = [];
  let timer = null;
  let tick = null;
  let busy = false;
  const setState = (mode, text = '') => {
    btn.classList.toggle('recording', mode === 'rec');
    btn.disabled = mode === 'busy';
    label.textContent = mode === 'rec' ? tr('止めて文字にする') : tr('音声で入力');
    status.textContent = text;
  };
  const stopTracks = () => {
    clearTimeout(timer);
    clearInterval(tick);
    if (stream) for (const t of stream.getTracks()) t.stop();
    stream = null;
  };
  const finish = async (mime) => {
    stopTracks();
    const blob = new Blob(chunks, { type: mime || 'audio/webm' });
    chunks = [];
    rec = null;
    if (!blob.size || !slot.isConnected) return setState('idle');
    busy = true;
    setState('busy', tr('文字にしています…'));
    try {
      const text = await api.transcribe(await blob.arrayBuffer());
      if (!slot.isConnected) return;
      const next = VoiceText.append(input.value, text);
      if (next === input.value) {
        setState('idle', tr('声が聞き取れませんでした'));
        return;
      }
      input.value = next;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      input.scrollTop = input.scrollHeight;
      setState('idle', tr('指示に足しました。見直してから作成してください'));
    } catch (err) {
      if (slot.isConnected) setState('idle', tr('文字にできませんでした: {message}', { message: (err && err.message) || String(err) }));
    } finally {
      busy = false;
    }
  };
  const start = async () => {
    try {
      if (api.askMic && (await api.askMic()) === false) {
        setState('idle', tr('マイクが許可されていません。OS の設定でこのアプリにマイクを許可してください'));
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      stopTracks();
      setState('idle', tr('マイクが使えません。OS の設定でこのアプリにマイクを許可してください'));
      return;
    }
    if (!slot.isConnected) return stopTracks();
    chunks = [];
    rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
    rec.onstop = () => finish(rec && rec.mimeType);
    rec.start();
    const t0 = Date.now();
    setState('rec', tr('録音しています… もう一度押すと止めます'));
    tick = setInterval(() => {
      if (!slot.isConnected) {
        if (rec && rec.state !== 'inactive') rec.stop();
        return;
      }
      status.textContent = `${tr('録音しています… もう一度押すと止めます')} ${fmtVoiceTime(Date.now() - t0)}`;
    }, 500);
    timer = setTimeout(() => rec && rec.state !== 'inactive' && rec.stop(), VOICE_MAX_MS);
  };
  btn.onclick = () => {
    if (busy) return;
    if (rec && rec.state !== 'inactive') rec.stop();
    else start();
  };
}
const fmtVoiceTime = (ms) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// カードのコードのホスト。MR を作ったあとは URL で、作る前はプロジェクトの設定で決める
const reviewHostOfCard = (c) => (c && c.prUrl ? IssueRef.reviewHostOf(c.prUrl) : state.board.settings.codeHost) || '';
// PR の文言を、カードのコードのホストに合わせる（GitLab なら MR）。template は tr() の結果
const prTr = (c, template, vars) => I18n.forHost(template, reviewHostOfCard(c), vars);

// 登録されている課題管理サービス（古い版のホストのボードには無いので、GitHub だけとして扱う）
const GITHUB_PROVIDER = { id: 'github', label: 'GitHub', refPlaceholder: '例: 12 または 12, 15, 18', canSync: true, canSubIssue: true };
const issueProviders = () => (state.board.issueProviders && state.board.issueProviders.length ? state.board.issueProviders : [GITHUB_PROVIDER]);
const issueProviderInfo = (id) => issueProviders().find((p) => p.id === id) || (id === GITHUB_PROVIDER.id ? GITHUB_PROVIDER : { id, label: id, refPlaceholder: '' });
const projectIssueProvider = () => issueProviderInfo(state.board.settings.issueProvider || GITHUB_PROVIDER.id);

// 新しいタスクの作り方（自然言語で書く / 課題管理サービスの Issue から）を切り替えるタブ
function taskModeTabsHtml(active) {
  const tab = (mode, label) => `<button type="button" class="tab ${mode === active ? 'active' : ''}" data-task-mode="${mode}" role="tab" aria-selected="${mode === active}">${label}</button>`;
  return `<nav class="tabs task-mode-tabs" role="tablist">${tab('text', tr('自然言語で作成'))}${tab('issue', tr('{label} Issue から作成', { label: esc(projectIssueProvider().label) }))}</nav>`;
}
function bindTaskModeTabs() {
  document.querySelectorAll('#modalBox [data-task-mode]').forEach((b) => {
    b.onclick = () => {
      if (b.classList.contains('active')) return;
      if (b.dataset.taskMode === 'issue') openIssueModal();
      else newTask();
    };
  });
}

// 「会話」ボタン: 会話の一覧を出す（会話がまだなければ、すぐに新しい会話を始める）
function openChats() {
  if (!state.board.settings.repoPath) return chooseRepo();
  if (!state.board.cards.some(isChat)) return newChat();
  openModal('<div id="chatList"></div>');
  state.chatListOpen = true;
  drawChatList();
}

function drawChatList() {
  const box = $('chatList');
  if (!box) return;
  const chats = state.board.cards.filter(isChat).sort(byAttention);
  box.innerHTML = `<h2>${icon('chat')}${tr('会話')}</h2>
    <p class="muted small">${tr('タスクを作らずに、このリポジトリについてエージェントと話した会話です。選ぶと開きます。')}</p>
    <div class="chat-list">${chats.map(cardHtml).join('') || `<div class="col-empty">${tr('会話はまだありません')}</div>`}</div>
    <div class="modal-actions"><button class="btn ghost" id="chatListClose">${tr('閉じる')}</button><button class="btn primary" id="chatListNew">${tr('＋ 新しい会話')}</button></div>`;
  $('chatListClose').onclick = closeModal;
  $('chatListNew').onclick = newChat;
}

// 会話の一覧の中のカードも、ボードと同じように操作できる（承認・質問への回答・再開・開く）
$('modalBox').addEventListener('click', (e) => {
  if (!state.chatListOpen || !e.target.closest('.chat-list')) return;
  boardClick(e);
});

// ---------------- あとで ----------------
// すぐには進めないタスクを、ボードの列から外して置いておく（renderer/later.js）。
// 決めた日時になると、アプリ本体が列に戻して通知する。日時を決めなければ、手で戻すまで置いておく

function laterWhenText(at) {
  if (!at) return tr('戻す日時なし');
  const d = new Date(at);
  const now = new Date();
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const time = d.toLocaleTimeString(I18n.locale(), { hour: '2-digit', minute: '2-digit' });
  if (sameDay(d, now)) return tr('今日 {time} に戻す', { time });
  if (sameDay(d, tomorrow)) return tr('明日 {time} に戻す', { time });
  return tr('{when} に戻す', { when: d.toLocaleString(I18n.locale(), { month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' }) });
}

function laterCards() {
  return Later.parkedList(state.board.cards.filter((c) => !isChat(c)));
}

// 上の「あとで」ボタン: 置いている数を出す
function renderLaterBtn() {
  const btn = $('laterBtn');
  if (!btn) return;
  const n = laterCards().length;
  btn.classList.toggle('hidden', !state.board.settings.repoPath);
  $('laterCount').textContent = String(n);
  $('laterCount').classList.toggle('hidden', !n);
  btn.title = n ? tr('あとでに置いているタスクが {n} 件あります', { n }) : tr('すぐには進めないタスクを、ボードの列から外して置いておく場所です');
  if (state.laterListOpen) drawLaterList();
}

function openLaterList() {
  if (!state.board.settings.repoPath) return chooseRepo();
  openModal('<div id="laterList"></div>');
  state.laterListOpen = true;
  drawLaterList();
}

function drawLaterList() {
  const box = $('laterList');
  if (!box) {
    state.laterListOpen = false;
    return;
  }
  const list = laterCards();
  box.innerHTML = `<h2>${icon('clock')}${tr('あとで')}</h2>
    <p class="muted small">${tr('すぐには進めないタスクを、ボードの列から外して置いています。戻す日時を決めたものは、その日時になると元の列に戻して通知します。日時を決めていないものは、手で戻すまでここに置いておきます。')}</p>
    <div class="later-list">${list
      .map(
        (c) => `<div class="later-row" data-id="${esc(c.id)}">
        <button type="button" class="later-title" data-later-open="${esc(c.id)}" title="${esc(tr('開く'))}">${esc(c.title)}</button>
        <span class="later-when${c.later.at ? '' : ' muted'}">${icon('clock')}${esc(laterWhenText(c.later.at))}</span>
        <span class="later-btns"><button type="button" class="btn small ghost" data-later-edit="${esc(c.id)}">${tr('日時を変える')}</button><button type="button" class="btn small" data-later-return="${esc(c.id)}">${tr('今すぐ戻す')}</button></span>
      </div>`,
      )
      .join('') || `<div class="col-empty">${tr('あとでに置いているタスクはありません。タスクの詳細の「あとで」や、新しいタスクの「あとでに置く」から置けます')}</div>`}</div>
    <div class="modal-actions"><button class="btn ghost" id="laterListClose">${tr('閉じる')}</button><button class="btn primary" id="laterListNew">${tr('＋ 思いついたことを置く')}</button></div>`;
  $('laterListClose').onclick = closeModal;
  $('laterListNew').onclick = () => newTask();
}

$('modalBox').addEventListener('click', (e) => {
  if (!state.laterListOpen || !e.target.closest('.later-list')) return;
  const open = e.target.closest('[data-later-open]');
  if (open) {
    closeModal();
    return select(open.dataset.laterOpen);
  }
  const edit = e.target.closest('[data-later-edit]');
  if (edit) {
    const c = card(edit.dataset.laterEdit);
    if (c) openLaterDialog(c, { back: openLaterList });
    return;
  }
  const ret = e.target.closest('[data-later-return]');
  if (ret) run(() => api.returnLater(ret.dataset.laterReturn), tr('ボードの列に戻しました'));
});

// 戻す日時を選ぶ。justParked: 新しいタスクを「あとでに置く」で作った直後（もう日時なしで置いてある）
function openLaterDialog(c, { justParked = false, back = null } = {}) {
  const now = Date.now();
  const label = { hour: tr('1時間後'), tonight: tr('今夜 20:00'), tomorrow: tr('明日の朝 9:00'), monday: tr('来週の月曜 9:00') };
  const presets = Later.presets(now);
  const cur = c.later && c.later.at;
  const fmt = (at) => new Date(at).toLocaleString(I18n.locale(), { month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const opt = (value, text, sub, checked) => `<label class="later-opt"><input type="radio" name="laterWhen" value="${esc(value)}"${checked ? ' checked' : ''} /> <span>${text}</span>${sub ? ` <small class="muted">${esc(sub)}</small>` : ''}</label>`;
  const custom = cur || now + 24 * 3600 * 1000;
  const firstChecked = !c.later || justParked;
  openModal(
    `<h2>${icon('clock')}${justParked ? tr('あとでに置きました') : tr('あとでに置く')}</h2>
     <p class="muted small">${tr('「{title}」をボードの列から外して置いておきます。選んだ日時になったら元の列に戻して、通知で知らせます。', { title: esc(c.title) })}</p>
     <div class="later-opts">
       ${presets.map((p, i) => opt(p.key, label[p.key], fmt(p.at), firstChecked && i === 0)).join('')}
       ${opt('custom', tr('日時を指定'), '', !firstChecked && !!cur)}
       <input type="datetime-local" id="laterAt" value="${esc(Later.toInputValue(custom))}" />
       ${opt('none', tr('日時を決めない（手で戻すまで置いておく）'), '', !firstChecked && !cur)}
     </div>
     <div class="modal-actions"><button class="btn ghost" id="laterCancel">${justParked ? tr('日時を決めずに閉じる') : tr('キャンセル')}</button><button class="btn primary" id="laterOk">${c.later ? tr('この日時にする') : tr('あとでに置く')}</button></div>`,
    () => {
      $('laterAt').addEventListener('focus', () => {
        const r = document.querySelector('#modalBox input[name="laterWhen"][value="custom"]');
        if (r) r.checked = true;
      });
      const done = () => (back ? back() : closeModal());
      $('laterCancel').onclick = done;
      $('laterOk').onclick = async () => {
        const v = (document.querySelector('#modalBox input[name="laterWhen"]:checked') || {}).value;
        const p = presets.find((x) => x.key === v);
        const at = v === 'none' ? null : v === 'custom' ? Later.fromInputValue($('laterAt').value) : p ? p.at : null;
        if (v === 'custom' && !Number.isFinite(at)) return toast(tr('戻す日時が読み取れません'));
        const r = await run(() => api.setLater(c.id, at));
        if (r === undefined) return;
        toast(at ? tr('あとでに置きました（{when}）', { when: laterWhenText(at) }) : tr('あとでに置きました'), 'ok');
        // 列から外れたので、詳細も閉じる（置き場から開いて変えたときは、置き場に戻る）
        if (state.selected === c.id) closeDetail();
        done();
      };
    },
  );
}

// タスクに紐づかない会話を始める（worktree を作らず、リポジトリのフォルダでそのまま話す）
function newChat() {
  if (!state.board.settings.repoPath) return chooseRepo();
  openModal(
    `<h2>${icon('chat')}${tr('会話を始める')}</h2>
     <p class="muted small">${tr('タスクを作らずに、このリポジトリについてエージェントと話せます（質問・調べもの・相談など）。worktree やブランチは作らず、コミットやマージもしません。')}</p>
     ${agentFieldHtml('c', undefined, { orchestration: false })}
     ${modelFieldHtml('c')}
     <div class="field"><span>${tr('メッセージ')}</span><div id="cSkill" class="skill-slot"></div><textarea id="cMsg" rows="6" placeholder="${esc(tr('例: このリポジトリの全体の構成を教えて（画像やファイルは貼り付け・ドラッグ＆ドロップでも添付できます）'))}"></textarea><div id="cAttach" class="attach-bar"></div></div>
     <label class="field"><span>${tr('タイトル（省略するとメッセージの1行目）')}</span><input id="cTitle" /></label>
     ${sessionFieldHtml('c')}
     <p class="muted small">${tr('会話はリポジトリのフォルダ（手元の作業中のファイル）でそのまま動くので、ファイルの変更やコマンドは毎回カードで確かめます。作業してほしくなったら、詳細画面の「タスクにする」で会話の続きからタスクを作れます。')}</p>
     <div class="modal-actions"><button class="btn ghost" id="cCancel">${tr('キャンセル')}</button><button class="btn primary" id="cOk">${tr('話しかける（Ctrl/⌘ + Enter）')}</button></div>`,
    () => {
      $('cMsg').focus();
      fillSessionField('c');
      bindAgentField('c', (v) => {
        toggleSessionField('c', firstAgentOf(v));
        updateModelField('c', v);
      });
      let skill = null;
      const drawSkill = () => renderSkillSlot('cSkill', skill, (v) => ((skill = v), drawSkill()), { agent: () => skillAgentOf($('cAgent').value) });
      drawSkill();
      $('cAgent').addEventListener('change', drawSkill);
      const att = attachField({ box: $('cAttach'), input: $('cMsg'), drop: $('cMsg').closest('.field') });
      const assist = PromptAssistView.bind($('cMsg'), { attach: att });
      const submit = async () => {
        const files = att.list();
        const id = await runBusy(tr('会話を始めています…'), () => api.createChat({ message: assist.expand($('cMsg').value), title: $('cTitle').value, session: firstAgentOf($('cAgent').value) === 'claude' ? readSessionField('c') : { mode: 'new' }, skill: skillsOnFor(skillAgentOf($('cAgent').value)) ? skill : null, agent: $('cAgent').value, model: readModelField('c', $('cAgent').value), attachments: files.length ? files : undefined }));
        if (id) {
          closeModal();
          selectNew(id);
        }
      };
      $('cOk').onclick = submit;
      $('cCancel').onclick = closeModal;
      $('cMsg').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
      });
    },
  );
}

// ---------------- スキル ----------------
// スキルは1つだけ選べる。選んだスキルは、指示の入力欄の上にラベルで出す

const SKILL_SRC = { project: tr('プロジェクト'), user: tr('自分用'), plugin: tr('プラグイン') };
// スキルの置き場所が、Claude Code 以外のエージェントのものなら、そのエージェントの名前を添える
const skillOwnerLabel = (s) => (s.native === 'shared' ? tr('共通') : s.native && s.native !== 'claude' ? agentShort(s.native) : '');
const skillCache = new Map();
async function getSkills(force, agent) {
  const key = agent || '';
  if (!skillCache.has(key) || force) skillCache.set(key, (await api.listSkills(agent || undefined).catch(() => [])) || []);
  return skillCache.get(key);
}
// スキルを選べるか（設定でそのエージェントのスキルを止めていないか）。agent がなければ選べる
function skillsOnFor(agent, s = state.board.settings || {}) {
  return !agent || !(Array.isArray(s.skillsOffAgents) ? s.skillsOffAgents : []).includes(agent);
}
// エージェントを選ぶ欄の値から、スキルを渡す相手（Pipelineは最初の工程・カスタムエージェントは元の CLI・競争は決めない）
function skillAgentOf(v) {
  if (isCompeteRef(v)) return null;
  return firstAgentOf(v) || null;
}

// 入力欄の上のラベル。value はスキル名（なければ null）
// opts.agent: スキルを渡すエージェント（関数でもよい）。そのエージェントのスキルを止めていれば、選べないことを出す
function renderSkillSlot(slotId, value, onChange, opts = {}) {
  const el = $(slotId);
  if (!el) return;
  const agent = typeof opts.agent === 'function' ? opts.agent() : opts.agent || null;
  if (!skillsOnFor(agent)) {
    el.innerHTML = `<span class="muted small" title="${esc(tr('「設定」の「使うエージェント」で変えられます'))}">${icon('zap')}${tr('{agent} ではスキルを使わない設定です', { agent: esc(agentShort(agent)) })}</span>`;
    return;
  }
  if (opts.disabled) {
    el.innerHTML = value ? `<span class="skill-chip off">${icon('zap')}/${esc(value)}</span>` : '';
    return;
  }
  el.innerHTML = value
    ? `<span class="skill-chip" title="${esc(tr('このスキルを使って実行します'))}">${icon('zap')}/${esc(value)}<button type="button" class="chip-x" title="${esc(tr('スキルを外す'))}">×</button></span><button type="button" class="btn small ghost skill-pick">${tr('変更')}</button>`
    : `<button type="button" class="btn small ghost skill-pick">${icon('zap')}${tr('スキルを選ぶ')}</button>`;
  const x = el.querySelector('.chip-x');
  if (x) x.onclick = () => onChange(null);
  el.querySelector('.skill-pick').onclick = () => openSkillPicker(value, onChange, agent);
}

// スキルを置く場所の説明（そのエージェントが読む場所。agent がなければ Claude Code と共通の場所）
const OWN_SKILL_DIRS = {
  codex: ['.codex/skills', '~/.codex/skills'],
  antigravity: ['.agent/skills', '~/.gemini/antigravity/skills'],
  gemini: ['.gemini/skills', '~/.gemini/skills'],
  cursor: ['.cursor/skills', '~/.cursor/skills'],
  opencode: ['.opencode/skills', '~/.config/opencode/skills'],
  copilot: ['.github/skills', '~/.copilot/skills'],
  amp: ['~/.config/amp/skills'],
  pi: ['.pi/skills', '~/.pi/agent/skills'],
  droid: ['.factory/skills', '~/.factory/skills'],
};
function skillDirsHint(agent) {
  const dirs = [...((agent && OWN_SKILL_DIRS[agent]) || []), '.agents/skills', '~/.agents/skills', '.claude/skills', '~/.claude/skills'];
  return dirs.map((d) => `<code>${esc(d)}/&lt;${esc(tr('名前'))}&gt;/SKILL.md</code>`).join(' ');
}

// カードの一覧から1つ選ぶ。agent: スキルを渡すエージェント（そのエージェントで使えるスキルだけを出す）
async function openSkillPicker(current, onPick, agent) {
  const box = $('skillPickerBox');
  box.innerHTML = `<div class="muted pad">${tr('スキルを読み込んでいます…')}</div>`;
  $('skillPicker').classList.remove('hidden');
  const skills = await getSkills(true, agent);
  const close = () => $('skillPicker').classList.add('hidden');
  const cardHtmlFor = (s) => {
    const owner = skillOwnerLabel(s);
    return `
    <button type="button" class="skill-card ${s.name === current ? 'selected' : ''}" data-skill="${esc(s.name)}" title="${esc(s.rel || s.path || '')}">
      <span class="sk-top"><b class="sk-name">/${esc(s.name)}</b><span class="sk-src src-${s.source}">${SKILL_SRC[s.source] || s.source}${owner ? ` · ${esc(owner)}` : ''}</span></span>
      <span class="sk-desc">${esc(s.description || tr('（説明なし）'))}</span>
    </button>`;
  };
  const render = (q) => {
    const k = q.trim().toLowerCase();
    const list = k ? skills.filter((s) => (s.name + ' ' + s.description).toLowerCase().includes(k)) : skills;
    $('skGrid').innerHTML =
      `<button type="button" class="skill-card none ${!current ? 'selected' : ''}" data-skill=""><span class="sk-top"><b class="sk-name">${tr('スキルなし')}</b></span><span class="sk-desc">${tr('スキルを使わずに、指示だけで実行します')}</span></button>` +
      (list.map(cardHtmlFor).join('') || `<div class="muted pad">${tr('見つかりません')}</div>`);
  };
  const how = !agent
    ? `${tr('1つだけ選べます。選んだスキルは、Claude Code には指示の先頭に ')}<code>${tr('/スキル名')}</code>${tr(' として、ほかのエージェントには SKILL.md の場所を添えて渡します。')}`
    : agent === 'claude'
      ? `${tr('1つだけ選べます。Claude Code には指示の先頭に ')}<code>${tr('/スキル名')}</code>${tr(' として渡します（Claude Code の置き場所にないスキルは、SKILL.md の場所を添えて渡します）。')}`
      : tr('1つだけ選べます。{agent} には、選んだスキルの SKILL.md の場所を添えて、読んで手順に従うように渡します（Claude Code 用のスキルもそのまま使えます）。', { agent: esc(agentShort(agent)) });
  box.innerHTML = `
    <div class="sk-head"><h2>${agent ? tr('スキルを選ぶ（{agent}）', { agent: esc(agentShort(agent)) }) : tr('スキルを選ぶ')}</h2><button type="button" class="icon" id="skClose">✕</button></div>
    <p class="muted small">${how}</p>
    <input id="skSearch" placeholder="${esc(tr('名前や説明で絞り込む'))}" autocomplete="off" />
    <div class="skill-grid" id="skGrid"></div>
    ${skills.length ? '' : `<p class="muted small">${tr('使えるスキルが見つかりません。次の場所に置くと、ここに出ます: ')}${skillDirsHint(agent)}</p>`}`;
  render('');
  $('skSearch').oninput = (e) => render(e.target.value);
  $('skSearch').focus();
  $('skClose').onclick = close;
  $('skGrid').onclick = (e) => {
    const b = e.target.closest('.skill-card');
    if (!b) return;
    close();
    onPick(b.dataset.skill || null);
  };
}
$('skillPicker').addEventListener('mousedown', (e) => {
  if (e.target === $('skillPicker')) $('skillPicker').classList.add('hidden');
});

// ---------------- 会話（セッション）を選ぶ ----------------

function fmtTime(ms) {
  const d = new Date(ms);
  const loc = typeof I18n !== 'undefined' ? I18n.locale() : undefined;
  const time = d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
  if (new Date().toDateString() === d.toDateString()) return time;
  return d.toLocaleDateString(loc, { month: 'numeric', day: 'numeric' }) + ' ' + time;
}

// 「新しい会話」か「既存の会話を引き継ぐ」を選ぶ欄
function sessionFieldHtml(idp) {
  return `<label class="field"><span>${tr('会話（セッション）')}</span>
    <select id="${idp}Session"><option value="">${tr('新しい会話で始める')}</option><option disabled>${tr('過去の会話を読み込んでいます…')}</option></select>
    <small>${tr('過去の Claude Code の会話を選ぶと、その続きとして始めます（元の会話はそのまま残ります）。')}</small></label>`;
}

async function fillSessionField(idp, selected) {
  const list = (await api.listSessions().catch(() => [])) || [];
  const selectedId = selected && typeof selected === 'object' ? selected.id : selected;
  // 選んでおきたい会話が一覧にまだ出ていなければ（保存の直後など）、先頭に足しておく
  if (selected && typeof selected === 'object' && selected.id && !list.some((x) => x.id === selected.id)) {
    list.unshift({ id: selected.id, title: selected.title || selected.id, updatedAt: Date.now(), related: true });
  }
  const sel = $(`${idp}Session`);
  if (!sel) return;
  const related = list.filter((x) => x.related);
  const opt = (x) => `<option value="${esc(x.id)}" ${x.id === selectedId ? 'selected' : ''}>${esc(fmtTime(x.updatedAt))}  ${esc(x.title.slice(0, 70))}</option>`;
  sel.innerHTML = `<option value="">${tr('新しい会話で始める')}</option>
    ${related.length ? `<optgroup label="${esc(tr('このリポジトリの会話'))}">${related.map(opt).join('')}</optgroup>` : `<option disabled>${tr('（このリポジトリの過去の会話はありません）')}</option>`}`;
  sel._list = list;
}

function readSessionField(idp) {
  const sel = $(`${idp}Session`);
  if (!sel || !sel.value) return { mode: 'new' };
  const x = (sel._list || []).find((s) => s.id === sel.value);
  return { mode: 'resume', id: sel.value, title: x ? x.title : '' };
}

// 詳細画面から「既存の会話から選ぶ…」
function openSessionPicker(c) {
  openModal(
    `<h2>${tr('既存の会話を引き継ぐ')}</h2>
     <p class="muted small">${tr('「{title}」の次の実行を、選んだ会話の続きとして始めます。', { title: esc(c.title) })}</p>
     ${sessionFieldHtml('p')}
     <div class="modal-actions"><button class="btn ghost" id="pCancel">${tr('キャンセル')}</button><button class="btn primary" id="pOk">${tr('この会話を使う')}</button></div>`,
    () => {
      fillSessionField('p');
      $('pCancel').onclick = closeModal;
      $('pOk').onclick = async () => {
        const sess = readSessionField('p');
        const ok = await run(() => api.setSession(c.id, sess).then(() => true));
        if (ok) {
          closeModal();
          toast(sess.mode === 'new' ? tr('次は新しい会話で始めます') : tr('次はこの会話の続きで始めます'), 'ok');
        }
      };
    },
  );
}

// 詳細画面の「会話」欄
function sessionRowHtml(c) {
  const busy = c.status === 'running' || c.status === 'queued';
  const own = (c.sessions || []).filter((x) => x.origin === 'task' && (x.agent || 'claude') === agentOf(c));
  const imported = (c.sessions || []).find((x) => x.origin === 'imported' && x.id === c.sessionId && c.forkNext);
  const opts = [
    `<option value="__new__" ${!c.sessionId ? 'selected' : ''}>${tr('新しい会話で始める')}</option>`,
    ...own.map((x, i) => {
      const src = x.from && (c.sessions || []).find((y) => y.id === x.from);
      const label = src ? tr('← 引き継ぎ: {label}', { label: src.label || src.id.slice(0, 8) }) : x.label || '';
      return `<option value="${esc(x.id)}" ${x.id === c.sessionId && !c.forkNext ? 'selected' : ''}>${tr('会話 {n}（{time}） {label}', { n: i + 1, time: esc(fmtTime(x.at)), label: esc(label) })}</option>`;
    }),
    imported ? `<option value="${esc(imported.id)}" selected>${tr('引き継ぐ: {label}', { label: esc(imported.label || imported.id.slice(0, 8)) })}</option>` : '',
    agentOf(c) === 'claude' ? `<option value="__pick__">${tr('既存の会話から選ぶ…')}</option>` : '',
  ].join('');
  return `<dt>${tr('会話')}</dt><dd><select id="dSession" class="d-session" ${busy ? `disabled title="${esc(tr('実行中は切り替えられません'))}"` : ''}>${opts}</select>
</dd>`;
}

// ---------------- 会話（セッション）を消す ----------------

// タスクとは別に、Claude Code の会話を一覧して選んで消す
function openSessionManager() {
  openModal(
    `<h2>${tr('会話（セッション）を消す')}</h2>
     <p class="muted small">${tr('Claude Code の会話の記録（~/.claude/projects の中）を消します。消した会話は元に戻せず、続きから再開することもできません。実行中・待機中のタスクが使っている会話は消せません。')}</p>
     <div class="row sm-tools">
       <label class="check small"><input type="checkbox" id="smToggle" />${tr(' 表示中をすべて選ぶ')}</label>
     </div>
     <div id="smList" class="sm-list muted small">${tr('会話を読み込んでいます…')}</div>
     <div class="modal-actions"><span id="smCount" class="muted small sm-count"></span><button class="btn ghost" id="smClose">${tr('閉じる')}</button><button class="btn danger" id="smDelete" disabled>${tr('選んだ会話を消す')}</button></div>`,
    async () => {
      let list = [];
      const picked = new Set();
      const visible = () => list.filter((x) => x.related);
      const updateCount = () => {
        $('smCount').textContent = picked.size ? tr('{n} 件を選択中', { n: picked.size }) : '';
        $('smDelete').disabled = !picked.size;
      };
      const render = () => {
        const box = $('smList');
        if (!box) return;
        const rows = visible();
        if (!rows.length) {
          box.innerHTML = `<p class="muted small">${tr('（消せる会話はありません）')}</p>`;
          updateCount();
          return;
        }
        box.innerHTML = rows
          .map((x) => {
            const used = x.usedBy || [];
            const busy = used.some((u) => u.busy);
            const tag = used.length ? `<span class="pill sm-used" title="${esc(used.map((u) => u.title).join('\n'))}">${busy ? tr('実行中のタスクで使用中') : used.length > 1 ? tr('タスク「{title}」 ほか {n} 件', { title: esc(used[0].title.slice(0, 30)), n: used.length - 1 }) : tr('タスク「{title}」', { title: esc(used[0].title.slice(0, 30)) })}</span>` : '';
            return `<label class="sm-row ${busy ? 'disabled' : ''}"><input type="checkbox" class="smPick" value="${esc(x.id)}" ${busy ? 'disabled' : ''} ${picked.has(x.id) ? 'checked' : ''} />
              <span class="sm-main"><span class="sm-title">${esc(x.title.slice(0, 100))}</span>
              <span class="sm-meta muted small">${esc(fmtTime(x.updatedAt))} · ${esc(x.branch || '')}</span></span>${tag}</label>`;
          })
          .join('');
        box.querySelectorAll('.smPick').forEach((cb) => {
          cb.onchange = () => {
            if (cb.checked) picked.add(cb.value);
            else picked.delete(cb.value);
            updateCount();
          };
        });
        updateCount();
      };
      const load = async () => {
        list = (await run(() => api.listSessions())) || [];
        for (const id of [...picked]) if (!list.some((x) => x.id === id)) picked.delete(id);
        render();
      };
      $('smClose').onclick = closeModal;
      $('smToggle').onchange = () => {
        for (const x of visible()) {
          if ((x.usedBy || []).some((u) => u.busy)) continue;
          if ($('smToggle').checked) picked.add(x.id);
          else picked.delete(x.id);
        }
        render();
      };
      $('smDelete').onclick = async () => {
        const ids = [...picked];
        const used = list.filter((x) => picked.has(x.id) && (x.usedBy || []).length).length;
        const msg = used
          ? tr('選んだ {n} 件の会話を消しますか？\n消した会話は元に戻せません。\n（{used} 件はタスクが使っています。そのタスクは次から新しい会話で始めます）', { n: ids.length, used })
          : tr('選んだ {n} 件の会話を消しますか？\n消した会話は元に戻せません。', { n: ids.length });
        if (!confirm(msg)) return;
        const r = await runBusy(tr('会話を消しています…'), () => api.deleteSessions(ids));
        if (!r) return;
        picked.clear();
        $('smToggle').checked = false;
        toast(r.skipped.length ? tr('{n} 件の会話を消しました（実行中で使っている {skipped} 件は消していません）', { n: r.removed.length, skipped: r.skipped.length }) : tr('{n} 件の会話を消しました', { n: r.removed.length }), 'ok');
        await load();
      };
      await load();
    },
  );
}

// ---------------- 古い worktree の片付け ----------------

function fmtDiskSize(n) {
  const b = Number(n) || 0;
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(b >= 100 * 1024 ** 2 ? 0 : 1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

const WT_KIND_LABEL = {
  done: () => tr('完了'),
  stale: () => tr('放置'),
  orphan: () => tr('タスクなし'),
  external: () => tr('アプリの外'),
  active: () => tr('作業中'),
};

// 完了・放置・持ち主のいない worktree を、大きさ（node_modules を含む）と一緒に一覧して、まとめて消す
// ---------------- リポジトリの地図 ----------------
// 構成・主なモジュール・動かし方・テストのやり方をまとめた .worktree-kanban/map.md。
// 初めて開いたリポジトリでエージェントが作り、新しいタスクの最初の指示に添えて渡す。人には新しく入った人向けの説明として見せる

let repoMapDialogRedraw = null;

// 地図の画面の「設計の判断（ADR）」の節: ADR の一覧（新しいものから。番号・題名・日付・要約）。押すとその ADR を開く
function repoMapAdrsHtml(m) {
  const list = (m && m.adrs) || [];
  if (!list.length && !(m && m.adrEnabled)) return '';
  const dir = `<code>${esc(`${(m && m.adrDir) || 'docs/adr'}/`)}</code>`;
  const items = list
    .slice()
    .sort((a, b) => b.num - a.num)
    .map(
      (a) => `<li><button type="button" class="rm-adr" data-rel="${esc(a.rel)}" title="${esc(a.rel)}">
        <span class="rm-adr-head"><span class="rm-adr-num">${esc(String(a.num).padStart(4, '0'))}</span><span class="rm-adr-title">${esc(a.title || a.rel)}</span>${a.date ? `<span class="rm-adr-date muted">${esc(a.date)}</span>` : ''}</span>
        ${a.summary ? `<span class="rm-adr-sum muted">${esc(a.summary)}</span>` : ''}
      </button></li>`,
    )
    .join('');
  return `<section class="rm-adrs">
    <h3>${tr('設計の判断（ADR）')}</h3>
    <p class="muted small">${tr('「なぜこうなっているか」は {dir} の ADR（設計の判断の記録）を見てください。押すと開きます。', { dir })}</p>
    ${list.length ? `<ul class="rm-adr-list">${items}</ul>` : `<p class="muted small">${tr('まだ ADR はありません。タスクがレビュー待ちになると、エージェントが下書きを書きます（承認すると {dir} にコミットします）。', { dir })}</p>`}
  </section>`;
}
const repoMapKey = (m) => (m ? `${m.running ? 1 : 0}:${m.updatedAt || 0}:${m.error || ''}` : '');

function openRepoMap() {
  if (!state.board?.settings?.repoPath) return toast(tr('リポジトリを開いていません'));
  openModal(
    `<h2>${tr('リポジトリの地図')}</h2>
     <small class="muted s-note">${tr('このリポジトリの構成・主なモジュール・動かし方・テストのやり方をまとめたものです。新しいタスクの最初の指示に添えて、エージェントに前提として渡します。新しく入った人への説明にも使えます。')}</small>
     <div id="rmBox" class="rm-box">${tr('読み込み中…')}</div>
     <div class="modal-actions"><span id="rmMeta" class="muted small sm-count"></span><span id="rmActions"></span><button class="btn primary" id="rmClose">${tr('閉じる')}</button></div>`,
    () => {
      let data = null;
      let editing = false;
      let shownKey = '';
      // 「設計の判断（ADR）」の節から開いている ADR（{ rel, num, title, date, text }。null なら地図を出す）
      let adr = null;
      const file = () => `<code>${esc((data && data.file) || '.worktree-kanban/map.md')}</code>`;
      const draw = () => {
        const box = $('rmBox');
        if (!box || !data) return;
        shownKey = repoMapKey(data);
        if (adr) return drawAdr(box);
        const fmt = (t) => new Date(t).toLocaleString(I18n.locale());
        $('rmMeta').innerHTML = data.exists && !editing ? tr('{file}・{at} に更新', { file: file(), at: esc(fmt(data.updatedAt)) }) : '';
        let body;
        if (data.noGit) body = `<p class="muted small">${tr('git で管理していないフォルダでは、リポジトリの地図は作れません')}</p>`;
        else if (editing) body = `<textarea id="rmText" class="rm-text" rows="22" spellcheck="false">${esc(data.text || '')}</textarea>`;
        else if (data.running) body = `<p class="rm-running">${tr('エージェントがリポジトリを読んで、地図を作っています…（数分かかることがあります。閉じても裏で続きます）')}</p>${data.text ? mdHtml(data.text) : ''}`;
        else if (data.text) body = mdHtml(data.text);
        else body = `<p class="muted small">${tr('まだ地図がありません。「地図を作る」を押すと、エージェントがリポジトリを読んでまとめ、{file} に保存します。', { file: file() })}</p>`;
        if (data.error && !data.running && !editing) body = `<p class="rm-error">${tr('地図を作れませんでした: {message}', { message: esc(data.error) })}</p>${body}`;
        if (!data.enabled && !data.noGit && !editing) body += `<p class="muted small">${tr('プロジェクトの設定で地図を使わないようにしているので、タスクには渡していません。')}</p>`;
        if (!data.noGit && !editing) body += repoMapAdrsHtml(data);
        box.innerHTML = body;
        box.querySelectorAll('.rm-adr[data-rel]').forEach((b) => {
          b.onclick = async () => {
            const r = await run(() => api.readRepoAdr(b.dataset.rel));
            if (!r || !$('rmBox')) return;
            adr = r;
            draw();
            $('rmBox').scrollTop = 0;
          };
        });
        const acts = [];
        if (!data.noGit && editing) acts.push(`<button class="btn ghost" id="rmCancel">${tr('やめる')}</button>`, `<button class="btn" id="rmSave">${tr('保存')}</button>`);
        else if (!data.noGit && !data.running) {
          if (data.text) acts.push(`<button class="btn ghost" id="rmEdit">${tr('直す')}</button>`);
          acts.push(`<button class="btn" id="rmGen" title="${esc(tr('エージェントにリポジトリを読んでもらい、今のコードに合わせて地図を書いてもらいます（少しトークンを使います）'))}">${data.text ? tr('作り直す') : tr('地図を作る')}</button>`);
        }
        $('rmActions').innerHTML = acts.join('');
        if ($('rmEdit')) $('rmEdit').onclick = () => { editing = true; draw(); $('rmText')?.focus(); };
        if ($('rmCancel')) $('rmCancel').onclick = () => { editing = false; draw(); };
        if ($('rmSave')) $('rmSave').onclick = async () => {
          const r = await run(() => api.saveRepoMap($('rmText').value), tr('地図を保存しました'));
          if (!r) return;
          data = r;
          editing = false;
          draw();
        };
        if ($('rmGen')) $('rmGen').onclick = async () => {
          $('rmGen').disabled = true;
          const st = await run(() => api.generateRepoMap());
          if (st) data = { ...data, ...st, running: true, error: '' };
          draw();
        };
      };
      // 開いた ADR を出す（「地図に戻る」で戻る。このマシンのリポジトリなら、エディタなどの既定のアプリでも開ける）
      const drawAdr = (box) => {
        $('rmMeta').innerHTML = `<code>${esc(adr.rel)}</code>${adr.date ? `・${esc(adr.date)}` : ''}`;
        box.innerHTML = mdHtml(adr.text || '');
        const acts = [`<button class="btn ghost" id="rmAdrBack">${tr('地図に戻る')}</button>`];
        if (!viewingHost()) acts.push(`<button class="btn" id="rmAdrOpen" title="${esc(tr('ファイルを、この PC の既定のアプリで開きます'))}">${tr('ファイルを開く')}</button>`);
        $('rmActions').innerHTML = acts.join('');
        $('rmAdrBack').onclick = () => { adr = null; draw(); };
        if ($('rmAdrOpen')) $('rmAdrOpen').onclick = () => run(() => api.openRepoAdr(adr.rel));
      };
      const load = async () => {
        const r = await run(() => api.getRepoMap());
        if (!r || !$('rmBox')) return;
        data = r;
        draw();
      };
      // 作り終わった・失敗したら読み直す（編集中は読み直さない）
      repoMapDialogRedraw = (m) => {
        if (!$('rmBox')) return void (repoMapDialogRedraw = null);
        if (!editing && m && repoMapKey(m) !== shownKey) load();
      };
      $('rmClose').onclick = closeModal;
      load();
    },
  );
}

function openWorktreeCleanup() {
  openModal(
    `<h2>${tr('worktree の片付け')}</h2>
     <p class="muted small">${tr('開いているリポジトリとタスクのある worktree を、大きさ（node_modules を含む）と一緒に出します。消すときは、未コミットの変更をブランチにコミットしてから worktree を消し、ブランチは残します。レビュー中のまま放置したタスクは完了にします。')}</p>
     <div class="row sm-tools wc-tools">
       <label class="small">${tr('放置とみなす日数')} <input type="number" id="wcDays" class="wc-days" min="1" max="365" value="7" /></label>
       <button class="btn small ghost" id="wcPickAll" type="button">${tr('完了・放置・タスクなしを選ぶ')}</button>
       <button class="btn small ghost" id="wcPickNone" type="button">${tr('選ぶのをやめる')}</button>
       <button class="btn small ghost" id="wcReload" type="button">${tr('数え直す')}</button>
     </div>
     <div id="wcSummary" class="muted small wc-summary"></div>
     <div id="wcList" class="sm-list muted small">${tr('worktree の大きさを数えています…（node_modules が大きいと少しかかります）')}</div>
     <div class="modal-actions"><span id="wcCount" class="muted small sm-count"></span><button class="btn ghost" id="wcClose">${tr('閉じる')}</button><button class="btn danger" id="wcDelete" disabled>${tr('選んだ worktree を消す')}</button></div>`,
    async () => {
      let data = null;
      const picked = new Set();
      const items = () => (data ? data.repos.flatMap((r) => r.items) : []);
      const cleanable = (x) => x.kind !== 'active';
      const updateCount = () => {
        const sel = items().filter((x) => picked.has(x.path));
        const bytes = sel.reduce((n, x) => n + x.bytes, 0);
        $('wcCount').textContent = sel.length ? tr('{n} 件を選択中（{size} 空きます）', { n: sel.length, size: fmtDiskSize(bytes) }) : '';
        $('wcDelete').disabled = !sel.length;
      };
      const rowHtml = (x) => {
        const off = !cleanable(x);
        const name = x.title || x.branch || x.path.split(/[\\/]/).pop();
        const meta = [
          x.branch ? x.branch : x.detached ? tr('（ブランチなし）') : '',
          x.lastActive ? tr('最後の動き: {time}', { time: fmtTime(x.lastActive) }) : '',
          x.missing ? tr('フォルダはもうありません') : '',
          x.dirty ? tr('未コミットの変更あり') : '',
        ].filter(Boolean);
        const size = x.missing ? '' : `<span class="wc-size" title="${esc(x.path)}"><b>${esc(fmtDiskSize(x.bytes))}</b>${x.nodeModules ? `<span class="muted"> ${tr('（node_modules {size}）', { size: esc(fmtDiskSize(x.nodeModules)) })}</span>` : ''}</span>`;
        return `<label class="sm-row ${off ? 'disabled' : ''}"><input type="checkbox" class="wcPick" value="${esc(x.path)}" ${off ? 'disabled' : ''} ${picked.has(x.path) ? 'checked' : ''} />
          <span class="sm-main"><span class="sm-title"><span class="pill wc-kind wc-${esc(x.kind)}">${esc(WT_KIND_LABEL[x.kind] ? WT_KIND_LABEL[x.kind]() : x.kind)}</span> ${esc(String(name).slice(0, 100))}</span>
          <span class="sm-meta muted small">${esc(meta.join(' · '))}</span></span>${size}</label>`;
      };
      const render = () => {
        const box = $('wcList');
        if (!box || !data) return;
        const all = items();
        const free = all.filter(cleanable);
        $('wcSummary').textContent = tr('worktree {n} 件・合計 {size}（うち node_modules {nm}）。片付けられるもの {m} 件・{free}', {
          n: all.length,
          size: fmtDiskSize(data.bytes),
          nm: fmtDiskSize(data.nodeModules),
          m: free.length,
          free: fmtDiskSize(free.reduce((n, x) => n + x.bytes, 0)),
        });
        if (!all.length) {
          box.innerHTML = `<p class="muted small">${tr('（worktree はありません）')}</p>`;
          updateCount();
          return;
        }
        box.innerHTML = data.repos
          .filter((r) => r.items.length)
          .map((r) => `<div class="wc-repo"><b>${esc(r.repoPath)}</b> <span class="muted">${esc(fmtDiskSize(r.bytes))}</span></div>${r.items.map(rowHtml).join('')}`)
          .join('');
        box.querySelectorAll('.wcPick').forEach((cb) => {
          cb.onchange = () => {
            if (cb.checked) picked.add(cb.value);
            else picked.delete(cb.value);
            updateCount();
          };
        });
        updateCount();
      };
      const days = () => Math.max(1, Math.min(365, parseInt($('wcDays').value, 10) || 7));
      const load = async () => {
        $('wcList').innerHTML = `<p class="muted small">${tr('worktree の大きさを数えています…（node_modules が大きいと少しかかります）')}</p>`;
        const r = await run(() => api.worktreeUsage({ staleDays: days() }));
        if (!r || !$('wcList')) return;
        data = r;
        for (const p of [...picked]) if (!items().some((x) => x.path === p && cleanable(x))) picked.delete(p);
        render();
      };
      $('wcClose').onclick = closeModal;
      $('wcReload').onclick = load;
      $('wcDays').onchange = load;
      $('wcPickAll').onclick = () => {
        // アプリの外の worktree（自分で作ったものなど）は、まとめては選ばない
        for (const x of items()) if (['done', 'stale', 'orphan'].includes(x.kind)) picked.add(x.path);
        render();
      };
      $('wcPickNone').onclick = () => {
        picked.clear();
        render();
      };
      $('wcDelete').onclick = async () => {
        const sel = items().filter((x) => picked.has(x.path));
        const stale = sel.filter((x) => x.kind === 'stale').length;
        const dirty = sel.filter((x) => x.dirty).length;
        const lines = [tr('選んだ {n} 件の worktree を消しますか？（{size} 空きます）', { n: sel.length, size: fmtDiskSize(sel.reduce((n, x) => n + x.bytes, 0)) }), tr('ブランチは残すので、コミット済みの作業は失われません。node_modules などコミットしていないファイルは消えます。')];
        if (dirty) lines.push(tr('{n} 件は未コミットの変更があるので、ブランチにコミットしてから消します。', { n: dirty }));
        if (stale) lines.push(tr('放置の {n} 件のタスクは完了にします（あとからレビューへは戻せません）。', { n: stale }));
        if (!confirm(lines.join('\n'))) return;
        const r = await runBusy(tr('worktree を消しています…'), () => api.cleanupWorktrees(sel.map((x) => x.path), { staleDays: days() }));
        if (!r) return;
        const freed = sel.filter((x) => r.removed.includes(x.path)).reduce((n, x) => n + x.bytes, 0);
        picked.clear();
        if (r.skipped.length) toast(tr('{n} 件の worktree を消しました（{size} 空きました）。消せなかったもの {m} 件:\n{reasons}', { n: r.removed.length, size: fmtDiskSize(freed), m: r.skipped.length, reasons: r.skipped.map((s) => `${s.path.split(/[\\/]/).pop()}: ${s.reason}`).join('\n') }));
        else toast(tr('{n} 件の worktree を消しました（{size} 空きました）', { n: r.removed.length, size: fmtDiskSize(freed) }), 'ok');
        await load();
      };
      await load();
    },
  );
}

// ---------------- Issue から作る ----------------

// Issue 番号からカードを作る（上部の枠と、詳細ダイアログの両方から使う）
async function createFromIssues(numbers, extra, autoStart, session, skill, agent, model) {
  const r = await runBusy(tr('Issue を読み込んでタスクを作成しています…'), () => api.createFromIssues({ numbers, extra, autoStart, session, skill, agent, model, cycleIds: CycleView.newTaskIds() }));
  if (!r) return false;
  // 似たタスク（完了済み・作業中）があれば、二重の作業にならないよう、作ったことと一緒に知らせる
  const similar = r.similar || [];
  if (r.errors.length || similar.length) toast([...r.errors, ...similar].join('\n'));
  else toast(tr('{n} 件のタスクを Issue から作りました', { n: r.ids.length }), 'ok');
  await refreshBoardFor(r.ids);
  if (r.ids.length === 1) select(r.ids[0]);
  return true;
}

// Issue から作成するダイアログ（Issue 番号・会話・追加の指示・gh の準備）
function openIssueModal(prefill = '') {
  if (!state.board.settings.repoPath) return chooseRepo();
  const tracker = projectIssueProvider();
  const isGithub = tracker.id === GITHUB_PROVIDER.id;
  openModal(
    `<h2>${tr('新しいタスク')}</h2>
     ${taskModeTabsHtml('issue')}
     <label class="field"><span>${isGithub ? tr('Issue 番号（複数ならカンマかスペースで区切る。1つの Issue が1枚のカードになり、並列で動きます）') : tr('Issue の番号または URL（複数ならカンマかスペースで区切る。1つの Issue が1枚のカードになり、並列で動きます）')}</span>
       <input id="nNumbers" placeholder="${esc(tracker.refPlaceholder ? tr(tracker.refPlaceholder) : '')}" ${isGithub ? 'inputmode="numeric"' : ''} value="${esc(prefill)}" /></label>
     <p class="muted small" id="nRepoInfo">${tr('リポジトリを確認しています…')}</p>
     ${isGithub ? `<div id="ghPanel" class="gh-panel">${tr('gh（GitHub CLI）を確認しています…')}</div>` : ''}
     ${agentFieldHtml('n')}
     ${modelFieldHtml('n')}
     ${sessionFieldHtml('n')}
     <div class="field"><span>${tr('追加の指示（任意・すべての Issue に付けます）')}</span><div id="nSkill" class="skill-slot"></div><textarea id="nExtra" rows="4" placeholder="${esc(tr('例: 変更したらテストを追加して npm test で確認して'))}"></textarea></div>
     <label class="check"><input type="checkbox" id="nStart" checked />${tr(' 作成したらすぐに開始する')}</label>
     <div class="modal-actions"><button class="btn ghost" id="nCancel">${tr('キャンセル')}</button><button class="btn primary" id="nOk">${tr('Issue からタスクを作成')}</button></div>`,
    () => {
      bindTaskModeTabs();
      $('nNumbers').focus();
      if (isGithub) {
        api.repoGithub().then(
          (g) => {
            const el = $('nRepoInfo');
            if (!el) return;
            if (!g || !g.slug) el.textContent = tr('このリポジトリの origin が GitHub ではないため、Issue を読み込めません。');
            else el.textContent = tr('{owner}/{repo} の Issue を読み込みます。', { owner: g.slug.owner, repo: g.slug.repo });
          },
          () => {},
        );
        refreshGh();
      } else {
        api.trackers().then(
          (list) => {
            const el = $('nRepoInfo');
            if (!el) return;
            const t = list.find((x) => x.id === tracker.id);
            el.textContent = t && t.configured ? tr('{label} の Issue を読み込みます。', { label: tracker.label }) : tr('{label} に接続していません。設定の「連携」で接続してください。', { label: tracker.label });
          },
          () => {},
        );
      }
      fillSessionField('n');
      bindAgentField('n', (v) => {
        toggleSessionField('n', firstAgentOf(v));
        updateModelField('n', v);
      });
      let skill = state.board.settings.defaultSkill || null;
      const drawSkill = () => renderSkillSlot('nSkill', skill, (v) => ((skill = v), drawSkill()), { agent: () => skillAgentOf($('nAgent').value) });
      drawSkill();
      $('nAgent').addEventListener('change', drawSkill);
      const submit = async () => {
        $('nOk').disabled = true;
        $('nOk').textContent = tr('Issue を読み込んでいます…');
        const ok = await createFromIssues($('nNumbers').value, $('nExtra').value, $('nStart').checked, readSessionField('n'), skillsOnFor(skillAgentOf($('nAgent').value)) ? skill : null, $('nAgent').value, readModelField('n', $('nAgent').value));
        if (ok) return closeModal();
        $('nOk').disabled = false;
        $('nOk').textContent = tr('Issue からタスクを作成');
      };
      $('nOk').onclick = submit;
      $('nCancel').onclick = closeModal;
      $('nNumbers').addEventListener('keydown', (e) => e.key === 'Enter' && submit());
      $('nExtra').addEventListener('keydown', (e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && submit());
    },
  );
}

// マージ先を選ぶダイアログ
async function openMerge(c) {
  const info = (await run(() => api.repoInfo())) || { branches: [], current: '' };
  const others = info.branches.filter((b) => b !== c.branch);
  const normal = others.filter((b) => !b.startsWith('agent/'));
  const agentBranches = others.filter((b) => b.startsWith('agent/'));
  const def = c.lastMergeTarget && others.includes(c.lastMergeTarget) ? c.lastMergeTarget : c.baseBranch;
  const opt = (b) => `<option value="${esc(b)}" ${b === def ? 'selected' : ''}>${esc(b)}${b === c.baseBranch ? tr('（ベース）') : ''}${b === info.current ? tr('（チェックアウト中）') : ''}</option>`;
  openModal(
    `<h2>${tr('マージ')}</h2>
     <p class="muted">${tr('「{title}」のブランチ <code>{branch}</code> を、選んだブランチにマージします（--no-ff）。', { title: esc(c.title), branch: esc(c.branch) })}</p>
     <label class="field"><span>${tr('マージ先のブランチ')}</span>
       <select id="mTarget">
         ${normal.map(opt).join('')}
         ${agentBranches.length ? `<optgroup label="${esc(tr('ほかのタスクのブランチ'))}">${agentBranches.map(opt).join('')}</optgroup>` : ''}
         <option value="__new__">${tr('＋ 新しいブランチを作ってマージ…')}</option>
       </select></label>
     <label class="field hidden" id="mNewWrap"><span>${tr('新しいブランチの名前（{base} から作ります）', { base: esc(c.baseBranch) })}</span><input id="mNew" placeholder="${esc(tr('例: feature/login-improvements'))}" /></label>
     <label class="check"><input type="checkbox" id="mPush" ${info.hasOrigin && state.board.settings.pushAfterMerge !== false ? 'checked' : ''} ${info.hasOrigin ? '' : 'disabled'} />${tr(' マージしたあと origin に push する（')}<code id="mPushTarget">origin/…</code>${tr(' にも反映）')}</label>
     ${info.hasOrigin ? '' : `<p class="muted small">${tr('このリポジトリには origin がないので、ローカルのブランチにだけマージします。')}</p>`}
     <label class="check"><input type="checkbox" id="mKeep" />${tr(' マージ後もタスクを続ける（worktree とブランチを残す）')}</label>
     ${adrChoiceHtml(c, 'm')}
     <p class="muted small" id="mHint"></p>
     <div class="modal-actions"><button class="btn ghost" id="mCancel">${tr('キャンセル')}</button><button class="btn" id="mQueue" title="${esc(tr('順番が来たら、マージ先に追いつく → テスト（セットアップ・実行のスクリプト）→ マージ を自動で進めます'))}">${tr('マージキューに入れる')}</button><button class="btn primary" id="mOk">${tr('マージ')}</button></div>`,
    () => {
      const update = () => {
        const isNew = $('mTarget').value === '__new__';
        $('mNewWrap').classList.toggle('hidden', !isNew);
        const t = isNew ? $('mNew').value.trim() || tr('（新しいブランチ）') : $('mTarget').value;
        $('mPushTarget').textContent = `origin/${t}`;
        const pushText = $('mPush').checked ? tr('origin の最新を取り込んでからローカルの {target} にマージし、origin/{target} に push します。', { target: t }) : tr('ローカルの {target} にだけマージします（origin には push しません）。', { target: t });
        $('mHint').textContent = pushText + ($('mKeep').checked
          ? tr('マージしたあとも、このタスクはレビュー列に残ります。')
          : tr('マージしたあと、worktree とブランチ {branch} を削除して「完了」にします。', { branch: c.branch }));
        $('mQueue').disabled = isNew;
        $('mQueue').title = isNew ? tr('新しいブランチへのマージは、キューに入れられません') : tr('順番が来たら、マージ先に追いつく → テスト（セットアップ・実行のスクリプト）→ マージ を自動で進めます');
        if (isNew) $('mNew').focus();
      };
      $('mTarget').onchange = update;
      $('mKeep').onchange = update;
      $('mPush').onchange = update;
      $('mNew').oninput = update;
      update();
      $('mCancel').onclick = closeModal;
      $('mQueue').onclick = async () => {
        if ($('mTarget').value === '__new__') return;
        const target = $('mTarget').value;
        $('mQueue').disabled = true;
        // ADR の下書きは、キューに入れる前に承認（コミット）か「残さない」を済ませる
        const adr = readAdrChoice(c, 'm');
        if (adr && !(await run(() => api.settleAdr(c.id, adr)))) {
          $('mQueue').disabled = false;
          return;
        }
        const res = await run(() => api.queueMerge(c.id, { target, keep: $('mKeep').checked, push: $('mPush').checked }));
        if (!res) {
          $('mQueue').disabled = false;
          return;
        }
        closeModal();
        toast(tr('マージキューに入れました（{n} 番目）', { n: res.position }), 'ok');
      };
      $('mOk').onclick = async () => {
        const isNew = $('mTarget').value === '__new__';
        const target = isNew ? $('mNew').value.trim() : $('mTarget').value;
        if (!target) return toast(tr('ブランチ名を入力してください'));
        $('mOk').disabled = true;
        const push = $('mPush').checked;
        $('mOk').textContent = push ? tr('マージして push しています…') : tr('マージしています…');
        const res = await runBusy(push ? tr('{target} にマージして push しています…', { target }) : tr('{target} にマージしています…', { target }), () => api.merge(c.id, { target, createNew: isNew, keep: $('mKeep').checked, push, adr: readAdrChoice(c, 'm') }));
        $('mOk').textContent = tr('マージ');
        if (res && res.conflict) {
          closeModal();
          toast(tr('{target} とコンフリクトしたので、マージを中止しました。詳細画面から解消できます', { target }));
          return;
        }
        if (res) toast(push ? tr('{target} にマージして origin/{target} に push しました', { target }) : tr('{target} にマージしました', { target }), 'ok');
        const ok = !!res;
        $('mOk').disabled = false;
        if (ok) closeModal();
      };
    },
  );
}

// PR を作るダイアログ（設定で「PR を作成」を選んでいるとき）
async function openPr(c) {
  const info = (await run(() => api.repoInfo())) || { branches: [], current: '' };
  const others = info.branches.filter((b) => b !== c.branch);
  const normal = others.filter((b) => !b.startsWith('agent/'));
  const agentBranches = others.filter((b) => b.startsWith('agent/'));
  const def = c.prBase && others.includes(c.prBase) ? c.prBase : c.baseBranch;
  const opt = (b) => `<option value="${esc(b)}" ${b === def ? 'selected' : ''}>${esc(b)}${b === c.baseBranch ? tr('（ベース）') : ''}</option>`;
  const title = c.issue ? IssueRef.stripKey(c.title, c.issue) : c.title;
  const body = [c.issue ? `${IssueRef.linkLine(c.issue)}\n` : '', c.lastMessage ? `${c.lastMessage}\n` : '', tr('---\nWorktree Kanban のタスクから作成しました。')].join('\n').trim();
  const updating = !!c.prUrl;
  openModal(
    `<h2>${updating ? prTr(c, tr('PR を更新')) : prTr(c, tr('PR を作成'))}</h2>
     <p class="muted">${updating ? prTr(c, tr('「{title}」のブランチ {branch} を origin に push して、開いている PR（{url}）を更新します。'), { title: esc(c.title), branch: esc(c.branch), url: esc(c.prUrl) }) : reviewHostOfCard(c) === 'gitlab' ? tr('「{title}」のブランチ {branch} を origin に push して、GitLab に MR を作ります。', { title: esc(c.title), branch: esc(c.branch) }) : tr('「{title}」のブランチ {branch} を origin に push して、GitHub にプルリクエストを作ります（gh を使います）。', { title: esc(c.title), branch: esc(c.branch) })}</p>
     <label class="field"><span>${prTr(c, tr('PR のマージ先（base）'))}</span>
       <select id="pBase" ${updating ? 'disabled' : ''}>
         ${normal.map(opt).join('')}
         ${agentBranches.length ? `<optgroup label="${esc(tr('ほかのタスクのブランチ'))}">${agentBranches.map(opt).join('')}</optgroup>` : ''}
       </select></label>
     ${updating ? '' : `<label class="field"><span>${tr('タイトル')}</span><input id="pTitle" value="${esc(title)}" /></label>
     <label class="field"><span>${tr('本文')}</span><textarea id="pBody" rows="10">${esc(body)}</textarea></label>
     <p class="muted small pr-draft"><span id="pDraftNote"></span> <button class="btn small ghost" type="button" id="pRedraft" hidden>${tr('書き直してもらう')}</button></p>`}
     ${adrChoiceHtml(c, 'p')}
     <label class="check"><input type="checkbox" id="pKeep" checked />${prTr(c, tr(' PR を作ったあともタスクを続ける（worktree とブランチを残す）'))}</label>
     <p class="muted small" id="pHint"></p>
     <div class="modal-actions"><button class="btn ghost" id="pCancel">${tr('キャンセル')}</button><button class="btn primary" id="pOk">${updating ? tr('push して更新') : prTr(c, tr('PR を作成'))}</button></div>`,
    () => {
      const update = () => {
        $('pHint').textContent = $('pKeep').checked
          ? prTr(c, tr('レビューで直しが入ったら、追加指示を送ってからもう一度このボタンを押すと PR に反映されます。'))
          : prTr(c, tr('PR を作ったあと、ローカルの worktree とブランチ {branch} を削除して「完了」にします（origin のブランチと PR は残ります）。'), { branch: c.branch });
      };
      $('pKeep').onchange = update;
      update();
      // PR テンプレート・ドキュメントのルールがあれば、それに従った文面をエージェントに書いてもらって入れる
      const draft = async () => {
        const note = $('pDraftNote');
        if (!note) return;
        const fieldsEl = [$('pTitle'), $('pBody')];
        const busy = (on) => {
          for (const el of fieldsEl) el.readOnly = on;
          $('pOk').disabled = on;
          $('pRedraft').hidden = true;
        };
        note.textContent = prTr(c, tr('PR のテンプレートとリポジトリのドキュメントのルールを確かめています…'));
        busy(true);
        let r = null;
        try {
          r = await api.prDraft(c.id, { base: $('pBase').value });
        } catch (err) {
          if ($('pDraftNote') !== note) return;
          busy(false);
          note.textContent = err.message;
          return;
        }
        // 待っているあいだにダイアログを閉じた
        if ($('pDraftNote') !== note) return;
        busy(false);
        const sources = [r.template, ...(r.docs || [])].filter(Boolean);
        if (r.ai) {
          $('pTitle').value = r.title;
          $('pBody').value = r.body;
          note.textContent = tr('{files} に従って書きました。必要なら直してください。', { files: sources.join(', ') });
        } else if (!sources.length) {
          note.textContent = prTr(c, tr('PR のテンプレートも、PR のルールを書いたドキュメントも見つからなかったので、既定の文面にしました。'));
        } else {
          note.textContent = prTr(c, tr('PR の文面を書いてもらえなかったので、既定の文面にしました: {message}'), { message: r.error || '' });
        }
        $('pRedraft').hidden = !sources.length;
      };
      if (!updating) {
        $('pRedraft').onclick = draft;
        draft();
      }
      $('pCancel').onclick = closeModal;
      $('pOk').onclick = async () => {
        $('pOk').disabled = true;
        const r = await runBusy(updating ? prTr(c, tr('push して PR を更新しています…')) : prTr(c, tr('push して PR を作成しています…')), () =>
          api.createPr(c.id, {
            base: $('pBase').value,
            title: $('pTitle') ? $('pTitle').value : '',
            body: $('pBody') ? $('pBody').value : '',
            keep: $('pKeep').checked,
            adr: readAdrChoice(c, 'p'),
          }),
        );
        $('pOk').disabled = false;
        if (r) {
          closeModal();
          toast(r.created ? prTr(c, tr('PR を作成しました')) : prTr(c, tr('PR を更新しました')), 'ok');
          api.openExternal(r.url).catch(() => {});
        }
      };
    },
  );
}

// 設定の「使うエージェント」の1つ分。チェックを付けたときだけ、コマンド・モデルなどの欄を出す
// OpenCode / Copilot CLI / Amp / Pi / Droid の設定の欄: [ID, 既定のコマンド, モデルの例]
const EXTRA_AGENT_CFG = [
  ['opencode', 'opencode', 'anthropic/claude-sonnet-4-5'],
  ['copilot', 'copilot', 'gpt-5'],
  ['amp', 'amp', 'high'],
  ['pi', 'pi', 'claude-sonnet-4-5'],
  ['droid', 'droid', 'claude-sonnet-4-5-20250929'],
];
function agentConfigHtml(a, s, body) {
  const on = enabledAgents(s).includes(a);
  return `<div class="agent-cfg ${on ? 'on' : ''}" data-agent="${a}">
    <label class="check agent-cfg-head"><input type="checkbox" class="sUse" value="${a}" ${on ? 'checked' : ''} /> ${agentIcon(a)}${tr('<b>{v1}</b> を使う', { v1: esc(agentLabel(a)) })}</label>
    <div class="agent-cfg-body" ${on ? '' : 'hidden'}>${body}
      <label class="check"><input type="checkbox" class="sSkillOn" value="${a}" ${skillsOnFor(a, s) ? 'checked' : ''} /> ${tr('タスク・会話でスキルを選べるようにする')}</label>
      <small class="muted">${a === 'claude' ? tr('Claude Code には「/スキル名」で渡します。') : tr('SKILL.md の場所を添えて、読んで手順に従うように渡します（Claude Code 用のスキルも使えます）。')}${tr('スキルを探す場所: ')}${skillDirsHint(a === 'claude' ? null : a)}</small>
    </div></div>`;
}

// ---------------- RC設定（遠隔操作） ----------------

// RC設定で最後に選んだ側（host / client）。ホストとクライアントは排他なので、選んだ側の設定だけを出す
const RC_ROLE_KEY = 'rcRole';

function openRemoteSettings() {
  openModal(
    `<h2>${tr('RC設定（遠隔操作）')}</h2>
     <small class="muted s-note">${tr('作業する PC（ホスト。Mac でも Windows でも）のボードを、別の PC（クライアント）から操作できます。この PC の役割をホストかクライアントのどちらかに選んでください。ホストは 127.0.0.1 だけで待ち受けるので、SSH のポート転送を通してつなぎます（手順は README の「遠隔操作」）。')}</small>
     <div class="remote-box" id="rcBox">${tr('遠隔の状態を読み込み中…')}</div>
     <div class="modal-actions"><button class="btn primary" id="rcClose">${tr('閉じる')}</button></div>`,
    () => {
      // 操作側の SSH の鍵。作るのはこのアプリ、公開鍵をホストに登録するのはユーザー
      const copyBtn = (id, label = tr('コピー')) => `<button class="btn small" type="button" data-copy="${id}">${label}</button>`;
      const drawKey = async (st) => {
        const kb = $('rKeyBox');
        if (!kb) return;
        if (!st) {
          try {
            st = await api.remoteKeyStatus({ keyPath: $('rSshKey')?.value || '' });
          } catch (err) {
            kb.innerHTML = `<div class="warn">${esc(err.message)}</div>`;
            return;
          }
        }
        if (!$('rKeyBox')) return;
        if (!st.exists) {
          kb.innerHTML = `<div>${tr('<strong>① SSH の鍵を作る</strong>')}</div>
            <small class="muted">${tr('{v1} にまだ鍵がありません。このアプリで ssh-keygen を動かして、パスフレーズなしの ed25519 の鍵を作ります（アプリからはパスフレーズを入力できないため）。', { v1: (esc(st.path)) })}</small>
            <div class="row"><button class="btn small primary" type="button" id="rGenKey">${tr('鍵を作る')}</button></div>`;
          $('rGenKey').onclick = async () => {
            const r = await runBusy(tr('SSH の鍵を作っています…'), () => api.remoteGenKey({ keyPath: $('rSshKey').value, sshPath: $('rSshPath').value }));
            if (!r) return;
            if ($('rSshKey')) $('rSshKey').value = r.path;
            toast(r.created ? tr('鍵を作りました。公開鍵のファイルをホストに渡して登録してください') : tr('すでにある鍵を使います'), 'ok');
            drawKey(r);
          };
          return;
        }
        if (!st.publicKey) {
          kb.innerHTML = `<div class="warn">${tr('鍵 {v1} はありますが、公開鍵（{v2}）が読めません。ターミナルで <code>ssh-keygen -y -f "{v3}" &gt; "{v4}"</code> を実行して作り直してください。', { v1: (esc(st.path)), v2: (esc(st.pubPath)), v3: (esc(st.path)), v4: (esc(st.pubPath)) })}</div>`;
          return;
        }
        const cmd = st.commands || {};
        const user = $('rSshUser')?.value.trim() || tr('<ユーザー名>');
        const host = $('rSshHost')?.value.trim() || tr('<ホストの IP>');
        kb.innerHTML = `<div>${tr('<strong>① SSH の鍵</strong>: {v1}（できています）', { v1: (esc(st.path)) })}</div>
          <div class="remote-key-row"><div class="remote-ssh" id="rPubKey">${esc(st.publicKey)}</div>${copyBtn('rPubKey', tr('公開鍵をコピー'))}</div>
          <div>${tr('<strong>② 公開鍵をホストに渡す</strong>（ここはご自身で行ってください）')}</div>
          <small class="muted">${tr('公開鍵のファイル <b>{v1}</b> を、USB・共有フォルダ・メールなどでホストの PC の好きな場所に置き、ホストの Worktree Kanban の「RC設定」→「操作側の公開鍵を登録する」で選んで登録します。秘密鍵（{v2}）は渡さないでください。アプリを使わずに登録するなら、ホストの OS に合ったコマンドをホストで実行します:', { v1: (esc(st.pubPath)), v2: (esc(st.path)) })}</small>
          <div><small>${tr('ホストが Mac（ターミナルで）')}</small></div>
          <div class="remote-key-row"><div class="remote-ssh" id="rCmdMac">${esc(cmd.mac || '')}</div>${copyBtn('rCmdMac')}</div>
          <div><small>${tr('ホストが Windows で、ユーザーが管理者（ふつうの個人の PC。PowerShell を「管理者として実行」で）')}</small></div>
          <div class="remote-key-row"><div class="remote-ssh" id="rCmdWinAdmin">${esc(cmd.winAdmin || '')}</div>${copyBtn('rCmdWinAdmin')}</div>
          <div><small>${tr('ホストが Windows で、ユーザーが管理者ではない（PowerShell で）')}</small></div>
          <div class="remote-key-row"><div class="remote-ssh" id="rCmdWinUser">${esc(cmd.winUser || '')}</div>${copyBtn('rCmdWinUser')}</div>
          <div>${tr('<strong>③ パスワードなしで入れるか確かめる</strong>（この PC のターミナルで。初回は yes と答えます）')}</div>
          <div class="remote-key-row"><div class="remote-ssh" id="rCmdCheck">${esc(`ssh -i "${st.path}" ${user}@${host} exit`)}</div>${copyBtn('rCmdCheck')}</div>`;
        kb.querySelectorAll('[data-copy]').forEach((b) => {
          b.onclick = () => navigator.clipboard.writeText($(b.dataset.copy).textContent).then(() => toast(tr('コピーしました'), 'ok'), () => toast(tr('コピーできませんでした')));
        });
      };
      const drawRemote = async () => {
        const box = $('rcBox');
        if (!box) return;
        let rs;
        try {
          rs = await api.remoteStatus();
        } catch (err) {
          box.innerHTML = `<div class="warn">${esc(err.message)}</div>`;
          return;
        }
        // このマシンをホストにするときの接続先（操作側に入れてもらう値）と SSH サーバーの状態
        // ホストとクライアントは排他。動いている側があればそちらに固定し、なければ前回選んだ側（初回は接続履歴があればクライアント）
        const hostActive = !!rs.host.listening;
        const clientActive = !!(rs.client.connected || rs.client.reconnecting);
        const savedRole = localStorage.getItem(RC_ROLE_KEY);
        const role = hostActive
          ? 'host'
          : clientActive
            ? 'client'
            : savedRole === 'host' || savedRole === 'client'
              ? savedRole
              : (rs.client.history || []).length || rs.client.canResume
                ? 'client'
                : 'host';
        let hi = null;
        if (role === 'host') {
          try {
            hi = await api.remoteHostInfo();
          } catch {
            hi = null;
          }
        }
        const sshServerHowto = hi?.platform === 'win32'
          ? tr('「設定 → システム → オプション機能」で「OpenSSH サーバー」を追加し、管理者の PowerShell で <code>Start-Service sshd; Set-Service sshd -StartupType Automatic</code> を実行してください')
          : hi?.platform === 'darwin'
            ? tr('「システム設定 → 一般 → 共有 → リモートログイン」をオンにしてください')
            : tr('SSH サーバー（sshd）を起動してください');
        const hostInfoBlock = hi
          ? `<div class="remote-ssh">${tr('操作側の「SSH の接続先」: {v1}\n    ユーザー名: {v2}\n    SSH サーバー（ポート {v3}）: {v4}', { v1: (hi.tailscaleIps.length ? esc(hi.tailscaleIps.join(' / ')) : `${tr('{v1}（Tailscale の IP が見つかりません。Tailscale が接続中か確かめてください）', { v1: (esc(hi.hostname)) })}`), v2: (esc(hi.user || '?')), v3: (esc(hi.sshPort)), v4: (hi.sshServer ? tr('動いています') : tr('動いていません')) })}</div>
             ${hi.sshServer ? '' : `<div class="warn">${tr('このマシンの SSH サーバーが動いていないので、操作側からつなげません。{v1}', { v1: (sshServerHowto) })}</div>`}
             <div class="remote-key" id="rHostKeyBox">
               <div>${tr('<strong>操作側の公開鍵を登録する</strong>')}</div>
               <small class="muted">${tr('操作側の RC設定で作った公開鍵（agent-kanban_ed25519.pub）を、USB・共有フォルダ・メールなどでこの PC の好きな場所に置き、ここで選んで「登録する」を押すと、SSH で入れるように設定します（{v1} に足します）。', { v1: (hi.platform === 'win32' ? tr('管理者のユーザーは C:\\ProgramData\\ssh\\administrators_authorized_keys、それ以外は ~/.ssh/authorized_keys') : '~/.ssh/authorized_keys') })}</small>
               <div class="remote-key-row"><div class="remote-ssh" id="rHostPubPath">${tr('（まだ選んでいません）')}</div><button class="btn small" type="button" id="rPickPub">${tr('ファイルを選択…')}</button></div>
               <div id="rHostPubInfo"></div>
               <div class="row"><button class="btn small primary" type="button" id="rInstallPub" disabled>${tr('登録する')}</button></div>
             </div>`
          : '';
        const port = rs.host.port || 17831;
        const ssh = `ssh -L ${port}:127.0.0.1:${port} <user>@<host>`;
        const hostBlock = rs.host.listening
          ? `<div>${tr('<strong>ホストとして待ち受け中</strong>（ポート {v1}・接続 {v2}・ペア済み {v3}）', { v1: (esc(port)), v2: (rs.host.clients || 0), v3: (rs.host.pairedCount || 0) })}</div>
             <div>${tr('ペアリングコード: <span class="pair-code">{v1}</span>', { v1: (rs.host.pairCode ? esc(rs.host.pairCode) : tr('（期限切れ・再発行してください）')) })}</div>
             <div class="row">
               <button class="btn small" type="button" id="rRefreshPair">${tr('コードを再発行')}</button>
               <button class="btn small" type="button" id="rClearPairs">${tr('ペアを破棄')}</button>
               <button class="btn small danger" type="button" id="rStopHost">${tr('ホストを停止')}</button>
             </div>
             <div><small class="muted">${tr('操作側の「クライアント」で「SSH 経由」を選び、下の接続先とユーザー名を入れて接続します。自分でトンネルを張るなら:')}</small><div class="remote-ssh">${esc(ssh)}</div></div>
             ${hostInfoBlock}`
          : `<div>${tr('<strong>ホスト（作業側）</strong>')}</div>
             <label class="field">${tr('<span>待ち受けポート</span>')}<input id="rHostPort" type="number" min="1024" max="65535" value="${esc(port)}" /></label>
             <button class="btn small primary" type="button" id="rStartHost">${tr('ホストを開始（ペアリングコードを出す）')}</button>
             <div><small class="muted">${tr('開始後、操作側の「クライアント」で「SSH 経由」を選び、下の接続先とユーザー名・コードで接続します（このマシンの SSH サーバーをオンにしておいてください）。自分でトンネルを張るなら:')}</small><div class="remote-ssh">${esc(ssh)}</div></div>
             ${hostInfoBlock}`;
        const c = rs.client;
        const viaSsh = c.mode !== 'direct';
        const targetText = viaSsh ? `${tr('SSH 経由 {v1}{v2}（ホストのポート {v3}）', { v1: (esc(c.sshUser ? `${c.sshUser}@` : '')), v2: (esc(c.sshHost)), v3: (esc(c.port)) })}` : `${esc(c.host)}:${esc(c.port)}`;
        const resumeBlock = c.reconnecting
          ? `<div class="remote-key"><div>${tr('<strong>前回の接続を再開しています…</strong>（{v1}/{v2} 回目） → {v3}', { v1: (esc(c.reconnecting.attempt)), v2: (esc(c.reconnecting.max)), v3: (targetText) })}</div>
               ${c.reconnecting.lastError ? `<small class="muted">${tr('前回の失敗: {v1}', { v1: (esc(c.reconnecting.lastError)) })}</small>` : ''}
               <div><button class="btn small" type="button" id="rCancelResume">${tr('再開をやめる')}</button></div></div>`
          : '';
        // これまでつないだ接続先のカード。押すと、その接続先と保存したトークンでつなぐ
        const history = c.history || [];
        const connTitle = (h) => (h.mode === 'direct' ? `${h.host}:${h.port}` : `${h.sshUser ? `${h.sshUser}@` : ''}${h.sshHost}`);
        const connSub = (h) => (h.mode === 'direct' ? `${tr('直接・{v1}:{v2}', { v1: (h.host), v2: (h.port) })}` : `${tr('SSH 経由{v1}・ホストのポート {v2}', { v1: (h.sshPort && h.sshPort !== 22 ? `${tr('（ポート {v1}）', { v1: (h.sshPort) })}` : ''), v2: (h.port) })}`);
        const historyBlock = history.length
          ? `<div class="remote-key"><div>${tr('<strong>これまでの接続</strong>（カードを押すと、保存したトークンでつなぎます）')}</div>
               ${c.resumeError ? `<div class="warn">${tr('つながりませんでした: {v1}', { v1: (esc(c.resumeError)) })}</div>` : ''}
               <div class="rc-conn-list">${history
                 .map((h) => {
                   const last = h.id === c.currentId;
                   return `<div class="rc-conn-card${last ? ' last' : ''}${h.hasToken ? '' : ' no-token'}">
                     <button class="rc-conn-main" type="button" data-conn="${esc(h.id)}" ${h.hasToken ? '' : 'disabled'} title="${h.hasToken ? tr('この接続先につなぐ') : tr('トークンがないので、6 桁のコードでペアリングし直してください')}">
                       <span class="rc-conn-title">${h.hasToken ? '↻ ' : ''}${esc(connTitle(h))}${last ? tr('<span class="rc-conn-badge">前回</span>') : ''}</span>
                       <span class="rc-conn-sub">${esc(connSub(h))}</span>
                       <span class="rc-conn-sub">${h.hasToken ? (h.lastConnectedAt ? `${tr('最後の接続: {v1}', { v1: (esc(timeAgo(h.lastConnectedAt))) })}` : tr('以前の版で接続')) : tr('コードでのペアリングが必要')}</span>
                     </button>
                     <button class="rc-conn-forget" type="button" data-forget="${esc(h.id)}" title="${tr('この接続を一覧から消す（トークンも忘れます）')}">×</button>
                   </div>`;
                 })
                 .join('')}</div>
               <small class="muted">${tr('新しい接続先につなぐときや、接続先を直すときは、下の欄を入れて接続します。')}</small></div>`
          : '';
        const legacyResume = !c.reconnecting && c.canResume && !history.some((h) => h.id === c.currentId)
            ? `<div class="remote-key"><div>${tr('<strong>前回の接続</strong> → {v1}', { v1: (targetText) })}</div>
                 ${c.resumeError ? `<div class="warn">${tr('つながりませんでした: {v1}', { v1: (esc(c.resumeError)) })}</div>` : ''}
                 <div><button class="btn small primary" type="button" id="rResume">${tr('↻ 前回の接続を再開')}</button></div>
                 <small class="muted">${tr('接続先を変えるときは、下の欄を直して「保存したトークンで接続」を押します。')}</small></div>`
            : '';
        const clientBlock = c.connected
          ? `<div>${tr('<strong>クライアントとして接続中</strong> → {v1}', { v1: (targetText) })}</div>
             <small class="muted">${tr('アプリを終了しても、次に起動したときにこの接続を自動で再開します（回線が切れたときも、つなぎ直します）。「切断」を押すと、次からは自動で再開しません。')}</small>
             <button class="btn small danger" type="button" id="rDisconnect">${tr('切断してローカルボードに戻る')}</button>`
          : `<div>${tr('<strong>クライアント（操作側）</strong>')}</div>
             ${resumeBlock}
             ${historyBlock}
             ${legacyResume}
             <label class="field">${tr('<span>接続方法</span>')}
               <select id="rClientMode">
                 <option value="ssh" ${viaSsh ? 'selected' : ''}>${tr('SSH 経由（アプリがトンネルを張る・おすすめ）')}</option>
                 <option value="direct" ${viaSsh ? '' : 'selected'}>${tr('直接（自分で張ったトンネルの 127.0.0.1 などへ）')}</option>
               </select>
             </label>
             <div id="rSshFields" ${viaSsh ? '' : 'hidden'}>
               <div class="row">
                 <label class="field">${tr('<span>SSH の接続先（Tailscale の IP・名前など）</span>')}<input id="rSshHost" placeholder="${tr('100.x.x.x / マシン名')}" value="${esc(c.sshHost || '')}" /></label>
                 <label class="field">${tr('<span>ユーザー名（ホストのログイン名）</span>')}<input id="rSshUser" placeholder="kazuya" value="${esc(c.sshUser || '')}" /></label>
                 <label class="field">${tr('<span>SSH ポート</span>')}<input id="rSshPort" type="number" min="1" max="65535" value="${esc(c.sshPort || 22)}" /></label>
               </div>
               <div class="row">
                 <label class="field">${tr('<span>鍵ファイル（空ならこのアプリで作る ~/.ssh/agent-kanban_ed25519）</span>')}<input id="rSshKey" placeholder="~/.ssh/agent-kanban_ed25519" value="${esc(c.sshKey || '')}" /></label>
                 <label class="field">${tr('<span>ssh コマンド</span>')}<input id="rSshPath" value="${esc(c.sshPath || 'ssh')}" /></label>
               </div>
               <small class="muted">${tr('SSH は鍵で入れる必要があります（パスワードは入力できません）。ホスト側で SSH サーバーをオンにしてください（Mac は「リモートログイン」、Windows は「OpenSSH サーバー」）。接続先とユーザー名は、ホストの Worktree Kanban のこの画面に出ています。')}</small>
               <div class="remote-key" id="rKeyBox">${tr('SSH の鍵を確かめています…')}</div>
             </div>
             <div class="row">
               <label class="field" id="rClientHostField" ${viaSsh ? 'hidden' : ''}>${tr('<span>接続先ホスト</span>')}<input id="rClientHost" value="${esc(c.host || '127.0.0.1')}" /></label>
               <label class="field">${tr('<span>ホストの待ち受けポート</span>')}<input id="rClientPort" type="number" min="1024" max="65535" value="${esc(c.port || 17831)}" /></label>
             </div>
             <label class="field">${tr('<span>ペアリングコード（初回のみ。トークンがあれば空で再接続）</span>')}<input id="rPairCode" placeholder="${tr('6桁')}" maxlength="8" /></label>
             <div class="row">
               <button class="btn small primary" type="button" id="rConnect">${c.hasToken ? tr('保存したトークンで接続') : tr('コードでペアリング')}</button>
               ${c.hasToken ? tr('<button class="btn small" type="button" id="rForgetToken">トークンを忘れる</button>') : ''}
             </div>
             <small class="muted" id="rDirectHint" ${viaSsh ? 'hidden' : ''}>${tr('直接のときは、先に <code>{v1}</code> を張り、接続先ホストは 127.0.0.1 のままにします（ホストは 127.0.0.1 でしか待ち受けないので、Tailscale の IP を直接入れてもつながりません）', { v1: (esc(ssh)) })}</small>`;
        const roleTab = (r, label, lockedBy) =>
          `<button class="mtab${role === r ? ' active' : ''}" type="button" data-rc-role="${r}" ${lockedBy ? `disabled title="${esc(lockedBy)}"` : ''}>${label}</button>`;
        const roleTabs = `<div class="mtabs rc-role-tabs">
            ${roleTab('host', tr('ホスト（作業側）'), clientActive ? tr('クライアントとして接続中は選べません。先に切断してください') : '')}
            ${roleTab('client', tr('クライアント（操作側）'), hostActive ? tr('ホストとして待ち受け中は選べません。先にホストを停止してください') : '')}
          </div>`;
        const lockNote = hostActive
          ? tr('<small class="muted">ホストとして待ち受け中なので、クライアントには切り替えられません（ホストを停止すると選べます）。</small>')
          : clientActive
            ? tr('<small class="muted">クライアントとして接続中なので、ホストには切り替えられません（切断すると選べます）。</small>')
            : '';
        box.innerHTML = `${roleTabs}${lockNote}${role === 'host' ? hostBlock : clientBlock}`;
        box.querySelectorAll('[data-rc-role]').forEach((b) => {
          b.onclick = () => {
            if (b.disabled || b.dataset.rcRole === role) return;
            localStorage.setItem(RC_ROLE_KEY, b.dataset.rcRole);
            drawRemote();
          };
        });
        const busy = (label, fn) => runBusy(label, fn).then((ok) => { if (ok !== undefined) drawRemote(); });
        if ($('rStartHost')) $('rStartHost').onclick = () => busy(tr('ホストを開始しています…'), () => api.remoteStartHost({ port: $('rHostPort').value }));
        if ($('rStopHost')) $('rStopHost').onclick = () => busy(tr('ホストを停止しています…'), () => api.remoteStopHost());
        if ($('rRefreshPair')) $('rRefreshPair').onclick = () => busy(tr('コードを発行しています…'), () => api.remoteRefreshPair());
        if ($('rClearPairs')) $('rClearPairs').onclick = () => {
          if (!confirm(tr('ペアリング済みのクライアントをすべて無効にしますか？'))) return;
          busy(tr('ペアを破棄しています…'), () => api.remoteClearPairs());
        };
        if ($('rClientMode')) $('rClientMode').onchange = () => {
          const ssh = $('rClientMode').value === 'ssh';
          $('rSshFields').hidden = !ssh;
          $('rClientHostField').hidden = ssh;
          $('rDirectHint').hidden = ssh;
        };
        if ($('rConnect')) $('rConnect').onclick = () => {
          const mode = $('rClientMode').value;
          if (mode === 'ssh' && !$('rSshHost').value.trim()) return toast(tr('SSH の接続先（Tailscale の IP か名前）を入れてください'));
          busy(mode === 'ssh' ? tr('SSH トンネルを張って接続しています…') : tr('接続しています…'), () =>
            api.remoteConnect({
              mode,
              host: $('rClientHost').value,
              port: $('rClientPort').value,
              code: $('rPairCode').value.trim(),
              sshHost: $('rSshHost').value,
              sshUser: $('rSshUser').value,
              sshPort: $('rSshPort').value,
              sshKey: $('rSshKey').value,
              sshPath: $('rSshPath').value,
            }),
          );
        };
        // ホスト側: 受け取った公開鍵ファイルを選んで登録する
        let pickedPub = null;
        if ($('rPickPub')) $('rPickPub').onclick = async () => {
          const r = await runBusy(tr('公開鍵を読み込んでいます…'), () => api.remotePickPubKey());
          if (!r) return;
          pickedPub = r;
          $('rHostPubPath').textContent = r.path;
          $('rHostPubInfo').innerHTML = `<small class="muted">${tr('鍵: {v1}{v2}', { v1: (esc(r.type)), v2: (r.comment ? tr('（{v1}）', { v1: (esc(r.comment)) }) : '') })}</small>`;
          $('rInstallPub').disabled = false;
        };
        if ($('rInstallPub')) $('rInstallPub').onclick = async () => {
          if (!pickedPub) return toast(tr('公開鍵のファイルを選んでください'));
          const r = await runBusy(tr('公開鍵を登録しています…'), () => api.remoteInstallPubKey({ path: pickedPub.path }));
          if (!r) return;
          $('rHostPubInfo').innerHTML = `<div class="ok-note">${tr('{v1}: {v2}<br />操作側で「SSH 経由」・接続先・ユーザー名（下の値）を入れて接続できます。', { v1: (r.added ? tr('登録しました') : tr('この鍵はもう登録されています')), v2: (esc(r.file)) })}</div>`;
          toast(r.added ? tr('公開鍵を登録しました') : tr('この鍵はもう登録されています'), 'ok');
        };
        if ($('rKeyBox')) {
          drawKey();
          // 鍵ファイルの欄を変えたら、その鍵を見直す
          $('rSshKey').onchange = () => drawKey();
        }
        if ($('rResume')) $('rResume').onclick = () => busy(viaSsh ? tr('SSH トンネルを張って、前回の接続を再開しています…') : tr('前回の接続を再開しています…'), () => api.remoteResume());
        box.querySelectorAll('[data-conn]').forEach((b) => {
          b.onclick = () => {
            const h = history.find((x) => x.id === b.dataset.conn);
            busy(h?.mode === 'direct' ? `${tr('{v1} につないでいます…', { v1: (connTitle(h)) })}` : `${tr('SSH トンネルを張って、{v1} につないでいます…', { v1: (h ? connTitle(h) : '') })}`, () => api.remoteResume({ id: b.dataset.conn }));
          };
        });
        box.querySelectorAll('[data-forget]').forEach((b) => {
          b.onclick = () => {
            const h = history.find((x) => x.id === b.dataset.forget);
            if (!confirm(`${tr('「{v1}」を、これまでの接続から消しますか？（保存したトークンも忘れます）', { v1: (h ? connTitle(h) : b.dataset.forget) })}`)) return;
            busy(tr('接続を消しています…'), () => api.remoteForgetConnection({ id: b.dataset.forget }));
          };
        });
        if ($('rCancelResume')) $('rCancelResume').onclick = () => busy(tr('再開をやめています…'), () => api.remoteCancelResume());
        if ($('rDisconnect')) $('rDisconnect').onclick = () => busy(tr('切断しています…'), () => api.remoteDisconnect());
        if ($('rForgetToken')) $('rForgetToken').onclick = () => busy(tr('トークンを消しています…'), () => api.remoteForgetToken());
      };
      drawRemote();
      // 裏での再開が始まった・つながった・あきらめたときは、開いている RC設定も描き直す
      remoteDialogRedraw = drawRemote;
      $('rcClose').onclick = closeModal;
    },
  );
}

// ---------------- スマホから使う ----------------
// 外（Cloudflare Tunnel）からスマホのブラウザでこのマシンのボードを見て、指示・承認・回答をする。設定は main.js の mobile:*

let mobileDialogRedraw = null;

function openMobileSettings() {
  openModal(
    `<h2>${tr('スマホから使う')}</h2>
     <small class="muted s-note">${tr('このマシンのボードを、外からスマホのブラウザで見て、タスクを作る・指示を送る・承認する・質問に答える、ができます。Cloudflare Tunnel（cloudflared）で HTTPS の URL を作るので、ポートの開放は要りません。動くのはこのアプリを開いている間だけです。')}</small>
     <div class="remote-box" id="mbBox">${tr('状態を読み込み中…')}</div>
     <div class="modal-actions"><button class="btn primary" id="mbClose">${tr('閉じる')}</button></div>`,
    () => {
      let pair = null; // 出したペアリングコード（{ code, expiresAt, url }）。閉じたら忘れる
      const fmt = (t) => (t ? new Date(t).toLocaleString(I18n.locale()) : '—');
      const draw = async (st) => {
        const box = $('mbBox');
        if (!box) return;
        if (!st) {
          try {
            st = await api.mobileStatus();
          } catch (err) {
            box.innerHTML = `<div class="warn">${esc(err.message)}</div>`;
            return;
          }
        }
        if (pair && (pair.expiresAt <= Date.now() || !st.server.pairCode)) pair = null;
        const t = st.tunnel || {};
        const named = st.mode === 'named';
        const tunnelState = { stopped: tr('止まっています'), starting: tr('つないでいます…'), running: tr('つながっています'), error: tr('エラー') }[t.state] || t.state || '';
        const cf = st.cloudflared || {};
        const cfBlock = cf.path
          ? `<small class="muted">${tr('cloudflared: {v1}', { v1: esc(cf.path) })}</small>`
          : `<div class="warn">${tr('cloudflared が見つかりません。次のコマンドで入れてから「もう一度確かめる」を押してください（無料です）。')}
               <div class="remote-key-row"><div class="remote-ssh" id="mbCfCmd">${esc(cf.hint?.command || '')}</div><button class="btn small" type="button" data-copy="mbCfCmd">${tr('コピー')}</button></div>
               <div class="row"><button class="btn small" type="button" id="mbCfDocs">${tr('入れ方のページを開く')}</button><button class="btn small" type="button" id="mbCfRecheck">${tr('もう一度確かめる')}</button></div></div>`;
        const tunnelForm = `
          <label class="field"><span>${tr('トンネルの種類')}</span>
            <select id="mbMode">
              <option value="quick" ${named ? '' : 'selected'}>${tr('Quick Tunnel（アカウント不要。起動のたびに URL が変わります）')}</option>
              <option value="named" ${named ? 'selected' : ''}>${tr('名前付きトンネル（Cloudflare のアカウントと自分のドメイン。URL が変わりません）')}</option>
            </select></label>
          <div id="mbNamed" ${named ? '' : 'hidden'}>
            <label class="field"><span>${tr('公開するホスト名（例: kanban.example.com）')}</span><input id="mbHost" value="${esc(st.namedHostname || '')}" placeholder="kanban.example.com" /></label>
            <label class="field"><span>${st.hasNamedToken ? tr('トンネルのトークン（保存済み。変えるときだけ入れます）') : tr('トンネルのトークン')}</span><input id="mbToken" type="password" autocomplete="off" placeholder="${st.hasNamedToken ? '••••••••' : 'eyJ…'}" /></label>
            <small class="muted">${tr('Cloudflare の Zero Trust で、トンネルを作り、Public Hostname を http://127.0.0.1:{port} に向けてください。手順は docs/mobile.ja.md にあります。', { port: esc(st.server.port || '') })}</small>
          </div>
          <div class="row"><button class="btn small" type="button" id="mbSaveTunnel">${tr('トンネルの設定を保存')}</button></div>`;
        const devices = st.server.devices || [];
        const deviceRows = devices.length
          ? devices.map((d) => `<div class="remote-key-row"><div><b>${esc(d.name || d.id)}</b><br /><small class="muted">${tr('つないだ日: {a} ・ 最後に使った日: {b} ・ 期限: {c}', { a: esc(fmt(d.createdAt)), b: esc(fmt(d.lastSeenAt)), c: esc(fmt(d.expiresAt)) })}</small></div><button class="btn small" type="button" data-revoke="${esc(d.id)}">${tr('無効にする')}</button></div>`).join('')
          : `<small class="muted">${tr('まだつないだスマホはありません。')}</small>`;
        let pairBlock = '';
        if (pair) {
          pairBlock = `<div class="mobile-pair">
              <div class="mobile-qr">${pair.url ? QR.toSvg(pair.url) : ''}</div>
              <div><div>${tr('スマホのカメラで QR コードを読み取ってください。読み取れないときは、URL を開いて、このコードを入れます。')}</div>
                <div class="pair-code">${esc(pair.code)}</div>
                ${pair.url ? `<div class="remote-key-row"><div class="remote-ssh" id="mbUrl">${esc(pair.url.split('#')[0])}</div><button class="btn small" type="button" data-copy="mbUrl">${tr('コピー')}</button></div>` : ''}
                <small class="muted">${tr('このコードは {v1} まで、1 回だけ使えます。', { v1: esc(new Date(pair.expiresAt).toLocaleTimeString(I18n.locale())) })}</small>
                ${st.mode === 'named' ? '' : `<small class="muted">${tr('Quick Tunnel は、URL が出てから 30 秒ほどは開けません。その間に開くと、1〜2 分開けなくなることがあります。そのときは少し待ってから開き直してください。')}</small>`}</div></div>`;
        }
        const on = st.enabled;
        box.innerHTML = `
          <div class="row"><b>${on ? tr('使っています') : tr('使っていません')}</b>
            ${on ? `<button class="btn small" type="button" id="mbStop">${tr('止める')}</button>` : `<button class="btn small primary" type="button" id="mbStart" ${cf.path ? '' : 'disabled'}>${tr('使う')}</button>`}</div>
          ${cfBlock}
          ${on ? `<div>${tr('トンネル: {v1}', { v1: esc(tunnelState) })}${t.url ? ` ・ <code>${esc(t.url)}</code>` : ''}</div>${t.error ? `<div class="warn">${esc(t.error)}</div>` : ''}` : ''}
          ${tunnelForm}
          ${on ? `<div class="row"><button class="btn small primary" type="button" id="mbPair" ${t.url ? '' : 'disabled'}>${tr('スマホをつなぐ')}</button></div>${pairBlock}` : ''}
          <div><b>${tr('つないだスマホ')}</b></div>
          ${deviceRows}
          ${devices.length ? `<div class="row"><button class="btn small" type="button" id="mbRevokeAll">${tr('すべて無効にする')}</button></div>` : ''}
          <label class="check"><input type="checkbox" id="mbTerminal" ${st.terminalEnabled ? 'checked' : ''} /> ${tr('スマホからターミナルを使えるようにする')}</label>
          <small class="muted">${tr('つないだスマホから、このパソコンでシェルを開いてコマンドを打てるようになります（パソコンを丸ごと操作できるのと同じです）。使うときだけオンにしてください。')}</small>
          <small class="muted">${tr('外のネットワークに公開されます。ペアリングしたスマホのトークンは 30 日で切れます（切れたら、もう一度つなぎます）。なくしたスマホは、ここで無効にしてください。マージ・PR・設定の変更は、スマホからはできません。')}</small>`;
        const busy = (label, fn) => runBusy(label, fn).then((r) => { if (r !== undefined) draw(r && r.server ? r : undefined); return r; });
        box.querySelectorAll('[data-copy]').forEach((b) => {
          b.onclick = () => navigator.clipboard.writeText($(b.dataset.copy).textContent).then(() => toast(tr('コピーしました'), 'ok'), () => toast(tr('コピーできませんでした')));
        });
        $('mbTerminal').onchange = (e) => busy(tr('保存しています…'), () => api.mobileSetTerminal(e.target.checked));
        if ($('mbCfDocs')) $('mbCfDocs').onclick = () => api.openExternal(cf.hint?.url || '');
        if ($('mbCfRecheck')) $('mbCfRecheck').onclick = () => busy(tr('確かめています…'), () => api.mobileRecheck());
        if ($('mbStart')) $('mbStart').onclick = () => busy(tr('スマホ用のサーバーとトンネルを起動しています…'), () => api.mobileStart());
        if ($('mbStop')) $('mbStop').onclick = () => { pair = null; busy(tr('止めています…'), () => api.mobileStop()); };
        $('mbMode').onchange = () => ($('mbNamed').hidden = $('mbMode').value !== 'named');
        $('mbSaveTunnel').onclick = () => {
          const mode = $('mbMode').value;
          if (mode === 'named' && !$('mbHost').value.trim()) return toast(tr('公開するホスト名を入れてください'));
          if (mode === 'named' && !st.hasNamedToken && !$('mbToken').value.trim()) return toast(tr('トンネルのトークンを入れてください'));
          pair = null;
          busy(tr('トンネルの設定を保存しています…'), () => api.mobileSetTunnel({ mode, hostname: $('mbHost').value.trim(), token: $('mbToken').value.trim() }));
        };
        if ($('mbPair')) $('mbPair').onclick = async () => {
          const r = await runBusy(tr('コードを発行しています…'), () => api.mobilePair());
          if (!r) return;
          pair = r.pair;
          draw(r);
        };
        box.querySelectorAll('[data-revoke]').forEach((b) => {
          b.onclick = () => {
            if (!confirm(tr('このスマホを無効にしますか？（もう一度つなぐには、ペアリングし直します）'))) return;
            busy(tr('無効にしています…'), () => api.mobileRevoke({ id: b.dataset.revoke }));
          };
        });
        if ($('mbRevokeAll')) $('mbRevokeAll').onclick = () => {
          if (!confirm(tr('つないだスマホをすべて無効にしますか？'))) return;
          busy(tr('無効にしています…'), () => api.mobileRevokeAll());
        };
      };
      draw();
      mobileDialogRedraw = draw;
      $('mbClose').onclick = () => {
        mobileDialogRedraw = null;
        closeModal();
      };
    },
  );
}

// 設定画面（ハンバーガーメニューの「設定」）。
// 入力中の値が消えないよう、開いたときと、見ているプロジェクトが変わったときにだけ描く（renderBoard は頻繁に呼ばれる）
let settingsViewKey = null; // いま描いてある設定画面のプロジェクト（描いていなければ null）
let settingsNav = null;
let settingsScope = 'app'; // 設定画面で選んでいるタブ（AppView.SETTINGS_SCOPES）。画面を離れても覚えておく
const currentSettingsKey = () => `${viewingHost()}:${state.board.settings.repoPath}`;

// 別のプロジェクトの値が画面に残っていると、そのまま今のプロジェクトに保存してしまうので描き直す
function renderSettingsViewIfStale() {
  if (settingsViewKey !== currentSettingsKey()) renderSettingsView();
}

// 画面を離れたら中身を消す（sBase などの ID が、ほかの画面やダイアログと紛らわしく残らないように）
function clearSettingsView() {
  $('settingsView').innerHTML = '';
  settingsViewKey = null;
  settingsNav = null;
}

// 設定画面を開く。section を渡すと、その節までスクロールする（もう開いていても、スクロールは動かす）
function openSettings(section) {
  const sc = section && AppView.sectionScope(section);
  if (sc) settingsScope = sc;
  setView('settings');
  if (sc) showSettingsScope(sc, { keepScroll: true });
  if (section) settingsNav?.scrollTo(section);
}

// 設定画面の上のタブ（すべてのリポジトリ共通 / このリポジトリ）を切り替える。
// 入力中の値を消さないよう描き直さず、見せる節と左の一覧だけを入れ替える
function showSettingsScope(scope, { keepScroll = false } = {}) {
  settingsScope = AppView.normalizeSettingsScope(scope);
  const view = $('settingsView');
  if (!view || !view.querySelectorAll) return;
  view.querySelectorAll('.settings-tab').forEach((b) => {
    const on = b.dataset.scope === settingsScope;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  view.querySelectorAll('.settings-scope, .settings-nav-scope').forEach((el) => el.classList.toggle('hidden', el.dataset.scope !== settingsScope));
  const main = $('settingsMain');
  if (main && !keepScroll) main.scrollTop = 0;
  settingsNav?.sync();
}

// 設定の「このアプリについて」: 版の番号・リポジトリ・ライセンスと、寄付のボタン。リンク先は renderer/links.js にまとめる
function aboutSectionHtml() {
  const link = (url, label) => `<button class="btn small ghost" type="button" data-about-url="${esc(url)}">${icon('external')}${esc(label)}</button>`;
  return `<div class="about-box">
      <div class="about-head"><b>Worktree Kanban</b> <span id="sAboutVersion" class="muted"></span></div>
      <div class="about-links">${link(Links.REPO_URL, 'GitHub')}${link(Links.LICENSE_URL, tr('ライセンス（FSL-1.1-ALv2）'))}</div>
      <div class="about-sponsor">
        <b>${tr('開発を支援する')}</b>
        <small class="muted">${tr('Worktree Kanban が役に立ったら、寄付で開発を支えてもらえるとうれしいです。ボタンを押すと、ブラウザで寄付のページを開きます。')}</small>
        <div class="sponsor-buttons">${Links.SPONSORS.map((x) => `<button class="btn sponsor-btn" type="button" data-sponsor="${esc(x.id)}" data-about-url="${esc(x.url)}">${icon(x.icon)}${esc(x.label)}</button>`).join('')}</div>
      </div>
    </div>`;
}
function bindAboutSection(box) {
  if (!box) return;
  box.querySelectorAll('[data-about-url]').forEach((b) => (b.onclick = () => run(() => api.openExternal(b.dataset.aboutUrl))));
  api.appInfo().then(
    (i) => {
      const el = box.querySelector('#sAboutVersion');
      if (el) el.textContent = `v${i.version}${i.packaged ? '' : tr('（開発版）')}`;
    },
    () => {},
  );
}

// 「試す」ボタン: 保存前の選択（演出の強さ・効果音）で出す
function bindFxSettings() {
  const box = $('sFxTry');
  if (!box) return;
  box.querySelectorAll('[data-fx-kind]').forEach((b) => {
    b.onclick = () => {
      const picked = $('sFxLevel').value;
      Fx.celebrate(b.dataset.fxKind, b, { level: picked });
      Fx.sound(Fx.SOUND_OF[b.dataset.fxKind], { enabled: $('sFxSound').checked });
      $('sFxNote').textContent = picked === 'off' ? tr('演出の強さがオフなので、演出は出しません。') : Fx.reducedMotion() ? tr('OS で動きを減らす設定になっているので、演出は出しません。') : tr('保存する前の選択で、演出と音を試せます。');
    };
  });
  box.querySelectorAll('[data-fx-sound]').forEach((b) => {
    b.onclick = () => {
      if (!$('sFxSound').checked) $('sFxNote').textContent = tr('効果音がオフなので鳴りません。「効果音を鳴らす」にチェックを付けると試せます。');
      else Fx.sound(b.dataset.fxSound, { enabled: true });
    };
  });
}

function renderSettingsView() {
  const s = state.board.settings;
  const viewKey = currentSettingsKey();
  const projectName = String(s.repoPath || '').split(/[\\/]/).filter(Boolean).pop() || '';
  // ブランチ一覧は git を何回も起動するので（Windows だと遅い）、待たずに画面を描いてから後で入れる
  const baseOptions = (info) =>
    `<option value="">${tr('チェックアウト中のブランチ{v1}', { v1: (info.current ? `${tr('（今は {v1}）', { v1: (esc(info.current)) })}` : '') })}</option>` +
    [...new Set([...(s.baseBranch ? [s.baseBranch] : []), ...info.branches])]
      .map((b) => `<option ${b === s.baseBranch ? 'selected' : ''}>${esc(b)}</option>`)
      .join('');
  // 演出の欄（演出の強さ・効果音・試すボタン）。保存は「保存」ボタンでほかの設定とまとめて行う
  const fxLevels = [['lively', tr('にぎやか（紙吹雪）')], ['subtle', tr('控えめ（小さな光や弾み）')], ['off', tr('オフ')]];
  const fxKinds = [['done', tr('完了')], ['merged', tr('マージ')], ['reviewPassed', tr('レビュー通過')], ['achievement', tr('実績')]];
  const fxSounds = [['click', tr('クリック')], ['error', tr('エラー')]];
  const fxHtml = `<label class="field"><span>${tr('演出の強さ')}</span>
        <select id="sFxLevel">${fxLevels.map(([v, l]) => `<option value="${v}" ${Fx.cleanLevel(s.fxLevel) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <small>${tr('タスクの完了やマージなどの節目に出すお祝いの演出です。OS で「視差効果を減らす」（動きを減らす）を選んでいると、ここの設定にかかわらずオフになります。')}</small></label>
      <label class="check"><input type="checkbox" id="sFxSound" ${Fx.cleanSound(s.fxSound) ? 'checked' : ''} /> ${tr('効果音を鳴らす（外部の音声ファイルは使わず、その場で合成します）')}</label>
      <div class="field"><span>${tr('試す')}</span>
        <div class="fx-try" id="sFxTry">${fxKinds.map(([k, l]) => `<button class="btn small" type="button" data-fx-kind="${k}">${esc(l)}</button>`).join('')}${fxSounds.map(([n, l]) => `<button class="btn small ghost" type="button" data-fx-sound="${n}">${icon('bell')}${esc(l)}</button>`).join('')}</div>
        <small id="sFxNote">${tr('保存する前の選択で、演出と音を試せます。')}</small></div>`;
  // 節の中身。並びと見出しは AppView.SETTINGS_NAV に合わせる
  const sections = {
    general: `<label class="field"><span>${tr('言語')}</span>
        <select id="sLanguage">${I18n.LANGUAGES.map((l) => `<option value="${l.code}" ${l.code === I18n.getLanguage() ? 'selected' : ''}>${esc(l.label)}</option>`).join('')}</select>
        <small>${tr('表示の言語です。選ぶとすぐに保存して、画面を読み直します。')}</small></label>
      <label class="field">${tr('<span>同時に動かす数</span>')}<input id="sMax" type="number" min="1" max="10" value="${esc(s.maxParallel)}" /><small>${tr('上限に達しているときは、待っているタスクを優先度の高い順（同じなら待ち始めた順）に始めます。')}</small></label>
      <label class="check"><input type="checkbox" id="sYieldToHigh" ${s.yieldToHigh ? 'checked' : ''} /> ${tr('優先度「高」のタスクが上限で待っているときは、優先度の低い実行中のタスクを一時停止して席を譲る（止めたタスクは、席が空いたら続きから自動で再開します）')}</label>
      <label class="field"><span>${tr('スプリントの表示')}</span>
        <select id="sCycleView">${[['top', tr('ボードの上にタブで並べて切り替える')], ['sidebar', tr('ボードの左のサイドバーで切り替える')], ['lanes', tr('切り替えずに、列の中をスプリントごとの段（スイムレーン）に分ける')]].map(([v, l]) => `<option value="${v}" ${CycleModel.cleanCycleView(s.cycleView) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <small>${tr('スプリントは、期間とゴールを持つタスクのまとまりです（プロジェクトごと）。ボードの「＋ スプリント」から作れます。')}</small></label>
      <label class="field"><span>${tr('進捗のアニメーション')}</span>
        <select id="sProgressScene">${PROGRESS_SCENES.map(([v, l]) => `<option value="${v}" ${AgentSprite.cleanScene(s.progressScene) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <small>${tr('ボードのカードと「進捗」タブで、エージェントが動くアニメーションです。「ランダム」にすると、タスクごとにどれかを選びます（同じタスクはいつも同じ）。')}</small></label>
      ${fxHtml}
      <label class="check"><input type="checkbox" id="sPlayOn" ${s.playOn !== false ? 'checked' : ''} /> ${tr('遊びの要素を表示する（ヘッダーの今日の完了数・連続日数、実績、ロボットのレベルと飾り）')}</label>
      <div class="field"><span></span><div><button class="btn small" type="button" id="sPlayOpen">${tr('実績を見る')}</button></div><small>${tr('オフにしても、完了・マージの記録は続けます（この PC にだけ残します）。')}</small></div>
      <label class="check hidden" id="sTrayBox"><input type="checkbox" id="sTray" /> ${tr('メニューバー（Windows ではタスクトレイ）に常駐して、走っている数と自分待ちの数を出す。クリックすると、承認と質問にその場で答えられる小窓が開く')}</label>
      <label class="check"><input type="checkbox" id="sPromptLint" ${s.promptLint !== false ? 'checked' : ''} /> ${tr('新しいタスクの指示を書いているあいだに、足りない点（完了の条件・対象のファイルなど）を指摘し、似た過去のタスクから書き足す案を出す')}</label>
      <label class="check"><input type="checkbox" id="sPromptAssist" ${s.promptAssist !== false ? 'checked' : ''} /> ${tr('指示の欄で @ を打つとファイル名・関数名、# を打つとタスク・Issue を補完する。貼り付けたエラーのログ・スタックトレースは要点だけにして、全文を添付する')}</label>
      <div class="field voice-settings" id="sVoiceBox">
        <span>${tr('音声入力（この PC の Whisper）')}</span>
        <small class="muted" id="sVoiceState"></small>
        <div class="row">
          <label class="field"><span>${tr('Whisper のコマンド（空なら whisper-cli・whisper-cpp・whisper を探す）')}</span><input id="sWhisperPath" class="mono" spellcheck="false" placeholder="whisper-cli" /></label>
          <label class="field"><span>${tr('モデル（whisper.cpp は ggml-*.bin の場所、Python の whisper はモデルの名前）')}</span><input id="sWhisperModel" class="mono" spellcheck="false" placeholder="~/models/ggml-small.bin" /></label>
        </div>
        <small>${tr('「新しいタスク」のマイクのボタンで録音した声を、この PC の Whisper で文字にします。声は PC の外に送りません。録音の変換に ffmpeg も使います。この設定はこのマシンだけのものです。')}</small>
      </div>
      <label class="check"><input type="checkbox" id="sSuggestSkills" ${s.suggestSkillsOnDone !== false ? 'checked' : ''} /> ${tr('タスクが完了したとき、前に完了したタスクと似た作業が続いていたら、スキルにしないか通知で聞く（右上のベル）')}</label>
      <label class="check"><input type="checkbox" id="sDeleteSessions" ${s.deleteSessionsOnMerge !== false ? 'checked' : ''} /> ${tr('マージして完了したら、そのタスクの作業に使った Claude Code の会話（セッション）を消す（引き継いだ元の会話は残します）')}</label>
      <label class="check"><input type="checkbox" id="sDigest" ${s.digestEnabled === true ? 'checked' : ''} /> ${tr('日・週のまとめを使う（今日マージしたもの・レビュー待ち・止まっているもの・使った金額を文章にして、コピー・Slack・Notion に投稿する。タスクスケジューラで毎日決まった時刻にも動かせる）')}</label>`,
    update: `<div id="updPanel" class="gh-panel upd-panel">${updatePanelHtml(state.update)}</div>`,
    integrations: `<small class="muted s-note">${tr('トークンは OS の安全な保存先の鍵で暗号化して保存し、保存したあとは画面に出しません。')}</small>
      <div id="sTrackers" class="tracker-list">${tr('連携先を確かめています…')}</div>`,
    cli: `<small class="muted s-note">${tr('エージェントや外のスクリプトから、タスクを作る・状態を見る・操作する（開始・承認・マージ・削除・Pipeline の起動など）ためのコマンド（wtk）と MCP サーバーです。')}</small>
      <div id="sCli" class="remote-box">${tr('状態を読み込み中…')}</div>`,
    hooks: `<small class="muted s-note">${tr('タスクが完了したとき・マージしたとき・承認待ちになったときなどに、自分で書いたコマンドや Webhook を呼びます。社内のチャットへの投稿・デプロイの開始・ランプを光らせる、などに使えます。この PC だけの設定で、リポジトリの共有の設定・遠隔操作・スマホからは変えられません。')}</small>
      <div id="sHooks">${tr('状態を読み込み中…')}</div>`,
    branch: `<label class="field">${tr('<span>ベースブランチ（worktree の作成元・マージ先）</span>')}
        <select id="sBase">${baseOptions({ branches: [], current: '' })}</select></label>
      <label class="field">${tr('<span>レビュー後の取り込み方</span>')}
        <select id="sIntegration">
          <option value="merge" ${s.integration !== 'pr' ? 'selected' : ''}>${tr('直接マージする（ローカルで git merge）')}</option>
          <option value="pr" ${s.integration === 'pr' ? 'selected' : ''}>${s.codeHost === 'gitlab' ? tr('MR を作成する（origin に push して GitLab の API で作る）') : tr('PR を作成する（origin に push して gh pr create）')}</option>
        </select>
        <small>${s.codeHost === 'gitlab' ? tr('レビュー中のタスクに出るボタンが「マージ」か「MR を作成」に変わります。MR の作成には、設定の「連携」で入れた GitLab のトークンを使います。') : tr('レビュー中のタスクに出るボタンが「マージ」か「PR を作成」に変わります。PR の作成には gh のインストールとログインが必要です。')}</small></label>
      <label class="check"><input type="checkbox" id="sSprintBranch" ${s.sprintBranch === true ? 'checked' : ''} /> ${tr('スプリントごとにブランチを作り、スプリントのタスクはそこから始めて、そこへマージする')}</label>
      <small class="muted s-note">${tr('スプリントのブランチ（sprint/<名前>-<ID>）は、そのスプリントで最初にタスクを始めるときに、ベースブランチから作ります。スプリントのブランチをベースブランチへ取り込むのは、スプリントの「ベースにマージ」「PR を作る」から行います。')}</small>
      <label class="field">${tr('<span>ブランチの命名規則（自然言語で書けます）</span>')}
        <textarea id="sBranchRule" rows="2" placeholder="${tr('例: feature/<Issue番号>-<内容を表す短い英語> にする。Issue がないときは feature/<内容を表す短い英語>')}">${esc(s.branchNamingRule || '')}</textarea>
        <small>${tr('書いておくと、タスクの開始時にそのタスクのエージェントがこの規則に従ってブランチ名を考えます。空なら agent/issue-12-xxxx のような名前になります。決められなかったときも、この名前になります。')}</small></label>
      <label class="field">${tr('<span>コミットメッセージのひな形</span>')}
        <input id="sCommitTemplate" class="mono" spellcheck="false" placeholder="${tr('例: feat: {title} ({issue})')}" value="${esc(s.commitTemplate || '')}" />
        <small>${tr('アプリが作るコミットのメッセージです。{title} はタスクのタイトル、{issue} は Issue（#12 など）、{branch} はブランチ名に置き換えます。空なら agent: タイトル (#12) になります。')}</small></label>
      <label class="field">${tr('<span>コミットメッセージのルール（自然言語で書けます）</span>')}
        <textarea id="sCommitRule" rows="2" placeholder="${tr('例: Conventional Commits に従い、件名は英語の命令形で 50 文字以内にする')}">${esc(s.commitRule || '')}</textarea>
        <small>${tr('ここか、リポジトリの CONTRIBUTING.md・CLAUDE.md・AGENTS.md・commitlint の設定にコミットメッセージのルールがあれば、コミットのたびにタスクのエージェントがルールに従ってメッセージを書きます（ここに書いたルールを優先します）。書けなかったときは、ひな形から作ります。')}</small></label>
      <label class="field">${tr('<span>PR 本文のひな形（Markdown）</span>')}
        <textarea id="sPrTemplate" class="mono" rows="4" spellcheck="false" placeholder="${tr('例: ## 概要\n\n## 変更点\n\n## 確認したこと')}">${esc(s.prTemplate || '')}</textarea>
        <small>${tr('PR を作るとき、エージェントがこのひな形の見出しに沿って本文を書きます。書いておくと、リポジトリの PR テンプレート（.github/pull_request_template.md など）より優先します。')}</small></label>
      <label class="field">${tr('<span>PR のルール（自然言語で書けます）</span>')}
        <textarea id="sPrRule" rows="2" placeholder="${tr('例: タイトルは「[種類] 内容」の形で日本語にする。本文の最後に確認手順を書く')}">${esc(s.prRule || '')}</textarea>
        <small>${tr('PR のタイトルと本文を書くときのルールです。リポジトリのドキュメントのルールと食い違うときは、こちらを優先します。')}</small></label>
      <label class="field">${tr('<span>セットアップスクリプト（worktree を作った直後に動かす）</span>')}
        <textarea id="sSetupScript" class="mono" rows="3" spellcheck="false" placeholder="${tr('例: npm install')}">${esc(s.setupScript || '')}</textarea>
        <small>${tr('エージェントを始める前に、worktree の中で動かします。失敗するとエージェントは始めず、タスクはエラーになります。')}</small></label>
      <label class="field">${tr('<span>片付けスクリプト（worktree を消す直前に動かす）</span>')}
        <textarea id="sTeardownScript" class="mono" rows="3" spellcheck="false" placeholder="${tr('例: docker compose down')}">${esc(s.teardownScript || '')}</textarea>
        <small>${tr('マージ・破棄などで worktree を消す前に動かします。失敗してもログに警告を残して worktree は消します。5分で打ち切ります。')}</small></label>
      <label class="field">${tr('<span>実行スクリプト（詳細の worktree タブのボタンで動かす）</span>')}
        <textarea id="sRunScript" class="mono" rows="3" spellcheck="false" placeholder="${tr('例: npm run dev')}">${esc(s.runScript || '')}</textarea>
        <small>${tr('開発サーバーなど、タスクの変更を手で確かめるためのコマンドです。worktree タブから動かす・止めることができ、セットアップと片付けも手で動かせます。')}</small></label>
      <div class="row">
        <label class="field">${tr('<span>タスクのポートを探し始める番号</span>')}<input id="sPortStart" type="number" min="1024" max="65535" value="${esc(s.portStart || 20000)}" /></label>
        <label class="field">${tr('<span>1つのタスクに割り当てるポートの数</span>')}<input id="sPortCount" type="number" min="1" max="100" value="${esc(s.portCount || 10)}" /></label>
      </div>
      <div class="field vc-settings">
        <label class="check"><input type="checkbox" id="sVisualCompare" ${s.visualCompare === true ? 'checked' : ''} /> ${tr('変更の前と後の画面を並べて比べる（タスクがレビュー待ちになったら撮る）')}</label>
        <small>${tr('ベースブランチとタスクの worktree の両方で実行スクリプトを動かし（それぞれ別のポート）、下のページを内蔵ブラウザで撮って、詳細の「画面」タブに並べます。違うところは赤く塗ります。実行スクリプトが PORT のポートで開発サーバーを立ち上げる必要があります。')}</small>
        <div id="sVcBox" class="vc-settings-box" ${s.visualCompare === true ? '' : 'hidden'}>
          <label class="field">${tr('<span>撮るページ（1行に1つのパス。最大10）</span>')}
            <textarea id="sVcPages" class="mono" rows="3" spellcheck="false" placeholder="/\n/settings">${esc(s.visualComparePages || '/')}</textarea></label>
          <div class="row">
            <label class="field">${tr('<span>ログインのページ（空ならログインしない）</span>')}<input id="sVcLoginPath" class="mono" spellcheck="false" placeholder="/login" value="${esc(s.visualCompareLoginPath || '')}" /></label>
            <label class="field">${tr('<span>アカウント</span>')}<input id="sVcUser" spellcheck="false" autocomplete="off" value="${esc(s.visualCompareUsername || '')}" /></label>
            <label class="field">${tr('<span>パスワード</span>')}<input id="sVcPassword" type="password" autocomplete="new-password" value="" /></label>
          </div>
          <div class="vc-pw-row"><small id="sVcPwState" class="muted"></small> <button class="btn small ghost" type="button" id="sVcPwClear" hidden>${tr('パスワードを消す')}</button></div>
          <small>${tr('アカウントとパスワードは、画面を撮る前のログインと、内蔵ブラウザでこのプロジェクトの開発サーバーを開いたときの自動ログインに使います。パスワードは OS の安全な保存先の鍵で暗号化して、この PC にだけ保存します（チームで共有するファイルには入れません）。')}</small>
          <div class="row">
            <label class="field">${tr('<span>「デザインと一致」とみなす違い（%以下）</span>')}<input id="sVcDesignMax" type="number" min="0.1" max="100" step="0.1" value="${esc(s.visualCompareDesignMax || 10)}" /></label>
            <label class="field">${tr('<span>Figma のアクセストークン（全プロジェクト共通）</span>')}<input id="sFigmaToken" type="password" autocomplete="new-password" value="" /></label>
          </div>
          <div class="vc-pw-row"><small id="sFigmaState" class="muted"></small> <button class="btn small ghost" type="button" id="sFigmaClear" hidden>${tr('トークンを消す')}</button></div>
          <small>${tr('指示にデザインの画像や Figma のリンクを付けたタスクでは、デザインと「できた画面」も並べて、違うところに色を付けます。違いがこの割合以下なら、完了の条件の「デザインと一致」を満たしたことにします。Figma のフレームを画像にするには、Figma の個人のアクセストークン（File content の読み取り）が要ります。トークンは OS の安全な保存先に暗号化して保存します。')}</small>
        </div>
      </div>
      <div class="field">
        <label class="check"><input type="checkbox" id="sAgentVerify" ${s.agentVerify === true ? 'checked' : ''} /> ${tr('エージェントが内蔵ブラウザで動作確認して、録画をカードに残す（Claude Code）')}</label>
        <small>${tr('エージェントに、タスクの開発サーバーを内蔵ブラウザで開いてクリック・入力するツールを渡し、画面に関わる変更をしたら実際に操作して確かめてもらいます。操作は録画して GIF にし、詳細の「動作確認」タブに残します。開発サーバーが動いていなければ実行スクリプトで立ち上げます（PORT のポートで待つ必要があります）。')}</small>
      </div>
      <small class="muted s-note">${tr('スクリプトは macOS・Linux・WSL では sh / bash で動き、途中の行が失敗するとそこで止まります。Windows では各行を && でつないで cmd で動かします。環境変数 WORKTREE_KANBAN_ROOT（リポジトリ）、WORKTREE_KANBAN_WORKTREE、WORKTREE_KANBAN_BRANCH、WORKTREE_KANBAN_BASE_BRANCH、WORKTREE_KANBAN_TASK_ID が使えます。WORKTREE_KANBAN_PORT と PORT にはタスクごとに分けたポートが入り、そこから連続する10個を使えます（並列で動かしてもぶつかりません）。')}</small>
      <small class="muted s-note">${tr('ポートの数を変えたときは、そこから連続する、設定した数のポートを使えます（WORKTREE_KANBAN_PORT_COUNT にも入ります）。')}</small>`,
    issue: `<label class="field"><span>${tr('使う課題管理サービス')}</span>
        <select id="sIssueProvider">${issueProviders().map((p) => `<option value="${esc(p.id)}" ${p.id === (s.issueProvider || GITHUB_PROVIDER.id) ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select>
        <small>${tr('「＋ 新しいタスク」の Issue の欄で使います。接続先とトークンは、設定の「連携」で設定します。')}</small></label>
      <div class="field">
        <label class="check" id="sIssueSyncRow"><input type="checkbox" id="sIssueSync" ${s.issueStatusSync !== false ? 'checked' : ''} /> <span id="sIssueSyncLabel"></span></label>
        <div id="sGithubIssue"><small>${tr('Issue から作ったタスクが「実行中」になると In progress、「レビュー」になると In review、マージして「完了」になると Done に、Issue が入っている Project の Status を変えます。gh に project の権限が必要です。')}</small></div>
        <div id="sTrackerSyncHelp" hidden><small></small></div>
        <div class="status-map" id="sStatusMap" ${s.issueStatusSync !== false ? '' : 'hidden'}>
          <label class="field" id="sStatusFieldRow">${tr('<span>変える項目（Project の単一選択フィールド名。空なら Status）</span>')}<input id="sStatusField" placeholder="Status" value="${esc(s.statusFieldName || '')}" /></label>
          <div class="row">
            <label class="field">${tr('<span>実行中 →</span>')}<input id="sMapProgress" placeholder="${tr('自動（In progress など）')}" value="${esc((s.statusMapping || {}).inProgress || '')}" /></label>
            <label class="field">${tr('<span>レビュー →</span>')}<input id="sMapReview" placeholder="${tr('自動（In review など）')}" value="${esc((s.statusMapping || {}).inReview || '')}" /></label>
            <label class="field">${tr('<span>完了 →</span>')}<input id="sMapDone" placeholder="${tr('自動（Done など）')}" value="${esc((s.statusMapping || {}).done || '')}" /></label>
          </div>
          <small id="sStatusMapGithub">${tr('列ごとに使う選択肢の名前を指定できます（カンマ区切りで候補を複数書けます。大文字小文字・絵文字・記号は無視して比べます）。空の列は名前から自動で探します。')}</small>
          <small id="sStatusMapNames" hidden></small>
        </div>
        <label class="check" id="sIssueCommentsRow"><input type="checkbox" id="sIssueComments" ${s.issueComments !== false ? 'checked' : ''} /> ${I18n.forHost(tr('タスクの開始・PR の作成・完了を Issue にコメントする'), s.codeHost)}</label>
        <div id="sGithubPanel"><div id="ghPanel" class="gh-panel">${tr('gh（GitHub CLI）を確認しています…')}</div></div></div>`,
    permission: `<label class="check"><input type="checkbox" id="sExecutionBackend" ${s.executionBackend === 'devcontainer' ? 'checked' : ''} /> ${tr('このプロジェクトで Dev Container を使う（実験的・Codex のみ）')}</label>
      <small>${tr('信頼できるリポジトリでのみ有効にしてください。コンテナが隔離境界となり、内部では Codex のサンドボックスが無効になります。plan は使用できず、acceptEdits では承認の確認が減る場合があります。コンテナ内のコードはプロジェクトのログイン用ボリュームにアクセスできます。セットアップ・後片付け・実行スクリプトと補助 AI 呼び出しはホストで動きます。')}</small>
      <label class="field">${tr('<span>権限モード</span>')}
        <select id="sMode">${PERMISSION_MODES.map(([v, l]) => `<option value="${v}" ${v === s.permissionMode ? 'selected' : ''}>${esc(tr(l))}</option>`).join('')}</select>
        <small>${tr('自動で許可されない操作は、カードに「承認待ち」として表示されます。')} ${tr('「すべて自動で許可する」を選んでも、Issue から作ったタスクと Slack から頼んだタスク（そのサブタスクも）は、ファイル編集は自動・コマンドは承認で動かします。外の人が書いた指示から、承認なしでコマンドが動くのを防ぐためです。')}</small></label>
      <label class="field">${tr('<span>Claude Code に最初から許可しておくツール（カンマか改行で区切る）</span>')}
        <textarea id="sAllowed" rows="2" placeholder="${tr('例: Bash(npm test:*), Bash(git status), WebSearch')}">${esc(s.allowedTools)}</textarea></label>`,
    task: `<label class="field">${tr('<span>新しいタスク・会話で最初から選んでおくもの</span>')}
        <select id="sDefaultAgent"></select>
        <small>${tr('タスクを作るときの「エージェント」の欄で、これを最初から選んでおきます。このプロジェクトのカスタムエージェント・Pipeline・競争も選べます（Pipeline・競争が使えない状態のときと会話では、使うエージェントの先頭）。競争の比較も、このエージェントに頼みます（カスタムエージェントなら元にするエージェント、Pipeline・競争なら使うエージェントの先頭。スキルの提案は、元のタスクのエージェントが使えればそちらに頼みます）。')}<br />${tr('選んだものを消したり、元にするエージェントを使わない設定にしたりしたときは、使うエージェントの先頭に戻ります。')}</small></label>
      <div class="field">${tr('<span>新しいタスクで最初から選んでおくスキル</span>')}<div id="sSkill" class="skill-slot"></div>
        <small>${tr('「＋ 新しいタスク」（自然言語・Issue のどちらでも）を開いたときに、このスキルが選ばれた状態になります（その場で外したり変えたりできます）。')}</small></div>
      <label class="check"><input type="checkbox" id="sCiAutoFix" ${s.ciAutoFix !== false ? 'checked' : ''} /> ${I18n.forHost(tr('PR の CI が失敗したら、エージェントに直してもらって push する（続けて 3 回まで）'), s.codeHost)}</label>
      <div class="field flaky-field"><span>${tr('不安定なテスト')}</span><div id="sFlaky" class="flaky-panel"><small class="muted">${tr('読み込んでいます…')}</small></div>
        <small class="muted">${I18n.forHost(tr('CI の自動修正やマージキューで落ちたチェック・テストを記録し、このタスクと関係なく落ちたり通ったりするもの（同じコミットで落ちたあとに通った、または 2 つ以上のタスクで落ちてコードを変えずに通った。直近 30 日）を「不安定」とします。不安定なテストだけが落ちたときは、エージェントに直させる前・キューから外す前に 1 回だけ自動でやり直します（PR の CI は、自動で直す設定のときだけ）。'), s.codeHost)}</small></div>
      <label class="check"><input type="checkbox" id="sReviewAutoFix" ${s.reviewAutoFix === true ? 'checked' : ''} /> ${I18n.forHost(tr('PR にレビューコメントが付いたら、エージェントに直してもらって push し、コメントに返信して解決する（続けて 3 回まで）'), s.codeHost)}</label>
      <small class="muted s-note">${I18n.forHost(tr('切っていても、カードの「直してもらう」から頼めます。取り込むのは、解決していない行コメント・レビューの本文・会話欄のコメント（bot のものも含む）です。'), s.codeHost)}</small>
      <label class="check"><input type="checkbox" id="sAutopilot" ${s.autopilot === true ? 'checked' : ''} /> ${I18n.forHost(tr('タスクを作ったら、完了まで自動で進める（仕様の確認の質問だけ人が答え、そのあとは承認・質問で止まらずに、テスト・別のエージェントのレビュー・PR・CI を通して自動でマージする）'), s.codeHost)}</label>
      <small class="muted s-note">${I18n.forHost(tr('オンにしたあとで作ったタスクに効きます。サブタスクに分けるかはエージェントが決め、計画の確認は挟みません。テストの直し・レビューの指摘の直し・CI の直しはそれぞれ 3 回まで。直しきれない・PR を作れない・コンフリクトしたときは、そこで止めてレビュー待ちに戻し、通知します。CI がなければ、PR を作ったらそのままマージします。'), s.codeHost)}</small>
      <label class="check"><input type="checkbox" id="sSpecCheck" ${s.specCheck !== false ? 'checked' : ''} /> ${tr('新しいタスクの内容が詰まっていなければ、開発を始める前にエージェントと対話して仕様を詰める')}</label>
      <label class="field">${tr('<span>実装の前に計画を見る（計画を挟む条件）</span>')}<select id="sPlanGate">${[['off', tr('挟まない')], ['always', tr('毎回挟む')], ['risky', tr('リスクが高そうなタスクだけ')], ['flagged', tr('カードで印を付けたタスクだけ')]].map(([v, l]) => `<option value="${v}"${(s.planGate || 'off') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <small>${tr('挟むタスクでは、コードを書き始める前にエージェントが「変えるファイル・やり方・確かめ方・完了の条件」の計画を出して止まります。OK・直す（指摘を書いて作り直してもらう、または計画を直接書き換える）・やめるを選ぶと進みます。「リスクが高そう」は、指示の文に認証・お金・データの削除・マイグレーション・秘密情報にかかわる言葉があるものです。「カードで印を付けた」は、新しいタスクの「計画を見てから実装する」に印を付けたものです。予約で自動で始めるタスク・ソースを変えないタスク・Pipeline・競争には挟みません。')}</small></label>
      <small class="muted s-note">${tr('仕様を詰めるときに、分けたほうがよい大きなタスクなら、エージェントがサブタスクに分けることを提案します（「サブタスクでやる」と答えたら分けます）。開始前のタスクには、進捗タブから手動でサブタスクを足せます（足したあとは「サブタスク」タブで見られます）。')}</small>
      <label class="check"><input type="checkbox" id="sAutoModel" ${s.autoModel === true ? 'checked' : ''} /> ${tr('タスクに合わせてモデルを選ぶ（小さな直しは安いモデル、設計を伴うものは強いモデル）')}</label>
      <small class="muted s-note">${tr('タスクを作るときにモデルを選ばなかったら、仕様の確認のときにエージェントに作業の種類（小さな直し・ふつう・設計を伴う）を答えてもらい、その種類に合うモデルに替えてから開発を始めます（仕様の確認がオンのときだけ）。完了したタスクの種類・モデル・差し戻しの数を .worktree-kanban/model-stats.json に記録し、安いほうのモデルで差し戻しが続いた種類は、1段上のモデルにします。モデルの段階は「エージェント」の設定で確かめられます。')}</small>
      <div class="field model-stats-field"><span>${tr('このリポジトリでのモデルの振り分けの記録')}</span><div id="sModelStats" class="model-stats"><small class="muted">${tr('読み込んでいます…')}</small></div></div>
      <label class="check"><input type="checkbox" id="sLearnNotes" ${s.learnNotes !== false ? 'checked' : ''} /> ${tr('タスクが完了・差し戻されたときに、このリポジトリでのはまりどころをエージェントに書き残してもらう')}</label>
      <small class="muted s-note">${tr('提案はタスクのチャットの最後に出ます。承認したものだけを .worktree-kanban/notes.md に足し、次からのタスクの最初の指示に添えて渡します（コミットすると、チームで同じメモを使えます）。提案を書いてもらう分だけ、少しトークンを使います。')}</small>
      <label class="check"><input type="checkbox" id="sAdr" ${s.adr !== false ? 'checked' : ''} /> ${tr('タスクがレビュー待ちになったら、設計の判断の記録（ADR）の下書きをエージェントに書いてもらう')}</label>
      <label class="field"><span>${esc(tr('ADR の置き場所（リポジトリの中のフォルダ）'))}</span><input id="sAdrDir" value="${esc(s.adrDir || 'docs/adr')}" placeholder="docs/adr" /></label>
      <small class="muted s-note">${tr('「何を選び、なぜ別の案を選ばなかったか」を短い Markdown にしてもらい、チャットの最後に出します。承認したものだけを、この置き場所に連番のファイル（例: 0001-題名.md）で書いて、タスクのブランチにコミットします。新しいタスクの最初の指示に、ADR の題名と場所の一覧（新しいものから 30 件まで）を添えます。下書きを書いてもらう分だけ、少しトークンを使います。')}</small>
      <label class="check"><input type="checkbox" id="sRepoMap" ${s.repoMap !== false ? 'checked' : ''} /> ${tr('初めて開いたリポジトリで、構成・動かし方・テストのやり方の「地図」をエージェントに作ってもらい、タスクに渡す')}</label>
      <small class="muted s-note">${tr('地図は .worktree-kanban/map.md に保存し、新しいタスクの最初の指示に添えて渡します（右上の「…」→「リポジトリの地図」で見る・直す・作り直す、ができます。コミットすると、チームで同じ地図を使えます）。作るときに少しトークンを使います。')}</small>
      <label class="check"><input type="checkbox" id="sRequireTodos" ${s.requireTodos === true ? 'checked' : ''} /> ${tr('エージェントに、作業を始めるときに必ず TODO リストを作ってもらう')}</label>
      <small class="muted s-note">${tr('オンにすると、小さな作業や追加指示でも TODO リストを作ってもらい、カードと進捗タブの「レビュー待ちまでの見込み」を TODO の完了数から出します。TODO を作る分だけ、少し時間とトークンが増えます。オフのときは、TODO を作るかはエージェントに任せます（作らないときは、エージェントが報告する進み具合から見込みを出します）。TODO のツールがないエージェントは、オンでも進み具合の報告になります。')}</small>
      <label class="field">${tr('<span>サブタスクが終わったら（既定。タスクごとに開始前に変えられます）</span>')}<select id="sSubtaskMerge"><option value="auto"${s.subtaskMerge !== 'review' ? ' selected' : ''}>${tr('自動で親のブランチにマージする')}</option><option value="review"${s.subtaskMerge === 'review' ? ' selected' : ''}>${tr('確かめてからマージする')}</option></select></label>
      <label class="field"><span>${esc(tr('タスクの金額の上限（USD）'))}</span><input id="sBudgetUsd" type="number" min="0" step="0.5" value="${esc(Budget.cleanUsd(s.budgetUsd) || '')}" placeholder="${esc(tr('上限なし'))}" />
        <small>${esc(tr('このプロジェクトのタスクの金額がこれに届いたら、エージェントを止めて確認します（Pipeline の次の工程や CI の自動修正も始めません）。空欄なら上限なし。タスクごとに、進捗タブの「予算」から変えられます。'))}</small></label>
      <label class="field"><span>${esc(tr('タスクの時間の目安（分）'))}</span><input id="sBudgetMinutes" type="number" min="0" step="1" value="${esc(Budget.cleanMinutes(s.budgetMinutes) || '')}" placeholder="${esc(tr('目安なし'))}" />
        <small>${esc(tr('このプロジェクトのタスクが動いた時間の合計がこれを超えたら、通知で知らせます（止めません）。空欄なら知らせません。'))}</small></label>`,
    columns: `<div id="sColumnsBox" class="bc-box"></div>`,
    share: `<small class="muted s-note">${tr('このプロジェクトの設定（スクリプト・ポート・ブランチ・Pipeline・カスタムエージェントなど）を、リポジトリの <code>.worktree-kanban/settings.json</code> に書いてコミットすると、チームのほかの人の PC でも同じ設定になります。ファイルにある項目はファイルの値を使い、この PC で変えた項目だけは、この PC の値（上書き）を使います。')}</small>
      <div id="sShared" class="shared-panel">${tr('リポジトリのファイルを確かめています…')}</div>
      <div class="pl-tools"><button class="btn small" id="sSharedSave" type="button">${tr('リポジトリのファイルに保存')}</button></div>
      <small>${tr('保存してある今のプロジェクトの設定を、ファイルに書き出します（画面で変えたところは、先に「保存」を押してください）。コミットと push は自分で行ってください。トークンなどの秘密は書き出しません。')}</small>`,
    agents: `<small class="muted s-note">${tr('チェックを付けたエージェントだけ、コマンドとモデルを設定でき、タスク・会話・Pipeline・競争で選べます（1つ以上）。')}</small>
      ${agentConfigHtml('claude', s, `
        <div class="row">
          <label class="field">${tr('<span>claude コマンドのパス</span>')}<input id="sClaude" value="${esc(s.claudePath || 'claude')}" /></label>
          <label class="field">${tr('<span>モデル（空なら既定）</span>')}<input id="sModel" placeholder="${tr('例: sonnet / opus')}" value="${esc(s.model || '')}" /></label>
        </div>`)}
      ${agentConfigHtml('codex', s, `
        <div class="row">
          <label class="field">${tr('<span>codex コマンドのパス</span>')}<input id="sCodex" value="${esc(s.codexPath || 'codex')}" /></label>
          <label class="field">${tr('<span>モデル（空なら既定）</span>')}<input id="sCodexModel" placeholder="${tr('例: gpt-5-codex')}" value="${esc(s.codexModel || '')}" /></label>
        </div>`)}
      ${agentConfigHtml('antigravity', s, `
        <div class="row">
          <label class="field">${tr('<span>agy コマンドのパス</span>')}<input id="sAntigravity" value="${esc(s.antigravityPath || 'agy')}" /></label>
          <label class="field">${tr('<span>モデル（空なら既定）</span>')}<input id="sAntigravityModel" placeholder="${tr('例: gemini-4-argon-high')}" value="${esc(s.antigravityModel || '')}" /></label>
        </div>`)}
      ${agentConfigHtml('gemini', s, `
        <small class="muted s-note">${tr('Gemini CLI は、2026年6月18日で Google AI Pro / Ultra と無料の個人アカウントでは使えなくなりました。有料の API キーや Gemini Code Assist の Standard / Enterprise なら使えます。個人のアカウントでは Antigravity CLI を使ってください。')}</small>
        <div class="row">
          <label class="field">${tr('<span>gemini コマンドのパス</span>')}<input id="sGemini" value="${esc(s.geminiPath || 'gemini')}" /></label>
          <label class="field">${tr('<span>モデル（空なら既定）</span>')}<input id="sGeminiModel" placeholder="${tr('例: gemini-2.5-pro')}" value="${esc(s.geminiModel || '')}" /></label>
        </div>`)}
      ${agentConfigHtml('cursor', s, `
        <div class="row">
          <label class="field">${tr('<span>cursor-agent コマンドのパス</span>')}<input id="sCursor" value="${esc(s.cursorPath || 'cursor-agent')}" /></label>
          <label class="field">${tr('<span>モデル（空なら既定）</span>')}<input id="sCursorModel" placeholder="${tr('例: gpt-5 / sonnet-4.5')}" value="${esc(s.cursorModel || '')}" /></label>
        </div>`)}
      ${EXTRA_AGENT_CFG.map(([a, cmd, example]) => agentConfigHtml(a, s, `
        <div class="row">
          <label class="field">${tr('<span>{cmd} コマンドのパス</span>', { cmd })}<input id="s_${a}Path" value="${esc(s[`${a}Path`] || cmd)}" /></label>
          <label class="field">${tr('<span>モデル（空なら既定）</span>')}<input id="s_${a}Model" placeholder="${esc(tr('例: {model}', { model: example }))}" value="${esc(s[`${a}Model`] || '')}" /></label>
        </div>`)).join('')}
      <small class="muted s-note">${tr('Claude Code・Codex・Cursor は、自動で許可されない操作をカードで承認できます（「毎回確認する」でも、Cursor のファイル編集は承認なしで書かれます。Codex の「ファイル編集は自動」は、worktree の sandbox の中のコマンドも承認なしで動きます）。Antigravity / Gemini はカードでの承認に対応していないため、権限モードに合わせて CLI 側で許可します（計画だけ → 読み取りのみ、すべて自動で許可 → 確認なし、それ以外 → ファイル編集だけ自動で許可）。')}</small>
      <div class="field model-tiers-field"><span>${tr('モデルの段階（タスクに合わせてモデルを選ぶときに使う）')}</span><div id="sModelTiers" class="model-tiers"><small class="muted">${tr('読み込んでいます…')}</small></div>
        <small>${tr('エージェントごとに「安い / ふつう / 強い」のモデルを自動で判定して覚えます（Claude Code は haiku / sonnet / opus。ほかのエージェントは、エージェント自身に使えるモデルを聞いて決めます）。')}</small></div>
      <label class="check"><input type="checkbox" id="sModelTierCheck" ${s.modelTierCheck === true ? 'checked' : ''} /> ${tr('モデルの段階を定期的に判定し直す（新しいモデルが出たら入れ替える）')}</label>
      <label class="field"><span>${esc(tr('定期チェックの間隔（日）'))}</span><input id="sModelTierDays" type="number" min="1" max="365" step="1" value="${esc(String(s.modelTierCheckDays || 7))}" /></label>
      <small class="muted s-note">${tr('OpenCode・Copilot CLI・Amp・Pi・Droid もカードでの承認に対応していないため、権限モードに合わせて CLI 側で許可します（確認が要る操作は、その場で断られます）。「すべて自動で許可」以外では、コマンドは動きません（「計画だけ」と、Droid の「毎回確認する」は読み取りのみ）。テストなどのコマンドも動かしたいときは「すべて自動で許可」を選んでください。Amp を動かすには、環境変数 AMP_API_KEY が要ります。')}</small>`,
    custom: `<div class="field" id="sCustomField">
        <div id="sCustomList" class="ca-list"></div>
        <div id="sCustomForm" class="ca-form" hidden></div>
        <div><button class="btn small" id="sCustomAdd" type="button">${tr('＋ カスタムエージェントを追加')}</button></div>
        <small>${tr('元にするエージェント（CLI）とモデルに、プロフィール（名前・アイコンと色・説明・振る舞いの指示）を持たせます。タスク・会話を作るときの「エージェント」の欄、Pipelineの工程、競争で選べます。振る舞いの指示は、最初の指示の前に付けて渡します。')}</small></div>`,
    orchestration: `<small class="muted s-note">${tr('Pipeline と競争は、どちらもいくつでも作れます。タスクを作るときの「エージェント」の欄で、1つのエージェント・カスタムエージェント・Pipeline・競争から1つを選びます。最初から選んでおくものは、「タスクの既定」の「新しいタスク・会話で最初から選んでおくもの」で決めます。')}</small>
      <div class="field" id="sRelayField">${tr('<span>{v1}Pipeline（いくつでも作れます）</span>', { v1: (icon('pipeline')) })}
        <div id="sRelayList" class="pl-list"></div>
        <div id="sRelayExport" class="ca-form" hidden></div>
        <div class="pl-tools">
          <button class="btn small" id="sRelayAdd" type="button">${tr('＋ Pipelineを追加')}</button>
          <button class="btn small" id="sRelayImport" type="button">${tr('インポート（.json / .zip）')}</button>
          <button class="btn small" id="sRelayBundle" type="button">${tr('まとめてエクスポート（zip）')}</button>
        </div>
        <small>${tr('工程（エージェントと担当の説明）を線でつなぎ、分岐（if）・ループ・並列を組めます。工程が終わるたびに変更をコミットし、最後の報告と一緒に次の工程へ渡します。タスクを作るときに、どの Pipeline で動かすかを選べます。<br />\n        「エクスポート」は Pipeline 1つを .json に、「まとめてエクスポート」は選んだ Pipeline とカスタムエージェントを zip にします。インポートは .json か zip を選びます（同じ中身のカスタムエージェントがあればそれを使い、なければ足します）。Pipeline の一覧の変更は、すぐに保存します。')}</small></div>
      <div class="field" id="sCompeteField">${tr('<span>{v1}競争（いくつでも作れます）</span>', { v1: (icon('flag')) })}
        <div id="sCompeteList" class="pl-list"></div>
        <div class="pl-tools"><button class="btn small" id="sCompeteAdd" type="button">${tr('＋ 競争を追加')}</button></div>
        <small>${tr('競争ごとに、同じタスクを解かせるエージェントを2つ以上選びます。使うエージェントにチェックを付けたものと、このプロジェクトのカスタムエージェントから選べます。競争の一覧の変更は「保存」で保存します。')}</small></div>`,
    about: `${aboutSectionHtml()}`,
  };
  // 描き直しても（元に戻す・タブの切り替え）、見ていた節から動かさない
  const scrollTop = $('settingsMain')?.scrollTop || 0;
  // 見出しの横の印（ボードの列は、いつもリポジトリのファイルに書く）
  const titleBadge = { columns: `<span class="scope-badge shared" title="${tr('リポジトリの .worktree-kanban/board.json に保存します。コミットすると、チームのほかの人の PC でも同じ列になります')}">${icon('users')}${tr('チームで共有中')}</span>` };
  const sectionHtml = ({ id, label }) => `<section id="settings-${id}" class="settings-section" data-section="${id}"><h2 class="settings-title">${esc(label)}${titleBadge[id] || ''}</h2>${sections[id]}</section>`;
  // タブごとの説明。どこに効いて、どこに保存するか
  const scopeIntro = {
    app: `<div class="scope-intro">${icon('globe')}<div><b>${tr('すべてのリポジトリ共通の設定')}</b><small>${tr('ここの設定は、開いているどのリポジトリでも同じです。この PC に保存します。')}</small></div></div>`,
    repo: projectName
      ? `<div class="scope-intro scope-intro-repo">${icon('folder')}<div><b>${tr('{name} だけの設定', { name: `<code>${esc(projectName)}</code>` })}</b><small>${tr('ここの設定は、このリポジトリにだけ効きます。上のリポジトリのタブを切り替えると、そのリポジトリの設定に変わります。初めて開いたリポジトリは初期値から始まります。')}</small><div class="scope-legend"><small>${tr('項目の横の印:')}</small><small><span class="scope-badge shared">${icon('users')}${tr('チームで共有中')}</span> ${tr('リポジトリのファイルの値を使っています')}</small><small><span class="scope-badge override">${icon('monitor')}${tr('この PC で上書き')}</span> ${tr('ファイルの値の代わりに、この PC の値を使っています')}</small></div></div></div>`
      : `<div class="scope-intro scope-intro-repo">${icon('folder')}<div><b>${tr('リポジトリごとの設定')}</b><small>${tr('リポジトリを開いていません。ボードでリポジトリを開くと、ここでそのリポジトリの設定を変えられます。')}</small></div></div>`,
  };
  const scope = AppView.normalizeSettingsScope(settingsScope);
  const scopeHtml = (sc) =>
    `<div class="settings-scope${sc === scope ? '' : ' hidden'}" data-scope="${sc}">${scopeIntro[sc]}${AppView.SETTINGS_NAV.filter((g) => g.scope === sc).flatMap((g) => g.items).map(sectionHtml).join('')}</div>`;
  const tabLabel = {
    app: `${icon('globe')}<span>${tr('すべてのリポジトリ共通')}</span>`,
    repo: `${icon('folder')}<span>${projectName ? tr('このリポジトリ（{name}）', { name: esc(projectName) }) : tr('このリポジトリ')}</span>`,
  };
  $('settingsView').innerHTML = `<div id="settingsTabs" class="settings-tabs" role="tablist" aria-label="${tr('設定の範囲')}">${AppView.SETTINGS_SCOPES.map((sc) => `<button type="button" class="settings-tab${sc === scope ? ' active' : ''}" role="tab" data-scope="${sc}" aria-selected="${sc === scope}">${tabLabel[sc]}</button>`).join('')}</div>
    <div class="settings-body">
      <nav id="settingsNav" class="settings-nav" aria-label="${tr('設定の項目')}">${AppView.settingsNavHtml(icon, scope)}</nav>
      <div id="settingsMain" class="settings-main">
        <div class="settings-content">${AppView.SETTINGS_SCOPES.map(scopeHtml).join('')}</div>
        <div class="settings-actions"><small class="muted">${tr('「保存」で、両方のタブの変更をまとめて保存します')}</small><button class="btn ghost" id="sCancel">${tr('元に戻す')}</button><button class="btn primary" id="sOk">${tr('保存')}</button></div>
      </div>
    </div>`;
  settingsViewKey = viewKey;
  // ダイアログの操作を待つ間に、画面を離れたりプロジェクトが変わったりしたら、この描画の値では保存も描き直しもしない
  const isStale = () => settingsViewKey !== viewKey;
  // 選んでいないタブの節は隠れているので、現在地の判定には入れない
  settingsNav = AppView.bindSettingsNav({
    nav: $('settingsNav'),
    scroller: $('settingsMain'),
    section: (id) => {
      const el = $(`settings-${id}`);
      return el && !el.closest('.settings-scope.hidden') ? el : null;
    },
  });
  $('settingsTabs').querySelectorAll('[data-scope]').forEach((b) => (b.onclick = () => showSettingsScope(b.dataset.scope)));
  bindAboutSection($('settings-about'));
  bindFxSettings();
  if ($('sPlayOpen')) $('sPlayOpen').onclick = openAchievements;
  // ボードの列とレーン（保存は「保存」ボタンとは別。変換の結果を確かめてから、その場で書く）
  ColumnsEditor.render($('sColumnsBox'), state.board.boardColumns);

  // Pipeline の一覧（追加・編集・削除・インポートは、その場で保存する）
  let flows = JSON.parse(JSON.stringify(pipelines(s)));
  let flowDefId = (defaultPipeline(s) || {}).id || '';
  // 画面でチェックを付けている「使うエージェント」
  const using = () => AGENTS.map((x) => x[0]).filter((a) => document.querySelector(`.sUse[value="${a}"]`)?.checked);
  // 競争の一覧（保存するまでは、この画面の中の写しを変える）
  let comps = JSON.parse(JSON.stringify(competes(s)));
  const drawAgents = () => {
    const on = using();
    const list = on.length ? on : ['claude'];
    // Claude Code だけの設定は、使うときだけ出す
    for (const id of ['sAllowed', 'sDeleteSessions']) $(id)?.closest('label')?.classList.toggle('hidden', !on.includes('claude'));
    drawDefaultAgent();
    drawCompetes();
  };
  // 最初から選んでおくもの
  // （このプロジェクトのカスタムエージェント・Pipeline・競争も選べる。元の CLI を使わない設定のものは選べない）
  const drawDefaultAgent = () => {
    if (isStale()) return;
    const on = using();
    const list = on.length ? on : ['claude'];
    const dsel = $('sDefaultAgent');
    const cur = dsel.value || s.defaultAgent || defaultAgentRef(s);
    const usable = cas.filter((ca) => list.includes(ca.agent));
    const dOpt = (v, label) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
    const group = (label, opts) => (opts ? `<optgroup label="${esc(label)}">${opts}</optgroup>` : '');
    dsel.innerHTML =
      group(tr('エージェント'), list.map((a) => dOpt(a, agentLabel(a))).join('')) +
      group(tr('カスタムエージェント'), usable.map((ca) => dOpt(CUSTOM_PREFIX + ca.id, whoLabel(ca.agent, ca))).join('')) +
      group('Pipeline', flows.map((p) => dOpt(RELAY_PREFIX + p.id, p.name || 'Pipeline')).join('')) +
      group(tr('競争'), comps.map((x) => dOpt(COMPETE_PREFIX + x.id, x.name || tr('競争'))).join(''));
    if (![...dsel.options].some((o) => o.value === cur)) dsel.value = list[0];
  };
  // 画面の競争の欄の入力を comps に写す（使わない設定のエージェント・カスタムエージェントの選択は覚えておく）
  const readCompetes = () => {
    const box = $('sCompeteList');
    if (!box) return;
    box.querySelectorAll('[data-cp]').forEach((el) => {
      const x = comps[Number(el.dataset.cp)];
      if (!x) return;
      const shownA = [...el.querySelectorAll('.cpAgent')].map((cb) => cb.value);
      const shownC = [...el.querySelectorAll('.cpCustom')].map((cb) => cb.value);
      x.name = el.querySelector('.cpName').value.trim();
      x.agents = [...el.querySelectorAll('.cpAgent:checked')].map((cb) => cb.value).concat((x.agents || []).filter((a) => !shownA.includes(a)));
      x.customAgents = [...el.querySelectorAll('.cpCustom:checked')].map((cb) => cb.value).concat((x.customAgents || []).filter((id) => !shownC.includes(id) && cas.some((ca) => ca.id === id)));
    });
  };
  const newCompeteId = () => {
    let id;
    do id = `k${Math.random().toString(16).slice(2, 10)}`;
    while (comps.some((x) => x.id === id));
    return id;
  };
  const newCompeteName = (base) => {
    let name = base;
    for (let n = 2; comps.some((x) => x.name === name); n++) name = `${base} ${n}`;
    return name;
  };
  const drawCompetes = () => {
    if (isStale()) return;
    readCompetes();
    const on = using();
    const list = on.length ? on : ['claude'];
    const usableCas = cas.filter((ca) => list.includes(ca.agent));
    $('sCompeteList').innerHTML = comps.length
      ? comps
          .map((x, i) => {
            const n = (x.agents || []).filter((a) => list.includes(a)).length + (x.customAgents || []).filter((id) => usableCas.some((ca) => ca.id === id)).length;
            return `<div class="pl-item cp-item" data-cp="${i}">
              <div class="pl-head"><b>${icon('flag')}</b><input class="cpName" maxlength="30" placeholder="${esc(tr('競争の名前'))}" value="${esc(x.name || '')}" />
                <div class="pl-acts">
                  <button class="btn small ghost" type="button" data-cp-copy="${i}">${tr('複製')}</button>
                  <button class="btn small danger" type="button" data-cp-del="${i}">${tr('削除')}</button>
                </div></div>
              <div class="check-row">${list.map((a) => `<label class="check"><input type="checkbox" class="cpAgent" value="${a}" ${(x.agents || []).includes(a) ? 'checked' : ''} /> ${agentIcon(a)}${esc(agentLabel(a))}</label>`).join('')}${usableCas.map((ca) => `<label class="check"><input type="checkbox" class="cpCustom" value="${esc(ca.id)}" ${(x.customAgents || []).includes(ca.id) ? 'checked' : ''} /> ${personaIcon(ca, ca.agent)}${esc(whoLabel(ca.agent, ca))}</label>`).join('')}</div>
              ${n < 2 ? `<div class="relay-sum-err small">${icon('alert')}${tr('2つ以上選ぶと、タスクを作るときに選べます')}</div>` : ''}
            </div>`;
          })
          .join('')
      : tr('<div class="muted small">まだありません</div>');
    const box = $('sCompeteList');
    box.querySelectorAll('input').forEach((el) => (el.onchange = () => (readCompetes(), drawCompetes(), drawDefaultAgent())));
    box.querySelectorAll('[data-cp-copy]').forEach((b) => (b.onclick = () => {
      readCompetes();
      const x = comps[Number(b.dataset.cpCopy)];
      comps.push({ ...JSON.parse(JSON.stringify(x)), id: newCompeteId(), name: newCompeteName(tr('{v1} のコピー', { v1: x.name || tr('競争') })) });
      drawCompetes();
      drawDefaultAgent();
    }));
    box.querySelectorAll('[data-cp-del]').forEach((b) => (b.onclick = () => {
      readCompetes();
      const x = comps[Number(b.dataset.cpDel)];
      if (!confirm(tr('競争「{v1}」を削除しますか？（「保存」を押すまでは、元に戻せます。作ってあるタスクは、そのまま動きます）', { v1: x.name || tr('競争') }))) return;
      comps.splice(Number(b.dataset.cpDel), 1);
      drawCompetes();
      drawDefaultAgent();
    }));
  };
  // ---- カスタムエージェント（保存するまでは、この画面の中の写しを変える） ----
  let cas = JSON.parse(JSON.stringify(customAgents(s)));
  const newCaId = () => {
    let id;
    do id = `ca${Math.random().toString(16).slice(2, 10)}`;
    while (cas.some((x) => x.id === id));
    return id;
  };
  const drawCustomList = () => {
    $('sCustomList').innerHTML = cas.length
      ? cas
          .map(
            (ca, i) => `<div class="ca-item" style="--pc:${esc(ca.color || '#6366f1')}">
              ${personaIcon(ca, ca.agent)}
              <div class="ca-main"><b>${esc(ca.name)}</b> <span class="muted small">${agentIcon(ca.agent)}${esc(agentLabel(ca.agent))}${ca.model ? ` / ${esc(ca.model)}` : ''}${using().includes(ca.agent) ? '' : tr('（使わない設定）')}</span>
                ${ca.description ? `<div class="small">${esc(ca.description)}</div>` : ''}
                ${ca.instruction ? `<div class="muted small rs-inst">${esc(ca.instruction)}</div>` : ''}</div>
              <div class="ca-acts"><button class="btn small" type="button" data-ca-edit="${i}">${tr('編集')}</button><button class="btn small danger" type="button" data-ca-del="${i}">${tr('削除')}</button></div>
            </div>`,
          )
          .join('')
      : tr('<div class="muted small">まだありません</div>');
    $('sCustomList').querySelectorAll('[data-ca-edit]').forEach((b) => (b.onclick = () => openCustomForm(Number(b.dataset.caEdit))));
    $('sCustomList').querySelectorAll('[data-ca-del]').forEach((b) => {
      b.onclick = () => {
        const ca = cas[Number(b.dataset.caDel)];
        const used = flows.some((p) => PipelinePack.usedCustomIds(p.flow).includes(ca.id));
        if (!confirm(`${tr('カスタムエージェント「{v1}」を削除しますか？{v2}\n（作ってあるタスクは、そのまま動きます）', { v1: (ca.name), v2: (used ? tr('\nPipelineの工程で使っています。削除すると、その工程を選び直すまでPipelineを始められません。') : '') })}`)) return;
        readCompetes();
        cas.splice(Number(b.dataset.caDel), 1);
        for (const x of comps) x.customAgents = (x.customAgents || []).filter((id) => id !== ca.id);
        $('sCustomForm').hidden = true;
        redrawCustom();
      };
    });
  };
  const redrawCustom = () => {
    if (isStale()) return;
    drawCustomList();
    drawRelay();
    drawAgents();
  };
  // 追加（index が null）・編集のフォーム
  const openCustomForm = (index) => {
    const cur = index === null ? { id: '', name: '', icon: '', color: '#6366f1', description: '', instruction: '', agent: using()[0] || 'claude', model: '' } : cas[index];
    const box = $('sCustomForm');
    box.hidden = false;
    box.innerHTML = `<h4>${index === null ? tr('カスタムエージェントを追加') : `${tr('「{v1}」を編集', { v1: (esc(cur.name)) })}`}</h4>
      <div class="row ca-row3">
        <label class="field">${tr('<span>名前</span>')}<input id="caName" maxlength="30" placeholder="${tr('例: 慎重なレビュアー')}" value="${esc(cur.name)}" /></label>
        <label class="field">${tr('<span>アイコン（絵文字）</span>')}<input id="caIcon" maxlength="8" placeholder="${tr('絵文字か1文字')}" value="${esc(cur.icon || '')}" /></label>
        <label class="field">${tr('<span>色</span>')}<input id="caColor" type="color" value="${esc(cur.color || '#6366f1')}" /></label>
      </div>
      <label class="field">${tr('<span>説明（役割の一言）</span>')}<input id="caDesc" maxlength="200" placeholder="${tr('例: セキュリティとテストの抜けを重点的に見る')}" value="${esc(cur.description || '')}" /></label>
      <div class="row">
        <label class="field">${tr('<span>元にするエージェント</span>')}<select id="caAgent">${AGENTS.map(([a, l]) => `<option value="${a}" ${a === cur.agent ? 'selected' : ''}>${esc(l)}${using().includes(a) ? '' : tr('（使わない設定）')}</option>`).join('')}</select></label>
        <label class="field">${tr('<span>モデル（空なら設定の既定）</span>')}<input id="caModel" list="caModelList" autocomplete="off" spellcheck="false" value="${esc(cur.model || '')}" /><datalist id="caModelList"></datalist></label>
      </div>
      <label class="field">${tr('<span>振る舞いの指示（性格・やり方。最初の指示の前に付けます）</span>')}<textarea id="caInst" rows="5" maxlength="4000" placeholder="${tr('例: 変更は小さく保ち、直す前に必ず理由を説明してください。テストが通るまで完了にしないでください。')}">${esc(cur.instruction || '')}</textarea></label>
      <div class="ca-preview" id="caPreview"></div>
      <div class="modal-actions"><button class="btn ghost small" id="caCancel" type="button">${tr('やめる')}</button><button class="btn primary small" id="caOk" type="button">${index === null ? tr('追加') : tr('決定')}</button></div>`;
    const read = () => ({
      id: cur.id || newCaId(),
      name: $('caName').value.trim(),
      icon: $('caIcon').value.trim(),
      color: $('caColor').value,
      description: $('caDesc').value.trim(),
      instruction: $('caInst').value.trim(),
      agent: $('caAgent').value,
      model: $('caModel').value.trim(),
    });
    const preview = () => {
      const v = read();
      $('caModelList').innerHTML = (MODEL_SUGGEST[v.agent] || []).map((m) => `<option value="${esc(m)}"></option>`).join('');
      $('caModel').placeholder = settingsModel(v.agent) ? `${tr('例: {v1}（設定の既定）', { v1: (settingsModel(v.agent)) })}` : `${tr('例: {v1}', { v1: ((MODEL_SUGGEST[v.agent] || [])[0] || '') })}`;
      $('caPreview').innerHTML = `<span class="orch-chip agent persona" style="--pc:${esc(v.color)}">${personaIcon(v, v.agent)}${esc(whoLabel(v.agent, { ...v, name: v.name || tr('（名前）') }))}</span>`;
    };
    box.querySelectorAll('input, select, textarea').forEach((el) => (el.oninput = el.onchange = preview));
    preview();
    $('caName').focus();
    $('caCancel').onclick = () => (box.hidden = true);
    $('caOk').onclick = () => {
      const v = read();
      if (!v.name) return toast(tr('名前を入れてください'));
      if (v.model && !/^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]*$/.test(v.model)) return toast(`${tr('モデル名に使えない文字が入っています: {v1}', { v1: (v.model) })}`);
      if (cas.some((x, i) => i !== index && x.name === v.name)) return toast(`${tr('「{v1}」という名前のカスタムエージェントはもうあります', { v1: (v.name) })}`);
      if (index === null) cas.push(v);
      else cas[index] = v;
      box.hidden = true;
      redrawCustom();
    };
  };
  $('sCustomAdd').onclick = () => openCustomForm(null);
  // ---- Pipeline の一覧 ----
  const saveFlows = async (msg, extra = {}) => {
    // フローチャートの編集中にプロジェクトが変わったら（遠隔操作の切断など）、前のプロジェクトの一覧を保存しない
    if (isStale()) {
      toast(tr('プロジェクトが変わったので保存しませんでした'));
      return false;
    }
    const r = await runBusy(msg, () => api.updateSettings({ relayFlows: flows, relayFlowId: flowDefId, customAgents: cas, ...extra }), tr('保存しました'));
    if (!r) return false;
    Object.assign(state.board.settings, r);
    flows = JSON.parse(JSON.stringify(r.relayFlows || flows));
    flowDefId = r.relayFlowId || flowDefId;
    if (Array.isArray(r.customAgents)) cas = JSON.parse(JSON.stringify(r.customAgents));
    drawDefaultAgent();
    return true;
  };
  // 名前を入れてもらう（Electron では prompt() が使えないので、一覧の下に入力欄を出す）。やめたら null
  const askName = (title, initial, okLabel) =>
    new Promise((resolve) => {
      const box = $('sRelayExport');
      box.hidden = false;
      box.innerHTML = `<h4>${esc(title)}</h4>
        <label class="field">${tr('<span>名前（{v1}文字まで）</span>', { v1: (PipelinePack.PIPELINE_NAME_MAX) })}<input id="plName" maxlength="${PipelinePack.PIPELINE_NAME_MAX}" value="${esc(initial)}" /></label>
        <div class="modal-actions"><button class="btn ghost small" id="plCancel" type="button">${tr('やめる')}</button><button class="btn primary small" id="plOk" type="button">${esc(okLabel)}</button></div>`;
      const done = (v) => {
        box.hidden = true;
        resolve(v);
      };
      $('plName').focus();
      $('plName').select();
      $('plName').onkeydown = (e) => {
        if (e.key === 'Enter' && !e.isComposing) (e.preventDefault(), $('plOk').click());
      };
      $('plCancel').onclick = () => done(null);
      $('plOk').onclick = () => {
        const v = $('plName').value.trim();
        if (!v) return toast(tr('名前を入れてください'));
        done(v);
      };
    });
  const newFlowName = (base) => PipelinePack.uniqueName(base, new Set(flows.map((p) => p.name)), PipelinePack.PIPELINE_NAME_MAX);
  const newFlowId = () => {
    let id;
    do id = `p${Math.random().toString(16).slice(2, 10)}`;
    while (flows.some((x) => x.id === id));
    return id;
  };
  const editFlow = (i) =>
    FlowEditor.open({
      flow: flows[i].flow || { nodes: [], edges: [] },
      agents: AGENTS,
      enabled: using(),
      customAgents: cas,
      modelSuggest: MODEL_SUGGEST,
      defaultAgent: (() => {
        const v = $('sDefaultAgent').value;
        const ca = isCustomRef(v) ? findCustomAgent(v, cas) : null;
        return ca ? ca.agent : AGENTS.some((x) => x[0] === v) ? v : using()[0];
      })(),
      generate: (request, flow, agent) => api.generateFlow({ request, flow, agent, enabled: using(), customAgents: cas }),
      onSave: async (flow) => {
        // 工程で選んだカスタムエージェントも一緒に保存する（この画面で追加したばかりのものを使えるように）
        const id = flows[i].id;
        const prev = flows[i].flow;
        flows[i].flow = flow;
        if (!(await saveFlows(tr('フローチャートを保存しています…')))) {
          const j = flows.findIndex((p) => p.id === id);
          if (j >= 0) flows[j].flow = prev;
          return false;
        }
        drawRelay();
        return true;
      },
    });
  // Pipeline 1つを .json に書き出す
  const exportOne = async (p) => {
    const data = PipelinePack.toBase64(new TextEncoder().encode(PipelinePack.exportPipelineJson(p)));
    const used = PipelinePack.usedCustomIds(p.flow).filter((id) => cas.some((x) => x.id === id));
    const r = await run(() => api.saveFile({ name: `${PipelinePack.safeFileName(p.name)}.pipeline`, data, ext: 'json' }));
    if (r) toast(`${tr('エクスポートしました{v1}', { v1: (used.length ? tr('（カスタムエージェントの工程があります。ほかのプロジェクトで使うときは「まとめてエクスポート」で一緒に書き出してください）') : '') })}`, 'ok');
  };
  // まとめてエクスポート: 書き出す Pipeline とカスタムエージェントを選んで zip にする
  const openBundle = (preset) => {
    const box = $('sRelayExport');
    const selP = new Set(preset ? [preset] : flows.map((p) => p.id));
    const usedBy = () => new Set(flows.filter((p) => selP.has(p.id)).flatMap((p) => PipelinePack.usedCustomIds(p.flow)));
    const selC = new Set([...usedBy()].filter((id) => cas.some((x) => x.id === id)));
    box.hidden = false;
    const draw = () => {
      const used = usedBy();
      box.innerHTML = `<h4>${tr('まとめてエクスポート（zip）')}</h4>
        <div class="field"><span>Pipeline</span><div class="check-row">${flows.map((p) => `<label class="check"><input type="checkbox" class="bxP" value="${esc(p.id)}" ${selP.has(p.id) ? 'checked' : ''} /> ${esc(p.name)}</label>`).join('')}</div></div>
        <div class="field">${tr('<span>カスタムエージェント</span>')}<div class="check-row">${cas.length ? cas.map((ca) => `<label class="check"><input type="checkbox" class="bxC" value="${esc(ca.id)}" ${selC.has(ca.id) ? 'checked' : ''} /> ${personaIcon(ca, ca.agent)}${esc(ca.name)}${used.has(ca.id) ? tr(' <span class="muted small">（工程で使用）</span>') : ''}</label>`).join('') : tr('<span class="muted small">まだありません</span>')}</div>
        ${[...used].some((id) => cas.some((x) => x.id === id) && !selC.has(id)) ? `<small class="relay-sum-err">${tr('{v1}工程で使っているカスタムエージェントを外すと、取り込んだ先でその工程のエージェントを選び直すことになります', { v1: (icon('alert')) })}</small>` : ''}</div>
        <div class="modal-actions"><button class="btn ghost small" id="bxCancel" type="button">${tr('やめる')}</button><button class="btn primary small" id="bxOk" type="button">${tr('zip でエクスポート')}</button></div>`;
      box.querySelectorAll('.bxP').forEach((cb) => (cb.onchange = () => {
        if (cb.checked) {
          selP.add(cb.value);
          // 選んだ Pipeline の工程が使うカスタムエージェントにも、チェックを付ける
          for (const id of PipelinePack.usedCustomIds((flows.find((p) => p.id === cb.value) || {}).flow)) if (cas.some((x) => x.id === id)) selC.add(id);
        } else selP.delete(cb.value);
        draw();
      }));
      box.querySelectorAll('.bxC').forEach((cb) => (cb.onchange = () => ((cb.checked ? selC.add(cb.value) : selC.delete(cb.value)), draw())));
      $('bxCancel').onclick = () => (box.hidden = true);
      $('bxOk').onclick = async () => {
        const ps = flows.filter((p) => selP.has(p.id));
        const cs = cas.filter((ca) => selC.has(ca.id));
        if (!ps.length && !cs.length) return toast(tr('エクスポートするものを選んでください'));
        const data = PipelinePack.toBase64(PipelinePack.exportBundleZip({ pipelines: ps, customAgents: cs }));
        const name = ps.length === 1 ? PipelinePack.safeFileName(ps[0].name) : 'pipelines';
        const r = await run(() => api.saveFile({ name, data, ext: 'zip' }));
        if (r) {
          box.hidden = true;
          toast(`${tr('Pipeline {v1} 個・カスタムエージェント {v2} 個をエクスポートしました', { v1: (ps.length), v2: (cs.length) })}`, 'ok');
        }
      };
    };
    draw();
  };
  // インポート: .json（Pipeline 1つ）か zip（Pipeline とカスタムエージェント）を読んで、一覧に足す
  const importFlows = async () => {
    const f = await run(() => api.openFile());
    if (!f) return;
    let parsed;
    try {
      parsed = await PipelinePack.parseImport(f.name, PipelinePack.fromBase64(f.data));
    } catch (e) {
      return toast(e.message || String(e));
    }
    let m;
    try {
      m = PipelinePack.mergeImport({ relayFlows: flows, customAgents: cas }, parsed);
    } catch (e) {
      return toast(e.message || String(e));
    }
    const lines = [`${tr('「{v1}」から取り込みます。', { v1: (f.name) })}`];
    if (m.addedPipelines.length) lines.push(`Pipeline: ${m.addedPipelines.join(tr('、'))}`);
    if (m.addedAgents.length) lines.push(`${tr('カスタムエージェント（追加）: {v1}', { v1: (m.addedAgents.join(tr('、'))) })}`);
    if (m.reusedAgents.length) lines.push(`${tr('カスタムエージェント（同じものがあるので、それを使う）: {v1}', { v1: (m.reusedAgents.join(tr('、'))) })}`);
    if (m.missing.length) lines.push(`
${tr('カスタムエージェントが見つからない工程があります（取り込んだあと、フローチャートで選び直してください）: {v1}', { v1: (m.missing.join(tr('、'))) })}`);
    if (parsed.skipped.length) lines.push(`
${tr('読めなかったファイル: {v1}', { v1: (parsed.skipped.join(tr('、'))) })}`);
    if (!m.addedPipelines.length && !m.addedAgents.length) return toast(`${tr('取り込むものはありません（同じカスタムエージェントがもうあります）')}`);
    if (!confirm(lines.join('\n'))) return;
    const before = { flows, cas };
    flows = m.relayFlows;
    cas = m.customAgents;
    if (!(await saveFlows(tr('取り込んでいます…')))) {
      flows = before.flows;
      cas = before.cas;
    }
    redrawCustom();
  };
  // Pipelineのフローの要約（工程の並びと、分岐・並列・ループの数）と、Pipeline ごとの操作
  const drawRelay = () => {
    if (isStale()) return;
    $('sRelayList').innerHTML = flows
      .map(
        (p, i) => `<div class="pl-item">
          <div class="pl-head"><b>${icon('pipeline')}${esc(p.name)}</b>
            <div class="pl-acts">
              <button class="btn small" type="button" data-pl-edit="${i}">${tr('フローチャートを編集')}</button>
              <button class="btn small ghost" type="button" data-pl-rename="${i}">${tr('名前')}</button>
              <button class="btn small ghost" type="button" data-pl-copy="${i}">${tr('複製')}</button>
              <button class="btn small ghost" type="button" data-pl-export="${i}">${tr('エクスポート')}</button>
              <button class="btn small ghost" type="button" data-pl-bundle="${i}" title="${tr('この Pipeline と、工程で使うカスタムエージェントを zip にします')}">zip</button>
              ${flows.length > 1 ? `<button class="btn small danger" type="button" data-pl-del="${i}">${tr('削除')}</button>` : ''}
            </div></div>
          <div class="relay-summary">${relayFlowSummaryHtml(p.flow, using(), cas)}</div>
        </div>`,
      )
      .join('');
    const on = (attr, fn) => $('sRelayList').querySelectorAll(`[data-${attr}]`).forEach((b) => (b.onclick = () => fn(Number(b.getAttribute(`data-${attr}`)))));
    on('pl-edit', editFlow);
    on('pl-export', (i) => exportOne(flows[i]));
    on('pl-bundle', (i) => openBundle(flows[i].id));
    on('pl-rename', async (i) => {
      const v = await askName(`${tr('「{v1}」の名前を変える', { v1: (flows[i].name) })}`, flows[i].name, tr('決定'));
      if (v == null) return;
      const name = [...v].slice(0, PipelinePack.PIPELINE_NAME_MAX).join('').trim();
      if (flows.some((p, j) => j !== i && p.name === name)) return toast(`${tr('「{v1}」という名前の Pipeline はもうあります', { v1: (name) })}`);
      const prev = flows[i].name;
      flows[i].name = name;
      if (!(await saveFlows(tr('名前を変えています…')))) flows[i].name = prev;
      drawRelay();
    });
    on('pl-copy', async (i) => {
      flows.push({ id: newFlowId(), name: newFlowName(`${tr('{v1} のコピー', { v1: (flows[i].name) })}`), flow: JSON.parse(JSON.stringify(flows[i].flow)) });
      if (!(await saveFlows(tr('複製しています…')))) flows.pop();
      drawRelay();
    });
    on('pl-del', async (i) => {
      const p = flows[i];
      if (!confirm(`${tr('Pipeline「{v1}」を削除しますか？\n（作ってあるタスクは、そのまま動きます）', { v1: (p.name) })}`)) return;
      const before = { flows: [...flows], flowDefId };
      flows.splice(i, 1);
      if (flowDefId === p.id) flowDefId = flows[0].id;
      if (!(await saveFlows(tr('削除しています…')))) ({ flows, flowDefId } = before);
      drawRelay();
    });
  };
  $('sCompeteAdd').onclick = () => {
    readCompetes();
    comps.push({ id: newCompeteId(), name: newCompeteName(tr('競争')), agents: using().slice(0, 2), customAgents: [] });
    drawCompetes();
    drawDefaultAgent();
    $('sCompeteList').querySelector(`[data-cp="${comps.length - 1}"] .cpName`)?.focus();
  };
  $('sRelayAdd').onclick = async () => {
    const v = await askName(tr('Pipelineを追加'), newFlowName('Pipeline'), tr('追加してフローチャートを編集'));
    if (v == null) return;
    const name = [...v].slice(0, PipelinePack.PIPELINE_NAME_MAX).join('').trim();
    if (flows.some((p) => p.name === name)) return toast(`${tr('「{v1}」という名前の Pipeline はもうあります', { v1: (name) })}`);
    // 新しい Pipeline は「実装 → レビュー」から始める（既定の Pipeline の形をまねず、初めの形にする）
    flows.push({ id: newFlowId(), name, flow: null });
    if (!(await saveFlows(tr('Pipeline を追加しています…')))) flows.pop();
    drawRelay();
    const i = flows.findIndex((p) => p.name === name);
    if (i >= 0) editFlow(i);
  };
  $('sRelayImport').onclick = importFlows;
  $('sRelayBundle').onclick = () => openBundle(null);
  drawCustomList();
  drawRelay();
  drawAgents();
  // 「使う」のチェックを切り替えたら、そのエージェントの欄を出し入れして、選べるエージェントを描き直す
  document.querySelectorAll('.sUse').forEach((cb) => {
    cb.onchange = () => {
      const box = cb.closest('.agent-cfg');
      box.classList.toggle('on', cb.checked);
      box.querySelector('.agent-cfg-body').hidden = !cb.checked;
      redrawCustom();
    };
  });
  let defSkill = s.defaultSkill || null;
  const drawDef = () => renderSkillSlot('sSkill', defSkill, (v) => ((defSkill = v), drawDef()));
  drawDef();
  const sel = $('sBase');
  api.repoInfo().then(
    (info) => {
      // 読み込み中に描き直したり別の画面に変わっていたら何もしない
      if (!info || $('sBase') !== sel || state.view !== 'settings') return;
      const picked = sel.value;
      sel.innerHTML = baseOptions({ branches: info.branches || [], current: info.current || '' });
      sel.value = picked;
    },
    () => {},
  );
  // 「Issue のステータスを自動で変える」にチェックがあるときだけ、項目名と選択肢の指定を出す
  // GitHub Projects の欄は GitHub を選んだときだけ。同期できないサービスでは、同期の欄を出さない
  // 名前の指定の欄は、GitHub と、名前の指定を使うサービス（mapsStatusNames）で出す
  const drawIssueProvider = () => {
    const p = issueProviderInfo($('sIssueProvider').value);
    const isGithub = p.id === GITHUB_PROVIDER.id;
    $('sGithubIssue').hidden = !isGithub;
    $('sGithubPanel').hidden = !isGithub;
    $('sStatusFieldRow').hidden = !isGithub;
    $('sIssueSyncRow').hidden = !p.canSync;
    $('sStatusMapGithub').hidden = !isGithub;
    $('sStatusMapNames').hidden = isGithub || !p.statusMapHelp;
    $('sStatusMapNames').textContent = p.statusMapHelp ? tr(p.statusMapHelp) : '';
    $('sStatusMap').hidden = !p.canSync || !$('sIssueSync').checked || !(isGithub || p.canMapStatus);
    $('sTrackerSyncHelp').hidden = isGithub || !p.canSync || !p.statusHelp;
    $('sTrackerSyncHelp').firstElementChild.textContent = p.statusHelp ? tr(p.statusHelp) : '';
    $('sIssueCommentsRow').hidden = !p.canComment;
    $('sIssueSyncLabel').textContent = p.id === GITHUB_PROVIDER.id ? tr('Issue のステータスを自動で変える（GitHub Projects）') : tr('Issue のステータスを自動で変える');
  };
  $('sIssueProvider').onchange = drawIssueProvider;
  $('sIssueSync').onchange = drawIssueProvider;
  drawIssueProvider();
  drawShared();
  drawFlaky();
  drawModelRouting();
  $('sSharedSave').onclick = async () => {
    const st = await run(() => api.saveShared());
    if (!st) return;
    toast(tr('{file} に書き出しました。コミットしてチームと共有してください', { file: st.file }), 'ok');
    drawShared(st);
  };
  drawTrackers();
  drawCliSettings();
  drawHooksSettings();
  refreshGh();
  bindUpdatePanel();
  bindTraySetting();
  // 言語は保存ボタンを待たず、選んだら手元の設定へ書いて画面を読み直す
  if ($('sLanguage')) $('sLanguage').onchange = async () => {
    const code = $('sLanguage').value;
    if (!I18n.isLanguage(code) || code === I18n.getLanguage()) return;
    try {
      await api.setLanguage(code);
    } catch (err) {
      $('sLanguage').value = I18n.getLanguage();
      toast(err.message || String(err));
      return;
    }
    location.reload();
  };
  // 画面の比較: ON のときだけ詳しい欄を出す。パスワードは有無だけを読む（中身は画面に来ない）
  $('sVisualCompare').onchange = () => ($('sVcBox').hidden = !$('sVisualCompare').checked);
  const drawVcLogin = (st) => {
    if (!$('sVcPwState')) return;
    $('sVcPwState').textContent = !st ? '' : st.hasPassword ? tr('パスワードは保存済みです（変えるときだけ入れてください）') : st.available ? tr('パスワードはまだ保存していません') : tr('このマシンでは OS の安全な保存先を使えないので、パスワードを保存できません（平文では保存しません）');
    $('sVcPwClear').hidden = !(st && st.hasPassword);
  };
  if (api.visualCompareLogin) api.visualCompareLogin().then(drawVcLogin).catch(() => drawVcLogin(null));
  const drawFigma = (st) => {
    if (!$('sFigmaState')) return;
    $('sFigmaState').textContent = !st ? '' : st.hasToken ? tr('Figma のトークンは保存済みです（変えるときだけ入れてください）') : st.available ? tr('Figma のトークンはまだ保存していません') : tr('このマシンでは OS の安全な保存先を使えないので、トークンを保存できません（平文では保存しません）');
    $('sFigmaClear').hidden = !(st && st.hasToken);
  };
  if (api.figmaState) api.figmaState().then(drawFigma).catch(() => drawFigma(null));
  $('sFigmaClear').onclick = async () => {
    const st = await run(() => api.setFigmaToken(''), tr('トークンを消しました'));
    if (st) drawFigma(st);
  };
  $('sVcPwClear').onclick = async () => {
    const st = await run(() => api.visualCompareSetPassword(''), tr('パスワードを消しました'));
    if (st) drawVcLogin(st);
  };
  $('sCancel').onclick = () => {
    renderSettingsView();
    toast(tr('保存済みの値に戻しました'), 'ok');
  };
  $('sOk').onclick = async () => {
    const on = using();
    if (!on.length) return toast(tr('使うエージェントを1つ以上選んでください'));
    if (!$('sCustomForm').hidden && !confirm(tr('カスタムエージェントの編集を決定していません。編集中の内容を捨てて保存しますか？'))) return;
    readCompetes();
    const blank = comps.find((x) => !x.name);
    if (blank) return toast(tr('競争の名前を入れてください'));
    const dup = comps.find((x, i) => comps.some((y, j) => j < i && y.name === x.name));
    if (dup) return toast(tr('「{v1}」という名前の競争が2つあります。名前を変えてください', { v1: dup.name }));
    // 最初から選んでおく Pipeline が、このままだと始められないときは確かめる
    const defFlow = flows.find((p) => RELAY_PREFIX + p.id === $('sDefaultAgent').value);
    const steps = defFlow ? FlowModel.orderSteps(defFlow.flow || { nodes: [], edges: [] }) : [];
    const lostStep = steps.find((st) => stepWho(st, cas).missing);
    if (lostStep && !confirm(`${tr('Pipelineの工程「{v1}」のカスタムエージェントがありません。このままだとPipelineを始められません。保存しますか？', { v1: (lostStep.label || tr('（名前なし）')) })}`)) return;
    const offStep = steps.find((st) => !on.includes(stepWho(st, cas).agent));
    if (offStep && !confirm(`${tr('Pipelineの工程「{v1}」の {v2} は使わない設定です。このままだとPipelineを始められません。保存しますか？', { v1: (offStep.label || tr('（名前なし）')), v2: (agentLabel(stepWho(offStep, cas).agent)) })}`)) return;
    const r = await runBusy(tr('設定を保存しています…'), () =>
      api.updateSettings({
        baseBranch: $('sBase').value,
        integration: $('sIntegration').value,
        branchNamingRule: $('sBranchRule').value.trim(),
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らないので、変えていなければエラーにしない）
        ...Object.fromEntries(
          [
            ['commitTemplate', 'sCommitTemplate'],
            ['commitRule', 'sCommitRule'],
            ['prTemplate', 'sPrTemplate'],
            ['prRule', 'sPrRule'],
          ]
            .map(([k, id]) => [k, $(id).value.trim()])
            .filter(([k, v]) => v !== String(s[k] || '').trim()),
        ),
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らないので、変えていなければエラーにしない）
        ...($('sSprintBranch').checked !== (s.sprintBranch === true) ? { sprintBranch: $('sSprintBranch').checked } : {}),
        setupScript: $('sSetupScript').value,
        teardownScript: $('sTeardownScript').value,
        runScript: $('sRunScript').value,
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らないので、変えていなければエラーにしない）
        ...($('sVisualCompare').checked !== (s.visualCompare === true) ? { visualCompare: $('sVisualCompare').checked } : {}),
        ...(Number($('sVcDesignMax').value) !== Number(s.visualCompareDesignMax || 10) ? { visualCompareDesignMax: Number($('sVcDesignMax').value) } : {}),
        ...($('sAgentVerify').checked !== (s.agentVerify === true) ? { agentVerify: $('sAgentVerify').checked } : {}),
        ...Object.fromEntries(
          [
            ['visualComparePages', 'sVcPages', '/'],
            ['visualCompareLoginPath', 'sVcLoginPath', ''],
            ['visualCompareUsername', 'sVcUser', ''],
          ]
            .map(([k, id, def]) => [k, $(id).value.trim(), String(s[k] || def).trim()])
            .filter(([, v, old]) => v !== old)
            .map(([k, v]) => [k, v]),
        ),
        ...(String($('sPortStart').value) !== String(s.portStart || 20000) ? { portStart: $('sPortStart').value } : {}),
        ...(String($('sPortCount').value) !== String(s.portCount || 10) ? { portCount: $('sPortCount').value } : {}),
        ...($('sExecutionBackend').checked !== (s.executionBackend === 'devcontainer')
          ? { executionBackend: $('sExecutionBackend').checked ? 'devcontainer' : 'host' } : {}),
        permissionMode: $('sMode').value,
        allowedTools: $('sAllowed').value,
        maxParallel: $('sMax').value,
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らないので、変えていなければエラーにしない）
        ...($('sCycleView').value !== CycleModel.cleanCycleView(s.cycleView) ? { cycleView: $('sCycleView').value } : {}),
        ...($('sProgressScene').value !== AgentSprite.cleanScene(s.progressScene) ? { progressScene: $('sProgressScene').value } : {}),
        ...($('sFxLevel').value !== Fx.cleanLevel(s.fxLevel) ? { fxLevel: $('sFxLevel').value } : {}),
        ...($('sFxSound').checked !== Fx.cleanSound(s.fxSound) ? { fxSound: $('sFxSound').checked } : {}),
        ...($('sPlayOn').checked !== (s.playOn !== false) ? { playOn: $('sPlayOn').checked } : {}),
        ...($('sDigest').checked !== (s.digestEnabled === true) ? { digestEnabled: $('sDigest').checked } : {}),
        model: $('sModel').value.trim(),
        claudePath: $('sClaude').value.trim() || 'claude',
        codexPath: $('sCodex').value.trim() || 'codex',
        codexModel: $('sCodexModel').value.trim(),
        antigravityPath: $('sAntigravity').value.trim() || 'agy',
        antigravityModel: $('sAntigravityModel').value.trim(),
        geminiPath: $('sGemini').value.trim() || 'gemini',
        geminiModel: $('sGeminiModel').value.trim(),
        cursorPath: $('sCursor').value.trim() || 'cursor-agent',
        cursorModel: $('sCursorModel').value.trim(),
        ...Object.fromEntries(EXTRA_AGENT_CFG.flatMap(([a, cmd]) => [[`${a}Path`, $(`s_${a}Path`).value.trim() || cmd], [`${a}Model`, $(`s_${a}Model`).value.trim()]])),
        defaultAgent: $('sDefaultAgent').value,
        enabledAgents: on,
        // スキルを選べないようにしたエージェント（使わないエージェントのチェックも覚えておく）
        skillsOffAgents: [...document.querySelectorAll('.sSkillOn')].filter((cb) => !cb.checked).map((cb) => cb.value),
        customAgents: cas,
        // 競争の一覧（使わない設定にしたエージェントの選択も覚えておく。また使う設定にしたら戻る）
        competes: comps,
        defaultSkill: defSkill || '',
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らないので、変えていなければエラーにしない）
        ...($('sIssueProvider').value !== (s.issueProvider || GITHUB_PROVIDER.id) ? { issueProvider: $('sIssueProvider').value } : {}),
        ...($('sIssueComments').checked !== (s.issueComments !== false) ? { issueComments: $('sIssueComments').checked } : {}),
        issueStatusSync: $('sIssueSync').checked,
        suggestSkillsOnDone: $('sSuggestSkills').checked,
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らない）
        ...($('sPromptLint').checked !== (s.promptLint !== false) ? { promptLint: $('sPromptLint').checked } : {}),
        ...($('sPromptAssist').checked !== (s.promptAssist !== false) ? { promptAssist: $('sPromptAssist').checked } : {}),
        ...($('sYieldToHigh').checked !== !!s.yieldToHigh ? { yieldToHigh: $('sYieldToHigh').checked } : {}),
        deleteSessionsOnMerge: $('sDeleteSessions').checked,
        specCheck: $('sSpecCheck').checked,
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らない）
        ...($('sPlanGate').value !== (s.planGate || 'off') ? { planGate: $('sPlanGate').value } : {}),
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らない）
        ...($('sLearnNotes').checked !== (s.learnNotes !== false) ? { learnNotes: $('sLearnNotes').checked } : {}),
        ...($('sRepoMap').checked !== (s.repoMap !== false) ? { repoMap: $('sRepoMap').checked } : {}),
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らない）
        ...($('sAutoModel').checked !== (s.autoModel === true) ? { autoModel: $('sAutoModel').checked } : {}),
        ...($('sModelTierCheck').checked !== (s.modelTierCheck === true) ? { modelTierCheck: $('sModelTierCheck').checked } : {}),
        ...(Number($('sModelTierDays').value) !== Number(s.modelTierCheckDays || 7) ? { modelTierCheckDays: Number($('sModelTierDays').value) || 7 } : {}),
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らない）
        ...($('sAdr').checked !== (s.adr !== false) ? { adr: $('sAdr').checked } : {}),
        ...(($('sAdrDir').value.trim() || 'docs/adr') !== (s.adrDir || 'docs/adr') ? { adrDir: $('sAdrDir').value.trim() } : {}),
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らない）
        ...($('sRequireTodos').checked !== (s.requireTodos === true) ? { requireTodos: $('sRequireTodos').checked } : {}),
        ciAutoFix: $('sCiAutoFix').checked,
        reviewAutoFix: $('sReviewAutoFix').checked,
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らない）
        ...($('sAutopilot').checked !== (s.autopilot === true) ? { autopilot: $('sAutopilot').checked } : {}),
        subtaskMerge: $('sSubtaskMerge').value,
        // 変えたときだけ送る（古い版のホストは知らない設定を受け取らない）
        ...(Budget.cleanUsd($('sBudgetUsd').value) !== Budget.cleanUsd(s.budgetUsd) ? { budgetUsd: Budget.cleanUsd($('sBudgetUsd').value) } : {}),
        ...(Budget.cleanMinutes($('sBudgetMinutes').value) !== Budget.cleanMinutes(s.budgetMinutes) ? { budgetMinutes: Budget.cleanMinutes($('sBudgetMinutes').value) } : {}),
        statusFieldName: $('sStatusField').value.trim(),
        statusMapping: { inProgress: $('sMapProgress').value.trim(), inReview: $('sMapReview').value.trim(), done: $('sMapDone').value.trim() },
      }),
    );
    // 画面の比較のパスワードは、入れたときだけ別に保存する（設定のファイルには入れない）
    const vcPw = $('sVcPassword') ? $('sVcPassword').value : '';
    if (r && vcPw) await run(() => api.visualCompareSetPassword(vcPw));
    const figmaToken = $('sFigmaToken') ? $('sFigmaToken').value.trim() : '';
    if (r && figmaToken) await run(() => api.setFigmaToken(figmaToken));
    // 音声入力の Whisper はこのマシンの設定なので、変えたときだけ別に保存する（遠隔操作中もホストには送らない）
    if (r && $('sWhisperPath') && $('sVoiceBox').dataset.loaded && api.setVoiceConfig) {
      const cfg = { whisperPath: $('sWhisperPath').value.trim(), whisperModel: $('sWhisperModel').value.trim() };
      if (cfg.whisperPath !== $('sVoiceBox').dataset.path || cfg.whisperModel !== $('sVoiceBox').dataset.model) await run(() => api.setVoiceConfig(cfg));
    }
    if (r) {
      // 画面に残るので、保存した値（サーバー側で整えた値も含む）で描き直す。ボードの更新を待たずに反映する
      Object.assign(state.board.settings, r);
      Fx.configure(state.board.settings);
      renderPlayInfo();
      renderSettingsView();
      toast(tr('保存しました'), 'ok');
      checkEnv();
    }
  };
  loadVoiceSettings();
  // 一覧を描いて高さが決まってから戻す
  $('settingsMain').scrollTop = scrollTop;
  settingsNav.sync();
}

// 設定の「音声入力」に、このマシンの Whisper の設定と、見つかったもの（または足りないもの）を出す
function loadVoiceSettings() {
  const box = $('sVoiceBox');
  if (!box) return;
  if (!api.voiceStatus) return box.classList.add('hidden');
  api
    .voiceStatus()
    .then((st) => {
      if (!box.isConnected || !st) return;
      $('sWhisperPath').value = st.whisperPath || '';
      $('sWhisperModel').value = st.whisperModel || '';
      box.dataset.path = st.whisperPath || '';
      box.dataset.model = st.whisperModel || '';
      box.dataset.loaded = '1';
      $('sVoiceState').textContent = st.available ? tr('使えます: {command}（モデル: {model}）', { command: st.command, model: st.model }) : voiceUnavailableText(st);
    })
    .catch(() => {});
}

// 設定の「チームで共有」の欄で見せる、項目の名前（いっしょに扱う Pipeline の3つは1つにまとめる）
function sharedKeyLabel(k) {
  const labels = {
    baseBranch: tr('ベースブランチ'),
    integration: tr('レビュー後の取り込み方'),
    branchNamingRule: tr('ブランチの命名規則'),
    commitTemplate: tr('コミットメッセージのひな形'),
    commitRule: tr('コミットメッセージのルール'),
    prTemplate: tr('PR 本文のひな形'),
    prRule: tr('PR のルール'),
    issueProvider: tr('使う課題管理サービス'),
    issueComments: tr('Issue へのコメント'),
    issueStatusSync: tr('Issue のステータスの自動変更'),
    statusFieldName: tr('Project で変える項目'),
    statusMapping: tr('列ごとの選択肢の名前'),
    permissionMode: tr('権限モード'),
    allowedTools: tr('許可しておくツール'),
    defaultSkill: tr('最初から選んでおくスキル'),
    specCheck: tr('仕様の確認'),
    planGate: tr('計画を挟む条件'),
    learnNotes: tr('学んだことのメモ'),
    adr: tr('設計の判断の記録（ADR）'),
    adrDir: tr('ADR の置き場所'),
    repoMap: tr('リポジトリの地図'),
    autoModel: tr('タスクに合わせてモデルを選ぶ'),
    requireTodos: tr('TODO リストを必ず作る'),
    ciAutoFix: tr('CI の失敗の自動修正'),
    reviewAutoFix: tr('レビューコメントの自動修正'),
    autopilot: tr('完了まで自動で進める'),
    subtaskMerge: tr('サブタスクのマージ'),
    sprintBranch: tr('スプリントのブランチ'),
    pushAfterMerge: tr('マージしたあとの push'),
    relayFlow: 'Pipeline',
    relayFlows: 'Pipeline',
    relayFlowId: 'Pipeline',
    customAgents: tr('カスタムエージェント'),
    competes: tr('競争'),
    defaultAgent: tr('最初から選んでおくエージェント'),
    setupScript: tr('セットアップスクリプト'),
    teardownScript: tr('片付けスクリプト'),
    runScript: tr('実行スクリプト'),
    portStart: tr('タスクのポートを探し始める番号'),
    portCount: tr('1つのタスクに割り当てるポートの数'),
    visualCompare: tr('画面の比較'),
    visualComparePages: tr('画面の比較で撮るページ'),
    visualCompareLoginPath: tr('画面の比較のログインのページ'),
    visualCompareUsername: tr('画面の比較のアカウント'),
    visualCompareDesignMax: tr('「デザインと一致」とみなす違い'),
    agentVerify: tr('エージェントによる動作確認'),
    budgetUsd: tr('タスクの金額の上限（USD）'),
    budgetMinutes: tr('タスクの時間の目安（分）'),
  };
  return labels[k] || k;
}

// 項目を名前でまとめる（Pipeline の3つは1つ）。[{ label, keys }]
function sharedKeyGroups(keys) {
  const out = [];
  for (const k of keys || []) {
    const label = sharedKeyLabel(k);
    const g = out.find((x) => x.label === label);
    if (g) g.keys.push(k);
    else out.push({ label, keys: [k] });
  }
  return out;
}

// チームで共有できる項目と、その項目の入力欄（印はこの欄の見出しに付ける）
const SHARED_FIELD_IDS = {
  baseBranch: 'sBase',
  integration: 'sIntegration',
  branchNamingRule: 'sBranchRule',
  commitTemplate: 'sCommitTemplate',
  commitRule: 'sCommitRule',
  prTemplate: 'sPrTemplate',
  prRule: 'sPrRule',
  issueProvider: 'sIssueProvider',
  issueComments: 'sIssueComments',
  issueStatusSync: 'sIssueSync',
  statusFieldName: 'sStatusField',
  statusMapping: 'sMapProgress',
  permissionMode: 'sMode',
  allowedTools: 'sAllowed',
  defaultSkill: 'sSkill',
  specCheck: 'sSpecCheck',
  planGate: 'sPlanGate',
  learnNotes: 'sLearnNotes',
  adr: 'sAdr',
  adrDir: 'sAdrDir',
  repoMap: 'sRepoMap',
  autoModel: 'sAutoModel',
  requireTodos: 'sRequireTodos',
  ciAutoFix: 'sCiAutoFix',
  reviewAutoFix: 'sReviewAutoFix',
  autopilot: 'sAutopilot',
  subtaskMerge: 'sSubtaskMerge',
  sprintBranch: 'sSprintBranch',
  relayFlows: 'sRelayField',
  customAgents: 'sCustomField',
  competes: 'sCompeteField',
  defaultAgent: 'sDefaultAgent',
  setupScript: 'sSetupScript',
  teardownScript: 'sTeardownScript',
  runScript: 'sRunScript',
  portStart: 'sPortStart',
  portCount: 'sPortCount',
  visualCompare: 'sVisualCompare',
  visualComparePages: 'sVcPages',
  visualCompareLoginPath: 'sVcLoginPath',
  visualCompareUsername: 'sVcUser',
  visualCompareDesignMax: 'sVcDesignMax',
  agentVerify: 'sAgentVerify',
  budgetUsd: 'sBudgetUsd',
  budgetMinutes: 'sBudgetMinutes',
};

// 項目の印の HTML。shared: ファイルの値を使っている / override: この PC の値で上書きしている
function sharedBadgeHtml(kind, keys) {
  if (kind === 'override') {
    return `<span class="scope-badge override" title="${tr('リポジトリのファイルにもこの項目がありますが、この PC で変えた値を使っています')}">${icon('monitor')}${tr('この PC で上書き')}</span><button class="btn small ghost scope-revert" type="button" data-shared-revert="${esc(keys.join(','))}">${tr('ファイルの値に戻す')}</button>`;
  }
  return `<span class="scope-badge shared" title="${tr('リポジトリの .worktree-kanban/settings.json の値を使っています。ここで変えると、この PC だけの上書きになります')}">${icon('users')}${tr('チームで共有中')}</span>`;
}

// 各項目の見出しの横に、チームで共有しているか・この PC で上書きしているかの印を付ける
function decorateSharedFields(st) {
  const view = $('settingsView');
  if (!view || !view.querySelectorAll) return;
  view.querySelectorAll('.scope-mark').forEach((el) => el.remove());
  if (!st || !st.exists || st.error) return;
  const over = new Set(st.overrides || []);
  const inFile = new Set(st.keys || []);
  for (const [key, id] of Object.entries(SHARED_FIELD_IDS)) {
    // Pipeline の3つ（relayFlow・relayFlows・relayFlowId）は1つの印にまとめる
    const keys = key === 'relayFlows' ? ['relayFlow', 'relayFlows', 'relayFlowId'] : [key];
    if (!keys.some((k) => inFile.has(k) || over.has(k))) continue;
    const el = $(id);
    const field = el && (el.classList.contains('field') ? el : el.closest('.field, .check'));
    if (!field) continue;
    const mark = document.createElement('span');
    mark.className = 'scope-mark';
    mark.innerHTML = sharedBadgeHtml(keys.some((k) => over.has(k)) ? 'override' : 'shared', keys.filter((k) => over.has(k) || inFile.has(k)));
    // 見出し（最初の span）の終わりに付ける。チェックボックスの行は、行の終わりに付ける
    const label = field.classList.contains('check') ? null : [...field.children].find((c) => c.tagName === 'SPAN');
    if (label) label.append(mark);
    else if (field.classList.contains('check')) field.append(mark);
    else field.prepend(mark);
  }
}

// 設定の「不安定なテスト」の欄を描く（list を省くと読み直す）
async function drawFlaky(list) {
  const box = $('sFlaky');
  if (!box) return;
  if (!list) {
    try {
      list = await api.flakyChecks();
    } catch (err) {
      // 古い版のホストには無い
      box.innerHTML = `<small class="muted">${esc(err.message || String(err))}</small>`;
      return;
    }
    if (!$('sFlaky')) return;
  }
  if (!list.length) {
    box.innerHTML = `<small class="muted">${tr('不安定なテストは見つかっていません')}</small>`;
    return;
  }
  const why = (x) => [x.sameCommit ? tr('同じコミットで落ちたあとに通った') : '', x.acrossTasks ? tr('{n} 個のタスクで落ちた', { n: x.tasks }) : ''].filter(Boolean).join(' / ');
  box.innerHTML = `<ul class="flaky-list">${list
    .map((x) => `<li><span class="flaky-name"><code>${esc(x.name)}</code> <small class="muted">${esc(why(x))}</small></span><button class="btn small ghost" type="button" data-flaky-dismiss="${esc(x.name)}" title="${tr('今までの記録を数えずに、一覧から外します（また落ちたり通ったりしたら、もう一度出します）')}">${tr('一覧から外す')}</button></li>`)
    .join('')}</ul>`;
  box.querySelectorAll('[data-flaky-dismiss]').forEach((b) => (b.onclick = async () => {
    const next = await run(() => api.dismissFlakyCheck(b.dataset.flakyDismiss));
    if (next) drawFlaky(next);
  }));
}

// 設定の「モデルの段階」（エージェント）と「モデルの振り分けの記録」（このリポジトリ）の欄を描く（info を省くと読み直す）
async function drawModelRouting(info) {
  const tiersBox = $('sModelTiers');
  const statsBox = $('sModelStats');
  if (!tiersBox && !statsBox) return;
  if (!info) {
    try {
      info = await api.modelRouting();
    } catch (err) {
      // 古い版のホストには無い
      for (const b of [tiersBox, statsBox]) if (b) b.innerHTML = `<small class="muted">${esc(err.message || String(err))}</small>`;
      return;
    }
  }
  const tierLabels = [['small', tr('安い')], ['normal', tr('ふつう')], ['design', tr('強い')]];
  const kindLabels = { small: tr('小さな直し'), normal: tr('ふつうの作業'), design: tr('設計を伴う作業') };
  const tierName = Object.fromEntries(tierLabels);
  if ($('sModelTiers')) {
    const rows = Object.entries(info.tiers || {}).map(([a, t]) => {
      const name = esc(agentLabel(a));
      const cells = tierLabels.map(([k]) => `<td>${t && t[k] ? `<code>${esc(t[k])}</code>` : '<span class="muted">—</span>'}</td>`).join('');
      const when = t && t.at ? esc(new Date(t.at).toLocaleDateString(I18n.locale())) : tr('まだ判定していません');
      return `<tr><th>${name}</th>${cells}<td><small class="muted">${when}</small></td><td><button class="btn small ghost" type="button" data-tier-detect="${esc(a)}">${tr('判定し直す')}</button></td></tr>`;
    });
    $('sModelTiers').innerHTML = `<table class="model-tier-table"><thead><tr><th></th>${tierLabels.map(([, l]) => `<th>${esc(l)}</th>`).join('')}<th>${tr('判定した日')}</th><th></th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
    $('sModelTiers').querySelectorAll('[data-tier-detect]').forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      b.textContent = tr('判定しています…');
      const r = await run(() => api.detectModelTiers(b.dataset.tierDetect));
      if (!r) return drawModelRouting();
      const bad = (r.results || []).filter((x) => !x.ok);
      if (bad.length) toast(bad.map((x) => x.error).join('\n'), 'error');
      else toast(tr('モデルの段階を判定し直しました'), 'ok');
      drawModelRouting(r.info);
    }));
  }
  if ($('sModelStats')) {
    const stats = info.stats || [];
    $('sModelStats').innerHTML = stats.length
      ? `<ul class="model-stats-list">${stats.map((x) => `<li>${esc(kindLabels[x.kind] || x.kind)} × ${esc(tierName[x.tier] || x.tier)}: ${esc(tr('{clean} / {total} 件が差し戻しなく完了', { clean: x.clean, total: x.total }))}${x.switched ? ` <small class="muted">${esc(tr('（差し戻しでモデルを替えた: {n} 件）', { n: x.switched }))}</small>` : ''}</li>`).join('')}</ul>`
      : `<small class="muted">${tr('まだ記録がありません（モデルを自動で選んだタスクが完了すると記録します）')}</small>`;
  }
}

// 設定の「チームで共有」の欄を描く（st を省くと読み直す）
async function drawShared(st) {
  const box = $('sShared');
  if (!box) return;
  if (!st) {
    try {
      st = await api.sharedStatus();
    } catch (err) {
      // 古い版のホストには無い
      box.innerHTML = `<small class="muted">${esc(err.message || String(err))}</small>`;
      return;
    }
    if (!$('sShared')) return;
  }
  const file = `<code>${esc(st.file)}</code>`;
  if (!st.repoPath) {
    box.innerHTML = `<small class="muted">${tr('リポジトリを開いていません')}</small>`;
    return;
  }
  const head = st.error
    ? `<p class="shared-state error">${tr('{file} を読めませんでした（前に読んだ値のまま使います）: {error}', { file, error: esc(st.error) })}</p>`
    : !st.exists
      ? `<p class="shared-state">${tr('{file} はまだありません。下のボタンで、今の設定から作れます。', { file })}</p>`
      : `<p class="shared-state">${tr('{file} から {n} 項目を使っています。', { file, n: sharedKeyGroups(st.keys.filter((k) => !st.overrides.includes(k))).length })}</p>`;
  const used = sharedKeyGroups(st.keys.filter((k) => !st.overrides.includes(k)));
  const over = sharedKeyGroups(st.overrides);
  const usedHtml = used.length ? `<div class="shared-list"><small>${tr('リポジトリのファイルで設定')}</small><div class="chips">${used.map((g) => `<span class="chip">${esc(g.label)}</span>`).join('')}</div></div>` : '';
  const overHtml = over.length
    ? `<div class="shared-list"><small>${tr('この PC で上書き中（ファイルの値を使っていません）')}</small>
        <ul class="shared-overrides">${over.map((g) => `<li><span>${esc(g.label)}</span><button class="btn small ghost" type="button" data-shared-revert="${esc(g.keys.join(','))}">${tr('ファイルの値に戻す')}</button></li>`).join('')}</ul>
        ${over.length > 1 ? `<button class="btn small" type="button" id="sSharedRevertAll">${tr('すべてファイルの値に戻す')}</button>` : ''}</div>`
    : '';
  const pending = (st.scripts || []).filter((x) => !x.approved);
  const kindLabel = { setup: tr('セットアップスクリプト'), teardown: tr('片付けスクリプト'), run: tr('実行スクリプト') };
  const scriptHtml = pending.length
    ? `<div class="shared-list shared-scripts"><small>${tr('まだ許可していないスクリプト（初めて動かすときに確かめます。中身を確かめてから許可してください）')}: ${pending.map((x) => esc(kindLabel[x.kind] || x.kind)).join('、')}</small>
        <button class="btn small" type="button" id="sSharedApprove">${tr('今の中身で許可する')}</button></div>`
    : '';
  const ignoredHtml = (st.ignored || []).length ? `<small class="muted">${tr('使わなかった項目（知らない名前か、値の形が違います）: {keys}', { keys: esc(st.ignored.join(', ')) })}</small>` : '';
  box.innerHTML = head + usedHtml + overHtml + scriptHtml + ignoredHtml;
  decorateSharedFields(st);
  const after = async (p) => {
    const next = await run(p);
    if (!next) return;
    // 値がファイルの値に戻ったので、欄も描き直す（ボードの更新を待たずに）
    try {
      state.board = await api.getBoard();
    } catch {
      /* 次のボードの更新で直る */
    }
    renderSettingsView();
  };
  // 「チームで共有」の欄と、各項目の横の「ファイルの値に戻す」
  $('settingsView').querySelectorAll('[data-shared-revert]').forEach((b) => (b.onclick = () => after(() => api.revertShared(b.dataset.sharedRevert.split(',')))));
  if ($('sSharedRevertAll')) $('sSharedRevertAll').onclick = () => after(() => api.revertShared());
  if ($('sSharedApprove')) $('sSharedApprove').onclick = async () => {
    const next = await run(() => api.approveSharedScripts());
    if (next) drawShared(next);
  };
}

// 設定の「連携」の欄。登録されているサービスごとに、configFields の欄を出す。
// トークンの欄は空のまま描く（値は画面に届かない。設定済みかどうかだけ分かる）
function trackerFieldHtml(t, f) {
  const hint = f.help ? `<small>${esc(tr(f.help))}</small>` : '';
  const ph = f.placeholder ? `placeholder="${esc(tr(f.placeholder))}"` : '';
  const v = t.config[f.name];
  if (f.type === 'checkbox') return `<label class="check"><input type="checkbox" data-field="${esc(f.name)}" ${v ? 'checked' : ''} /> ${esc(tr(f.label))}</label>${hint}`;
  let input;
  if (f.type === 'secret') input = `<input type="password" data-secret="${esc(f.name)}" autocomplete="off" spellcheck="false" placeholder="${esc(t.secrets[f.name] ? tr('設定済み（変えるときだけ入れてください）') : f.placeholder ? tr(f.placeholder) : '')}" />`;
  else if (f.type === 'select') input = `<select data-field="${esc(f.name)}">${(f.options || []).map((o) => `<option value="${esc(o.value)}" ${o.value === v ? 'selected' : ''}>${esc(tr(o.label))}</option>`).join('')}</select>`;
  else if (f.type === 'textarea') input = `<textarea data-field="${esc(f.name)}" rows="2" spellcheck="false" ${ph}>${esc(v || '')}</textarea>`;
  else input = `<input data-field="${esc(f.name)}" autocomplete="off" spellcheck="false" ${ph} value="${esc(v || '')}" />`;
  return `<label class="field"><span>${esc(tr(f.label))}</span>${input}${hint}</label>`;
}

function trackerCardHtml(t) {
  const fields = t.configFields || [];
  const badge = !fields.length ? '' : t.configured ? `<span class="badge">${tr('設定済み')}</span>` : `<span class="badge">${tr('未設定')}</span>`;
  return `<div class="tracker-card" data-tracker="${esc(t.id)}">
      <div class="tracker-head"><b>${esc(t.label)}</b>${badge}</div>
      ${t.status ? `<small class="tracker-status" data-tracker-status="${esc(t.id)}">${esc(t.status.text || '')}</small>` : ''}
      ${(t.guide || []).length ? `<details class="tracker-guide"><summary>${tr('設定のしかた')}</summary><ol>${t.guide.map((x) => `<li>${esc(tr(x))}</li>`).join('')}</ol></details>` : ''}
      ${fields.map((f) => trackerFieldHtml(t, f)).join('')}
      <div class="tracker-actions">
        ${fields.length ? `<button class="btn small primary" type="button" data-tact="save">${tr('保存')}</button>` : ''}
        ${t.canTest ? `<button class="btn small" type="button" data-tact="test">${tr('接続テスト')}</button>` : ''}
        ${fields.length && (t.saved || Object.values(t.secrets).some(Boolean)) ? `<button class="btn small danger" type="button" data-tact="remove">${tr('削除')}</button>` : ''}
      </div>
    </div>`;
}

// 欄の入力を { config, secrets } にする（トークンの空の欄は入れない）
function readTrackerCard(card) {
  const config = {};
  const secrets = {};
  card.querySelectorAll('[data-field]').forEach((el) => (config[el.dataset.field] = el.type === 'checkbox' ? el.checked : el.value));
  card.querySelectorAll('[data-secret]').forEach((el) => {
    if (el.value) secrets[el.dataset.secret] = el.value;
  });
  return { config, secrets };
}

// 開いている「連携」の欄の、接続の状態を新しくする（Slack の接続は設定の保存より少し遅れて変わる）
function updateTrackerStatus(board) {
  document.querySelectorAll('[data-tracker-status]').forEach((el) => {
    const s = ((board && board.trackerStatus) || {})[el.dataset.trackerStatus];
    if (s) el.textContent = s.text || '';
  });
}

// ---------------- CLI・MCP ----------------
// ほかのツールから操作する入口（main.js の cli:*。API は src/api-server.js、コマンドは src/kanban-cli.js）
async function drawCliSettings(st) {
  const box = $('sCli');
  if (!box) return;
  if (!st) {
    try {
      st = await api.cliStatus();
    } catch (err) {
      if ($('sCli') === box) box.textContent = err.message || String(err);
      return;
    }
  }
  if ($('sCli') !== box) return;
  const fmt = (t) => (t ? new Date(t).toLocaleString(I18n.locale()) : '—');
  const on = !!st.server.listening;
  const port = st.server.port;
  const shim = st.shim || {};
  const wtk = shim.onPath ? 'wtk' : shim.file;
  const devices = st.server.devices || [];
  const code = (id, text) => `<div class="remote-key-row"><div class="remote-ssh" id="${id}">${esc(text)}</div><button class="btn small" type="button" data-copy="${id}">${tr('コピー')}</button></div>`;
  const shimLine = shim.installed
    ? shim.ours
      ? `${tr('入れてあります: {v1}', { v1: `<code>${esc(shim.file)}</code>` })}${shim.onPath ? '' : `<br /><small class="muted">${tr('このフォルダは PATH に入っていません。PATH に足すか、上のパスで呼んでください。')}</small>`}`
      : tr('同じ名前の別のファイルがあります: {v1}', { v1: `<code>${esc(shim.file)}</code>` })
    : tr('まだ入れていません');
  box.innerHTML = `
    <label class="check"><input type="checkbox" id="cliOn" ${st.enabled ? 'checked' : ''} /> ${tr('CLI・MCP から使えるようにする')}</label>
    <small class="muted">${on ? tr('127.0.0.1:{v1} で待ち受けています。同じ PC の wtk・MCP は、アプリが本人だけ読めるファイルに書いたトークンで、そのまま使えます。', { v1: esc(port) }) : tr('止まっています。アプリを閉じているときに wtk を使うと、常駐モードで起動して使います（そのときは API も動きます）。')}</small>
    ${st.error ? `<div class="relay-sum-err small">${icon('alert')}${esc(st.error)}</div>` : ''}
    <div><b>${tr('コマンド（wtk）')}</b></div>
    <div>${shimLine}</div>
    <div class="row"><button class="btn small" type="button" id="cliInstall">${shim.installed && shim.ours ? tr('入れ直す') : tr('wtk を入れる')}</button></div>
    ${code('cliExample', `${wtk} create "Fix the login bug" --start\n${wtk} tasks\n${wtk} --help`)}
    <div><b>${tr('MCP サーバー（エージェントから使う）')}</b></div>
    <small class="muted">${tr('Claude Code なら次のコマンドで足せます。ほかのエージェントには、下の設定を MCP の設定ファイルに足してください。')}</small>
    ${code('cliClaudeAdd', st.claudeAdd || '')}
    ${code('cliMcpJson', JSON.stringify(st.mcp || {}, null, 2))}
    <div><b>${tr('ほかの PC から使う')}</b></div>
    <small class="muted">${tr('API はこの PC の 127.0.0.1 だけで待ち受けます。ほかの PC からは SSH のポート転送でつなぎ、ペアリングコードでログインします。')}</small>
    ${code('cliSsh', `ssh -N -L ${port}:127.0.0.1:${port} <${tr('この PC')}>\nwtk login --url http://127.0.0.1:${port} --code <${tr('コード')}>`)}
    ${on ? `<div class="row"><button class="btn small primary" type="button" id="cliPair">${tr('ペアリングコードを出す')}</button></div>` : ''}
    ${st.pair ? `<div class="pair-code">${esc(st.pair.code)}</div><small class="muted">${tr('このコードは {v1} まで、1 回だけ使えます。', { v1: esc(new Date(st.pair.expiresAt).toLocaleTimeString(I18n.locale())) })}</small>` : ''}
    <div><b>${tr('ペアリングした PC')}</b></div>
    ${devices.length ? devices.map((d) => `<div class="remote-key-row"><div><b>${esc(d.name || d.id)}</b><br /><small class="muted">${tr('つないだ日: {a} ・ 最後に使った日: {b} ・ 期限: {c}', { a: esc(fmt(d.createdAt)), b: esc(fmt(d.lastSeenAt)), c: esc(fmt(d.expiresAt)) })}</small></div><button class="btn small" type="button" data-cli-revoke="${esc(d.id)}">${tr('無効にする')}</button></div>`).join('') : `<div class="muted small">${tr('まだありません')}</div>`}
    ${devices.length ? `<div class="row"><button class="btn small" type="button" id="cliRevokeAll">${tr('すべて無効にする')}</button></div>` : ''}`;
  const busy = (label, fn) => runBusy(label, fn).then((r) => { if (r && r.server) drawCliSettings(r); return r; });
  box.querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = () => navigator.clipboard.writeText($(b.dataset.copy).textContent).then(() => toast(tr('コピーしました'), 'ok'), () => toast(tr('コピーできませんでした')));
  });
  $('cliOn').onchange = (e) => busy(tr('保存しています…'), () => api.cliSetEnabled(e.target.checked));
  $('cliInstall').onclick = () => busy(tr('wtk を入れています…'), () => api.cliInstall()).then((r) => r && toast(tr('wtk を入れました'), 'ok'));
  if ($('cliPair')) $('cliPair').onclick = () => busy(tr('コードを発行しています…'), () => api.cliPair());
  box.querySelectorAll('[data-cli-revoke]').forEach((b) => {
    b.onclick = () => busy(tr('無効にしています…'), () => api.cliRevoke({ id: b.dataset.cliRevoke }));
  });
  if ($('cliRevokeAll')) $('cliRevokeAll').onclick = () => {
    if (!confirm(tr('ペアリングした PC を、すべて無効にしますか？'))) return;
    busy(tr('無効にしています…'), () => api.cliRevokeAll());
  };
}

// ---------------- フック ----------------
// 決まったとき（完了・マージ・承認待ち・レビュー待ち・失敗）に動く自分用のスクリプト・Webhook（main.js の hooks:*。本体は src/hooks.js）
const HOOK_EXAMPLES = {
  command: 'curl -s -X POST -H "Content-Type: application/json" -d "$WORKTREE_KANBAN_PAYLOAD" https://example.com/hook',
  webhook: 'https://hooks.slack.com/services/…',
};

function hookCardHtml(h, events, repos) {
  const id = esc(h.id || '');
  const type = h.type === 'webhook' ? 'webhook' : 'command';
  const repoList = [...new Set([...(h.repoPath ? [h.repoPath] : []), ...repos])];
  return `<div class="tracker-card hook-card" data-hook="${id}">
      <div class="tracker-head">
        <label class="check"><input type="checkbox" data-hf="enabled" ${h.enabled !== false ? 'checked' : ''} /> ${tr('使う')}</label>
        <input data-hf="name" class="hook-name" placeholder="${esc(tr('名前（例: 社内チャットに投稿）'))}" value="${esc(h.name || '')}" />
      </div>
      <label class="field"><span>${tr('動かすもの')}</span>
        <select data-hf="type">
          <option value="command" ${type === 'command' ? 'selected' : ''}>${tr('コマンド（シェルで動かす）')}</option>
          <option value="webhook" ${type === 'webhook' ? 'selected' : ''}>${tr('Webhook（JSON を POST する）')}</option>
        </select></label>
      <label class="field hook-command ${type === 'command' ? '' : 'hidden'}"><span>${tr('コマンド')}</span>
        <textarea data-hf="command" rows="3" spellcheck="false" placeholder="${esc(HOOK_EXAMPLES.command)}">${esc(h.command || '')}</textarea>
        <small>${tr('プロジェクトのフォルダで動かします（60 秒で止めます）。タスクの情報は環境変数（WORKTREE_KANBAN_EVENT・WORKTREE_KANBAN_TASK_TITLE・WORKTREE_KANBAN_PR_URL など）と、JSON（WORKTREE_KANBAN_PAYLOAD と、そのファイル WORKTREE_KANBAN_PAYLOAD_FILE）で渡します。題名は外の人が書けることもあるので、"$WORKTREE_KANBAN_TASK_TITLE" のように引用符で囲んで使ってください。')}</small></label>
      <label class="field hook-webhook ${type === 'webhook' ? '' : 'hidden'}"><span>${tr('Webhook の URL')}</span>
        <input data-hf="url" spellcheck="false" autocomplete="off" placeholder="${esc(HOOK_EXAMPLES.webhook)}" value="${esc(h.url || '')}" />
        <small>${tr('タスクの情報を JSON で POST します（10 秒で止めます）。text と content にも本文を入れるので、Slack・Discord の Incoming Webhook にもそのまま送れます。')}</small></label>
      <div class="field"><span>${tr('呼ぶ場面')}</span>
        <div class="hook-events">${events.map((e) => `<label class="check"><input type="checkbox" data-hev="${esc(e.id)}" ${(h.events || []).includes(e.id) ? 'checked' : ''} /> ${esc(e.label)}</label>`).join('')}</div></div>
      <label class="field"><span>${tr('対象のプロジェクト')}</span>
        <select data-hf="repoPath">
          <option value="">${tr('すべてのプロジェクト')}</option>
          ${repoList.map((r) => `<option value="${esc(r)}" ${r === h.repoPath ? 'selected' : ''}>${esc(r)}</option>`).join('')}
        </select></label>
      <div class="tracker-actions">
        <button class="btn small" type="button" data-hact="test">${tr('試す')}</button>
        <button class="btn small danger" type="button" data-hact="remove">${tr('削除')}</button>
      </div>
    </div>`;
}

// 画面の欄から、フック1つを読む
function readHookCard(card) {
  const v = (k) => card.querySelector(`[data-hf="${k}"]`);
  const type = v('type').value;
  return {
    id: card.dataset.hook || undefined,
    name: v('name').value.trim(),
    enabled: v('enabled').checked,
    type,
    command: type === 'command' ? v('command').value : '',
    url: type === 'webhook' ? v('url').value.trim() : '',
    events: [...card.querySelectorAll('[data-hev]')].filter((el) => el.checked).map((el) => el.dataset.hev),
    repoPath: v('repoPath').value,
  };
}

function drawHooksHistory(st) {
  const box = $('sHooksHistory');
  if (!box) return;
  const list = (st && st.history) || [];
  const evLabel = (id) => ((st.events || []).find((e) => e.id === id) || {}).label || (id === 'test' ? tr('テスト') : id);
  box.innerHTML = list.length
    ? list
        .slice(0, 20)
        .map(
          (r) => `<div class="hook-run ${r.ok ? 'ok' : 'ng'}">
        <div>${r.ok ? icon('checkCircle') : icon('alert')}<b>${esc(r.name || r.hookId)}</b> <span class="muted small">${esc(new Date(r.at).toLocaleString(I18n.locale()))} ・ ${esc(evLabel(r.event))}${r.taskTitle ? ` ・ ${esc(r.taskTitle)}` : ''}</span></div>
        <small>${esc(r.message || '')}</small>
        ${r.output ? `<details><summary class="small">${tr('出力')}</summary><pre class="hook-output">${esc(r.output)}</pre></details>` : ''}
      </div>`,
        )
        .join('')
    : `<div class="muted small">${tr('まだありません')}</div>`;
}

async function drawHooksSettings(st) {
  const box = $('sHooks');
  if (!box) return;
  if (!st) {
    try {
      st = await api.hooksStatus();
    } catch (err) {
      if ($('sHooks') === box) box.textContent = err.message || String(err);
      return;
    }
  }
  if ($('sHooks') !== box) return;
  const s = state.board.settings || {};
  const repos = [...new Set([...(s.repoTabs || []), ...(s.repoPath ? [s.repoPath] : [])])];
  const events = st.events || [];
  box.innerHTML = `
    <div id="sHooksList">${st.hooks.map((h) => hookCardHtml(h, events, repos)).join('') || `<div class="muted small" id="sHooksEmpty">${tr('まだありません')}</div>`}</div>
    <div class="row"><button class="btn small" type="button" id="sHooksAdd">${icon('plus')}${tr('フックを足す')}</button>
      <button class="btn small primary" type="button" id="sHooksSave">${tr('フックを保存')}</button></div>
    <div><b>${tr('最近の実行')}</b> <small class="muted">${tr('アプリを閉じると消えます。失敗したときは、タスクのログにも残します')}</small></div>
    <div id="sHooksHistory"></div>`;
  drawHooksHistory(st);
  const bind = (card) => {
    card.querySelector('[data-hf="type"]').onchange = (e) => {
      card.querySelector('.hook-command').classList.toggle('hidden', e.target.value !== 'command');
      card.querySelector('.hook-webhook').classList.toggle('hidden', e.target.value !== 'webhook');
    };
    card.querySelectorAll('[data-hact]').forEach((b) => {
      b.onclick = async () => {
        if (b.dataset.hact === 'remove') {
          card.remove();
          toast(tr('「フックを保存」を押すと消えます'), 'ok');
          return;
        }
        const r = await runBusy(tr('フックを試しています…'), () => api.hooksTest(readHookCard(card)));
        if (r) toast(`${r.ok ? tr('うまく動きました') : tr('失敗しました')}: ${r.message}`, r.ok ? 'ok' : undefined);
      };
    });
  };
  box.querySelectorAll('.hook-card').forEach(bind);
  $('sHooksAdd').onclick = () => {
    $('sHooksEmpty')?.remove();
    const wrap = document.createElement('div');
    wrap.innerHTML = hookCardHtml({ enabled: true, type: 'command', events: ['done'] }, events, repos);
    const card = wrap.firstElementChild;
    $('sHooksList').appendChild(card);
    bind(card);
    card.querySelector('[data-hf="name"]').focus();
  };
  $('sHooksSave').onclick = async () => {
    const list = [...box.querySelectorAll('.hook-card')].map(readHookCard);
    const r = await runBusy(tr('保存しています…'), () => api.hooksSave(list));
    if (!r) return;
    toast(tr('フックを保存しました'), 'ok');
    drawHooksSettings(r);
  };
}

async function drawTrackers() {
  const box = $('sTrackers');
  let list;
  try {
    list = await api.trackers();
  } catch (err) {
    // 古い版のホストなど
    if ($('sTrackers') === box) box.textContent = err.message || String(err);
    return;
  }
  if ($('sTrackers') !== box) return; // 読み込み中に描き直した・別の画面に変わった
  box.innerHTML = list.map(trackerCardHtml).join('');
  box.querySelectorAll('[data-tact]').forEach((b) => {
    b.onclick = async () => {
      const card = b.closest('[data-tracker]');
      const id = card.dataset.tracker;
      const label = card.querySelector('.tracker-head b').textContent;
      if (b.dataset.tact === 'test') {
        const r = await runBusy(tr('接続を試しています…'), () => api.testTracker({ id, ...readTrackerCard(card) }));
        if (r) toast(r.message || (r.ok ? tr('接続できました') : tr('接続できませんでした')), r.ok ? 'ok' : undefined);
        return;
      }
      if (b.dataset.tact === 'remove') {
        if (!confirm(tr('{label} の接続先とトークンを消しますか？', { label }))) return;
        if (await runBusy(tr('消しています…'), () => api.removeTracker(id))) toast(tr('消しました'), 'ok');
      } else {
        const r = await runBusy(tr('保存しています…'), () => api.saveTracker({ id, ...readTrackerCard(card) }));
        if (!r) return;
        toast(r.cleared && r.cleared.length ? tr('保存しました。接続先を変えたので、保存していたトークンは消しました。入れ直してください') : tr('保存しました'), 'ok');
      }
      drawTrackers();
    };
  });
}

async function pickRepo(opts) {
  // 遠隔操作中はホストの画面にダイアログが出てしまうので、ホストのフォルダをこの画面で辿って選ぶ
  if (repoTargetHost()) return hostFolderModal(opts || {});
  const r = await run(() => api.chooseRepo({ ...(opts || {}), ...targetOpts(), tab: state.repoOpenMode }));
  if (r) {
    closeDetail();
    state.board = await api.getBoard();
    renderBoard();
    checkEnv();
  }
}

// パスの末尾のフォルダ名（Windows / WSL の \\ にも対応）
function repoFolderName(p) {
  const s = String(p || '').replace(/[\\/]+$/, '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i >= 0 ? s.slice(i + 1) : s;
}

async function openRecentRepo(dir) {
  const onHost = !remoteClient() || repoTargetHost();
  const mine = sideTabs(remoteClient() ? onHost : false);
  if (dir && mine.some((t) => t.active && t.path === dir)) {
    closeModal();
    return;
  }
  const inTab = mine.some((t) => t.path === dir);
  const r = await run(() => api.openRepo(dir, { ...targetOpts(), tab: state.repoOpenMode }));
  if (r) {
    closeModal();
    closeDetail();
    state.board = await api.getBoard();
    renderBoard();
    toast(inTab ? tr('{name} のタブに切り替えました', { name: repoFolderName(r) }) : tr('{name} を開きました', { name: repoFolderName(r) }), 'ok');
    checkEnv();
    return;
  }
  // フォルダが無い・git でないときは履歴から外れているので、モーダル上のカードも消す
  $('modalBox')?.querySelectorAll('[data-recent]').forEach((b) => {
    if (b.dataset.recent === dir) b.remove();
  });
}

// リポジトリを選ぶ: 最近開いたもの / 既存のフォルダを開く / URL からクローン / 新しく作る
// Windows で WSL（Ubuntu など）があれば、このパソコンのフォルダか、WSL の中のフォルダかも選んでもらう
// opts.tab: 'new' なら選んだものを新しいタブで、'replace' なら今のタブで開く（「戻る」で開き直すときは前の選び方のまま）
async function chooseRepo(opts) {
  if (opts && (opts.tab === 'new' || opts.tab === 'replace')) state.repoOpenMode = opts.tab;
  const rc = remoteClient();
  // 遠隔操作中は、ホストのフォルダか、このマシンのフォルダかを選べる（既定は見ているタブの側）
  if (opts && (opts.target === 'host' || opts.target === 'local')) state.repoTarget = opts.target;
  else if (opts && opts.tab) state.repoTarget = viewingHost() ? 'host' : 'local';
  if (state.repoTarget !== 'local') state.repoTarget = 'host';
  const onHost = repoTargetHost();
  const distros = (await api.wslDistros(targetOpts()).catch(() => [])) || [];
  // 選んだ側のタブ（今開いているタブを置き換えるのは、見ている側と同じ側のときだけ）
  const tabs = rc ? sideTabs(onHost) : repoTabsList();
  const activeTab = tabs.find((t) => t.active);
  const current = activeTab ? activeTab.path : '';
  const tabbed = new Set(tabs.map((t) => t.path));
  const asNew = state.repoOpenMode === 'new' && tabs.length < MAX_REPO_TABS;
  const tabNote = !current
    ? ''
    : asNew
      ? `<p class="muted small">${tr('選んだリポジトリを新しいタブで開きます（タブは {n} つまで）。', { n: MAX_REPO_TABS })}</p>`
      : `<p class="muted small">${tr('選んだリポジトリで、今のタブ（{name}）を置き換えます。', { name: esc(repoFolderName(current)) })}${tabs.length < MAX_REPO_TABS ? tr('残しておきたいときは、タブの右の「＋」から開いてください。') : ''}</p>`;
  const bySide = state.board.recentBySide;
  const recent = ((rc && bySide ? bySide[onHost ? 'host' : 'local'] : state.board.settings.recentRepoPaths) || []).filter((p) => p);
  const host = rc ? remoteHostLabel(rc) : '';
  const recentHtml = recent.length
    ? `<p class="repo-section-label">${rc ? (onHost ? tr('ホスト（{host}）で最近開いたリポジトリ', { host: esc(host) }) : tr('このマシンで最近開いたリポジトリ')) : tr('最近開いたリポジトリ')}</p>
       <div class="repo-choices">
         ${recent
           .map((p) => {
             const on = p === current;
             const tag = on ? ` <span class="repo-current-tag">${tr('開いています')}</span>` : tabbed.has(p) ? ` <span class="repo-current-tag">${tr('タブにあります')}</span>` : '';
             return `<button class="btn repo-choice${on ? ' current' : ''}" data-recent="${esc(p)}" ${on ? 'disabled' : ''}>${icon('folder')}<b>${esc(repoFolderName(p))}${tag}</b><small>${esc(p)}</small></button>`;
           })
           .join('')}
       </div>
       <p class="repo-section-label">${tr('または新しく開く')}</p>`
    : '';
  openModal(
    `<h2>${rc ? (onHost ? tr('ホストのリポジトリを選ぶ') : tr('このマシンのリポジトリを選ぶ')) : tr('リポジトリを選ぶ')}</h2>
     ${
       rc
         ? `<div class="mtabs repo-target-tabs" role="tablist">
             <button class="mtab${onHost ? ' active' : ''}" type="button" data-repo-target="host">${icon('monitor')}${tr('ホスト（{host}）', { host: esc(host) })}</button>
             <button class="mtab${onHost ? '' : ' active'}" type="button" data-repo-target="local">${icon('folder')}${tr('このマシン')}</button>
           </div>
           <p class="muted small">${
             onHost
               ? tr('接続先（{host}）のフォルダを選びます。エージェントはホストのそのフォルダで動きます。', { host: esc(host) })
               : tr('このマシンのフォルダを選びます。エージェントはこのマシンで、ホストのタスクと並んで動きます。このマシンのタブはホストには表示されません。')
           }</p>`
         : ''
     }
     ${tabNote}
     ${distros.length ? `<p class="muted small">${tr('選んだフォルダが WSL の中なら、git とエージェント（claude / codex / agy / gemini / cursor-agent）も WSL の中で動かします（WSL の中にも git と使うエージェントが必要です）。')}</p>` : ''}
     ${recentHtml}
     <div class="repo-choices">
       ${
         onHost
           ? `<button class="btn repo-choice" data-pick="">${icon('monitor')}<b>${tr('ホストのフォルダを開く')}</b><small>${tr('{host} のフォルダを、この画面で辿って選びます', { host: esc(host) })}</small></button>`
           : `<button class="btn repo-choice" data-pick="">${icon(distros.length ? 'monitor' : 'folder')}<b>${distros.length ? tr('このパソコンのフォルダを開く') : tr('手元のフォルダを開く')}</b><small>${distros.length ? tr('C:\\Users\\… など') : tr('git リポジトリ、または git で管理していないフォルダ')}</small></button>`
       }
       ${distros.map((d) => `<button class="btn repo-choice" data-pick="${esc(d)}">${icon('terminal')}<b>${tr('{name} のフォルダを開く', { name: esc(d) })}</b><small>${tr('\\\\wsl.localhost\\{name}\\home\\… から開きます', { name: esc(d) })}</small></button>`).join('')}
       <button class="btn repo-choice" id="rpClone">${icon('download')}<b>${tr('URL からクローンする')}</b><small>${tr('https://github.com/owner/repo・git@github.com:owner/repo.git・owner/repo')}</small></button>
       <button class="btn repo-choice" id="rpCreate">${icon('folderPlus')}<b>${tr('新しく作る')}</b><small>${tr('空のリポジトリ（GitHub にも作れます）か、git で管理しないフォルダを作ります')}</small></button>
     </div>
     <div class="modal-actions"><button class="btn ghost" id="rpCancel">${tr('キャンセル')}</button></div>`,
    () => {
      $('rpCancel').onclick = closeModal;
      $('modalBox').querySelectorAll('[data-repo-target]').forEach((b) =>
        b.addEventListener('click', () => {
          if (b.dataset.repoTarget === state.repoTarget) return;
          // 側を変えたら、その側の新しいタブで開く（空きがなければ今のタブを置き換える）
          chooseRepo({ target: b.dataset.repoTarget, tab: 'new' });
        }),
      );
      $('rpClone').onclick = () => repoSetupModal('clone', distros);
      $('rpCreate').onclick = () => repoSetupModal('create', distros);
      $('modalBox').querySelectorAll('[data-pick]').forEach((b) =>
        b.addEventListener('click', () => {
          const d = b.dataset.pick;
          closeModal();
          pickRepo(d ? { wsl: d } : {});
        }),
      );
      $('modalBox').querySelectorAll('[data-recent]').forEach((b) =>
        b.addEventListener('click', () => {
          if (b.disabled) return;
          openRecentRepo(b.dataset.recent);
        }),
      );
    },
  );
}

// ホストのフォルダを辿る一覧（遠隔操作中に使う。ホストの画面にダイアログを出さないため）
// el に描く。onPick(dir) は「pickLabel」のボタンで今のフォルダを選んだとき、onOpenRepo(dir) は一覧の git リポジトリの「開く」
async function mountDirBrowser(el, { start = '', wsl = '', pickLabel = tr('このフォルダを選ぶ'), onPick, onOpenRepo } = {}) {
  const st = { hidden: false, listing: null, seq: 0 };
  const load = async (dir, { first = false } = {}) => {
    const seq = ++st.seq;
    el.querySelector('.db-list')?.classList.add('loading');
    let r;
    try {
      r = await api.browseDirs({ ...targetOpts(), path: dir || '', wsl: first && !dir ? wsl : '', showHidden: st.hidden });
    } catch (err) {
      if (seq !== st.seq) return;
      el.querySelector('.db-list')?.classList.remove('loading');
      toast(err.message);
      // 最初に開けなかったときは、ホームから見せる
      if (first && dir) return load('');
      return;
    }
    if (seq !== st.seq || !el.isConnected) return;
    st.listing = r;
    draw();
  };
  const draw = () => {
    const r = st.listing;
    el.innerHTML = `<div class="dir-browser">
      <div class="input-row"><input class="mono db-path" spellcheck="false" autocomplete="off" value="${esc(r.path)}" title="${esc(tr('パスを入れて Enter で移動します'))}" /><button class="btn db-go">${tr('移動')}</button></div>
      <div class="db-tools">
        <button class="btn ghost small db-up" ${r.parent ? '' : 'disabled'}>${tr('↑ 上のフォルダ')}</button>
        <button class="btn ghost small db-home">${tr('ホーム')}</button>
        <label class="db-hidden"><input type="checkbox" ${st.hidden ? 'checked' : ''} />${tr(' 隠しフォルダも出す')}</label>
        ${r.repo ? `<span class="db-repo-tag">${tr('git リポジトリ')}</span>` : ''}
      </div>
      <div class="db-list">
        ${
          r.dirs.length
            ? r.dirs
                .map(
                  (d) => `<div class="db-row${d.repo ? ' repo' : ''}"><button class="db-dir" data-dir="${esc(d.path)}">${icon(d.repo ? 'branch' : 'folder')}<span>${esc(d.name)}</span></button>${d.repo && onOpenRepo ? `<button class="btn small db-open" data-open="${esc(d.path)}">${tr('開く')}</button>` : ''}</div>`,
                )
                .join('')
            : `<p class="muted small db-empty">${tr('この中にフォルダはありません')}</p>`
        }
        ${r.truncated ? `<p class="muted small db-empty">${tr('フォルダが多いので、先頭の分だけ出しています。パスを入れて移動してください')}</p>` : ''}
      </div>
      ${onPick ? `<div class="db-actions"><button class="btn primary db-pick">${esc(pickLabel)}</button></div>` : ''}
    </div>`;
    const input = el.querySelector('.db-path');
    el.querySelector('.db-go').onclick = () => load(input.value.trim());
    input.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        load(input.value.trim());
      }
    };
    el.querySelector('.db-up').onclick = () => r.parent && load(r.parent);
    el.querySelector('.db-home').onclick = () => load(r.home || '');
    el.querySelector('.db-hidden input').onchange = (e) => ((st.hidden = e.target.checked), load(r.path));
    el.querySelectorAll('[data-dir]').forEach((b) => (b.onclick = () => load(b.dataset.dir)));
    el.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => onOpenRepo(b.dataset.open)));
    const pick = el.querySelector('.db-pick');
    if (pick) pick.onclick = () => onPick(r.path);
  };
  el.innerHTML = `<p class="muted small">${tr('ホストのフォルダを読み込んでいます…')}</p>`;
  await load(start, { first: true });
}

// 遠隔操作中に、ホストのフォルダを辿って git リポジトリを開く画面
function hostFolderModal(opts = {}) {
  const host = remoteHostLabel();
  openModal(
    `<h2>${tr('ホストのフォルダを開く')}</h2>
     <p class="muted small">${tr('接続先（{host}）のフォルダです。開きたいフォルダまで移動して「このフォルダを開く」を押すか、一覧の git リポジトリの「開く」を押します。git で管理していないフォルダも開けます（worktree を作らず、そのフォルダでタスクを動かします）。', { host: esc(host) })}</p>
     <div id="hfBrowser"></div>
     <div class="modal-actions"><button class="btn ghost" id="hfBack">${tr('戻る')}</button></div>`,
    () => {
      $('hfBack').onclick = () => chooseRepo();
      mountDirBrowser($('hfBrowser'), {
        start: '',
        wsl: opts.wsl || '',
        pickLabel: tr('このフォルダを開く'),
        onPick: (dir) => openRecentRepo(dir),
        onOpenRepo: (dir) => openRecentRepo(dir),
      });
    },
  );
}

// URL から推測するフォルダ名（https://github.com/owner/repo.git → repo）
function repoNameFromUrl(url) {
  const last = String(url || '').trim().replace(/[\\/]+$/, '').split(/[/:]/).pop() || '';
  return last.replace(/\.git$/i, '');
}

// クローン（mode='clone'）・新規作成（mode='create'）の画面
async function repoSetupModal(mode, distros = []) {
  const clone = mode === 'clone';
  openModal(
    `<h2>${clone ? tr('URL からクローンする') : tr('新しく作る')}</h2>
     ${clone ? `<label class="field"><span>${tr('リポジトリの URL')}</span><input id="rsUrl" class="mono" placeholder="${esc(tr('https://github.com/owner/repo または owner/repo'))}" autocomplete="off" spellcheck="false" /></label>` : ''}
     ${distros.length ? `<label class="field"><span>${tr('作る場所')}</span><select id="rsWhere"><option value="">${tr('このパソコン')}</option>${distros.map((d) => `<option value="${esc(d)}">${esc(tr('{name}（WSL）', { name: d }))}</option>`).join('')}</select></label>` : ''}
     <label class="field"><span>${tr('置き場所（この中にフォルダを作ります）')}</span>
       <div class="input-row"><input id="rsParent" class="mono" spellcheck="false" /><button class="btn" id="rsBrowse">${tr('選ぶ…')}</button></div></label>
     <div id="rsHostBrowser" class="dir-browser-inline hidden"></div>
     <label class="field"><span>${clone ? tr('フォルダ名（空なら URL から決めます）') : tr('フォルダ名')}</span><input id="rsName" class="mono" spellcheck="false" autocomplete="off" placeholder="${clone ? 'repo' : esc(tr('例: my-app'))}" /></label>
     ${clone ? '' : `<label class="field"><span>${tr('ソース管理')}</span><select id="rsGit"><option value="git">${tr('git で管理する（タスクごとに worktree で作業し、マージ・PR で取り込む）')}</option><option value="none">${tr('git で管理しない（フォルダだけ作る。動画づくりなど、コード以外の作業に）')}</option></select><small>${tr('git で管理しないフォルダでは、タスクはそのフォルダの中で直接動きます。差分・worktree・マージ・PR は使えず、終わったら「完了にする」で完了にします')}</small></label>`}
     ${clone ? '' : `<label class="field" id="rsGhWrap"><span>GitHub</span><select id="rsGh"><option value="">${tr('作らない（手元だけ）')}</option><option value="private">${tr('GitHub にも作る（非公開）')}</option><option value="public">${tr('GitHub にも作る（公開）')}</option></select><small>${tr('GitHub にも作るときは、gh（GitHub CLI）にログインしている必要があります')}</small></label>`}
     <p class="muted small" id="rsPreview"></p>
     <div class="modal-actions"><button class="btn ghost" id="rsBack">${tr('戻る')}</button><button class="btn primary" id="rsOk">${clone ? tr('クローンして開く') : tr('作って開く')}</button></div>`,
    async () => {
      const where = () => ($('rsWhere') ? $('rsWhere').value : '');
      const sep = () => (where() || /^[A-Za-z]:\\|^\\\\/.test($('rsParent').value) ? '\\' : '/');
      const name = () => $('rsName').value.trim() || (clone ? repoNameFromUrl($('rsUrl').value) : '');
      let nameTouched = false;
      const noGit = () => !!$('rsGit') && $('rsGit').value === 'none';
      // WSL のフォルダと、git で管理しないフォルダでは GitHub に作れない
      const syncGh = () => {
        if ($('rsGhWrap')) $('rsGhWrap').hidden = !!where() || noGit();
        if (!clone) $('rsOk').textContent = noGit() ? tr('フォルダを作って開く') : tr('作って開く');
      };
      const preview = () => {
        const p = $('rsParent').value.trim().replace(/[\\/]+$/, '');
        $('rsPreview').textContent = p && name() ? tr('作るフォルダ: {path}', { path: `${p}${sep()}${name()}` }) : '';
      };
      const loadParent = async () => {
        $('rsParent').value = (await api.repoDefaultParent({ ...targetOpts(), ...(where() ? { wsl: where() } : {}) }).catch(() => '')) || '';
        syncGh();
        preview();
      };
      $('rsBack').onclick = () => chooseRepo();
      $('rsBrowse').onclick = async () => {
        // 遠隔操作中は、ホストのフォルダをこの画面で辿って選ぶ
        if (repoTargetHost()) {
          const box = $('rsHostBrowser');
          if (!box.classList.contains('hidden')) return box.classList.add('hidden');
          box.classList.remove('hidden');
          mountDirBrowser(box, {
            start: $('rsParent').value.trim(),
            wsl: where(),
            pickLabel: tr('ここを置き場所にする'),
            onPick: (dir) => {
              $('rsParent').value = dir;
              box.classList.add('hidden');
              preview();
            },
          });
          return;
        }
        const p = await run(() => api.chooseRepoParent({ ...targetOpts(), defaultPath: $('rsParent').value.trim() || undefined }));
        if (p) $('rsParent').value = p;
        preview();
      };
      if ($('rsWhere')) $('rsWhere').onchange = loadParent;
      if ($('rsGit')) $('rsGit').onchange = syncGh;
      $('rsParent').oninput = preview;
      $('rsName').oninput = () => ((nameTouched = !!$('rsName').value.trim()), preview());
      if (clone) $('rsUrl').oninput = () => (nameTouched || ($('rsName').placeholder = repoNameFromUrl($('rsUrl').value) || 'repo'), preview());
      $('rsOk').onclick = async () => {
        const parent = $('rsParent').value.trim();
        const r = clone
          ? await runBusy(tr('クローンしています…（大きいリポジトリは時間がかかります）'), () => api.cloneRepo({ ...targetOpts(), url: $('rsUrl').value.trim(), parent, name: $('rsName').value.trim(), tab: state.repoOpenMode }))
          : await runBusy(noGit() ? tr('フォルダを作っています…') : tr('リポジトリを作っています…'), () => api.createRepo({ ...targetOpts(), parent, name: $('rsName').value.trim(), github: where() || noGit() ? '' : $('rsGh').value, git: !noGit(), tab: state.repoOpenMode }));
        if (!r) return;
        closeModal();
        closeDetail();
        if (r.warning) toast(r.warning);
        else toast(clone ? tr('クローンしました') : r.git === false ? tr('git で管理しないフォルダを作りました') : r.github ? tr('リポジトリを作り、GitHub にも push しました') : tr('リポジトリを作りました'), 'ok');
        state.board = await api.getBoard();
        renderBoard();
        checkEnv();
      };
      (clone ? $('rsUrl') : $('rsName')).focus();
      await loadParent();
    },
  );
}

$('newBtn').onclick = () => newTask();
$('chatBtn').onclick = openChats;
$('laterBtn').onclick = openLaterList;
$('detailBackdrop').addEventListener('mousedown', closeDetailOrBack);
$('detail').addEventListener('animationend', (e) => {
  if (e.target !== e.currentTarget || e.animationName !== 'detail-slide-out') return;
  e.currentTarget.classList.add('hidden');
  e.currentTarget.classList.remove('closing');
});
$('sessionsBtn').onclick = openSessionManager;
$('worktreesBtn').onclick = openWorktreeCleanup;
$('galleryBtn').onclick = () => GalleryView.open();
$('repoMapBtn').onclick = openRepoMap;
$('digestBtn').onclick = () => (typeof window.DigestView?.open === 'function' ? window.DigestView.open() : toast(tr('日・週のまとめを読み込めませんでした')));
$('rcBtn').onclick = openRemoteSettings;
$('mobileBtn').onclick = openMobileSettings;
// アプリの中のターミナル（renderer/terminal-view.js）。画面下のパネルと、タスク詳細の「ターミナル」タブ
$('termBtn').onclick = () => TerminalView.togglePanel();
$('galleryMore').onclick = () => $('galleryBtn').click();
$('rcMore').onclick = () => $('rcBtn').click();
$('termMore').onclick = () => $('termBtn').click();

// まとめて探す検索（上部の「検索」ボタン・⌘K / Ctrl+K）。カードは、別のリポジトリのものならタブを切り替えてから開く
SearchView.init({
  api,
  icon,
  run,
  mdHtml,
  openModal,
  closeModal,
  board: () => state.board,
  statusLabel: (s) => STATUS_LABEL[s] || s,
  timeAgo,
  openCard: async (id, repoPath, current) => {
    closeModal();
    if (repoPath && repoPath !== current) {
      const tabs = state.board.repoTabs || [];
      const active = tabs.find((t) => t.active);
      const tab = tabs.find((t) => t.path === repoPath && !!t.remote === !!(active && active.remote));
      if (!tab) return toast(tr('そのリポジトリはタブにありません'));
      await switchRepoTab(repoPath, tab.remote);
    }
    await selectNew(id);
  },
});
$('searchBtn').onclick = () => SearchView.open();
$('inboxBtn').onclick = toggleInboxView;
TerminalView.init({ api, icon, toast: (msg, isErr) => toast(msg, isErr ? 'error' : 'ok'), currentCard: () => (state.selected ? card(state.selected) : null) });

// ---------------- gh（GitHub CLI）の案内 ----------------
// 入っていなければインストール、ログインしていなければログインまで、この画面からできるようにする

const ghState = { busy: false, lines: [], code: null };

async function refreshGh() {
  const st = await api.ghStatus().catch(() => null);
  renderGh(st);
  return st;
}

function renderGh(st) {
  // 設定画面の上に Issue のダイアログを開くと gh の欄が2つになるので、手前のダイアログのほうを描く
  const el = document.querySelector('#modal:not(.hidden) #ghPanel') || $('ghPanel');
  if (!el) return;
  const part = (id) => el.querySelector(`#${id}`);
  const log = ghState.lines.length ? `<pre class="gh-log">${esc(ghState.lines.slice(-8).join('\n'))}</pre>` : '';
  if (ghState.busy && ghState.code) {
    el.className = 'gh-panel gh-warn';
    el.innerHTML = `${tr('<b>ブラウザで GitHub にログインしてください</b>')}
      <p>${tr('開いたページに、次のコードを入力します。')}</p>
      <div class="gh-code"><code>${esc(ghState.code.code)}</code><button class="btn small" id="ghCopy">${tr('コピー')}</button><button class="btn small ghost" id="ghOpen">${tr('ページを開く')}</button></div>
      <p class="muted small">${tr('ログインが終わると、自動でこの画面に戻ります。')}</p>${log}
      <button class="btn small ghost" id="ghCancel">${tr('やめる')}</button>`;
    part('ghCopy').onclick = () => navigator.clipboard.writeText(ghState.code.code).then(() => toast(tr('コピーしました'), 'ok'));
    part('ghOpen').onclick = () => run(() => api.openExternal(ghState.code.url));
    part('ghCancel').onclick = () => api.ghCancel();
    return;
  }
  if (ghState.busy) {
    el.className = 'gh-panel';
    el.innerHTML = `${tr('<b>処理しています…</b>{v1}', { v1: (log) })}`;
    return;
  }
  if (!st) {
    el.className = 'gh-panel';
    el.textContent = tr('gh の状態を確認できませんでした');
    return;
  }
  if (!st.installed) {
    el.className = 'gh-panel gh-warn';
    el.innerHTML = `${tr('<b>gh（GitHub CLI）が入っていません</b>')}
      <p>${tr('Issue を読み込むのに使います（private リポジトリの Issue も読めるようになります）。')}</p>
      ${st.installer
        ? `<button class="btn primary small" id="ghInstall">${tr('gh をインストールする')}</button> ${tr('<span class="muted small">{v1} で <code>{v2}</code> を実行します</span>', { v1: (esc(st.installer)), v2: (esc(st.installLabel)) })}`
        : `<button class="btn primary small" id="ghDownload">${tr('ダウンロードページを開く')}</button> ${tr('<span class="muted small">インストールしたら「もう一度確認」を押してください</span>')}`}
      <div><button class="btn small ghost" id="ghRecheck">${tr('もう一度確認')}</button></div>${log}
      <p class="muted small">${tr('public リポジトリなら、gh がなくても読み込めます。')}</p>`;
    if (part('ghInstall')) part('ghInstall').onclick = () => ghAction('install');
    if (part('ghDownload')) part('ghDownload').onclick = () => run(() => api.openExternal(st.downloadUrl));
    part('ghRecheck').onclick = refreshGh;
    return;
  }
  if (!st.loggedIn) {
    el.className = 'gh-panel gh-warn';
    el.innerHTML = `${tr('<b>gh は入っていますが、GitHub にログインしていません</b>')}
      <p><button class="btn primary small" id="ghLogin">${tr('GitHub にログイン')}</button> ${tr('<span class="muted small">ブラウザが開くので、表示されたコードを入力します</span>')}</p>
      <div><button class="btn small ghost" id="ghRecheck">${tr('もう一度確認')}</button></div>${log}`;
    part('ghLogin').onclick = () => ghAction('login');
    part('ghRecheck').onclick = refreshGh;
    return;
  }
  if (st.hasProjectScope === false && state.board.settings.issueStatusSync !== false) {
    el.className = 'gh-panel gh-warn';
    el.innerHTML = `${tr('<span>{v1}gh で GitHub にログインしています{v2}</span>', { v1: (icon('check')), v2: (st.user ? tr('（<b>{v1}</b>）', { v1: (esc(st.user)) }) : '') })}
      <p>${tr('Issue のステータス（GitHub Projects の In progress / In review / Done）を自動で変えるには、project の権限が必要です。')}</p>
      <p><button class="btn primary small" id="ghScope">${tr('Projects の権限を追加')}</button> ${tr('<span class="muted small">ブラウザが開くので、表示されたコードを入力します</span>')}</p>
      <div><button class="btn small ghost" id="ghRecheck">${tr('もう一度確認')}</button></div>${log}`;
    part('ghScope').onclick = () => ghAction('scope');
    part('ghRecheck').onclick = refreshGh;
    return;
  }
  el.className = 'gh-panel ok';
  el.innerHTML = `${tr('<span>{v1}gh で GitHub にログインしています{v2}</span>', { v1: (icon('check')), v2: (st.user ? tr('（<b>{v1}</b>）', { v1: (esc(st.user)) }) : '') })}`;
}

async function ghAction(kind) {
  ghState.busy = true;
  ghState.lines = [];
  ghState.code = null;
  renderGh(null);
  try {
    const st = await (kind === 'install' ? api.ghInstall() : kind === 'scope' ? api.ghAddProjectScope() : api.ghLogin());
    ghState.busy = false;
    ghState.code = null;
    toast(kind === 'install' ? tr('gh をインストールしました') : kind === 'scope' ? tr('project の権限を追加しました') : tr('GitHub にログインしました'), 'ok');
    renderGh(st);
    // インストールが終わったら、続けてログインも案内する
    if (kind === 'install' && st && st.installed && !st.loggedIn) toast(tr('続けて「GitHub にログイン」を押してください'), 'ok');
  } catch (err) {
    ghState.busy = false;
    ghState.code = null;
    toast(err.message);
    refreshGh();
  }
}

api.onGh((ev) => {
  if (ev.type === 'code') ghState.code = ev;
  else if (ev.type === 'line') ghState.lines.push(ev.line);
  if (ghState.busy) renderGh(null);
});

// ---------------- 通知（右上のベル） ----------------


function timeAgo(t) {
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (s < 60) return tr('たった今');
  if (s < 3600) return tr('{n}分前', { n: Math.floor(s / 60) });
  if (s < 86400) return tr('{n}時間前', { n: Math.floor(s / 3600) });
  return new Date(t).toLocaleString(typeof I18n !== 'undefined' ? I18n.locale() : undefined);
}

function notifItemHtml(n) {
  const alive = !!card(n.cardId);
  const action =
    n.action && !n.actedAt && alive
      ? `<button class="btn small primary" data-nact="${esc(n.id)}">${esc(n.actionLabel || tr('実行'))}</button>`
      : n.action && n.actedAt ? `<span class="muted small">${tr('対応済み')}</span>` : '';
  return `<div class="notif-item ${n.read ? '' : 'unread'} k-${esc(n.kind)}" data-nid="${esc(n.id)}" data-card="${alive ? esc(n.cardId) : ''}">
    <span class="notif-icon">${icon(NOTIF_ICON[n.kind] || 'bell')}</span>
    <div class="notif-main">
      <div class="notif-title">${esc(n.title)}</div>
      ${n.body ? `<div class="notif-body">${esc(plainText(n.body))}</div>` : ''}
      <div class="notif-foot"><span class="muted small">${timeAgo(n.t)}</span>${action}</div>
    </div>
    <button class="icon notif-x" data-nclear="${esc(n.id)}" title="${esc(tr('この通知を消す'))}">✕</button>
  </div>`;
}

function renderNotifications() {
  const list = state.board.notifications || [];
  const unread = list.filter((n) => !n.read).length;
  $('notifCount').textContent = unread > 99 ? '99+' : String(unread);
  $('notifCount').classList.toggle('hidden', !unread);
  const panel = $('notifPanel');
  if (panel.classList.contains('hidden')) return;
  panel.innerHTML = `
    <div class="notif-head"><b>${tr('通知')}</b><span class="spacer"></span>
      ${unread ? `<button class="btn small ghost" data-nall="read">${tr('すべて既読')}</button>` : ''}
      ${list.length ? `<button class="btn small ghost" data-nall="clear">${tr('すべて消す')}</button>` : ''}
    </div>
    <div class="notif-list">${list.length ? list.map(notifItemHtml).join('') : `<p class="muted pad">${tr('通知はまだありません')}</p>`}</div>`;
}

function closeNotifications() {
  const panel = $('notifPanel');
  if (panel.classList.contains('hidden')) return;
  panel.classList.add('hidden');
  // 開いているあいだに見た通知は既読にする
  const ids = (state.board.notifications || []).filter((n) => !n.read).map((n) => n.id);
  if (ids.length) run(() => api.readNotifications(ids));
}

$('notifBtn').onclick = (e) => {
  e.stopPropagation();
  const panel = $('notifPanel');
  if (!panel.classList.contains('hidden')) return closeNotifications();
  panel.classList.remove('hidden');
  renderNotifications();
};
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('.notif-wrap')) closeNotifications();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeNotifications();
});
$('notifPanel').addEventListener('click', async (e) => {
  const all = e.target.closest('[data-nall]');
  if (all) {
    if (all.dataset.nall === 'read') run(() => api.readNotifications());
    else run(() => api.clearNotifications());
    return;
  }
  const x = e.target.closest('[data-nclear]');
  if (x) return run(() => api.clearNotifications([x.dataset.nclear]));
  const act = e.target.closest('[data-nact]');
  if (act) {
    const n = (state.board.notifications || []).find((v) => v.id === act.dataset.nact);
    const c = n && card(n.cardId);
    const r = await runBusy(tr('スキルの提案を頼んでいます…'), () => api.actNotification(act.dataset.nact).then((v) => v || {}), tr('スキルの提案を新しい会話で頼みました。返事が来たら、下の欄から追加したいものを伝えてください'));
    const to = (r && r.cardId) || (c && c.id);
    if (r && to) {
      closeNotifications();
      selectNew(to);
    }
    return;
  }
  const item = e.target.closest('.notif-item');
  if (item && item.dataset.card) {
    run(() => api.readNotifications([item.dataset.nid]));
    closeNotifications();
    select(item.dataset.card);
  } else if (item && item.classList.contains('k-schedule')) {
    // カードを作れなかったスケジュールの失敗: 開くカードがないので、スケジューラ画面で確かめてもらう
    run(() => api.readNotifications([item.dataset.nid]));
    closeNotifications();
    setView('scheduler');
  }
});

// ---------------- 更新の受信 ----------------

// RC設定を開いているときの描き直し。接続の段階（接続中・再開中・失敗）が変わったときだけ呼ぶ（入力中の欄を消さないため）
let remoteDialogRedraw = null;
let remotePhase = '';
const remotePhaseOf = (rs) => {
  const c = rs?.client || {};
  const r = c.reconnecting;
  return [rs?.role, c.canResume, c.resumeError, r ? `${r.attempt}:${r.lastError}` : '', c.currentId, (c.history || []).map((h) => `${h.id}:${h.hasToken}`).join(',')].join('|');
};

api.onRemote((rs) => {
  if (!state.board) state.board = { settings: {}, cards: [] };
  state.board.remoteSession = rs;
  renderRemoteInfo();
  const phase = remotePhaseOf(rs);
  if (phase !== remotePhase) {
    remotePhase = phase;
    if (remoteDialogRedraw && $('rcBox') && !isBusy()) remoteDialogRedraw();
    else if (!$('rcBox')) remoteDialogRedraw = null;
  }
});

// フックが動いた。設定画面を開いていれば「最近の実行」だけ描き直す（書きかけの欄は消さない）
api.onHooks((st) => {
  if ($('sHooksHistory')) drawHooksHistory(st);
});

// CLI・MCP の状態が変わった（ペアリングした・コードの期限が切れた など）。設定画面を開いていれば描き直す
api.onCli((st) => {
  if ($('sCli') && !isBusy()) drawCliSettings(st);
});

// スマホから使うの状態が変わった（トンネルの URL が出た・スマホがつながった など）。開いているダイアログを描き直す
api.onMobile((st) => {
  if (mobileDialogRedraw && $('mbBox') && !isBusy()) mobileDialogRedraw(st);
  else if (!$('mbBox')) mobileDialogRedraw = null;
});

api.onBoard((board) => {
  const before = state.board;
  const prevMap = state.board && state.board.repoMap;
  const prevRepo = state.board?.settings?.repoPath;
  state.board = board;
  handoffFx(before, board);
  repoMapDialogRedraw?.(board.repoMap);
  // 裏で作っていた地図ができたら知らせる（初めて開いたリポジトリでは、開いたときに作り始める）
  if (!POPOUT_ID && prevMap && prevMap.running && board.repoMap && !board.repoMap.running && prevRepo === board.settings?.repoPath) {
    if (board.repoMap.error) toast(tr('リポジトリの地図を作れませんでした: {message}', { message: board.repoMap.error }));
    else if (board.repoMap.exists && !$('rmBox')) toast(tr('リポジトリの地図を作りました（右上の「…」→「リポジトリの地図」で見られます）'), 'ok');
  }
  renderBoard();
  milestoneFx.push(before, board);
  playFx.push(before, board);
  updateTrackerStatus(board);
  markSeenIfOpen();
  if (state.selected) {
    renderDetailHead();
    const c = card(state.selected);
    if (c) {
      ensureLogsFresh(c);
      updateBtwTab(c);
      // サブタスクがなくなって、今のタブが消えたら開き直す
      const tabBefore = state.tab;
      updateTabsFor(c);
      if (state.tab !== tabBefore) renderDetailBody();
      drawLogActions(c);
      // 実行が終わった・マージしたなど状態が変わったら worktree タブを読み直す
      if (state.tab === 'worktree' && state.wtStatus !== `${c.id}:${c.status}:${c.worktreePath || ''}`) {
        if (state.wtStatus) renderWorktree(c, { quiet: true });
      }
      state.wtStatus = `${c.id}:${c.status}:${c.worktreePath || ''}`;
      if (state.tab === 'progress' || state.tab === 'subtasks') scheduleProgress();
      if (state.tab === 'diff') drawDiffCommentBar(c); // 「送る」を押せるかは、タスクの状態で変わる
      // 説明ツアーができた・失敗したら描き直す（差分は読み直さない）
      if (state.tab === 'diff' && diffUi.cardId === c.id && diffUi.redraw && diffUi.tourSig !== diffTourSig(c)) redrawDiffKeepingInput();
      // 質問の答えが届いた・質問が増えた／消えたら、行の横の箱を描き直す（書きかけの入力欄は保つ）
      else if (state.tab === 'diff' && diffUi.cardId === c.id && diffUi.redraw && $('diffFiles') && diffUi.qsig !== diffQuestionSig()) redrawDiffKeepingInput();
      // 開始して worktree ができたら、案内の代わりにターミナルを出す（出しているターミナルは作り直さない）
      if (state.tab === 'terminal') renderDetailBody();
      if (state.tab === 'browser') BrowserView.update(c); // 選んだ部品を送れるかは、タスクの状態で変わる
      if (state.tab === 'compare') CompareView.update(c); // 撮り終わった・失敗したら描き直す
      if (state.tab === 'verify') VerifyView.update(c); // 録画が進んだ・終わったら描き直す
      if (state.tab === 'btw') {
        const list = $('btwList');
        if (list) list.innerHTML = btwListHtml(c);
        // 実行中かどうかが変わったら作り直す
        const live = c.status === 'running' || c.status === 'queued';
        if ($('btwInput') && $('btwInput').disabled === live) renderDetailBody();
        else {
          const help = $('detailBody').querySelector('.btw > p');
          if (help) help.textContent = btwHelp(c);
          const hint = $('detailBody').querySelector('.btw-actions span');
          if (hint) hint.textContent = btwHint(c); // 質問の返事を待っているかで変わる
        }
      }
    }
  }
});
// ---- 受け渡しのアニメ（判定は AgentSprite.handoffBetween。前のボードと今のボードをくらべて、変わったカードだけ 1 回出す） ----
const handoffTypes = new Map(); // カードの id → 今出している受け渡しの種類（ひとことの文に使う）
const handoffWho = (c) => AgentSprite.characterFor({ agent: agentOf(c), persona: c.persona, character: c.character });
function handoffFx(before, board) {
  if (Fx.level() === 'off') return;
  const old = new Map(((before && before.cards) || []).map((c) => [c.id, c]));
  for (const c of (board && board.cards) || []) {
    const was = old.get(c.id);
    if (!was || isChat(c)) continue;
    const h = AgentSprite.handoffBetween(AgentSprite.handoffSnapshot(was, handoffWho(was)), AgentSprite.handoffSnapshot(c, handoffWho(c)));
    if (!h) continue;
    handoffTypes.set(c.id, h.type);
    AgentSprite.handoff(c.id, h);
  }
}
// ---- 節目のお祝い（判定は renderer/milestones.js。ボードの前の状態と今の状態をくらべて、まとめて 1 回だけ出す） ----
function celebrationToast(s) {
  const msg =
    s.kind === 'reviewPassed'
      ? s.count > 1 ? tr('{n} 件のレビューを通過しました！', { n: s.count }) : tr('レビューを通過しました！')
      : s.count > 1 ? tr('{n} 件をマージしました！', { n: s.count }) : tr('マージしました！');
  // マージのボタンなどで、くわしいお知らせ（「main にマージしました」など）を出したばかりなら、それを残す
  const recent = toast.shown && toast.shown.kind === 'ok' && Date.now() - toast.shown.at < 3000 && !$('toast').classList.contains('hidden');
  if (!recent) toast(msg, 'ok');
}
const milestoneFx = Milestones.collector((s) => {
  if (!s.celebrate) {
    Fx.sound('error'); // 失敗は祝わず、控えめに音だけ
    return;
  }
  const el = s.anchor ? document.querySelector(`#board .card[data-id="${CSS.escape(s.anchor)}"]`) : null;
  Fx.celebrate(s.celebrate, el && el.getClientRects().length ? el : null);
  Fx.sound(s.sound);
  if (Fx.level() !== 'off') for (const id of s.cheer) AgentSprite.cheer(id);
  if (s.kind !== 'done') celebrationToast(s);
});
// ---- 遊びの要素（記録はアプリ本体。数え方・実績・レベルは renderer/play.js） ----
const playOn = () => (state.board && state.board.settings && state.board.settings.playOn) !== false;
// ヘッダーの「今日 N 件完了」「連続 N 日」（炎のアイコン）とレベル。押すと実績の一覧を開く
function renderPlayInfo() {
  const el = $('playInfo');
  if (!el) return;
  const on = playOn() && !!state.board.play;
  el.classList.toggle('hidden', !on);
  const s = on ? Play.summary(state.board.play, Date.now()) : null;
  AgentSprite.setLevel(s ? s.level.level : 0, s ? Play.gearOf(state.board.play) : null); // オフならロボットの飾りも外す
  if (!s) return;
  el.innerHTML = `<span class="play-today">${esc(tr('今日 {n} 件完了', { n: s.today }))}</span><span class="play-streak${s.streak ? '' : ' cold'}">${icon('flame')}${esc(tr('連続 {n} 日', { n: s.streak }))}</span><span class="play-lv">${esc(tr('Lv {n}', { n: s.level.level }))}</span>`;
  el.title = tr('実績とロボットのレベルを見ます（実績 {got}/{all}・完了 {total} 件）', { got: s.unlocked, all: s.all, total: s.total });
}
// 実績の一覧（取っていないものはシルエット）
function openAchievements() {
  const play = state.board.play || Play.emptyPlay();
  const s = Play.summary(play, Date.now());
  const lv = s.level;
  const next = lv.to == null ? tr('最高レベルです') : tr('次のレベルまで、あと {n} 件', { n: lv.to - s.total });
  const items = Play.ACHIEVEMENTS.map((a) => {
    const at = play.achievements && play.achievements[a.id];
    const when = at && at > 1 ? new Date(at).toLocaleDateString(I18n.locale()) : '';
    return `<li class="ach ${at ? 'got' : 'locked'}" title="${esc(at ? tr(a.desc) : tr('まだ取っていません: {desc}', { desc: tr(a.desc) }))}">
      <span class="ach-icon" style="--ach:${a.color}" aria-hidden="true">${icon(a.icon)}</span>
      <span class="ach-text"><b>${esc(at ? tr(a.title) : '？？？')}</b><small>${esc(tr(a.desc))}</small>${when ? `<small class="ach-when">${esc(when)}</small>` : ''}</span></li>`;
  }).join('');
  openModal(
    `<h2>${tr('実績の一覧')}</h2>
     <div class="play-head">
       <div class="play-stat"><b>${s.today}</b><small>${tr('今日の完了')}</small></div>
       <div class="play-stat"><b>${s.todayMerged}</b><small>${tr('今日のマージ')}</small></div>
       <div class="play-stat"><b>${icon('flame')}${s.streak}</b><small>${tr('連続した日数')}</small></div>
       <div class="play-stat"><b>${s.total}</b><small>${tr('完了の合計')}</small></div>
     </div>
     <div class="play-level"><span class="play-lv">${esc(tr('Lv {n}', { n: lv.level }))}</span><span class="play-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(lv.progress * 100)}"><i style="width:${Math.round(lv.progress * 100)}%"></i></span><small class="muted">${esc(next)}</small></div>
     <p class="muted small">${tr('完了した数でロボットのレベルが上がり、レベルに応じて飾りが付きます。記録はこの PC にだけ残し、外には送りません。')}</p>
     ${gearSection(play, lv.level)}
     <ul class="ach-list">${items}</ul>
     <p class="muted small">${tr('実績 {got}/{all}', { got: s.unlocked, all: s.all })}${playOn() ? '' : ` · ${tr('遊びの要素の表示はオフです（設定の「全般」で変えられます）')}`}</p>
     <div class="modal-actions"><button class="btn primary" id="achClose">${tr('閉じる')}</button></div>`,
    () => {
      $('achClose').onclick = closeModal;
      drawGearPreview(play, lv.level);
    },
  );
}
// ロボットの装備（マージした数で帽子、差し戻しなしでマージした数で道具）。今の姿の見本と、取った・まだの装備
function gearSection(play, level) {
  const g = Play.gearOf(play);
  const slotName = { hat: tr('帽子'), tool: tr('道具') };
  const rows = g.items.map((x) => {
    const worn = g[x.slot] === x.id;
    const left = Math.max(0, x.need - x.have);
    const note = x.got ? (worn ? tr('身につけています') : tr('持っています')) : tr('あと {n} 件', { n: left });
    return `<li class="gear ${x.got ? 'got' : 'locked'}${worn ? ' worn' : ''}" title="${esc(tr(x.desc))}"><span class="gear-slot">${esc(slotName[x.slot])}</span><b>${esc(x.got ? tr(x.title) : '？？？')}</b><small>${esc(tr(x.desc))}</small><small class="gear-note">${esc(note)}</small></li>`;
  }).join('');
  const s = Play.stats(play);
  return `<div class="gear-box">
      <canvas id="gearPreview" class="gear-preview" width="88" height="104" aria-label="${esc(tr('今のロボット'))}"></canvas>
      <div class="gear-side"><h3>${tr('ロボットの装備')}</h3>
        <p class="muted small">${esc(tr('マージした数で帽子が、差し戻しなしでマージした数で道具が付きます（マージ {m} 件・差し戻しなし {c} 件）', { m: s.merged, c: s.cleanMerged }))}</p>
        <ul class="gear-list">${rows}</ul></div>
    </div>`;
}
// 見本のロボット（実績の一覧の左上）。遊びの要素をオフにしていても、ここでは今の姿を見せる
function drawGearPreview(play, level) {
  const cv = $('gearPreview');
  if (!cv || !window.AgentSprite) return;
  const dpr = window.devicePixelRatio || 1;
  const W = 88;
  const H = 104;
  cv.width = W * dpr;
  cv.height = H * dpr;
  cv.style.width = `${W}px`;
  cv.style.height = `${H}px`;
  const ctx = cv.getContext('2d');
  ctx.scale(dpr, dpr);
  const u = 6;
  const r = (x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(Math.round(17 + x * u), Math.round(18 + y * u), Math.ceil(w * u), Math.ceil(h * u));
  };
  const th = AgentSprite.readTheme();
  const gear = Play.gearOf(play);
  AgentSprite.drawCharacter(r, 0, 0, 'robot', AgentSprite.colorFor('claude'), 'done', 1, th, { decor: { level, hat: gear.hat, tool: gear.tool } });
}
// 実績を取った・レベルが上がったときのお祝い。節目のお祝い（完了・マージ）のあとに、1 つずつ出す
const playFx = (() => {
  const queue = [];
  let timer = null;
  const show = (item) => {
    Fx.celebrate('achievement', $('playInfo') && $('playInfo').getClientRects().length ? $('playInfo') : null);
    Fx.sound('achievement');
    toast(item.msg, 'ok');
  };
  const next = (wait) => {
    if (timer || !queue.length) return;
    timer = setTimeout(() => {
      timer = null;
      const item = queue.shift();
      if (playOn()) show(item);
      next(3200);
    }, wait);
  };
  return {
    push(before, board) {
      const a = before && before.play;
      const b = board && board.play;
      if (!a || !b || !playOn()) return;
      for (const id of Play.newlyUnlocked(a, b)) {
        const def = Play.ACHIEVEMENTS.find((x) => x.id === id);
        queue.push({ msg: tr('実績「{title}」を取りました！', { title: tr(def.title) }) });
      }
      const la = Play.levelOf(a.totals && a.totals.done).level;
      const lb = Play.levelOf(b.totals && b.totals.done).level;
      if (lb > la) queue.push({ msg: tr('ロボットがレベル {n} に上がりました！', { n: lb }) });
      for (const id of Play.newGear(a, b)) {
        const def = Play.GEAR.find((x) => x.id === id);
        queue.push({ msg: tr('ロボットが「{title}」を手に入れました！', { title: tr(def.title) }) });
      }
      next(1500);
    },
  };
})();
// お祝いの演出はメインのウィンドウだけで出す（タスクの別ウィンドウと二重に出さない）
if (POPOUT_ID) milestoneFx.push = playFx.push = () => {};
$('playInfo')?.addEventListener('click', openAchievements);
// Markdown の中のリンク（ログ・チャット・モーダル）はデフォルトブラウザで開く。開いてよい URL かは main.js が確かめる
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('.md-link');
  if (!a) return;
  e.preventDefault();
  run(() => api.openExternal(a.dataset.url));
});
// コードブロックの右上の「コピー」。ログは後から足されて増えるので、document でまとめて受ける
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('.md-copy');
  if (!b) return;
  const code = b.parentElement.querySelector('pre.md-code code');
  navigator.clipboard.writeText(code ? code.textContent : '').then(
    () => {
      b.textContent = tr('コピーしました');
      b.classList.add('copied');
      clearTimeout(b._copiedTimer);
      b._copiedTimer = setTimeout(() => {
        b.textContent = tr('コピー');
        b.classList.remove('copied');
      }, 1500);
    },
    () => toast(tr('コピーできませんでした')),
  );
});

api.onLog(({ id, entry }) => {
  if (!state.logs.has(id)) return;
  const current = card(id);
  // 戻したあとは版が進んでいる。読み直す前に足すと、捨てたログの末尾に新しい行が残る
  if (current && state.logsVersion.get(id) !== current.logsVersion) return;
  state.logs.get(id).push(entry);
  if (state.selected === id && state.tab === 'log') {
    const body = $('detailBody');
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 60;
    const c = card(id);
    if (c) appendChatLog(body, c, entry);
    if (atBottom) body.scrollTop = body.scrollHeight;
  } else if (state.selected === id && state.tab === 'chat') {
    const c = card(id);
    if (c) updateChatTab(c);
  } else if (state.selected === id && state.tab === 'progress') scheduleProgress();
});
api.onFocus((id) => card(id) && select(id));
// 別ウィンドウで出しているタスクが変わった（開いた・閉じた・中で別のタスクを開いた）
function setPoppedOut(ids) {
  if (POPOUT_ID || !Array.isArray(ids)) return;
  poppedOut.clear();
  for (const id of ids) poppedOut.add(id);
  renderBoard();
}
api.onPopouts(setPoppedOut);
// 別ウィンドウの「メインのウィンドウに戻す」: そのタスクを詳細パネルで開く（ほかのリポジトリのタスクなら、そのタブに切り替えてから）
api.onPopoutBack(({ id, repoPath } = {}) => !POPOUT_ID && id && openCardInRepo(id, repoPath));
if (!POPOUT_ID) api.popouts().then(setPoppedOut, () => {});

// カードと進捗タブのロボットを動かす（画面に出ている Canvas だけを描く）
AgentSprite.start((id) => {
  const c = card(id);
  return c ? spriteInfo(c) : null;
});
setInterval(() => {
  document.querySelectorAll('.elapsed[data-since]').forEach((el) => (el.textContent = elapsed(Number(el.dataset.since))));
  // 「あと約○分」も時間とともに書き直す
  document.querySelectorAll('.eta[data-eta]').forEach((el) => {
    const e = etaOf(card(el.dataset.eta));
    const x = e && (el.dataset.etaPart === 'current' ? e.current : e.overall);
    if (x) el.textContent = tr('{pct}%・{v}', { pct: x.pct, v: remainingText(x.remainingMs) });
  });
}, 1000);

// git や、使う設定のエージェントのコマンドが見つからないときは画面上部に案内を出す
async function checkEnv() {
  const env = await run(() => api.checkEnv());
  if (!env) return;
  const msgs = [];
  const on = enabledAgents();
  const has = (a) => (env.agents ? !!env.agents[a] : a === 'claude' ? !!env.claude : true);
  if (env.wsl) {
    if (!env.git) msgs.push(tr('{v1}（WSL）の中に git が見つかりません。{v1} のターミナルで sudo apt install git を実行してください。', { v1: env.wsl }));
    for (const a of on) if (!has(a)) msgs.push(tr('{v1}（WSL）の中に {v2} が見つかりません。{v1} のターミナルで {v3} をインストールしてログインしてください（このリポジトリのタスクは {v1} の中で動きます）。', { v1: env.wsl, v2: a, v3: agentLabel(a) }));
  } else {
    if (!env.git) {
      const gitMsg = env.platform === 'win32'
        ? tr('git が見つかりません。Git for Windows（https://git-scm.com/）をインストールしてから、アプリを再起動してください。')
        : env.platform === 'darwin'
          ? tr('git が見つかりません。ターミナルで xcode-select --install を実行するか Homebrew で git をインストールしてから、アプリを再起動してください。')
          : tr('git が見つかりません。git をインストールしてから、アプリを再起動してください。');
      msgs.push(gitMsg);
    }
    for (const a of on) if (!has(a)) msgs.push(tr('{v1} コマンドが見つかりません。{v2} をインストールしてログインするか、「設定」で {v1} のフルパスを指定してください（ターミナルで which {v1}、Windows なら where {v1} で調べられます）。使わないなら、「設定」の「使うエージェント」でチェックを外してください。', { v1: a, v2: agentLabel(a) }));
  }
  const el = $('envBanner');
  el.innerHTML = msgs.map((m) => `<div>${icon('alert')}${esc(m)}</div>`).join('');
  el.classList.toggle('hidden', msgs.length === 0);
}

// ---- メニューバー（タスクトレイ）の常駐 ----
// このマシンだけの設定なので、ボードの設定ではなく本体に聞く（遠隔操作でホストを見ていても、このマシンの値）。選んだらすぐ保存する
async function bindTraySetting() {
  const box = $('sTrayBox');
  const x = $('sTray');
  if (!box || !x || typeof api.trayStatus !== 'function') return;
  const st = await api.trayStatus().catch(() => null);
  if (!st || !st.available || !$('sTray')) return;
  x.checked = !!st.setting;
  box.classList.remove('hidden');
  x.onchange = async () => {
    const r = await run(() => api.setTray(x.checked), x.checked ? tr('メニューバーに常駐します') : tr('メニューバーの常駐をやめました'));
    if (!r) x.checked = !x.checked;
  };
}

// ---- アプリの更新 ----
// 設定の「アプリの更新」の中身（状態は main の update:status / update:changed）
function updatePanelHtml(u) {
  if (!u) return tr('<p class="muted">新しい版を確かめています…</p>');
  const cur = `${tr('今の版: <b>v{v1}</b>', { v1: (esc(u.currentVersion)) })}`;
  if (!u.supported) return `<p>${cur}</p><p class="muted">${esc(u.reason)}</p>`;
  const checked = u.checkedAt ? `${tr('（{v1} に確かめました）', { v1: (esc(new Date(u.checkedAt).toLocaleString(I18n.locale()))) })}` : '';
  let msg;
  let actions = '';
  if (u.quitting || u.state === 'installing') msg = `<p>${tr('v{v1} に更新しています。アプリを終了して入れ替え、起動し直します…', { v1: (esc(u.latestVersion)) })}</p>`;
  else if (u.state === 'checking') msg = tr('<p class="muted">新しい版を確かめています…</p>');
  else if (u.state === 'available') {
    msg = `<p>${tr('<b>新しい版 v{v1} があります。</b> <a href="#" id="updNotes">変更点を見る</a>', { v1: (esc(u.latestVersion)) })}</p>`;
    actions = `<button class="btn primary small" id="updInstall" type="button">${tr('新しいバージョンに更新')}</button>`;
  } else if (u.state === 'preparing') msg = `<p>${tr('新しい版 v{v1} を準備中です（この OS 向けのファイルがまだそろっていません）。しばらくしてからもう一度確かめてください。', { v1: (esc(u.latestVersion)) })}</p>`;
  else if (u.state === 'latest') msg = `<p class="muted">${tr('最新の版です{v1}', { v1: (checked) })}</p>`;
  else if (u.state === 'error') msg = `<p class="upd-warn">${esc(u.error)}</p>`;
  else msg = '';
  const busy = u.quitting || u.state === 'installing' || u.state === 'checking';
  if (state.updateFailedLog) msg += tr('<p class="upd-warn">前回の更新はできませんでした。<a href="#" id="updLog">更新の記録を開く</a></p>');
  return `<p>${cur}</p>${msg}
    <div class="upd-actions">${actions}<button class="btn small" id="updCheck" type="button" ${busy ? 'disabled' : ''}>${tr('新しい版を確かめる')}</button></div>
    <label class="check"><input type="checkbox" id="updAuto" ${u.autoUpdate ? 'checked' : ''} /> ${tr('新しい版が出たら自動で更新する')}</label>
    <small>${tr('アプリは起動したときと6時間ごとに新しい版を確かめます。自動で更新するときは、実行中・待機中のタスクがなくなるのを待ってから、アプリを終了して入れ替え、起動し直します。更新すると、手で入れたときと同じ場所（{v1}）に入ります。', { v1: (u.platform === 'win32' ? '%LOCALAPPDATA%\\Programs\\Worktree Kanban' : tr('/Applications または ~/.local/bin')) })}</small>`;
}

function bindUpdatePanel() {
  const el = $('updPanel');
  if (!el) return;
  el.innerHTML = updatePanelHtml(state.update);
  const u = state.update;
  if ($('updCheck')) $('updCheck').onclick = () => run(async () => setUpdate(await api.checkUpdate()));
  if ($('updAuto')) $('updAuto').onchange = () => run(async () => setUpdate(await api.setAutoUpdate($('updAuto').checked)), $('updAuto').checked ? tr('新しい版が出たら自動で更新します') : tr('自動で更新しないようにしました'));
  if ($('updNotes')) $('updNotes').onclick = (e) => {
    e.preventDefault();
    run(() => api.openExternal(u.releaseUrl));
  };
  if ($('updInstall')) $('updInstall').onclick = () => installUpdate();
  if ($('updLog')) $('updLog').onclick = (e) => {
    e.preventDefault();
    run(() => api.openUpdateLog());
  };
}

async function installUpdate() {
  const u = await run(() => api.updateStatus());
  if (!u) return;
  const { running = 0, queued = 0 } = u.active || {};
  const tasks = running || queued ? `

${tr('{v1}のタスクは中断します（それまでの変更はタスクのブランチにコミットし、起動し直したあとに「再開」で続けられます）。', { v1: ([running && `${tr('実行中 {v1} 件', { v1: (running) })}`, queued && `${tr('待機中 {v1} 件', { v1: (queued) })}`].filter(Boolean).join(tr('・'))) })}` : '';
  if (!confirm(`${tr('v{v1} に更新します。アプリを終了して新しい版に入れ替え、起動し直します（1分ほどかかります）。{v2}\n\n更新しますか？', { v1: (u.latestVersion), v2: (tasks) })}`)) return;
  const r = await run(() => api.installUpdate());
  if (r) setUpdate(r);
}

function setUpdate(u) {
  if (!u) return;
  state.update = u;
  if ($('updPanel')) bindUpdatePanel();
  // 左上の版の横に、新しい版があることを出す（押すと設定を開く）
  const badge = $('updateBadge');
  if (badge) {
    const on = u.supported && (u.state === 'available' || u.state === 'installing' || u.quitting);
    badge.classList.toggle('hidden', !on);
    badge.textContent = u.state === 'installing' || u.quitting ? tr('更新しています…') : `${tr('v{v1} に更新できます', { v1: (u.latestVersion) })}`;
  }
}

I18n.localizeDom(document);
api.updateStatus().then((u) => {
  setUpdate(u);
  // 前の起動で更新したときの結果を一度だけ知らせる
  const r = u.lastResult;
  if (!r || POPOUT_ID) return; // 前の更新の結果はメインのウィンドウで一度だけ知らせる
  if (r.ok) toast(`${tr('v{v1} に更新しました', { v1: (r.to) })}`, 'ok');
  else toast(`${tr('v{v1} に更新できませんでした（v{v2} のままです）。詳しくは設定の「アプリの更新」から記録を開いて確かめてください', { v1: (r.to), v2: (u.currentVersion) })}`);
  api.dismissUpdateResult().catch(() => {});
  if (!r.ok) state.updateFailedLog = true;
}, () => {});
api.onUpdate(setUpdate);
$('updateBadge')?.addEventListener('click', () => openSettings('update'));

// 左上に、いま動いているアプリのバージョンを出す
api.appInfo().then(
  (i) => {
    $('appVersion').textContent = `v${i.version}${i.packaged ? '' : tr('（開発版）')}`;
    $('appVersion').title = `Worktree Kanban v${i.version}`;
  },
  () => {},
);

// 右側の詳細パネルは、左端をドラッグして幅を変えられる（タブを切り替えても幅は変わらない）
(function setupDetailResize() {
  const KEY = 'detailWidth';
  const panel = $('detail');
  const handle = $('detailResizer');
  const MIN = 320;
  const clamp = (w) => Math.max(MIN, Math.min(w, window.innerWidth - 240));
  const apply = (w) => panel.style.setProperty('--detail-w', `${Math.round(w)}px`);
  const saved = Number(localStorage.getItem(KEY));
  if (saved > 0) apply(clamp(saved));
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
    const startX = e.clientX;
    const startW = panel.getBoundingClientRect().width;
    const move = (ev) => apply(clamp(startW + (startX - ev.clientX)));
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing');
      localStorage.setItem(KEY, String(Math.round(panel.getBoundingClientRect().width)));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('dblclick', () => {
    panel.style.removeProperty('--detail-w');
    localStorage.removeItem(KEY);
  });
})();

// 詳細パネルの上の2行（タイトル・ボタン）は高さを固定し、下の段（追加の指示）は境目をドラッグして高さを変えられる。
// 下の段は「ログ・worktree などのタブ」の高さより低くはできず、中のタブの中身もタブの高さより潰さない。高さは保存し、ダブルクリックで元に戻す
(function setupDetailSplit() {
  const panel = $('detail');
  const head = $('detailHead');
  const foot = $('detailFoot');
  const tabs = $('tabs');
  const body = $('detailBody');
  const title = $('detailTitle');
  const input = $('followInput');
  const KEY = 'detailFootHeight';
  localStorage.removeItem('detailHeadHeight'); // 上の段の高さは固定にしたので、前に保存した高さは使わない
  // pref: ユーザーが決めた（保存した）高さ / h: いま実際に使っている高さ（入りきらないときは pref より縮める）
  let pref = Number(localStorage.getItem(KEY)) || 0;
  let h = pref;
  const minH = () => Math.max(24, tabs.offsetHeight);
  // 下の段の入力欄は、いちばん上のタイトルと同じ高さより低くしない
  const syncInputMin = () => {
    input.style.minHeight = title.offsetHeight > 0 ? `${title.offsetHeight}px` : '';
  };
  // 下の段の最小の高さ: 入力欄がタイトルの高さを保てるだけの高さ（タブの高さより低くはしない）
  // （段の中身がはみ出しているときも正しく測れるように、scrollHeight で中身の高さを見る）
  const footMin = () => {
    const chrome = foot.offsetHeight - foot.clientHeight + foot.scrollHeight - input.offsetHeight;
    return Math.max(minH(), chrome + title.offsetHeight);
  };
  // 中のタブの中身と下の段で分け合える高さ
  const avail = () => panel.clientHeight - tabs.offsetHeight - title.offsetHeight - head.offsetHeight;
  const apply = () => {
    foot.classList.toggle('sized', h > 0);
    foot.style.height = h > 0 ? `${Math.round(h)}px` : '';
  };
  const clamp = (v) => Math.max(footMin(), Math.min(v, avail() - minH()));
  // パネルの高さが変わったら（ウィンドウの大きさ・モーダルとの切り替え）、はみ出さないように縮める
  const fit = () => {
    if (panel.classList.contains('hidden') || !panel.clientHeight) return;
    syncInputMin();
    body.style.minHeight = `${minH()}px`;
    // 毎回ユーザーが決めた高さから計算し直す（モーダルを閉じた・ウィンドウを戻したときは元の高さに戻る）
    h = pref;
    apply();
    if (h > 0) {
      h = clamp(h);
      apply();
    }
  };
  const handle = $('splitFoot');
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
    document.body.classList.add('resizing-row');
    const startY = e.clientY;
    const start = foot.offsetHeight;
    const move = (ev) => {
      h = clamp(start - (ev.clientY - startY)); // 上へ動かすと下の段が高くなる
      apply();
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing-row');
      pref = h > 0 ? Math.round(h) : pref;
      if (pref > 0) localStorage.setItem(KEY, String(pref));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('dblclick', () => {
    h = pref = 0;
    apply();
    localStorage.removeItem(KEY);
  });
  apply();
  const ro = new ResizeObserver(fit);
  ro.observe(panel);
  ro.observe(title);
})();

AppView.bindNavMenu({ button: $('navBtn'), menu: $('navMenu'), doc: document, onSelect: setView });
// タイムラインは「いま」が進むので、開いているあいだは 1分ごとに描き直す（ボードが変わったときは renderBoard から描き直す）
setInterval(() => {
  if (state.view === 'timeline' && !document.hidden) renderTimelineView();
}, 60 * 1000);
// 上部のバーの「その他」（スマホ・セッション）。項目の動きはそれぞれの onclick で、ここでは選んだら閉じるだけ
AppView.bindNavMenu({ button: $('moreBtn'), menu: $('moreMenu'), doc: document, item: '.nav-item', onSelect: () => {} });
applyView();
// scheduler-view.js は renderer.js のあとに読むので、最初の描画に間に合わなかったときは読み終わってから描き直す
document.addEventListener('DOMContentLoaded', () => {
  if (state.view === 'scheduler') renderSchedulerView();
  if (state.view === 'away') renderAwayView();
  if (state.view === 'timeline') renderTimelineView();
});

// 初めて使う人の案内（renderer/onboarding.js）。初めての起動なら「ようこそ」を出し、練習の途中なら吹き出しを続ける
// onboarding.js は renderer.js のあとに読むので、ボードが先に届いたときは読み終わるのを待つ
function initOnboarding() {
  if (typeof Onboarding === 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initOnboarding, { once: true });
    return;
  }
  Onboarding.init({ api, state: () => state, card, isChat, icon, enabledAgents: () => enabledAgents(), openModal, closeModal, runBusy, newTask, select, setTab, chooseRepo });
  $('onboardingBtn')?.addEventListener('click', () => Onboarding.openWelcome());
  if (!viewingHost()) Onboarding.boot(state.board);
}

(async () => {
  state.board = await api.getBoard();
  // 別ウィンドウ: そのタスクの詳細だけを出す（案内・留守のあいだの帯・環境の確認はメインのウィンドウで出す）
  if (POPOUT_ID) {
    if (card(POPOUT_ID)) select(POPOUT_ID);
    else api.closePopout().catch(() => window.close());
    return;
  }
  renderBoard();
  checkEnv();
  initOnboarding();
  // 前にアプリを見てから時間がたっていたら、そのあいだに起きたことを帯で知らせる
  window.AwayView?.onReturn();
})();
