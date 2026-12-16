// サブタスク: 1つのタスク（親）を、いくつかのサブタスクに分けて進める
// - 親のタスクのブランチを1本作り、サブタスクはそのブランチから分けた worktree で動かす
// - サブタスクが終わったら、親のブランチにマージする（自動、またはユーザーが確かめてから）
// - 直列か並列かは、サブタスクごとの after（先に終わっている必要があるサブタスクの key）で決める
// - すべてマージしたら、親のエージェントが仕上げ（テスト・つなぎの直し）をしてからレビューに回す
//
// 親のカード: c.subtasks = {
//   items: [{ key, title, prompt, after: [key], issue?: c.issue と同じ形, delegate?, model?, cardId?, state, report?, branch?, costUsd? }],
//     delegate?: このサブタスクを任せるエージェント（「codex」などの ID か「custom:<ID>」。省略は親と同じエージェント）
//     model?: 任せるエージェントのモデル（ふつうのエージェントのときだけ。省略は設定のもの）
//     state: pending（まだ始めていない）/ running（サブタスクのカードがある）
//            review（「取り込む」で親のブランチにマージした。完了へドラッグされるのを待っている）
//            merged（親のブランチにマージして完了） / done（取り込まずに完了にした） / skipped（破棄された）
//     manual?: このサブタスクだけ開始した（終わったらレビューで止まり、「取り込む」を押してから親のブランチにマージする）
//     merged?: 親のブランチにマージした（state とは別に覚えておく。状態はドラッグ&ドロップで変える）
//   merge: 'auto' | 'review'   サブタスクが終わったら自動でマージするか、確かめてからマージするか
//   auto?: false なら、始められるサブタスクを自動で始めない（サブタスクだけ開始したとき。省略は true）
//   phase: 'plan'  順番（直列・並列）をエージェントに決めてもらう前（親の最初の実行で決める）
//          'run'   サブタスクを動かしている
//          'done'  すべてマージした（親が仕上げをして、レビューへ）
//   note?: 分け方の説明（エージェントの返事）
//   round?: 何回目のサブタスクか（追加の指示のたびに分けたときに増える。省略は 1）。items の round も同じ（省略は 1）
// }
// 提案: c.subtaskProposal = { items, at }（ユーザーが「サブタスクでやる」と答えたら c.subtasks にする）
// サブタスクのカード: c.subtaskOf = { parent, key, approved? }

const { tr } = require('../renderer/i18n');
const { cleanIssue, keyOf } = require('../renderer/issue-ref');

const SUBTASK_MARKER = '[[SUBTASKS]]';
const SUBTASK_LANG = 'subtasks';
const SUBTASK_BLOCK_RE = new RegExp('\\n?[ \\t]*```[ \\t]*' + SUBTASK_LANG + '[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n[ \\t]*```[ \\t]*', 'g');
const MAX_SUBTASKS = 12;
const MERGE_MODES = ['auto', 'review'];

function truncate(s, n) {
  s = String(s ?? '');
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function cleanMergeMode(v) {
  return MERGE_MODES.includes(v) ? v : 'auto';
}

function cleanRef(v) {
  return typeof v === 'string' ? v.trim().slice(0, 100) : '';
}

function cleanKey(v, i) {
  const k = String(v ?? '').trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  return k || `s${i + 1}`;
}

/**
 * サブタスクの一覧を確かめて整える（key の重なり・知らない after・自分自身・循環を外す）
 * @param {any[]} list
 * @returns {Array<{ key: string, title: string, prompt: string, after: string[], issue?: object }>}
 */
function cleanItems(list) {
  const out = [];
  const used = new Set();
  for (const [i, x] of (Array.isArray(list) ? list : []).entries()) {
    if (!x || typeof x !== 'object') continue;
    const title = truncate(String(x.title || '').trim(), 120);
    const prompt = truncate(String(x.prompt || '').trim(), 20000);
    if (!title && !prompt) continue;
    let key = cleanKey(x.key, i);
    for (let n = 2; used.has(key); n++) key = `${cleanKey(x.key, i)}-${n}`;
    used.add(key);
    const item = { key, title: title || truncate(prompt.split('\n')[0], 60), prompt: prompt || title, after: Array.isArray(x.after) ? x.after.map((a) => String(a ?? '').trim()).filter(Boolean) : [] };
    const issue = cleanIssue(x.issue);
    if (issue) item.issue = issue;
    // 任せるエージェント（エージェントの返事では agent、アプリの中では delegate）
    const delegate = cleanRef(x.delegate ?? x.agent);
    if (delegate) item.delegate = delegate;
    const model = cleanRef(x.model);
    if (model && delegate) item.model = model;
    out.push(item);
    if (out.length >= MAX_SUBTASKS) break;
  }
  const keys = new Set(out.map((x) => x.key));
  for (const x of out) x.after = [...new Set(x.after.filter((a) => keys.has(a) && a !== x.key))];
  // 循環があれば、循環を作っている線を外す（並べた順で前にあるものへの依存だけ残す）
  if (hasCycle(out)) {
    const order = new Map(out.map((x, i) => [x.key, i]));
    for (const x of out) x.after = x.after.filter((a) => order.get(a) < order.get(x.key));
  }
  return out;
}

function hasCycle(items) {
  const map = new Map(items.map((x) => [x.key, x]));
  const state = new Map();
  const visit = (k) => {
    if (state.get(k) === 1) return true;
    if (state.get(k) === 2) return false;
    state.set(k, 1);
    for (const a of (map.get(k) || {}).after || []) if (visit(a)) return true;
    state.set(k, 2);
    return false;
  };
  return items.some((x) => visit(x.key));
}

function parseItems(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (data && !Array.isArray(data) && Array.isArray(data.subtasks)) data = data.subtasks;
  const items = cleanItems(data);
  return items.length ? items : null;
}

function hasSubtaskMarker(text) {
  return String(text || '').trimStart().startsWith(SUBTASK_MARKER);
}

/**
 * 返事から、サブタスクの印と ```subtasks のブロックを取り出す
 * @returns {{ text: string, marked: boolean, items: object[]|null }}
 */
function extractSubtasks(raw) {
  let src = String(raw || '');
  const marked = hasSubtaskMarker(src);
  if (marked) src = src.trimStart().slice(SUBTASK_MARKER.length).replace(/^[ \t]*\n?/, '');
  let items = null;
  const body = src.replace(SUBTASK_BLOCK_RE, (_, json) => {
    if (!items) items = parseItems(json);
    return '';
  });
  return { text: marked || items ? body.replace(/\s+$/, '') : src, marked, items };
}

// 印とブロックを除いた本文（カードの一言など）
function stripSubtasks(raw) {
  return extractSubtasks(raw).text;
}

// ---------- 指示 ----------

// サブタスクに分けたほうがよいときに、提案してもらう（新しいタスクの最初の指示に付ける）
const SUBTASK_PROPOSE_PROMPT = [
  '# サブタスクに分けるかを判断してください',
  '',
  '仕様が詰まったら（最初から詰まっていればすぐに）、開発を始める前に、このタスクをサブタスクに分けて進めたほうがよいかを判断してください。',
  '',
  '- 1つのブランチでそのまま進められる大きさなら、分けずにそのまま開発を進めてください（ほとんどのタスクはこちらです）',
  '- 独立した大きな作業がいくつも入っていて、分けたほうが速く・確実に進められるときだけ、ファイルを変えずに次の形でサブタスクを提案して、そこで止まってください（サブタスクは、それぞれ別のエージェントが親のブランチから分けたブランチで作業し、終わったものから親のブランチにマージします）',
  `  1. 1行目に \`${SUBTASK_MARKER}\` とだけ書く（アプリがこの印で「サブタスクの提案」にします。ユーザーには表示されません）`,
  '  2. 分け方と理由を短く説明し、サブタスクを番号付きで並べる（並列に進められるもの・先に終わっている必要があるもの）',
  '  3. 最後は「この分け方で、サブタスクにして進めますか？」のような質問で終える',
  `  4. 返事のいちばん最後に、\`\`\`${SUBTASK_LANG} のコードブロックで JSON を付ける（ユーザーには表示されません）`,
  '     形: [{"key": "api", "title": "短い名前", "prompt": "このサブタスクでやることの詳しい指示（これだけ読んで作業できるように）", "after": ["先に終わっている必要があるサブタスクの key"]}]',
  `     - 2〜${MAX_SUBTASKS - 4} 個。並列に進められるものは after を空にし、同じところを大きく触るものや、前の結果を使うものは after でつなぐ（直列にする）`,
  '- 仕様の確認の質問をしているあいだは、提案しないでください（仕様の質問が先です）',
  '- ユーザーが「分けずに進めて」と答えたら、もう提案せずに、このタスクのまま開発を進めてください',
].join('\n');

// タスクの本文のあとに付ける（本文を先に読んでもらう）
function withProposeNote(prompt) {
  return `${prompt}\n\n---\n\n${SUBTASK_PROPOSE_PROMPT}`;
}

// 追加の指示（同じカードでの2回目以降の会話）でも、大きな作業ならサブタスクに分けられるようにする
const SUBTASK_FOLLOW_PROMPT = [
  '# この指示をサブタスクに分けるかを判断してください',
  '',
  '上の指示（追加の指示）が、独立した大きな作業をいくつも含み、分けたほうが速く・確実に進められるときだけ、ファイルを変えずにサブタスクを提案して、そこで止まってください（ほとんどの指示は、分けずにそのまま進めてください。質問への答えや小さな直しでは提案しないでください）。',
  'サブタスクは、それぞれ別のエージェントがこのタスクのブランチから分けたブランチで作業し、終わったものからこのブランチにマージします。',
  `  1. 1行目に \`${SUBTASK_MARKER}\` とだけ書く（ユーザーには表示されません）`,
  '  2. 分け方と理由を短く説明し、サブタスクを番号付きで並べ、「この分け方で、サブタスクにして進めますか？」のような質問で終える',
  `  3. 返事のいちばん最後に、\`\`\`${SUBTASK_LANG} のコードブロックで JSON を付ける。形: [{"key": "api", "title": "短い名前", "prompt": "このサブタスクでやることの詳しい指示", "after": ["先に終わっている必要があるサブタスクの key"]}]（2〜${MAX_SUBTASKS - 4} 個）`,
].join('\n');

// hadSubtasks: 前にサブタスクに分けたことがある（それはもう終わっているので、今回の指示の分だけを提案してもらう）
function withFollowProposeNote(message, { hadSubtasks = false } = {}) {
  const extra = hadSubtasks ? '\n前に分けたサブタスクは、すべて終わっています。今回の指示の分だけを提案してください。' : '';
  return `${message}\n\n---\n\n${SUBTASK_FOLLOW_PROMPT}${extra}`;
}

// ---------- 作業の委託（「ここは codex-astra でやって」） ----------

// 名前を比べやすい形にする（大文字・小文字、空白・ハイフン・アンダーバーの違いを無視する）
function normName(v) {
  return String(v || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[\s_\-‐－ー・.]+/g, ' ')
    .trim();
}

/**
 * 指示の中に出てくる、委託できるエージェントの名前
 * @param {string} text
 * @param {Array<{ ref: string, names: string[] }>} choices
 * @returns {string[]} 出てきたエージェントの ref
 */
function mentionedAgents(text, choices) {
  const src = ` ${normName(text)} `;
  const out = [];
  for (const ch of Array.isArray(choices) ? choices : []) {
    const hit = (ch.names || []).some((n) => {
      const k = normName(n);
      if (!k) return false;
      // 英数字の名前は、単語の途中（「api」の中の「pi」など）では合わせない
      if (/^[a-z0-9 ]+$/.test(k)) return new RegExp(`(^|[^a-z0-9])${k.replace(/ /g, ' ?')}(?=$|[^a-z0-9])`).test(src);
      return src.includes(k);
    });
    if (hit && !out.includes(ch.ref)) out.push(ch.ref);
  }
  return out;
}

/**
 * 委託の指示（エージェントの名前が出てくる指示に付ける）
 * @param {Array<{ ref: string, label: string, detail?: string }>} choices 委託できるエージェント
 * @param {{ follow?: boolean }} opts follow: 追加の指示に付ける
 */
function buildDelegateNote(choices, { follow = false } = {}) {
  const lines = [
    '# 作業の委託',
    '',
    `${follow ? '上の追加の指示' : 'このタスクの指示'}の中に、作業の一部または全部を特定のエージェントでやってほしいという指定（例:「ここは codex-astra でやって」「この部分は claude-opus に任せて」）があるときは、その作業を指定のエージェントに委託してください。`,
    'エージェントの名前が出てくるだけで、そのエージェントに作業をさせる指定ではないとき（エージェントについての機能を作る、など）は、この節は無視して、いつもどおり進めてください。',
    '',
    '委託は、サブタスクの仕組みで行います（委託したエージェントが、このタスクのブランチから分けたブランチで作業し、終わったらこのブランチにマージします。すべてマージしたら、あなたが全体を仕上げます）。委託するときは、ファイルを変えずに次の形で返事をして、そこで止まってください。ユーザーがはっきり頼んだ委託なので、確認の質問はせず、アプリがすぐに動かし始めます。',
    `1. 1行目に \`${SUBTASK_MARKER}\` とだけ書く（ユーザーには表示されません）`,
    '2. どの作業をどのエージェントに委託するかを短く説明する（質問では終えないでください）',
    `3. 返事のいちばん最後に、\`\`\`${SUBTASK_LANG} のコードブロックで JSON を付ける。形: [{"key": "api", "title": "短い名前", "prompt": "このサブタスクでやることの詳しい指示（これだけ読んで作業できるように）", "after": ["先に終わっている必要があるサブタスクの key"], "agent": "下の一覧の ID"}]`,
    '   - 指定されたエージェントの作業ごとにサブタスクを作り、agent に下の一覧の ID を書く（タスク全体を任せるなら、サブタスクは1個でかまいません）',
    '   - 指定のない残りの作業は、agent を付けないサブタスクにする（あなたと同じエージェントが作業します）。小さな残りは、最後の仕上げで行ってもかまいません',
    '   - 「claude-opus」のように、エージェントとモデルを合わせた名前で指定され、一覧に同じ名前がないときは、agent にそのエージェントの ID、"model" にモデル（例: "opus"）を書く',
    '   - 指定された名前に当たるものが一覧にないときは、委託せずに、どのエージェントに任せるかをユーザーに質問してください',
    `   - サブタスクは 1〜${MAX_SUBTASKS - 4} 個。並列に進められるものは after を空にし、前の結果を使うものは after でつなぐ`,
    '- 仕様が詰まっていないときは、仕様の確認の質問が先です（答えが来て仕様が詰まってから委託してください）',
    '',
    '## 委託できるエージェント',
  ];
  for (const ch of choices) lines.push(`- ID: \`${ch.ref}\` — ${ch.label}${ch.detail ? `（${ch.detail}）` : ''}`);
  return lines.join('\n');
}

function withDelegateNote(prompt, choices, opts) {
  return `${prompt}\n\n---\n\n${buildDelegateNote(choices, opts)}`;
}

const roundOf = (x) => (x && Number.isInteger(x.round) && x.round > 0 ? x.round : 1);
// 今のサブタスクの回（いちばん新しい回）
function currentRound(st) {
  return st ? Math.max(st.round || 1, ...st.items.map(roundOf)) : 1;
}
// 今の回のサブタスク（仕上げの報告・ほかのサブタスクの一覧に使う）
function roundItems(st, round = currentRound(st)) {
  return st ? st.items.filter((x) => roundOf(x) === round) : [];
}

/**
 * 終わったサブタスクのあとに、新しい回のサブタスクを足す（同じカードで、追加の指示のたびに分けるとき）
 * key は前の回と重ならないように付け直し、after も合わせて直す
 * @returns {{ round: number, items: object[] }} 足すサブタスク（state: 'pending'）
 */
function nextRound(st, list) {
  const round = currentRound(st) + 1;
  const used = new Set((st ? st.items : []).map((x) => x.key));
  const rename = new Map();
  for (const x of list) {
    let key = x.key;
    if (used.has(key)) {
      key = `${x.key}-r${round}`.slice(0, 40);
      for (let n = 2; used.has(key); n++) key = `${x.key}-r${round}-${n}`.slice(0, 40);
    }
    used.add(key);
    rename.set(x.key, key);
  }
  return { round, items: list.map((x) => ({ ...x, key: rename.get(x.key), after: x.after.map((a) => rename.get(a)).filter(Boolean), round, state: 'pending' })) };
}

// サブタスクが決まっているタスク（手動で足した・GitHub のサブIssue）の最初の指示: 順番を決めてもらう
function buildPlanPrompt(items) {
  const lines = [
    '# このタスクはサブタスクに分けて進めます',
    '',
    '下の「サブタスク」は、ユーザーが決めた（または GitHub のサブIssue の）サブタスクです。作業はサブタスクごとに別のエージェントが、このタスクのブランチから分けたブランチで行い、終わったものからこのブランチにマージします。',
    'あなたは、仕様が詰まったら（最初から詰まっていればすぐに）、ファイルを変えずに、サブタスクの順番（並列に進められるか、先に終わっている必要があるサブタスクがあるか）を決めて、次の形で返事をしてください。',
    '',
    `1. 1行目に \`${SUBTASK_MARKER}\` とだけ書く（ユーザーには表示されません）`,
    '2. 順番とその理由を短く説明する（質問では終えないでください。返事が来たら、アプリがすぐにサブタスクを動かし始めます）',
    `3. 返事のいちばん最後に、\`\`\`${SUBTASK_LANG} のコードブロックで JSON を付ける。形: [{"key": "下の key をそのまま", "title": "…", "prompt": "…", "after": ["先に終わっている必要があるサブタスクの key"]}]`,
    '   - サブタスクを足したり消したりはしないでください。並列に進められるものは after を空にし、同じところを大きく触るものや前の結果を使うものは after でつなぎます',
    '',
    '## サブタスク',
  ];
  for (const x of items) {
    lines.push('', `### key: ${x.key} — ${x.title}${x.issue ? `（Issue ${keyOf(x.issue)}）` : ''}`, truncate(x.prompt, 3000));
  }
  return lines.join('\n');
}

function withPlanNote(items, prompt) {
  return `${buildPlanPrompt(items)}\n\n---\n\n## タスク（全体）\n\n${prompt}`;
}

const STATE_LABEL = { pending: 'まだ', running: '作業中', review: '取り込み済み', merged: 'マージ済み', done: '完了（取り込まず）', skipped: '破棄' };
// 完了の列に入っている（もう動かさない）状態
const SETTLED = ['merged', 'done', 'skipped'];

// サブタスクのカードの最初の指示
function buildChildPrompt(parent, item) {
  const st = parent.subtasks;
  const lines = [
    `# サブタスク「${item.title}」`,
    '',
    `親のタスク「${parent.agentTitle || parent.title}」をサブタスクに分けたうちの1つです。**このサブタスクの範囲だけ**を作業してください。ほかのサブタスクは別のエージェントが、並列または順番に進めています。終わったら、アプリが親のタスクのブランチにマージします。`,
    '',
    '## このサブタスクでやること',
    item.prompt,
  ];
  if (item.issue) lines.push('', `（Issue ${keyOf(item.issue)} ${item.issue.url || ''} のサブタスクです）`.replace(/\s+）/, '）'));
  const others = roundItems(st, roundOf(item)).filter((x) => x.key !== item.key);
  if (others.length) {
    lines.push('', '## ほかのサブタスク（参考。ここでは作業しないでください）');
    for (const x of others) {
      const note = !item.after.includes(x.key) ? '' : x.merged || x.state === 'merged' ? ' ← 先に終わってマージ済み。その変更はこのブランチに入っています' : ' ← 本来はこれが先です（まだこのブランチには入っていません）';
      lines.push(`- ${x.title}（${STATE_LABEL[x.state] || x.state}）${note}`);
    }
  }
  if (st.note) lines.push('', '## 分け方の説明', truncate(st.note, 3000));
  lines.push('', '## 親のタスク（全体の指示。参考）', truncate(parent.prompt, 6000));
  lines.push('', '## 進め方', '- 必要な変更を行い、テストがあれば実行して確かめてください', '- 最後に、何をどう変えたかを短くまとめてください');
  return lines.join('\n');
}

// すべてのサブタスクが完了の列に入ったあとに、親のエージェントに頼む仕上げ
// withTask: 親のエージェントがまだ一度も動いていない（サブタスクだけ開始した）ときは、全体の指示も付ける
function buildFinishPrompt(parent, { withTask = false } = {}) {
  // 前の回のサブタスクは、そのときに仕上げを済ませている。今の回の分だけを報告する
  const items = roundItems(parent.subtasks);
  const merged = items.filter((x) => x.state === 'merged');
  const skipped = items.filter((x) => x.state === 'skipped' || x.state === 'done');
  const lines = [
    `サブタスク（${merged.length} 個）を、このタスクのブランチにマージしました。`,
    '',
    'タスク全体を通して、仕上げをしてください。',
    '- サブタスク同士のつなぎ目（呼び出し・型・設定・重なっている変更・抜け）を確かめて、必要なら直す',
    '- テストがあれば全体で実行し、落ちていれば直す',
    '- 最後に、タスク全体で何をどう変えたかを短くまとめる',
    '',
    '## サブタスクの報告',
  ];
  for (const x of merged) lines.push('', `### ${x.title}${x.branch ? `（${x.branch}）` : ''}`, truncate(x.report || '（報告なし）', 2500));
  if (skipped.length) lines.push('', '## 取り込まずに終えたサブタスク（マージしていません）', ...skipped.map((x) => `- ${x.title}`));
  if (withTask) lines.push('', '## タスク（全体の指示）', truncate(parent.prompt, 6000));
  return lines.join('\n');
}

// ---------- 進め方 ----------

// 先に終わっている必要があるサブタスクが、すべてマージ（または完了・破棄）されたか（自動で進めるときの順番に使う）
function isUnblocked(st, item) {
  const done = new Set(st.items.filter((x) => x.merged || x.state === 'review' || SETTLED.includes(x.state)).map((x) => x.key));
  return item.after.every((a) => done.has(a));
}

// 次に始められるサブタスク
function startable(st) {
  return st.items.filter((x) => x.state === 'pending' && isUnblocked(st, x));
}

// すべてのサブタスクが完了の列に入ったか（マージではなく、状態で決める）
function allSettled(st) {
  return st.items.length > 0 && st.items.every((x) => SETTLED.includes(x.state));
}

// 順番を決めた返事（plan）を、決まっているサブタスクに当てはめる（after だけを使う）。返事がなければ直列にする
function applyPlan(items, plan) {
  const byKey = new Map((plan || []).map((x) => [x.key, x]));
  const keys = new Set(items.map((x) => x.key));
  const out = items.map((x, i) => {
    const p = byKey.get(x.key);
    const after = p ? p.after.filter((a) => keys.has(a) && a !== x.key) : i > 0 ? [items[i - 1].key] : [];
    return { ...x, after };
  });
  return cleanItems(out).map((x, i) => ({ ...out[i], after: x.after }));
}

// 名前の引用符と区切りは訳文の側に置く（日本語のときは「名前」を・でつなぐ）
function quoteName(name) {
  return tr('「{name}」', { name });
}
function joinQuoted(names) {
  return names.map((name) => quoteName(name)).join(tr('・'));
}

// 順番の説明（ログ用）: 「並列: A・B / C は A のあと」
function describeOrder(items) {
  const title = new Map(items.map((x) => [x.key, x.title]));
  const free = items.filter((x) => !x.after.length);
  const parts = [];
  if (free.length) parts.push(free.length > 1 ? tr('並列: {names}', { names: joinQuoted(free.map((x) => x.title)) }) : tr('最初: {name}', { name: quoteName(free[0].title) }));
  for (const x of items) if (x.after.length) parts.push(tr('「{title}」は {deps} のあと', { title: x.title, deps: joinQuoted(x.after.map((a) => title.get(a))) }));
  return parts.join(' / ');
}

// 進み具合（カードと進捗に出す）
function progressOf(st) {
  const total = st.items.length;
  const merged = st.items.filter((x) => x.state === 'merged').length;
  const skipped = st.items.filter((x) => x.state === 'skipped').length;
  const done = st.items.filter((x) => x.state === 'done').length;
  const running = st.items.filter((x) => x.state === 'running' || x.state === 'review').length;
  return { total, merged, done, skipped, running, pending: total - merged - done - skipped - running };
}

module.exports = {
  SUBTASK_MARKER,
  SUBTASK_LANG,
  MAX_SUBTASKS,
  SETTLED,
  cleanMergeMode,
  cleanItems,
  parseItems,
  hasSubtaskMarker,
  extractSubtasks,
  stripSubtasks,
  SUBTASK_PROPOSE_PROMPT,
  withProposeNote,
  SUBTASK_FOLLOW_PROMPT,
  withFollowProposeNote,
  currentRound,
  roundItems,
  nextRound,
  buildPlanPrompt,
  withPlanNote,
  buildChildPrompt,
  buildFinishPrompt,
  isUnblocked,
  startable,
  allSettled,
  applyPlan,
  progressOf,
  describeOrder,
  quoteName,
  joinQuoted,
  normName,
  mentionedAgents,
  buildDelegateNote,
  withDelegateNote,
};
