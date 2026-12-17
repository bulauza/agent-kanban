// タスクに合わせてモデルを選ぶ
// - 仕様の確認のときに、エージェントに作業の種類（small＝小さな直し / normal＝ふつう / design＝設計を伴う）を [[KIND:…]] で答えてもらう
// - エージェントごとに「安い / ふつう / 強い」のモデルを自動で判定して覚えておく（Claude は組み込みの別名、ほかはエージェント自身に聞く）
// - 種類ごとに、どの段階のモデルで差し戻しなく終わったかを .worktree-kanban/model-stats.json に記録し、
//   安いほうの段階で差し戻しが続いたら、その種類は1段上のモデルにする
const fs = require('fs');
const path = require('path');
const { SHARED_DIR } = require('./shared-settings');

// 作業の種類と、それに当てるモデルの段階（同じ並び。0 がいちばん安い）
const KINDS = ['small', 'normal', 'design'];
const TIERS = ['small', 'normal', 'design'];
const KIND_LABEL = { small: '小さな直し', normal: 'ふつうの作業', design: '設計を伴う作業' };
const TIER_LABEL = { small: '安い', normal: 'ふつう', design: '強い' };

// エージェントに聞かなくても分かる段階（いつも最新を指す別名）
const BUILTIN_TIERS = {
  claude: { small: 'haiku', normal: 'sonnet', design: 'opus' },
};

const STATS_FILE = 'model-stats.json';
const STATS_REL = `${SHARED_DIR}/${STATS_FILE}`;
const MAX_RECORDS = 300;
const MAX_FILE_BYTES = 512 * 1024;
// 段階を上げるかを見るときに使う記録（種類・エージェント・段階ごとに新しいほうから何件・何日まで）
const RECENT_COUNT = 3;
const RECENT_DAYS = 60;
// 何件のうち何件が「よくなかった」（差し戻された・差し戻しでモデルを替えた）なら1段上げるか
const RAISE_MIN_BAD = 2;
const DAY_MS = 24 * 60 * 60 * 1000;
// 定期チェックの既定の間隔（日）
const DEFAULT_CHECK_DAYS = 7;

const KIND_RE = /\[\[\s*KIND\s*:\s*([A-Za-z]+)\s*\]\]/gi;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]*$/;

function isKind(k) {
  return KINDS.includes(k);
}

function cleanModelName(m) {
  const s = String(m || '').trim();
  return s && s.length <= 100 && MODEL_RE.test(s) ? s : '';
}

// 返事から [[KIND:…]] を取り出す（最後に書いたものを使う）。印は本文から消す
function extractKind(raw) {
  const src = String(raw || '');
  let kind = null;
  let found = false;
  const text = src.replace(KIND_RE, (_, k) => {
    found = true;
    const v = String(k).toLowerCase();
    if (isKind(v)) kind = v;
    return '';
  });
  return { kind, text: found ? text.replace(/\n{3,}/g, '\n\n').trim() : src };
}

// 仕様の確認の指示に添える。作業の種類を答えてもらい、仕様が詰まったら開発は始めずに止めてもらう
const KIND_NOTE = [
  '## 作業の種類（モデルの振り分け）',
  '',
  'このタスクは、作業の種類に合わせてアプリがモデルを選びます。仕様が詰まっているかの判断と一緒に、作業の種類を次の3つから選び、返事の中に1行で印を書いてください（ユーザーには表示されません）。',
  '',
  '- `[[KIND:small]]` 小さな直し（文言・設定・1か所の小さな修正など）',
  '- `[[KIND:normal]]` ふつうの作業（機能の追加・バグの修正など）',
  '- `[[KIND:design]]` 設計を伴う作業（いくつものファイルにまたがる仕組みづくり・作りの見直しなど）',
  '',
  '仕様が詰まっているときは、「## 決まった仕様」と印を書いたら、まだ開発は始めずにそこで止めてください（アプリが作業に合うモデルに替えてから、開発を始めてもらいます）。仕様の確認の質問をするときも、分かる範囲で印を書いてください。',
].join('\n');

function withKindNote(prompt) {
  return `${prompt}\n\n---\n\n${KIND_NOTE}`;
}

// 種類が決まってモデルを替えたあとに送る指示
function startPrompt({ kind, model }) {
  return [
    `作業の種類は「${KIND_LABEL[kind] || kind}」として、モデル${model ? `（${model}）` : ''}を選びました。`,
    '決まった仕様のとおりに、開発を始めてください。',
  ].join('\n');
}

// ---------- 段階の判定 ----------

// エージェントに、使えるモデルを「安い / ふつう / 強い」に分けてもらう指示
function buildTierPrompt(agentLabel) {
  return [
    `あなた（${agentLabel}）で今使えるモデルの中から、次の3つの段階に当てるモデルを1つずつ選んでください。`,
    '',
    '- small: 安くて速いモデル（文言・設定の小さな直しに使う）',
    '- normal: ふつうのモデル（機能の追加やバグの修正に使う）',
    '- design: いちばん強いモデル（設計を伴う作業に使う）',
    '',
    '- モデル名は、この CLI の --model（または -m）にそのまま渡せる名前にしてください。分からないときは、自分の設定やヘルプ・モデルの一覧のコマンドで確かめてください',
    '- 使えるモデルが少ないときは、同じモデルを複数の段階に入れてかまいません',
    '- ファイルは変えないでください',
    '- 返事は次の形のコードブロックだけにしてください（前置きや説明は書かない）',
    '',
    '```model-tiers',
    '{"small": "モデル名", "normal": "モデル名", "design": "モデル名"}',
    '```',
  ].join('\n');
}

// 返事から段階を取り出す（3つそろわなければ null）
function parseTiers(text) {
  const s = String(text || '');
  const blocks = [...s.matchAll(/```[ \t]*(?:model-tiers|json)?[ \t]*\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  const brace = s.match(/\{[\s\S]*?\}/);
  for (const body of [...blocks, brace ? brace[0] : '']) {
    if (!body.trim()) continue;
    let o;
    try {
      o = JSON.parse(body.trim());
    } catch {
      continue;
    }
    if (!o || typeof o !== 'object') continue;
    const t = {};
    for (const k of TIERS) t[k] = cleanModelName(o[k]);
    if (TIERS.every((k) => t[k])) return t;
  }
  return null;
}

// 覚えておいた段階（settings.modelTiers[agent]）が使えるか
function validTiers(entry) {
  return !!entry && TIERS.every((k) => cleanModelName(entry[k]));
}

// 定期チェックで判定し直す時期か
function isStale(entry, days, now = Date.now()) {
  if (!validTiers(entry)) return true;
  const d = Number(days) > 0 ? Number(days) : DEFAULT_CHECK_DAYS;
  return !(Number(entry.at) > 0) || now - Number(entry.at) >= d * DAY_MS;
}

// モデル名がどの段階か（分からなければ null）
function tierOfModel(tiers, model) {
  const m = String(model || '').trim().toLowerCase();
  if (!tiers || !m) return null;
  for (let i = TIERS.length - 1; i >= 0; i--) if (String(tiers[TIERS[i]] || '').toLowerCase() === m) return TIERS[i];
  return null;
}

function cleanCheckDays(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 && n <= 365 ? n : DEFAULT_CHECK_DAYS;
}

// ---------- 記録（.worktree-kanban/model-stats.json） ----------

function statsFilePath(repoDir) {
  const dir = String(repoDir || '');
  const p = /^\\\\/.test(dir) || /^[A-Za-z]:[\\/]/.test(dir) ? path.win32 : path;
  return p.join(dir, SHARED_DIR, STATS_FILE);
}

function cleanRecord(r) {
  if (!r || typeof r !== 'object' || !isKind(r.kind) || !TIERS.includes(r.tier)) return null;
  return {
    at: Number(r.at) || 0,
    kind: r.kind,
    agent: String(r.agent || ''),
    tier: r.tier,
    model: cleanModelName(r.model),
    sendbacks: Math.max(0, Math.round(Number(r.sendbacks) || 0)),
    ...(r.switchedTo ? { switchedTo: cleanModelName(r.switchedTo) || 'other' } : {}),
  };
}

function readStats(repoDir) {
  if (!repoDir) return [];
  try {
    const file = statsFilePath(repoDir);
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return [];
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (Array.isArray(o && o.records) ? o.records : []).map(cleanRecord).filter(Boolean);
  } catch {
    return [];
  }
}

// 1件足す（古いものから捨てる）
function addRecord(repoDir, rec) {
  const r = cleanRecord(rec);
  if (!repoDir || !r) return null;
  const records = [...readStats(repoDir), r].slice(-MAX_RECORDS);
  const file = statsFilePath(repoDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, records }, null, 1)}\n`);
  fs.renameSync(tmp, file);
  return r;
}

// よくなかった（差し戻された・差し戻しでモデルを替えた）か
function isBad(r) {
  return r.sendbacks > 0 || !!r.switchedTo;
}

function recentOf(records, { kind, agent, tier }, now) {
  return records
    .filter((r) => r.kind === kind && r.tier === tier && (!agent || r.agent === agent) && now - r.at <= RECENT_DAYS * DAY_MS)
    .slice(-RECENT_COUNT);
}

/**
 * 作業の種類に当てる段階を決める。種類と同じ段階から始め、その段階で最近よくなかった（差し戻しが続いた）なら1段ずつ上げる
 * @returns {{ tier: string, raised: number, from: { tier: string, bad: number, n: number }|null }} from: 上げたときの、元の段階とその記録
 */
function pickTier(kind, agent, records, now = Date.now()) {
  const base = isKind(kind) ? KINDS.indexOf(kind) : 1;
  let i = base;
  let why = null;
  while (i < TIERS.length - 1) {
    const recent = recentOf(records || [], { kind, agent, tier: TIERS[i] }, now);
    const bad = recent.filter(isBad).length;
    if (bad < RAISE_MIN_BAD) break;
    if (!why) why = { tier: TIERS[i], bad, n: recent.length };
    i += 1;
  }
  return { tier: TIERS[i], raised: i - base, from: why };
}

// 設定画面に出す、種類と段階ごとのまとめ
function summarize(records, now = Date.now()) {
  const out = [];
  for (const kind of KINDS) {
    for (const tier of TIERS) {
      const rs = (records || []).filter((r) => r.kind === kind && r.tier === tier && now - r.at <= RECENT_DAYS * DAY_MS);
      if (!rs.length) continue;
      out.push({ kind, tier, total: rs.length, clean: rs.filter((r) => !isBad(r)).length, switched: rs.filter((r) => r.switchedTo).length });
    }
  }
  return out;
}

module.exports = {
  KINDS,
  TIERS,
  KIND_LABEL,
  TIER_LABEL,
  BUILTIN_TIERS,
  STATS_REL,
  DEFAULT_CHECK_DAYS,
  isKind,
  cleanModelName,
  extractKind,
  withKindNote,
  startPrompt,
  buildTierPrompt,
  parseTiers,
  validTiers,
  isStale,
  tierOfModel,
  cleanCheckDays,
  statsFilePath,
  readStats,
  addRecord,
  pickTier,
  summarize,
};
