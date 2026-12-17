// 人がやることのリスト（c.humanTasks）
// エージェントの返事（```human-tasks のブロック）と、差分（新しく読むようになった環境変数・新しいマイグレーション）から、
// コードの外で人の手が必要な作業を抜き出して、カードにチェックリストとして出す。
// 例: 「本番の環境変数 STRIPE_KEY を足す」「マイグレーションを本番で流す」「Apple の管理画面で設定する」
// マージ・完了したあとも残しておき、済んだら人がチェックを付ける。まだ済んでいないものは pendingHumanTasks で集められる
// （留守のあいだのまとめなどで「まだ済んでいない人の作業」として出す）。
const crypto = require('crypto');

const HUMAN_TASKS_LANG = 'human-tasks';
const HUMAN_TASKS_RE = new RegExp('\\n?[ \\t]*```[ \\t]*' + HUMAN_TASKS_LANG + '[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n?[ \\t]*```[ \\t]*', 'g');
const MAX_ITEMS = 30; // 1枚のカードに覚えておく数
const MAX_TEXT = 200;
const MAX_DETAIL = 600;
const MAX_FILES = 8; // 差分から作る項目に添えるファイルの数

// 最初の指示に添える説明（エージェントに、人の手が必要な作業を書き出してもらう）
const HUMAN_TASKS_NOTE = [
  '## 人がやること',
  '',
  'このタスクの変更を本番で動かすために、コードの外で人の手が必要な作業（例: 本番やステージングの環境変数・シークレットを足す、マイグレーションを本番で流す、外部サービスや管理画面（Apple・Google・Stripe など）で設定する、DNS・Webhook・権限を設定する、手動でデータを直す）があれば、作業を終えた返事のいちばん最後に、',
  `\`\`\`${HUMAN_TASKS_LANG} のコードブロックで JSON を付けてください（アプリが読み取ってカードのチェックリストにします。ユーザーには表示されません）。`,
  '形: [{"text": "本番の環境変数 STRIPE_KEY を足す", "detail": "どこで・何を設定するか（任意）"}]',
  '- text は、何をするかが一目で分かる短い1文にする。リポジトリの中で済むこと（コードを直す・テストを足すなど）や、レビュー・マージそのものは書かない',
  '- 人の手が必要な作業がなければ、ブロックは付けないでください',
].join('\n');
function withHumanTasksNote(prompt) {
  return `${prompt}\n\n---\n\n${HUMAN_TASKS_NOTE}`;
}

function cleanLine(s, max) {
  let t = String(s == null ? '' : s)
    .replace(/\r?\n+/g, ' ')
    .replace(/^\s*(?:[-*・•]|\d+[.)．])\s*(?:\[[ xX]\]\s*)?/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > max) t = `${t.slice(0, max - 1)}…`;
  return t;
}
function cleanDetail(s) {
  let t = String(s == null ? '' : s).replace(/\r\n/g, '\n').trim();
  if (t.length > MAX_DETAIL) t = `${t.slice(0, MAX_DETAIL - 1)}…`;
  return t;
}

// 同じ作業かを比べる形（空白・句読点・大文字小文字の違いは無視する）
function normalize(s) {
  return cleanLine(s, MAX_TEXT)
    .toLowerCase()
    .replace(/[\s、。,.!?！？「」『』()（）`'"]/g, '');
}

// ブロックの中身を読む。JSON が読めなければ、箇条書きの行を1件ずつにする
function parseBlock(body) {
  const src = String(body || '').trim();
  if (!src) return [];
  let data = null;
  try {
    data = JSON.parse(src);
  } catch {
    data = null;
  }
  if (data && !Array.isArray(data) && Array.isArray(data.tasks)) data = data.tasks;
  if (data && !Array.isArray(data)) data = [data];
  const raw = Array.isArray(data)
    ? data.map((x) => (typeof x === 'string' ? { text: x } : x && typeof x === 'object' ? { text: x.text || x.title || x.task || '', detail: x.detail || x.description || x.note || '' } : null))
    : src.split(/\r?\n/).filter((l) => /\S/.test(l)).map((l) => ({ text: l }));
  const out = [];
  for (const x of raw) {
    if (!x) continue;
    const text = cleanLine(x.text, MAX_TEXT);
    if (!text) continue;
    out.push({ text, detail: cleanDetail(x.detail) });
  }
  return out;
}

/**
 * 返事から ```human-tasks のブロックを取り出す
 * @returns {{ text: string, items: {text: string, detail: string}[] }} text はブロックを除いた本文
 */
function extractHumanTasks(raw) {
  const items = [];
  const text = String(raw || '').replace(HUMAN_TASKS_RE, (m, body) => {
    items.push(...parseBlock(body));
    return '';
  });
  return { text: items.length || text !== String(raw || '') ? text.replace(/\s+$/, '') : String(raw || ''), items };
}

// ---------- 差分から見つける ----------

// どの環境でも元からある・アプリが入れる環境変数（新しく足しても人の作業はいらない）
const COMMON_ENV = new Set([
  'NODE_ENV', 'HOME', 'PATH', 'PWD', 'USER', 'USERNAME', 'SHELL', 'TERM', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'TZ', 'CI', 'DEBUG',
  'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'PROGRAMFILES', 'SYSTEMROOT', 'COMSPEC', 'HOSTNAME', 'EDITOR', 'VISUAL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
  'GITHUB_ACTIONS', 'GITHUB_TOKEN', 'GITHUB_WORKSPACE', 'GITHUB_SHA', 'GITHUB_REF', 'RUNNER_OS', 'VERCEL', 'VERCEL_ENV', 'VERCEL_URL', 'NETLIFY', 'PORT',
]);
// 環境変数を読むコードの書き方（名前を1つ目のグループに取る）
const ENV_READS = [
  /\bprocess\.env\.([A-Z][A-Z0-9_]{2,})\b/g,
  /\bprocess\.env\[\s*['"`]([A-Z][A-Z0-9_]{2,})['"`]\s*\]/g,
  /\bimport\.meta\.env\.([A-Z][A-Z0-9_]{2,})\b/g,
  /\bDeno\.env\.get\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /\bBun\.env\.([A-Z][A-Z0-9_]{2,})\b/g,
  /\bos\.environ(?:\.get)?[[(]\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /\bos\.getenv\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /\bos\.(?:Getenv|LookupEnv)\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /\bENV(?:\.fetch\(|\[)\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /\benv\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /\bSystem\.getenv\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /\bEnvironment\.GetEnvironmentVariable\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /\bstd::env::var\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /\bgetenv\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
];
// .env の見本（.env.example など）。ここに足した名前は、本番にも足す必要がある
const ENV_SAMPLE_FILE = /(?:^|\/)\.env\.(?:example|sample|template|dist|defaults)$|(?:^|\/)(?:example|sample)\.env$/i;
// テスト・見本のコード（ここで読む環境変数は本番の作業にしない）
const TEST_FILE = /(?:^|\/)(?:__tests__|__mocks__|tests?|spec|e2e|fixtures?|examples?)\/|\.(?:test|spec)\.[a-z0-9]+$|_test\.(?:go|py|rb)$|(?:^|\/)test_[^/]+\.py$/i;
// マイグレーションのファイル
const MIGRATION_FILE = /(?:^|\/)(?:migrations?|migrate|alembic\/versions|flyway|liquibase|changelog)\/[^/]+\.(?:sql|js|ts|mjs|cjs|py|rb|go|php|xml|ya?ml|java|kt|cs)$|(?:^|\/)prisma\/migrations\/[^/]+\/migration\.sql$/i;

// 差分を、ファイルごとの「足した行」「消した行」「新しいファイルか」にする
function parseUnifiedDiff(diff) {
  const files = [];
  let cur = null;
  for (const line of String(diff || '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      cur = { path: '', added: [], removed: [], isNew: false, deleted: false };
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      if (m) cur.path = m[2];
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('new file mode')) cur.isNew = true;
    else if (line.startsWith('deleted file mode')) cur.deleted = true;
    else if (line.startsWith('--- ')) {
      if (line === '--- /dev/null') cur.isNew = true;
    } else if (line.startsWith('+++ ')) {
      if (line === '+++ /dev/null') cur.deleted = true;
      else {
        const m = line.match(/^\+\+\+ (?:b\/)?(.+?)\s*$/);
        if (m) cur.path = m[1];
      }
    } else if (line.startsWith('+')) cur.added.push(line.slice(1));
    else if (line.startsWith('-')) cur.removed.push(line.slice(1));
  }
  return files;
}

function envNamesIn(lines) {
  const out = new Set();
  for (const l of lines) {
    for (const re of ENV_READS) {
      re.lastIndex = 0;
      for (const m of l.matchAll(re)) out.add(m[1]);
    }
  }
  return out;
}
function sampleNamesIn(lines) {
  const out = new Set();
  for (const l of lines) {
    const m = l.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,})\s*=/);
    if (m) out.add(m[1]);
  }
  return out;
}

/**
 * 差分から、人の手が必要そうな作業を見つける
 * - コード（テスト以外）で新しく読むようになった環境変数・.env の見本に足した名前（消した行にもあるもの・よくあるものは除く）
 * - 新しく足したマイグレーションのファイル（まとめて1件）
 * @param {string} diff git diff の出力
 * @returns {{ envs: {name: string, files: string[]}[], migrations: string[] }}
 */
function scanDiff(diff) {
  const files = parseUnifiedDiff(diff);
  const removed = new Set();
  const found = new Map(); // 名前 → ファイル
  const migrations = [];
  for (const f of files) {
    if (!f.path || f.deleted) continue;
    for (const n of envNamesIn(f.removed)) removed.add(n);
    for (const n of sampleNamesIn(ENV_SAMPLE_FILE.test(f.path) ? f.removed : [])) removed.add(n);
    const names = ENV_SAMPLE_FILE.test(f.path) ? sampleNamesIn(f.added) : TEST_FILE.test(f.path) ? new Set() : envNamesIn(f.added);
    for (const n of names) {
      if (!found.has(n)) found.set(n, []);
      if (!found.get(n).includes(f.path)) found.get(n).push(f.path);
    }
    if (f.isNew && MIGRATION_FILE.test(f.path)) migrations.push(f.path);
  }
  const envs = [...found]
    .filter(([n]) => !removed.has(n) && !COMMON_ENV.has(n))
    .map(([name, fs]) => ({ name, files: fs }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { envs, migrations };
}

// ---------- カードのリスト ----------

function newId() {
  return crypto.randomBytes(4).toString('hex');
}

// 差分から見つけた項目（key のあるもの）と、text が同じ作業か
// env:NAME は本文に NAME があれば、migrate は本文がマイグレーションの話なら同じとみなす
const MIGRATE_WORD = /マイグレーション|migrat|迁移|migración|migration/i;
function sameWork(key, text) {
  const k = String(key || '');
  if (k.startsWith('env:')) return String(text || '').includes(k.slice(4));
  if (k === 'migrate') return MIGRATE_WORD.test(String(text || ''));
  return false;
}

/**
 * カードのリストに足す（同じ作業はまとめる）
 * - 差分から見つけた項目（key のあるもの）は、同じ key の項目か、同じ作業を書いた項目がすでにあれば足さない
 * - エージェントが、差分から足した項目と同じ作業を書いたら、その項目をエージェントの文に置き換える（チェックの状態はそのまま）
 * @param {object[]} list 今のリスト（c.humanTasks）
 * @param {{text: string, detail?: string, key?: string}[]} items
 * @param {'agent'|'diff'|'user'} source
 * @returns {{ list: object[], added: object[] }}
 */
function mergeHumanTasks(list, items, source, now = Date.now()) {
  const out = Array.isArray(list) ? list.map((x) => ({ ...x })) : [];
  const added = [];
  for (const it of items || []) {
    const text = cleanLine(it && it.text, MAX_TEXT);
    if (!text) continue;
    const norm = normalize(text);
    const key = it.key ? String(it.key) : '';
    if (out.some((x) => normalize(x.text) === norm || (key && (x.key === key || sameWork(key, x.text))))) continue;
    const fromDiff = source === 'agent' ? out.find((x) => x.source === 'diff' && x.key && sameWork(x.key, text)) : null;
    if (fromDiff) {
      fromDiff.text = text;
      fromDiff.detail = cleanDetail(it.detail) || fromDiff.detail;
      fromDiff.source = 'agent';
      continue;
    }
    if (out.length >= MAX_ITEMS) break;
    const item = { id: newId(), text, detail: cleanDetail(it.detail), source, at: now, done: false };
    if (key) item.key = key;
    out.push(item);
    added.push(item);
  }
  return { list: out, added };
}

const pendingOf = (c) => ((c && c.humanTasks) || []).filter((x) => x && !x.done);

/**
 * まだ済んでいない人の作業を、カードをまたいで集める（留守のあいだのまとめなどで使う）
 * @param {object[]} cards
 * @param {{ repoPath?: string, mergedOnly?: boolean }} [opts] mergedOnly: 取り込み済み・完了したタスクの分だけ
 * @returns {{ cardId: string, title: string, repoPath: string, status: string, merged: boolean, items: object[] }[]} 古い順
 */
function pendingHumanTasks(cards, { repoPath, mergedOnly = false } = {}) {
  const out = [];
  for (const c of cards || []) {
    if (!c || (repoPath && c.repoPath !== repoPath)) continue;
    const items = pendingOf(c);
    if (!items.length) continue;
    const merged = c.status === 'done' || (c.mergedInto || []).length > 0 || c.prState === 'MERGED';
    if (mergedOnly && !merged) continue;
    out.push({ cardId: c.id, title: c.title, repoPath: c.repoPath || '', status: c.status, merged, items });
  }
  return out.sort((a, b) => Math.min(...a.items.map((x) => x.at || 0)) - Math.min(...b.items.map((x) => x.at || 0)));
}

module.exports = {
  HUMAN_TASKS_LANG,
  HUMAN_TASKS_NOTE,
  MAX_ITEMS,
  MAX_TEXT,
  MAX_FILES,
  withHumanTasksNote,
  extractHumanTasks,
  parseBlock,
  parseUnifiedDiff,
  scanDiff,
  mergeHumanTasks,
  normalize,
  cleanLine,
  cleanDetail,
  pendingOf,
  pendingHumanTasks,
};
