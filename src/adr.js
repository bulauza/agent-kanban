// 設計の判断の記録（ADR: Architecture Decision Record）
// タスクがレビュー待ちになったら、補助のエージェントに「何を選び、なぜ別の案を選ばなかったか」の下書きを書いてもらい、
// 人が承認したものだけを worktree の docs/adr/NNNN-短い題名.md（置き場所はプロジェクトの設定 adrDir）に書いて、
// タスクのブランチにコミットする。新しいタスクの最初の指示には、ADR の題名と場所の一覧を添える
const fs = require('fs');
const path = require('path');

const DEFAULT_DIR = 'docs/adr';
const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES = 2000;
// 新しいタスクの指示に添える数（新しいものから）
const MAX_PROMPT_ITEMS = 30;
// 題名・本文の長さの上限
const MAX_TITLE_CHARS = 120;
const MAX_BODY_CHARS = 20000;
// ファイル名にする題名の長さ（文字数）
const MAX_SLUG_CHARS = 50;
const SUMMARY_CHARS = 200;
const FILE_RE = /^(\d{4,})-(.+)\.md$/i;

// 置き場所の設定をそろえる（リポジトリの中の相対パスだけ。空・絶対パス・「..」は既定の docs/adr）
function cleanAdrDir(dir) {
  const s = String(dir == null ? '' : dir)
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
  if (!s || s === '.' || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.split('/').some((x) => x === '..' || x === '.git') || s.length > 200 || /[\0\r\n]/.test(s)) return DEFAULT_DIR;
  return s;
}

// worktree（またはリポジトリ）の中の ADR のフォルダ
function adrDirPath(root, dir) {
  const r = String(root || '');
  const p = /^\\\\/.test(r) || /^[A-Za-z]:[\\/]/.test(r) ? path.win32 : path;
  return p.join(r, ...cleanAdrDir(dir).split('/'));
}

const pad = (n) => String(n).padStart(4, '0');

// 題名をファイル名にする（日本語などの文字はそのまま残し、記号・空白は「-」にする）
function slugify(title) {
  let s = String(title || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  if ([...s].length > MAX_SLUG_CHARS) s = [...s].slice(0, MAX_SLUG_CHARS).join('').replace(/-+$/, '');
  return s || 'decision';
}

function fileNameFor(num, title) {
  return `${pad(num)}-${slugify(title)}.md`;
}

// 題名を1行にそろえる（見出しの「#」や「ADR 0001:」は除く）
function cleanTitle(s) {
  let t = String(s || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/^\s*#+\s*/, '')
    .replace(/^(?:ADR[\s-]*)?\d{1,5}\s*[.:：、-]\s*/i, '')
    .replace(/^ADR\s*[:：]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > MAX_TITLE_CHARS) t = `${t.slice(0, MAX_TITLE_CHARS - 1)}…`;
  return t;
}

// フォルダにある ADR のファイル名（連番の付いた .md だけ）
function adrFiles(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => FILE_RE.test(n)).slice(0, MAX_FILES);
}

// 次の連番（0001 から）
function nextNumber(dir) {
  let max = 0;
  for (const n of adrFiles(dir)) max = Math.max(max, parseInt(FILE_RE.exec(n)[1], 10) || 0);
  return max + 1;
}

// 本文の最初の見出しを題名にし、日付・要約を取り出す
function parseAdrText(text) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
  const h1 = lines.find((l) => /^#\s+\S/.test(l));
  const title = h1 ? cleanTitle(h1) : '';
  const dm = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:日付|Date|Fecha|日期)(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(\d{4}-\d{2}-\d{2})/im.exec(lines.join('\n'));
  // 要約: 「決めたこと」の節の最初の段落（なければ、見出しと箇条書きの情報行を除いた最初の段落）
  const para = (from) => {
    const out = [];
    for (let i = from; i < lines.length; i++) {
      const l = lines[i].trim();
      if (/^#/.test(l)) {
        if (out.length) break;
        continue;
      }
      if (!l) {
        if (out.length) break;
        continue;
      }
      if (from === 0 && /^[-*]\s*(?:\*\*)?(?:日付|タスク|状態|Date|Task|Status)/i.test(l)) continue;
      out.push(l.replace(/^[-*]\s+/, ''));
    }
    return out.join(' ');
  };
  const di = lines.findIndex((l) => /^##\s*(?:決めたこと|決定|Decision)/i.test(l));
  let summary = (di >= 0 ? para(di + 1) : '') || para(0);
  if (summary.length > SUMMARY_CHARS) summary = `${summary.slice(0, SUMMARY_CHARS - 1)}…`;
  return { title, date: dm ? dm[1] : '', summary };
}

/**
 * フォルダの ADR の一覧（連番の小さい順）。地図や検索からも使う
 * @param {string} dir ADR のフォルダ（絶対パス）
 * @param {string} [relDir] 表示に使うリポジトリの中の場所（例: docs/adr）。省くとファイル名だけ
 * @returns {{ file: string, rel: string, num: number, title: string, date: string, summary: string }[]}
 */
function listAdrs(dir, relDir) {
  const out = [];
  for (const name of adrFiles(dir)) {
    const file = path.join(dir, name);
    let text = '';
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) continue;
      if (st.size <= MAX_FILE_BYTES) text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const m = FILE_RE.exec(name);
    const info = parseAdrText(text);
    out.push({
      file,
      rel: relDir ? `${String(relDir).replace(/\/+$/, '')}/${name}` : name,
      num: parseInt(m[1], 10) || 0,
      title: info.title || m[2].replace(/-/g, ' '),
      date: info.date,
      summary: info.summary,
    });
  }
  return out.sort((a, b) => a.num - b.num || a.rel.localeCompare(b.rel));
}

// リポジトリ（または worktree）と設定の置き場所から一覧を出す
function listRepoAdrs(root, adrDir) {
  if (!root) return [];
  const rel = cleanAdrDir(adrDir);
  return listAdrs(adrDirPath(root, rel), rel);
}

// 最初の見出しを題名に差し替える（見出しがなければ先頭に足す）
function withTitle(body, title) {
  const t = cleanTitle(title);
  const text = String(body || '').replace(/\r\n/g, '\n').trim();
  if (!t) return text;
  const lines = text.split('\n');
  const i = lines.findIndex((l) => /^#\s+\S/.test(l));
  if (i >= 0) lines[i] = `# ${t}`;
  else lines.unshift(`# ${t}`, '');
  return lines.join('\n');
}

// 日付とタスク名の行がなければ、題名のすぐ下に足す
function withMeta(body, { date, task } = {}) {
  const lines = String(body || '').replace(/\r\n/g, '\n').trim().split('\n');
  const has = (re) => lines.some((l) => re.test(l));
  const add = [];
  if (date && !has(/^\s*[-*]?\s*(?:\*\*)?(?:日付|Date)(?:\*\*)?\s*[:：]/i)) add.push(`- 日付: ${date}`);
  if (task && !has(/^\s*[-*]?\s*(?:\*\*)?(?:タスク|Task)(?:\*\*)?\s*[:：]/i)) add.push(`- タスク: ${String(task).replace(/\s+/g, ' ').trim()}`);
  if (!add.length) return lines.join('\n');
  const i = lines.findIndex((l) => /^#\s+\S/.test(l));
  if (i < 0) return [...add, '', ...lines].join('\n');
  // 題名のすぐ下の箇条書き（情報の行）があれば、その先頭に足す。なければ空行で挟んで足す
  let j = i + 1;
  while (j < lines.length && !lines[j].trim()) j++;
  if (j < lines.length && /^\s*[-*]\s+/.test(lines[j])) lines.splice(j, 0, ...add);
  else lines.splice(i + 1, j - i - 1, '', ...add, ...(j < lines.length ? [''] : []));
  return lines.join('\n');
}

/**
 * ADR を書く。file を渡せばそのファイルを書き直し、なければ次の連番で新しく作る
 * @param {string} root worktree（またはリポジトリ）
 * @param {string} adrDir 設定の置き場所
 * @param {{ title: string, body: string, file?: string, alsoRoots?: string[] }} adr file はフォルダの中のファイル名。
 *   alsoRoots: 番号を決めるときに一緒に見るフォルダ（リポジトリの本体など。並行して動く別のタスクが先にマージした ADR と番号がぶつからないように）
 * @returns {{ file: string, rel: string, num: number, name: string, updated: boolean }}
 */
function writeAdr(root, adrDir, { title, body, file, alsoRoots } = {}) {
  if (!root) throw new Error('no worktree');
  const rel = cleanAdrDir(adrDir);
  const dir = adrDirPath(root, rel);
  const text = withTitle(body, title);
  if (!text.trim()) throw new Error('empty ADR');
  fs.mkdirSync(dir, { recursive: true });
  let name = file && FILE_RE.test(path.basename(file)) ? path.basename(file) : '';
  const updated = !!name && fs.existsSync(path.join(dir, name));
  if (!updated) {
    let num = nextNumber(dir);
    for (const r of alsoRoots || []) if (r && r !== root) num = Math.max(num, nextNumber(adrDirPath(r, rel)));
    name = fileNameFor(num, title || parseAdrText(text).title);
  }
  const abs = path.join(dir, name);
  const tmp = `${abs}.tmp`;
  fs.writeFileSync(tmp, `${text.slice(0, MAX_BODY_CHARS).trimEnd()}\n`);
  fs.renameSync(tmp, abs);
  return { file: abs, rel: `${rel}/${name}`, num: parseInt(FILE_RE.exec(name)[1], 10), name, updated };
}

// 新しいタスクの最初の指示に、ADR の題名と場所を添える（新しいものから 30 件まで。なければ何もしない）
function withAdrs(prompt, list) {
  const items = (list || []).filter((x) => x && x.rel);
  if (!items.length) return prompt;
  const shown = items.slice(-MAX_PROMPT_ITEMS).reverse();
  const rest = items.length - shown.length;
  return [
    '## このリポジトリの設計の判断の記録（ADR）',
    '前のタスクで決めた設計の判断です。関係しそうなものは、作業の前にファイルを開いて読み、同じ判断に従ってください（変えるときは理由を書いてください）。',
    '',
    ...shown.map((x) => `- ${x.rel} — ${x.title || ''}`.trimEnd()),
    ...(rest > 0 ? [`- （古いものがほかに ${rest} 件あります）`] : []),
    '',
    '---',
    '',
    prompt,
  ].join('\n');
}

/**
 * ADR の下書きを書いてもらう指示
 * @param {{ title: string, prompt: string, talk?: string[], date: string, changes?: string, existing?: object[], previous?: string }} o
 *   existing: すでにある ADR の一覧（listAdrs の結果）。previous: 前に書いた下書き（または承認済みの ADR）の本文
 */
function buildAdrPrompt({ title, prompt, talk, date, changes, existing, previous }) {
  const lines = [`次のタスク「${title}」の作業が終わりました（レビュー待ち）。このタスクで決めた設計の判断を、設計の判断の記録（ADR）の下書きにしてください。`, ''];
  lines.push('## タスクの指示', String(prompt || '').slice(0, 3000), '');
  if (talk && talk.length) lines.push('## やりとり（抜粋）', ...talk, '');
  if (changes) lines.push('## 変えたファイル', String(changes).slice(0, 3000), '');
  const have = (existing || []).slice(-MAX_PROMPT_ITEMS);
  if (have.length) lines.push('## すでにある ADR（同じ判断はもう一度書かないでください）', ...have.map((x) => `- ${x.rel} — ${x.title}`), '');
  if (previous) lines.push('## 前に書いた下書き（そのあと差し戻しで作業が続きました。今の作業に合わせて書き直してください）', String(previous).slice(0, 6000), '');
  lines.push(
    '---',
    '',
    '半年後に「なぜこうなっているの？」と思った人が読んで分かるように、「何を選び、なぜ別の案を選ばなかったか」を短い Markdown で書いてください。',
    '',
    '- 次の形で書いてください（見出しはこのとおり。全体で 40 行くらいまで）:',
    '',
    '```',
    '# 題名（決めたことが分かる短い一文）',
    '',
    `- 日付: ${date}`,
    `- タスク: ${String(title || '').replace(/\s+/g, ' ')}`,
    '',
    '## 背景',
    '（なぜ判断が必要になったか）',
    '',
    '## 決めたこと',
    '（何を選んだか）',
    '',
    '## 選ばなかった案とその理由',
    '- 案: 選ばなかった理由',
    '',
    '## 影響',
    '（この判断で変わること・これから気をつけること）',
    '```',
    '',
    '- 見出しと箇条書きの項目名はこのままにし、中身はタスクの指示と同じ言葉で書いてください',
    '- ファイルは変えないでください。返事は ADR の Markdown だけにしてください（前置きや説明、``` で囲むのも不要）',
    '- 小さな修正・見た目だけの変更・決まったやり方どおりの作業など、残すほどの設計の判断がなければ「なし」とだけ答えてください',
  );
  return lines.join('\n');
}

/**
 * 返事から ADR を取り出す。「なし」や見出しのない返事なら null
 * @returns {{ title: string, body: string }|null}
 */
function parseAdr(text) {
  let t = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!t) return null;
  // 全体を ``` で囲んで返してきたら外す
  const fence = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(t);
  if (fence) t = fence[1].trim();
  if (/^[-*]?\s*(?:なし|無し|none|n\/a)[。.]?$/i.test(t)) return null;
  const lines = t.split('\n');
  const i = lines.findIndex((l) => /^#\s+\S/.test(l));
  if (i < 0) return null;
  const body = lines.slice(i).join('\n').trim();
  const title = cleanTitle(lines[i]);
  if (!title || !/\n##\s+\S/.test(body)) return null;
  return { title, body: withTitle(body.slice(0, MAX_BODY_CHARS), title) };
}

module.exports = {
  DEFAULT_DIR,
  MAX_PROMPT_ITEMS,
  MAX_TITLE_CHARS,
  MAX_BODY_CHARS,
  cleanAdrDir,
  adrDirPath,
  slugify,
  fileNameFor,
  cleanTitle,
  nextNumber,
  parseAdrText,
  listAdrs,
  listRepoAdrs,
  withTitle,
  withMeta,
  writeAdr,
  withAdrs,
  buildAdrPrompt,
  parseAdr,
};
