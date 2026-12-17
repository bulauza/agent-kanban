// リポジトリの「学んだこと」メモ（.worktree-kanban/notes.md）
// タスクが完了したり差し戻されたりしたときに、エージェントに「このリポジトリでのはまりどころ」を短く提案してもらい、
// 人が承認したものだけをこのファイルに足す。次からのタスクの最初の指示に添えて渡す
const fs = require('fs');
const path = require('path');
const { SHARED_DIR } = require('./shared-settings');

const NOTES_FILE = 'notes.md';
const NOTES_REL = `${SHARED_DIR}/${NOTES_FILE}`;
const MAX_FILE_BYTES = 256 * 1024;
// 指示に添える量の上限（長くなりすぎたら、新しいほう＝ファイルの後ろを残す）
const MAX_PROMPT_CHARS = 6000;
// 1件の長さと、1回に提案してもらう数の上限
const MAX_ITEM_CHARS = 300;
const MAX_ITEMS = 3;
const NOTES_HEADER = '# このリポジトリで学んだこと\n\nWorktree Kanban のタスクで分かった、このリポジトリでのはまりどころです。新しいタスクの最初の指示に添えて、エージェントに渡します。\n';

function notesFilePath(repoDir) {
  const dir = String(repoDir || '');
  const p = /^\\\\/.test(dir) || /^[A-Za-z]:[\\/]/.test(dir) ? path.win32 : path;
  return p.join(dir, SHARED_DIR, NOTES_FILE);
}

// ファイルの中身（なければ・読めなければ空）
function readNotes(repoDir) {
  if (!repoDir) return '';
  try {
    const file = notesFilePath(repoDir);
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return '';
    return fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  } catch {
    return '';
  }
}

// 1件を1行にそろえる（先頭の「- 」や番号、前後の空白・改行を除く）
function cleanItem(s) {
  let t = String(s || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/^\s*(?:[-*・•]|\d+[.)．])\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > MAX_ITEM_CHARS) t = `${t.slice(0, MAX_ITEM_CHARS - 1)}…`;
  return t;
}

// 同じことかを比べるための形（空白・句読点・大文字小文字の違いは無視する）
function normalize(s) {
  return cleanItem(s)
    .toLowerCase()
    .replace(/[\s、。,.!?！？「」『』()（）`'"]/g, '');
}

// メモにある項目（「- 」で始まる行）
function noteItems(text) {
  return String(text || '')
    .split(/\r?\n/)
    .filter((l) => /^\s*[-*]\s+\S/.test(l))
    .map(cleanItem)
    .filter(Boolean);
}

// 足す。ファイルがなければ見出しを付けて作る。すでにある項目は足さない
// @returns {string[]} 足した項目
function appendNotes(repoDir, items) {
  if (!repoDir) throw new Error('no repository');
  const file = notesFilePath(repoDir);
  const cur = readNotes(repoDir);
  const have = new Set(noteItems(cur).map(normalize));
  const add = [];
  for (const it of items || []) {
    const t = cleanItem(it);
    const k = normalize(t);
    if (!t || !k || have.has(k)) continue;
    have.add(k);
    add.push(t);
  }
  if (!add.length) return [];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let text = cur.trim() ? cur : NOTES_HEADER;
  if (!text.endsWith('\n')) text += '\n';
  if (!/\n\s*\n$/.test(text) && !noteItems(text).length) text += '\n';
  text += add.map((t) => `- ${t}\n`).join('');
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return add;
}

// 最初の指示に添える（メモが空なら何もしない）
function withNotes(prompt, notes) {
  let body = String(notes || '').trim();
  if (!noteItems(body).length) return prompt;
  if (body.length > MAX_PROMPT_CHARS) body = `（前のほうは省略）\n${body.slice(body.length - MAX_PROMPT_CHARS)}`;
  return [
    `## このリポジトリで学んだこと（${NOTES_REL}）`,
    '前のタスクで分かった、このリポジトリでのはまりどころです。作業の前に読んで、同じ失敗をしないようにしてください。',
    '',
    body,
    '',
    '---',
    '',
    prompt,
  ].join('\n');
}

const REASON_TEXT = {
  done: 'このタスクは完了しました（取り込まれました）。',
  sendback: 'このタスクは、レビューで差し戻されました（ユーザーが直してほしいことを追加で指示しました）。',
};

/**
 * 「学んだこと」を提案してもらう指示
 * @param {{ title: string, prompt: string, talk: string[], reason: 'done'|'sendback', message?: string, notes?: string }} o
 */
function buildLearnPrompt({ title, prompt, talk, reason, message, notes }) {
  const lines = [`次のタスク「${title}」の作業を振り返ってください。${REASON_TEXT[reason] || ''}`, ''];
  lines.push('## タスクの指示', String(prompt || '').slice(0, 3000), '');
  if (talk && talk.length) lines.push('## やりとり（抜粋）', ...talk, '');
  if (reason === 'sendback' && message) lines.push('## 差し戻しの指示', String(message).slice(0, 2000), '');
  const have = noteItems(notes);
  if (have.length) lines.push(`## すでに ${NOTES_REL} にあること（同じことは書かないでください）`, ...have.map((t) => `- ${t}`), '');
  lines.push(
    '---',
    '',
    '次から同じリポジトリで別のタスクをするエージェントが、同じところでつまずいたり、同じ差し戻しを受けたりしないように、「このリポジトリでのはまりどころ」を短く書いてください。',
    '',
    '- このタスクだけの話（今回の機能の中身など）ではなく、ほかのタスクでも役に立つことだけにしてください（テストの動かし方・使ってはいけないコマンド・コードの決まりごと・よく間違える場所・ユーザーが毎回求めることなど）',
    `- 1件1行・${MAX_ITEM_CHARS}文字以内で、多くても${MAX_ITEMS}件まで。それぞれ「- 」で始めてください（例: - テストは npm run test:unit で動かす。e2e は時間がかかるので使わない）`,
    '- ファイルは変えないでください。返事は箇条書きの行だけにしてください（前置きや説明は書かない）',
    '- 書き残すほどのことがなければ「なし」とだけ答えてください',
  );
  return lines.join('\n');
}

// 返事から項目を取り出す（「なし」や箇条書きでない行は使わない）
function parseLearnings(text) {
  const out = [];
  const seen = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!/^\s*(?:[-*・•]|\d+[.)．])\s+\S/.test(line)) continue;
    const t = cleanItem(line);
    const k = normalize(t);
    if (!t || !k || /^(なし|none|n\/a)$/i.test(t) || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

module.exports = {
  NOTES_REL,
  MAX_ITEM_CHARS,
  notesFilePath,
  readNotes,
  noteItems,
  cleanItem,
  normalize,
  appendNotes,
  withNotes,
  buildLearnPrompt,
  parseLearnings,
};
