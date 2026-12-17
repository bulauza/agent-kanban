// 完了の条件のチェックリスト
// タスクを始めるときに、エージェントに指示から「どうなれば完了か」を 3〜7 項目に書き出してもらい、
// 終わるときに、項目ごとに「満たした／未確認」と根拠（テスト名・画面・差分の場所）を付けてもらう。
// エージェントは返事のいちばん最後に ```done-checklist のブロック（JSON）で書く。アプリはブロックを画面に出さずに
// カードに覚えておき（c.doneChecklist = { items: [{ text, status, evidence }], final, at }）、カードと詳細に出す。
// レビューする人は、このチェックリストを見るだけで、やり残しがないかを判断できる

const CHECKLIST_LANG = 'done-checklist';
const CHECKLIST_BLOCK_RE = new RegExp('\\n?[ \\t]*```[ \\t]*' + CHECKLIST_LANG + '[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n[ \\t]*```[ \\t]*', 'g');
const MIN_ITEMS = 3;
const MAX_ITEMS = 7;
// 読み取る数の上限（追加指示で条件が足されたときのために、頼む数より少し多めに受け取る）
const MAX_KEEP = 12;
const MAX_TEXT = 300;
const MAX_EVIDENCE = 600;

// status: todo（まだ確かめていない）/ met（満たした）/ unverified（未確認：確かめられなかった・満たせなかった）
const STATUS_WORDS = {
  met: ['met', 'done', 'ok', 'pass', 'passed', 'yes', 'true', '満たした', '満たす', '完了', '済み'],
  unverified: ['unverified', 'unknown', 'not_verified', 'not verified', 'unmet', 'no', 'false', 'fail', 'failed', '未確認', '未完了', '満たしていない'],
  todo: ['todo', 'pending', 'open', '', '未着手', 'まだ'],
};

function truncate(s, n) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function cleanStatus(v) {
  if (v === true) return 'met';
  if (v === false) return 'unverified';
  const s = String(v ?? '').trim().toLowerCase();
  for (const [k, words] of Object.entries(STATUS_WORDS)) if (words.includes(s)) return k;
  return 'unverified';
}

function cleanItem(x) {
  if (typeof x === 'string') x = { item: x };
  if (!x || typeof x !== 'object') return null;
  const text = truncate(String(x.item ?? x.text ?? x.criterion ?? x.title ?? '').replace(/^\s*(?:[-*・•]|\[[ xX]?\]|\d+[.)．])\s*/, ''), MAX_TEXT);
  if (!text) return null;
  const ev = Array.isArray(x.evidence) ? x.evidence.join(' / ') : x.evidence ?? x.reason ?? '';
  const evidence = truncate(ev, MAX_EVIDENCE);
  let status = cleanStatus(x.status ?? x.state ?? x.result);
  // 「満たした」なのに根拠がないものは、根拠を出せていないので未確認として扱う
  if (status === 'met' && !evidence) status = 'unverified';
  return { text, status, evidence };
}

/**
 * ブロックの JSON を読んで整える（読めない・項目がないときは null）
 * @returns {{ text: string, status: 'todo'|'met'|'unverified', evidence: string }[] | null}
 */
function parseChecklist(json) {
  let v;
  try {
    v = JSON.parse(String(json || '').trim());
  } catch {
    return null;
  }
  if (v && !Array.isArray(v) && typeof v === 'object') v = v.items || v.checklist || v.criteria;
  if (!Array.isArray(v)) return null;
  const out = [];
  const seen = new Set();
  for (const x of v) {
    const it = cleanItem(x);
    if (!it || seen.has(it.text) || it.text === EXAMPLE_ITEM) continue;
    seen.add(it.text);
    out.push(it);
    if (out.length >= MAX_KEEP) break;
  }
  return out.length ? out : null;
}

/**
 * 返事の文章から ```done-checklist のブロックを取り出す（ブロックは本文から消す）。複数あれば最後に読めたもの
 * @returns {{ text: string, items: ReturnType<typeof parseChecklist> }}
 */
function extractChecklist(raw) {
  const src = String(raw || '');
  let items = null;
  let found = false;
  const body = src.replace(CHECKLIST_BLOCK_RE, (_, json) => {
    found = true;
    items = parseChecklist(json) || items;
    return '';
  });
  return { text: found ? body.replace(/\s+$/, '') : src, items };
}

// すべての項目に結果（todo 以外）が付いていれば、終わったときの報告
function isFinal(items) {
  return !!(items && items.length && items.every((x) => x.status !== 'todo'));
}

/**
 * 読み取ったチェックリストを、カードに載せる形にする
 * @param {object|null} prev 今カードにあるもの（c.doneChecklist）
 * @param {ReturnType<typeof parseChecklist>} items
 * @param {number} [now]
 */
function nextChecklist(prev, items, now = Date.now()) {
  if (!items || !items.length) return prev || null;
  return { items, final: isFinal(items), at: now, startedAt: (prev && prev.startedAt) || now };
}

// 数（カードの「完了の条件 2/5」に使う）
function summary(cl) {
  const items = (cl && cl.items) || [];
  const met = items.filter((x) => x.status === 'met').length;
  const unverified = items.filter((x) => x.status === 'unverified').length;
  return { total: items.length, met, unverified, todo: items.length - met - unverified, final: !!(cl && cl.final) };
}

// 説明に書く形の例の項目（指示をそのまま返事に引いたときに、チェックリストとして読まない）
const EXAMPLE_ITEM = '完了の条件（1文で、確かめられる形に）';
const FORMAT = `\`\`\`${CHECKLIST_LANG}\n[{"item": "${EXAMPLE_ITEM}", "status": "todo", "evidence": ""}]\n\`\`\``;

// 最初の指示に添える説明
const CHECKLIST_NOTE = [
  '## 完了の条件のチェックリスト',
  '',
  `作業を始めるとき（ファイルを変える前）に、指示から「どうなれば完了か」を ${MIN_ITEMS}〜${MAX_ITEMS} 項目に書き出し、その返事のいちばん最後に、次の形の \`\`\`${CHECKLIST_LANG} のコードブロック（JSON）で付けてください（アプリがカードのチェックリストにします。ブロックはユーザーには表示されません）。`,
  '',
  FORMAT,
  '',
  '- 項目には、指示に書かれたことのほか、仕様の確認で決まったことや、依頼の点検で足した条件も入れてください',
  '- 1項目は1文で、あとで「満たした」かを確かめられる形に書いてください（例: 「○○を押すと△△が保存される」「既存のテストがすべて通る」）',
  `- 作業を終えてレビューに出すときは、最後の返事のいちばん最後に、同じ項目の \`\`\`${CHECKLIST_LANG} のブロックをもう一度付け、項目ごとに status を "met"（満たした）か "unverified"（未確認）にして、evidence に根拠を書いてください`,
  '  - 根拠は、確かめたテストの名前（例: test/foo.test.js の「保存できる」）、見た画面（スクリーンショット・画面の比較）、差分の場所（例: src/foo.js:120）など、レビューする人がたどれるものにしてください',
  '  - 確かめられなかったもの・満たせなかったものは、正直に "unverified" にして、evidence に理由を書いてください。根拠のない "met" は "unverified" として扱います',
  '- 途中で条件が増えたり変わったりしたら、そのときにブロックを付け直してかまいません（いちばん新しいものを使います）',
  '- 仕様の確認の質問や、サブタスクの提案をして止まるときは、このブロックは付けなくてかまいません',
].join('\n');

// 追加指示に添える説明（前のチェックリストを見せて、付け直してもらう）
function followNote(prev) {
  const items = (prev && prev.items) || [];
  const lines = ['## 完了の条件のチェックリスト（この追加指示の分）', ''];
  if (items.length) {
    lines.push('今のチェックリストです。');
    for (const x of items) lines.push(`- ${x.text}`);
    lines.push('');
    lines.push(`この追加指示で増えた・変わった条件があれば足したり直したりして（全部で ${MAX_ITEMS + 3} 項目まで）、作業を終えるときに、最後の返事のいちばん最後に、すべての項目の \`\`\`${CHECKLIST_LANG} のブロック（JSON）を付け直してください。項目ごとに status を "met"（満たした）か "unverified"（未確認）にして、evidence に根拠（テスト名・画面・差分の場所）を書いてください。`);
  } else {
    lines.push(`この追加指示の作業について、「どうなれば完了か」を ${MIN_ITEMS}〜${MAX_ITEMS} 項目に書き出し、作業を終えるときに、最後の返事のいちばん最後に \`\`\`${CHECKLIST_LANG} のブロック（JSON）で付けてください。項目ごとに status を "met"（満たした）か "unverified"（未確認）にして、evidence に根拠（テスト名・画面・差分の場所）を書いてください。`);
  }
  lines.push('', FORMAT);
  return lines.join('\n');
}

function withChecklistNote(prompt) {
  return `${prompt}\n\n---\n\n${CHECKLIST_NOTE}`;
}
function withChecklistFollowNote(prompt, prev) {
  return `${prompt}\n\n---\n\n${followNote(prev)}`;
}

module.exports = {
  CHECKLIST_LANG,
  CHECKLIST_NOTE,
  MIN_ITEMS,
  MAX_ITEMS,
  parseChecklist,
  extractChecklist,
  nextChecklist,
  isFinal,
  summary,
  followNote,
  withChecklistNote,
  withChecklistFollowNote,
};
