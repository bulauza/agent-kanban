// カード（タスク）ごとに worktree を作り、エージェントの CLI（Claude Code / Codex CLI / Antigravity CLI / Gemini CLI / Cursor CLI / OpenCode / Copilot CLI / Amp / Pi / Droid）を並列に動かす
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const git = require('./git');
const wsl = require('./wsl');
const DevContainer = require('./devcontainer');
const { resolveCommand, isWin } = require('./env');
const github = require('./github');
const trackers = require('./trackers');
const { buildIssuePrompt } = require('./trackers/prompt');
const IssueRef = require('../renderer/issue-ref');
const ghCli = require('./gh');
const ReviewComments = require('./review-comments');
const { withSkill, listSkills, skillsEnabledFor } = require('./skills');
const providers = require('./providers');
const { PERMISSION_MODES, cleanPermissionMode } = providers;
const AgentRpc = require('./agent-rpc');
const attachments = require('./attachments');
const { findSimilarTasks } = require('./similar');
const Estimate = require('./estimate');
const os = require('os');
const { agentLabel, agentShort } = providers;
const { isNoGitRepo, cleanRelayFlow, pipelineOf, validateBackend } = require('./store');
const FlowModel = require('../renderer/flow-model');
const CycleModel = require('../renderer/cycle-model');
const Subtasks = require('./subtasks');
const FixTask = require('./fix-task');
const PrMessage = require('./pr-message');
const CommitMessage = require('./commit-message');
const Learnings = require('./learnings');
const Adr = require('./adr');
const Improve = require('./improve');
const PlanGate = require('./plan-gate');
const RepoMap = require('./repo-map');
const ModelRouting = require('./model-routing');
const DoneChecklist = require('./done-checklist');
const DesignRef = require('./design-ref');
const Checkpoints = require('./checkpoints');
const HumanEdits = require('./human-edits');
const { SCRIPT_KINDS, SCRIPT_SETTINGS, PORT_START, PORT_END, PORT_COUNT, portsFree, cleanScript, appendOutput, startScript } = require('./worktree-scripts');
const { SHARED_REL } = require('./shared-settings');
const MergeQueue = require('./merge-queue');
const Autopilot = require('./autopilot');
const Overlap = require('./overlap');
const WorktreeCleanup = require('./worktree-cleanup');
const TestResults = require('./test-results');
const HumanTasks = require('./human-tasks');
const I18n = require('../renderer/i18n');
const BoardColumns = require('../renderer/board-columns');
const AgentSprite = require('../renderer/agent-sprite');
const ProgressEta = require('../renderer/progress-eta');
const Budget = require('../renderer/budget');
const Priority = require('./priority');
const Later = require('../renderer/later');
const DiffParse = require('../renderer/diff-parse');
const DiffQuestion = require('../renderer/diff-question');
const DiffRisk = require('../renderer/diff-risk');
const DiffTour = require('../renderer/diff-tour');
const APP_VERSION = require('../package.json').version;
const RPC_PROBE_TIMEOUT_MS = 20000; // 承認のやりとりができるかを確かめるときに、CLI の返事を待つ長さ
const RPC_RECHECK_MS = 10 * 60 * 1000; // 使えなかった CLI を、もう一度確かめるまでの長さ
const BUDGET_CHECK_MS = 30000; // 動いているタスクの時間の目安を確かめる間隔
const MODEL_TIER_CHECK_MS = 60 * 60 * 1000; // モデルの段階の定期チェックの時期かを確かめる間隔
const BUDGET_CONTINUE_PROMPT = '予算の上限で止めた作業を、上限を上げたので続けます。worktree の今の状態を確かめて、止まったところから作業を続けてください。';
// GitHub の Issue は、これまでどおり番号だけを渡す（fetchIssue などはテストで差し替えるので、形を変えない）
const issueArg = (ref) => (IssueRef.providerOf(ref) === IssueRef.DEFAULT_PROVIDER ? ref.number : ref);
const issueRef = (arg) => (arg && typeof arg === 'object' ? arg : IssueRef.cleanIssue({ number: arg }));
const prNoun = (url) => (IssueRef.reviewHostOf(url) === 'gitlab' ? 'MR' : 'PR');
const { tr } = I18n;

// 内部の指示は日本語のまま。ja 以外のときだけ、返事の言語を先頭に足す（ログには出さない。ブランチ名の生成には使わない）
const REPLY_LANG_NAME = { en: 'English', es: 'español', fr: 'français', zh: '简体中文' };
function withReplyLanguage(prompt) {
  const text = String(prompt ?? '');
  if (!text || I18n.getLanguage() === 'ja') return text;
  if (text.startsWith('【返事の言語】')) return text;
  const name = REPLY_LANG_NAME[I18n.getLanguage()] || I18n.getLanguage();
  const note = `【返事の言語】ユーザーへの返事・質問・報告は${name}で書いてください。`;
  // 「/スキル名 指示」は、/スキル名 が先頭にないと Claude Code がスキルとして読まないので、そのあとに足す
  const cmd = text.match(/^\/[^\s/]\S*[ \t]*/);
  if (cmd) return text.slice(cmd[0].length).startsWith('【返事の言語】') ? text : `${cmd[0].trimEnd()} ${note}\n\n${text.slice(cmd[0].length)}`;
  return `${note}\n\n${text}`;
}

// Claude in Chrome（/chrome）: claude -p では /chrome は使えず「/chrome isn't available in this environment.」になる。
// 代わりに起動の引数 --chrome で使えるようにする。指示の先頭の /chrome は外して claude に渡し、
// カードに覚えておく（あとの追加指示・--resume で続けるときも Chrome を使えるようにする）。
// 先頭でなくても、行の頭に /chrome があれば（仕様の確認の指示に包まれたタスクの本文など）Chrome を使えるようにする
const CHROME_HEAD_RE = /^\/chrome(?=\s|$)[ \t]*/;
const CHROME_LINE_RE = /(^|\n)[ \t]*\/chrome(?=\s|$)/;
const CHROME_ONLY_PROMPT = 'Claude in Chrome（Chrome の拡張）を使えるようにしました。Chrome のツールが使えるかを確かめて、短く返事をしてください';
function takeChromeCommand(prompt) {
  const text = String(prompt ?? '');
  if (CHROME_HEAD_RE.test(text)) {
    const rest = text.replace(CHROME_HEAD_RE, '').replace(/^\s+/, '');
    return { prompt: rest || CHROME_ONLY_PROMPT, chrome: true };
  }
  return { prompt: text, chrome: CHROME_LINE_RE.test(text) };
}

const MAX_LOGS = 2000;
const MCP_SERVER_NAME = 'agent_kanban';
const AgentVerifyLib = require('./agent-verify');
const PERMISSION_TOOL = `mcp__${MCP_SERVER_NAME}__approve`;
const INTERRUPTED_MESSAGE = 'アプリの終了で中断されました。「再開」で中断したところから続けられます（追加指示を送っても再開できます）。';
function quitInterruptMessage() {
  return tr('アプリの終了で中断されました。「再開」で中断したところから続けられます（追加指示を送っても再開できます）。');
}
// 保存済みの文は、中断したときの言語のまま残っていることがある
function isQuitInterrupt(s) {
  if (s === INTERRUPTED_MESSAGE) return true;
  const prev = I18n.getLanguage();
  try {
    for (const { code } of I18n.LANGUAGES) {
      I18n.setLanguage(code);
      if (s === tr('アプリの終了で中断されました。「再開」で中断したところから続けられます（追加指示を送っても再開できます）。')) return true;
    }
    return false;
  } finally {
    I18n.setLanguage(prev);
  }
}
// 作業のあとに「スキルにしておくとよいもの」を提案してもらうときの指示
const SKILL_SUGGEST_PROMPT = [
  'ここまでの作業を振り返って、次から同じような作業をもっと速く・確実にできるように、スキル（SKILL.md）として残しておくとよさそうなものを提案してください。',
  '',
  '- 候補は1〜3個にしてください。それぞれ「スキル名」「何をするスキルか」「どんなときに使うか」「SKILL.md に書く手順の概要」を書いてください',
  '- すでにあるスキル（このリポジトリの .claude/skills/ と ~/.claude/skills/）を確かめて、重ならないようにしてください',
  '- 置き場所は、このリポジトリ用（.claude/skills/<名前>/SKILL.md）か、自分用（~/.claude/skills/<名前>/SKILL.md）のどちらがよいかも書いてください',
  '- まだファイルは作らないでください。最後に「どれを追加しますか？」と聞いてください',
].join('\n');
// 似たタスクが前にもあったときに足す指示
const SKILL_SUGGEST_REPEAT_NOTE = [
  '- 「似ている過去のタスク」と見比べて、何度も繰り返している作業（手順・確かめ方・決まりごと）を中心に提案してください',
  '- 見比べた結果、繰り返している作業が無ければ、無理に提案せず「スキルにするほどの繰り返しはありません」と答えてください',
].join('\n');
// スキルの提案を頼む会話の最初の指示。元のタスクの指示・やりとり・結果をまとめて渡す
// カードのやりとり（あなたの指示とエージェントの返事）を、新しいものから size 文字くらいまで抜き出す。
// skipPrompt: 最初の指示（別に渡すとき）は入れない
function talkExcerpt(c, { size: max = 6000, skipPrompt = true } = {}) {
  const talk = (c.logs || [])
    .filter((l) => (l.kind === 'user' && !(skipPrompt && l.text === c.prompt)) || l.kind === 'text')
    // Claude Code の発言のログには agent が付いていない（ほかのエージェントの発言には付いている）
    .map((l) => `${l.kind === 'user' ? '【ユーザー】' : `【${agentShort(l.agent || 'claude')}】`} ${truncate(String(l.text).trim(), 800)}`);
  let picked = [];
  let size = 0;
  for (let i = talk.length - 1; i >= 0 && size < max; i--) {
    picked.unshift(talk[i]);
    size += talk[i].length;
  }
  if (picked.length < talk.length) picked = ['（前のやりとりは省略）', ...picked];
  return picked;
}
// エージェントに渡すタイトル。開始したあとにタイトルを変えても、エージェントには新しいタイトルを渡さない（画面の表示だけ変える）
// 今日の日付（ローカル時刻の YYYY-MM-DD）
function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function agentTitle(c) {
  return (c && c.agentTitle) || (c && c.title) || '';
}
function buildSkillSuggestPrompt(c, similar = []) {
  const lines = [`次のタスク「${agentTitle(c)}」の作業を振り返ってください。`, ''];
  lines.push('## タスクの指示', truncate(c.prompt, 3000), '');
  const picked = talkExcerpt(c);
  if (picked.length) lines.push('## やりとり（抜粋）', ...picked, '');
  const info = [];
  if (c.issue) info.push(`- Issue: ${IssueRef.keyOf(c.issue)} ${c.issue.url || ''}`.trim());
  if (c.branch) info.push(`- ブランチ: ${c.branch}`);
  if ((c.mergedInto || []).length) info.push(`- 取り込み先: ${c.mergedInto.join(', ')}（git log で変更を確かめられます）`);
  if (c.prUrl) info.push(`- ${prNoun(c.prUrl)}: ${c.prUrl}`);
  if (c.worktreePath && !isChat(c)) info.push(`- 作業フォルダ: ${c.worktreePath}`);
  if (info.length) lines.push('## 結果', ...info, '');
  if (similar.length) {
    lines.push('## 似ている過去のタスク（このタスクと似た作業を、前にもしています）');
    for (const s of similar) {
      const head = [`### ${s.title}`];
      if (s.branch) head.push(`- ブランチ: ${s.branch}`);
      if ((s.mergedInto || []).length) head.push(`- 取り込み先: ${s.mergedInto.join(', ')}`);
      lines.push(...head, truncate(String(s.prompt || '').trim(), 800), '');
    }
  }
  let ask = SKILL_SUGGEST_PROMPT.replace('ここまでの作業を振り返って', similar.length ? 'このタスクと似ている過去のタスクの作業をもとに' : 'このタスクの作業をもとに');
  if (similar.length) ask += `\n${SKILL_SUGGEST_REPEAT_NOTE}`;
  lines.push('---', '', ask);
  return lines.join('\n');
}
// 会話の続きとしてタスクを作るとき、会話そのものを引き継げない（エージェントが違う・Claude Code 以外）なら、
// 会話のやりとりを最初の指示に添えて渡す
function buildChatContext(chat) {
  const picked = talkExcerpt(chat, { size: 8000, skipPrompt: false });
  if (!picked.length) return '';
  // 完了したタスクから修正のタスクを作るときは、元のタスクのやりとり（完了後の会話も含む）を渡す
  const head = isChat(chat)
    ? `## これまでの会話「${agentTitle(chat)}」（このタスクは、この会話の続きです）`
    : `## 完了したタスク「${agentTitle(chat)}」のやりとり（このタスクは、完了したこのタスクの修正です）`;
  const info = [];
  if (!isChat(chat) && (chat.mergedInto || []).length) info.push(`- 取り込み先: ${chat.mergedInto.join(', ')}（git log で前の変更を確かめられます）`);
  if (!isChat(chat) && chat.prUrl) info.push(`- ${prNoun(chat.prUrl)}: ${chat.prUrl}`);
  return [head, '', ...picked, ...(info.length ? ['', ...info] : [])].join('\n');
}

// 完了したタスクについて話すときの注意（ファイルは変えず、修正は別のタスクにしてもらう）
const AFTER_DONE_NOTE = [
  '# 完了したタスクについての会話です',
  '',
  'このタスクはもう完了（マージ済み）です。ここではユーザーの質問に答えたり、調べものや相談に乗ったりしてください。',
  '',
  '- ファイルの変更・コミット・マージはしないでください（計画モードで動いています）',
  '- 修正や追加の作業が必要そうなときは、どう直すかの案を書いたうえで、チャットに出る「修正タスクを作る」ボタンを押せば修正タスクを作れることをユーザーに伝えてください',
  FixTask.FIX_TASK_NOTE,
].join('\n');
// 完了したタスクで最初に話すときの指示。worktree はもうないので新しい会話で始め、元のタスクの中身を渡す
// CI の失敗を続けて自動で直す回数の上限（通ったら数え直す）
const CI_FIX_MAX_ATTEMPTS = 3;
// 不安定なテストをやり直したあと、CI が動き出す（実行中になる）のをこれだけ待つ。過ぎたら、前の失敗のままとして扱う
const FLAKY_RETRY_WAIT_MS = 10 * 60 * 1000;
// レビューコメントを続けて自動で直す回数の上限（「直してもらう」で頼むと数え直す）。bot が push のたびにコメントするときに、繰り返し続けないように
const REVIEW_FIX_MAX_ATTEMPTS = 3;
// 最後のコメントからこれだけ待ってから自動で直す（続けて付くコメントをまとめて渡すため）
const REVIEW_SETTLE_MS = 90000;

function buildCiFixPrompt(c, ch, flaky) {
  const gitlab = IssueRef.reviewHostOf(c.prUrl) === 'gitlab';
  return [
    `この ${prNoun(c.prUrl)}（${c.prUrl}）の CI が失敗しました（コミット ${String(ch.sha).slice(0, 7)}）。`,
    '',
    '失敗したチェック:',
    ...ch.failed.map((x) => `- ${x.name}${x.url ? `: ${x.url}` : ''}${(flaky || []).includes(x.name) ? '（不安定なテスト: このタスクと関係なく落ちたり通ったりしています）' : ''}`),
    '',
    ...((flaky || []).length ? ['「不安定なテスト」と書いたチェックは、このタスクの変更と関係なく落ちることがあります。ほかのチェックの失敗を先に直してください。不安定なテストそのものは、原因がこのタスクの変更にあると分かったときだけ直してください。', ''] : []),
    gitlab
      ? '原因を確かめてから直してください。GitLab CI のジョブのログは、上の URL のページにあります。読めないときは、.gitlab-ci.yml のジョブと同じコマンドを手元で動かして確かめてください。'
      : '原因をログで確かめてから直してください。GitHub Actions のチェックは `gh run view <run id> --log-failed` でログを読めます（run id は URL の /runs/ のあとの数字です）。',
    'テストを消す・スキップする、CI の設定を緩めるといった方法で通すのはやめてください。コードで直せない原因（CI の環境や秘密の値など）なら、変更せずにその理由を書いてください。',
    '直したらテストを実行して確かめてください。コミットと push はアプリが行うので、しなくてかまいません。',
    '最後に、原因とどう直したかを短くまとめてください。',
  ].join('\n');
}

function buildAfterDonePrompt(c, message) {
  const lines = [AFTER_DONE_NOTE, '', `## 完了したタスク「${agentTitle(c)}」`, '', '### タスクの指示', truncate(c.prompt, 3000), ''];
  const picked = talkExcerpt(c);
  if (picked.length) lines.push('### やりとり（抜粋）', ...picked, '');
  const info = [];
  if (c.issue) info.push(`- Issue: ${IssueRef.keyOf(c.issue)} ${c.issue.url || ''}`.trim());
  if (c.branch) info.push(`- ブランチ: ${c.branch}`);
  if ((c.mergedInto || []).length) info.push(`- 取り込み先: ${c.mergedInto.join(', ')}（git log で変更を確かめられます）`);
  if (c.prUrl) info.push(`- ${prNoun(c.prUrl)}: ${c.prUrl}`);
  if (info.length) lines.push('### 結果', ...info, '');
  lines.push('---', '', '## ユーザーのメッセージ', '', message);
  return lines.join('\n');
}
function withChatContext(context, prompt) {
  return context ? `${context}\n\n---\n\n${prompt}` : prompt;
}

// 仕様が詰まっていないとエージェントが判断したときに、返事の1行目に付けてもらう印（アプリが見て「仕様の確認」にする。画面には出さない）
const SPEC_MARKER = '[[SPEC_UNCLEAR]]';
// 仕様の確認の質問を、回答フォーム（選択肢・自由入力）にするための JSON を入れてもらうコードブロックの言語名
const SPEC_QUESTIONS_LANG = 'spec-questions';
const SPEC_QUESTIONS_RE = new RegExp('\\n?[ \\t]*```[ \\t]*' + SPEC_QUESTIONS_LANG + '[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n[ \\t]*```[ \\t]*', 'g');
// 新しいタスク・Issue から作ったタスクの最初の指示に付ける。内容が足りなければ、開発を始めずに質問してもらう
const SPEC_CHECK_PROMPT = [
  '# 開発を始める前に、タスクの内容が足りているかを確かめてください',
  '',
  'ファイルを変える前に、下の「タスク」（Issue から作ったタスクのときはタイトル・本文・コメント）を読み、必要ならリポジトリのコードも読んで、開発を始められるくらい仕様が詰まっているかを判断してください。',
  '',
  '- 詰まっている（何を作る・直すのか、どうなれば完了かが分かり、残りは妥当な判断で決められる）ときは、そのまま開発を進めてください。細かいことは自分で妥当に決めてかまいません',
  '- 詰まっていない（目的・対象・期待する動きが分からない、やり方が大きく分かれて結果が変わる、など）ときは、ファイルを変えずに次の形で返事をして、そこで止まってください',
  `  1. 1行目に \`${SPEC_MARKER}\` とだけ書く（アプリがこの印で「仕様の確認中」にします。ユーザーには表示されません）`,
  '  2. 「内容が詰まっていないので、開発を開始できません。」と書き、何が足りないかを短く説明する',
  '  3. 決めてほしいことを番号付きの質問にする（1回に5つまで。答えやすいように選択肢やおすすめの案も添える）',
  '  4. 最後は質問（？）で終える',
  `  5. そのあと、返事のいちばん最後に、同じ質問を画面の回答フォーム（選択肢・自由入力）にするための JSON を \`\`\`${SPEC_QUESTIONS_LANG} のコードブロックで付ける（アプリが読み取ってフォームにします。ユーザーには表示されません）`,
  `     形: [{"question": "質問文", "header": "短い見出し（12文字まで）", "multiSelect": false, "options": [{"label": "選択肢", "description": "説明"}]}]`,
  '     選択肢は1問に2〜4つ。おすすめの案があれば先頭にして label の最後に「（おすすめ）」を付ける。自由に書いてもらうだけの質問は options を [] にする（フォームには、どの質問にも自由入力の欄が付きます）',
  '- AskUserQuestion ツールは使わず、文章で質問してください',
  `- ユーザーが答えたら、もう一度判断してください。まだ足りなければ、同じ形（1行目に \`${SPEC_MARKER}\`）で続きの質問をしてください`,
  '- 詰まったら、決まった仕様を「## 決まった仕様」として箇条書きでまとめてから、開発を始めてください（この返事には印を付けないでください）',
].join('\n');
const SPEC_FOLLOW_NOTE = `（仕様の確認の続きです。この答えで開発を始められるなら、決まった仕様をまとめてから開発を始めてください。まだ足りなければ、1行目に \`${SPEC_MARKER}\` を付けて続きの質問をしてください）`;
// ソースを変更しないタスク（SQL を作るだけ、調べものだけなど）の指示に添える説明
const READ_ONLY_NOTE = `## このタスクではソースコードを変更しません

- リポジトリのファイルを作ったり書き換えたり消したりしないでください（ファイルを書き換えるツールは使えないようにしています）。コードを読んだり、ファイルを変えないコマンドで調べたりするのはかまいません
- 作ったもの（SQL・文章・手順など）は、ファイルに保存せず、返事の中にコードブロックで書いてください（そのままコピーして使えるように）
- 終わったら、作ったものを返事の最後にまとめてください。コミット・マージ・PR はしません`;
function withReadOnlyNote(prompt) {
  return `${READ_ONLY_NOTE}\n\n---\n\n${prompt}`;
}
// ソースを変えないタスクで止めるツール（Claude Code の --disallowedTools）
const READ_ONLY_DISALLOWED_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];

// 進み具合の報告（カードと進捗タブの「あと約○分」に使う）。
// 既定: TODO リストを使わないときに、返事に [[PROGRESS:数字]] を書いてもらう
const PROGRESS_NOTE = [
  '## 進み具合の報告',
  '',
  'TODO リスト（TodoWrite などの TODO のツール）を使わずに作業するときは、作業の区切りごとに、このタスクをレビューに出せるところまでのうち今どのくらい進んだかを、返事の中に `[[PROGRESS:数字]]`（0〜100 の整数。例: `[[PROGRESS:40]]`）と1行で書いてください（アプリがこの印で進み具合と残りの時間の見込みを出します。ユーザーには表示されません）。TODO リストを使うときは書かなくてかまいません。',
].join('\n');
// プロジェクトの設定「必ず TODO リストを作ってもらう」（requireTodos）が ON のとき: 作業を始めるときに必ず TODO リストを作ってもらう。
// TODO のツールを持たないエージェントだけ、返事に [[PROGRESS:数字]] を書いてもらう
const PROGRESS_TODO_NOTE = [
  '## 進み具合の報告（TODO リスト）',
  '',
  '作業を始めるときは、必ず最初に TODO リスト（TodoWrite などの TODO のツール）を作り、このタスクをレビューに出せるところまでの作業を並べてください。進めるたびに TODO の状態（作業中・完了）を更新してください（アプリが TODO から進み具合と残りの時間の見込みを出します）。小さな作業でも作ってください。仕様の確認の質問やサブタスクの提案をして止まるときは、作らなくてかまいません。',
  '',
  'TODO のツールがないときだけ、代わりに作業の区切りごとに、レビューに出せるところまでのうち今どのくらい進んだかを、返事の中に `[[PROGRESS:数字]]`（0〜100 の整数。例: `[[PROGRESS:40]]`）と1行で書いてください（ユーザーには表示されません）。',
].join('\n');
function withProgressNote(prompt, requireTodos) {
  return `${prompt}\n\n---\n\n${requireTodos ? PROGRESS_TODO_NOTE : PROGRESS_NOTE}`;
}
// 追加指示（レビュー待ちなどのあとに続けるとき）に添える進み具合の報告のルール。
// 進み具合は、タスク全体ではなく「この追加指示の作業を、もう一度レビューに出せるところまで」で数えてもらう
const PROGRESS_FOLLOW_NOTE = [
  '## 進み具合の報告（この追加指示の分）',
  '',
  'この追加指示の作業について、TODO リストを使わずに作業するときは、作業の区切りごとに、もう一度レビューに出せるところまでのうち今どのくらい進んだかを、返事の中に `[[PROGRESS:数字]]`（0〜100 の整数。前の作業の分は数えず、この追加指示を受けた時点を 0 にする。例: `[[PROGRESS:40]]`）と1行で書いてください（ユーザーには表示されません）。TODO リストを使うときは、この追加指示の分の TODO を新しく作ってください（前の TODO が終わったまま残っていても使いません）。',
].join('\n');
const PROGRESS_TODO_FOLLOW_NOTE = [
  '## 進み具合の報告（この追加指示の分の TODO リスト）',
  '',
  'この追加指示の作業を始めるときは、必ず最初に、この追加指示の分の TODO リスト（TodoWrite などの TODO のツール）を新しく作り、もう一度レビューに出せるところまでの作業を並べてください（前の TODO が終わったまま残っていても使わず、作り直してください）。進めるたびに TODO の状態（作業中・完了）を更新してください。小さな作業でも作ってください。',
  '',
  'TODO のツールがないときだけ、代わりに作業の区切りごとに、もう一度レビューに出せるところまでのうち今どのくらい進んだかを、返事の中に `[[PROGRESS:数字]]`（0〜100 の整数。前の作業の分は数えず、この追加指示を受けた時点を 0 にする。例: `[[PROGRESS:40]]`）と1行で書いてください（ユーザーには表示されません）。',
].join('\n');
function withProgressFollowNote(prompt, requireTodos) {
  return `${prompt}\n\n---\n\n${requireTodos ? PROGRESS_TODO_FOLLOW_NOTE : PROGRESS_FOLLOW_NOTE}`;
}

function withSpecCheck(prompt) {
  return `${SPEC_CHECK_PROMPT}\n\n---\n\n## タスク\n\n${prompt}`;
}
// 印は返事の1行目にあるときだけ見る（本文で印に触れただけのときは数えない）
function hasSpecMarker(text) {
  return String(text || '').trimStart().startsWith(SPEC_MARKER);
}
function stripSpecMarker(text) {
  return hasSpecMarker(text) ? String(text).trimStart().slice(SPEC_MARKER.length).replace(/^[ \t]*\n?/, '') : String(text || '');
}
// 返事から質問フォーム用の JSON ブロックを取り出す。text はブロックを除いた本文、questions は読めなければ null
function extractSpecQuestions(text) {
  const src = String(text || '');
  let questions = null;
  const body = src.replace(SPEC_QUESTIONS_RE, (_, json) => {
    if (!questions) questions = parseSpecQuestions(json);
    return '';
  });
  return { text: body.replace(/\s+$/, ''), questions };
}
// JSON のブロックが付いていなかったときの代わり: 本文の番号付きの質問と、その下の箇条書きの選択肢からフォームを作る
//   1. **質問？**
//      - A（おすすめ）: 選択肢の説明
//      - B: …
// 選択肢が2つ以上あるか、質問（？で終わる）のものだけを拾う。読めなければ null
// 「その他」は自由入力なので選択肢にしない（各言語の表記）
function isOtherOption(s) {
  const core = String(s || '')
    .replace(/^[A-Za-z]\s*[:：.)）]\s*/, '') // 「C: その他」「A. Other」の記号だけ外す（Other の先頭は残す）
    .replace(/^[A-Za-z]\s+(?=\S)/, '')
    .replace(/^(?:（|\()([^)）]+)(?:）|\))\s*/, '$1 ')
    .replace(/^[:：.)）]\s*/, '')
    .trim();
  // 日本語・中国語は \b が効かないので、直後が文字でなければ「その他」とする（Otherwise などは残す）
  return /^(?:その他|ほか|其他|[Oo]ther|[Oo]tro|[Aa]utre)(?![\p{L}\p{N}_])/u.test(core);
}
function parseMarkdownQuestions(text) {
  const qs = [];
  let cur = null;
  const plain = (s) => s.replace(/\*\*|__|`/g, '').trim();
  for (const line of String(text || '').split(/\r?\n/)) {
    const num = line.match(/^ {0,3}(\d{1,2})[.)．]\s+(.+)$/);
    if (num) {
      cur = { question: plain(num[2]), options: [] };
      qs.push(cur);
      continue;
    }
    const opt = cur && line.match(/^\s*[-*・]\s+(.+)$/);
    if (opt) {
      let s = plain(opt[1]);
      if (isOtherOption(s)) continue; // 自由入力の欄はフォームに必ずある
      const m = s.match(/^([A-Za-z]|\d{1,2})\s*((?:（|\()(?:おすすめ|推荐|[Rr]ecommended|[Rr]ecomendado|[Rr]ecommandé)(?:）|\)))?\s*[:：.)）]\s*(.+)$/);
      const rec = /(?:おすすめ|推荐|[Rr]ecommended|[Rr]ecomendado|[Rr]ecommandé)/.test(m ? m[2] || '' : '') || /^(?:（|\()(?:おすすめ|推荐|[Rr]ecommended|[Rr]ecomendado|[Rr]ecommandé)(?:）|\))/.test(s);
      if (m) s = m[3];
      s = s.replace(/^(?:（|\()(?:おすすめ|推荐|[Rr]ecommended|[Rr]ecomendado|[Rr]ecommandé)(?:）|\))\s*[:：]?\s*/, '').trim();
      if (!s) continue;
      // 長い選択肢は、最初の文を見出しに、残りを説明にする
      let label = s;
      let description = '';
      const cut = s.search(/[。]/);
      if (s.length > 60 && cut > 0 && cut < s.length - 1) {
        label = s.slice(0, cut);
        description = s.slice(cut + 1).trim();
      }
      if (rec) label += tr('（おすすめ）');
      if (m) label = `${m[1]}: ${label}`; // 「A と同じ」のように記号で指すことがあるので残す
      cur.options.push({ label, description });
      continue;
    }
    // 番号のあとの地の文（字下げなし）が来たら、その質問の選択肢はそこまで
    if (cur && line.trim() && !/^\s/.test(line)) cur = null;
  }
  const picked = qs
    .filter((q) => q.question && (q.options.length >= 2 || /[？?]\s*$/.test(q.question)))
    .map((q) => ({ question: q.question, header: '', multiSelect: false, options: q.options.length >= 2 ? q.options : [] }));
  return parseSpecQuestions(JSON.stringify(picked));
}
function parseSpecQuestions(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (data && !Array.isArray(data) && Array.isArray(data.questions)) data = data.questions;
  if (!Array.isArray(data)) return null;
  const qs = data
    .filter((q) => q && typeof q === 'object' && typeof q.question === 'string' && q.question.trim())
    .slice(0, 5)
    .map((q) => ({
      question: truncate(q.question.trim(), 500),
      header: truncate(String(q.header || '').trim(), 24),
      multiSelect: !!q.multiSelect,
      options: (Array.isArray(q.options) ? q.options : [])
        .map((o) => (typeof o === 'string' ? { label: o } : o))
        .filter((o) => o && typeof o.label === 'string' && o.label.trim())
        .slice(0, 6)
        .map((o) => ({ label: truncate(o.label.trim(), 120), description: truncate(String(o.description || '').trim(), 300) })),
    }));
  return qs.length ? qs : null;
}
// 仕様の確認をしているあいだか（checking: 最初の判断の前 / pending: 足りないと言われて答えを待っている）
function inSpecCheck(c) {
  return !!c && (c.specState === 'checking' || c.specState === 'pending');
}
const RESUME_PROMPT ='前回の作業は、アプリの終了で途中で中断されました。worktree の今の状態（git status / git diff など）を確かめて、中断したところから作業を続けてください。';
const CHAT_RESUME_PROMPT = '前回の返事は、アプリの終了で途中で中断されました。中断したところから続けてください。';
// 優先度の高いタスクに席を譲って一時停止したタスクを、席が空いて再開するとき
const YIELD_RESUME_PROMPT = '優先度の高いタスクに席を譲るため、作業を一時停止していました。worktree の今の状態（git status / git diff など）を確かめて、止まったところから作業を続けてください。';
const FOLDER_YIELD_RESUME_PROMPT = '優先度の高いタスクに席を譲るため、作業を一時停止していました。フォルダの今の状態を確かめて、止まったところから作業を続けてください。';
const FOLDER_RESUME_PROMPT = '前回の作業は、アプリの終了で途中で中断されました。フォルダの今の状態を確かめて、中断したところから作業を続けてください。';

// モデルを選んだ理由（画面に出す）
function autoModelReason(kind, pick) {
  const k = tr(ModelRouting.KIND_LABEL[kind] || kind);
  const to = tr(ModelRouting.TIER_LABEL[pick.tier]);
  if (!pick.from) return tr('{kind}なので「{tier}」モデルにしました', { kind: k, tier: to });
  return tr('{kind}を「{from}」モデルでやると、最近 {n} 件中 {bad} 件が差し戻されたので、「{tier}」モデルにしました', { kind: k, from: tr(ModelRouting.TIER_LABEL[pick.from.tier]), n: pick.from.n, bad: pick.from.bad, tier: to });
}

// タスクに紐づかない会話（チャット）か。worktree もブランチも作らず、リポジトリのフォルダでそのまま話す
function isChat(c) {
  return !!c && c.kind === 'chat';
}

// git で管理していないフォルダ（動画づくりなど）のタスクか。worktree・ブランチ・コミット・マージは使わず、フォルダの中でそのまま動かす
function isNoGit(c) {
  return !!c && !!c.noGit;
}

// 作業の場所がもうあるか（git なら worktree、git でないフォルダなら一度動かしたことがある）
function hasWorkplace(c) {
  return !!(c && (c.worktreePath || isChat(c) || (isNoGit(c) && c.startedAt)));
}

// Claude 以外で、実行中に送った btw を「終わったあとの追加指示」待ちにしているか
function hasFollowBtw(c) {
  return !!(c && c.btw && c.btw.some((m) => m.state === 'follow'));
}

function truncate(s, n) {
  s = String(s ?? '');
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

// Claude Code のセッション ID（UUID など）か。claude の --resume にそのまま渡すので、
// 「-」で始まる値（オプションとして解釈される）や記号を含む値は受け付けない
function isSessionId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id);
}
function assertSessionId(id) {
  if (!isSessionId(id)) throw new Error(tr('会話（セッション）の ID が正しくありません'));
  return id;
}

// Windows で .cmd / .bat をシェル（cmd.exe）経由で起動するときの引数のクオート。
// cmd.exe では " の中でも % の展開が効き、\" ではクオートを抜けられてしまうので、そうした文字を含む引数は拒否する
function quoteForCmd(a) {
  const s = String(a);
  if (/["%!\r\n\0]/.test(s)) throw new Error(tr('この値はコマンドの引数に使えません: {truncate}', { truncate: truncate(s, 60) }));
  return /[\s&|<>^()]/.test(s) || !s ? `"${s}"` : s;
}

function slugify(s) {
  const slug = String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
  return slug || 'task';
}

function summarizeInput(input) {
  if (!input || typeof input !== 'object') return '';
  if (Array.isArray(input.questions)) return truncate(input.questions.map((q) => q && q.question).filter(Boolean).join(' / '), 300);
  const v = input.command ?? input.file_path ?? input.notebook_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? input.description;
  return truncate(typeof v === 'string' ? v : JSON.stringify(input), 300);
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((c) => c && c.type !== 'image').map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
  return '';
}

// ツールの結果に入っている画像（スクリーンショットなど）を、表示できる形で取り出す
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // base64 の長さで見る。これより大きい画像は保存しない
const MAX_IMAGES_PER_CARD = 30; // board.json が大きくなりすぎないよう、古い画像から消す
function toolResultImages(content) {
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const c of content) {
    if (!c || c.type !== 'image') continue;
    const src = c.source || {};
    const mediaType = String(src.media_type || '').toLowerCase();
    const data = typeof src.data === 'string' ? src.data.replace(/\s+/g, '') : '';
    if (src.type !== 'base64' || !IMAGE_TYPES.has(mediaType) || !data || !/^[A-Za-z0-9+/]+=*$/.test(data)) out.push({ omitted: tr('表示できない形式の画像です') });
    else if (data.length > MAX_IMAGE_BYTES) out.push({ omitted: tr('大きすぎるので保存しませんでした') });
    else out.push({ mediaType, data });
  }
  return out;
}

// カードのログに残す画像を MAX_IMAGES_PER_CARD 枚までにする（古いものは「消しました」に置きかえる）
function pruneImages(logs) {
  let kept = 0;
  for (let i = logs.length - 1; i >= 0; i--) {
    const ims = logs[i].images;
    if (!ims) continue;
    for (let j = ims.length - 1; j >= 0; j--) {
      if (!ims[j].data) continue;
      if (kept < MAX_IMAGES_PER_CARD) kept++;
      else ims[j] = { omitted: tr('古い画像なので消しました') };
    }
  }
}

function notFoundMessage(cmd, agent = 'claude') {
  const name = providers.AGENTS[agent] ? providers.AGENTS[agent].defaultCmd : 'claude';
  return tr('{name} コマンドが見つかりません（{cmd}）。{label} をインストールするか、設定で {name} のパスを指定してください。', { name, cmd, label: agentLabel(agent) });
}

// カードを動かすエージェント（古いカードは Claude Code）
function agentOf(c) {
  return (c && providers.isAgent(c.agent) && c.agent) || 'claude';
}

// タスク・会話を作るときに選んだモデル名を確かめる（空なら設定の既定を使う）。
// Windows ではシェル経由で CLI を動かすので、モデル名に使わない文字は受け付けない
function cleanModel(model) {
  const m = String(model || '').trim();
  if (!m) return '';
  if (m.length > 100 || !/^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]*$/.test(m)) throw new Error(tr('モデル名に使えない文字が入っています: {m}', { m }));
  return m;
}

// カードを動かすモデル（カードで選んでいなければ、設定のエージェントごとの既定）
function modelOf(c, settings) {
  return (c && c.model) || providers.agentModel(settings, agentOf(c));
}

// 指示にスキルを付ける。
// Claude Code は、Claude Code の置き場所（.claude/skills・~/.claude/skills・プラグイン）にあるスキルなら「/スキル名」で呼べる。
// ほかのエージェント（と、Claude Code の置き場所にないスキル）には、SKILL.md の場所を伝えて、読んで手順に従ってもらう。
// info: listSkills で見つけたそのスキル（{ path, rel?, native }）。見つからなければ、置きそうな場所を並べて伝える
function promptWithSkill(agent, skill, prompt, info) {
  if (!skill) return prompt;
  if ((agent || 'claude') === 'claude' && (!info || info.native === 'claude')) return withSkill(skill, prompt);
  const name = String(skill).replace(/^\//, '');
  const where = info
    ? `\`${info.rel || info.path}\``
    : (() => {
        const base = name.split(':').pop();
        const dirs = require('./skills').skillDirsOf(agent);
        return [...dirs.project, ...dirs.user].map((d) => `\`${d}/${base}/SKILL.md\``).join(' か ');
      })();
  return `（スキル「${name}」を使ってください。始める前に ${where} を読み、そこに書かれた手順に従って進めてください）\n\n${prompt}`;
}

// ---------- Pipeline（フローチャートの工程ごとに、別のエージェントへ引き継ぐ） ----------
// c.relay = {
//   flow,      設定のフローチャート（タスクを作ったときのもの）
//   steps,     工程のノード（{ id, agent, label, instruction }。番号「工程N」の順）
//   index,     今の工程（steps の番号）
//   history,   終わった工程の記録（{ index, run, agent, report, result?, branch?, ... }）
//   counts,    ループ（前のノードへ戻る線）を通った回数（線の ID ごと）
//   waiting?,  並列の枝が終わるのを待っている: { node, join, children, merged }
//   branchOf?, 並列の枝のタスク: { parent, node, join, index, label, histStart }
//   atJoin?,   枝のタスクが合流まで来た
// }

// 担当の呼び名（カスタムエージェントなら「名前（CLI）」）
// 追加の指示でエージェント（CLI）を替えたときの引き継ぎ文。前の会話は新しいエージェントに引き継げないので、要点だけを短く渡す
// （変更の中身は貼らずに git のコマンドで示し、やりとりは新しい方から上限まで）
const SWITCH_HISTORY_LIMIT = 6000;
function buildSwitchHandoff(c, from) {
  const chat = isChat(c);
  const to = whoLabel(agentOf(c), c.persona);
  const lines = [
    '## 引き継ぎ',
    `この${chat ? '会話' : 'タスク'}は、ここまで ${from} が${chat ? '答えていました' : '作業していました'}。ここからは、あなた（${to}）が引き継ぎます。前のエージェントとの会話の中身は引き継がれないので、下のまとめを読んでから、最後の「追加の指示」を進めてください。`,
  ];
  if (!chat && c.prompt) lines.push('', '## タスクの指示', truncate(String(c.prompt).trim(), 4000));
  const hist = Checkpoints.handoffText(c.logs, { max: SWITCH_HISTORY_LIMIT });
  if (hist) lines.push('', hist.trim());
  const todos = c.todos && Array.isArray(c.todos.items) ? c.todos.items : [];
  if (todos.length) {
    const mark = { completed: '[x]', in_progress: '[~]' };
    lines.push('', `## 前のエージェントの TODO（[x] 完了・[~] 作業中・[ ] まだ）`, ...todos.map((t) => `- ${mark[t.status] || '[ ]'} ${t.text}`));
  }
  if (!chat && !isNoGit(c) && c.worktreePath) {
    const base = c.baseBranch || 'ベース';
    lines.push('', '## 作業の場所', `このフォルダ（git worktree・ブランチ ${c.branch || ''}・ベース ${base}）です。ここまでの変更は、\`git log ${base}..HEAD\`・\`git diff ${base}...HEAD\`・\`git status\` で確かめてください（必要なところだけ読めば足ります）。`);
  } else if (!chat && isNoGit(c)) {
    lines.push('', '## 作業の場所', 'このフォルダ（git では管理していません）です。ここまでの変更は、フォルダにそのまま残っています。');
  }
  lines.push('', '---', '', '## 追加の指示', '');
  return lines.join('\n');
}

function whoLabel(agent, persona) {
  return persona && persona.name ? `${persona.name}（${agentLabel(agent)}）` : agentLabel(agent);
}
function whoShort(agent, persona) {
  return persona && persona.name ? persona.name : agentShort(agent);
}

// 工程のノードを、カードに持たせる形にする
// カスタムエージェントを選んだ工程は、そのエージェントの CLI・モデル・プロフィールを写す（customAgents にないときは missing を付ける）
function relayStepsOf(flow, customAgents = []) {
  return FlowModel.orderSteps(flow).map((n) => {
    const st = { id: n.id, agent: n.agent, label: n.label, instruction: n.instruction || '' };
    if (n.model) st.model = n.model;
    if (n.custom) {
      const ca = providers.findCustomAgent(customAgents, n.custom);
      if (ca) {
        st.agent = ca.agent;
        if (ca.model) st.model = ca.model;
        else delete st.model;
        st.persona = providers.personaOf(ca);
      } else st.missing = n.custom;
    }
    return st;
  });
}
function relayStepIndex(c, nodeId) {
  return c.relay.steps.findIndex((st) => st.id === nodeId);
}

// 前のバージョンのPipelineのカード（工程のリストと分岐の行き先）を、フローの形にする
function migrateRelayCard(c) {
  const r = c && c.relay;
  if (!r || r.flow || !Array.isArray(r.steps)) return;
  r.flow = FlowModel.flowFromSteps(providers.cleanRelaySteps(r.steps));
  r.steps = r.steps.map((st, i) => ({ id: `s${i + 1}`, agent: st.agent, label: st.label, instruction: st.instruction || '' }));
  r.counts = {};
  if (r.lastVerdict) r.lastResult = r.lastVerdict;
  delete r.lastVerdict;
  delete r.loops;
  for (const h of r.history || []) if (h.verdict && !h.result) h.result = h.verdict;
}

// 工程 i を何回目に実行するか（ループで戻ってきたら 2回目以降）
function relayRunNo(c, i) {
  return (c.relay.history || []).filter((h) => h.index === i && !h.branch).length + 1;
}

function relayHeader(c, i) {
  const st = c.relay.steps[i];
  const n = relayRunNo(c, i);
  const b = c.relay.branchOf;
  return `あなたは、複数のエージェントで作業を引き継ぐ「Pipeline」の、工程 ${i + 1}/${c.relay.steps.length}「${st.label}」${n > 1 ? `（${n}回目）` : ''}の担当です。${b ? `（並列の枝 ${b.index + 1}。ほかの枝は別の worktree で同時に動いていて、すべての枝が終わったらマージします）` : ''}`;
}

// 線の行き先の説明
function relayTargetText(c, edge) {
  const flow = c.relay.flow;
  const n = edge && FlowModel.nodeOf(flow, edge.to);
  if (!n || n.type === 'end') return 'Pipelineを終えてレビューに回します';
  if (n.type === 'step') {
    const j = relayStepIndex(c, n.id);
    const back = FlowModel.backEdges(flow).has(edge.id);
    const st = c.relay.steps[j] || n;
    return `工程${j + 1}「${n.label}」（${whoLabel(st.agent, st.persona)}）${back ? 'に戻ってやり直します' : 'へ進みます'}`;
  }
  if (n.type === 'parallel') {
    const names = FlowModel.outEdges(flow, n.id).map((e) => `「${(FlowModel.nodeOf(flow, e.to) || {}).label || ''}」`).join('・');
    return `並列「${n.label}」で ${names} を同時に進めます`;
  }
  if (n.type === 'join') return `合流「${n.label}」で、ほかの枝が終わるのを待ちます`;
  return `${FlowModel.TYPE_LABEL[n.type]}「${FlowModel.labelOf(n)}」へ進みます`;
}

// ログに出す行き先。エージェントへの指示（relayJudgeNote）は relayTargetText の日本語のまま
function relayTargetLog(c, edge) {
  const flow = c.relay.flow;
  const n = edge && FlowModel.nodeOf(flow, edge.to);
  if (!n || n.type === 'end') return tr('Pipelineを終えてレビューに回します');
  if (n.type === 'step') {
    const j = relayStepIndex(c, n.id);
    const back = FlowModel.backEdges(flow).has(edge.id);
    const st = c.relay.steps[j] || n;
    const who = whoLabel(st.agent, st.persona);
    return back
      ? tr('工程{n}「{label}」（{who}）に戻ってやり直します', { n: j + 1, label: n.label, who })
      : tr('工程{n}「{label}」（{who}）へ進みます', { n: j + 1, label: n.label, who });
  }
  if (n.type === 'parallel') {
    const names = Subtasks.joinQuoted(FlowModel.outEdges(flow, n.id).map((e) => (FlowModel.nodeOf(flow, e.to) || {}).label || ''));
    return tr('並列「{label}」で {names} を同時に進めます', { label: n.label, names });
  }
  if (n.type === 'join') return tr('合流「{label}」で、ほかの枝が終わるのを待ちます', { label: n.label });
  const typeKey = FlowModel.TYPE_LABEL[n.type];
  return tr('{type}「{label}」へ進みます', { type: typeKey ? tr(typeKey) : n.type, label: FlowModel.shownLabel(n) });
}

// すぐあとが分岐の工程に付ける、判定の値の書き方の説明
function relayJudgeNote(c, i) {
  const st = c.relay.steps[i];
  const j = FlowModel.judgeOf(c.relay.flow, st.id);
  if (!j) return '';
  const lines = ['', '## 判定（必ず書いてください）', `この工程のあと、分岐「${j.node.label}」で行き先を分けます。${j.node.question ? `判定すること: ${j.node.question}` : ''}`.trim()];
  lines.push('返事の最後の行に、次のどれか1つだけを、この形のまま書いてください。');
  for (const o of j.options) lines.push(`- \`[[RESULT:${o.value}]]\`${o.when ? `: ${o.when}` : ''} → ${relayTargetText(c, o.edge)}`);
  if (j.elseEdge && !j.elseEdge.value) lines.push(`- どれにも当てはまらないとき（書かなかったときも）→ ${relayTargetText(c, j.elseEdge)}`);
  else if (j.elseEdge) lines.push(`（どれも書かなかったときは \`[[RESULT:${j.elseEdge.value}]]\` と同じに扱います）`);
  lines.push('やり直しや別の工程に回すときは、何をしてほしいかを報告に具体的に書いてください（次の工程に渡します）。');
  return lines.join('\n');
}

/**
 * 工程が終わったあと、次にどこへ進むかを決める（FlowModel.route に、返事の判定の値を渡す）
 * @returns {ReturnType<typeof FlowModel.route> & { result: string|null, judge: object|null, missing: boolean }}
 */
function relayPlan(c) {
  const r = c.relay;
  const st = r.steps[r.index];
  const judge = FlowModel.judgeOf(r.flow, st.id);
  const result = judge ? FlowModel.resultValue(c.lastText) : null;
  const plan = FlowModel.route(r.flow, st.id, { result, counts: r.counts });
  return { ...plan, result, judge, missing: !!judge && result === null };
}

// 最初の工程の指示（タスクの指示 + 担当の説明）
function buildRelayFirstPrompt(c, prompt) {
  const r = c.relay;
  const st = r.steps[r.index];
  const next = r.steps.filter((_, j) => j !== r.index).map((x) => `「${x.label}」（${whoLabel(x.agent, x.persona)}）`).join('・');
  return [prompt, '', '---', relayHeader(c, r.index), next ? `このあと、フローに沿って ${next} の工程があります。` : '', st.instruction ? `\n## あなたの担当\n${st.instruction}` : '', relayJudgeNote(c, r.index)]
    .filter((x) => x !== '')
    .join('\n');
}

// 2つ目以降の工程の指示（元の指示・これまでの工程の報告・担当の説明）
// opts.requireTodos: プロジェクトの設定「必ず TODO リストを作ってもらう」
function buildRelayStepPrompt(c, i, opts) {
  const st = c.relay.steps[i];
  const persona = providers.personaNote(st.persona);
  const lines = [relayHeader(c, i), '', ...(persona ? [persona, ''] : []), '## タスクの指示', truncate(c.prompt, 6000), ''];
  const att = attachments.attachmentNote(c.attachments, { toAgentPath: wsl.parseWslPath(c.repoPath || '') ? (p) => wsl.toLinux(p) : undefined });
  if (att) lines.push(att, '');
  lines.push('## これまでの工程');
  // ループで長くなりすぎないよう、新しい方から 10 件まで
  const hist = c.relay.history || [];
  if (hist.length > 10) lines.push(`（前の ${hist.length - 10} 件の報告は省きました）`, '');
  for (const h of hist.slice(-10)) {
    const s = c.relay.steps[h.index] || {};
    const v = h.result === 'fail' ? '・差し戻し' : h.result === 'pass' ? '・合格' : h.result ? `・判定 ${h.result}` : '';
    const n = h.run > 1 ? `・${h.run}回目` : '';
    const b = h.branch ? `・並列の枝 ${h.branch}` : '';
    lines.push(`### 工程${h.index + 1}「${s.label || ''}」（${whoLabel(h.agent, h.persona)}${n}${b}${v}）の報告`, truncate(String(h.report || '（報告なし）').trim(), 3000), '');
  }
  lines.push(
    '## 作業の場所',
    isNoGit(c)
      ? 'このフォルダ（git では管理していません）で作業してください。前の工程の変更は、このフォルダにそのまま残っています。'
      : `このフォルダ（git worktree・ブランチ ${c.branch || ''}・ベース ${c.baseBranch || ''}）で作業してください。前の工程の変更はコミット済みです（git log ${c.baseBranch || 'ベース'}..HEAD や git diff ${c.baseBranch || 'ベース'}...HEAD で確かめられます）。`,
    '',
    '## あなたの担当',
    st.instruction || `工程「${st.label}」を進めてください。`,
  );
  const note = relayJudgeNote(c, i);
  if (note) lines.push(note);
  return withProgressNote(lines.join('\n'), !!(opts && opts.requireTodos));
}

// 競争: 候補を比べてもらう会話の最初の指示
function buildComparePrompt(title, list) {
  const lines = [`同じタスク「${title}」を、複数のエージェントがそれぞれ別のブランチで解きました。どの案がよいか比べてください。`, ''];
  lines.push('## タスクの指示', truncate(list[0].prompt, 4000), '', '## 候補');
  for (const c of list) {
    lines.push(`### ${whoLabel(agentOf(c), c.persona)}（カード ${c.id}）`);
    if (c.branch) lines.push(`- ブランチ: ${c.branch}（ベース ${c.baseBranch}。git diff ${c.baseBranch}...${c.branch} で変更を見られます）`);
    else lines.push('- まだブランチがありません');
    lines.push(`- 状態: ${c.status}${c.error ? `（${truncate(c.error, 200)}）` : ''}`);
    if (c.lastText) lines.push(`- 最後の報告: ${truncate(String(c.lastText).replace(/\s+/g, ' '), 600)}`);
    lines.push('');
  }
  lines.push(
    '---',
    '',
    '- それぞれの変更を git diff で読み、正しさ・分かりやすさ・テスト・変更の小ささの観点で比べてください（必要ならテストを実行してかまいません）',
    '- ファイルは変更しないでください',
    '- 最後に、どの案を採用するのがよいか、そのまま採用してよいか（直したほうがよい点があるか）を短くまとめてください',
  );
  return lines.join('\n');
}

// スキル名を整える（先頭の / は取る。空なら null）
function cleanSkill(s) {
  const v = String(s || '').trim().replace(/^\//, '');
  return v || null;
}

// エージェントの最後の返事が、ユーザーへの質問で終わっているか
function endsWithQuestion(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  const lines = t.split(/\n+/).filter((l) => l.trim());
  // 「どちらにしますか？」のあとに選択肢の箇条書きが続く形もあるので、箇条書きは飛ばして見る
  let i = lines.length - 1;
  while (i > 0 && /^\s*([-*•・]|\d+[.)．]|[A-Za-z][.)])\s+/.test(lines[i])) i--;
  return /[?？]\s*[)）」』*_`]*\s*$/.test(lines[i] || '');
}

function splitList(s) {
  return String(s || '')
    .split(/[\n,]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

// 設定の「ブランチの命名規則」（自然言語）から、エージェントにブランチ名を考えてもらうときの指示
function buildBranchNamePrompt(rule, c) {
  const lines = [
    'git のブランチ名を1つだけ考えてください。次の「命名規則」に従ってください。',
    '',
    '## 命名規則',
    String(rule).trim(),
    '',
    '## タスク',
    `- タイトル: ${c.issue ? c.issue.title : agentTitle(c)}`,
  ];
  if (c.issue) lines.push(`- Issue 番号: ${IssueRef.keyOf(c.issue).replace(/^#/, '')}`);
  lines.push(`- タスク ID: ${c.id}`, `- 指示（抜粋）: ${truncate(String(c.prompt || '').replace(/\s+/g, ' '), 400)}`);
  lines.push(
    '',
    '## 出力のルール',
    '- ブランチ名だけを1行で出力してください（説明・引用符・コードブロックは付けない）',
    '- 使える文字は英小文字・数字・「-」「_」「/」「.」だけにしてください。日本語のタイトルは短い英語にしてください',
    '- 命名規則に書かれていないことは、短く分かりやすい名前にしてください',
  );
  return lines.join('\n');
}

// エージェントの返事からブランチ名を取り出して、使えない文字を落とす
function cleanBranchName(text) {
  const line = String(text || '')
    .split('\n')
    .map((l) => l.trim().replace(/^`+|`+$/g, '').replace(/^["'「]+|["'」]+$/g, '').trim())
    .filter((l) => l && !l.startsWith('```'))
    .pop();
  if (!line) return '';
  return line
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._/-]+/g, '')
    .replace(/\/{2,}/g, '/')
    .replace(/-{2,}/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/\/[-.]+/g, '/')
    .replace(/^[-./]+|[-./]+$/g, '')
    .replace(/\.lock$/, '')
    .slice(0, 100);
}

// 「あなたの指示」のログに付けるもの（スキル・添付ファイル）
// チャットの「!」で動かすコマンド（Claude Code のターミナルの「!」と同じ。エージェントには送らず、その場で動かす）
const SHELL_TIMEOUT_MS = 10 * 60 * 1000; // ブラウザでのログイン（aws login など）を待てるくらい
const SHELL_FLUSH_MS = 500; // 出力をまとめてログに足す間隔
const SHELL_MAX_CHUNKS = 200; // 1つのコマンドでログに足す出力の数（これより多いときは、最後にまとめて足す）
const SHELL_MAX_OUTPUT = 100000; // 1つのコマンドでログに残す出力の長さ（文字数）
const SHELL_NOTE_OUTPUT = 4000; // 次の指示でエージェントに伝える出力の長さ（最後の分）
const SHELL_MAX_NOTES = 5;

// 「! aws login」のような指示なら、動かすコマンド（「!」だけなら ''）。コマンドでなければ null
function shellCommandOf(message) {
  const m = /^[!！]([\s\S]*)$/.exec(String(message || '').trim());
  return m ? m[1].trim() : null;
}

// 「!」で動かしたコマンドの結果を、次の指示の頭に付けてエージェントに伝える（Claude Code の「!」と同じに、会話の流れが分かるように）
function shellNotesText(notes) {
  const parts = notes.map((n) => {
    const out = n.output ? `\n\`\`\`\n${n.output}\n\`\`\`` : '\n（出力はありません）';
    return `$ ${n.command}\n（${n.status}）${out}`;
  });
  return `（参考: ユーザーがチャットの「!」で、次のコマンドを自分で実行しました）\n\n${parts.join('\n\n')}\n\n---\n\n`;
}

function shellStatusText(r) {
  if (r.error) return `実行できませんでした: ${r.error}`;
  if (r.timedOut) return '時間がかかりすぎたので止めました';
  if (r.stopped) return '止めました';
  if (r.code === null || r.code === undefined) return `シグナル ${r.signal || '?'} で終わりました`;
  return `終了コード ${r.code}`;
}

function userLogExtra(skill, atts, parsed) {
  const extra = { ...(skill ? { skill } : {}), ...(attachments.logExtra(atts, parsed) || {}) };
  return Object.keys(extra).length ? extra : undefined;
}

const TEARDOWN_TIMEOUT_MS = 5 * 60 * 1000; // 片付けが止まらなくても、マージや破棄を待たせ続けない

function scriptPassed(run) {
  return run.code === 0 && !run.stopped && !run.timedOut;
}

function scriptFailReason(run) {
  if (run.stopped) return tr('止めました');
  if (run.timedOut) return tr('時間切れ');
  if (run.error) return run.error;
  return run.code === null ? tr('シグナル {signal}', { signal: run.signal || '?' }) : tr('終了コード {code}', { code: run.code });
}

// JSON-RPC で動かしている CLI は、ターンが終わっても動き続ける。stdin を閉じて、残っていれば止める
function closeRpcChild(child) {
  try {
    child.stdin.end();
  } catch {
    /* もう閉じている */
  }
  setTimeout(() => child.exitCode === null && child.signalCode === null && killTree(child), 1500).unref();
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (child.viaWsl) {
    try {
      child.stdin.end();
    } catch {
      /* もう閉じている */
    }
  }
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
  } else {
    child.kill('SIGTERM');
    setTimeout(() => child.exitCode === null && child.kill('SIGKILL'), 5000).unref();
  }
}

class AgentManager extends EventEmitter {
  /**
   * @param {import('./store').Store} store
   * @param {{ mcpScript: string, mcpDir: string, nodeBin: string }} opts
   */
  constructor(store, opts) {
    super();
    this.store = store;
    this.opts = opts;
    this.trackers = (opts && opts.trackers) || new trackers.Trackers({ store });
    this.executions = new Map();
    this.procs = new Map(); // cardId -> child process
    this.humanMarks = new Map(); // cardId -> worktree の中身を記録している途中の Promise（human-edits.js）
    this.scriptRuns = new Map(); // cardId -> 最後に動かしたスクリプト（セットアップ・片付け・実行）
    this.shellRuns = new Map(); // cardId -> チャットの「!」で動かしているコマンド
    this.pending = new Map(); // permission request id -> { cardId, toolName, input, resolve }
    this.rewinding = new Set(); // 戻しているカード。そのあいだ send / merge / PR / 移動 / 破棄は受け付けない
    this.permission = null; // { port, token }
    // 指示に添付したファイルの置き場所（作業フォルダの外）
    this.attachRoot = (opts && opts.attachDir) || path.join(os.tmpdir(), 'worktree-kanban-attachments');
    for (const c of this.store.cards) migrateRelayCard(c);
    // 「!」のコマンドの途中でアプリを終えた: 終わったことにする（画面で「実行中」のまま残さない）
    for (const c of this.store.cards) {
      if (!c.shellRunning) continue;
      delete c.shellRunning;
      this.log(c, 'shell_end', '', { interrupted: true });
    }
    this.recoverInterrupted();
    // タスクの時間の目安（動いた時間の合計）を超えたら知らせる
    // あとでに置いたタスクも、同じ間隔で時刻を確かめて列に戻す
    this.budgetTimer = setInterval(() => {
      this.checkBudgetTimes();
      this.wakeLater();
    }, BUDGET_CHECK_MS);
    if (this.budgetTimer.unref) this.budgetTimer.unref();
    // タスクに合わせてモデルを選ぶ: 設定で定期チェックがオンなら、エージェントごとのモデルの段階を判定し直す
    this.tierTimer = setInterval(() => this.checkModelTiers().catch(() => {}), MODEL_TIER_CHECK_MS);
    if (this.tierTimer.unref) this.tierTimer.unref();
    // 前回の終了で止まっていたサブタスクの続き（終わっていたサブタスクのマージなど）
    setImmediate(() => {
      for (const c of this.store.cards) if (c.subtasks && c.subtasks.phase === 'run') this.advanceSubtasks(c.id);
      // アプリを閉じているあいだに時刻が来ていた「あとで」を戻す
      this.wakeLater();
      // 前回の終了で止まっていたマージキューの続き
      if (!(opts && opts.noMergeQueueResume)) this.resumeMergeQueues().catch(() => {});
    });
  }

  setPermissionEndpoint(port, token) {
    this.permission = { port, token };
  }

  // 前回アプリを終了したとき（落ちたときも含む）に動いていた・待っていたカードを整理し、
  // あとから「再開」できるように中断の情報を残す
  recoverInterrupted() {
    const now = Date.now();
    for (const c of this.store.cards) {
      c.permissions = [];
      c.questions = [];
      c.bgWaiting = false;
      c.bgTasks = [];
      // 席を譲る途中・譲って待っていたところで終わった: 下で「中断」として扱う
      delete c.yielding;
      delete c.paused;
      delete c.startNow;
      if (c.conflict) c.conflict.resolving = false;
      // 完了したタスクについての会話が途中だった: タスクは「完了」のまま（もう一度送れば続きを話せる）
      if (c.afterDone && (c.status === 'queued' || c.status === 'running')) {
        if (c.status === 'running' && c.sessionId) c.afterDoneSession = c.sessionId;
        c.afterDone = false;
        c.status = 'done';
        c.error = tr('前回の返事は、アプリの終了で途中で中断されました。もう一度送ってください');
      }
      if (c.status === 'queued' || (c.status === 'running' && c.pendingPrompt)) {
        // まだ claude に渡していない指示なので、そのまま渡し直せばよい
        c.interrupted = { at: now, kind: 'queued', prompt: c.pendingPrompt || this.firstPrompt(c), attachments: (c.pendingPrompt ? c.pendingAttachments : c.attachments) || undefined };
        c.status = hasWorkplace(c) ? 'review' : 'todo';
        c.error = null;
      }
      if (c.status === 'running') {
        // 会話が始まっていれば同じ会話の続きから、始まる前なら同じ指示をもう一度渡す
        const resumePrompt = isChat(c) ? CHAT_RESUME_PROMPT : isNoGit(c) ? FOLDER_RESUME_PROMPT : RESUME_PROMPT;
        c.interrupted = { at: now, kind: 'running', prompt: c.sessionId ? resumePrompt : c.lastPromptSent || this.firstPrompt(c), attachments: c.sessionId ? undefined : (c.lastPromptSent ? c.lastAttachmentsSent : c.attachments) || undefined };
        c.status = 'failed';
        c.error = quitInterruptMessage();
        // 実行の途中で落ちた: エージェントがどこまで変えたか分からないので、人の直しとして伝えない
        c.humanBase = null;
      }
      c.pendingPrompt = null;
      c.pendingAttachments = null;
      // 完了まで自動: テスト・レビュー・PR を作る途中で終わったら、止めて人に渡す（「自動を再開」で続きから）。
      // マージの途中なら、CI の見張りからもう一度マージする
      const ap = c.autopilot;
      if (ap && ['test', 'review', 'pr'].includes(ap.stage)) Object.assign(ap, { stage: 'stopped', reason: tr('アプリの終了で、自動で進める途中で止まりました'), at: now });
      if (ap && ap.stage === 'merging') ap.stage = 'ci';
    }
    this.store.save();
  }

  // 中断されたタスク
  interruptedCards(repoPath) {
    return this.store.cards.filter((c) => c.interrupted && (!repoPath || c.repoPath === repoPath));
  }

  // 中断されたタスクを、中断したところから再開する
  resume(id) {
    const c = this.must(id);
    const it = c.interrupted;
    if (!it) throw new Error(tr('このタスクは中断されていません'));
    this.assertNotMergeQueueBusy(c);
    if (c.status === 'running' || c.status === 'queued') throw new Error(tr('このタスクはもう動いています'));
    if (it.kind === 'running') this.log(c, 'user', [RESUME_PROMPT, CHAT_RESUME_PROMPT, FOLDER_RESUME_PROMPT].includes(it.prompt) ? tr('（中断したところから再開）') : it.prompt);
    else this.log(c, 'system',tr('中断されていた指示で再開します'));
    this.enqueue(c, it.prompt, it.attachments);
  }

  resumeAll(repoPath) {
    const list = this.interruptedCards(repoPath).filter((c) => c.status !== 'running' && c.status !== 'queued');
    for (const c of list) this.resume(c.id);
    return list.length;
  }

  // 中断の印だけ消す（再開しない）
  dismissInterrupted(id) {
    const c = this.must(id);
    c.interrupted = null;
    if (c.status === 'failed' && isQuitInterrupt(c.error)) c.status = 'review';
    if (isQuitInterrupt(c.error)) c.error = null;
    this.changed(c);
  }

  // 会話の返事を読んだ（開いた）ので「未読」を外す
  markSeen(id) {
    const c = this.must(id);
    if (!c.unread) return;
    c.unread = false;
    this.changed(c);
  }

  // 実行中・待機中のタスクの数（終了するときの確認用）
  activeCount() {
    const running = this.store.cards.filter((c) => c.status === 'running').length;
    const queued = this.store.cards.filter((c) => c.status === 'queued').length;
    return { running, queued };
  }

  /**
   * アプリを終了する前に呼ぶ。実行中の claude を止め、作業内容をブランチにコミットするまで待つ。
   * カードの状態は「実行中」「待機中」のまま保存するので、次の起動で recoverInterrupted が「中断」にする
   * @param {number} timeoutMs
   */
  async shutdown(timeoutMs = 10000) {
    this.shuttingDown = true;
    this.unwatchPullRequests();
    const containers = [...this.executions.values()].map((execution) => execution.stop());
    this.unwatchBaseSync();
    this.unwatchOverlaps();
    clearTimeout(this.overlapSoon);
    for (const t of (this.riskTimers || new Map()).values()) clearTimeout(t);
    clearInterval(this.budgetTimer);
    clearInterval(this.tierTimer);
    const runs = [...(this.runs || new Map()).values()];
    // スクリプトは別のプロセスグループで動くので、止めないとアプリの終了後も残る
    const scripts = [...this.scriptRuns.values()].filter((r) => r.running).map((r) => r.handle.stop());
    for (const [id, child] of this.procs) {
      const c = this.store.card(id);
      if (c) this.log(c, 'system',tr('アプリを終了するため中断しました。次に起動したときに「再開」できます'));
      this.denyAllPending(id, tr('アプリを終了します'));
      killTree(child);
    }
    const done = Promise.all([...runs.map((r) => r.done), ...scripts, ...containers]);
    await Promise.race([done, new Promise((r) => setTimeout(r, timeoutMs).unref())]);
    this.store.flush();
  }

  // ---------- 参照 ----------

  // ids: このタスクだけ（別ウィンドウで出している、ほかのリポジトリのタスク）
  publicCards(repoPath, { ids } = {}) {
    const only = ids ? new Set(ids) : null;
    return this.store.cards
      .filter((c) => (!repoPath || c.repoPath === repoPath) && (!only || only.has(c.id)))
      .map((c) => {
        // checkpoints と、戻すときに一時的に持つ元の指示は渡さない（指示文が入っている）。画面は rewind だけを見る
        const { logs, finalDiff, checkpoints, rewindPrompt, rewindHandoff, humanEditsHeld, ...rest } = c;
        // 答えを待っている途中でアプリを閉じた質問は、止まったことにする
        if (rest.diffQuestions && rest.diffQuestions.some((q) => q.state === 'running' && !this.asking?.has(q.id))) {
          rest.diffQuestions = rest.diffQuestions.map((q) => (q.state === 'running' && !this.asking?.has(q.id) ? { ...q, state: 'error', error: tr('アプリを閉じたので、途中で止まりました') } : q));
        }
        // 説明ツアーを作っている途中でアプリを閉じたものは、作っていないことにする
        if (rest.diffTour && rest.diffTour.state === 'running' && !this.touring?.has(c.id)) rest.diffTour = { ...rest.diffTour, state: 'error', error: tr('アプリを閉じたので、途中で止まりました') };
        const run = this.runs?.get(c.id);
        const rpcKind = run && !run.finished ? run.rpcKind ?? null : null;
        return { ...rest, rpcKind, rewind: Checkpoints.publicView(c, this.rewindContext(c)) };
      });
  }

  // 画面と rewind が同じ理由を使う
  rewindContext(c) {
    return {
      rewinding: this.rewinding.has(c.id),
      worktreeMissing: !!(c.worktreePath && !fs.existsSync(c.worktreePath)),
      parentMerged: this.branchParentMerged(c),
    };
  }

  // 並列の枝で、親がもうこの枝をマージした（または枝のカードが親から外れた）
  branchParentMerged(c) {
    const b = c && c.relay && c.relay.branchOf;
    if (!b) return false;
    const p = this.store.card(b.parent);
    if (!p || p.status === 'done' || (p.mergedInto && p.mergedInto.length) || p.mergedAt) return true;
    const w = p.relay && p.relay.waiting;
    if (!w || !(w.children || []).includes(c.id)) return true;
    return (w.merged || []).includes(c.id);
  }

  assertNotRewinding(c) {
    if (this.rewinding.has(c.id)) throw new Error(tr('戻しているところです'));
  }

  must(id) {
    const c = this.store.card(id);
    if (!c) throw new Error(tr('タスクが見つかりません'));
    return c;
  }

  logs(id) {
    return this.must(id).logs || [];
  }

  changed(card) {
    this.store.save();
    this.emit('changed', card ? card.id : null);
    if (card) {
      this.queueIssueSync(card);
      this.queueIssueComments(card);
      // レビュー待ちになったら危ないところを見つける・レビュー待ちでなくなったら消す
      if (this.riskTarget(card) ? !card.risk : !!card.risk) this.queueRisk(card);
    }
  }

  // ---------- Issue のステータス ----------

  // カードの状態に合う Issue のステータス（変えないときは null）
  issueStatusKey(c) {
    // 完了したタスクについて話しているだけのときは、Issue のステータスを変えない
    if (c.afterDone) return null;
    if (c.status === 'running' || c.status === 'queued') return 'inProgress';
    // サブタスクを動かしているあいだは、まだ作業中
    if (c.subtasks && c.subtasks.phase === 'run') return 'inProgress';
    // 仕様の確認中は、まだ開発を始めていないのでレビューにはしない（In progress のまま）
    if (c.status === 'review' && c.specState === 'pending') return null;
    // 計画の確認中・計画の段階でやめたときも、まだ実装していないのでレビューにはしない
    if (c.status === 'review' && c.planGate && (c.planGate.state === 'pending' || c.planGate.state === 'cancelled')) return null;
    if (c.status === 'review' || c.status === 'failed') return 'inReview';
    // PR を作って片付けただけのときは、まだ取り込まれていないので In review のまま（PR のマージを見つけたら Done にする）
    if (c.status === 'done') return (c.mergedInto && c.mergedInto.length) || c.prMergedAt || c.manualDone ? 'done' : 'inReview';
    return null;
  }

  // カードの Issue のサービス（登録されていなければ null）
  issueProvider(c) {
    return c.issue ? trackers.get(IssueRef.providerOf(c.issue)) : null;
  }

  // Issue から作ったカードの列が変わったら、サービスの Issue の状態を合わせる（裏で順番に動かす）。
  // サービスが setStatus を持たないときは何もしない
  queueIssueSync(c) {
    if (!c.issue || this.store.repoSettings(c.repoPath).issueStatusSync === false) return;
    const provider = this.issueProvider(c);
    if (!provider || typeof provider.setStatus !== 'function') return;
    const key = this.issueStatusKey(c);
    if (!key) return;
    c.issueSync = c.issueSync || {};
    if (c.issueSync.wanted === key) return;
    c.issueSync.wanted = key;
    this.queueIssueWork(c, () => this.runIssueSync(c, key));
  }

  // カードごとに、サービスへの書き込みを順番に動かす
  queueIssueWork(c, work) {
    this.issueSyncs = this.issueSyncs || new Map();
    const prev = this.issueSyncs.get(c.id) || Promise.resolve();
    const next = prev.then(work);
    this.issueSyncs.set(c.id, next);
    next.then(() => {
      if (this.issueSyncs.get(c.id) === next) this.issueSyncs.delete(c.id);
    });
  }

  // カードの状態を見て、まだ書いていない出来事を返す（書く文つき）。
  // 開始と完了は、競争なら同じ Issue の候補全体で1回だけ
  issueCommentEvents(c) {
    const seen = c.issueCommented || {};
    const peers = this.competitors(c.id);
    const sent = (event) => peers.some((x) => x.issueCommented && x.issueCommented[event]);
    const out = [];
    if (c.status === 'running' && !sent('started')) out.push({ event: 'started', value: true, body: c.branch ? tr('Worktree Kanban でタスクを開始しました（ブランチ: {branch}）', { branch: c.branch }) : tr('Worktree Kanban でタスクを開始しました') });
    if (c.prUrl && seen.pr !== c.prUrl) out.push({ event: 'pr', value: c.prUrl, body: this.prText(c, tr('PR を作成しました: {url}'), { url: c.prUrl }) });
    if (this.issueStatusKey(c) === 'done' && !sent('done')) out.push({ event: 'done', value: true, body: tr('Worktree Kanban のタスクが完了しました') });
    return out;
  }

  // タスクの開始・PR の作成・完了を Issue にコメントで書き戻す（commentEvents を持つサービスだけ）。
  // 切っているあいだの出来事も「書いた」ことにする（あとで入れたときに、古い出来事をまとめて書かない）
  queueIssueComments(c) {
    if (!c.issue || c.afterDone || !this.store.card(c.id)) return;
    const provider = this.issueProvider(c);
    if (!provider || !provider.commentEvents || typeof provider.addComment !== 'function') return;
    const events = this.issueCommentEvents(c);
    if (!events.length) return;
    c.issueCommented = c.issueCommented || {};
    const enabled = this.store.repoSettings(c.repoPath).issueComments !== false;
    for (const { event, value, body } of events) {
      c.issueCommented[event] = value;
      if (enabled) this.queueIssueWork(c, () => this.runIssueComment(c, body));
    }
    this.store.save(); // 再起動で同じコメントを二重に書かない
  }

  // コメントに失敗してもタスクは止めない。理由はカードのログに出す
  async runIssueComment(c, body) {
    if (!this.store.card(c.id)) return; // 破棄された
    const key = IssueRef.keyOf(c.issue);
    let kind = 'system';
    let text = tr('{key} にコメントしました: {body}', { key, body });
    try {
      await this.addIssueComment(c, body);
    } catch (err) {
      kind = 'error';
      text = tr('{key} にコメントできませんでした: {message}', { key, message: err.message });
    }
    if (!this.store.card(c.id)) return;
    this.log(c, kind, text);
    this.store.save();
    this.emit('changed', c.id);
  }

  async runIssueSync(c, key) {
    if (!this.store.card(c.id) || !c.issueSync || c.issueSync.wanted !== key) return; // 破棄された・もっと新しい状態がある
    const provider = this.issueProvider(c);
    const label = provider ? provider.statusLabel || provider.label : IssueRef.providerOf(c.issue);
    const issueKey = IssueRef.keyOf(c.issue);
    const where = (x) => (x.project ? tr('{label}「{project}」', { label, project: x.project }) : label);
    try {
      const r = await this.setIssueProjectStatus(c.repoPath, issueArg(c.issue), key);
      if (!this.store.card(c.id)) return;
      c.issueSync.synced = key;
      c.issueSync.error = null;
      for (const u of r.updated || []) this.log(c, 'system', u.from ? tr('{where}で {key} のステータスを {to} にしました（前は {from}）', { where: where(u), key: issueKey, to: u.to, from: u.from }) : tr('{where}で {key} のステータスを {to} にしました', { where: where(u), key: issueKey, to: u.to }));
      for (const s of r.skipped || []) {
        const msg = tr('{where}のステータスは変えませんでした: {reason}', { where: where(s), reason: s.reason });
        if (c.issueSync.lastSkip !== msg) this.log(c, 'system', msg);
        c.issueSync.lastSkip = msg;
      }
      if (r.projects === 0 && !c.issueSync.noProject) {
        c.issueSync.noProject = true;
        this.log(c, 'system', tr('{key} はどの {label} にも入っていないので、ステータスは変えませんでした', { key: issueKey, label }));
      }
    } catch (err) {
      if (!this.store.card(c.id)) return;
      // 同じエラーは何度も出さない
      if (c.issueSync.error !== err.message) this.log(c, 'error', tr('{label} のステータスを変えられませんでした: {message}', { label, message: err.message }));
      c.issueSync.error = err.message;
    }
    this.store.save();
    this.emit('changed', c.id);
  }

  // テストで差し替えられるようにメソッドにしておく。ref は issueArg の形
  setIssueProjectStatus(repoPath, ref, key) {
    const r = issueRef(ref);
    return this.trackers.call(IssueRef.providerOf(r), 'setStatus', { repoPath, ghPath: this.opts.ghPath }, r, key);
  }

  // Issue にコメントを書く。サービスが addComment を持たないときは何もしない
  async addIssueComment(c, body) {
    const provider = this.issueProvider(c);
    if (!provider || typeof provider.addComment !== 'function') return null;
    return this.trackers.call(provider.id, 'addComment', { repoPath: c.repoPath }, c.issue, body);
  }

  // 実行中の Issue の状態の更新が終わるまで待つ（テスト・終了時用）
  async flushIssueSync() {
    while (this.issueSyncs && this.issueSyncs.size) await Promise.all([...this.issueSyncs.values()]);
  }

  // エージェントの TODO リスト（進捗タブに出す）。いちばん新しいものだけを残す
  setTodos(card, items) {
    if (!Array.isArray(items)) return;
    card.todos = { items: items.slice(0, 50), at: Date.now(), agent: agentOf(card) };
  }

  log(card, kind, text, extra) {
    const entry = { t: Date.now(), kind, text, ...(extra || {}) };
    // 画面の進捗の見える化（ロボット）が、いまの作業（ツールを使っている・返事を書いている）を出すのに使う
    if (kind === 'tool') card.activity = { kind: 'tool', name: String(text || '').trim().split(/\s+/)[0].slice(0, 60), at: entry.t };
    else if (kind === 'text') card.activity = { kind: 'text', at: entry.t };
    card.logs = card.logs || [];
    card.logs.push(entry);
    if (card.logs.length > MAX_LOGS) card.logs.splice(0, card.logs.length - MAX_LOGS);
    if (entry.images && entry.images.some((im) => im.data)) pruneImages(card.logs);
    this.emit('log', card.id, entry);
  }

  // ---------- 通知（右上のベル） ----------

  /**
   * 通知を足す。右上の通知一覧に出し、'notification' イベントでデスクトップ通知にも使う
   * @param {object} c カード
   * @param {string} kind permission / question / awaiting / review / failed / done / skill / schedule
   */
  notify(c, kind, title, body, extra) {
    const n = {
      id: crypto.randomBytes(5).toString('hex'),
      t: Date.now(),
      repoPath: c.repoPath || '',
      cardId: c.id,
      cardTitle: c.title,
      kind,
      title,
      body: truncate(String(body || '').trim(), 600),
      read: false,
      ...(extra || {}),
    };
    this.store.addNotification(n);
    this.store.save();
    this.emit('notification', n, c);
    return n;
  }

  listNotifications(repoPath) {
    return this.store.notifications.filter((n) => !repoPath || n.repoPath === repoPath);
  }

  // 既読にする（ids を省くと、そのリポジトリの通知をすべて）
  readNotifications(repoPath, ids) {
    const set = Array.isArray(ids) ? new Set(ids) : null;
    for (const n of this.listNotifications(repoPath)) if (!set || set.has(n.id)) n.read = true;
    this.store.save();
    this.emit('changed', null);
  }

  // 通知を消す（ids を省くと、そのリポジトリの通知をすべて）
  clearNotifications(repoPath, ids) {
    const set = Array.isArray(ids) ? new Set(ids) : null;
    this.store.data.notifications = this.store.notifications.filter((n) => (repoPath && n.repoPath !== repoPath) || (set && !set.has(n.id)));
    this.store.save();
    this.emit('changed', null);
  }

  // 通知のボタン（「スキルを提案してもらう」など）を押したとき
  actNotification(id) {
    const n = this.store.notifications.find((x) => x.id === id);
    if (!n) throw new Error(tr('通知が見つかりません'));
    if (!n.action || n.actedAt) throw new Error(tr('この通知はもう対応済みです'));
    let result = null;
    if (n.action === 'suggestSkills') result = { cardId: this.suggestSkills(n.cardId).id };
    else throw new Error(tr('知らない操作です: {action}', { action: n.action }));
    n.actedAt = Date.now();
    n.read = true;
    this.store.save();
    this.emit('changed', n.cardId);
    return result;
  }

  // タスクが「完了」に入ったときに呼ぶ。完了の通知を出す。
  // 前に完了したタスクに似た作業があれば（同じような作業が続いていれば）、スキルにしませんか？の通知も出す
  completed(c) {
    const body = (c.mergedInto || []).length ? tr('{targets} に取り込みました', { targets: c.mergedInto.join(', ') }) : c.prUrl ? this.prText(c, tr('PR を作って片付けました: {url}'), { url: c.prUrl }) : tr('タスクを完了にしました');
    const n = this.notify(c, 'done', tr('完了: {title}', { title: c.title }), body);
    // 利用者のフック（src/hooks.js）。完了は通知の種類だけでは見分けにくいので、ここから直接知らせる
    this.emit('hook', 'done', c, { title: n.title, message: n.body });
    // マージしても、人の作業が済んでいなければ本番では動かない。済んでいない分を知らせる
    const left = HumanTasks.pendingOf(c);
    if (left.length) {
      this.log(c, 'system', tr('まだ済んでいない人の作業が {n} 件あります。済んだら「情報」タブのチェックリストにチェックを付けてください', { n: left.length }));
      this.notify(c, 'human', tr('人の作業が残っています: {title}', { title: c.title }), left.map((x) => `・${x.text}`).join('\n'));
    }
    this.proposeLearnings(c, 'done');
    this.recordModelOutcome(c);
    if (this.store.settings.suggestSkillsOnDone === false || !c.sessionId || c.skillSuggestNotified) return;
    const similar = this.similarDoneTasks(c);
    if (!similar.length) return;
    c.skillSuggestNotified = true;
    c.skillSuggestSimilar = similar.map((x) => x.id);
    const shown = similar.slice(0, 3).map((x) => `「${x.title}」`).join(I18n.getLanguage() === 'ja' || I18n.getLanguage() === 'zh' ? '、' : ', ');
    const names = similar.length > 3 ? tr('{shown} ほか {n} 件', { shown, n: similar.length - 3 }) : shown;
    this.notify(
      c,
      'skill',
      tr('似たタスクが続いています。スキルにしませんか？: {title}', { title: c.title }),
      tr('前に完了した {names} と似た作業でした。繰り返している作業を、次から速く・確実にできるスキル（SKILL.md）にするよう {agentShort} に提案してもらえます。', { names, agentShort: agentShort(this.helperAgent(c)) }),
      { action: 'suggestSkills', actionLabel: tr('スキルを提案してもらう') },
    );
  }

  /**
   * c と似た作業の、前に完了したタスクを探す（同じリポジトリのタスクだけ。会話のカードは除く）
   * - すでにスキルの提案に使ったタスク、c の修正として作ったタスク（またはその元）、同じ競争のタスクは数えない
   * @returns {object[]} 似ている順のカード
   */
  similarDoneTasks(c) {
    const pool = this.store.cards.filter((x) => x.id !== c.id && x.status === 'done' && x.repoPath === c.repoPath && !isChat(x));
    const related = (x) =>
      x.skillSuggestedAt ||
      x.fromChat === c.id ||
      c.fromChat === x.id ||
      (c.compete && x.compete && c.compete.group === x.compete.group);
    // 比べ方（決まり文句・よく出る文字の重み）は全体から決め、提案の対象にできるものだけを残す
    return findSimilarTasks(c, pool)
      .map((r) => r.card)
      .filter((x) => !related(x));
  }

  // ---------- 人がやることのリスト（c.humanTasks） ----------

  // リストに足す（同じ作業はまとめる）。足したものを返す
  addHumanTasks(c, items, source) {
    const { list, added } = HumanTasks.mergeHumanTasks(c.humanTasks, items, source);
    const changed = added.length || JSON.stringify(list) !== JSON.stringify(c.humanTasks || []);
    if (!changed) return [];
    c.humanTasks = list;
    if (added.length && source !== 'user') this.log(c, 'system', tr('人の手が必要な作業を {n} 件見つけました。「情報」タブのチェックリストで確かめてください: {items}', { n: added.length, items: added.map((x) => x.text).join(' / ') }));
    this.store.save();
    this.changed(c);
    return added;
  }

  // 差分から、人の手が必要そうな作業を見つけて足す（新しく読むようになった環境変数・新しいマイグレーション）
  async scanHumanTasks(c) {
    if (!c || isChat(c) || isNoGit(c) || !c.worktreePath || !c.baseCommit || !fs.existsSync(c.worktreePath)) return [];
    const diff = await git.diff(c.worktreePath, c.baseCommit);
    if (!this.store.card(c.id)) return [];
    const found = HumanTasks.scanDiff(diff);
    // ベースのコミットですでに使っている名前は、前から設定してあるはずなので除く
    const envs = [];
    for (const e of found.envs.slice(0, HumanTasks.MAX_ITEMS)) {
      if (!(await this.grepHit(c.worktreePath, c.baseCommit, e.name))) envs.push(e);
    }
    const files = (list) => list.slice(0, HumanTasks.MAX_FILES).join('\n') + (list.length > HumanTasks.MAX_FILES ? `\n${tr('ほか {n} 件', { n: list.length - HumanTasks.MAX_FILES })}` : '');
    const items = envs.map((e) => ({ key: `env:${e.name}`, text: tr('本番の環境変数 {name} を設定する', { name: e.name }), detail: tr('差分で新しく使うようになりました:\n{files}', { files: files(e.files) }) }));
    if (found.migrations.length) items.push({ key: 'migrate', text: tr('マイグレーションを本番で流す'), detail: tr('新しいマイグレーションのファイル:\n{files}', { files: files(found.migrations) }) });
    if (!items.length || !this.store.card(c.id)) return [];
    return this.addHumanTasks(c, items, 'diff');
  }

  // commit の中に word があるか（git grep の終了コード: 0 = ある / 1 = ない）
  grepHit(dir, commit, word) {
    return new Promise((resolve) => {
      git.git(dir, ['grep', '-l', '-w', '-F', '-e', word, commit, '--'], { allowExitCodes: [1] }).then(
        (out) => resolve(!!String(out || '').trim()),
        () => resolve(false),
      );
    });
  }

  /**
   * チェックを付ける・外す
   * @param {string} id カード
   * @param {string} taskId 項目
   */
  setHumanTaskDone(id, taskId, done) {
    const c = this.must(id);
    const x = (c.humanTasks || []).find((t) => t.id === taskId);
    if (!x) throw new Error(tr('人の作業が見つかりません'));
    x.done = !!done;
    if (x.done) x.doneAt = Date.now();
    else delete x.doneAt;
    this.store.save();
    this.changed(c);
    return x;
  }

  // 人が自分で足す
  addHumanTask(id, text, detail) {
    const c = this.must(id);
    const t = HumanTasks.cleanLine(text, HumanTasks.MAX_TEXT);
    if (!t) throw new Error(tr('作業の内容を書いてください'));
    const added = this.addHumanTasks(c, [{ text: t, detail }], 'user');
    if (!added.length) throw new Error(tr('同じ作業がもうリストにあります'));
    return added[0];
  }

  removeHumanTask(id, taskId) {
    const c = this.must(id);
    const before = (c.humanTasks || []).length;
    c.humanTasks = (c.humanTasks || []).filter((t) => t.id !== taskId);
    if (c.humanTasks.length === before) throw new Error(tr('人の作業が見つかりません'));
    this.store.save();
    this.changed(c);
    return true;
  }

  // まだ済んでいない人の作業（カードをまたいで。留守のあいだのまとめなどで使う）
  pendingHumanTasks(opts) {
    return HumanTasks.pendingHumanTasks(this.store.cards, opts || {});
  }

  // ---------- タスクに合わせてモデルを選ぶ（src/model-routing.js） ----------

  // 仕様の確認の指示に、作業の種類を答えてもらう指示を添える（モデルを自動で選ぶタスクで、まだ種類が決まっていないときだけ）
  withKindCheck(c, prompt) {
    return c && c.autoModel && c.autoModel.state === 'judging' ? ModelRouting.withKindNote(prompt) : prompt;
  }

  /**
   * 実行が終わったときに、返事の作業の種類（[[KIND:…]]）を覚える。仕様が詰まって種類が分かったら、
   * 合うモデルに替えて開発を始める（startAfterKind）ので true を返す
   */
  takeAutoModelKind(c) {
    const am = c.autoModel;
    if (!am || am.state !== 'judging') return false;
    if (c.lastKind) am.kind = c.lastKind;
    if (c.specState === 'pending') return false; // 仕様の確認の質問への答えを待つ
    if (c.lastSubtasksMarked) {
      // サブタスクの提案・順番: このカードでは開発しないので、モデルは選ばない
      am.state = 'skipped';
      return false;
    }
    if (!am.kind) {
      am.state = 'skipped';
      this.log(c, 'system', tr('作業の種類が返事に書かれていなかったので、モデルは選ばずに今のモデルのまま進めます'));
      return false;
    }
    am.state = 'choosing';
    return true;
  }

  // 作業の種類に合うモデルに替えて、開発を始めてもらう
  // prompt: 開発を始めてもらう指示の代わり（計画を OK したときの指示）
  async startAfterKind(c, { prompt } = {}) {
    const am = c.autoModel;
    const agent = agentOf(c);
    let tiers = null;
    try {
      tiers = await this.modelTiersFor(agent, { cwd: c.repoPath });
    } catch (err) {
      this.log(c, 'error', tr('モデルの段階を判定できませんでした: {message}', { message: err.message }));
    }
    // 判定を待つあいだにユーザーが動かした・消した
    if (!this.store.card(c.id) || am !== c.autoModel || am.state !== 'choosing') return;
    if (c.status !== 'review') {
      am.state = 'skipped';
      return;
    }
    const pick = ModelRouting.pickTier(am.kind, agent, ModelRouting.readStats(c.repoPath));
    const model = tiers ? tiers[pick.tier] : '';
    let handoff = '';
    if (model) {
      const next = this.planSwitch(c, undefined, model);
      if (next) handoff = this.applySwitch(c, next);
      const reason = autoModelReason(am.kind, pick);
      Object.assign(am, { state: 'done', agent, tier: pick.tier, model, reason, raised: pick.raised, at: Date.now() });
      this.log(c, 'system', tr('作業の種類: {kind} → {model}（{reason}）', { kind: tr(ModelRouting.KIND_LABEL[am.kind]), model, reason }));
    } else {
      Object.assign(am, { state: 'skipped', agent, tier: pick.tier, at: Date.now() });
      this.log(c, 'system', tr('作業の種類: {kind}。{agent} のモデルの段階が分からないので、今のモデルのまま進めます', { kind: tr(ModelRouting.KIND_LABEL[am.kind]), agent: agentShort(agent) }));
    }
    // 計画を見てから実装させるタスクで、まだ計画が出ていなければ、替えたモデルに計画を出してもらう
    const start = prompt || (PlanGate.isPlanning(c) ? PlanGate.withFollowNote(ModelRouting.startPrompt({ kind: am.kind, model })) : ModelRouting.startPrompt({ kind: am.kind, model }));
    this.enqueue(c, handoff + start, null, { progressFollow: true });
  }

  // 差し戻し（レビュー待ちからの追加の指示）を数える。差し戻しでモデルを替えたら、それも覚える
  noteSendback(c, next) {
    const am = c.autoModel;
    if (!am || am.state !== 'done') return;
    am.sendbacks = (am.sendbacks || 0) + 1;
    if (next && next.model && next.model !== am.model && !am.switchedTo) am.switchedTo = next.model;
    else if (next && next.agent !== am.agent && !am.switchedTo) am.switchedTo = 'other';
  }

  // タスクが完了したら、作業の種類と使ったモデルの段階・差し戻しの数を記録する（次から振り分けに使う）
  recordModelOutcome(c) {
    const am = c.autoModel;
    if (!am || am.state !== 'done' || am.recorded || isNoGit(c) || !c.repoPath) return;
    try {
      ModelRouting.addRecord(c.repoPath, { at: Date.now(), kind: am.kind, agent: am.agent, tier: am.tier, model: am.model, sendbacks: am.sendbacks || 0, switchedTo: am.switchedTo });
      am.recorded = true;
    } catch (err) {
      this.log(c, 'error', tr('モデルの振り分けの記録を書けませんでした: {message}', { message: err.message }));
    }
  }

  /**
   * エージェントの「安い / ふつう / 強い」のモデル（覚えていればそれ、なければ判定して覚える）
   * @returns {Promise<{ small: string, normal: string, design: string, at: number, source: string }>}
   */
  async modelTiersFor(agent, { force = false, cwd } = {}) {
    const cur = (this.store.settings.modelTiers || {})[agent];
    if (!force && ModelRouting.validTiers(cur)) return cur;
    return (await this.detectModelTiers(agent, cwd)).entry;
  }

  // 判定する（同じエージェントを同時に判定しない）。Claude は組み込みの別名、ほかはエージェント自身に聞く
  detectModelTiers(agent, cwd) {
    if (!this.tierRuns) this.tierRuns = new Map();
    if (this.tierRuns.has(agent)) return this.tierRuns.get(agent);
    const job = (async () => {
      let t = ModelRouting.BUILTIN_TIERS[agent] ? { ...ModelRouting.BUILTIN_TIERS[agent] } : null;
      const source = t ? 'builtin' : 'agent';
      if (!t) {
        const dir = [cwd, this.store.settings.repoPath].find((d) => d && fs.existsSync(d)) || os.homedir();
        const text = await this.askOnce(agent, dir, ModelRouting.buildTierPrompt(agentLabel(agent)), '', 180000);
        t = ModelRouting.parseTiers(text);
        if (!t) throw new Error(tr('{agent} の返事からモデルの段階を読み取れませんでした', { agent: agentShort(agent) }));
      }
      const all = this.store.settings.modelTiers || {};
      const prev = all[agent];
      const entry = { ...t, at: Date.now(), source };
      this.store.settings.modelTiers = { ...all, [agent]: entry };
      this.store.save();
      const changed = ModelRouting.validTiers(prev) && ModelRouting.TIERS.some((k) => prev[k] !== entry[k]);
      this.emit('changed', null);
      return { entry, prev: prev || null, changed };
    })();
    this.tierRuns.set(agent, job);
    const clear = () => this.tierRuns.get(agent) === job && this.tierRuns.delete(agent);
    job.then(clear, clear);
    return job;
  }

  /**
   * 定期チェック（設定の modelTierCheck がオンのときだけ）: 前の判定から日が経ったエージェントを判定し直す。
   * force なら日数に関係なく、使うエージェント（agents を省けば設定で使うものすべて）を判定し直す
   * @returns {Promise<{ agent: string, ok: boolean, changed?: boolean, error?: string }[]>}
   */
  async checkModelTiers({ force = false, agents } = {}) {
    const s = this.store.settings;
    if (!force && s.modelTierCheck !== true) return [];
    const list = (agents && agents.length ? agents : providers.enabledAgents(s)).filter((a) => providers.isEnabled(s, a));
    const out = [];
    for (const a of list) {
      if (!force && !ModelRouting.isStale((s.modelTiers || {})[a], s.modelTierCheckDays)) continue;
      try {
        const r = await this.detectModelTiers(a);
        out.push({ agent: a, ok: true, changed: r.changed });
      } catch (err) {
        out.push({ agent: a, ok: false, error: err.message });
      }
    }
    s.modelTierCheckedAt = Date.now();
    this.store.save();
    return out;
  }

  // 設定画面に出すもの: エージェントごとの段階と、このリポジトリの記録のまとめ
  modelRoutingInfo(repoPath) {
    const s = this.store.settings;
    const tiers = {};
    for (const a of providers.enabledAgents(s)) tiers[a] = (s.modelTiers || {})[a] || null;
    return {
      tiers,
      check: s.modelTierCheck === true,
      checkDays: ModelRouting.cleanCheckDays(s.modelTierCheckDays),
      checkedAt: s.modelTierCheckedAt || 0,
      stats: repoPath ? ModelRouting.summarize(ModelRouting.readStats(repoPath)) : [],
      file: ModelRouting.STATS_REL,
    };
  }

  /**
   * これから作るタスクの、始める前の見積もり（前に完了した似たタスクの時間・金額・差し戻し率）
   * @param {{title?: string, prompt?: string}} draft
   * @returns {object|null} 似たタスクが無ければ null
   */
  estimateTask(draft) {
    return Estimate.estimateTask(draft || {}, this.store.cards, { repoPath: this.store.settings.repoPath, isChat });
  }

  // ---------- 「学んだこと」メモ（.worktree-kanban/notes.md） ----------

  // 提案してもらえるか（プロジェクトの設定でオン・git のタスク・会話のカードでない・作業をした）
  canLearn(c) {
    if (!c || isChat(c) || isNoGit(c) || c.readOnly || !c.repoPath) return false;
    if (this.store.repoSettings(c.repoPath).learnNotes === false) return false;
    return (c.logs || []).some((l) => l.kind === 'text');
  }

  /**
   * タスクが完了したり差し戻されたりしたときに、補助のエージェントに「このリポジトリでのはまりどころ」を短く書いてもらう。
   * 書いてもらったものはカードに「承認待ち」として残し、人が承認したら notes.md に足す（裏で動かし、失敗しても何もしない）
   * @param {'done'|'sendback'} reason
   * @param {string} [message] 差し戻しの指示
   * @returns {Promise<string[]>} 新しく出た提案
   */
  proposeLearnings(c, reason, message) {
    if (!this.canLearn(c)) return Promise.resolve([]);
    if (!this.learnRuns) this.learnRuns = new Map();
    // 同じカードで動いているあいだに来たら、終わってから1回だけ続けて頼む（差し戻しの指示が続いたときなど）
    const prev = this.learnRuns.get(c.id);
    const job = (prev || Promise.resolve()).then(() => this.runLearnings(c, reason, message)).catch(() => []);
    this.learnRuns.set(c.id, job);
    job.then(() => {
      if (this.learnRuns.get(c.id) === job) this.learnRuns.delete(c.id);
    });
    return job;
  }

  async runLearnings(c, reason, message) {
    const notes = Learnings.readNotes(c.repoPath);
    const pending = (c.learnings || []).filter((x) => x.state === 'pending').map((x) => `- ${x.text}`);
    const prompt = Learnings.buildLearnPrompt({
      title: agentTitle(c),
      prompt: c.prompt,
      talk: talkExcerpt(c, { size: 5000 }),
      reason,
      message,
      notes: [notes, ...pending].join('\n'),
    });
    const agent = this.helperAgent(c);
    const cwd = c.worktreePath && fs.existsSync(c.worktreePath) ? c.worktreePath : c.repoPath;
    let text;
    try {
      text = await this.askOnce(agent, cwd, prompt, agent === agentOf(c) ? c.model : '', 180000);
    } catch {
      return [];
    }
    if (!this.store.card(c.id)) return [];
    const have = new Set([...Learnings.noteItems(notes), ...(c.learnings || []).map((x) => x.text)].map(Learnings.normalize));
    const fresh = Learnings.parseLearnings(text).filter((t) => !have.has(Learnings.normalize(t)));
    if (!fresh.length) return [];
    const now = Date.now();
    c.learnings = [...(c.learnings || []), ...fresh.map((t) => ({ id: crypto.randomBytes(4).toString('hex'), text: t, reason, at: now, state: 'pending' }))];
    this.log(c, 'system', tr('{agentShort} が、このリポジトリで学んだことを {n} 件提案しました。チャットの最後で確かめて、承認すると {file} に足します', { agentShort: agentShort(agent), n: fresh.length, file: Learnings.NOTES_REL }));
    this.notify(c, 'learn', tr('学んだことの提案: {title}', { title: c.title }), fresh.map((t) => `・${t}`).join('\n'));
    this.store.save();
    this.changed(c);
    return fresh;
  }

  /**
   * 提案を承認して notes.md に足す（text で直した文にできる）。承認しない（reject）こともできる
   * @param {string} id カード
   * @param {string[]|string} ids 提案の ID（省くと承認待ちのものすべて）
   * @param {{ approve?: boolean, texts?: object }} opts texts: { [提案の ID]: 直した文 }
   */
  settleLearnings(id, ids, { approve = true, texts = {} } = {}) {
    const c = this.must(id);
    const want = ids == null ? null : new Set([].concat(ids));
    const items = (c.learnings || []).filter((x) => x.state === 'pending' && (!want || want.has(x.id)));
    if (!items.length) throw new Error(tr('承認待ちの提案がありません'));
    let added = [];
    if (approve) {
      for (const x of items) {
        const t = Learnings.cleanItem(texts && typeof texts[x.id] === 'string' ? texts[x.id] : x.text);
        if (t) x.text = t;
      }
      added = Learnings.appendNotes(c.repoPath, items.map((x) => x.text).filter(Boolean));
      this.log(c, 'system', added.length ? tr('学んだことを {n} 件、{file} に足しました。次からのタスクに渡します', { n: added.length, file: Learnings.NOTES_REL }) : tr('同じことがもう {file} にあったので、足しませんでした', { file: Learnings.NOTES_REL }));
    }
    const now = Date.now();
    for (const x of items) {
      x.state = approve ? 'added' : 'dismissed';
      x.settledAt = now;
    }
    this.store.save();
    this.changed(c);
    return { added };
  }

  // ---------- 設計の判断の記録（ADR。docs/adr/NNNN-題名.md） ----------

  // 下書きを作れるか（プロジェクトの設定でオン・git のタスク・会話やサブタスクでない・worktree があり、作業をした）
  canAdr(c) {
    if (!c || isChat(c) || isNoGit(c) || c.readOnly || !c.repoPath || !c.worktreePath || c.subtaskOf) return false;
    if (this.store.repoSettings(c.repoPath).adr === false) return false;
    return (c.logs || []).some((l) => l.kind === 'text');
  }

  adrDirOf(c) {
    return Adr.cleanAdrDir(this.store.repoSettings(c.repoPath).adrDir);
  }

  /**
   * タスクがレビュー待ちになったときに、補助のエージェントに ADR の下書きを書いてもらい、カードに「承認待ち」として残す。
   * 差し戻しのあとにまたレビュー待ちになったら、前の下書き（または承認済みの ADR）を渡して書き直してもらう（裏で動かし、失敗しても何もしない）
   * @returns {Promise<object|null>} 新しい下書き
   */
  proposeAdr(c) {
    if (!this.canAdr(c)) return Promise.resolve(null);
    if (!this.adrRuns) this.adrRuns = new Map();
    // 同じカードで動いているあいだに来たら、終わってから続けて頼む（古いほうの結果は使わない）
    const prev = this.adrRuns.get(c.id);
    const seq = (c.adrSeq = (c.adrSeq || 0) + 1);
    const job = (prev || Promise.resolve()).then(() => this.runAdr(c, seq)).catch(() => null);
    this.adrRuns.set(c.id, job);
    job.then(() => {
      if (this.adrRuns.get(c.id) === job) this.adrRuns.delete(c.id);
    });
    return job;
  }

  async runAdr(c, seq) {
    if (seq !== c.adrSeq || !this.canAdr(c)) return null;
    const relDir = this.adrDirOf(c);
    const existing = Adr.listRepoAdrs(c.worktreePath, relDir).filter((x) => !(c.adr && c.adr.name && x.rel.endsWith(`/${c.adr.name}`)));
    let changes = '';
    try {
      if (c.baseCommit) changes = (await git.git(c.worktreePath, ['diff', '--stat', c.baseCommit])).trim();
    } catch {
      changes = '';
    }
    const prompt = Adr.buildAdrPrompt({
      title: agentTitle(c),
      prompt: c.prompt,
      talk: talkExcerpt(c, { size: 5000 }),
      date: localDate(),
      changes,
      existing,
      previous: c.adr && c.adr.state !== 'dismissed' ? c.adr.body : '',
    });
    const agent = this.helperAgent(c);
    let text;
    try {
      text = await this.askOnce(agent, c.worktreePath, prompt, agent === agentOf(c) ? c.model : '', 180000);
    } catch {
      return null;
    }
    // 待っているあいだに消された・また動き出した・新しく頼んだ・片付けた: この結果は使わない
    if (!this.store.card(c.id) || seq !== c.adrSeq || c.status !== 'review' || !c.worktreePath) return null;
    const draft = Adr.parseAdr(text);
    const prev = c.adr || null;
    if (!draft) {
      // 残すほどの判断はなかった: 承認待ちの古い下書きは下げる（承認済みの ADR はそのまま）
      if (prev && prev.state === 'pending') {
        c.adr = prev.file ? { ...prev, state: 'approved', body: prev.approvedBody || prev.body, title: prev.approvedTitle || prev.title } : null;
        this.log(c, 'system', tr('{agentShort} が、残すほどの設計の判断はないと答えたので、ADR の下書きを下げました', { agentShort: agentShort(agent) }));
        this.store.save();
        this.changed(c);
      }
      return null;
    }
    const body = Adr.withMeta(draft.body, { date: localDate(), task: agentTitle(c) });
    // 承認済みの ADR があれば、そのファイルを書き直す形にする
    const keep = prev && prev.file && (prev.state === 'approved' || prev.state === 'pending') ? { file: prev.file, rel: prev.rel, name: prev.name, num: prev.num, approvedTitle: prev.approvedTitle || prev.title, approvedBody: prev.approvedBody || prev.body } : {};
    c.adr = { id: crypto.randomBytes(4).toString('hex'), title: draft.title, body, state: 'pending', at: Date.now(), ...keep };
    this.log(c, 'system', keep.file ? tr('{agentShort} が、ADR（{file}）の直しを書きました。チャットの最後で確かめて、承認するとこのブランチにコミットします', { agentShort: agentShort(agent), file: keep.rel }) : tr('{agentShort} が、設計の判断の記録（ADR）の下書きを書きました。チャットの最後で確かめて、承認すると {dir} に書いてこのブランチにコミットします', { agentShort: agentShort(agent), dir: relDir }));
    this.notify(c, 'adr', tr('ADR の下書き: {title}', { title: c.title }), draft.title);
    this.store.save();
    this.changed(c);
    return c.adr;
  }

  /**
   * ADR の下書きを承認して worktree に書き、タスクのブランチにコミットする（題名・本文は直したものにできる）。残さない（dismiss）こともできる
   * @param {string} id カード
   * @param {{ approve?: boolean, title?: string, body?: string }} opts
   * @returns {Promise<{ file?: string, rel?: string, num?: number, committed?: boolean, dismissed?: boolean }>}
   */
  async settleAdr(id, { approve = true, title, body } = {}) {
    const c = this.must(id);
    const a = c.adr;
    if (!a || a.state !== 'pending') throw new Error(tr('承認待ちの ADR の下書きがありません'));
    if (!approve) {
      if (a.file) Object.assign(a, { state: 'approved', title: a.approvedTitle || a.title, body: a.approvedBody || a.body, settledAt: Date.now() });
      else Object.assign(a, { state: 'dismissed', settledAt: Date.now() });
      this.log(c, 'system', a.file ? tr('ADR の直しは残さず、{file} は前のままにしました', { file: a.rel }) : tr('ADR の下書きは残さないことにしました'));
      this.store.save();
      this.changed(c);
      return { dismissed: true };
    }
    if (!c.worktreePath || !fs.existsSync(c.worktreePath)) throw new Error(tr('worktree がないので、ADR をコミットできません'));
    if (['running', 'queued'].includes(c.status)) throw new Error(tr('エージェントが動いているあいだは、ADR をコミットできません。終わってから承認してください'));
    const t = Adr.cleanTitle(typeof title === 'string' && title.trim() ? title : a.title);
    const text = String(typeof body === 'string' && body.trim() ? body : a.body).slice(0, Adr.MAX_BODY_CHARS);
    if (!t) throw new Error(tr('ADR の題名を入れてください'));
    const relDir = this.adrDirOf(c);
    // 前に承認したファイルの置き場所が設定と違っていたら（設定を変えた）、新しい置き場所に新しい番号で書く
    const sameDir = a.rel && a.rel.slice(0, a.rel.lastIndexOf('/')) === relDir;
    const w = Adr.writeAdr(c.worktreePath, relDir, { title: t, body: text, file: sameDir ? a.name : '', alsoRoots: [c.repoPath] });
    const msg = w.updated ? `docs: ADR ${String(w.num).padStart(4, '0')} を更新 ${t}` : `docs: ADR ${String(w.num).padStart(4, '0')} ${t}`;
    let committed = false;
    try {
      await git.git(c.worktreePath, ['add', '--', w.rel]);
      const st = await git.git(c.worktreePath, ['status', '--porcelain', '--', w.rel]);
      if (st.trim()) {
        await git.git(c.worktreePath, [...(await git.identityArgs(c.worktreePath)), 'commit', '-q', '-m', msg, '--', w.rel]);
        committed = true;
      }
    } catch (err) {
      this.log(c, 'error', tr('ADR のコミットに失敗しました: {message}', { message: err.message }));
      this.changed(c);
      throw err;
    }
    Object.assign(a, { state: 'approved', title: t, body: Adr.withTitle(text, t), file: w.file, rel: w.rel, name: w.name, num: w.num, settledAt: Date.now() });
    a.approvedTitle = a.title;
    a.approvedBody = a.body;
    this.log(c, 'system', committed ? tr('ADR を {file} に書いて、このブランチにコミットしました', { file: w.rel }) : tr('ADR は {file} と同じ中身だったので、コミットしませんでした', { file: w.rel }));
    this.store.save();
    this.changed(c);
    return { file: w.file, rel: w.rel, num: w.num, committed };
  }

  // マージ・PR を作る前に、そのダイアログで選んだ ADR の扱い（承認・残さない）を先に済ませる
  async settleAdrBefore(c, adr) {
    if (!adr || !c.adr || c.adr.state !== 'pending') return;
    const o = typeof adr === 'object' ? adr : { approve: adr !== 'dismiss' };
    await this.settleAdr(c.id, { approve: o.approve !== false && o.action !== 'dismiss', title: o.title, body: o.body });
  }

  // ---------- 改善タスクの提案 ----------

  // 提案をまとめてもらうエージェント（Pipeline・競争は1回の質問には使えないので、カスタムエージェントは元の CLI、ほかは最初から選んでおくエージェント）
  improveAgentOf(ref, model, repoPath) {
    const s = this.store.settings;
    if (providers.isAgent(ref) && providers.isEnabled(s, ref)) return { agent: ref, model: cleanModel(model) || '' };
    if (providers.isCustomRef(ref)) {
      const ca = providers.findCustomAgent(this.customAgents(repoPath), ref);
      if (ca && providers.isEnabled(s, ca.agent)) return { agent: ca.agent, model: ca.model || '' };
    }
    return { agent: providers.defaultAgentOf(s), model: '' };
  }

  /**
   * リポジトリを見て、改善の候補を「提案」のカードにする（開始はしない。人が「タスクにする」を押してから）
   * @param {string} repoPath
   * @param {{ sources?: string[], max?: number, prompt?: string, agent?: string, model?: string, scheduleId?: string, scheduleTitle?: string }} opts
   *   agent / model: 提案から作るタスクのエージェント（提案をまとめるのも、使えればこのエージェント）
   * @returns {Promise<object[]>} 作ったカード
   */
  async proposeImprovements(repoPath, { sources, max, prompt = '', agent, model, scheduleId, scheduleTitle } = {}) {
    const repo = this.targetRepo(repoPath);
    if (!repo) throw new Error(tr('先にリポジトリを選んでください'));
    const opt = Improve.cleanSuggest({ sources, max });
    const sig = await Improve.collectSignals(repo, { sources: opt.sources, flaky: this.store.flakyChecks(repo) });
    const existing = this.store.cards.filter((c) => c.repoPath === repo && !isChat(c)).map((c) => c.title);
    const dismissed = this.store.dismissedProposals(repo);
    const who = this.improveAgentOf(agent, model, repo);
    const text = await this.askOnce(who.agent, repo, Improve.buildImprovePrompt(sig, { max: opt.max, existing, dismissed, extra: prompt }), who.model, Improve.ASK_TIMEOUT_MS);
    const list = Improve.parseImprovements(text, opt.max);
    if (!list) throw new Error(tr('{agentShort} の返事から提案を読み取れませんでした', { agentShort: agentShort(who.agent) }));
    // 待っているあいだに増えたタスク・見送った提案も外す
    const fresh = Improve.freshProposals(list, {
      existing: this.store.cards.filter((c) => c.repoPath === repo && !isChat(c)).map((c) => c.title),
      dismissed: this.store.dismissedProposals(repo),
    });
    const at = Date.now();
    const cards = [];
    for (const x of fresh) {
      const [c] = this.createTask({ title: x.title, prompt: x.prompt, agent, model, repoPath: repo, scheduleId, scheduleTitle });
      if (!c) continue;
      c.proposal = { source: x.source, reason: x.reason, by: who.agent, at, state: 'pending' };
      this.changed(c);
      cards.push(c);
    }
    if (cards.length) {
      this.store.save();
      this.notify(cards[0], 'proposal', tr('改善の提案が {n} 件あります', { n: cards.length }), cards.map((c) => `・${c.title}`).join('\n'));
    }
    return cards;
  }

  /** 提案を「タスクにする」（Todo のタスクになり、開始できるようになる。AI の提案だったしるしは残す） */
  acceptProposal(id) {
    const c = this.must(id);
    if (!Improve.isPendingProposal(c)) throw new Error(tr('このカードは、まだ選んでいない提案ではありません'));
    c.proposal.state = 'accepted';
    c.proposal.acceptedAt = Date.now();
    this.store.save();
    this.changed(c);
    return c.id;
  }

  /** 提案を見送る（カードを消し、同じ提案はもう出さない） */
  async dismissProposal(id) {
    const c = this.must(id);
    if (!Improve.isPendingProposal(c)) throw new Error(tr('このカードは、まだ選んでいない提案ではありません'));
    this.store.dismissProposal(c.repoPath, c.title);
    await this.discard(id);
  }

  // ---------- リポジトリの地図（.worktree-kanban/map.md） ----------

  // 地図を使うか（プロジェクトの設定でオン・git のリポジトリ）
  usesRepoMap(dir) {
    if (!dir || isNoGitRepo(this.store.settings, dir)) return false;
    return this.store.repoSettings(dir).repoMap !== false;
  }

  /**
   * 画面に出す地図の状態（中身は含めない）
   * @returns {{ file: string, exists: boolean, updatedAt: number, running: boolean, startedAt: number, error: string, enabled: boolean, noGit: boolean }}
   */
  repoMapStatus(dir) {
    const run = this.mapRuns && this.mapRuns.get(dir);
    const err = this.mapErrors && this.mapErrors.get(dir);
    const updatedAt = dir ? RepoMap.mapUpdatedAt(dir) : 0;
    return { file: RepoMap.MAP_REL, exists: updatedAt > 0, updatedAt, running: !!run, startedAt: run ? run.startedAt : 0, error: err || '', enabled: this.usesRepoMap(dir), noGit: !!dir && isNoGitRepo(this.store.settings, dir) };
  }

  // 地図の中身と状態（設計の判断の記録＝ADR の一覧も添える）
  repoMapGet(dir) {
    const a = this.repoAdrs(dir);
    return { ...this.repoMapStatus(dir), text: dir ? RepoMap.readMap(dir) : '', adrDir: a.dir, adrEnabled: a.enabled, adrs: a.list.map(({ file, ...x }) => x) };
  }

  /**
   * リポジトリ（今の main 側のフォルダ）にある ADR の一覧と置き場所。地図の画面と、地図を書いてもらう指示に使う
   * @returns {{ enabled: boolean, dir: string, list: { file: string, rel: string, num: number, title: string, date: string, summary: string }[] }}
   */
  repoAdrs(dir) {
    if (!dir || isNoGitRepo(this.store.settings, dir)) return { enabled: false, dir: '', list: [] };
    const rs = this.store.repoSettings(dir);
    const rel = Adr.cleanAdrDir(rs.adrDir);
    return { enabled: rs.adr !== false, dir: rel, list: Adr.listRepoAdrs(dir, rel) };
  }

  /**
   * 地図の画面から ADR を開く: 一覧にあるものだけを読む（一覧にない場所は読まない）
   * @returns {{ rel: string, file: string, num: number, title: string, date: string, text: string }}
   */
  readRepoAdr(dir, rel) {
    const x = this.repoAdrs(dir).list.find((a) => a.rel === String(rel || ''));
    if (!x) throw new Error(tr('その ADR は見つかりませんでした: {file}', { file: String(rel || '') }));
    let text = '';
    try {
      text = fs.readFileSync(x.file, 'utf8').replace(/^\uFEFF/, '');
    } catch {
      throw new Error(tr('その ADR は見つかりませんでした: {file}', { file: x.rel }));
    }
    return { rel: x.rel, file: x.file, num: x.num, title: x.title, date: x.date, text: text.slice(0, Adr.MAX_BODY_CHARS) };
  }

  /**
   * 補助のエージェントに、リポジトリを読んで地図を書いてもらい、.worktree-kanban/map.md に保存する。
   * すでに書いてもらっているあいだは、同じものを待つ
   * @returns {Promise<string>} 保存した地図
   */
  generateRepoMap(dir) {
    if (!dir) return Promise.reject(new Error(tr('リポジトリを開いていません')));
    if (isNoGitRepo(this.store.settings, dir)) return Promise.reject(new Error(tr('git で管理していないフォルダでは、リポジトリの地図は作れません')));
    if (!this.mapRuns) this.mapRuns = new Map();
    if (!this.mapErrors) this.mapErrors = new Map();
    const cur = this.mapRuns.get(dir);
    if (cur) return cur.promise;
    const run = { startedAt: Date.now(), promise: null };
    run.promise = (async () => {
      // 設計の判断の記録（ADR）の一覧と置き場所も渡して、地図に「設計の判断」の節を入れてもらう（ADR を切っていても、ファイルがあれば一覧は渡す）
      const adr = this.repoAdrs(dir);
      const prompt = RepoMap.buildMapPrompt({ facts: RepoMap.collectFacts(dir), current: RepoMap.readMap(dir), language: I18n.getLanguage(), adrs: adr.list, adrDir: adr.enabled ? adr.dir : '' });
      const agent = this.helperAgent(null);
      const text = await this.askOnce(agent, dir, prompt, '', 600000);
      const map = RepoMap.parseMap(text);
      if (!map) throw new Error(tr('{agentShort} から地図の形の返事が返ってきませんでした', { agentShort: agentShort(agent) }));
      return RepoMap.writeMap(dir, map);
    })();
    this.mapRuns.set(dir, run);
    this.mapErrors.delete(dir);
    this.emit('changed', null);
    run.promise.then(
      () => {
        this.mapRuns.delete(dir);
        this.emit('changed', null);
      },
      (e) => {
        this.mapRuns.delete(dir);
        this.mapErrors.set(dir, String((e && e.message) || e).slice(0, 500));
        this.emit('changed', null);
      },
    );
    return run.promise;
  }

  /**
   * 初めて開いたリポジトリで、地図がまだなければ裏で作ってもらう（設定で切っていれば何もしない。失敗しても何もしない）
   * @returns {boolean} 作り始めたか
   */
  ensureRepoMap(dir) {
    if (!this.usesRepoMap(dir) || RepoMap.readMap(dir).trim() || (this.mapRuns && this.mapRuns.has(dir))) return false;
    this.generateRepoMap(dir).catch(() => {});
    return true;
  }

  // 人が直した地図を保存する（空にすると消す）
  saveRepoMap(dir, text) {
    if (!dir) throw new Error(tr('リポジトリを開いていません'));
    if (this.mapRuns && this.mapRuns.has(dir)) throw new Error(tr('地図を作っているところです。終わってから直してください'));
    const saved = RepoMap.writeMap(dir, text);
    if (this.mapErrors) this.mapErrors.delete(dir);
    this.emit('changed', null);
    return { ...this.repoMapStatus(dir), text: saved };
  }

  // ---------- カード操作 ----------

  /**
   * タスクを作る。エージェントの選び方（mode）で作るカードが変わる
   * - claude / codex / antigravity / gemini / cursor: そのエージェントで1枚
   * - relay: 設定のPipelineの工程で1枚（同じ worktree で、工程ごとに別のエージェントへ順番に引き継ぐ）
   * - compete: 設定の競争のエージェントの数だけ（同じタスクを、それぞれ別の worktree で並列に解く）
   * @returns {object[]} 作ったカード
   */
  // readOnly: ソースを変更しないタスク（worktree を作らずリポジトリのフォルダで動かし、ファイルを書き換えるツールは止める）
  // repoPath: カードを作るリポジトリ（省くと今開いているリポジトリ）。Pipeline・カスタムエージェント・プロジェクトごとの設定は、そのリポジトリのものを使う
  // skipSpecCheck: 仕様の確認をしない（誰も見ていないスケジュール実行で、確認のまま止まらないように）
  // scheduleId / scheduleTitle: このタスクを作ったスケジュール
  // slack: Slack から頼まれたタスクの記録 { channel, user, ts, threadTs, userName?, channelName? }（誰がどこから頼んだか）
  // permissionMode: このタスクだけの権限モード（CLI・MCP の --permission-mode）。省くとプロジェクトの設定に従う
  createTask({ permissionMode, ...opts }) {
    const pm = cleanPermissionMode(permissionMode);
    if (permissionMode && !pm) throw new Error(tr('知らない権限モードです: {mode}（{list} のどれか）', { mode: permissionMode, list: PERMISSION_MODES.join(' / ') }));
    const cards = this.createTaskCards(opts);
    if (pm) {
      for (const c of cards) {
        c.permissionMode = pm;
        this.changed(c);
      }
    }
    return cards;
  }

  createTaskCards({ title, prompt, issue, session, skill, agent, model, fromChat, attachments: files, readOnly, repoPath, skipSpecCheck, scheduleId, scheduleTitle, slack, planReview, priority }) {
    const s = this.store.settings;
    const repo = this.targetRepo(repoPath);
    const extra = { repoPath: repo, skipSpecCheck, scheduleId, scheduleTitle, slack, planReview, priority };
    // 添付は先に確かめておく（カードごとに保存する）
    const parsed = attachments.parseAttachments(files);
    // 指定がなければ、そのプロジェクトで最初から選んでおくエージェント（カスタムエージェントのこともある）
    let mode = agent || providers.defaultAgentRefOf({ ...s, ...this.store.repoSettings(repo) });
    // Pipeline は「relay」（既定の Pipeline）か「relay:<ID>」（そのプロジェクトの Pipeline の1つ）
    let pipelineId = '';
    if (typeof mode === 'string' && mode.startsWith('relay:')) {
      pipelineId = mode.slice('relay:'.length);
      mode = 'relay';
    }
    // 競争は「compete」（一覧の先頭）か「compete:<ID>」（そのプロジェクトの競争の1つ）
    let competeId = '';
    if (typeof mode === 'string' && mode.startsWith('compete:')) {
      competeId = mode.slice('compete:'.length);
      mode = 'compete';
    }
    // カスタムエージェント: その CLI・モデル・プロフィールで動かす
    const custom = providers.isCustomRef(mode) ? this.customAgent(mode, repo) : null;
    if (custom) mode = custom.agent;
    // Pipeline・競争は工程・カードごとにエージェントが違うので、モデルは工程・設定のものを使う
    const m = mode === 'relay' || mode === 'compete' ? '' : custom ? custom.model : cleanModel(model);
    // 会話の続き、または完了したタスクの修正として作る
    const chat = fromChat ? this.store.card(fromChat) : null;
    const from = isChat(chat) || (chat && chat.status === 'done') ? chat : null;
    if (readOnly && mode === 'compete') throw new Error(tr('ソースを変更しないタスクでは、競争は使えません。ほかのエージェントを選んでください'));
    if (mode === 'compete') return this.createCompetition({ title, prompt, issue, session, skill, fromChat: from, parsed, competeId, ...extra });
    if (mode === 'relay') {
      // Pipelineのフローチャートは、プロジェクトごとの設定（複数あれば、選んだもの。選んでいなければ既定の Pipeline）
      const pipe = pipelineOf(this.store.repoSettings(repo), pipelineId);
      if (!pipe) throw new Error(tr('選んだ Pipeline が見つかりません（消されたかもしれません）。選び直してください'));
      const flow = cleanRelayFlow(pipe.flow);
      const errs = FlowModel.validateFlow(flow);
      if (errs.length) throw new Error(tr('Pipeline「{name}」のフローチャートを直してください（設定の「フローチャートを編集」）: {v}', { name: pipe.name, v: errs[0] }));
      const steps = relayStepsOf(flow, this.customAgents(repo));
      const lost = steps.find((st) => st.missing);
      if (lost) throw new Error(tr('Pipelineの工程「{label}」のカスタムエージェントが見つかりません（消されたかもしれません）。「設定」のフローチャートで、工程のエージェントを選び直してください', { label: lost.label }));
      const off = steps.find((st) => !providers.isEnabled(s, st.agent));
      if (off) throw new Error(tr('Pipelineの工程「{label}」の {whoLabel} は使わない設定になっています。「設定」で工程のエージェントを変えるか、使うエージェントにチェックを付けてください', { label: off.label, whoLabel: whoLabel(off.agent, off.persona) }));
      if (readOnly && flow.nodes.some((n) => n.type === 'parallel')) throw new Error(tr('ソースを変更しないタスクでは、並列のあるPipelineは使えません。フローチャートから並列を外すか、ほかのエージェントを選んでください'));
      const first = FlowModel.route(flow, FlowModel.startNode(flow).id, {});
      const index = relayStepIndex({ relay: { steps } }, first.node.id);
      const st = steps[index];
      const c = this.createCard({ title, prompt, issue, session, skill, agent: st.agent, relay: { flow, steps, index, history: [], counts: {}, pipeline: { id: pipe.id, name: pipe.name } }, fromChat: from, parsed, readOnly, ...extra });
      if (st.model) c.model = st.model;
      if (st.persona) c.persona = st.persona;
      return [c];
    }
    return [this.createCard({ title, prompt, issue, session, skill, agent: mode, model: m, persona: providers.personaOf(custom), fromChat: from, parsed, readOnly, ...extra })];
  }

  // 競争: 同じタスクを、設定のエージェントそれぞれのカードにする（使わない設定のエージェントは外す）
  // competeId: そのプロジェクトの競争の ID（空なら一覧の先頭）
  createCompetition({ title, prompt, issue, session, skill, fromChat, parsed, competeId, repoPath, skipSpecCheck, scheduleId, scheduleTitle, slack, priority }) {
    const s = this.store.settings;
    const repo = this.targetRepo(repoPath);
    if (isNoGitRepo(s, repo)) throw new Error(tr('git で管理していないフォルダでは、競争は使えません（候補ごとに別の作業場所を作れないため）。ほかのエージェントを選んでください'));
    const set = providers.competeOf(this.store.repoSettings(repo).competes, competeId ? `compete:${competeId}` : 'compete');
    if (!set) throw new Error(tr('選んだ競争が見つかりません（消されたかもしれません）。「設定」の「オーケストレーション」で競争を作るか、選び直してください'));
    const list = this.competeEntries(repo, set.id);
    if (list.length < 2) throw new Error(tr('競争「{name}」で競争させるエージェントを、設定で2つ以上選んでください（使うエージェントにチェックを付けたものと、カスタムエージェントから選べます）', { name: set.name }));
    const group = crypto.randomBytes(4).toString('hex');
    const base = (title && title.trim()) || truncate(String(prompt || '').trim().split('\n')[0], 40);
    return list.map((x, index) =>
      this.createCard({ title: `${base} [${whoShort(x.agent, x.persona)}]`, prompt, issue, session, skill, agent: x.agent, model: x.model, persona: x.persona, compete: { group, index, total: list.length, title: base, set: { id: set.id, name: set.name } }, fromChat, parsed, repoPath: repo, skipSpecCheck, scheduleId, scheduleTitle: scheduleTitle || base, slack, priority }),
    );
  }

  // 競争させる顔ぶれ: その競争の、ふつうのエージェント（使う設定のもの）と、このプロジェクトのカスタムエージェント（元の CLI が使う設定のもの）
  // competeId を省くと、そのプロジェクトの競争の一覧の先頭
  competeEntries(repoPath, competeId) {
    const s = this.store.settings;
    const set = providers.competeOf(this.store.repoSettings(repoPath).competes, competeId ? `compete:${competeId}` : 'compete');
    if (!set) return [];
    const plain = providers.cleanCompeteAgents(set.agents).filter((a) => providers.isEnabled(s, a)).map((a) => ({ agent: a, model: '', persona: null }));
    const cas = this.customAgents(repoPath);
    const custom = set.customAgents
      .map((id) => providers.findCustomAgent(cas, id))
      .filter((ca) => ca && providers.isEnabled(s, ca.agent))
      .map((ca) => ({ agent: ca.agent, model: ca.model, persona: providers.personaOf(ca) }));
    return [...plain, ...custom];
  }

  // カードを作るリポジトリ。指定がなければ今開いているリポジトリ
  // （指定されたフォルダがなければエラー。設定が初期値に戻って、見当違いの動きをしないように）
  targetRepo(repoPath) {
    const dir = String(repoPath || '').trim();
    if (!dir) return this.store.settings.repoPath;
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(tr('リポジトリのフォルダが見つかりません: {dir}', { dir }));
    return dir;
  }

  // プロジェクトのカスタムエージェント（省くと今のプロジェクト）
  customAgents(repoPath = this.store.settings.repoPath) {
    return providers.cleanCustomAgents(this.store.repoSettings(repoPath).customAgents);
  }

  // 「custom:<ID>」のカスタムエージェント（なければ・元の CLI が使わない設定ならエラー）
  customAgent(ref, repoPath) {
    const ca = providers.findCustomAgent(this.customAgents(repoPath), ref);
    if (!ca) throw new Error(tr('カスタムエージェントが見つかりません（消されたかもしれません）。選び直してください'));
    if (!providers.isEnabled(this.store.settings, ca.agent)) throw new Error(tr('カスタムエージェント「{name}」の {agentLabel} は使わない設定になっています。「設定」の「使うエージェント」でチェックを付けてください', { name: ca.name, agentLabel: agentLabel(ca.agent) }));
    return ca;
  }

  // 使うエージェントか（設定でチェックを付けていなければエラー）
  assertEnabled(agent) {
    if (!providers.isAgent(agent)) throw new Error(tr('知らないエージェントです: {agent}', { agent }));
    if (!providers.isEnabled(this.store.settings, agent)) throw new Error(tr('{agentLabel} は使わない設定になっています。「設定」の「使うエージェント」でチェックを付けてください', { agentLabel: agentLabel(agent) }));
  }

  // アプリが頼む作業（比較・スキルの提案など）を任せるエージェント。元のカードのエージェントが使えるならそれ、なければ最初から選んでおくエージェント
  helperAgent(src) {
    const s = this.store.settings;
    const a = src && !src.relay ? agentOf(src) : null;
    return a && providers.isEnabled(s, a) ? a : providers.defaultAgentOf(s);
  }

  createCard({ title, prompt, issue, session, skill, agent, model, persona, relay, compete, fromChat, parsed, readOnly, repoPath, skipSpecCheck, scheduleId, scheduleTitle, slack, planReview, priority }) {
    const s = this.store.settings;
    const repo = this.targetRepo(repoPath);
    if (!repo) throw new Error(tr('先にリポジトリを選んでください'));
    if (!prompt || !prompt.trim()) throw new Error(tr('指示を入力してください'));
    if (agent) this.assertEnabled(agent);
    const noGit = isNoGitRepo(s, repo);
    if (readOnly && compete) throw new Error(tr('ソースを変更しないタスクでは、競争は使えません。ほかのエージェントを選んでください'));
    if (noGit && compete) throw new Error(tr('git で管理していないフォルダでは、競争は使えません（候補ごとに別の作業場所を作れないため）。ほかのエージェントを選んでください'));
    const card = {
      id: crypto.randomBytes(4).toString('hex'),
      title: (title && title.trim()) || truncate(prompt.trim().split('\n')[0], 40),
      prompt: prompt.trim(),
      status: 'todo',
      repoPath: repo,
      createdAt: Date.now(),
      permissions: [],
      alwaysAllow: [],
      logs: [],
    };
    if (scheduleId) {
      card.scheduleId = scheduleId;
      card.scheduleTitle = String(scheduleTitle || '').trim() || card.title;
    }
    if (slack) card.slack = slack;
    // 優先度は「中」のときは持たない（前からのカードと同じ）
    if (Priority.clean(priority) !== Priority.DEFAULT) card.priority = Priority.clean(priority);
    if (noGit) card.noGit = true;
    // ソースを変更しないタスク: git なしのフォルダと同じく、worktree・ブランチ・コミット・マージを使わず、
    // リポジトリのフォルダでそのまま動かす。終わったら確かめて「完了にする」で完了にする
    if (readOnly) {
      card.noGit = true;
      card.readOnly = true;
    }
    if (issue) card.issue = IssueRef.cleanIssue(issue);
    card.agent = agent || providers.defaultAgentOf(s);
    if (model && !relay) card.model = cleanModel(model);
    if (persona && !relay) card.persona = persona;
    if (relay) card.relay = relay;
    if (compete) card.compete = compete;
    card.sessions = [];
    // 会話の続きとして作るとき: Claude Code どうしなら会話そのものを引き継ぎ（フォーク）、
    // それ以外（エージェントが違う・Claude Code 以外）は会話のやりとりを最初の指示に添えて渡す
    // 完了したタスクからは、会話そのものは引き継がない（作業フォルダが違う）。やりとりを指示に添えて渡す
    const fromSession = fromChat && session && session.id && session.id === fromChat.sessionId;
    if (fromChat && !(fromSession && isChat(fromChat) && card.agent === 'claude' && agentOf(fromChat) === 'claude')) {
      card.chatContext = buildChatContext(fromChat);
      card.fromChat = fromChat.id;
      if (fromSession) session = null;
    }
    // 既存の会話（Claude Code の会話）を引き継げるのは Claude Code だけ
    if (session && session.id && card.agent === 'claude') this.applySession(card, session);
    card.skill = cleanSkill(skill);
    // 内容が詰まっていなければ、開発を始める前にエージェントと対話して仕様を詰める
    if (!skipSpecCheck && this.store.repoSettings(repo).specCheck !== false) card.specState = 'checking';
    // 計画を見てから実装させる（プロジェクトの設定 planGate で、挟むタスクを決める）。
    // 人が見ないで動くもの（予約で自動で始めるもの）・ソースを変えないもの・Pipeline・競争には挟まない
    // 完了まで自動で進める（プロジェクトの設定 autopilot）: 開発が始まってからは人を待たないので、計画の確認も挟まない
    if (this.autopilotFor(repo, { readOnly, noGit, relay, compete })) card.autopilot = Autopilot.newState();
    if (!skipSpecCheck && !readOnly && !relay && !compete && !card.autopilot) {
      const text = [card.title, card.prompt, issue && issue.title, issue && issue.body].filter(Boolean).join('\n');
      const g = PlanGate.decide({ mode: this.store.repoSettings(repo).planGate, flagged: !!planReview, text });
      if (g) card.planGate = { state: 'planning', reason: g.reason, risk: g.risk, round: 0 };
    }
    // タスクに合わせてモデルを選ぶ（設定がオンで、モデルを選ばなかったとき）: 仕様の確認で作業の種類を答えてもらう
    if (card.specState === 'checking' && !card.model && !relay && !compete && !readOnly && this.store.repoSettings(repo).autoModel === true) card.autoModel = { state: 'judging' };
    this.saveCardAttachments(card, parsed);
    // キャラクターは作ったときに決めて残す（開き直しても同じ。前からのタスクには付けない）
    card.character = AgentSprite.randomCharacter();
    this.store.cards.push(card);
    this.changed(card);
    return card;
  }

  // プロジェクトの設定「エージェントに必ず TODO リストを作ってもらう」（既定は OFF）
  requireTodos(c) {
    return !!c && this.store.repoSettings(c.repoPath).requireTodos === true;
  }

  // エージェント自身による画面での動作確認（src/agent-verify.js）を、このタスクで使えるか。
  // プロジェクトの設定が ON で、worktree を作るタスクだけ（会話・ソースを変えないタスク・Git の無いフォルダは使わない）
  verifyEnabled(c) {
    if (!c || isChat(c) || isNoGit(c) || c.readOnly || !c.repoPath) return false;
    return this.store.repoSettings(c.repoPath).agentVerify === true;
  }

  // カードのエージェントに合わせて、指示にスキルを付ける。
  // 設定でそのエージェントのスキルを止めていれば付けない。スキルの SKILL.md は、そのエージェントが読む置き場所から探す
  skillPrompt(c, skill, prompt) {
    const agent = agentOf(c);
    if (!skill || !skillsEnabledFor(this.store.settings, agent)) return prompt;
    const name = String(skill).replace(/^\//, '');
    let info = null;
    try {
      const repo = c.repoPath || this.store.settings.repoPath;
      const inWsl = !!wsl.parseWslPath(repo || '');
      info = listSkills(repo, { agent }).find((x) => x.name === name && (!inWsl || x.rel)) || null;
    } catch {
      info = null;
    }
    return promptWithSkill(agent, name, prompt, info);
  }

  // デザインの説明を添える（src/design-ref.js）。画面の比較が ON なら、あとでアプリが比べることも伝える
  withDesign(c, body) {
    const rs = this.store.repoSettings(c.repoPath);
    const pages = require('./visual-compare').parsePages(rs.visualComparePages);
    const designs = DesignRef.designsOf(c, pages);
    if (!designs.length) return body;
    const compare = rs.visualCompare === true && !!String(rs.runScript || '').trim();
    return DesignRef.withDesignNote(body, designs, { compare, toAgentPath: wsl.parseWslPath(c.repoPath || '') ? (p) => wsl.toLinux(p) : undefined });
  }

  // 最初の指示（スキル・Pipelineの担当の説明を付けたもの）
  firstPrompt(c) {
    // 仕様の確認中は、開発を始める前に内容が足りているかを判断してもらう指示を付ける
    let body = this.withAttachments(c, withChatContext(c.chatContext, c.prompt), c.attachments);
    // デザイン（指示に付けた画像・Figma のリンク）があれば、それに合わせて作ってもらう
    if (!isChat(c)) body = this.withDesign(c, body);
    // サブタスクが決まっていれば順番を決めてもらい、決まっていなければ、分けたほうがよいときに提案してもらう
    if (c.subtasks && c.subtasks.phase === 'plan') body = Subtasks.withPlanNote(c.subtasks.items, body);
    // 提案は、開発を始める前の相談（仕様の確認）の一部として頼む
    else if (inSpecCheck(c) && this.canHaveSubtasks(c) && !c.subtasks && !PlanGate.isPlanning(c)) body = Subtasks.withProposeNote(body);
    // 指示にエージェントの名前が出てくれば、その作業を指定のエージェントに委託してもらう（「ここは codex-astra でやって」）
    if (this.canHaveSubtasks(c) && !c.readOnly && (!c.subtasks || c.subtasks.phase === 'done')) body = this.withDelegate(c, c.prompt, body);
    if (c.readOnly) body = withReadOnlyNote(body);
    if (!isChat(c)) body = withProgressNote(body, this.requireTodos(c));
    // 人の手が必要な作業（本番の環境変数・マイグレーション・管理画面の設定など）を書き出してもらう
    if (!isChat(c)) body = HumanTasks.withHumanTasksNote(body);
    // 完了の条件のチェックリスト（始めるときに書き出し、終わるときに満たした／未確認と根拠を付けてもらう）
    if (!isChat(c)) body = DoneChecklist.withChecklistNote(body);
    // このリポジトリで学んだこと（.worktree-kanban/notes.md）を添える
    if (!isChat(c) && !isNoGit(c) && this.store.repoSettings(c.repoPath).learnNotes !== false) body = Learnings.withNotes(body, Learnings.readNotes(c.repoPath));
    // 設計の判断の記録（ADR）の題名と場所の一覧を添える（新しいものから 30 件まで）
    if (!isChat(c) && !isNoGit(c)) {
      const rs = this.store.repoSettings(c.repoPath);
      if (rs.adr !== false) body = Adr.withAdrs(body, Adr.listRepoAdrs(c.repoPath, rs.adrDir));
    }
    // このリポジトリの地図（.worktree-kanban/map.md）を、作業の前提としていちばん前に添える（ADR の一覧より前）
    if (!isChat(c) && !isNoGit(c) && this.usesRepoMap(c.repoPath)) body = RepoMap.withMap(body, RepoMap.readMap(c.repoPath));
    let core = inSpecCheck(c) ? this.withKindCheck(c, withSpecCheck(body)) : body;
    // 計画を見てから実装させるタスク: 実装の前に計画を出して止まってもらう
    if (PlanGate.isPlanning(c)) core = PlanGate.withPlanNote(core, this.planContext(c));
    const p = this.skillPrompt(c, c.skill, providers.withPersona(c.persona, core));
    return c.relay && !isChat(c) ? buildRelayFirstPrompt(c, p) : p;
  }

  // ---------- オーケストレーション ----------

  // 工程が終わったとき: フローの線をたどって、次に動かすところ（分岐・ループの行き先）を決める
  // （Pipelineを終えたあとの追加指示では、もう次の工程へは進まない）
  // @returns {{ to?: number|null, parallel?: object, join?: boolean, stop?: string, limitMsg?: string }|null} Pipelineでなければ null
  relayNextStep(c) {
    if (!c.relay || isChat(c) || c.relay.done || c.relay.waiting) return null;
    const r = c.relay;
    const st = r.steps[r.index];
    const plan = relayPlan(c);
    r.lastResult = plan.result;
    if (plan.judge) {
      const where = plan.branch ? ` → ${relayTargetLog(c, plan.branch.edge)}` : '';
      if (plan.missing) this.log(c, 'system',tr('Pipeline: 工程「{label}」の返事に判定の値（[[RESULT:値]]）がなかったので、分岐「{label2}」の「どれにも合わないとき」の線へ進みます{where}', { label: st.label, label2: plan.judge.node.label, where }));
      else this.log(c, 'system', plan.branch && plan.branch.edge.value && FlowModel.normValue(plan.branch.edge.value) === plan.result ? tr('Pipeline: 工程「{label}」の判定は「{result}」でした{where}', { label: st.label, result: plan.result, where }) : plan.branch ? tr('Pipeline: 工程「{label}」の判定は「{result}」でした（どの期待値にも合わないので「どれにも合わないとき」の線へ）{where}', { label: st.label, result: plan.result, where }) : tr('Pipeline: 工程「{label}」の判定は「{result}」でした', { label: st.label, result: plan.result }));
    }
    if (plan.kind === 'nomatch') {
      const vals = plan.judge ? plan.judge.options.map((o) => o.value).join(' / ') : '';
      const msg = tr('分岐「{label}」で、判定の値「{result}」に合う線がないので止まりました（期待値: {vals}）。追加指示で判定の値を書き直してもらうか、フローチャートに「どれにも合わないとき」の線を足してください', { label: plan.node.label, result: plan.result || tr('（なし）'), vals: vals || tr('なし') });
      this.log(c, 'error', tr('Pipeline: {msg}', { msg }));
      return { stop: msg };
    }
    r.counts = plan.counts;
    if (plan.kind === 'step') return { to: relayStepIndex(c, plan.node.id) };
    if (plan.kind === 'parallel') return { parallel: plan.node };
    if (plan.kind === 'join') return { join: true };
    if (plan.kind === 'limit') {
      const back = FlowModel.nodeOf(r.flow, plan.edge.to);
      // 並列の枝の中のループが上限に達したら、その時点の変更で合流する（Pipelineは止めない）
      if (r.branchOf) {
        r.limitReached = true;
        this.log(c, 'error',tr('Pipeline: 「{v}」へ戻れる上限（{maxLoops}回）に達したので、この枝はここまでの変更で合流します', { v: FlowModel.labelOf(back), maxLoops: plan.edge.maxLoops }));
        return { join: true, limitMsg: tr('並列の枝「{label}」がループの上限に達したので、ここまでの変更で合流します', { label: r.branchOf.label }) };
      }
      r.done = true;
      r.limitReached = true;
      const limitMsg = tr('「{label}」へ戻れる上限（{max}回）に達したので、Pipelineを終えてレビューに回しました。差分と最後の報告を確かめてください', { label: FlowModel.labelOf(back), max: plan.edge.maxLoops });
      this.log(c, 'error', tr('Pipeline: {msg}', { msg: limitMsg }));
      return { to: null, limitMsg };
    }
    r.done = true;
    return { to: null };
  }

  // 終わった工程を、ワークフローの記録に残す
  recordRelayStep(c) {
    const r = c.relay;
    const from = r.index;
    const cost = Math.max(0, (c.costUsd || 0) - (r.stepCostStart || 0));
    const entry = { index: from, run: relayRunNo(c, from), agent: agentOf(c), sessionId: c.sessionId || null, report: truncate(c.lastText || c.lastMessage || '', 4000), startedAt: r.stepStartedAt || null, at: Date.now(), costUsd: cost };
    if (r.lastResult) entry.result = r.lastResult;
    if (c.persona) entry.persona = { name: c.persona.name, icon: c.persona.icon, color: c.persona.color };
    r.history = [...(r.history || []), entry];
    r.lastResult = null;
  }

  // Pipelineの次の工程（to。省略したら次の番号）へ進める（同じ worktree のまま、次のエージェントで新しい会話を始める）
  // record: false なら、今の工程の記録は残さない（合流のあとなど、このカードで工程を動かしていないとき）
  advanceRelay(c, to, { record = true } = {}) {
    const r = c.relay;
    if (record) this.recordRelayStep(c);
    r.index = to === undefined ? r.index + 1 : to;
    // ワークフロー表示のため、工程ごとの開始時刻と、開始したときの金額を残す
    r.stepStartedAt = null;
    r.stepCostStart = c.costUsd || 0;
    const st = r.steps[r.index];
    c.agent = st.agent;
    if (st.model) c.model = st.model;
    else delete c.model;
    if (st.persona) c.persona = st.persona;
    else delete c.persona;
    c.sessionId = null;
    c.forkNext = false;
    delete c.todos; // TODO リストは工程（エージェント）ごと
    delete c.progressReport;
    const n = relayRunNo(c, r.index);
    this.log(c, 'system', n > 1 ? tr('Pipeline: 工程 {i}/{total}「{label}」（{n}回目）を {who} に引き継ぎます', { i: r.index + 1, total: r.steps.length, label: st.label, n, who: whoLabel(st.agent, st.persona) }) : tr('Pipeline: 工程 {i}/{total}「{label}」を {who} に引き継ぎます', { i: r.index + 1, total: r.steps.length, label: st.label, who: whoLabel(st.agent, st.persona) }));
    const stepPrompt = buildRelayStepPrompt(c, r.index, { requireTodos: this.requireTodos(c) });
    this.enqueue(c, c.readOnly ? withReadOnlyNote(stepPrompt) : stepPrompt);
  }

  /**
   * 並列: 枝ごとに、今のブランチから分けた worktree の「枝のタスク」を作って同時に動かす。
   * このカードは、すべての枝が合流まで来るのを待つ（tryJoin でマージして先へ進む）
   * git で管理していないフォルダでは枝ごとの作業場所を作れないので、枝のタスクを同じフォルダで1本ずつ順に動かす
   * （前の枝が合流まで来たら、tryJoin が次の枝を始める。マージはしない）
   */
  forkParallel(c, node, { record = true } = {}) {
    const r = c.relay;
    if (record) this.recordRelayStep(c);
    const info = FlowModel.parallelInfo(r.flow, node.id);
    r.waiting = { node: node.id, join: info.join, children: [], merged: [], at: Date.now() };
    r.stepStartedAt = null;
    const kids = info.branches.map((b, k) => this.createBranchCard(c, node, info.join, k, relayStepIndex(c, b.edge.to)));
    r.waiting.children = kids.map((k) => k.id);
    const join = FlowModel.nodeOf(r.flow, info.join);
    const names = Subtasks.joinQuoted(kids.map((k) => k.relay.branchOf.label));
    if (isNoGit(c)) {
      this.log(c, 'system', tr('Pipeline: 並列「{label}」の {n} 本の枝（{names}）を、このフォルダで1本ずつ順に動かします（git で管理していないので、枝ごとに別の作業場所を作れないため）。すべての枝が終わったら、合流「{join}」の先へ進みます', { label: node.label, n: kids.length, names, join: FlowModel.labelOf(join) }));
      this.changed(c);
      this.startNextFolderBranch(c);
      return;
    }
    this.log(c, 'system', tr('Pipeline: 並列「{label}」で、{n} 本の枝（{names}）を別々の worktree で同時に動かします。すべての枝が終わったら、合流「{join}」でこのブランチにマージします', { label: node.label, n: kids.length, names, join: FlowModel.labelOf(join) }));
    this.changed(c);
    for (const k of kids) {
      this.log(k, 'system',tr('Pipeline: 「{title}」の並列「{label}」の枝 {v} です。ブランチ {branch} から分けた worktree で動かします', { title: c.title, label: node.label, v: k.relay.branchOf.index + 1, branch: c.branch }));
      this.enqueue(k, buildRelayStepPrompt(k, k.relay.index, { requireTodos: this.requireTodos(k) }));
    }
  }

  // git で管理していないフォルダの並列: まだ始めていない次の枝を1本だけ始める（動いている・止まっている枝があれば待つ）
  // @returns {boolean} 次の枝を始めたか、まだ合流まで来ていない枝があるとき true
  startNextFolderBranch(p) {
    const w = p.relay && p.relay.waiting;
    if (!w) return false;
    const kids = w.children.map((cid) => this.store.card(cid)).filter(Boolean);
    if (kids.some((k) => !k.relay.atJoin && k.status !== 'todo')) return true;
    const next = kids.find((k) => k.status === 'todo');
    if (!next) return false;
    const v = next.relay.branchOf.index + 1;
    this.log(next, 'system', tr('Pipeline: 「{title}」の並列「{label}」の枝 {v} です。git で管理していないので、このフォルダでそのまま動かします（前の枝の変更も残っています）', { title: p.title, label: FlowModel.labelOf(FlowModel.nodeOf(p.relay.flow, w.node)), v }));
    this.log(p, 'system', tr('Pipeline: 並列の枝「{label}」を始めます', { label: next.relay.branchOf.label }));
    const prompt = buildRelayStepPrompt(next, next.relay.index, { requireTodos: this.requireTodos(next) });
    this.enqueue(next, next.readOnly ? withReadOnlyNote(prompt) : prompt);
    return true;
  }

  // 並列の枝のタスク（ボードに出す。質問・失敗のときは、このカードから答える・直す）
  createBranchCard(parent, node, join, k, index) {
    const st = parent.relay.steps[index];
    const card = {
      id: crypto.randomBytes(4).toString('hex'),
      title: tr('{title} [枝{n}: {label}]', { title: parent.title, n: k + 1, label: st.label }),
      prompt: parent.prompt,
      status: 'todo',
      repoPath: parent.repoPath,
      createdAt: Date.now(),
      permissions: [],
      alwaysAllow: [],
      logs: [],
      sessions: [],
      agent: st.agent,
      ...(st.model ? { model: st.model } : {}),
      ...(st.persona ? { persona: st.persona } : {}),
      skill: parent.skill || null,
      flowBase: parent.branch,
      relay: {
        flow: parent.relay.flow,
        steps: parent.relay.steps,
        index,
        history: [...(parent.relay.history || [])],
        counts: {},
        stepCostStart: 0,
        branchOf: { parent: parent.id, node: node.id, join, index: k, label: st.label, histStart: (parent.relay.history || []).length },
      },
    };
    if (parent.attachments) card.attachments = parent.attachments;
    // git で管理していないフォルダ（ソースを変更しないタスクも）は、枝も同じフォルダでそのまま動かす
    if (isNoGit(parent)) {
      card.noGit = true;
      delete card.flowBase;
      if (parent.readOnly) card.readOnly = true;
    }
    // キャラクターは作ったときに決めて残す（開き直しても同じ。前からのタスクには付けない）
    card.character = AgentSprite.randomCharacter();
    this.store.cards.push(card);
    this.changed(card);
    return card;
  }

  // 並列の枝のタスクの、待っている親のカード
  relayParentOf(c) {
    const b = c && c.relay && c.relay.branchOf;
    const p = b && this.store.card(b.parent);
    return p && p.relay && p.relay.waiting && p.relay.waiting.children.includes(c.id) ? p : null;
  }

  /**
   * 合流: 並列の枝がすべて合流まで来たら、枝のブランチを順にこのカードの worktree にマージして、合流の先へ進む。
   * コンフリクトしたら止めて知らせる（解消すると、残りの枝のマージと先の工程へ進む）
   */
  async tryJoin(id) {
    const p = this.store.card(id);
    if (!p || !p.relay || !p.relay.waiting || this.shuttingDown) return;
    if (p.status === 'running' || p.status === 'queued' || p.conflict) return;
    this.joining = this.joining || new Set();
    if (this.joining.has(id)) return;
    const r = p.relay;
    const w = r.waiting;
    const kids = w.children.map((cid) => this.store.card(cid));
    if (kids.some((k) => !k)) {
      p.status = 'failed';
      p.error = tr('並列の枝のタスクが削除されたので、合流できません。このタスクを削除して、もう一度Pipelineで作り直してください');
      this.log(p, 'error', p.error);
      this.changed(p);
      return;
    }
    // git なしのフォルダは枝を1本ずつ動かすので、前の枝が合流まで来たら次の枝を始める
    if (isNoGit(p) && this.startNextFolderBranch(p)) return;
    if (!kids.every((k) => k.relay.atJoin && k.status === 'review')) return;
    this.joining.add(id);
    try {
      const join = FlowModel.nodeOf(r.flow, w.join);
      for (const k of kids) {
        if (w.merged.includes(k.id)) continue;
        // git なしのフォルダは、枝の変更がもう同じフォルダにあるのでマージしない
        if (isNoGit(p)) {
          w.merged.push(k.id);
          continue;
        }
        const label = k.relay.branchOf.label;
        await this.holdHumanEdits(p);
        try {
          await git.merge(p.worktreePath, k.branch, `Merge parallel branch: ${label} (${k.branch})`, p.branch);
          await this.markWorktree(p);
        } catch (err) {
          if (!err.conflictFiles) throw err;
          // 解消の画面（エージェントに頼む・自分で直す）は、マージ先と同じものを使う。解消したら markResolved から続ける
          p.conflict = { target: k.branch, files: err.conflictFiles, join: k.id, at: Date.now() };
          p.conflictResolved = null;
          p.status = 'failed';
          p.error = tr('合流「{join}」で、並列の枝「{label}」のマージがコンフリクトしました（{files}）。解消すると、残りの枝のマージと次の工程へ進みます', { join: FlowModel.labelOf(join), label, files: err.conflictFiles.join(', ') });
          this.log(p, 'error', p.error);
          this.notify(p, 'conflict', tr('合流でコンフリクト: {title}', { title: p.title }), p.error);
          return;
        }
        w.merged.push(k.id);
        this.log(p, 'system',tr('Pipeline: 並列の枝「{label}」の変更をマージしました（{branch}）', { label, branch: k.branch }));
      }
      // すべてマージできた: 枝の記録を引き取って、枝のタスクを片付ける
      for (const k of kids) {
        const from = k.relay.branchOf.histStart || 0;
        for (const h of (k.relay.history || []).slice(from)) r.history.push({ ...h, branch: k.relay.branchOf.label });
      }
      r.waiting = null;
      r.lastResult = null;
      p.error = null;
      if (isNoGit(p)) this.log(p, 'system', tr('Pipeline: 合流「{v}」で、{length} 本の枝がすべて終わりました', { v: FlowModel.labelOf(join), length: kids.length }));
      else this.log(p, 'system',tr('Pipeline: 合流「{v}」で、{length} 本の枝をすべてマージしました', { v: FlowModel.labelOf(join), length: kids.length }));
      for (const k of kids) await this.discard(k.id).catch((err) => this.log(p, 'error',tr('枝のタスク「{title}」を片付けられませんでした: {message}', { title: k.title, message: err.message })));
      const plan = FlowModel.route(r.flow, w.join, { counts: r.counts });
      r.counts = plan.counts;
      if (plan.kind === 'step') return this.advanceRelay(p, relayStepIndex(p, plan.node.id), { record: false });
      if (plan.kind === 'parallel') return this.forkParallel(p, plan.node, { record: false });
      r.done = true;
      p.status = 'review';
      if (plan.kind === 'limit') {
        r.limitReached = true;
        const msg = tr('「{label}」へ戻れる上限（{max}回）に達したので、Pipelineを終えてレビューに回しました', { label: FlowModel.labelOf(FlowModel.nodeOf(r.flow, plan.edge.to)), max: plan.edge.maxLoops });
        this.log(p, 'error', tr('Pipeline: {msg}', { msg }));
        this.notify(p, 'review', tr('ループの上限: {title}', { title: p.title }), msg);
      } else this.notify(p, 'review', tr('レビュー待ち: {title}', { title: p.title }), isNoGit(p) ? tr('並列の枝がすべて終わって、Pipelineが終わりました。フォルダの中身を確かめてください') : tr('並列の枝をすべてマージして、Pipelineが終わりました。差分を確かめてください'));
    } catch (err) {
      p.status = 'failed';
      p.error = tr('合流に失敗しました: {message}', { message: err.message });
      this.log(p, 'error', p.error);
      this.notify(p, 'failed', tr('失敗: {title}', { title: p.title }), p.error);
    } finally {
      this.joining.delete(id);
      if (this.store.card(id)) this.changed(p);
      this.pump();
    }
  }

  // ---------- サブタスク ----------
  // 親のタスクのブランチから分けた worktree でサブタスクを動かし、終わったものから親のブランチにマージする（src/subtasks.js）

  // ---------- 作業の委託 ----------
  // 指示で「ここは codex-astra でやって」のようにエージェントを指定されたら、その作業をサブタスクにして、指定のエージェントで動かす

  // 委託できるエージェント: 使うエージェントと、元の CLI が使う設定のカスタムエージェント
  delegateChoices(repoPath) {
    const s = this.store.settings;
    const plain = providers.enabledAgents(s).map((a) => {
      const model = providers.agentModel(s, a);
      return { ref: a, agent: a, names: [a, agentLabel(a), agentShort(a)], label: agentLabel(a), detail: model ? `モデル: ${model}` : '' };
    });
    const custom = this.customAgents(repoPath)
      .filter((ca) => providers.isEnabled(s, ca.agent))
      .map((ca) => ({
        ref: `custom:${ca.id}`,
        agent: ca.agent,
        names: [ca.name],
        label: `カスタムエージェント「${ca.name}」`,
        detail: [agentLabel(ca.agent), ca.model ? `モデル: ${ca.model}` : '', ca.description ? truncate(ca.description, 200) : ''].filter(Boolean).join('・'),
      }));
    // カスタムエージェントの名前を先に見る（「codex-astra」を Codex より先に当てる）
    return [...custom, ...plain];
  }

  // 指示にエージェントの名前が出てくれば、委託の指示を付ける（付けたら、返事のサブタスクを確かめずに動かし始める）
  withDelegate(c, text, body, opts) {
    const choices = this.delegateChoices(c.repoPath);
    if (!Subtasks.mentionedAgents(text, choices).length) return body;
    c.delegating = true;
    return Subtasks.withDelegateNote(body, choices, opts);
  }

  /**
   * サブタスクの delegate（エージェントの返事の agent）を、動かすエージェントにする
   * 「codex」などの ID・「custom:<ID>」のほか、名前（「codex-astra」「Codex CLI」）でもよい
   * @returns {{ ref: string, agent: string, model: string, persona: object|null, name: string }|null} 見つからない・使わない設定なら null
   */
  resolveDelegate(ref, repoPath, model = '') {
    const v = String(ref || '').trim();
    if (!v) return null;
    const s = this.store.settings;
    const cas = this.customAgents(repoPath);
    const k = Subtasks.normName(v);
    const ca = providers.isCustomRef(v) ? providers.findCustomAgent(cas, v) : cas.find((x) => Subtasks.normName(x.name) === k) || null;
    if (ca) return providers.isEnabled(s, ca.agent) ? { ref: `custom:${ca.id}`, agent: ca.agent, model: ca.model || '', persona: providers.personaOf(ca), name: ca.name } : null;
    const a = providers.AGENT_IDS.find((id) => [id, agentLabel(id), agentShort(id)].some((n) => Subtasks.normName(n) === k));
    if (!a || !providers.isEnabled(s, a)) return null;
    return { ref: a, agent: a, model: cleanModel(model), persona: null, name: agentShort(a) };
  }

  // 返事のサブタスクの delegate を、ID（「codex」「custom:<ID>」）にそろえる。見つからないものは外して（親と同じエージェントにして）ログに出す
  cleanDelegates(c, items) {
    return items.map((x) => {
      if (!x.delegate) return x;
      const d = this.resolveDelegate(x.delegate, c.repoPath, x.model);
      const { delegate, model, ...rest } = x;
      if (!d) {
        this.log(c, 'system', tr('サブタスク「{title}」を任せる「{name}」が、使えるエージェントに見つからないので、{who} で動かします', { title: x.title, name: delegate, who: whoShort(agentOf(c), c.persona) }));
        return rest;
      }
      return { ...rest, delegate: d.ref, ...(d.persona || !d.model ? {} : { model: d.model }) };
    });
  }

  // サブタスクに分けられるタスクか（git のふつうのタスク。Pipeline・競争・会話・サブタスク自身は分けない）
  canHaveSubtasks(c) {
    return !!c && !isChat(c) && !isNoGit(c) && !c.relay && !c.compete && !c.subtaskOf && !c.afterDone;
  }

  // 追加の指示で、サブタスクに分けることを提案してもらえるか（worktree があり、動いているサブタスクがないとき）
  canFollowWithSubtasks(c) {
    return this.canHaveSubtasks(c) && !c.readOnly && !!c.worktreePath && (!c.subtasks || c.subtasks.phase === 'done');
  }

  // サブタスクのカードの、親のカード
  subtaskParentOf(c) {
    const b = c && c.subtaskOf;
    const p = b && this.store.card(b.parent);
    return p && p.subtasks && p.subtasks.items.some((x) => x.cardId === c.id) ? p : null;
  }

  defaultSubtaskMerge(c) {
    return Subtasks.cleanMergeMode(this.store.repoSettings(c.repoPath).subtaskMerge);
  }

  // 実行が終わったとき: 返事のサブタスクの印を見る
  // @returns {'started'|'proposed'|null} started: 順番が決まって動かし始める / proposed: 分けて進めることの提案
  takeSubtaskPlan(c) {
    const plan = c.lastSubtaskPlan;
    c.lastSubtaskPlan = null;
    c.lastSubtasksMarked = false;
    if (!this.canHaveSubtasks(c) || c.specState === 'pending') return null;
    const st = c.subtasks;
    // 委託: ユーザーが指示でエージェントを指定した。確かめずに（1個でも）動かし始める
    const delegating = !!c.delegating;
    if (!(c.awaitingReply && !plan)) delete c.delegating; // 質問で止まったときは、答えてもらってから委託できるように残す
    if (delegating && plan && (!st || st.phase === 'done') && c.worktreePath && !c.readOnly) {
      const list = this.cleanDelegates(c, plan);
      if (list.some((x) => x.delegate)) {
        this.applySubtasks(c, list, this.defaultSubtaskMerge(c));
        this.log(c, 'system', tr('指示で指定されたエージェントに作業を任せます（{v}）', { v: list.map((x) => tr('「{title}」→ {who}', { title: x.title, who: this.delegateName(c, x) })).join(tr('・')) }));
        return 'started';
      }
    }
    if (st && st.phase === 'plan') {
      if (!plan && c.awaitingReply) return null; // 質問で止まった: 答えてもらってから
      st.items = Subtasks.applyPlan(st.items, plan);
      st.phase = 'run';
      st.note = truncate(c.lastText || '', 4000);
      if (!plan) this.log(c, 'system',tr('サブタスクの順番が返ってこなかったので、並んでいる順に1つずつ（直列で）進めます'));
      this.log(c, 'system',tr('サブタスク {length} 個を動かし始めます（{v}）。それぞれ、このブランチ {branch} から分けた worktree で動かし、終わったものからこのブランチにマージします', { length: st.items.length, v: Subtasks.describeOrder(st.items), branch: c.branch }));
      return 'started';
    }
    // サブタスクがまだないとき、または前の回のサブタスクがすべて終わったあと（追加の指示で、もう一度分けるとき）
    if ((!st || st.phase === 'done') && plan && plan.length >= 2) {
      // 完了まで自動で進めるとき: 分けるかはエージェントに任せ、提案のまま分けて進める（終わったら自動でマージ）
      if (this.autopilotAnswers(c) && c.worktreePath && !c.readOnly) {
        this.applySubtasks(c, this.cleanDelegates(c, plan), 'auto');
        this.log(c, 'system', tr('完了まで自動: {who} の提案のとおり、サブタスクに分けて進めます', { who: agentShort(agentOf(c)) }));
        return 'started';
      }
      c.subtaskProposal = { items: this.cleanDelegates(c, plan), at: Date.now() };
      return 'proposed';
    }
    return null;
  }

  /**
   * 開始前のタスクのサブタスクを決める（手動で足す・直す・消す）。順番（直列・並列）は、開始したときにエージェントが決める
   * @param {{ items: object[], merge?: 'auto'|'review' }} p  items が空ならサブタスクをやめる
   */
  setSubtasks(id, { items, merge } = {}) {
    const c = this.must(id);
    if (c.status !== 'todo') throw new Error(tr('開始前のタスクだけ、サブタスクを編集できます'));
    if (!this.canHaveSubtasks(c)) throw new Error(tr('このタスクはサブタスクに分けられません（Pipeline・競争・git で管理していないフォルダのタスクと、サブタスク自身は分けられません）'));
    const list = Subtasks.cleanItems(items);
    if (!list.length) {
      if (c.subtasks) this.log(c, 'system',tr('サブタスクをやめて、このタスクのまま進めます'));
      delete c.subtasks;
    } else {
      c.subtasks = { items: list.map((x) => ({ ...x, state: 'pending' })), merge: Subtasks.cleanMergeMode(merge || (c.subtasks && c.subtasks.merge) || this.defaultSubtaskMerge(c)), phase: 'plan' };
      this.log(c, 'system', c.subtasks.merge === 'review' ? tr('サブタスクを {n} 個にしました（終わったら確かめてからマージ）。開始すると、順番を {who} が決めてから動かします', { n: list.length, who: agentShort(agentOf(c)) }) : tr('サブタスクを {n} 個にしました（終わったら自動でマージ）。開始すると、順番を {who} が決めてから動かします', { n: list.length, who: agentShort(agentOf(c)) }));
    }
    this.changed(c);
  }

  /**
   * サブタスクの提案に「サブタスクでやる」と答える
   * @param {{ items?: object[], merge?: 'auto'|'review', createIssues?: boolean }} p
   *   items: 直した一覧（省けば提案のまま） / createIssues: 課題管理サービスにもサブIssue を作って、親の Issue にぶら下げる
   */
  async acceptSubtasks(id, { items, merge, createIssues } = {}) {
    const c = this.must(id);
    if (!c.subtaskProposal) throw new Error(tr('サブタスクの提案はありません'));
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('実行中は選べません'));
    if (!c.worktreePath) throw new Error(tr('worktree がありません'));
    this.accepting = this.accepting || new Set();
    if (this.accepting.has(id)) throw new Error(tr('サブタスクを作っています'));
    const list = Subtasks.cleanItems(items || c.subtaskProposal.items);
    if (!list.length) throw new Error(tr('サブタスクを1つ以上入れてください'));
    const issueProvider = this.issueProvider(c);
    if (createIssues && (!issueProvider || typeof issueProvider.createSubIssue !== 'function')) throw new Error(tr('Issue から作ったタスクで、サブIssue に対応しているサービスだけ、サブIssue を作れます'));
    this.accepting.add(id);
    try {
      if (createIssues) {
        for (const x of list) {
          if (x.issue) continue;
          const parentKey = IssueRef.keyOf(c.issue);
          const made = await this.createSubIssue(c.repoPath, issueArg(c.issue), { title: x.title, body: `${x.prompt}\n\n---\n${tr('Worktree Kanban のサブタスクとして作成しました（親: {key}）。', { key: parentKey })}` });
          x.issue = IssueRef.cleanIssue(this.trackers.normalizeIssue(issueProvider.id, made));
          // 途中で失敗しても、作ったサブIssue は覚えておく（もう一度押したときに二重に作らない）
          c.subtaskProposal.items = list;
          this.log(c, 'system', tr('サブIssue {key}「{title}」を作って、{key2} にぶら下げました', { key: x.issue.key, title: x.title, key2: parentKey }));
        }
      }
      if (!this.store.card(id) || !c.subtaskProposal) return;
      const mode = Subtasks.cleanMergeMode(merge || this.defaultSubtaskMerge(c));
      this.log(c, 'user', mode === 'review' ? tr('サブタスクに分けて進めます（{n} 個・終わったら確かめてからマージ）', { n: list.length }) : tr('サブタスクに分けて進めます（{n} 個・終わったら自動でマージ）', { n: list.length }));
      this.applySubtasks(c, this.cleanDelegates(c, list), mode);
      this.changed(c);
    } catch (err) {
      this.changed(c);
      throw err;
    } finally {
      this.accepting.delete(id);
    }
    await this.advanceSubtasks(id);
  }

  // 決まったサブタスクを親のカードに入れて、動かせる状態にする（動かし始めるのは advanceSubtasks）
  applySubtasks(c, list, mode) {
    const note = truncate(c.lastText || '', 4000);
    let added;
    if (c.subtasks && c.subtasks.phase === 'done') {
      // 前の回のサブタスクがすべて終わったあとの、追加の指示での分け方: 前の回は残したまま、新しい回として足す
      const next = Subtasks.nextRound(c.subtasks, list);
      added = next.items;
      c.subtasks = { ...c.subtasks, items: [...c.subtasks.items, ...added], merge: mode, phase: 'run', note, round: next.round };
      delete c.subtasks.auto;
    } else {
      added = list.map((x) => ({ ...x, state: 'pending' }));
      c.subtasks = { items: added, merge: mode, phase: 'run', note };
    }
    c.subtaskProposal = null;
    c.awaitingReply = false;
    this.log(c, 'system',tr('サブタスク {length} 個を動かし始めます（{v}）。それぞれ、このブランチ {branch} から分けた worktree で動かし、終わったものからこのブランチにマージします', { length: list.length, v: Subtasks.describeOrder(added), branch: c.branch }));
  }

  // サブタスクを動かすエージェントの呼び名（任せる先がなければ親と同じ）
  delegateName(p, item) {
    const d = item.delegate ? this.resolveDelegate(item.delegate, p.repoPath, item.model) : null;
    if (!d) return whoShort(agentOf(p), p.persona);
    return item.model && !d.persona ? `${d.name}（${item.model}）` : d.name;
  }

  // サブタスクの提案に「分けずに進める」と答える
  declineSubtasks(id) {
    const c = this.must(id);
    if (!c.subtaskProposal) throw new Error(tr('サブタスクの提案はありません'));
    c.subtaskProposal = null;
    this.send(id, tr('サブタスクに分けずに、このタスクのまま開発を進めてください（もうサブタスクの提案はしないでください）。'), null, null, { noPropose: true });
  }

  // ---------- 計画を見てから実装させる ----------

  // 計画を作るときの材料: 30（完了の条件のチェックリスト）と 46（リポジトリの地図）があれば渡す
  planContext(c) {
    // 地図を最初の指示に添える設定なら、もう添えてあるので、計画の指示ではそれを使うように言うだけにする
    const mapped = !isNoGit(c) && this.usesRepoMap(c.repoPath) && !!RepoMap.readMap(c.repoPath);
    return { checklist: c.doneChecklist || null, repoMap: mapped || isNoGit(c) ? '' : PlanGate.readRepoMap(c.repoPath), mapIncluded: mapped };
  }

  // 実行が終わったとき: 計画を頼んでいたら、返事に計画の印があるかを見る
  // @returns {'proposed'|null} proposed: 計画が出たので、人の返事を待つ
  takePlan(c) {
    const g = c.planGate;
    const marked = !!c.lastPlanMarked;
    const text = c.lastPlanText || c.lastText || '';
    c.lastPlanMarked = false;
    c.lastPlanText = '';
    if (!g || g.state !== 'planning') return null;
    if (c.specState === 'pending') return null; // 仕様の確認で質問している: 答えてもらってから
    if (marked) {
      g.state = 'pending';
      g.text = PlanGate.cleanPlanText(text);
      g.round = (g.round || 0) + 1;
      g.at = Date.now();
      delete g.feedback;
      return 'proposed';
    }
    if (c.awaitingReply) return null; // 質問で止まった: 答えてもらってから、もう一度計画を頼む
    // 計画を出さずに作業を進めてしまった
    g.state = 'skipped';
    this.log(c, 'system', tr('{who} が計画を出さずに作業を進めました。差分を確かめてください', { who: agentShort(agentOf(c)) }));
    return null;
  }

  // 計画への指摘で作り直してもらう（send から呼ぶ。ログ・指示の組み立ては send がする）
  markPlanRevising(c, feedback) {
    const g = c.planGate;
    g.state = 'planning';
    if (feedback) g.feedback = truncate(String(feedback), 2000);
  }

  assertPlanPending(c) {
    if (!PlanGate.isPlanPending(c)) throw new Error(tr('確かめる計画はありません'));
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('実行中は選べません'));
    this.assertNotRewinding(c);
  }

  /**
   * 計画に「OK」と答えて、実装に進ませる
   * @param {{ text?: string }} p text: 人が書き換えた計画（省けば、出た計画のまま）
   */
  approvePlan(id, { text } = {}) {
    const c = this.must(id);
    this.assertPlanPending(c);
    const g = c.planGate;
    const next = typeof text === 'string' ? PlanGate.cleanPlanText(text) : '';
    if (typeof text === 'string' && !next) throw new Error(tr('計画が空です'));
    const edited = !!next && next !== PlanGate.cleanPlanText(g.text);
    g.state = 'approved';
    g.approvedAt = Date.now();
    g.edited = edited;
    if (edited) g.approvedText = next;
    else delete g.approvedText;
    this.log(c, 'user', edited ? tr('計画を書き換えて OK しました。書き換えた計画で実装を進めてもらいます') : tr('計画を OK しました。この計画で実装を進めてもらいます'));
    const prompt = PlanGate.buildApprovePrompt(edited ? next : g.text, { edited });
    // タスクに合わせてモデルを選ぶ: 計画のときに分かった作業の種類に合うモデルに替えてから実装してもらう
    const am = c.autoModel;
    if (am && am.state === 'judging' && am.kind) {
      am.state = 'choosing';
      c.awaitingReply = false;
      this.changed(c);
      this.startAfterKind(c, { prompt }).catch((err) => {
        this.log(c, 'error', err.message);
        this.pump();
      });
      return;
    }
    this.enqueue(c, prompt, null, { progressFollow: true });
  }

  // 計画に「直す」と答える: 指摘を書いて、計画を作り直してもらう
  revisePlan(id, feedback) {
    const c = this.must(id);
    this.assertPlanPending(c);
    if (!feedback || !String(feedback).trim()) throw new Error(tr('直してほしい点を書いてください'));
    this.send(id, String(feedback).trim(), null, null, { noPropose: true });
  }

  // 計画に「やめる」と答える: 実装はしない（カードはレビュー待ちのまま残る。消すか、追加指示で別の進め方を頼める）
  cancelPlan(id) {
    const c = this.must(id);
    this.assertPlanPending(c);
    c.planGate.state = 'cancelled';
    c.planGate.cancelledAt = Date.now();
    c.awaitingReply = false;
    this.log(c, 'user', tr('計画の段階でやめました'));
    this.log(c, 'system', tr('実装はしていません。いらなければタスクを削除してください。別の進め方を頼むときは、下の欄から追加指示を送ってください'));
    this.changed(c);
  }

  // サブタスクを親のブランチに取り込める状態か（manual: ユーザーが確かめて取り込むときは、失敗で終わったものも取り込める）
  subtaskReady(k, { manual = false } = {}) {
    if (!k || !k.worktreePath || !k.branch) return false;
    if (!(k.status === 'review' || (manual && k.status === 'failed'))) return false;
    return !k.awaitingReply && !inSpecCheck(k) && !k.conflict && !k.interrupted && !(k.questions || []).length && !(k.permissions || []).length;
  }

  // 確かめたサブタスクを、親のタスクのブランチに取り込む（「確かめてからマージ」のとき）
  async approveSubtask(id) {
    const k = this.must(id);
    const p = this.subtaskParentOf(k);
    if (!p) throw new Error(tr('このタスクはサブタスクではありません'));
    if (!this.subtaskReady(k, { manual: true })) throw new Error(tr('このサブタスクは、まだ取り込める状態ではありません（作業中・質問への回答待ち・コンフリクトなど）'));
    const item = p.subtasks.items.find((x) => x.cardId === k.id);
    if (!(p.subtasks.merge === 'review' || (item && item.manual))) throw new Error(tr('このサブタスクは、終わったら自動で親のブランチにマージします'));
    k.subtaskOf.approved = true;
    this.log(k, 'system',tr('親のタスク「{title}」のブランチに取り込みます', { title: p.title }));
    this.changed(k);
    await this.advanceSubtasks(p.id);
  }

  // サブタスクを始める: 親のブランチから分けた worktree のカードを作って動かす（ボードには出さず、親のカードにまとめて出す）
  startSubtask(p, item) {
    // 任せるエージェントが決まっていれば、そのエージェント（カスタムエージェントなら CLI・モデル・プロフィール）で動かす
    const d = item.delegate ? this.resolveDelegate(item.delegate, p.repoPath, item.model) : null;
    if (item.delegate && !d) this.log(p, 'system', tr('サブタスク「{title}」を任せる「{name}」が見つからないか、使わない設定になっているので、{who} で動かします', { title: item.title, name: item.delegate, who: whoShort(agentOf(p), p.persona) }));
    const who = d ? { agent: d.agent, model: d.model, persona: d.persona } : { agent: agentOf(p), model: p.model, persona: p.persona };
    const card = {
      id: crypto.randomBytes(4).toString('hex'),
      title: `${p.title} › ${item.title}`,
      prompt: Subtasks.buildChildPrompt(p, item),
      status: 'todo',
      repoPath: p.repoPath,
      createdAt: Date.now(),
      permissions: [],
      alwaysAllow: [],
      logs: [],
      sessions: [],
      agent: who.agent,
      ...(who.model ? { model: who.model } : {}),
      ...(who.persona ? { persona: who.persona } : {}),
      skill: null,
      flowBase: p.branch,
      subtaskOf: { parent: p.id, key: item.key },
    };
    // キャラクターは作ったときに決めて残す（開き直しても同じ。前からのタスクには付けない）
    card.character = AgentSprite.randomCharacter();
    this.store.cards.push(card);
    item.cardId = card.id;
    item.state = 'running';
    if (d) this.log(p, 'system', tr('サブタスク「{title}」を {who} に任せて始めます', { title: item.title, who: this.delegateName(p, item) }));
    else this.log(p, 'system',tr('サブタスク「{title}」を始めます', { title: item.title }));
    const check = p.subtasks.merge === 'review' || item.manual;
    this.log(card, 'system', check ? tr('「{title}」のサブタスクです。ブランチ {branch} から分けた worktree で動かし、終わったら、確かめてから（「取り込む」を押してから）親のブランチにマージします', { title: p.title, branch: p.branch }) : tr('「{title}」のサブタスクです。ブランチ {branch} から分けた worktree で動かし、終わったら親のブランチにマージします', { title: p.title, branch: p.branch }));
    this.changed(card);
    this.start(card.id);
  }

  // マージできたサブタスクを片付ける（報告は親のカードに残す）
  // 個別に開始したサブタスクは、マージしてもレビューの列に残す（完了へはドラッグで動かす。マージは状態を変えるきっかけにしない）
  async settleSubtaskMerge(p, item, k) {
    item.state = item.manual ? 'review' : 'merged';
    item.merged = true;
    item.mergedAt = Date.now();
    if (!k) return;
    item.branch = k.branch;
    item.report = truncate(k.lastText || k.lastMessage || '', 4000);
    item.costUsd = k.costUsd || 0;
    item.agent = agentOf(k);
    await this.discard(k.id).catch((err) => this.log(p, 'error',tr('サブタスクのカード「{title}」を片付けられませんでした: {message}', { title: k.title, message: err.message })));
  }

  /**
   * サブタスクを先へ進める（終わったものを親のブランチにマージし、始められるものを始め、すべて終わったら親に仕上げを頼む）。
   * 同じ親では1つずつ動かす（動いている間に呼ばれたら、終わってからもう一度動かす）
   */
  async advanceSubtasks(id) {
    const p = this.store.card(id);
    if (!p || !p.subtasks || p.subtasks.phase !== 'run' || this.shuttingDown) return;
    this.subAdvancing = this.subAdvancing || new Map();
    if (this.subAdvancing.has(id)) {
      this.subAdvancing.set(id, true);
      return;
    }
    this.subAdvancing.set(id, false);
    try {
      await this.advanceSubtasksOnce(p);
    } catch (err) {
      if (this.store.card(id)) {
        p.error = tr('サブタスクを進められませんでした: {message}', { message: err.message });
        this.log(p, 'error', p.error);
        this.notify(p, 'failed', tr('失敗: {title}', { title: p.title }), p.error);
      }
    } finally {
      const again = this.subAdvancing.get(id);
      this.subAdvancing.delete(id);
      if (this.store.card(id)) this.changed(p);
      if (again) setImmediate(() => this.advanceSubtasks(id));
      this.pump();
    }
  }

  async advanceSubtasksOnce(p) {
    const st = p.subtasks;
    if (p.status === 'running' || p.status === 'queued' || p.conflict) return;
    if (!p.worktreePath) throw new Error(tr('親のタスクの worktree がありません'));
    // 終わったサブタスクを、親のブランチに1つずつマージする
    for (const item of st.items) {
      if (item.state !== 'running') continue;
      const k = item.cardId && this.store.card(item.cardId);
      if (!k) {
        item.state = 'skipped';
        this.log(p, 'system',tr('サブタスク「{title}」のカードが見つからないので、マージせずに先へ進みます', { title: item.title }));
        continue;
      }
      const approved = !!k.subtaskOf.approved;
      if ((st.merge === 'review' || item.manual) && !approved) continue;
      if (!this.subtaskReady(k, { manual: approved })) continue;
      if (await git.mergeInProgress(p.worktreePath)) return;
      await this.holdHumanEdits(p);
      await git.commitAll(p.worktreePath, this.commitMessageFor(p));
      try {
        await git.merge(p.worktreePath, k.branch, `Merge subtask: ${item.title} (${k.branch})`, p.branch);
        await this.markWorktree(p);
      } catch (err) {
        if (!err.conflictFiles) throw err;
        // ほかのサブタスクの変更とぶつかった: 親のエージェントに解消してもらう（解消したら markResolved から続ける）
        // head: このときのサブタスクのブランチの先頭（サブタスクの側で直したかを、あとで見分ける）
        const head = await git.revParse(p.repoPath, k.branch).catch(() => null);
        p.conflict = { target: k.branch, files: err.conflictFiles, subtask: k.id, head, at: Date.now() };
        p.conflictResolved = null;
        this.log(p, 'error',tr('サブタスク「{title}」のマージが、ほかのサブタスクの変更とコンフリクトしました（{v}）。{agentShort} に解消してもらいます', { title: item.title, v: err.conflictFiles.join(', '), agentShort: agentShort(agentOf(p)) }));
        this.changed(p);
        await this.resolveConflict(p.id, 'agent');
        return;
      }
      this.log(p, 'system',tr('サブタスク「{title}」の変更を、このブランチにマージしました（{branch}）', { title: item.title, branch: k.branch }));
      await this.settleSubtaskMerge(p, item, k);
      if (!this.store.card(p.id)) return;
    }
    // 自動で進めるときは、先に終わっている必要があるサブタスクがすべてマージされたものを始める
    if (st.auto !== false) for (const item of Subtasks.startable(st)) this.startSubtask(p, item);
    this.finishSubtasksIfSettled(p);
  }

  // すべてのサブタスクが完了の列に入ったら（マージではなく状態で決める）、親のエージェントに仕上げを頼んでからレビューに回す
  finishSubtasksIfSettled(p) {
    const st = p.subtasks;
    if (!st || st.phase !== 'run' || !Subtasks.allSettled(st)) return;
    if (p.status === 'running' || p.status === 'queued' || p.conflict) return;
    st.phase = 'done';
    p.error = null;
    if (!st.items.some((x) => x.state === 'merged')) {
      this.log(p, 'system',tr('サブタスクがすべて完了になりました（親のブランチにマージしたものはないので、仕上げはしません）'));
      this.changed(p);
      return;
    }
    const prompt = Subtasks.buildFinishPrompt(p, { withTask: !p.sessionId });
    this.log(p, 'system',tr('サブタスクがすべて完了になりました。全体の仕上げ（テスト・つなぎの直し）をしてから、レビューに回します'));
    this.log(p, 'user', prompt);
    this.enqueue(p, prompt);
  }

  /**
   * サブタスクを1つだけ開始する（ほかのサブタスクは動かさない。終わったらレビューで止まり、「取り込む」で親のブランチにマージする）。
   * 親がまだ開始前なら、親のブランチ（worktree）だけを作り、親のエージェントは動かさない
   */
  async startSubtaskOnly(id, key) {
    const p = this.must(id);
    const st = p.subtasks;
    if (!st) throw new Error(tr('このタスクにはサブタスクがありません'));
    const item = st.items.find((x) => x.key === key);
    if (!item) throw new Error(tr('サブタスクが見つかりません'));
    if (item.state !== 'pending') throw new Error(tr('まだ始めていないサブタスクだけ開始できます'));
    if (p.status === 'running' || p.status === 'queued') throw new Error(st.phase === 'plan' ? tr('サブタスクの順番を決めています。終わってから開始してください') : tr('親のタスクが動いているあいだは開始できません。終わってから開始してください'));
    if (p.conflict) throw new Error(tr('コンフリクトを解消してから開始してください'));
    if (p.status === 'done') throw new Error(tr('完了したタスクのサブタスクは開始できません。レビューの列に戻してから開始してください'));
    this.subStarting = this.subStarting || new Set();
    if (this.subStarting.has(id)) throw new Error(tr('サブタスクを開始しています'));
    this.subStarting.add(id);
    try {
      if (p.status === 'todo') {
        // 親はまだ開始前: 親のブランチだけ作って、親のエージェントは動かさない（順番は決めずに、手で進める）
        this.log(p, 'user', p.prompt, userLogExtra(p.skill, p.attachments, p.attachmentsParsed));
        delete p.attachmentsParsed;
        if (p.worktreePath && fs.existsSync(p.worktreePath)) await this.ensureSetup(p); // 前回セットアップが失敗した
        else await this.prepareWorktree(p);
        if (!this.store.card(id)) return;
        p.status = 'review';
        p.startedAt = Date.now();
        p.specState = null;
        st.auto = false;
        this.log(p, 'system',tr('サブタスク「{title}」だけを開始します。ほかのサブタスクは、サブタスクタブから1つずつ開始するか「残りを自動で進める」で動かします', { title: item.title }));
      }
      if (st.phase !== 'run') st.phase = 'run';
      if (item.state !== 'pending') return;
      item.manual = true;
      this.startSubtask(p, item);
    } finally {
      this.subStarting.delete(id);
      if (this.store.card(id)) this.changed(p);
    }
  }

  /**
   * サブタスクの名前とやることを変える（サブタスクの詳細のモーダルから）。まだ始めていないサブタスクだけ変えられる
   * （開始すると、ここで変えた名前とやることでサブタスクのカードを作る）
   */
  editSubtask(id, key, { title, prompt } = {}) {
    const p = this.must(id);
    const st = p.subtasks;
    if (!st) throw new Error(tr('このタスクにはサブタスクがありません'));
    const item = st.items.find((x) => x.key === key);
    if (!item) throw new Error(tr('サブタスクが見つかりません'));
    if (item.state !== 'pending') throw new Error(tr('まだ始めていないサブタスクだけ変えられます'));
    const t = truncate(String(title ?? '').trim(), 120);
    const body = truncate(String(prompt ?? '').trim(), 20000);
    if (!t) throw new Error(tr('名前を入れてください'));
    if (!body) throw new Error(tr('やることを入れてください'));
    if (t === item.title && body === item.prompt) return item;
    const before = item.title;
    item.title = t;
    item.prompt = body;
    this.log(p, 'user', before === t ? tr('サブタスク「{title}」の内容を変えました', { title: t }) : tr('サブタスク「{before}」を「{title}」に変えました', { before, title: t }));
    this.changed(p);
    return item;
  }

  // サブタスクだけ開始していたタスクで、残りのサブタスクを自動で（順番どおりに）進める
  async autoRunSubtasks(id) {
    const p = this.must(id);
    const st = p.subtasks;
    if (!st || st.phase !== 'run') throw new Error(tr('サブタスクを進めているタスクではありません'));
    st.auto = true;
    this.log(p, 'user',tr('残りのサブタスクを自動で進めます'));
    this.changed(p);
    await this.advanceSubtasks(id);
  }

  /**
   * サブタスクの状態を変える（サブタスクタブのドラッグ&ドロップ）。マージとは切り離して、状態だけを変える
   * @param {'todo'|'running'|'review'|'done'} to  todo: 未着手 / running: 作業中（開始する） / review: レビュー / done: 完了
   */
  async moveSubtask(id, key, to) {
    const p = this.must(id);
    const st = p.subtasks;
    if (!st) throw new Error(tr('このタスクにはサブタスクがありません'));
    const item = st.items.find((x) => x.key === key);
    if (!item) throw new Error(tr('サブタスクが見つかりません'));
    if (to === 'running') {
      if (item.state === 'pending') return this.startSubtaskOnly(id, key);
      throw new Error(tr('作業中へは、まだ始めていないサブタスクだけ動かせます。直してほしいときは、サブタスクを開いて追加の指示を送ってください'));
    }
    if (p.status === 'todo') throw new Error(tr('親のタスクを開始する前は、サブタスクの開始だけできます（作業中の列へドラッグ）'));
    if (p.status === 'running' || p.status === 'queued') throw new Error(tr('親のタスクが動いているあいだは、サブタスクの状態を変えられません'));
    const k = item.cardId && item.state === 'running' ? this.store.card(item.cardId) : null;
    if (k && (k.status === 'running' || k.status === 'queued' || k.status === 'todo')) throw new Error(tr('作業中のサブタスクは動かせません。止めてから動かしてください'));
    if (k && p.conflict && p.conflict.subtask === k.id) throw new Error(tr('このサブタスクのマージでのコンフリクトを解消してから動かしてください'));
    if (to === 'done') {
      if (Subtasks.SETTLED.includes(item.state)) return;
      if (item.state === 'pending') {
        item.state = 'done';
        this.log(p, 'user',tr('サブタスク「{title}」を、始めずに完了にしました', { title: item.title }));
      } else if (item.state === 'review') {
        item.state = 'merged';
        this.log(p, 'user',tr('サブタスク「{title}」を完了にしました', { title: item.title }));
      } else {
        // まだ取り込んでいないサブタスク: 取り込まずに完了にする（サブタスクのカードと worktree は片付ける）
        item.state = 'done';
        if (k) {
          item.branch = k.branch;
          item.report = truncate(k.lastText || k.lastMessage || '', 4000);
          item.costUsd = k.costUsd || 0;
          item.agent = agentOf(k);
        }
        this.log(p, 'user',tr('サブタスク「{title}」を、親のブランチに取り込まずに完了にしました', { title: item.title }));
        if (k) await this.discard(k.id).catch((err) => this.log(p, 'error',tr('サブタスクのカード「{title}」を片付けられませんでした: {message}', { title: k.title, message: err.message })));
        if (!this.store.card(id)) return;
      }
    } else if (to === 'todo') {
      if (item.state === 'pending') return;
      if (k) throw new Error(tr('取り込んでいないサブタスクは、未着手に戻せません。完了にするか、サブタスクを開いて破棄してください'));
      item.state = 'pending';
      delete item.cardId;
      delete item.manual;
      this.log(p, 'user', item.merged ? tr('サブタスク「{title}」を未着手に戻しました（前にマージした変更は、親のブランチに残っています）', { title: item.title }) : tr('サブタスク「{title}」を未着手に戻しました', { title: item.title }));
      if (st.phase === 'done') st.phase = 'run';
    } else if (to === 'review') {
      if (item.state === 'merged' && item.merged) {
        item.state = 'review';
        this.log(p, 'user',tr('サブタスク「{title}」をレビューに戻しました', { title: item.title }));
        if (st.phase === 'done') st.phase = 'run';
      } else if (item.state !== 'review' && !(k && (k.status === 'review' || k.status === 'failed'))) {
        throw new Error(tr('レビューへは、取り込んだサブタスクだけ戻せます'));
      }
    } else throw new Error(tr('知らない列です'));
    this.changed(p);
    this.finishSubtasksIfSettled(p);
    if (this.store.card(id)) this.changed(p);
  }

  /**
   * ボードのカードを、ドラッグ&ドロップで別の列へ動かす（マージや PR とは切り離して、状態だけを変える）
   * @param {'todo'|'running'|'review'|'done'} to
   */
  moveCard(id, to) {
    const c = this.must(id);
    this.assertNotRewinding(c);
    if (isChat(c)) throw new Error(tr('会話は列を動かせません'));
    if (this.subtaskParentOf(c)) throw new Error(tr('サブタスクの状態は、親のタスクの「サブタスク」タブで変えてください'));
    if (c.afterDone) throw new Error(tr('完了したタスクについて話しているあいだは動かせません'));
    const from = c.status;
    const shown = c.subtasks && c.subtasks.phase === 'run' && (from === 'review' || from === 'failed') ? 'running' : from;
    if (shown === to || (to === 'review' && from === 'failed')) return;
    if (to === 'running') {
      if (from === 'todo') return this.start(id);
      throw new Error(tr('開始したタスクを動かすときは、追加の指示を送ってください'));
    }
    if (to === 'todo') throw new Error(tr('開始したタスクは Todo に戻せません'));
    if (from === 'running' || from === 'queued') throw new Error(tr('実行中のタスクは動かせません。止めてから動かしてください'));
    if (to === 'done') {
      if (from === 'todo') throw new Error(tr('開始していないタスクは完了にできません'));
      if (isNoGit(c)) return this.complete(id);
      if (c.subtasks && c.subtasks.phase === 'run') throw new Error(tr('サブタスクが残っています。サブタスクタブでサブタスクをすべて完了にしてから動かしてください'));
      if (c.conflict) throw new Error(tr('コンフリクトを解消するか、取り込みを中止してから完了にしてください'));
      if (c.relay && c.relay.waiting) throw new Error(tr('Pipelineの並列の枝が終わるのを待っています'));
      c.status = 'done';
      c.manualDone = true;
      c.error = null;
      c.interrupted = null;
      c.awaitingReply = false;
      c.subtaskProposal = null;
      c.completedAt = Date.now();
      this.log(c, 'user', c.worktreePath ? tr('完了にしました（マージはしていません。worktree とブランチ {branch} は残しています。続けるときは「レビュー」の列へ戻します）', { branch: c.branch }) : tr('完了にしました'));
      this.completed(c);
      this.changed(c);
      return;
    }
    if (to === 'review') {
      if (from !== 'done') throw new Error(tr('レビューへは、完了したタスクだけ戻せます'));
      if (!isNoGit(c) && !(c.worktreePath && fs.existsSync(c.worktreePath))) throw new Error(this.prText(c, tr('マージや PR で作業場所（worktree）を片付けたので、レビューに戻せません。続きは「修正タスクを作る」から進めてください')));
      c.status = 'review';
      c.manualDone = false;
      c.completedAt = null;
      this.log(c, 'user',tr('レビューに戻しました'));
      this.changed(c);
      return;
    }
    throw new Error(tr('知らない列です'));
  }

  // そのプロジェクトのボードの列とレーン（.worktree-kanban/board.json。なければ今までの4つの列）
  boardColumnsOf(repoPath) {
    const get = this.opts && this.opts.boardColumnsOf;
    return (get && get(repoPath)) || BoardColumns.defaultConfig();
  }

  /**
   * ボードのカードを、手で列（とレーン）へ動かす。動かせるのは今の列の「次に進んでよい列」と、同じ列の中のレーンだけ。
   * 段階が変わるときは moveCard と同じ決まりで状態を変える。置いた場所は、次に状態が変わるまで覚えておく
   * @param {string|null} lane 省くと、列の中のレーンは条件で決める
   */
  async placeCard(id, col, lane) {
    const c = this.must(id);
    this.assertNotRewinding(c);
    this.assertNotMergeQueueBusy(c);
    if (isChat(c)) throw new Error(tr('会話は列を動かせません'));
    if (this.subtaskParentOf(c)) throw new Error(tr('サブタスクの状態は、親のタスクの「サブタスク」タブで変えてください'));
    const cfg = this.boardColumnsOf(c.repoPath);
    const to = cfg.columns.find((x) => x.id === col);
    if (!to) throw new Error(tr('知らない列です'));
    const want = lane && to.lanes.some((l) => l.id === lane) ? lane : null;
    if (!BoardColumns.canPlace(cfg, c, to.id, want)) throw new Error(tr('その列へは動かせません（列の設定の「次に進んでよい列」に入っていません）'));
    if (BoardColumns.stageOf(c) !== to.stage) await this.moveCard(id, to.stage);
    const cur = this.store.card(id);
    if (!cur) return;
    cur.boardPlace = { col: to.id, lane: want, sig: BoardColumns.signatureOf(cur) };
    this.changed(cur);
  }

  // 競争の同じグループのカード（自分も含む）
  competitors(id) {
    const c = this.must(id);
    if (!c.compete) return [c];
    return this.store.cards.filter((x) => x.compete && x.compete.group === c.compete.group).sort((a, b) => a.compete.index - b.compete.index);
  }

  // 競争の結果がそろったら（全員が動き終わったら）一度だけ知らせる
  checkCompetitionDone(c) {
    if (!c.compete) return;
    const list = this.competitors(c.id);
    if (list.some((x) => x.status === 'todo' || x.status === 'queued' || x.status === 'running')) return;
    if (list.some((x) => x.compete.notified)) return;
    for (const x of list) x.compete.notified = true;
    const summary = list.map((x) => `${whoShort(agentOf(x), x.persona)}: ${x.status === 'failed' ? tr('エラー') : tr('できた')}`).join(' / ');
    this.notify(c, 'review', tr('競争の結果がそろいました: {v}', { v: c.compete.title || c.title }), tr('{summary}。差分を比べて、採用する案を選んでください', { summary }));
  }

  /**
   * 競争で、この案を採用する。ほかの候補は worktree とブランチごと破棄する
   * （採用した案は、これまでどおりマージ・PR の作成で取り込む）
   */
  async adoptCompetitor(id) {
    const c = this.must(id);
    if (!c.compete) throw new Error(tr('このタスクは競争のタスクではありません'));
    // 動いている候補も止めて破棄する（discard が止めるのを待つ）。もう取り込んだ（完了の）候補は削除できないので残す
    const others = this.competitors(id).filter((x) => x.id !== id && !this.isUndeletable(x));
    for (const x of others) await this.discard(x.id);
    c.compete = { ...c.compete, adopted: true, total: 1 };
    this.log(c, 'system',tr('この案（{whoLabel}）を採用しました。ほかの {length} 件の候補は破棄しました', { whoLabel: whoLabel(agentOf(c), c.persona), length: others.length }));
    this.changed(c);
    return others.length;
  }

  // 競争の候補を、エージェント（最初から選んでおくエージェント）に比べてもらう会話を作る
  compareCompetitors(id) {
    const list = this.competitors(id);
    if (list.length < 2) throw new Error(tr('比べる候補がありません'));
    const title = list[0].compete.title || agentTitle(list[0]);
    const chat = this.createChat({ message: buildComparePrompt(title, list), title: tr('比較: {title}', { title: list[0].compete.title || list[0].title }), agent: providers.defaultAgentOf(this.store.settings) });
    for (const x of list) x.compete.compareChat = chat.id;
    this.changed(chat);
    return chat;
  }

  /**
   * タスクに紐づかない会話（チャット）を作って、すぐに話し始める。
   * worktree もブランチも作らず、リポジトリのフォルダでそのままエージェントと話す（コミット・マージはしない）
   * @param {{ message: string, title?: string, session?: object, skill?: string, agent?: string }} p
   */
  createChat({ message, title, session, skill, agent, model, attachments: files }) {
    const s = this.store.settings;
    if (!s.repoPath) throw new Error(tr('先にリポジトリを選んでください'));
    const text = String(message || '').trim();
    if (!text) throw new Error(tr('メッセージを入力してください'));
    const command = shellCommandOf(text);
    if (command === '') throw new Error(tr('「!」のあとに、実行するコマンドを書いてください'));
    const parsed = attachments.parseAttachments(files);
    const ref = agent || providers.defaultAgentRefOf(s);
    const custom = providers.isCustomRef(ref) ? this.customAgent(ref) : null;
    const a = custom ? custom.agent : ref;
    this.assertEnabled(a);
    const m = custom ? custom.model : cleanModel(model);
    const card = {
      id: crypto.randomBytes(4).toString('hex'),
      kind: 'chat',
      title: (title && title.trim()) || truncate(text.split('\n')[0], 40),
      prompt: text,
      status: 'todo',
      repoPath: s.repoPath,
      createdAt: Date.now(),
      permissions: [],
      alwaysAllow: [],
      logs: [],
      sessions: [],
      agent: a,
    };
    if (m) card.model = m;
    if (custom) card.persona = providers.personaOf(custom);
    // 既存の会話（Claude Code の会話）を引き継げるのは Claude Code だけ
    if (session && session.id && a === 'claude') this.applySession(card, session);
    card.skill = cleanSkill(skill);
    this.saveCardAttachments(card, parsed);
    // キャラクターは作ったときに決めて残す（開き直しても同じ。前からのタスクには付けない）
    // 「! コマンド」で始めた会話は、エージェントを動かさずにコマンドだけ動かす（続きの指示から話せる）
    if (command) card.status = 'review';
    card.character = AgentSprite.randomCharacter();
    this.store.cards.push(card);
    if (command) {
      this.runShell(card, command);
      return card;
    }
    this.changed(card);
    this.start(card.id);
    return card;
  }

  /**
   * プロジェクトで選んだサービスの Issue からカードを作る
   * @param {{ numbers: string, extra?: string }} p  numbers は「12」「12, 15」「#12 #15」など。読み方はサービスの parseRefs が決める
   * @returns {Promise<{ cards: object[], errors: string[] }>}
   */
  async createFromIssues({ numbers, extra, session, skill, agent, model }) {
    const s = this.store.settings;
    if (!s.repoPath) throw new Error(tr('先にリポジトリを選んでください'));
    const provider = this.trackers.forRepo(s.repoPath);
    const list = await this.trackers.parseRefs(provider.id, s.repoPath, numbers);
    const cards = [];
    const errors = [];
    const similar = [];
    for (const ref of list) {
      const dup = this.store.cards.find((c) => c.repoPath === s.repoPath && IssueRef.sameIssue(c.issue, ref) && c.status !== 'done');
      if (dup) {
        errors.push(tr('{key}: もうタスクがあります（「{title}」）', { key: ref.key, title: dup.title }));
        continue;
      }
      try {
        const issue = this.trackers.normalizeIssue(provider.id, await this.fetchIssue(s.repoPath, issueArg(ref)));
        if (issue.state && issue.state !== 'open') errors.push(tr('{key} はクローズ済みですが、タスクを作りました', { key: issue.key }));
        const made = await this.cardsFromIssue(issue, extra, { session, skill, agent, model });
        cards.push(...made);
        const note = this.flagSimilarTasks(made);
        if (note) similar.push(note);
      } catch (err) {
        errors.push(`${ref.key}: ${err.message}`);
      }
    }
    if (!cards.length) throw new Error(errors.join('\n'));
    return { cards, errors, similar };
  }

  /**
   * Issue から作ったタスクと似た、完了済み・作業中のタスクを探す（同じリポジトリだけ。会話のカード・未着手のタスクは除く）
   * - exclude（一緒に作ったカード）、同じ競争のタスク、c のサブタスクは数えない
   * @returns {object[]} 似ている順のカード
   */
  similarIssueTasks(c, exclude = []) {
    const skip = new Set([c.id, ...exclude]);
    const pool = this.store.cards.filter((x) => !skip.has(x.id) && x.repoPath === c.repoPath && !isChat(x));
    const related = (x) => (c.compete && x.compete && c.compete.group === x.compete.group) || (x.subtaskOf && x.subtaskOf.parent === c.id);
    // 比べ方（決まり文句・よく出る文字の重み）は全体から決め、知らせる対象（完了済み・作業中）だけを残す
    return findSimilarTasks(c, pool, { max: pool.length })
      .map((r) => r.card)
      .filter((x) => x.status !== 'todo' && !related(x))
      .slice(0, 3);
  }

  /**
   * Issue から作ったカード（made。競争なら複数）に似たタスクがあれば、カードの記録と通知で知らせる
   * @returns {string} 知らせた文（なければ ''）
   */
  flagSimilarTasks(made) {
    const c = made && made[0];
    if (!c) return '';
    const similar = this.similarIssueTasks(
      c,
      made.map((x) => x.id),
    );
    if (!similar.length) return '';
    const sep = I18n.getLanguage() === 'ja' || I18n.getLanguage() === 'zh' ? '、' : ', ';
    const names = similar.map((x) => tr(x.status === 'done' ? '「{title}」（完了）' : '「{title}」（作業中）', { title: x.title })).join(sep);
    const body = tr('{names}と同じ作業かもしれません。二重の作業にならないか確かめてください', { names });
    for (const x of made) {
      x.similarTasks = similar.map((s) => s.id);
      this.log(x, 'system', body);
      this.changed(x);
    }
    this.notify(c, 'similar', tr('似たタスクがあります: {title}', { title: c.title }), body);
    return `${c.title}: ${body}`;
  }

  // 読み込んだ Issue（normalizeIssue のあと）から、カードを作る（サブIssue があればサブタスクにする）。opts は createTask に渡す
  async cardsFromIssue(issue, extra, opts) {
    const provider = trackers.get(IssueRef.providerOf(issue));
    const made = this.createTask({ ...opts, title: `${issue.key} ${issue.title}`, prompt: buildIssuePrompt(issue, extra, { label: provider ? provider.label : undefined }), issue });
    if (made.length === 1 && this.canHaveSubtasks(made[0])) await this.addSubIssuesAsSubtasks(made[0], issue);
    return made;
  }

  // スケジュールの Issue の監視から呼ぶ（監視は GitHub の Issue だけ）。開いていないリポジトリにも作れる
  async createFromWatchedIssue(repoPath, number, extra, opts) {
    const issue = this.trackers.normalizeIssue(IssueRef.DEFAULT_PROVIDER, await this.fetchIssue(repoPath, number));
    const made = await this.cardsFromIssue(issue, extra, { ...opts, repoPath });
    this.flagSimilarTasks(made);
    return made;
  }

  // テストで差し替えられるようにメソッドにしておく。ref は issueArg の形
  fetchIssue(repoPath, ref) {
    const r = issueRef(ref);
    return this.trackers.call(IssueRef.providerOf(r), 'fetchIssue', { repoPath }, r);
  }

  listIssues(repoPath, filter) {
    return github.listIssues(repoPath, filter);
  }

  fetchSubIssues(repoPath, ref) {
    const r = issueRef(ref);
    return this.trackers.call(IssueRef.providerOf(r), 'fetchSubIssues', { repoPath }, r);
  }

  createSubIssue(repoPath, parent, issue) {
    const r = issueRef(parent);
    return this.trackers.call(IssueRef.providerOf(r), 'createSubIssue', { repoPath }, r, issue);
  }

  // Issue にサブIssue がぶら下がっていれば、開いているものをサブタスクにする（読めなければ、サブタスクなしのまま）
  async addSubIssuesAsSubtasks(c, issue) {
    const provider = this.issueProvider(c);
    if (!provider || typeof provider.fetchSubIssues !== 'function') return;
    let subs;
    try {
      subs = (await this.fetchSubIssues(c.repoPath, issueArg(c.issue))).filter((x) => x.state !== 'closed').map((x) => this.trackers.normalizeIssue(provider.id, x));
    } catch (err) {
      this.log(c, 'system', tr('{key} のサブIssue を読めなかったので、サブタスクなしで作りました（{v}）', { key: issue.key, v: err.message.split('\n')[0] }));
      this.changed(c);
      return;
    }
    if (!subs.length) return;
    const items = [];
    for (const x of subs.slice(0, Subtasks.MAX_SUBTASKS)) {
      let full = x;
      try {
        full = this.trackers.normalizeIssue(provider.id, { ...x, ...(await this.fetchIssue(c.repoPath, issueArg(x))) });
      } catch {
        /* 本文だけで作る */
      }
      items.push({ key: `issue-${IssueRef.branchPart(x)}`, title: `${x.key} ${full.title}`, prompt: buildIssuePrompt(full, undefined, { label: provider.label }), issue: { ...full, url: full.url || x.url } });
    }
    c.subtasks = { items: Subtasks.cleanItems(items).map((x) => ({ ...x, state: 'pending' })), merge: this.defaultSubtaskMerge(c), phase: 'plan' };
    this.log(c, 'system', tr('{key} のサブIssue {n} 件（{list}）を、サブタスクにしました。開始すると、順番を決めてからサブタスクごとに動かします', { key: issue.key, n: c.subtasks.items.length, list: c.subtasks.items.map((x) => IssueRef.keyOf(x.issue)).join(', ') }));
    this.changed(c);
  }

  // ---------- 会話（セッション） ----------

  // 起動時に claude から届いたセッション ID を、このカードの会話として記録する
  recordSession(c, id) {
    c.sessionId = id;
    c.forkNext = false;
    c.sessions = c.sessions || [];
    if (!c.sessions.some((x) => x.id === id)) {
      const from = c.sessions.find((x) => x.origin === 'imported' && !x.forkedTo);
      if (from) from.forkedTo = id;
      // Pipelineでは工程ごとにエージェントが変わるので、どのエージェントの会話かを残す
      const shown = Checkpoints.visiblePrompt(c.lastPromptSent || c.prompt);
      c.sessions.push({ id, at: Date.now(), origin: 'task', agent: agentOf(c), label: truncate(shown.split('\n').find((l) => l.trim()) || '', 60), from: from ? from.id : undefined });
    }
  }

  applySession(c, session) {
    if (!session || session.mode === 'new' || !session.id) {
      c.sessionId = null;
      c.forkNext = false;
      return;
    }
    assertSessionId(session.id);
    c.sessions = c.sessions || [];
    const own = c.sessions.find((x) => x.id === session.id && x.origin === 'task');
    // ほかのエージェントの会話は続けられない（Claude Code 以外は、このカードの会話だけ選べる）
    if (own ? (own.agent || 'claude') !== agentOf(c) : agentOf(c) !== 'claude') {
      throw new Error(tr('{agentLabel} では、この会話を続けられません', { agentLabel: agentLabel(agentOf(c)) }));
    }
    c.sessionId = session.id;
    c.forkNext = !own; // ほかの会話はフォーク、このカードの会話はそのまま続ける
    if (!own && !c.sessions.some((x) => x.id === session.id)) {
      c.sessions.push({ id: session.id, at: Date.now(), origin: 'imported', label: truncate(session.title || '', 60) });
    }
  }

  /**
   * 次に動かすときの会話を選ぶ
   * @param {{ mode: 'new' | 'resume', id?: string, title?: string }} session
   */
  setSession(id, session) {
    const c = this.must(id);
    if (c.status === 'running' || c.status === 'queued') throw new Error(tr('実行中・待機中は会話を切り替えられません'));
    this.applySession(c, session);
    const label = !c.sessionId ? tr('新しい会話') : c.forkNext ? tr('既存の会話（{name}）を引き継ぐ', { name: (session.title || session.id).slice(0, 40) }) : tr('このカードの会話 {id}', { id: c.sessionId.slice(0, 8) });
    this.log(c, 'system',tr('次の実行は「{label}」で始めます', { label }));
    this.changed(c);
  }

  // ---------- 会話（Claude Code のセッション）を消す ----------

  // カードが覚えている会話の ID（次に続ける会話・完了後の会話・これまでの会話）
  cardSessionIds(c) {
    return new Set([c.sessionId, c.afterDoneSession, ...(c.sessions || []).map((x) => x.id)].filter(Boolean));
  }

  /**
   * 会話ごとに、どのカードが使っているか
   * @returns {Map<string, Array<{ id: string, title: string, busy: boolean }>>}
   */
  sessionUsage() {
    const out = new Map();
    for (const c of this.store.cards) {
      const busy = c.status === 'running' || c.status === 'queued';
      for (const id of this.cardSessionIds(c)) {
        if (!out.has(id)) out.set(id, []);
        out.get(id).push({ id: c.id, title: c.title, busy });
      }
    }
    return out;
  }

  // Claude Code の設定フォルダ（WSL のリポジトリなら WSL の中の ~/.claude）。分からなければ既定の場所
  async claudeConfigDir(repoPath) {
    if (!this.opts.claudeConfigFor) return undefined;
    try {
      return (await this.opts.claudeConfigFor(repoPath)) || undefined;
    } catch {
      return undefined;
    }
  }

  // 消した会話をカードから外す（次に動かすときに、消した会話の続きにしようとしないように）
  forgetSessions(ids, except) {
    const gone = new Set(ids);
    for (const c of this.store.cards) {
      let touched = false;
      if (c.sessionId && gone.has(c.sessionId)) {
        c.sessionId = null;
        c.forkNext = false;
        touched = true;
      }
      if (c.afterDoneSession && gone.has(c.afterDoneSession)) {
        c.afterDoneSession = null;
        touched = true;
      }
      if ((c.sessions || []).some((x) => gone.has(x.id))) {
        c.sessions = c.sessions.filter((x) => !gone.has(x.id));
        touched = true;
      }
      if (touched && c !== except) this.changed(c);
    }
  }

  /**
   * タスクに関係なく、会話を選んで消す。実行中・待機中のカードが使っている会話は消さない
   * @param {string[]} ids
   * @returns {Promise<{ removed: string[], skipped: string[] }>}
   */
  async deleteSessions(ids, repoPath = this.store.settings.repoPath) {
    const list = [...new Set((Array.isArray(ids) ? ids : []).filter(isSessionId))];
    if (!list.length) throw new Error(tr('消す会話を選んでください'));
    const usage = this.sessionUsage();
    const skipped = list.filter((id) => (usage.get(id) || []).some((u) => u.busy));
    const target = list.filter((id) => !skipped.includes(id));
    const removed = target.length ? require('./sessions').deleteSessions(target, { configDir: await this.claudeConfigDir(repoPath) }) : [];
    // ファイルが見つからなかった会話も、カードからは外しておく（もう続けられないので）
    this.forgetSessions(target);
    this.store.save();
    return { removed, skipped };
  }

  /**
   * マージして完了したタスクの、作業中の会話を消す（設定でオフにできる）。
   * 引き継いだ元の会話（ターミナルの会話など）と、完了後に話した会話は残す。Claude Code の会話だけが対象
   */
  async deleteTaskSessions(c) {
    if (this.store.settings.deleteSessionsOnMerge === false || isChat(c)) return;
    const keep = new Set([c.afterDoneSession].filter(Boolean));
    // ほかのカードが使っている会話（このタスクから作った修正タスクが引き継いだものなど）も残す
    for (const o of this.store.cards) if (o !== c) for (const id of this.cardSessionIds(o)) keep.add(id);
    const ids = (c.sessions || []).filter((x) => x.origin === 'task' && (x.agent || 'claude') === 'claude' && isSessionId(x.id) && !keep.has(x.id)).map((x) => x.id);
    if (!ids.length) return;
    try {
      const removed = require('./sessions').deleteSessions(ids, { configDir: await this.claudeConfigDir(c.repoPath) });
      this.forgetSessions(ids, c);
      if (removed.length) this.log(c, 'system',tr('マージしたので、このタスクの会話（{length} 件）を消しました', { length: removed.length }));
    } catch (err) {
      this.log(c, 'error',tr('会話を消せませんでした: {message}', { message: err.message }));
    }
  }

  // プロジェクトの設定のひな形から作るコミットメッセージ（ひな形が空なら agent: タイトル (#12)）
  commitMessage(c) {
    const title = c.issue ? IssueRef.stripKey(c.title, c.issue) : c.title;
    return CommitMessage.fromTemplate(this.store.repoSettings(c.repoPath).commitTemplate, { title, issue: c.issue ? IssueRef.keyOf(c.issue) : '', branch: c.branch || '' });
  }

  /**
   * git.commitAll に渡すコミットメッセージ（変更があるときだけ呼ばれる）。
   * プロジェクトの設定のルールか、リポジトリのドキュメント・commitlint にコミットメッセージのルールがあれば、
   * それに従ってカードのエージェントに書いてもらう。なければ（または失敗したら）ひな形から作る
   */
  commitMessageFor(c) {
    return async () => {
      const fallback = this.commitMessage(c);
      const rs = this.store.repoSettings(c.repoPath);
      const rule = String(rs.commitRule || '').trim();
      const dir = c.worktreePath || c.repoPath;
      const docs = CommitMessage.findCommitRuleDocs(dir);
      if (!rule && !docs.length) return fallback;
      const run = (args) => git.git(dir, args).catch(() => '');
      const [diffStat, recent] = await Promise.all([run(['diff', '--cached', '--stat']), run(['log', '-n', '15', '--no-merges', '--format=%s'])]);
      try {
        this.log(c, 'system', tr('コミットメッセージのルールに従って、{agentShort} にコミットメッセージを書いてもらっています…', { agentShort: agentShort(agentOf(c)) }));
        return await CommitMessage.draftCommitMessage((prompt) => this.askOnce(agentOf(c), dir, prompt, c.model, 120000), {
          rule,
          template: rs.commitTemplate,
          docs,
          fallback,
          title: c.issue ? IssueRef.stripKey(c.title, c.issue) : c.title,
          issue: c.issue ? IssueRef.keyOf(c.issue) : '',
          prompt: c.prompt,
          lastMessage: c.lastMessage,
          recent,
          diffStat,
        });
      } catch (err) {
        this.log(c, 'error', tr('コミットメッセージを書いてもらえなかったので、ひな形から作りました: {message}', { message: err.message }));
        return fallback;
      }
    };
  }

  // タイトルはいつでも変えられる（ブランチ名は開始したときのまま）。最初の指示・スキル・添付ファイルは開始前だけ
  // attachments: 足す添付 [{ name, mediaType, data(base64) }] / removeAttachments: 外す添付のパス（c.attachments の path）
  updateCard(id, { title, prompt, skill, attachments: files, removeAttachments }) {
    const c = this.must(id);
    const addFiles = Array.isArray(files) && files.length > 0;
    const removing = Array.isArray(removeAttachments) && removeAttachments.length > 0;
    const body = prompt !== undefined || skill !== undefined || addFiles || removing;
    if (body && c.status !== 'todo') throw new Error(tr('開始前のタスクだけ編集できます'));
    if (title !== undefined && !body && !(typeof title === 'string' && title.trim())) throw new Error(tr('タイトルを入力してください'));
    if (addFiles || removing) this.editCardAttachments(c, files, removeAttachments);
    if (skill !== undefined) c.skill = cleanSkill(skill);
    if (typeof title === 'string' && title.trim()) {
      // 一度動かしたあとは、エージェントが知っているタイトルを残しておき、このあとの指示にはそちらを使う
      if (c.status !== 'todo' && !c.agentTitle) c.agentTitle = c.title;
      c.title = title.trim().replace(/\s*\n\s*/g, ' ');
    }
    if (typeof prompt === 'string' && prompt.trim()) c.prompt = prompt.trim();
    this.changed(c);
  }

  start(id) {
    const c = this.must(id);
    if (c.status !== 'todo') throw new Error(tr('このタスクはもう開始しています'));
    if (Improve.isPendingProposal(c)) throw new Error(tr('AI の提案です。「タスクにする」を押してから開始してください'));
    this.log(c, 'user', c.prompt, userLogExtra(c.skill, c.attachments, c.attachmentsParsed));
    delete c.attachmentsParsed;
    if (inSpecCheck(c) && this.store.repoSettings(c.repoPath).specCheck === false) c.specState = null; // 作ったあとで設定を切った
    this.enqueue(c, this.firstPrompt(c), c.attachments);
  }

  // opts.agent / opts.model: この追加の指示から、エージェント（「codex」「custom:<ID>」）・モデルを替える（省けば今のまま）
  send(id, message, skill, files, { noPropose = false, agent: nextAgent, model: nextModel } = {}) {
    const c = this.must(id);
    this.assertNotRewinding(c);
    this.assertNotMergeQueueBusy(c);
    if (!message || !message.trim()) throw new Error(tr('追加指示を入力してください'));
    // 「! コマンド」は、エージェントには送らずにその場で動かす（エージェントの実行中でも動かせる）
    const command = shellCommandOf(message);
    if (command !== null) return this.runShell(c, command);
    // 追加の作業をするので、マージキューで待っていたら外す（終わったら、もう一度入れてもらう）
    if (c.mergeQueue) {
      c.mergeQueue = null;
      this.log(c, 'system', tr('追加指示を送ったので、マージキューから外しました'));
    }
    c.mergeQueueError = null;
    if (this.shellRuns.has(c.id)) throw new Error(tr('「!」で動かしたコマンドがまだ動いています。終わるのを待つか、止めてから送ってください'));
    // 質問の返事を待って止まっているときは、追加指示を質問への返事として渡す（実行中でも送れる）
    if (this.waitingAnswer(c)) {
      const parsed = attachments.parseAttachments(files);
      const atts = attachments.saveAttachments(this.attachRoot, c.id, parsed);
      this.log(c, 'user', message.trim(), userLogExtra(null, atts, parsed));
      this.replyToQuestions(c, this.withAttachments(c, this.takeShellNotes(c) + message.trim(), atts));
      return;
    }
    // ターンを終えて、バックグラウンドの作業（run_in_background のコマンドなど）を待っているあいだは、
    // 動いているエージェントにそのまま次のメッセージとして渡す（終わるのを待たなくてよい）
    const bgRun = this.backgroundRun(c);
    if (bgRun) {
      skill = cleanSkill(skill);
      const parsed = attachments.parseAttachments(files);
      const atts = attachments.saveAttachments(this.attachRoot, c.id, parsed);
      this.log(c, 'user', message.trim(), userLogExtra(skill, atts, parsed));
      const body = this.withAttachments(c, this.takeShellNotes(c) + message.trim(), atts);
      clearTimeout(bgRun.idleTimer);
      this.writeMessage(bgRun, this.skillPrompt(c, skill, body), null, attachments.imageBlocks(atts));
      c.bgWaiting = false;
      this.changed(c);
      return;
    }
    if (!['review', 'failed', 'done'].includes(c.status)) throw new Error(tr('実行中・待機中は追加指示を送れません'));
    // サブタスク・合流のマージでコンフリクトしているときの追加指示は、コンフリクトの解消の指示として渡す
    // （解消できたかを確かめて、できていればサブタスク・Pipelineの続きへ進む）
    if (c.conflict && (c.conflict.subtask || c.conflict.join) && c.status !== 'done') return this.sendConflictFollow(c, message.trim(), skill, files);
    if (c.relay && c.relay.waiting) throw new Error(c.conflict ? tr('合流でのコンフリクトを、上の「コンフリクト」の欄から解消してください') : tr('Pipelineの並列の枝が終わるのを待っています。直したいときは、枝のタスクに追加指示を送ってください'));
    if (c.subtasks && c.subtasks.phase === 'run') throw new Error(c.conflict ? tr('サブタスクのマージでのコンフリクトを、上の「コンフリクト」の欄から解消してください') : tr('サブタスクが終わるのを待っています。直したいときは、サブタスクに追加指示を送ってください'));
    // エージェント・モデルを替える（替えられないときはここでエラーにして、何も変えない）
    const next = this.planSwitch(c, nextAgent, nextModel);
    const answering = !!c.subtaskProposal || !!c.awaitingReply || PlanGate.isPlanPending(c); // 提案・質問・計画への答え（このときはもう一度提案してもらわない）
    // 計画の確認中に文章で答えた: 計画への指摘として、計画を作り直してもらう
    const revising = PlanGate.isPlanPending(c);
    if (revising) this.markPlanRevising(c, message);
    if (c.subtaskProposal) c.subtaskProposal = null; // 提案に文章で答えた: 提案は閉じて、エージェントに任せる
    skill = cleanSkill(skill);
    const parsed = attachments.parseAttachments(files);
    const atts = attachments.saveAttachments(this.attachRoot, c.id, parsed);
    if (c.status === 'done' && !isChat(c)) return this.sendAfterDone(c, message.trim(), skill, atts, parsed);
    // 引き継ぎ文は、この指示をログに足す前のやりとりから作る
    const handoff = next ? this.applySwitch(c, next) : '';
    this.log(c, 'user', message.trim(), userLogExtra(skill, atts, parsed));
    // 仕様の確認中の答えには、続けて判断してもらうための一言を添える
    const notes = this.takeShellNotes(c);
    // 同じカードで続けて会話するときも、大きな指示ならサブタスクに分けて進められるようにする（前の回のサブタスクが終わっていれば、新しい回として足す）
    const propose = !noPropose && !answering && !inSpecCheck(c) && !PlanGate.isPlanning(c) && this.canFollowWithSubtasks(c);
    let text = inSpecCheck(c) ? this.withKindCheck(c, `${message.trim()}\n\n${SPEC_FOLLOW_NOTE}`) : message.trim();
    if (revising) text = PlanGate.withReviseNote(text);
    else if (PlanGate.isPlanning(c)) text = PlanGate.withFollowNote(text);
    const body = this.withAttachments(c, handoff + notes + text, atts);
    // 追加指示で続けるときも、もう一度レビュー待ちになるまでの進み具合を報告してもらう（カード・進捗タブの「あと約○分」）
    // 追加の指示でエージェントを指定されたら（「ここは codex-astra でやって」）、その作業を委託してもらう
    const delegate = !noPropose && !isChat(c) && this.canFollowWithSubtasks(c) && Subtasks.mentionedAgents(message, this.delegateChoices(c.repoPath)).length > 0;
    // レビューで差し戻した（質問への答えや仕様の確認ではない追加の指示）: このリポジトリでのはまりどころを書き残してもらう
    // 差し戻しの回数は、始める前の見積もり（似たタスクの差し戻し率）に使う
    if (c.status === 'review' && !answering && !inSpecCheck(c) && !noPropose) {
      c.sendBacks = (Number(c.sendBacks) || 0) + 1;
      this.proposeLearnings(c, 'sendback', message.trim());
      this.noteSendback(c, next);
    }
    this.enqueue(c, this.skillPrompt(c, skill, body), atts, { progressFollow: !isChat(c), subtaskFollow: propose, delegateFollow: delegate });
  }

  /**
   * 追加の指示でのエージェント・モデルの替え方を決める（まだカードは変えない）
   * @param {string|undefined} ref 「codex」などの ID か「custom:<ID>」。空なら今のエージェントのまま
   * @param {string|undefined} model 省けば今のまま（エージェントを替えたときは、そのエージェントの設定のモデル）。空文字なら設定のモデル
   * @returns {{ agent: string, model: string, persona: object|null }|null} 替えないときは null
   */
  planSwitch(c, ref, model) {
    const r = typeof ref === 'string' ? ref.trim() : '';
    if (!r && model === undefined) return null;
    if (c.status === 'done' && !isChat(c)) throw new Error(tr('完了したタスクでは、エージェントを替えられません'));
    if (c.relay && !c.relay.done) throw new Error(tr('Pipelineの途中では、エージェントを替えられません（工程ごとのエージェントで動きます）'));
    let agent = agentOf(c);
    let persona = c.persona || null;
    let m = c.model || '';
    if (r) {
      if (providers.isCustomRef(r)) {
        const ca = this.customAgent(r, c.repoPath);
        agent = ca.agent;
        persona = providers.personaOf(ca);
        m = ca.model || '';
      } else {
        this.assertEnabled(r);
        if (r !== agent || persona) m = '';
        agent = r;
        persona = null;
      }
    }
    if (model !== undefined && model !== null) m = cleanModel(model);
    const same = agent === agentOf(c) && (persona ? persona.id : '') === (c.persona ? c.persona.id : '') && m === (c.model || '');
    return same ? null : { agent, model: m, persona };
  }

  // 決めたエージェント・モデルにカードを替える。CLI が替わるときは新しい会話で始めるので、引き継ぎ文を返す
  applySwitch(c, next) {
    const fromAgent = agentOf(c);
    const from = whoLabel(fromAgent, c.persona);
    const fromModel = modelOf(c, this.store.settings);
    const cliChanged = next.agent !== fromAgent;
    const personaChanged = (next.persona ? next.persona.id : '') !== (c.persona ? c.persona.id : '');
    // 引き継ぎ文は、替える前の TODO から作る
    const handoff = cliChanged ? buildSwitchHandoff({ ...c, agent: next.agent, persona: next.persona }, from) : '';
    c.agent = next.agent;
    if (next.model) c.model = next.model;
    else delete c.model;
    if (next.persona) c.persona = next.persona;
    else delete c.persona;
    const toModel = modelOf(c, this.store.settings);
    const to = `${whoLabel(c.agent, c.persona)}${toModel ? ` / ${toModel}` : ''}`;
    const was = `${from}${fromModel ? ` / ${fromModel}` : ''}`;
    if (cliChanged) {
      // 前の CLI の会話は使えないので、新しい会話で始める（前の会話は c.sessions に残る）
      c.sessionId = null;
      c.forkNext = false;
      delete c.todos;
      delete c.progressReport;
      this.log(c, 'system', tr('{from} から {to} に替えて続けます。新しい会話で始め、ここまでのやりとりの要点を引き継ぎます', { from: was, to }));
      return handoff;
    }
    this.log(c, 'system', tr('{from} から {to} に替えて、同じ会話の続きから進めます', { from: was, to }));
    // 同じ CLI でカスタムエージェントだけ替えたときは、新しいプロフィールを伝える
    return personaChanged ? `${providers.personaNote(c.persona) || '## あなたのプロフィール\nここからは、特別なプロフィールなしで進めてください。'}\n\n---\n\n` : '';
  }

  // 開始前のタスクの添付ファイルを足す・外す（合わせて、最初に作るときと同じ上限まで）
  editCardAttachments(c, files, remove) {
    const drop = new Set(Array.isArray(remove) ? remove.filter((x) => typeof x === 'string') : []);
    const keep = (c.attachments || []).filter((a) => !drop.has(a.path));
    const parsed = attachments.parseAttachments(files);
    if (keep.length + parsed.length > attachments.MAX_FILES) throw new Error(tr('添付できるファイルは {MAX_FILES} 個までです', { MAX_FILES: attachments.MAX_FILES }));
    const total = keep.reduce((n, a) => n + (a.size || 0), 0) + parsed.reduce((n, a) => n + a.buf.length, 0);
    if (total > attachments.MAX_TOTAL_BYTES) throw new Error(tr('添付ファイルが大きすぎます（合わせて {fmtSize} まで）', { fmtSize: attachments.fmtSize(attachments.MAX_TOTAL_BYTES) }));
    // 外したファイルは、このカードの置き場所にあるものだけ消す（親から引き継いだ添付は消さない）
    const own = attachments.cardDir(this.attachRoot, c.id) + path.sep;
    for (const a of (c.attachments || []).filter((x) => drop.has(x.path))) {
      if (!a.path || !a.path.startsWith(own)) continue;
      try {
        fs.rmSync(a.path, { force: true });
      } catch {
        /* 消せなくても続ける */
      }
    }
    // 名前が重ならないように、新しいものは別のフォルダに保存する（saveAttachments が毎回フォルダを分ける）
    const added = attachments.saveAttachments(this.attachRoot, c.id, parsed);
    const next = [...keep, ...added];
    if (next.length) c.attachments = next;
    else delete c.attachments;
    delete c.attachmentsParsed; // 最初のログに出す画像は、保存したファイルから読み直す
  }

  // 添付を、このカードの置き場所に保存してカードに記録する（最初の指示の添付）
  saveCardAttachments(card, parsed) {
    if (!parsed || !parsed.length) return;
    card.attachments = attachments.saveAttachments(this.attachRoot, card.id, parsed);
    // 最初のログに画像を出すときに読み直さないよう、start まで中身を持っておく（保存はしない）
    Object.defineProperty(card, 'attachmentsParsed', { value: parsed, enumerable: false, configurable: true, writable: true });
  }

  // 指示に、添付ファイルのパスを書き足す（エージェントから見えるパスで）
  withAttachments(c, text, atts) {
    if (!atts || !atts.length) return text;
    const w = wsl.parseWslPath(c.repoPath || '');
    return attachments.withAttachmentNote(text, atts, { toAgentPath: w ? (p) => wsl.toLinux(p) : undefined, inlineImages: agentOf(c) === 'claude' });
  }

  /**
   * スキルにしておくとよいものを提案してもらう。
   * 元のタスクのカードは使い回さず（完了したタスクを開き直したり、worktree を作り直したりしない）、
   * 新しい会話のカードを作って、元のタスクの中身を渡して提案してもらう
   * @returns {object} 作った会話のカード
   */
  suggestSkills(id) {
    const src = this.must(id);
    const similar = (src.skillSuggestSimilar || []).map((x) => this.store.card(x)).filter(Boolean);
    const chat = this.createChat({ message: buildSkillSuggestPrompt(src, similar), title: tr('スキルの提案: {title}', { title: src.title }), agent: this.helperAgent(src) });
    chat.skillSuggestFrom = src.id;
    // 提案に使ったタスクは、あとで似たタスクが完了しても、もう一度は数えない（同じ提案を何度も出さない）
    const now = Date.now();
    for (const x of [src, ...similar]) x.skillSuggestedAt = now;
    for (const n of this.store.notifications) {
      if (n.cardId === id && n.action === 'suggestSkills' && !n.actedAt) {
        n.actedAt = Date.now();
        n.read = true;
      }
    }
    this.changed(chat);
    return chat;
  }

  /**
   * 完了（マージ済み）のタスクについて話す。タスクは開き直さない（レビューに戻さず、マージもできない）。
   * worktree は作り直さずにリポジトリのフォルダで、計画モード（ファイルを変えない）で動かす。
   * 最初は新しい会話で始めて元のタスクの中身を渡し、2回目からはその会話の続きにする。
   * 修正が必要なときは「修正タスクを作る」で別のタスクにしてもらう
   */
  sendAfterDone(c, message, skill, atts, parsed) {
    const first = !c.afterDoneSession;
    if (first) this.log(c, 'system',tr('完了したタスクについて話します（ファイルは変えません。修正が必要なときは「修正タスクを作る」から別のタスクにしてください）'));
    this.log(c, 'user', message, userLogExtra(skill, atts, parsed));
    // 前の作業の会話は worktree のフォルダに保存されているので使わない。完了後の会話はその会話だけを続ける
    c.sessionId = c.afterDoneSession || null;
    c.forkNext = false;
    c.afterDone = true;
    c.afterDoneAt = Date.now();
    const notes = this.takeShellNotes(c);
    this.enqueue(c, this.skillPrompt(c, skill, this.withAttachments(c, notes + (first ? buildAfterDonePrompt(c, message) : message), atts)), atts);
  }

  /**
   * チャットの「! コマンド」を、タスクのフォルダ（worktree。まだ無ければリポジトリ）でユーザーのログインシェルを使って動かす。
   * 出力は少しずつログ（shell_out）に足し、終わったら shell_end を足す。結果は次の指示でエージェントに伝える
   */
  runShell(c, command) {
    if (!command) throw new Error(tr('「!」のあとに、実行するコマンドを書いてください'));
    if (this.shellRuns.has(c.id)) throw new Error(tr('前のコマンドがまだ動いています。終わるのを待つか、止めてから送ってください'));
    const cwd = c.worktreePath && fs.existsSync(c.worktreePath) ? c.worktreePath : c.repoPath;
    if (!cwd || !fs.existsSync(cwd)) throw new Error(tr('コマンドを動かすフォルダが見つかりません: {path}', { path: cwd || '' }));
    this.log(c, 'user', `! ${command}`);
    this.log(c, 'shell', command);
    let buf = '';
    let all = '';
    let chunks = 0;
    let timer = null;
    const flush = () => {
      clearTimeout(timer);
      timer = null;
      if (!buf || !this.store.card(c.id)) return;
      this.log(c, 'shell_out', buf);
      buf = '';
      chunks++;
    };
    const onOutput = (text) => {
      const t = appendOutput('', text);
      if (!t) return;
      const room = SHELL_MAX_OUTPUT - all.length;
      all = (all + t).slice(-SHELL_MAX_OUTPUT);
      if (room <= 0) return; // ログに残すのはここまで（エージェントには最後の分を伝える）
      buf += t.slice(0, room);
      if (chunks < SHELL_MAX_CHUNKS && !timer) timer = setTimeout(flush, SHELL_FLUSH_MS);
    };
    const handle = startScript({ cwd, script: command, env: this.scriptEnv(c), timeoutMs: this.opts?.shellTimeoutMs || SHELL_TIMEOUT_MS, onOutput, login: true });
    this.shellRuns.set(c.id, handle);
    c.shellRunning = true;
    this.changed(c);
    handle.done.then((r) => {
      this.shellRuns.delete(c.id);
      if (!this.store.card(c.id)) return;
      flush();
      delete c.shellRunning;
      const status = shellStatusText(r);
      this.log(c, 'shell_end', '', { code: r.code ?? null, signal: r.signal || null, stopped: !!r.stopped, timedOut: !!r.timedOut, error: r.error || null, truncated: all.length >= SHELL_MAX_OUTPUT || undefined });
      c.shellNotes = [...(c.shellNotes || []), { command, status, output: all.slice(-SHELL_NOTE_OUTPUT).trim() }].slice(-SHELL_MAX_NOTES);
      this.changed(c);
    });
  }

  // 「!」で動かしたコマンドの結果（まだエージェントに伝えていない分）を、次の指示に付ける文にして取り出す
  takeShellNotes(c) {
    const notes = c.shellNotes;
    if (!notes || !notes.length) return '';
    delete c.shellNotes;
    return shellNotesText(notes);
  }

  // atts: この指示に添付したファイル（Claude Code には画像をそのまま渡す。パスは prompt に書いてある）
  // opts.progressFollow: 追加指示。起動するときに、その分の進み具合の報告のルールを添える（記録・ログには残さない）
  // opts.subtaskFollow: 追加指示。起動するときに、大きな指示ならサブタスクに分けて提案してもらうルールを添える（記録・ログには残さない）
  enqueue(c, prompt, atts, opts) {
    if (this.shuttingDown) throw new Error(tr('アプリを終了しています'));
    if (opts && opts.progressFollow) c.progressFollow = true;
    else delete c.progressFollow;
    if (opts && opts.subtaskFollow) c.subtaskFollow = true;
    else delete c.subtaskFollow;
    if (opts && opts.delegateFollow) c.delegateFollow = true;
    else delete c.delegateFollow;
    c.pendingAttachments = atts && atts.length ? atts : null;
    if (c.later) {
      // あとでに置いていたタスクを動かした: 列に戻す
      c.later = null;
      this.log(c, 'system', tr('開始したので、あとでから戻しました'));
    }
    c.interrupted = null;
    c.overlapHold = null; // 重なりで待たせていても、指示を送ったら動かす
    c.awaitingReply = false;
    c.lastText = '';
    c.lastSpecUnclear = false;
    c.lastKind = null;
    c.specQuestions = null;
    c.lastSubtaskPlan = null;
    c.lastSubtasksMarked = false;
    c.lastPlanMarked = false;
    c.lastPlanText = '';
    c.pendingPrompt = prompt;
    delete c.progressReport; // 前の実行の進み具合（100% など）を、順番待ちのあいだも出さない
    c.status = 'queued';
    c.queuedAt = Date.now();
    c.error = null;
    this.changed(c);
    this.pump();
  }

  // 同時実行数の上限まで、待機中のカードを起動する
  pump() {
    if (this.shuttingDown) return; // 終了中は新しく起動しない（待機中のまま保存し、次の起動で再開できるようにする）
    const max = Math.max(1, Number(this.store.settings.maxParallel) || 1);
    // 会話（チャット）は軽いので、同時実行数に数えずすぐに動かす（タスクが詰まっていても返事が来るように）
    let running = this.store.cards.filter((c) => c.status === 'running' && !isChat(c)).length;
    // 優先度の高いものから始める（同じなら待ち始めた順）。「今すぐ始める」で席を譲ってもらったタスクは、いちばん先
    const queued = this.store.cards.filter((c) => c.status === 'queued').sort((a, b) => (b.startNow ? 1 : 0) - (a.startNow ? 1 : 0) || Priority.compareQueue(a, b, (x) => this.priorityOf(x)));
    for (const c of queued) {
      // 予算（金額）の上限に届いたタスクは起動しない（Pipeline の次の工程・CI の自動修正なども、確認してから）
      if (this.holdForBudget(c)) continue;
      if (!isChat(c)) {
        if (running >= max) continue;
        running++;
      }
      c.status = 'running';
      c.startedAt = Date.now();
      delete c.paused; // 席を譲って待っていた: また動き出した
      delete c.startNow;
      delete c.progressReport; // 進み具合の報告は実行ごと（前の実行の 100% を残さない）
      // Pipeline: 今の工程を最初に始めた時刻（追加指示で続けたときは変えない）
      if (c.relay && !isChat(c) && !c.relay.stepStartedAt) c.relay.stepStartedAt = c.startedAt;
      this.changed(c);
      this.launch(c).catch((err) => this.fail(c, err.message));
    }
    // 設定: 優先度「高」のタスクが上限で待っていたら、優先度の低いタスクに席を譲ってもらう
    if (this.store.settings.yieldToHigh) this.yieldForWaiting(max);
  }

  // ---------- 優先度と、席を譲る（一時停止） ----------

  // カードの優先度。サブタスク・Pipeline の並列の枝は、自分に付いていなければ親の優先度に従う
  priorityOf(c) {
    if (c && c.priority) return Priority.clean(c.priority);
    const parent = (c && c.subtaskOf && this.store.card(c.subtaskOf.parent)) || (c && c.relay && c.relay.branchOf && this.store.card(c.relay.branchOf.parent));
    return parent && parent !== c && parent.priority ? Priority.clean(parent.priority) : Priority.DEFAULT;
  }

  setPriority(id, priority) {
    const c = this.must(id);
    const p = Priority.clean(priority);
    if (p === Priority.DEFAULT) delete c.priority;
    else c.priority = p;
    this.changed(c);
    this.pump(); // 待っている順番を並べ直す
    return p;
  }

  // 席を譲れる実行中のタスク（エージェントが動いているもの。会話・完了後の会話・コンフリクトの解消中・譲っている途中は外す）
  yieldableRuns() {
    return this.store.cards.filter((c) => c.status === 'running' && !isChat(c) && !c.afterDone && !c.yielding && !c.stopRequested && !c.conflict && this.procs.has(c.id));
  }

  // 上限で待っている優先度「高」のタスクの数だけ、優先度の低いタスクに席を譲ってもらう（譲っている途中の分は数えない）
  yieldForWaiting(max) {
    const running = this.store.cards.filter((c) => c.status === 'running' && !isChat(c)).length;
    if (running < max) return;
    const waiting = this.store.cards
      .filter((c) => c.status === 'queued' && !isChat(c) && this.priorityOf(c) === 'high')
      .sort((a, b) => Priority.compareQueue(a, b, (x) => this.priorityOf(x)));
    let freeing = this.store.cards.filter((c) => c.yielding).length;
    for (const w of waiting) {
      if (freeing > 0) {
        freeing--;
        continue;
      }
      const v = Priority.pickYield(this.yieldableRuns(), this.priorityOf(w), (x) => this.priorityOf(x));
      if (!v) break;
      this.yieldRun(v, w);
    }
  }

  // 待機中のタスクを、優先度の低い実行中のタスクに席を譲ってもらって、すぐに始める
  startNow(id) {
    const c = this.must(id);
    if (c.status !== 'queued') throw new Error(tr('順番を待っているタスクではありません'));
    const max = Math.max(1, Number(this.store.settings.maxParallel) || 1);
    const running = this.store.cards.filter((x) => x.status === 'running' && !isChat(x)).length;
    if (running < max || isChat(c)) return this.pump();
    const v = Priority.pickYield(this.yieldableRuns(), this.priorityOf(c), (x) => this.priorityOf(x));
    if (!v) throw new Error(tr('席を譲れる、優先度の低い実行中のタスクがありません'));
    // 譲ってもらった席は、ほかの待機中より先にこのタスクが使う
    c.startNow = true;
    this.yieldRun(v, c);
  }

  // 実行中のタスクを一時停止する。作業をコミットしてから順番待ちに戻し（finish → requeueYielded）、席が空いたら続きから動かす
  yieldRun(v, to) {
    const child = this.procs.get(v.id);
    if (!child) return;
    v.yielding = { for: to.id, title: to.title, at: Date.now(), queuedAt: v.queuedAt || Date.now() };
    this.log(v, 'system', tr('優先度の高いタスク「{title}」に席を譲るため、一時停止します。席が空いたら、続きから自動で再開します', { title: to.title }));
    this.log(to, 'system', tr('優先度の低いタスク「{title}」に一時停止してもらい、席が空いたら始めます', { title: v.title }));
    this.changed(v);
    v.stopRequested = true;
    this.denyAllPending(v.id, tr('優先度の高いタスクに席を譲るため、一時停止しました'));
    killTree(child);
  }

  // 席を譲って止まったタスクを、順番待ちに戻す（同じ会話の続きから。会話が始まる前なら同じ指示で）
  requeueYielded(c) {
    const y = c.yielding;
    delete c.yielding;
    c.stopRequested = false;
    this.addRunTime(c);
    c.finishedAt = Date.now();
    const resume = isNoGit(c) ? FOLDER_YIELD_RESUME_PROMPT : YIELD_RESUME_PROMPT;
    const prompt = c.sessionId ? resume : c.lastPromptSent || this.firstPrompt(c);
    const atts = c.sessionId ? null : c.lastAttachmentsSent || null;
    c.paused = { at: Date.now(), for: y.for, title: y.title };
    this.log(c, 'system', tr('一時停止しました。席が空いたら、続きから自動で再開します'));
    this.enqueue(c, prompt, atts, { progressFollow: true });
    // 同じ優先度のタスクの中では、もとの順番のまま（あとから入ったタスクに抜かされない）
    if (c.status === 'queued') {
      c.queuedAt = y.queuedAt;
      this.changed(c);
    }
  }

  // ---------- 予算（金額・時間）の上限 ----------

  budgetLimits(c) {
    return Budget.limitsOf(c, this.store.repoSettings(c.repoPath));
  }

  // 実行が終わったとき、動いた時間をタスクの合計に足す
  addRunTime(c) {
    if (c.startedAt && c.runCountedFrom !== c.startedAt) {
      c.runMs = (Number(c.runMs) || 0) + Math.max(0, Date.now() - c.startedAt);
      c.runCountedFrom = c.startedAt; // 同じ実行を二重に足さない
    }
  }

  // 金額の上限に届いたら止めて確認する（会話は対象外）
  // turnOver: エージェントがターンを終えたところ（プロセスはこのあと自分で終わるので止めない）
  checkBudget(c, { turnOver = false } = {}) {
    if (isChat(c) || c.budgetHold) return false;
    const limits = this.budgetLimits(c);
    if (!Budget.overUsd(c, limits)) return false;
    this.raiseBudgetHold(c, limits);
    // 動いているエージェントは止める（止まったあとは「レビュー」で、上限を上げると続きから動かせる）
    if (!turnOver && this.procs.has(c.id)) {
      c.budgetHold.stopped = true;
      try {
        this.stop(c.id);
      } catch {
        /* もう止まっている */
      }
    }
    return true;
  }

  raiseBudgetHold(c, limits, pending) {
    const spent = Number(c.costUsd) || 0;
    c.budgetHold = { usd: limits.usd, spent, at: Date.now(), ...(pending ? { pending } : {}) };
    const body = tr('このタスクの金額が ${spent} になり、上限の ${limit} に届いたので止めました。続けるときは、上限を上げてください。', { spent: spent.toFixed(2), limit: limits.usd.toFixed(2) });
    this.log(c, 'system', body);
    this.notify(c, 'budget', tr('予算の上限: {title}', { title: c.title }), body);
    this.changed(c);
  }

  // 起動する前に、金額の上限に届いていないかを確かめる。届いていれば起動せずに止めておく（true）
  holdForBudget(c) {
    if (isChat(c)) return false;
    const limits = this.budgetLimits(c);
    if (!Budget.overUsd(c, limits)) {
      // 上限を上げてから追加指示などで動かした: 止めた表示は消す
      if (c.budgetHold) c.budgetHold = null;
      return false;
    }
    // 動かそうとしていた指示は、上限を上げて続けるときに使う
    const pending = { prompt: c.pendingPrompt || '', attachments: c.pendingAttachments || null, afterDone: !!c.afterDone, progressFollow: !!c.progressFollow, subtaskFollow: !!c.subtaskFollow, delegateFollow: !!c.delegateFollow };
    c.pendingPrompt = null;
    c.pendingAttachments = null;
    if (c.afterDone) {
      c.afterDone = false;
      c.status = 'done';
    } else c.status = hasWorkplace(c) ? 'review' : 'todo';
    if (c.budgetHold) {
      c.budgetHold.pending = pending;
      this.log(c, 'system', tr('予算の上限に届いているので、起動しませんでした。続けるときは、上限を上げてください。'));
      this.changed(c);
    } else this.raiseBudgetHold(c, limits, pending);
    return true;
  }

  // 動いているタスクの時間の目安を確かめて、超えたら1回だけ知らせる
  checkBudgetTimes(now = Date.now()) {
    for (const c of this.store.cards) {
      if (c.status !== 'running' || isChat(c)) continue;
      const limits = this.budgetLimits(c);
      if (!limits.minutes || c.budgetTimeNotified === limits.minutes) continue;
      if (!Budget.overMinutes(c, limits, now)) continue;
      c.budgetTimeNotified = limits.minutes;
      const body = tr('このタスクが動いた時間が、目安の {minutes} 分を超えました（止めずに続けています）。', { minutes: limits.minutes });
      this.log(c, 'system', body);
      this.notify(c, 'budgetTime', tr('時間の目安を超えました: {title}', { title: c.title }), body);
      this.changed(c);
    }
  }

  /**
   * タスクの上限を変える
   * @param {{ usd?: number|null|'', minutes?: number|null|'' }} budget 省いたものは変えない。null / '' はプロジェクトの設定に従う、0 は上限なし
   */
  setBudget(id, { usd, minutes } = {}) {
    const c = this.must(id);
    if (usd !== undefined) {
      const v = Budget.cleanCardValue(usd, Budget.cleanUsd);
      if (v === null) delete c.budgetUsd;
      else c.budgetUsd = v;
    }
    if (minutes !== undefined) {
      const v = Budget.cleanCardValue(minutes, Budget.cleanMinutes);
      if (v === null) delete c.budgetMinutes;
      else c.budgetMinutes = v;
    }
    const limits = this.budgetLimits(c);
    // 上限を上げて届かなくなった: 止めた表示は残し、続けるかどうかはユーザーが選ぶ（continueOverBudget）
    if (c.budgetHold && !Budget.overUsd(c, limits)) c.budgetHold.usd = limits.usd;
    if (c.budgetTimeNotified && c.budgetTimeNotified !== limits.minutes) delete c.budgetTimeNotified;
    this.changed(c);
    return this.publicBudget(c);
  }

  publicBudget(c) {
    const limits = this.budgetLimits(c);
    return { ...limits, spent: Number(c.costUsd) || 0, runMs: Budget.runMsOf(c), hold: c.budgetHold || null };
  }

  // 上限を上げて（usd を省けば今の上限のまま）、止めたところから続ける
  continueOverBudget(id, { usd } = {}) {
    const c = this.must(id);
    if (usd !== undefined) this.setBudget(id, { usd });
    const limits = this.budgetLimits(c);
    if (Budget.overUsd(c, limits)) throw new Error(tr('金額の上限が、今の金額（${spent}）以下です。上限を上げるか、上限なしにしてください', { spent: (Number(c.costUsd) || 0).toFixed(2) }));
    if (c.status === 'running' || c.status === 'queued') throw new Error(tr('このタスクはもう動いています'));
    const hold = c.budgetHold;
    c.budgetHold = null;
    this.log(c, 'system', limits.usd ? tr('金額の上限を ${limit} にして続けます', { limit: limits.usd.toFixed(2) }) : tr('金額の上限をなくして続けます'));
    const p = hold && hold.pending;
    if (p && p.prompt) {
      if (p.afterDone) c.afterDone = true;
      this.enqueue(c, p.prompt, p.attachments, { progressFollow: p.progressFollow, subtaskFollow: p.subtaskFollow, delegateFollow: p.delegateFollow });
    } else if (hold && hold.stopped && c.status !== 'done' && hasWorkplace(c)) {
      // エージェントの途中で止めた: 続きから動かしてもらう
      this.enqueue(c, BUDGET_CONTINUE_PROMPT, null, { progressFollow: true });
    } else this.changed(c);
    return this.publicBudget(c);
  }

  // ---------- あとで（列から外して置いておき、決めた時刻に戻す） ----------

  /**
   * タスクをあとでに置く。もう置いているときは、戻す時刻だけ変える
   * @param {number|null} at 戻す時刻（ミリ秒）。null なら、手で戻すまで置いておく
   */
  setLater(id, at, now = Date.now()) {
    const c = this.must(id);
    this.assertNotRewinding(c);
    const err = Later.parkError(c);
    if (err) throw new Error(err);
    const t = Later.cleanAt(at, now);
    if (t.error) throw new Error(t.error);
    const was = c.later;
    c.later = { at: t.at, since: (was && was.since) || now };
    const when = t.at ? new Date(t.at).toLocaleString(I18n.locale(), { dateStyle: 'medium', timeStyle: 'short' }) : '';
    this.log(c, 'system', was
      ? (when ? tr('あとでから戻す日時を {when} にしました', { when }) : tr('あとでから戻す日時を決めずに置いておきます'))
      : (when ? tr('あとでに置きました（{when} に列へ戻します）', { when }) : tr('あとでに置きました（戻す日時は決めていません）')));
    this.changed(c);
    return c.later;
  }

  // あとでから、今すぐ列に戻す
  returnLater(id) {
    const c = this.must(id);
    if (!c.later) return;
    c.later = null;
    this.log(c, 'system', tr('あとでから戻しました'));
    this.changed(c);
  }

  // 戻す時刻が来たタスクを列に戻して知らせる
  wakeLater(now = Date.now()) {
    for (const c of Later.due(this.store.cards, now)) {
      c.later = null;
      const body = tr('決めた時刻になったので、ボードの列に戻しました。');
      this.log(c, 'system', body);
      this.notify(c, 'later', tr('あとでにしていたタスクを戻しました: {title}', { title: c.title }), body);
      this.changed(c);
    }
  }

  // 止めた表示だけ消す（続けない）。上限に届いたままなら、次に動かそうとしたときにまた止める
  dismissBudgetHold(id) {
    const c = this.must(id);
    c.budgetHold = null;
    this.changed(c);
  }

  fail(c, msg) {
    this.procs.delete(c.id);
    if (!this.store.card(c.id)) return;
    this.addRunTime(c);
    // 完了したタスクについての会話は、失敗しても「完了」のまま（レビューやエラーの列に戻さない）
    const afterDone = !!c.afterDone;
    c.afterDone = false;
    c.status = afterDone ? 'done' : 'failed';
    c.error = msg;
    if (isChat(c)) c.unread = true;
    this.log(c, 'error', msg);
    this.dropFollowBtw(c);
    this.changed(c);
    this.pump();
  }

  stop(id) {
    const c = this.must(id);
    delete c.yielding; // 自分で止めた: 席を譲ったあとに順番待ちへ戻さない
    delete c.paused;
    delete c.startNow;
    if (c.status === 'queued') {
      if (c.afterDone) {
        c.afterDone = false;
        c.status = 'done';
      } else c.status = hasWorkplace(c) ? 'review' : 'todo';
      this.changed(c);
      return;
    }
    const child = this.procs.get(id);
    const execution = this.executions.get(id);
    if (execution) {
      execution.stop();
      if (!child) {
        const setup = this.scriptRuns.get(id);
        if (setup?.running && setup.auto) setup.handle.stop();
        return;
      }
    }
    // チャットの「!」で動かしているコマンド（エージェントが動いていないとき）
    const shell = this.shellRuns.get(id);
    if (shell && !child) {
      shell.stop();
      return;
    }
    if (!child) {
      // エージェントの開始前にセットアップスクリプトが動いているところ
      const run = this.scriptRuns.get(id);
      if (run?.running && run.auto) {
        run.handle.stop();
        return;
      }
      throw new Error(tr('実行中ではありません'));
    }
    c.stopRequested = true;
    this.denyAllPending(id, tr('停止されました'));
    killTree(child);
  }

  stopAll() {
    for (const [id, execution] of this.executions) {
      execution.stop();
      const setup = this.scriptRuns.get(id);
      if (setup?.running && setup.auto) setup.handle.stop();
    }
    for (const shell of this.shellRuns.values()) shell.stop();
    for (const [id, child] of this.procs) {
      const c = this.store.card(id);
      if (c) c.stopRequested = true;
      killTree(child);
    }
  }

  // ---------- worktree と claude の起動 ----------

  async prepareWorktree(c) {
    const top = await git.toplevel(c.repoPath);
    if (!top) throw new Error(tr('{repoPath} は git リポジトリではありません', { repoPath: c.repoPath }));
    const reopen = c.reopenBase && (await git.branchExists(top, c.reopenBase)) ? c.reopenBase : null;
    // Pipelineの並列の枝は、親のカードのブランチから分ける
    if (c.flowBase && !(await git.branchExists(top, c.flowBase))) throw new Error(tr('並列の枝を分ける元のブランチ {flowBase} が見つかりません', { flowBase: c.flowBase }));
    // スプリントごとのブランチ（設定でオンのとき）: スプリントに入っているタスクは、スプリントのブランチから始める
    const sprint = c.flowBase || reopen ? null : await this.sprintBaseOf(c, top);
    const base = c.flowBase || reopen || sprint || this.store.repoSettings(c.repoPath).baseBranch || (await git.currentBranch(top));
    if (base === 'HEAD') throw new Error(tr('ベースブランチが決まりません（detached HEAD）。設定でベースブランチを指定してください'));
    const baseCommit = await git.revParse(top, base);
    let branch = c.issue ? `agent/issue-${IssueRef.branchPart(c.issue)}-${c.id}` : `agent/${slugify(c.title)}-${c.id}`;
    const rule = c.flowBase ? '' : String(this.store.repoSettings(c.repoPath).branchNamingRule || '').trim(); // 並列の枝は、あとでマージして消すのでいつもの名前
    if (rule) {
      // 続きのときは前と同じ名前から番号を付けていく
      const prev = c.reopenFrom !== undefined && c.namedBranch ? c.namedBranch : null;
      try {
        const named = prev || (await this.generateBranchName(c, rule, top));
        await git.checkBranchName(top, named);
        branch = named;
        c.namedBranch = named;
      } catch (err) {
        this.log(c, 'error',tr('命名規則からブランチ名を決められなかったので、いつもの名前にします: {message}', { message: err.message }));
      }
    }
    if (c.namedBranch && branch === c.namedBranch && c.reopenFrom === undefined) {
      // 命名規則の名前がもう使われていたら、番号を付けてぶつからないようにする
      const stem = branch;
      for (let n = 2; await git.branchExists(top, branch); n++) branch = `${stem}-${n}`;
    }
    if (c.reopenFrom !== undefined) {
      // 続きのときは、前のブランチ（origin に PR として残っていることもある）とぶつからない名前にする
      const stem = branch;
      for (let n = 2; (c.prUrl && n === 2) || (await git.branchExists(top, branch)); n++) branch = `${stem}-${n}`;
    }
    const wt = path.join(path.dirname(top), `${path.basename(top)}.worktrees`, c.id);
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    if (fs.existsSync(wt)) await git.removeWorktree(top, wt);
    await git.addWorktree(top, wt, branch, baseCommit);
    Object.assign(c, { worktreePath: wt, branch, baseBranch: base, baseCommit });
    if (c.reopenFrom !== undefined) {
      // 前の PR はもう片付いたものとして、次は新しい PR を作る
      c.prUrl = null;
      c.prState = null;
      c.prMergedAt = null;
      c.prCheckError = null;
      c.prMergeable = null;
      c.prChecks = null;
      c.ciFix = null;
      c.flakyRetry = null;
      c.prReview = null;
      c.prReviewError = null;
      c.reviewFix = null;
      c.reviewHandled = null;
      c.finalDiff = null;
      delete c.reopenBase;
      delete c.reopenFrom;
    }
    this.log(c, 'system',tr('worktree を作成しました: {wt}（ブランチ {branch} / ベース {base}）', { wt, branch, base }));
    await this.ensureDevPort(c);
    c.setupPending = !!this.scriptOf(c, 'setup');
    this.changed(c);
    await this.ensureSetup(c);
  }

  // ---------- スプリントごとのブランチ ----------

  // タスクを始めるときのスプリントのブランチ（使わないときは null）。まだなければ、ベースブランチから作る
  async sprintBaseOf(c, top) {
    if (!this.store.repoSettings(c.repoPath).sprintBranch) return null;
    if (c.subtaskOf || (c.relay && c.relay.branchOf)) return null; // 親のブランチから分けるもの
    const pick = CycleModel.branchCycleFor(c, this.store.cards, this.store.cyclesOf(c.repoPath));
    if (!pick.cycle) {
      if (pick.choices && pick.choices.length) {
        this.log(c, 'system', tr('複数のスプリント（{names}）に入っていて、ブランチを使うスプリントが選ばれていないので、ベースブランチから始めます（詳細の「スプリント」で選べます）', { names: pick.choices.map((x) => x.name).join(tr('、')) }));
      }
      return null;
    }
    const branch = await this.ensureSprintBranch(pick.cycle, top, c);
    c.sprintId = pick.cycle.id;
    return branch;
  }

  // スプリントのブランチを用意する（もうあればそれを使う）。名前と作成元をスプリントに覚える
  async ensureSprintBranch(cy, top, c) {
    if (cy.branch && (await git.branchExists(top, cy.branch))) return cy.branch;
    const name = cy.branch || CycleModel.sprintBranchName(cy);
    await git.checkBranchName(top, name);
    const from = this.store.repoSettings(cy.repoPath).baseBranch || (await git.currentBranch(top));
    if (from === 'HEAD') throw new Error(tr('ベースブランチが決まりません（detached HEAD）。設定でベースブランチを指定してください'));
    if (!(await git.branchExists(top, name))) {
      try {
        await git.createBranch(top, name, from);
        if (c) this.log(c, 'system', tr('スプリント「{name}」のブランチ {branch} を {base} から作成しました', { name: cy.name, branch: name, base: from }));
      } catch (err) {
        // 同時に始めた別のタスクが先に作ったときは、それを使う
        if (!(await git.branchExists(top, name))) throw err;
      }
    }
    cy.branch = name;
    if (!cy.branchBase) cy.branchBase = from;
    cy.updatedAt = Date.now();
    this.store.save();
    return name;
  }

  isSprintBranch(repoPath, branch) {
    return !!branch && this.store.cyclesOf(repoPath).some((x) => x.branch === branch);
  }

  // ブランチを用意してあるスプリント（と、その作成元のブランチ）
  async sprintWithBranch(id) {
    const cy = id && this.store.cycle(id);
    if (!cy) throw new Error(tr('スプリントが見つかりません（消されたかもしれません）'));
    const top = cy.repoPath;
    if (!cy.branch || !(await git.branchExists(top, cy.branch))) throw new Error(tr('スプリント「{name}」のブランチはまだありません（スプリントのタスクを始めると作ります）', { name: cy.name }));
    git.assertSafeRef(cy.branch);
    const target = cy.branchBase || this.store.repoSettings(top).baseBranch || (await git.currentBranch(top));
    if (!target || target === 'HEAD') throw new Error(tr('ベースブランチが決まりません（detached HEAD）。設定でベースブランチを指定してください'));
    git.assertSafeRef(target, tr('マージ先のブランチ名'));
    if (target === cy.branch) throw new Error(tr('タスク自身のブランチにはマージできません'));
    return { cy, top, target };
  }

  // スプリントのブランチを、作成元（ベース）のブランチへマージする。push なら origin にも反映する
  async mergeSprintBranch(id, opts = {}) {
    const { cy, top, target } = await this.sprintWithBranch(id);
    if (!(await git.branchExists(top, target))) throw new Error(tr('ブランチ {target} が見つかりません', { target }));
    const key = `sprint:${cy.id}`;
    this.merging = this.merging || new Set();
    if (this.merging.has(key)) throw new Error(tr('マージ中です'));
    this.merging.add(key);
    try {
      let dir = await git.worktreeForBranch(top, target);
      if (opts.push) {
        if (!(await git.hasRemote(top, 'origin'))) throw new Error(tr('このリポジトリには origin がありません。push せずにマージするか、origin を設定してください'));
        if (await git.fetchBranch(top, 'origin', target)) {
          const behind = await git.countCommits(top, `${target}..origin/${target}`);
          const ahead = await git.countCommits(top, `origin/${target}..${target}`);
          if (behind > 0 && ahead > 0) throw new Error(tr('ローカルの {target} と origin/{target2} が別々に進んでいます。先にターミナルで {target3} を origin/{target4} とそろえてから（git pull など）、もう一度マージしてください', { target, target2: target, target3: target, target4: target }));
          if (behind > 0) {
            if (dir && (await git.isDirty(dir))) throw new Error(tr('{target} をチェックアウトしている {dir} に未コミットの変更があるため、origin の最新を取り込めません', { target, dir }));
            await git.fastForward(top, target, `origin/${target}`, dir);
          }
        }
      }
      const ahead = await git.countCommits(top, `${target}..${cy.branch}`);
      if (ahead > 0) {
        let temp = null;
        if (!dir) {
          temp = path.join(`${top}.worktrees`, `_merge-sprint-${cy.id}-${Date.now()}`);
          fs.mkdirSync(path.dirname(temp), { recursive: true });
          try {
            await git.addWorktreeForBranch(top, temp, target);
            dir = temp;
          } catch (err) {
            const at = git.checkedOutAtFromError(err, top);
            if (!at) throw err;
            temp = null;
            dir = at;
          }
        }
        if (!temp) {
          const op = await git.operationInProgress(dir);
          if (op) throw new Error(tr('{target} をチェックアウトしている {dir} で {op} が途中です。終わらせるか中止してから、もう一度マージしてください。', { target, dir, op }));
          if (await git.isDirty(dir)) throw new Error(tr('{target} をチェックアウトしている {dir} に未コミットの変更があります。コミットするか退避してからマージしてください。', { target, dir }));
        }
        try {
          await git.merge(dir, cy.branch, `Merge sprint: ${cy.name}`, target);
        } catch (err) {
          if (!err.conflictFiles) throw err;
          throw new Error(tr('スプリントのブランチ {branch} が {target} とコンフリクトしています（{files}）。手元で解消するか、PR を作ってください', { branch: cy.branch, target, files: err.conflictFiles.join(', ') }));
        } finally {
          if (temp) await git.removeWorktree(top, temp);
        }
      }
      if (opts.push) await git.push(top, 'origin', target, false);
      cy.mergedAt = Date.now();
      cy.updatedAt = cy.mergedAt;
      this.store.save();
      return { target, merged: ahead > 0, pushed: !!opts.push };
    } finally {
      this.merging.delete(key);
    }
  }

  // スプリントのブランチを origin に push して、作成元（ベース）のブランチへの PR を作る
  async sprintPullRequest(id, opts = {}) {
    const { cy, top, target } = await this.sprintWithBranch(id);
    const hostText = (template, vars) => I18n.forHost(template, this.store.repoSettings(top).codeHost || '', vars);
    if (!(await git.hasRemote(top, 'origin'))) throw new Error(hostText(tr('このリポジトリに origin がありません。GitHub のリポジトリを origin に設定してください')));
    if ((await git.branchExists(top, target)) && (await git.countCommits(top, `${target}..${cy.branch}`)) === 0) {
      throw new Error(hostText(tr('{base} との差分がないので PR を作れません'), { base: target }));
    }
    await git.push(top, 'origin', cy.branch, true);
    const tasks = this.store.cards.filter((x) => x.repoPath === top && (x.mergedInto || []).includes(cy.branch) && !x.subtaskOf && !(x.relay && x.relay.branchOf));
    const lines = [cy.goal ? `${cy.goal}\n` : '', ...tasks.map((x) => `- ${x.title}`)].filter(Boolean);
    const fields = {
      head: cy.branch,
      base: target,
      title: String(opts.title || '').trim() || `Sprint: ${cy.name}`,
      body: opts.body != null && String(opts.body).trim() ? String(opts.body) : lines.join('\n') || `Sprint: ${cy.name}`,
    };
    const host = await this.codeHostOf(top);
    let pr;
    if (host) {
      pr = await this.trackers.call(host, 'createMergeRequest', { repoPath: top }, fields);
    } else {
      const slug = await github.repoSlug(top).catch(() => null);
      pr = await ghCli.createPullRequest({ ...fields, cwd: top, repo: slug ? `${slug.owner}/${slug.repo}` : undefined, gh: this.opts.ghPath });
    }
    cy.prUrl = pr.url;
    cy.updatedAt = Date.now();
    this.store.save();
    return { url: pr.url, created: pr.created, target };
  }

  // ---------- worktree のスクリプト（セットアップ・片付け・実行） ----------

  scriptOf(c, kind) {
    return cleanScript(this.store.repoSettings(c.repoPath)[SCRIPT_SETTINGS[kind]]);
  }

  scriptEnv(c) {
    const p = (dir) => (wsl.isWslPath(dir) ? wsl.toLinux(dir) : dir);
    return {
      WORKTREE_KANBAN_ROOT: p(c.repoPath),
      WORKTREE_KANBAN_WORKTREE: p(c.worktreePath),
      WORKTREE_KANBAN_BRANCH: c.branch || '',
      WORKTREE_KANBAN_BASE_BRANCH: c.baseBranch || '',
      WORKTREE_KANBAN_TASK_ID: c.id,
      ...this.portEnv(c),
    };
  }

  // ---------- タスクごとのポート（worktree はファイルしか分けないので、開発サーバーがぶつからないように分ける） ----------

  portEnv(c) {
    if (!c.devPort) return {};
    return { WORKTREE_KANBAN_PORT: String(c.devPort), WORKTREE_KANBAN_PORT_COUNT: String(c.devPortCount || PORT_COUNT), PORT: String(c.devPort) };
  }

  // 空いているポートの組をタスクに割り当てる。一度決めたら、worktree を消すまで変えない
  // 探し始める番号と1つのタスクの数は、プロジェクトの設定（リポジトリの共有ファイルでも決められる）
  async ensureDevPort(c) {
    if (c.devPort) return;
    const rs = this.store.repoSettings(c.repoPath);
    const count = parseInt(rs.portCount, 10) || PORT_COUNT;
    const start = parseInt(rs.portStart, 10) || PORT_START;
    // 初期値（20000 から 10 個ずつ）なら 30000 まで。数を変えたときも、同じだけの組を探す
    const end = Math.min(65536, start + count * ((PORT_END - PORT_START) / PORT_COUNT));
    // ほかのタスクの組と重なる番号は使わない（プロジェクトごとに数が違うことがある）
    const taken = (port) => this.store.cards.some((o) => o !== c && o.devPort && o.devPort < port + count && port < o.devPort + (o.devPortCount || PORT_COUNT));
    for (let port = start; port + count <= end && !c.devPort; port += count) {
      if (taken(port) || !(await portsFree(port, count))) continue;
      // 確かめているあいだに、同じ番号を別のタスクが取っていることがある
      if (!c.devPort && !taken(port)) {
        c.devPort = port;
        c.devPortCount = count;
      }
    }
    if (!c.devPort) this.log(c, 'error', tr('開発サーバーのポートに空きがないので、PORT を渡さずに動かします'));
  }

  // リポジトリの共有ファイル（.worktree-kanban/settings.json）から来たスクリプトは、初めて動かすときと中身が変わったときに確かめる
  async allowScript(c, kind, script) {
    const repo = c.repoPath;
    if (!this.store.isSharedScript(repo, kind) || this.store.isScriptApproved(repo, kind, script)) return true;
    const ask = this.opts.confirmScript;
    if (typeof ask !== 'function') return false;
    // 同時に始めたタスクで、同じスクリプトを何度も聞かない
    const key = `${repo}\n${kind}\n${script}`;
    if (!this.scriptAsks) this.scriptAsks = new Map();
    let p = this.scriptAsks.get(key);
    if (!p) {
      p = Promise.resolve()
        .then(() => ask({ repoPath: repo, kind, script }))
        .then((ok) => {
          if (ok) {
            this.store.approveScript(repo, kind, script);
            this.store.save();
          }
          return !!ok;
        })
        .catch(() => false)
        .finally(() => this.scriptAsks.delete(key));
      this.scriptAsks.set(key, p);
    }
    return p;
  }

  // 1つのタスクで同時に動かすスクリプトは1つだけ（出力の表示も1つ）
  execScript(c, kind, script, { auto = false, timeoutMs = 0 } = {}) {
    const run = { kind, auto, running: true, output: '', startedAt: Date.now(), endedAt: null, code: null, signal: null, stopped: false, timedOut: false, error: null };
    run.handle = startScript({ cwd: c.worktreePath, script, env: this.scriptEnv(c), timeoutMs, onOutput: (text) => (run.output = appendOutput(run.output, text)) });
    this.scriptRuns.set(c.id, run);
    return run.handle.done.then((r) => {
      Object.assign(run, r, { running: false, endedAt: Date.now() });
      this.recordScriptTests(c, run, script);
      return run;
    });
  }

  // ---------- テスト結果（src/test-results.js） ----------

  // セットアップ・実行スクリプトの出力からテストの結果を読み取り、カードに載せる（片付けは見ない）
  recordScriptTests(c, run, script) {
    if (run.kind === 'teardown' || !this.store.card(c.id)) return;
    const report = c.testReport || {};
    const next = TestResults.fromScript(report.script || null, run);
    if (!next) return;
    // 直させたあとに動かし直すときに、同じスクリプトを使う（自分で止めた・時間切れのものは、終わらないスクリプトなので動かし直さない）
    next.rerun = !run.stopped && !run.timedOut && typeof run.code === 'number' ? { kind: run.kind, script } : null;
    const same = TestResults.sameResult(report.script, next);
    c.testReport = { ...report, script: next };
    if (!same) {
      const label = run.kind === 'setup' ? tr('セットアップスクリプト') : tr('実行スクリプト');
      if (next.failed) this.log(c, 'error', tr('{label}のテスト: 通った {passed} / 落ちた {failed} / 新しく落ちた {fresh}', { label, passed: next.passed, failed: next.failed, fresh: next.newFailed.length }));
      else this.log(c, 'system', tr('{label}のテスト: すべて通りました（{passed} 件）', { label, passed: next.passed }));
      if (next.newFailed.length) this.notify(c, 'failed', tr('新しく落ちたテストがあります: {title}', { title: c.title }), next.newFailed.slice(0, 5).join(', '));
    }
    this.changed(c);
  }

  // PR の CI の結果を、テスト結果に載せる（チェックがすべて終わってから）
  recordCiTests(c) {
    const report = c.testReport || {};
    const next = TestResults.fromChecks(report.ci || null, c.prChecks);
    if (!next || TestResults.sameResult(report.ci, next)) return false;
    c.testReport = { ...report, ci: next };
    return true;
  }

  /**
   * 落ちたテストを、ボタン1つでエージェントに直させる
   * @param {string} id
   * @param {{ source?: 'script'|'ci', name?: string }} [opts] name を省くと、その読み取り元で落ちたものをすべて
   */
  fixTests(id, { source = 'script', name = '' } = {}) {
    const c = this.must(id);
    const report = c.testReport || {};
    if (source === 'ci') {
      const ch = c.prChecks;
      if (!c.prUrl || c.prState !== 'OPEN' || ch?.state !== 'FAILURE') throw new Error(tr('CI は失敗していません'));
      if (!name) return this.fixCi(id);
      const failed = ch.failed.filter((x) => x.name === name);
      if (!failed.length) throw new Error(tr('そのテストはもう落ちていません'));
      this.assertCanFixTests(c);
      c.ciFix = { sha: ch.sha, attempts: (c.ciFix?.attempts || 0) + 1, running: true };
      const prompt = buildCiFixPrompt(c, { ...ch, failed });
      this.log(c, 'user', prompt);
      this.enqueue(c, prompt);
      return;
    }
    const r = report.script;
    if (!r || !r.failed) throw new Error(tr('落ちたテストはありません'));
    if (name && !(r.failedTests || []).includes(name)) throw new Error(tr('そのテストはもう落ちていません'));
    this.assertCanFixTests(c);
    const label = r.kind === 'setup' ? tr('セットアップスクリプト') : tr('実行スクリプト');
    c.testFix = { running: true, names: name ? [name] : [], at: Date.now() };
    const prompt = TestResults.buildFixPrompt(r, name ? [name] : [], label);
    this.log(c, 'user', prompt);
    this.enqueue(c, prompt);
  }

  assertCanFixTests(c) {
    if (!c.worktreePath || !fs.existsSync(c.worktreePath)) throw new Error(tr('worktree がないので、アプリの中では直せません'));
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('実行中は直し始められません'));
    if (c.conflict) throw new Error(tr('コンフリクトを解消してから直してください'));
    if (this.merging?.has(c.id)) throw new Error(tr('処理中です'));
    this.assertNotInRelayJoin(c);
  }

  // 直させた実行が終わったら、同じスクリプトを動かし直して、結果を確かめる
  async rerunTestsAfterFix(c) {
    const rr = c.testReport?.script?.rerun;
    if (!rr || !c.worktreePath || !fs.existsSync(c.worktreePath) || this.scriptRuns.get(c.id)?.running) return;
    // 共有スクリプトを許可していないとき・中身が変わったときは、勝手に動かさない
    if (this.scriptOf(c, rr.kind) !== rr.script || (this.store.isSharedScript(c.repoPath, rr.kind) && !this.store.isScriptApproved(c.repoPath, rr.kind, rr.script))) return;
    this.log(c, 'system', tr('テストを直したので、スクリプトを動かし直して確かめます'));
    this.changed(c);
    await this.execScript(c, rr.kind, rr.script);
  }

  async stopRunningScript(id) {
    const run = this.scriptRuns.get(id);
    if (run?.running) await run.handle.stop();
  }

  // セットアップが済んでいなければ動かす。失敗したら throw して、エージェントを始めない（タスクはエラーになる）
  async ensureSetup(c) {
    if (!c.setupPending) return;
    const script = this.scriptOf(c, 'setup');
    if (!script) {
      delete c.setupPending;
      return;
    }
    if (!(await this.allowScript(c, 'setup', script))) throw new Error(tr('リポジトリで共有しているセットアップスクリプト（{file}）を動かすのを許可しなかったので、エージェントは開始していません。設定の「チームで共有」で許可するか、この PC のスクリプトに書き換えてください', { file: SHARED_REL }));
    await this.stopRunningScript(c.id);
    await this.ensureDevPort(c);
    this.log(c, 'system', tr('セットアップスクリプトを実行します'));
    this.changed(c);
    const run = await this.execScript(c, 'setup', script, { auto: true });
    if (!scriptPassed(run)) throw new Error(tr('セットアップスクリプトが失敗したので、エージェントは開始していません（{reason}）。\n{output}', { reason: scriptFailReason(run), output: run.output.slice(-2000).trim() }));
    delete c.setupPending;
    this.log(c, 'system', tr('セットアップスクリプトが終わりました'));
    this.changed(c);
  }

  // 片付けスクリプトを動かしてから worktree を消す。片付けが失敗しても worktree は消す
  async removeWorktreeOf(c, top) {
    await this.stopRunningScript(c.id);
    const script = this.scriptOf(c, 'teardown');
    const allowed = script && fs.existsSync(c.worktreePath) ? await this.allowScript(c, 'teardown', script) : false;
    if (script && fs.existsSync(c.worktreePath) && !allowed) this.log(c, 'error', tr('リポジトリで共有している片付けスクリプト（{file}）を動かすのを許可しなかったので、動かさずに worktree を消します', { file: SHARED_REL }));
    if (script && fs.existsSync(c.worktreePath) && allowed) {
      this.log(c, 'system', tr('片付けスクリプトを実行します'));
      const run = await this.execScript(c, 'teardown', script, { auto: true, timeoutMs: this.opts.teardownTimeoutMs || TEARDOWN_TIMEOUT_MS });
      if (scriptPassed(run)) this.log(c, 'system', tr('片付けスクリプトが終わりました'));
      else this.log(c, 'error', tr('片付けスクリプトが失敗しましたが、worktree は消します（{reason}）。\n{output}', { reason: scriptFailReason(run), output: run.output.slice(-2000).trim() }));
    }
    await git.removeWorktree(top, c.worktreePath);
    this.scriptRuns.delete(c.id);
    delete c.devPort; // 次のタスクが使えるように返す
    delete c.devPortCount;
  }

  scriptState(id) {
    const c = this.must(id);
    const scripts = Object.fromEntries(SCRIPT_KINDS.map((k) => [k, !!this.scriptOf(c, k)]));
    const r = this.scriptRuns.get(id);
    const run = r ? { kind: r.kind, auto: r.auto, running: r.running, output: r.output, startedAt: r.startedAt, endedAt: r.endedAt, code: r.code, stopped: r.stopped, timedOut: r.timedOut, error: r.error } : null;
    return { scripts, run, port: c.devPort || null, portCount: c.devPortCount || parseInt(this.store.repoSettings(c.repoPath).portCount, 10) || PORT_COUNT, shared: Object.fromEntries(SCRIPT_KINDS.map((k) => [k, this.store.isSharedScript(c.repoPath, k)])) };
  }

  // 画面のボタンから動かす。終わるのは待たない（出力と結果は scriptState で見る）
  async startScriptNow(id, kind) {
    const c = this.must(id);
    if (!SCRIPT_KINDS.includes(kind)) throw new Error(tr('スクリプトの種類が正しくありません'));
    if (isChat(c) || isNoGit(c) || !c.worktreePath || !fs.existsSync(c.worktreePath)) throw new Error(tr('worktree がありません'));
    const script = this.scriptOf(c, kind);
    if (!script) throw new Error(tr('スクリプトが設定されていません'));
    if (!(await this.allowScript(c, kind, script))) throw new Error(tr('リポジトリで共有しているスクリプト（{file}）を動かすのを許可しませんでした', { file: SHARED_REL }));
    await this.ensureDevPort(c); // この機能より前に作った worktree には、まだ割り当てがない
    if (this.merging?.has(id)) throw new Error(tr('処理中です'));
    this.assertNotMergeQueueBusy(c);
    if (this.scriptRuns.get(id)?.running) throw new Error(tr('ほかのスクリプトが動いています'));
    this.execScript(c, kind, script).then((run) => {
      if (kind !== 'setup' || !scriptPassed(run) || !this.store.card(id)) return;
      // 手で直してセットアップが通ったら、再開したときにもう一度は動かさない
      delete c.setupPending;
      this.changed(c);
    });
    return this.scriptState(id);
  }

  async stopScriptNow(id) {
    await this.stopRunningScript(this.must(id).id);
    return this.scriptState(id);
  }

  /**
   * 設定の命名規則（自然言語）に従ったブランチ名を、カードのエージェントに1回だけ聞いて決める
   * @returns {Promise<string>}
   */
  async generateBranchName(c, rule, cwd) {
    this.log(c, 'system',tr('命名規則に従ってブランチ名を {agentShort} に考えてもらっています…', { agentShort: agentShort(agentOf(c)) }));
    const out = await this.askOnce(agentOf(c), cwd, buildBranchNamePrompt(rule, c), c.model);
    const name = cleanBranchName(out);
    if (!name) throw new Error(tr('ブランチ名が返ってきませんでした'));
    return name;
  }

  /**
   * エージェントに1回だけ質問して、返事の文章を返す（ファイルは変えさせない）
   * @param {string} agent
   * @param {string} cwd
   * @param {string} prompt
   * @param {string} [model]  使うモデル（なければ設定の既定）
   * @param {number} [timeoutMs]  待つ時間の上限
   * @returns {Promise<string>}
   */
  async askOnce(agent, cwd, prompt, model, timeoutMs = 120000) {
    const s = this.store.settings;
    let args;
    let parser = null;
    if (agent === 'claude') {
      args = ['-p', '--output-format', 'text', '--permission-mode', 'default'];
      const m = model || s.model;
      if (m) args.push('--model', m);
    } else {
      args = providers.buildArgs(agent, { mode: 'plan', model: model || providers.agentModel(s, agent), prompt });
      parser = providers.createParser(agent, { summarize: summarizeInput });
    }
    const child = await this.spawnAgent(agent, cwd, args, agent === 'claude' ? {} : providers.agentEnv(agent, 'plan'));
    return new Promise((resolve, reject) => {
      let out = '';
      let err = '';
      let buf = '';
      const texts = [];
      let resultError = null;
      const take = (actions) => {
        for (const a of actions) {
          if (a.type === 'text') texts.push(String(a.text));
          else if (a.type === 'result' && a.error) resultError = a.error;
        }
      };
      const line = (l) => {
        if (!l.trim()) return;
        try {
          take(parser.onEvent(JSON.parse(l)));
        } catch {
          /* JSON でない行は読み飛ばす */
        }
      };
      const timer = setTimeout(() => {
        killTree(child);
        reject(new Error(tr('時間がかかりすぎました')));
      }, timeoutMs);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        if (!parser) return void (out += d);
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          line(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d) => (err += d));
      child.stdin.on('error', () => {});
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e.code === 'ENOENT' ? new Error(notFoundMessage(child.agentCmd, agent)) : e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (parser) {
          line(buf);
          take(parser.flush());
          out = texts.join('\n');
        }
        if (code !== 0 || resultError) return reject(new Error(truncate(resultError || err.trim() || out.trim() || tr('{cmd} が終了コード {code} で終わりました', { cmd: child.agentCmd, code }), 300)));
        resolve(out);
      });
      // 指示を引数で渡した CLI（Cursor・Copilot）には、stdin は空のまま閉じる
      child.stdin.end(agent !== 'claude' && providers.promptViaArg(agent) ? '' : prompt);
    });
  }

  writeMcpConfig(c, wslDistro) {
    if (!this.permission) return null;
    // 承認サーバーのトークンを含むので、自分だけが読めるようにする
    fs.mkdirSync(this.opts.mcpDir, { recursive: true, mode: 0o700 });
    if (!isWin) fs.chmodSync(this.opts.mcpDir, 0o700);
    const file = path.join(this.opts.mcpDir, `${c.id}.json`);
    const config = {
      mcpServers: {
        [MCP_SERVER_NAME]: {
          type: 'stdio',
          // WSL の中の claude からは、Windows 側のアプリ（/mnt/c/...exe）を呼ぶ。
          // Windows のプログラムには WSLENV に書いた環境変数だけが渡るので、ここに並べる
          command: wslDistro ? wsl.toLinux(this.opts.nodeBin) : this.opts.nodeBin,
          // 2つ目はこの設定ファイル。WSL から Windows のアプリを呼ぶと env（WSLENV）が届かないことがあるので、
          // そのときはここからポート・トークンを読む（トークンはコマンドラインに出さない）。
          // WSL でも Windows のアプリが読むので、Windows のパスのまま渡す
          args: [this.opts.mcpScript, file],
          env: {
            ELECTRON_RUN_AS_NODE: '1',
            KANBAN_PORT: String(this.permission.port),
            KANBAN_TOKEN: this.permission.token,
            KANBAN_CARD: c.id,
            KANBAN_LANGUAGE: I18n.getLanguage(),
            // 画面での動作確認（browser_* のツール）を渡すか
            KANBAN_VERIFY: this.verifyEnabled(c) ? '1' : '0',
            ...(wslDistro ? { WSLENV: 'ELECTRON_RUN_AS_NODE/u:KANBAN_PORT/u:KANBAN_TOKEN/u:KANBAN_CARD/u:KANBAN_LANGUAGE/u:KANBAN_VERIFY/u' } : {}),
          },
        },
      },
    };
    fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });
    if (!isWin) fs.chmodSync(file, 0o600);
    return file;
  }

  /**
   * claude を起動する。WSL のフォルダなら、WSL の中の claude を動かす
   * @param {string} cwd
   * @param {string[]} args
   * @param {Record<string,string>} extraEnv
   */
  spawnClaude(cwd, args, extraEnv = {}) {
    return this.spawnAgent('claude', cwd, args, extraEnv);
  }

  // エージェントの CLI を起動する（Claude Code / Codex / Antigravity / Gemini / Cursor / OpenCode / Copilot / Amp / Pi / Droid）。child.agentCmd に起動したコマンドの名前を入れる
  // cmd: CLI とは別のコマンド（ACP のアダプタなど）を動かすとき
  async spawnAgent(agent, cwd, args, extraEnv = {}, { cmd: override, execution } = {}) {
    if (execution) return execution.spawn(args, extraEnv);
    const s = this.store.settings;
    const w = wsl.parseWslPath(cwd);
    if (w) {
      // Windows のパス（MCP の設定ファイルなど）は、WSL の中から見えるパス（/mnt/c/...）にして渡す
      const mapped = args.map((a) => (/^[A-Za-z]:[\\/]/.test(a) || wsl.isWslPath(a) ? wsl.toLinux(a) : a));
      // 設定のパスは Windows 側のものなので、WSL の中では Claude 以外はコマンド名で探す
      const cmd = override || (agent === 'claude' ? s.wslClaudePath || 'claude' : providers.AGENTS[agent].defaultCmd);
      const cm = wsl.command(w.distro, w.linux, cmd, mapped, { path: await wsl.shellPath(w.distro), env: extraEnv });
      const child = spawn(cm.file, cm.args, { env: process.env, windowsHide: true });
      child.viaWsl = w.distro;
      child.agentCmd = cmd;
      return child;
    }
    const cmd = override || providers.agentCommand(s, agent);
    const resolved = resolveCommand(cmd);
    if (!resolved) throw Object.assign(new Error(notFoundMessage(cmd, agent)), { code: 'ENOENT' });
    // Windows の .cmd / .bat はシェル経由でしか起動できない。.exe は直接起動する
    const useShell = isWin && /\.(cmd|bat)$/i.test(resolved);
    const child = spawn(useShell ? quoteForCmd(resolved) : resolved, useShell ? args.map(quoteForCmd) : args, {
      cwd,
      // OpenCode は作業フォルダを PWD から決めるので、cwd と合わせておく
      env: { ...process.env, PWD: cwd, ...extraEnv },
      shell: useShell,
      windowsHide: true,
    });
    child.agentCmd = cmd;
    return child;
  }

  // 承認のやりとりができる起動のしかたが、この CLI の版で使えるかを確かめる（使えないときは前の起動のしかたに戻す）。
  // 版によって引数が違う CLI は、順に試す。使えた起動のしかたの番号を返す（どれも使えなければ null）。
  // 使えると分かったら覚えておく。使えないと分かったときは、CLI を入れ替えたときのために、しばらくしたら確かめ直す
  async rpcReady(kind, agent, cwd) {
    const key = `${agent}:${wsl.parseWslPath(cwd)?.distro || ''}`;
    this.rpcSupport = this.rpcSupport || new Map();
    const known = this.rpcSupport.get(key);
    if (known && (known.ok || Date.now() - known.at < RPC_RECHECK_MS)) return known.ok ? known.variant : null;
    let variant = null;
    for (let i = 0; i < providers.rpcVariants(agent) && variant == null; i++) {
      const r = await this.probeRpcVariant(kind, agent, cwd, i);
      if (r === 'missing') return i; // CLI が見つからない: このあとの起動で、いつものエラーを出す
      if (r) variant = i;
    }
    this.rpcSupport.set(key, { ok: variant != null, variant, at: Date.now() });
    return variant;
  }

  // 1つの起動のしかたを確かめる（true / false。CLI そのものが見つからなければ 'missing'）
  async probeRpcVariant(kind, agent, cwd, variant) {
    const cmd = providers.rpcCommand(agent, variant);
    let child;
    try {
      child = await this.spawnAgent(agent, cwd, providers.rpcArgs(agent, { variant }), {}, { cmd });
    } catch {
      return cmd ? false : 'missing'; // アダプタが入っていないときは、ふだんの起動のしかたにする
    }
    const probe = AgentRpc.probeRpc(kind, { cwd: wsl.parseWslPath(cwd)?.linux || cwd, version: APP_VERSION, write: (t) => child.stdin.write(t) });
    child.stdin.on('error', () => {});
    child.stderr.resume();
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        try {
          if (line) probe.onMessage(JSON.parse(line));
        } catch {
          /* 問い合わせの答えではない出力は読み飛ばす */
        }
      }
    });
    let timer;
    const gone = new Promise((_, reject) => {
      child.on('error', reject);
      child.on('close', () => reject(new Error('exited')));
      timer = setTimeout(() => reject(new Error('timeout')), RPC_PROBE_TIMEOUT_MS);
    });
    const ok = await Promise.race([probe.run, gone]).then(
      () => true,
      () => false,
    );
    clearTimeout(timer);
    probe.close('probe finished');
    closeRpcChild(child);
    return ok;
  }

  // 会話（チャット）の権限モード。リポジトリのフォルダ（手元の作業中のファイル）でそのまま動くので、
  // ファイルの変更やコマンドは毎回カードで確かめる（「計画だけ」「すべて自動で許可」を選んでいればそれに従う）
  chatPermissionMode(mode) {
    return mode === 'plan' || mode === 'bypassPermissions' ? mode : 'default';
  }

  // 外から来た文章を指示に含むタスクか。Issue から作ったタスク（手で作ったものも、監視で自動に作ったものも）は
  // Issue の本文・コメントが、Slack から頼んだタスクは Slack のメッセージが、そのまま指示になる。
  // サブタスク・リレーの枝は親の指示から作るので、親が外から来ていれば同じ扱い
  externalOrigin(c, depth = 0) {
    if (!c || depth > 20) return false;
    if (c.issue || c.slack) return true;
    const parentId = (c.subtaskOf && c.subtaskOf.parent) || (c.relay && c.relay.branchOf && c.relay.branchOf.parent);
    return parentId ? this.externalOrigin(this.store.card(parentId), depth + 1) : false;
  }

  // タスクごとに決めた権限モード（なければ空）。サブタスク・Pipeline の並列の枝は親のものを使う
  cardPermissionMode(c, depth = 0) {
    if (!c || depth > 20) return '';
    if (c.permissionMode) return cleanPermissionMode(c.permissionMode);
    const parentId = (c.subtaskOf && c.subtaskOf.parent) || (c.relay && c.relay.branchOf && c.relay.branchOf.parent);
    return parentId ? this.cardPermissionMode(this.store.card(parentId), depth + 1) : '';
  }

  // ふつうのタスクの権限モード。外から来た指示のタスクは、プロジェクトの設定が「すべて自動で許可」でも使わない。
  // public リポジトリの Issue は誰でも書けるので、悪意のある Issue からコマンドが承認なしで動くのを防ぐ。
  // ファイル編集は worktree の中だけなので自動にし（acceptEdits）、コマンドはカードで確かめる
  taskPermissionMode(c, mode) {
    if (mode === 'bypassPermissions' && this.externalOrigin(c)) {
      if (!c.externalModeNoted) {
        c.externalModeNoted = true;
        this.log(c, 'system', tr('外から来た指示（Issue・Slack）のタスクなので、「すべて自動で許可」にはせず、ファイル編集は自動・コマンドは承認（acceptEdits）で動かします'));
      }
      return 'acceptEdits';
    }
    return mode;
  }

  // ソースを変更しないタスクの権限モード。リポジトリのフォルダ（手元の作業中のファイル）で動くので、
  // Claude Code はファイルを書き換えるツールを止めたうえで、コマンドは毎回カードで確かめる（「計画だけ」ならそれに従う）。
  // Codex / Antigravity / Gemini / Cursor / OpenCode / Copilot / Amp / Pi / Droid はツールを個別に止められないので、読み取りだけの「計画」モードで動かす
  readOnlyPermissionMode(agent, mode) {
    if (agent !== 'claude') return 'plan';
    return mode === 'plan' ? 'plan' : 'default';
  }

  // エージェントを起動する直前の状態を1件記録する。戻すときの時点になる
  async recordCheckpoint(c, recorded) {
    // recorded があるときは、引き継ぎ文を付けた送信文ではなく、戻した時点の指示を記録する
    const prompt = recorded ? recorded.prompt : (c.pendingPrompt || '');
    const handoffRun = !!(recorded && recorded.handoff);
    if ([RESUME_PROMPT, CHAT_RESUME_PROMPT, FOLDER_RESUME_PROMPT, YIELD_RESUME_PROMPT, FOLDER_YIELD_RESUME_PROMPT].includes(prompt)) return;
    if (!Checkpoints.shouldRecord(c)) return;
    let commit = null;
    if (!isChat(c) && !isNoGit(c) && c.worktreePath) {
      // 手で直した未コミットの変更を、戻す先のコミットに含める。
      // マージや rebase の途中ではコミットしない（git add -A が未マージのファイルを解消済みにして、マーカーのままマージコミットになる）。HEAD だけ記録する
      const op = await git.operationInProgress(c.worktreePath);
      if (!op && (await git.isDirty(c.worktreePath, { untracked: true }))) await git.commitAll(c.worktreePath, this.commitMessage(c));
      commit = await git.revParse(c.worktreePath, 'HEAD');
    }
    const session = await this.checkpointSession(c);
    const prev = c.checkpoints || [];
    const cp = Checkpoints.create({
      seq: prev.reduce((m, x) => Math.max(m, Number(x.seq) || 0), 0) + 1,
      prompt,
      attachments: c.pendingAttachments,
      label: Checkpoints.labelFor(c, prompt),
      commit,
      session,
      forkNext: !!c.forkNext,
      handoff: handoffRun,
      agent: agentOf(c),
      model: c.model || null,
      persona: c.persona,
      specState: c.specState,
      planGate: c.planGate ? { ...c.planGate } : null,
      relay: Checkpoints.relaySnapshot(c.relay),
      stepStart: Checkpoints.stepStart(c),
    });
    c.checkpoints = Checkpoints.trim([...prev, cp]);
  }

  async checkpointSession(c) {
    if (!c.sessionId || !isSessionId(c.sessionId)) return null;
    if (agentOf(c) !== 'claude') return { id: c.sessionId };
    const sessions = require('./sessions');
    const size = sessions.sessionSize(c.sessionId, { configDir: await this.claudeConfigDir(c.repoPath) });
    return typeof size === 'number' ? { id: c.sessionId, size } : { id: c.sessionId };
  }

  // このカード以外が、その会話を使っているか（切り詰めると相手の続きが壊れる）
  sessionUsedByOther(c, id) {
    if (!id) return false;
    for (const o of this.store.cards) {
      if (!o || o.id === c.id) continue;
      if (this.cardSessionIds(o).has(id)) return true;
    }
    return false;
  }

  /**
   * チェックポイントの時点へ戻し、そのときの指示でもう一度動かす。
   * ファイルの戻しに失敗したときは、カードを変えずにエラーにする
   */
  async rewind(id, checkpointId) {
    const c = this.must(id);
    if (this.rewinding.has(id)) throw new Error(tr('戻しているところです'));
    const reason = Checkpoints.blockReason(c, this.rewindContext(c));
    if (reason) throw new Error(reason);
    const list = c.checkpoints || [];
    const idx = list.findIndex((x) => x && x.id === checkpointId);
    if (idx < 0) throw new Error(tr('戻す時点が見つかりません'));
    const cp = list[idx];
    this.rewinding.add(id);
    let applied = false;
    try {
      await this.restoreFiles(c, cp);
      let plan;
      try {
        plan = await this.planConversation(c, cp);
      } catch {
        // ファイルは戻し済み。会話の準備に失敗しても、カードを古い状態のまま残さない
        plan = { sessionId: null, forkNext: false, handoff: true };
      }
      let prompt = cp.prompt || '';
      if (plan.handoff) {
        const text = Checkpoints.handoffText(c.logs, { before: cp.at, omitLatestUser: true });
        if (text) prompt = `${text}${prompt}`;
      }
      this.applyRewind(c, cp, idx, plan);
      applied = true;
      // 次のチェックポイントには、引き継ぎ文を除いた元の指示を残す
      c.rewindPrompt = cp.prompt || '';
      c.rewindHandoff = !!plan.handoff;
      this.enqueue(c, prompt, cp.attachments || undefined);
    } finally {
      this.rewinding.delete(id);
    }
    // 戻しているあいだの印を外した状態を、画面に渡す
    if (applied) this.changed(c);
  }

  // ---------- 人の直し（human-edits.js） ----------

  canTrackHumanEdits(c) {
    return !!c && !isChat(c) && !isNoGit(c) && !!c.worktreePath && fs.existsSync(c.worktreePath);
  }

  /**
   * worktree の今の中身を「エージェント・アプリが作った状態」として記録する。このあとの変更は人の直しとみなす。
   * マージ・rebase の途中なら記録しない（終わったときにもう一度呼ぶ）。同じカードの記録は順に行う
   */
  markWorktree(c) {
    if (!this.canTrackHumanEdits(c)) return Promise.resolve();
    const wt = c.worktreePath;
    const p = (this.humanMarks.get(c.id) || Promise.resolve())
      .then(async () => {
        if (await git.operationInProgress(wt)) return;
        c.humanBase = await HumanEdits.snapshot(wt);
      })
      .catch(() => {})
      .finally(() => {
        if (this.humanMarks.get(c.id) === p) this.humanMarks.delete(c.id);
      });
    this.humanMarks.set(c.id, p);
    return p;
  }

  // アプリが worktree を変える（ベースの取り込み・サブタスクのマージなど）前に、それまでの人の直しを取っておく
  async holdHumanEdits(c) {
    if (!this.canTrackHumanEdits(c)) return;
    await this.humanMarks.get(c.id);
    if (!c.humanBase) return;
    try {
      if (await git.operationInProgress(c.worktreePath)) return;
      const { edits, now } = await HumanEdits.diffSince(c.worktreePath, c.humanBase);
      if (edits) c.humanEditsHeld = HumanEdits.mergeHeld(c.humanEditsHeld, edits);
      c.humanBase = now;
    } catch {
      /* 比べられなかった: 人の直しは伝えない */
    }
  }

  /**
   * エージェントを動かす前に、前回の実行のあとの人の直しを、指示の前に付ける文にして取り出す（なければ ''）。
   * コンフリクトの解消で動かすときは、取り込んだ変更と区別できないので伝えない（取っておいた分は、次の指示で伝える）
   */
  async takeHumanEdits(c) {
    if (!this.canTrackHumanEdits(c) || c.conflict) return '';
    await this.humanMarks.get(c.id);
    let edits = c.humanEditsHeld || null;
    try {
      if (c.humanBase && !(await git.operationInProgress(c.worktreePath))) {
        const r = await HumanEdits.diffSince(c.worktreePath, c.humanBase);
        edits = HumanEdits.mergeHeld(edits, r.edits);
        c.humanBase = r.now;
      }
    } catch {
      /* 比べられなかった: 取っておいた分だけ伝える */
    }
    c.humanEditsHeld = null;
    if (!edits || !edits.files.length) return '';
    const names = edits.files.map((f) => f.path);
    this.log(c, 'system', tr('人が worktree で直したところをエージェントに伝えます（{n} 件のファイル: {files}）', { n: names.length, files: names.slice(0, 10).join(', ') + (names.length > 10 ? ' …' : '') }));
    return HumanEdits.noteText(edits);
  }

  // ファイルを戻す。失敗したら例外（カードはまだ変えない）
  async restoreFiles(c, cp) {
    if (!cp.commit) throw new Error(tr('戻す時点のコミットがありません'));
    const wt = c.worktreePath;
    if (!(await git.commitExists(wt, cp.commit))) throw new Error(tr('戻す時点のコミットが見つかりません'));
    const branch = await git.currentBranch(wt);
    if (branch !== c.branch) throw new Error(tr('worktree のブランチがタスクのブランチと違うので戻せません'));
    const op = await git.operationInProgress(wt);
    if (op) throw new Error(tr('git の操作（{op}）が途中なので戻せません', { op }));
    await git.resetHardClean(wt, cp.commit);
    // 戻した時点からやり直す: それまでの人の直しも戻したので、伝えない
    c.humanEditsHeld = null;
    await this.markWorktree(c);
  }

  // 会話の戻し方。ファイルを切り詰めるのは、条件がすべて揃った Claude の会話だけ
  async planConversation(c, cp) {
    const sess = cp.session;
    // 会話が無いときは、新しく始める。直前の実行が引き継ぎ文で始まっていたときだけ、ログから作り直す
    if (!sess || !sess.id) return { sessionId: null, forkNext: false, handoff: !!cp.handoff };
    if (cp.forkNext) return { sessionId: sess.id, forkNext: true, handoff: false };
    if ((cp.agent || 'claude') === 'claude' && typeof sess.size === 'number' && !this.sessionUsedByOther(c, sess.id)) {
      const sessions = require('./sessions');
      const ok = sessions.truncateSession(sess.id, sess.size, { configDir: await this.claudeConfigDir(c.repoPath) });
      if (ok) return { sessionId: sess.id, forkNext: false, handoff: false };
    }
    return { sessionId: null, forkNext: false, handoff: true };
  }

  applyRewind(c, cp, idx, plan) {
    c.agent = cp.agent || agentOf(c);
    if (cp.model) c.model = cp.model;
    else delete c.model;
    if (cp.persona) c.persona = { ...cp.persona };
    else delete c.persona;
    if (cp.specState) c.specState = cp.specState;
    else delete c.specState;
    if (cp.planGate) c.planGate = { ...cp.planGate };
    else if (cp.planGate === null) delete c.planGate;
    delete c.todos;
    delete c.progressReport;
    delete c.subtaskProposal;
    delete c.btw;
    delete c.lastMessage;
    c.sessionId = plan.sessionId;
    c.forkNext = !!plan.forkNext;
    c.stopRequested = false;
    if (c.relay && cp.relay) Checkpoints.applyRelay(c.relay, cp.relay);
    c.logs = (c.logs || []).filter((l) => typeof l.t === 'number' && l.t < cp.at);
    c.checkpoints = (c.checkpoints || []).slice(0, idx);
    c.logsVersion = (c.logsVersion || 0) + 1;
    // 実際に使った金額は戻さない
    this.log(c, 'system', tr('「{label}」の時点に戻しました。続きを自動で始めます', { label: cp.label || String(cp.seq || '') }));
  }

  async launch(c) {
    const rs = this.store.repoSettings(c.repoPath);
    if (validateBackend(rs.executionBackend) === 'host') return this.launchTask(c, rs);
    if (agentOf(c) !== 'codex') throw DevContainer.unsupported(agentLabel(agentOf(c)));
    providers.codexPolicy(c.readOnly ? 'plan' : this.cardPermissionMode(c) || rs.permissionMode, true);
    if (isChat(c) || c.afterDone || isNoGit(c)) throw new Error(tr('Dev Container には通常の Git worktree タスクが必要です'));
    if (c.pendingAttachments?.length || c.attachments?.length || this.attachDirOf(c)) throw new Error(tr('Dev Container では添付ファイルを使用できません'));

    const execution = new DevContainer.Execution(c.repoPath);
    this.executions.set(c.id, execution);
    try {
      await this.launchTask(c, rs, execution);
    } catch (err) {
      await this.disposeExecution(c, execution);
      if (this.shuttingDown || !this.store.card(c.id)) return;
      if (!execution.cancelled) throw err;
      c.status = hasWorkplace(c) ? 'review' : 'todo';
      this.log(c, 'system', tr('停止されました'));
      this.changed(c);
      this.pump();
    }
  }

  async disposeExecution(c, execution) {
    try {
      await execution.dispose();
    } catch (err) {
      this.log(c, 'error', execution.label + ' ' + err.message);
    } finally {
      this.executions.delete(c.id);
    }
  }

  async launchTask(c, rs, execution) {
    // 起動が worktree 作成で失敗しても、戻す用の指示を次の実行へ持ち越さない
    const recorded = c && Object.prototype.hasOwnProperty.call(c, 'rewindPrompt')
      ? { prompt: c.rewindPrompt || '', handoff: !!c.rewindHandoff }
      : null;
    if (c) {
      delete c.rewindPrompt;
      delete c.rewindHandoff;
    }
    const chat = isChat(c);
    // 完了したタスクについての会話: worktree は作らずリポジトリのフォルダで、ファイルを変えない計画モードで動かす
    const afterDone = !chat && !!c.afterDone;
    // git で管理していないフォルダは、worktree を作らずにそのフォルダでそのまま動かす
    const inFolder = chat || afterDone || isNoGit(c);
    if (inFolder) {
      if (!c.repoPath || !fs.existsSync(c.repoPath)) throw new Error(isNoGit(c) ? tr('フォルダが見つかりません: {path}', { path: c.repoPath }) : tr('リポジトリのフォルダが見つかりません: {path}', { path: c.repoPath }));
    } else if (!c.worktreePath || !fs.existsSync(c.worktreePath)) await this.prepareWorktree(c);
    else {
      await this.ensureDevPort(c); // この機能より前に作った worktree には、まだ割り当てがない
      await this.ensureSetup(c); // 前回セットアップが失敗したタスクをやり直すとき
    }
    const cwd = inFolder ? c.repoPath : c.worktreePath;
    // 起動直前の状態を記録する。pendingPrompt を消す前、会話の引き継ぎを変える前
    await this.recordCheckpoint(c, recorded);
    const s = this.store.settings;
    if (execution) {
      if (execution.cancelled) throw new Error(tr('停止されました'));
      await execution.prepare(cwd);
    }
    const agent = agentOf(c);
    const label = agentLabel(agent);
    // タスクごとに権限モードを決めていれば（CLI・MCP の --permission-mode）、プロジェクトの設定より優先する
    const baseMode = this.cardPermissionMode(c) || rs.permissionMode;
    const mode = afterDone ? 'plan' : chat ? this.chatPermissionMode(baseMode) : c.readOnly ? this.readOnlyPermissionMode(agentOf(c), baseMode) : this.taskPermissionMode(c, baseMode);
    const prompt = c.pendingPrompt || '';
    // /chrome は claude -p では使えないので、外して --chrome で起動する
    const chromeCmd = agent === 'claude' ? takeChromeCommand(prompt) : { prompt, chrome: false };
    if (chromeCmd.chrome && !c.chrome) {
      c.chrome = true;
      this.log(c, 'system', tr('Claude in Chrome を使えるようにして動かします（このタスクでは、このあとも使えます）'));
    }
    // 言語の指示・追加指示の分の進み具合の報告のルールはエージェントにだけ渡し、ログ（lastPromptSent）やチェックポイントには残さない
    const progressFollow = !!c.progressFollow && !chat && !afterDone && !!chromeCmd.prompt;
    delete c.progressFollow;
    const subtaskFollow = !!c.subtaskFollow && !chat && !afterDone && !!chromeCmd.prompt && this.canFollowWithSubtasks(c);
    delete c.subtaskFollow;
    const delegateFollow = !!c.delegateFollow && !chat && !afterDone && !!chromeCmd.prompt && this.canFollowWithSubtasks(c);
    delete c.delegateFollow;
    let followed = subtaskFollow ? Subtasks.withFollowProposeNote(chromeCmd.prompt, { hadSubtasks: !!c.subtasks }) : chromeCmd.prompt;
    if (delegateFollow) {
      c.delegating = true;
      followed = Subtasks.withDelegateNote(followed, this.delegateChoices(c.repoPath), { follow: true });
    }
    // 前回の実行のあとに人が worktree を直していたら、そのことを指示の前に添える（ログ・チェックポイントには残さない）
    const humanNote = !chat && !afterDone && !inFolder && followed ? await this.takeHumanEdits(c) : '';
    if (humanNote) followed = humanNote + followed;
    // 追加指示では、完了の条件のチェックリストも付け直してもらう
    if (progressFollow) followed = DoneChecklist.withChecklistFollowNote(followed, c.doneChecklist);
    let toAgent = progressFollow ? withProgressFollowNote(followed, this.requireTodos(c)) : followed;
    // 画面での動作確認のツールの使い方（Claude Code だけ。アプリの MCP から使う）
    const verify = agent === 'claude' && !afterDone && !chat && this.verifyEnabled(c) && !!this.permission;
    if (verify && toAgent) toAgent = AgentVerifyLib.withVerifyNote(toAgent);
    const spoken = withReplyLanguage(toAgent);
    let args;
    let rpcKind = null;
    let rpcVariant = null; // ACP の起動のしかた（providers.js の ACP_LAUNCH の何番目か）
    let rpcModel = null; // ACP の会話に設定するモデル（起動の引数で渡せない CLI）
    if (agent === 'claude') {
      // stdin を開いたままにして、実行中でもメッセージ（btw）を送れるようにする
      args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages'];
      if (mode) args.push('--permission-mode', mode);
      const model = modelOf(c, s);
      if (model) args.push('--model', model);
      const allowed = splitList(rs.allowedTools);
      // 動作確認のツールは、1回ずつ承認を求めない（開くのはこのタスクの開発サーバーだけ）
      if (verify) for (const t of AgentVerifyLib.TOOL_NAMES) allowed.push(`mcp__${MCP_SERVER_NAME}__${t}`);
      if (allowed.length) args.push('--allowedTools', ...allowed);
      if (c.chrome) args.push('--chrome');
      // ソースを変更しないタスクは、ファイルを書き換えるツールを止める
      if (c.readOnly && !afterDone) args.push('--disallowedTools', ...READ_ONLY_DISALLOWED_TOOLS);
      const mcpConfig = this.writeMcpConfig(c, wsl.parseWslPath(cwd)?.distro);
      if (mcpConfig) args.push('--mcp-config', mcpConfig, '--permission-prompt-tool', PERMISSION_TOOL);
      if (c.sessionId) args.push('--resume', assertSessionId(c.sessionId));
      // 既存の会話を引き継ぐときは、元の会話を変えないようにフォークする（新しい ID になる）
      if (c.sessionId && c.forkNext) args.push('--fork-session');
      // 添付ファイルの置き場所（作業フォルダの外）も読めるようにする
      const attachDir = this.attachDirOf(c);
      if (attachDir) args.push('--add-dir', attachDir);
    } else {
      // Codex / Antigravity / Gemini / Cursor / OpenCode / Copilot / Amp / Pi / Droid は、ほかの CLI の会話は引き継げないので新しい会話で始める
      if (c.forkNext) {
        c.sessionId = null;
        c.forkNext = false;
      }
      const attachDir = this.attachDirOf(c);
      let sessionId = c.sessionId ? assertSessionId(c.sessionId) : null;
      rpcKind = providers.rpcKindOf(agent, mode, { sessionId, sessionVia: c.sessionVia });
      if (rpcKind) {
        rpcVariant = execution ? 0 : await this.rpcReady(rpcKind, agent, cwd);
        if (rpcVariant == null) {
          rpcKind = null;
          this.log(c, 'system', providers.rpcCommand(agent) ? tr('{cmd} が見つからないか使えないので、{label} をいつもの起動のしかたで動かします（承認・btw・金額は使えません）', { cmd: providers.rpcCommand(agent), label }) : tr('この版の {label} は承認のやりとりに対応していないので、CLI 側の許可で動かします', { label }));
        }
      }
      // ACP の会話は、いつもの起動のしかたでは続けられない（権限モードを変えたときなど）
      if (!rpcKind && sessionId && c.sessionVia === 'acp') {
        this.log(c, 'system', tr('前の会話は ACP で始めたので、この起動のしかたでは続けられません。新しい会話で始めます'));
        sessionId = null;
        c.sessionId = null;
      }
      if (rpcKind) {
        const model = modelOf(c, s);
        rpcModel = rpcKind === 'acp' && providers.rpcSessionModel(agent) ? model : null;
        args = providers.rpcArgs(agent, { mode, model: rpcModel ? null : model, includeDirs: attachDir ? [attachDir] : [], variant: rpcVariant });
      } else args = providers.buildArgs(agent, { mode, devcontainer: !!execution, model: modelOf(c, s), sessionId, prompt: spoken, includeDirs: attachDir ? [attachDir] : [] });
    }

    if (agent !== 'claude') this.log(c, 'system', c.sessionId ? tr('{label} で動かします（会話 {id} の続き）', { label, id: c.sessionId.slice(0, 8) }) : tr('{label} で動かします', { label }));
    // 承認待ちの MCP ツール呼び出しがタイムアウトしないようにする
    // CLI 側の許可を環境変数で渡す CLI（OpenCode）もある
    // （OpenCode は ACP でも同じ。「確認」にしたものはカードに出る）
    const permEnv = agent === 'claude' ? {} : providers.agentEnv(agent, mode);
    const rpcCmd = rpcKind === 'acp' ? providers.rpcCommand(agent, rpcVariant) : null;
    const child = await this.spawnAgent(agent, cwd, args, { MCP_TOOL_TIMEOUT: '86400000', ...this.portEnv(c), ...permEnv }, { cmd: rpcCmd, execution });
    const sentAtts = c.pendingAttachments || null;
    c.pendingPrompt = null;
    c.pendingAttachments = null;
    c.lastPromptSent = prompt;
    c.lastAttachmentsSent = sentAtts;
    for (const m of c.btw || []) if (m.state === 'queued') m.state = 'delivered';
    const cmd = child.agentCmd;
    this.procs.set(c.id, child);
    // sent: stdin に書いたメッセージ（acked = claude が受け取ったことをリプレイで確認済み）
    // costUsd: この起動で足した金額（ACP の usage_update から）
    const run = { agent, resultError: null, finished: false, child, sent: [], stdinClosed: false, idleTimer: null, costUsd: 0, bgTasks: [], turnOver: false };
    if (rpcKind) {
      // No host probe for containers. A CLI that never answers must not hold the queue.
      if (execution) {
        run.initTimer = setTimeout(() => {
          run.resultError = tr('Codex の会話を始められませんでした');
          killTree(child);
        }, 60000).unref();
      }
      run.rpcKind = rpcKind;
      run.rpc = AgentRpc.createRpcSession(rpcKind, {
        mode,
        model: modelOf(c, s),
        sessionModel: rpcModel,
        sessionId: c.sessionId || null,
        devcontainer: !!execution,
        cwd: execution?.workspace || wsl.parseWslPath(cwd)?.linux || cwd,
        prompt: spoken,
        version: APP_VERSION,
        summarize: summarizeInput,
        write: (text) => child.stdin.write(text),
        emit: (actions) => {
          if (actions.some((a) => a.type === 'session')) clearTimeout(run.initTimer);
          if (!run.finished) for (const a of actions) this.applyAction(c, a, run);
        },
        permit: (req) => this.requestPermission({ cardId: c.id, ...req }),
        ask: (questions) => this.askQuestion(c, { questions }).then((d) => (d && d.behavior === 'allow' && d.updatedInput && d.updatedInput.answers) || null),
        delivered: (btwId) => this.btwDelivered(c, btwId, label),
        undelivered: (btwId, message) => this.btwUndelivered(c, run, btwId, message),
        done: () => closeRpcChild(child),
      });
    } else if (agent !== 'claude') run.parser = providers.createParser(agent, { summarize: summarizeInput });
    run.done = new Promise((r) => (run.markDone = r));
    this.runs = this.runs || new Map();
    this.runs.set(c.id, run);
    if (run.rpcKind) this.emit('changed', c.id); // btw の案内を実際の起動経路に合わせる

    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this.handleLine(c, line, run);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => {
      const t = d.trim();
      if (t) this.log(c, 'stderr', truncate(t, 2000));
    });
    child.stdin.on('error', () => {});
    if (agent === 'claude') this.writeMessage(run, spoken, null, attachments.imageBlocks(sentAtts));
    else if (run.rpc) {
      run.stdinClosed = true; // 指示は RPC で渡す。実行中の btw も RPC で渡す（Codex は途中に足し、ACP は止めて次のターンにする）
      run.rpc.start();
    } else {
      // ここへ来るのは RPC を使わないとき。指示は stdin で1回だけ受け取る（Cursor・Copilot は引数で受け取ったので空で閉じる）。実行中の btw は終了後の追加指示にする
      run.stdinClosed = true;
      child.stdin.end(providers.promptViaArg(agent) ? '' : spoken);
    }

    const finish = async (code, spawnError) => {
      if (run.finished) return;
      run.finished = true;
      clearTimeout(run.initTimer);
      try {
        if (execution) await this.disposeExecution(c, execution);
        await finishRun(code, spawnError);
      } finally {
        run.markDone();
      }
    };
    const finishRun = async (code, spawnError) => {
      clearTimeout(run.idleTimer);
      if (buf.trim()) this.handleLine(c, buf.trim(), run);
      if (run.parser) for (const a of run.parser.flush()) this.applyAction(c, a, run);
      if (run.rpc) {
        for (const a of run.rpc.flush()) this.applyAction(c, a, run);
        run.rpc.close(tr('エージェントが終了しました'));
        // ターンを終えたあとは、こちらから閉じる。ターンの途中で落ちたときは失敗にする
        code = run.rpc.ended ? 0 : code || 1;
      }
      this.procs.delete(c.id);
      this.runs.delete(c.id);
      c.bgWaiting = false;
      c.bgTasks = [];
      // 受け取られないまま終わった btw は「届かなかった」にする（終了後の追加指示待ち follow は残す）
      for (const m of c.btw || []) if (m.state === 'sent') m.state = 'lost';
      this.denyAllPending(c.id, tr('エージェントが終了しました'));
      if (!this.store.card(c.id)) return; // 破棄された
      if (afterDone) return this.finishAfterDone(c, code, spawnError, run, cmd);
      // 状態を「レビュー」にする前に、作業内容をブランチにコミットしておく
      if (!spawnError && !chat && !isNoGit(c)) {
        try {
          const canCommit = await this.afterConflictRun(c);
          if (canCommit && (await git.commitAll(c.worktreePath, this.commitMessageFor(c)))) this.log(c, 'system',tr('変更を worktree のブランチにコミットしました'));
        } catch (err) {
          this.log(c, 'error',tr('コミットに失敗しました: {message}', { message: err.message }));
        }
        if (!this.store.card(c.id)) return;
        // ここまでがエージェントの作業。このあと worktree が変わったら、人の直しとして次の指示で伝える
        await this.markWorktree(c);
        if (!this.store.card(c.id)) return;
      }
      if (this.shuttingDown) {
        // アプリの終了で止めた: 「実行中」のまま保存し、次の起動で「中断」として再開できるようにする
        c.stopRequested = false;
        this.changed(c);
        return;
      }
      // 優先度の高いタスクに席を譲って止めた: レビューに回さず、順番待ちに戻す
      if (c.yielding) {
        if (!spawnError) return this.requeueYielded(c);
        delete c.yielding;
      }
      let relayNext = false;
      let relayTo;
      let autoGo = false;
      let autoSettled = false; // 完了まで自動: レビュー待ち（または質問で止まった）になり、次へ進めてよい
      const wasStopped = !!c.stopRequested;
      if (spawnError) {
        c.status = 'failed';
        c.error =
          spawnError.code === 'ENOENT'
            ? notFoundMessage(cmd, agent)
            : spawnError.message;
        this.log(c, 'error', c.error);
      } else if (c.stopRequested) {
        c.status = 'review';
        c.error = null;
        this.log(c, 'system',tr('停止しました。追加指示を送ると続きから再開できます。'));
      } else if (code === 0 && !run.resultError) {
        c.status = 'review';
        c.error = null;
        // 差分から、人の手が必要そうな作業（新しい環境変数・マイグレーション）を見つけてチェックリストに足す（裏で動かす）
        if (!chat && !isNoGit(c)) this.scanHumanTasks(c).catch(() => {});
        // 仕様の確認: 返事に印があれば「仕様の確認」のまま答えを待つ。なければ仕様は詰まったとみなす
        if (inSpecCheck(c)) {
          if (!c.lastSpecUnclear && c.specState === 'pending') this.log(c, 'system',tr('仕様が詰まったので、開発を進めました'));
          c.specState = c.lastSpecUnclear ? 'pending' : 'settled';
        }
        if (c.specState !== 'pending') c.specQuestions = null;
        // タスクに合わせてモデルを選ぶ: 仕様が詰まって作業の種類が分かったら、合うモデルに替えて開発を始めてもらう
        // 計画が出たときは計画を先にする（作業の種類だけを覚えておき、計画を OK したときに合うモデルに替える）
        const planFirst = PlanGate.isPlanning(c) && !!c.lastPlanMarked && c.specState !== 'pending';
        if (planFirst && c.autoModel && c.autoModel.state === 'judging' && c.lastKind) c.autoModel.kind = c.lastKind;
        autoGo = planFirst ? false : this.takeAutoModelKind(c);
        // 会話は返事が来たらいつでも続きを話せるので、「回答待ち」にはしない
        c.awaitingReply = !chat && !autoGo && (c.specState === 'pending' || endsWithQuestion(c.lastText));
        // 計画を見てから実装させる: 計画が出たら、人の OK・直す・やめるを待つ
        // （モデルを替えて続けるときは、替えたモデルに計画を出してもらうので、ここでは待たない）
        const planStep = autoGo ? null : this.takePlan(c);
        if (planStep === 'proposed') c.awaitingReply = true;
        // サブタスク: 順番が決まったら動かし始める / 分けたほうがよいという提案ならユーザーに聞く
        const subPlan = planStep === 'proposed' ? null : this.takeSubtaskPlan(c);
        if (subPlan === 'started') c.awaitingReply = false;
        if (subPlan === 'proposed') c.awaitingReply = true;
        // Pipelineの途中なら、レビューに回さずに次の工程へ引き継ぐ（質問で止まったとき・仕様の確認中は、答えてもらってから）
        // btw で追加指示待ちがあるときは、今の工程の続きを優先する
        const plan = c.awaitingReply || autoGo || hasFollowBtw(c) ? null : this.relayNextStep(c);
        relayNext = !!plan && (typeof plan.to === 'number' || !!plan.parallel);
        if (relayNext) relayTo = plan;
        if (relayNext) {
          /* 通知はPipelineが終わってから */
        } else if (plan && plan.join) {
          // 並列の枝が合流まで来た: 親のカードがほかの枝を待ってマージする（通知は親のPipelineが終わってから）
          this.recordRelayStep(c); // 枝の最後の工程の報告を、親が引き取って次の工程に渡す
          c.relay.atJoin = true;
          c.relay.done = true;
          this.log(c, 'system',tr('Pipeline: この枝の工程が終わりました。合流で、ほかの枝が終わるのを待ってマージします'));
          if (plan.limitMsg) this.notify(c, 'review', tr('ループの上限: {title}', { title: c.title }), plan.limitMsg);
        } else if (plan && plan.stop) {
          this.notify(c, 'review', tr('分岐の行き先がありません: {title}', { title: c.title }), plan.stop);
        } else if (c.relay && c.relay.waiting) {
          /* 合流のコンフリクトを解消した: 残りの枝のマージと次の工程へ（tryJoin） */
        } else if (planStep === 'proposed') {
          this.log(c, 'question', tr('{agentShort} が、実装の前の計画を出しました。上の「計画の確認」で、この計画で実装するか（OK）・直すか・やめるかを選んでください', { agentShort: agentShort(agent) }));
          this.emit('awaiting', c);
          this.notify(c, 'awaiting', tr('計画の確認: {title}', { title: c.title }), c.lastText || tr('実装の前の計画を出しました'));
        } else if (subPlan === 'proposed') {
          this.log(c, 'question',tr('{agentShort} が、サブタスクに分けて進めることを提案しています。上の「サブタスクの提案」で、サブタスクでやるか、分けずに進めるかを選んでください', { agentShort: agentShort(agent) }));
          this.emit('awaiting', c);
          this.notify(c, 'awaiting', tr('サブタスクの提案: {title}', { title: c.title }), c.lastText || tr('サブタスクに分けて進めることを提案しています'));
        } else if (c.subtasks && c.subtasks.phase === 'run') {
          /* サブタスクを動かしている（始めた・マージのコンフリクトを解消した）: advanceSubtasks で続ける */
          if (c.conflict && !c.conflict.resolving) this.notify(c, 'conflict', tr('サブタスクのマージでコンフリクト: {title}', { title: c.title }), tr('{target} のマージでコンフリクトが残っています。もう一度エージェントに頼むか、自分で直してください', { target: c.conflict.target }));
        } else if (autoGo) {
          /* 作業の種類に合うモデルに替えて、続けて開発を始める（startAfterKind） */
        } else if (c.specState === 'pending') {
          this.log(c, 'question',tr('内容が詰まっていないので、開発を開始できません。{agentShort} の質問に下の欄から答えて、仕様を詰めてください（詰まったら、そのまま開発を始めます）', { agentShort: agentShort(agent) }));
          this.emit('awaiting', c);
          this.notify(c, 'awaiting', tr('仕様の確認: {title}', { title: c.title }), tr('内容が詰まっていないので、開発を開始できません。\n{v}', { v: c.lastText || '' }).trim());
        } else if (c.awaitingReply && this.autopilotAnswers(c)) {
          autoSettled = true; // 完了まで自動: 人に聞かず、自分で決めて進めてもらう（autopilotAfterRun）
        } else if (c.awaitingReply) {
          this.log(c, 'question',tr('{agentShort} が質問しています。下の欄から答えると、続きから進めます', { agentShort: agentShort(agent) }));
          this.emit('awaiting', c);
          this.notify(c, 'awaiting', tr('回答待ち: {title}', { title: c.title }), c.lastText || tr('{who} が質問しています', { who: agentShort(agent) }));
        } else if (c.subtaskOf) {
          // サブタスク: 自動でマージするときは知らせない（親が仕上げてから知らせる）
          const sp = this.subtaskParentOf(c);
          if (sp && sp.subtasks.merge === 'review') this.notify(c, 'review', tr('サブタスクの確認: {title}', { title: c.title }), tr('差分を確かめて、「親のタスクに取り込む」を押してください。{v}', { v: c.lastText || '' }).trim());
        } else if (c.autopilot && this.autopilotActive(c) && !isChat(c)) {
          // 完了まで自動: レビュー待ちで止めずに、テスト → レビュー → PR へ進める（autopilotAfterRun）
          autoSettled = true;
        } else {
          if (isChat(c)) this.notify(c, 'awaiting', tr('返事: {title}', { title: c.title }), c.lastText || tr('{who} が返事をしました', { who: agentShort(agent) }));
          else if (plan && plan.limitMsg) this.notify(c, 'review', tr('ループの上限: {title}', { title: c.title }), plan.limitMsg);
          else this.notify(c, 'review', tr('レビュー待ち: {title}', { title: c.title }), c.lastText || (isNoGit(c) ? tr('作業が終わりました。フォルダの中身を確かめてください') : tr('作業が終わりました。差分を確かめてください')));
          // レビュー待ちになった: 設計の判断の記録（ADR）の下書きを裏で書いてもらう（差し戻しのあとは書き直してもらう）
          if (!isChat(c) && !(plan && plan.limitMsg)) this.proposeAdr(c);
        }
      } else {
        c.status = 'failed';
        c.error =
          run.resultError ||
          run.lastError ||
          (child.viaWsl && code === 127
            ? tr('{distro}（WSL）の中に {cmd} が見つかりません。{distro} のターミナルで {label} をインストールしてログインしてください', { distro: child.viaWsl, cmd, label })
            : tr('{cmd} が終了コード {code} で終了しました', { cmd, code }));
      }
      if (c.status === 'failed') this.notify(c, 'failed', tr('失敗: {title}', { title: c.title }), c.error);
      // 停止・失敗したときは、予約した btw を勝手に送らない（停止したのにまた動き出さないように）
      const keepFollow = !c.stopRequested && c.status !== 'failed';
      if (!keepFollow && c.ciFix?.running) c.ciFix.running = false;
      if (!keepFollow && c.reviewFix?.running) c.reviewFix.running = false;
      if (!keepFollow && c.testFix?.running) c.testFix.running = false;
      // 会話の返事（またはエラー）が来たら、開いて読むまで「未読」にする（自分で止めたときは除く）
      if (isChat(c) && !c.stopRequested) c.unread = true;
      c.stopRequested = false;
      this.addRunTime(c);
      c.finishedAt = Date.now();
      this.changed(c);
      this.soonCheckOverlaps(); // 動き終わったところで、ほかのタスクとの重なりを確かめ直す
      // Claude 以外で予約した btw は、終わったあとに追加指示として送る
      if (keepFollow ? this.flushFollowBtw(c) : this.dropFollowBtw(c)) return;
      if (c.ciFix?.running) {
        c.ciFix.running = false;
        if (!c.awaitingReply) this.pushCiFix(c);
      }
      if (c.reviewFix?.running) {
        c.reviewFix.running = false;
        if (!c.awaitingReply) this.pushReviewFix(c);
      }
      if (c.testFix?.running) {
        c.testFix.running = false;
        if (!c.awaitingReply) this.rerunTestsAfterFix(c).catch((err) => this.log(c, 'error', err.message));
      }
      // 完了まで自動: 止まらずに次へ進める。失敗・人が止めたときは、自動をやめて人に渡す
      if (this.autopilotOf(c) && this.autopilotAfterRun(c, { settled: autoSettled, failed: c.status === 'failed', stopped: wasStopped })) {
        this.pump();
        return;
      }
      if (relayNext) return relayTo.parallel ? this.forkParallel(c, relayTo.parallel) : this.advanceRelay(c, relayTo.to);
      if (autoGo) {
        this.startAfterKind(c).catch((err) => {
          this.log(c, 'error', err.message);
          this.pump();
        });
        return;
      }
      if (c.relay && c.relay.waiting) this.tryJoin(c.id);
      const relayParent = this.relayParentOf(c);
      if (relayParent) {
        if (c.relay.atJoin) this.tryJoin(relayParent.id);
        else if (c.status === 'failed' || c.awaitingReply) this.log(relayParent, 'system', c.status === 'failed' ? tr('Pipeline: 並列の枝「{label}」が止まっています（失敗）。枝のタスクで直すか答えると、続きから進みます', { label: c.relay.branchOf.label }) : tr('Pipeline: 並列の枝「{label}」が止まっています（回答待ち）。枝のタスクで直すか答えると、続きから進みます', { label: c.relay.branchOf.label }));
      }
      this.checkCompetitionDone(c);
      if (c.subtaskOf) {
        const sp = this.subtaskParentOf(c);
        if (sp && (c.status === 'failed' || c.awaitingReply)) this.log(sp, 'system', c.status === 'failed' ? tr('サブタスク「{title}」が止まっています（失敗）。サブタスクを開いて、直すか答えると続きから進みます', { title: c.title }) : tr('サブタスク「{title}」が止まっています（回答待ち）。サブタスクを開いて、直すか答えると続きから進みます', { title: c.title }));
        if (sp && sp.conflict && sp.conflict.subtask === c.id) {
          // 親へのマージでコンフリクトしていたサブタスク: 直したならマージをやり直す
          const parentId = sp.id;
          this.retryAfterSubtaskFix(sp, c)
            .then((retried) => (retried ? null : this.advanceSubtasks(parentId)))
            .catch((err) => {
              const pp = this.store.card(parentId);
              if (pp) this.log(pp, 'error', tr('サブタスクのマージをやり直せませんでした: {message}', { message: err.message }));
            });
        } else this.advanceSubtasks(c.subtaskOf.parent);
      }
      if (c.subtasks && c.subtasks.phase === 'run') this.advanceSubtasks(c.id);
      this.pump();
    };
    child.on('error', (err) => finish(null, execution ? new Error(cmd + ': ' + err.message) : err));
    child.on('close', (code) => finish(code, null));
  }

  // 完了したタスクについての会話が終わった: 「完了」に戻す（レビューには回さないので、マージ・PR のボタンは出ない）
  finishAfterDone(c, code, spawnError, run, cmd) {
    if (c.sessionId) c.afterDoneSession = c.sessionId;
    c.afterDone = false;
    if (this.shuttingDown) {
      // 終了で止めた: 次の起動で「完了」に戻す（recoverInterrupted）
      c.afterDone = true;
      c.stopRequested = false;
      this.changed(c);
      return;
    }
    c.status = 'done';
    c.awaitingReply = false;
    c.error = null;
    if (spawnError) {
      c.error = spawnError.code === 'ENOENT' ? notFoundMessage(cmd, run.agent) : spawnError.message;
    } else if (c.stopRequested) {
      this.log(c, 'system',tr('停止しました。'));
    } else if (code === 0 && !run.resultError) {
      this.notify(c, 'awaiting', tr('返事: {title}', { title: c.title }), c.lastText || tr('{who} が返事をしました', { who: agentShort(run.agent) }));
    } else {
      c.error = run.resultError || run.lastError || tr('{cmd} が終了コード {code} で終了しました', { cmd, code });
    }
    if (c.error) {
      this.log(c, 'error', c.error);
      this.notify(c, 'failed', tr('失敗: {title}', { title: c.title }), c.error);
    }
    const keepFollow = !c.stopRequested && !c.error;
    c.stopRequested = false;
    this.addRunTime(c);
    c.finishedAt = Date.now();
    this.changed(c);
    if (keepFollow ? this.flushFollowBtw(c) : this.dropFollowBtw(c)) return;
    this.pump();
  }

  handleLine(c, line, run) {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      this.log(c, 'stderr', truncate(line, 2000));
      return;
    }
    if (run.rpc) {
      run.rpc.onMessage(ev);
      return;
    }
    if (run.parser) {
      for (const a of run.parser.onEvent(ev || {})) this.applyAction(c, a, run);
      return;
    }
    switch (ev.type) {
      case 'system':
        if (ev.subtype === 'background_tasks_changed') {
          this.onBackgroundTasks(c, run, ev.tasks);
          break;
        }
        if (ev.subtype === 'init') {
          run.turnOver = false; // バックグラウンドの作業の知らせで、次のターンが始まるときにも来る
          if (ev.session_id) this.recordSession(c, ev.session_id);
          this.log(c, 'system', tr('セッション開始（モデル: {model} / 権限モード: {mode}）', { model: ev.model || tr('不明'), mode: ev.permissionMode || tr('不明') }));
          this.changed(c);
        }
        break;
      case 'assistant':
        // バックグラウンドの作業が終わった知らせや、待っているあいだに送ったメッセージで、次のターンが始まった
        run.turnOver = false;
        if (c.bgWaiting) c.bgWaiting = false;
        for (const b of (ev.message && ev.message.content) || []) {
          if (b.type === 'text' && b.text && b.text.trim()) {
            // 仕様の確認の印は覚えておいて、画面には出さない
            const text = this.takeSpecQuestions(c, b.text);
            if (!text.trim()) continue;
            this.log(c, 'text', text, { agent: 'claude' });
            c.lastText = text.trim();
            c.lastMessage = truncate(text.trim(), 200);
          } else if (b.type === 'tool_use') {
            this.log(c, 'tool', `${b.name}  ${summarizeInput(b.input)}`, { agent: 'claude' });
            c.lastMessage = `${b.name} ${truncate(summarizeInput(b.input), 80)}`;
            const todos = providers.todosFromTool(b.name, b.input);
            if (todos) this.setTodos(c, todos);
          }
        }
        this.changed(c);
        break;
      case 'user': {
        if (ev.isReplay) {
          this.onReplay(c, run, ev);
          break;
        }
        const content = ev.message && Array.isArray(ev.message.content) ? ev.message.content : [];
        for (const b of content) {
          if (b.type !== 'tool_result') continue;
          const images = toolResultImages(b.content);
          this.log(c, b.is_error ? 'tool_error' : 'tool_result', truncate(toolResultText(b.content), 1500), images.length ? { images } : undefined);
        }
        break;
      }
      case 'result': {
        if (ev.session_id) c.sessionId = ev.session_id;
        const cost = Number(ev.total_cost_usd) || 0;
        c.costUsd = (c.costUsd || 0) + cost;
        this.store.addCost(c.repoPath, cost);
        // ターンが終わったところなので止めずに終わらせ、次の起動（Pipeline の次の工程など）を止める
        this.checkBudget(c, { turnOver: true });
        const secs = Math.round((Number(ev.duration_ms) || 0) / 1000);
        if (ev.is_error || (ev.subtype && ev.subtype !== 'success')) {
          run.resultError = (typeof ev.result === 'string' && ev.result) || tr('エラー（{subtype}）', { subtype: ev.subtype });
          this.log(c, 'error', tr('エラーで終了しました: {resultError}', { resultError: run.resultError }));
        } else {
          // 仕様の確認の印・質問フォーム用のブロックは、カードの一言には出さない
          const said = typeof ev.result === 'string' ? FixTask.extractFixTask(Subtasks.stripSubtasks(extractSpecQuestions(stripSpecMarker(PlanGate.stripPlanMarker(ProgressEta.extractProgress(ev.result).text))).text)).text.trim() : '';
          if (said) c.lastMessage = truncate(said, 200);
          this.log(c, 'result', tr('完了しました（{secs}秒 / ${amount}）', { secs, amount: cost.toFixed(3) }));
        }
        this.changed(c);
        this.afterResult(c, run, !!run.resultError);
        break;
      }
      case 'rate_limit_event': {
        // 週間上限（seven_day 系）のリセット日時を覚えて、上部の週の合計金額の区切りに使う
        const info = ev.rate_limit_info || {};
        const resetsAt = Number(info.resetsAt) || 0;
        if (resetsAt && /^seven_day/.test(String(info.rateLimitType || ''))) {
          if (this.store.setWeeklyResetAt(resetsAt < 1e12 ? resetsAt * 1000 : resetsAt)) this.store.save();
        }
        break;
      }
      default:
        break;
    }
  }

  // Codex / Antigravity / Gemini / Cursor / OpenCode / Copilot / Amp / Pi / Droid の出力（providers.js で共通の形に直したもの）を、ログとカードに反映する
  applyAction(c, a, run) {
    const who = { agent: run.agent };
    switch (a.type) {
      case 'session':
        if (!isSessionId(a.id)) break;
        this.recordSession(c, a.id);
        c.sessionVia = run.rpcKind || null; // Cursor の acp と -p は、互いに会話の続きができない
        this.log(c, 'system', a.model ? tr('セッション開始（{agent} / モデル: {model}）', { agent: agentLabel(run.agent), model: a.model }) : tr('セッション開始（{agent}）', { agent: agentLabel(run.agent) }));
        this.changed(c);
        break;
      case 'text': {
        // 仕様の確認の印は覚えておいて、画面には出さない（Claude のときと同じ）
        const text = this.takeSpecQuestions(c, a.text);
        if (!text.trim()) break;
        this.log(c, 'text', text, who);
        c.lastText = text.trim();
        c.lastMessage = truncate(c.lastText, 200);
        this.changed(c);
        break;
      }
      case 'tool':
        this.log(c, 'tool', `${a.name}  ${a.summary || ''}`.trim(), who);
        c.lastMessage = `${a.name} ${truncate(a.summary || '', 80)}`;
        this.changed(c);
        break;
      case 'tool_result':
        this.log(c, a.error ? 'tool_error' : 'tool_result', truncate(a.text, 1500));
        break;
      case 'todos':
        this.setTodos(c, a.items);
        this.changed(c);
        break;
      case 'log_error':
        run.lastError = truncate(a.text, 500);
        this.log(c, 'stderr', truncate(a.text, 2000));
        break;
      case 'cost':
        this.addSessionCost(c, run, a.sessionId, a.total);
        break;
      case 'result':
        if (a.error) {
          run.resultError = truncate(a.error, 1000);
          this.log(c, 'error',tr('エラーで終了しました: {resultError}', { resultError: run.resultError }));
        } else if (run.costUsd > 0) this.log(c, 'result', tr('完了しました（{agentLabel} / ${amount}）', { agentLabel: agentLabel(run.agent), amount: run.costUsd.toFixed(3) }));
        else this.log(c, 'result',tr('完了しました（{agentLabel}）', { agentLabel: agentLabel(run.agent) }));
        this.changed(c);
        break;
      default:
        break;
    }
  }

  // ACP の usage_update の金額（会話の合計）を、カードの金額に足す。
  // 前の起動の合計を覚えておき、続きの会話で合計が前から数えたものなら、増えた分だけ足す
  addSessionCost(c, run, sessionId, total) {
    if (!Number.isFinite(total) || total < 0) return;
    if (run.costSeen == null) {
      const prev = c.sessionCost && c.sessionCost.id === sessionId ? c.sessionCost.total : 0;
      run.costSeen = total >= prev ? prev : 0;
    }
    const add = total - run.costSeen;
    run.costSeen = total;
    c.sessionCost = { id: sessionId || null, total };
    if (add <= 0) return;
    run.costUsd += add;
    c.costUsd = (c.costUsd || 0) + add;
    this.store.addCost(c.repoPath, add);
    this.checkBudget(c);
    this.changed(c);
  }

  // ---------- 実行中のメッセージ（btw） ----------

  // stream-json の1行として stdin に書く
  // images: 一緒に渡す画像（content ブロック）
  writeMessage(run, text, btwId, images) {
    run.sent.push({ text, btwId, acked: false });
    const content = images && images.length ? [...images, { type: 'text', text }] : text;
    run.child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
  }

  // このカードの添付ファイルの置き場所（添付がなければ null）
  attachDirOf(c) {
    const dir = attachments.cardDir(this.attachRoot, c.id);
    return fs.existsSync(dir) ? dir : null;
  }

  // claude がメッセージを受け取ると、--replay-user-messages で同じ内容が返ってくる
  onReplay(c, run, ev) {
    const content = ev.message && ev.message.content;
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text).join('') : '';
    const m = run.sent.find((x) => !x.acked && x.text === text) || run.sent.find((x) => !x.acked);
    if (!m) return;
    m.acked = true;
    if (m.btwId) {
      const b = (c.btw || []).find((x) => x.id === m.btwId);
      if (b) {
        b.state = 'delivered';
        b.deliveredAt = Date.now();
        this.log(c, 'system',tr('btw のメッセージを Claude Code が受け取りました'));
        this.changed(c);
      }
    }
  }

  // 1ターン終わったとき: まだ受け取られていない btw がなければ stdin を閉じて終わらせる。
  // あれば、claude がそれを次のターンとして処理するのを待つ
  // バックグラウンドの作業（run_in_background のコマンド・Monitor など）が残っているときは、stdin を開けたまま待つ。
  // claude はその作業が終わると、知らせを受けて次のターンを動かす。待っているあいだは、追加の指示を送れる
  afterResult(c, run, isError) {
    clearTimeout(run.idleTimer);
    run.turnOver = true;
    const waiting = run.sent.some((x) => !x.acked);
    if (!isError && !waiting && run.bgTasks.length) {
      c.bgWaiting = true;
      this.changed(c);
      return;
    }
    if (!waiting || isError) return this.closeInput(run);
    // 念のため、しばらく何も起きなければ閉じる
    run.idleTimer = setTimeout(() => this.closeInput(run), 15000);
  }

  // claude のバックグラウンドの作業の一覧が変わった
  onBackgroundTasks(c, run, tasks) {
    // 経過時間を出すために、それぞれの作業を最初に見た時刻を覚えておく（一覧が変わっても、同じ作業の時刻はそのまま）
    const prev = new Map(run.bgTasks.map((t) => [t.id, t.startedAt]));
    const now = Date.now();
    run.bgTasks = (Array.isArray(tasks) ? tasks : []).map((t) => {
      const id = String(t.task_id || '');
      return { id, description: truncate(String(t.description || ''), 200), type: String(t.task_type || ''), startedAt: (id && prev.get(id)) || now };
    });
    c.bgTasks = run.bgTasks;
    if (!run.bgTasks.length && run.turnOver && !run.stdinClosed) {
      // ターンを終えたあとで、待っていた作業がなくなった。ふつうは知らせを受けて次のターンが始まるので、しばらく待ってから閉じる
      c.bgWaiting = false;
      clearTimeout(run.idleTimer);
      run.idleTimer = setTimeout(() => {
        if (run.turnOver && !run.bgTasks.length && !run.sent.some((x) => !x.acked)) this.closeInput(run);
      }, 30000);
    }
    this.changed(c);
  }

  /**
   * ターンを終えて、バックグラウンドの作業を待っている claude の実行（なければ null）。
   * このあいだは、追加の指示をそのまま次のメッセージとして渡せる
   */
  backgroundRun(c) {
    if (!c || c.status !== 'running' || !c.bgWaiting) return null;
    const run = this.runs && this.runs.get(c.id);
    if (!run || run.finished || run.stdinClosed || run.rpc || run.parser || !run.turnOver || !run.bgTasks.length) return null;
    return run;
  }

  closeInput(run) {
    if (run.stdinClosed) return;
    run.stdinClosed = true;
    clearTimeout(run.idleTimer);
    try {
      run.child.stdin.end();
    } catch {
      /* もう閉じている */
    }
  }

  // RPC で btw をエージェントに渡した
  btwDelivered(c, btwId, label) {
    const b = (c.btw || []).find((x) => x.id === btwId);
    if (!b || b.state !== 'sent') return;
    b.state = 'delivered';
    b.deliveredAt = Date.now();
    this.log(c, 'system', tr('btw のメッセージを {label} が受け取りました', { label }));
    this.changed(c);
  }

  // Codex の turn/steer が断られた（ターンが終わるところだったなど）: 終わったあとの追加指示にする
  btwUndelivered(c, run, btwId, message) {
    const b = (c.btw || []).find((x) => x.id === btwId);
    if (!b || b.state !== 'sent' || run.finished) return;
    b.state = 'follow';
    this.log(c, 'system', tr('btw を作業の途中に足せなかったので、終わったあとに追加指示として送ります（{message}）', { message }));
    this.changed(c);
  }

  /**
   * 停止・失敗で終わったときは、予約した btw を送らずに「届かなかった」にする
   * @returns {false} 何も enqueue しない
   */
  dropFollowBtw(c) {
    const pending = (c.btw || []).filter((m) => m.state === 'follow');
    if (!pending.length) return false;
    for (const m of pending) m.state = 'lost';
    this.log(c, 'system',tr('停止・失敗したので、btw で予約したメッセージは送りませんでした。続けるときは「追加指示」で送ってください'));
    this.changed(c);
    return false;
  }

  /**
   * 実行中に予約した btw（Claude 以外）を、追加指示として送る。
   * @returns {boolean} 送ったら true（enqueue 済みなので呼び出し側は pump しない）
   */
  flushFollowBtw(c) {
    const pending = (c.btw || []).filter((m) => m.state === 'follow');
    if (!pending.length) return false;
    const text = pending.map((m) => m.text).join('\n\n').trim();
    for (const m of pending) m.state = 'delivered';
    if (!text) {
      this.changed(c);
      return false;
    }
    this.log(c, 'system',tr('btw で予約したメッセージを追加指示として送ります'));
    // user ログは btw 時に済んでいる。send() と同じ続き方で enqueue する
    if (c.status === 'done' && !isChat(c)) {
      const first = !c.afterDoneSession;
      if (first) this.log(c, 'system',tr('完了したタスクについて話します（ファイルは変えません。修正が必要なときは「修正タスクを作る」から別のタスクにしてください）'));
      c.sessionId = c.afterDoneSession || null;
      c.forkNext = false;
      c.afterDone = true;
      c.afterDoneAt = Date.now();
      this.enqueue(c, promptWithSkill(agentOf(c), null, first ? buildAfterDonePrompt(c, text) : text));
      return true;
    }
    if (!['review', 'failed', 'done'].includes(c.status)) {
      this.changed(c);
      return false;
    }
    const body = inSpecCheck(c) ? `${text}\n\n${SPEC_FOLLOW_NOTE}` : text;
    this.enqueue(c, promptWithSkill(agentOf(c), null, body));
    return true;
  }

  /**
   * 実行中のエージェントにメッセージを送る（btw）。Claude・Codex（app-server）は今の作業にそのまま反映する。
   * ACP で動かしている CLI は、今の作業を止めて、メッセージを次のターンとして送る。
   * 待機中なら、開始するときの指示に付け足す。
   * それ以外の CLI の実行中は、終わったあとに追加指示として送る予約にする
   */
  btw(id, text) {
    const c = this.must(id);
    text = String(text || '').trim();
    if (!text) throw new Error(tr('メッセージを入力してください'));
    const entry = { id: crypto.randomBytes(4).toString('hex'), text, at: Date.now(), state: 'sent' };
    const wrapped = `（作業中のユーザーからの追加メッセージ）\n${text}`;
    if (c.status === 'queued') {
      c.pendingPrompt = `${c.pendingPrompt || ''}\n\n${wrapped}`;
      entry.state = 'queued';
    } else if (this.waitingAnswer(c)) {
      // 質問の返事を待って止まっているあいだは、stdin に書いても読まれない（ACP でも止める必要はない）。
      // 質問への返事として、すぐに渡す
      entry.state = 'delivered';
      entry.deliveredAt = Date.now();
      c.btw = [...(c.btw || []), entry];
      this.log(c, 'user', `btw: ${text}`);
      this.replyToQuestions(c, text);
      return entry;
    } else if (c.status === 'running' && agentOf(c) !== 'claude') {
      // Codex（app-server）は動いているターンに足す。ACP の CLI は今のターンを止めて、btw を次のターンとして送る。
      // それ以外（いつもの起動のしかた）は実行中の stdin 追加に対応していないので、終了後の追加指示にする
      const run = this.runs && this.runs.get(id);
      // ACP は作業を止めてから渡すので、止める前の続きから進めてもらう
      const said = run && run.rpcKind === 'acp' ? `（作業中のユーザーからの追加メッセージ。これを伝えるために作業を一度止めました。これを踏まえて、止める前の作業の続きを進めてください）\n${text}` : wrapped;
      if (run && run.rpc && !run.finished && run.rpc.interject(said, entry.id)) {
        if (run.rpcKind === 'acp') {
          this.log(c, 'system', tr('btw を渡すために、今の作業を止めて続きから動かします'));
          this.denyAllPending(c.id, tr('btw を渡すために止めました'));
        }
      } else entry.state = 'follow';
    } else {
      const run = this.runs && this.runs.get(id);
      if (c.status !== 'running' || !run || run.finished || run.stdinClosed) {
        throw new Error(tr('btw はエージェントの実行中だけ送れます。終わったあとは下の「追加指示」を使ってください'));
      }
      clearTimeout(run.idleTimer);
      this.writeMessage(run, wrapped, entry.id);
    }
    c.btw = [...(c.btw || []), entry];
    this.log(c, 'user', `btw: ${text}`);
    this.changed(c);
    return entry;
  }

  // 完了の条件のチェックリストをカードに載せる（終わったときの報告なら、満たした／未確認の数をログに残す）
  takeDoneChecklist(c, items) {
    const prev = c.doneChecklist || null;
    const next = DoneChecklist.nextChecklist(prev, items);
    if (!next || (prev && JSON.stringify(prev.items) === JSON.stringify(next.items))) return;
    c.doneChecklist = next;
    const n = DoneChecklist.summary(next);
    if (next.final) this.log(c, 'system', tr('完了の条件: 満たした {met} / 未確認 {unverified}（全 {total} 項目）', n));
    else if (!prev) this.log(c, 'system', tr('完了の条件を {total} 項目に書き出しました', n));
  }

  // 返事の文章から仕様の確認の印と、質問フォーム用の JSON ブロックを取り出してカードに覚えておく（どちらも画面に出さない）
  takeSpecQuestions(c, raw) {
    // 進み具合の印（[[PROGRESS:数字]]）を取り出して覚えておく（画面には出さない）
    const prog = ProgressEta.extractProgress(raw);
    if (prog.pct != null) c.progressReport = { pct: prog.pct, at: Date.now() };
    raw = prog.text;
    // 完了したタスクについての会話では、修正タスクの案（```fix-task のブロック）を取り出して覚えておく（画面には出さない）
    const fix = FixTask.extractFixTask(raw);
    if (fix.proposal && c.afterDone) c.fixTaskProposal = { ...fix.proposal, at: Date.now() };
    raw = fix.text;
    // 人の手が必要な作業（```human-tasks のブロック）を取り出して、カードのチェックリストに足す（画面には出さない）
    const human = HumanTasks.extractHumanTasks(raw);
    if (human.items.length && !isChat(c)) this.addHumanTasks(c, human.items, 'agent');
    raw = human.text;
    // 完了の条件のチェックリスト（```done-checklist のブロック）を取り出して覚えておく（画面には出さない）
    const dc = DoneChecklist.extractChecklist(raw);
    if (dc.items && !c.afterDone && !isChat(c)) this.takeDoneChecklist(c, dc.items);
    raw = dc.text;
    // サブタスクの印と ```subtasks のブロックも、ここで取り出す（画面には出さない）
    const sub = Subtasks.extractSubtasks(raw);
    if (sub.items && (sub.marked || c.lastSubtasksMarked)) c.lastSubtaskPlan = sub.items;
    if (sub.marked) c.lastSubtasksMarked = true;
    raw = sub.text;
    // 計画の印（1行目の [[PLAN]]）: 覚えておいて、画面には出さない。計画の文は、印を除いた返事
    const pl = PlanGate.extractPlan(raw);
    if (pl.marked) {
      c.lastPlanMarked = true;
      c.lastPlanText = pl.text;
    }
    raw = pl.text;
    // 作業の種類の印（[[KIND:…]]）を取り出して覚えておく（画面には出さない）
    const kind = ModelRouting.extractKind(raw);
    if (kind.kind) c.lastKind = kind.kind;
    raw = kind.text;
    const marked = hasSpecMarker(raw);
    const { text, questions } = extractSpecQuestions(marked ? stripSpecMarker(raw) : String(raw || ''));
    // 印付きの返事のすぐあとに、ブロックだけが別のメッセージで来たときは、同じ質問のフォームとして扱う（仕様が詰まったとは見なさない）
    if (!marked && !text.trim() && questions && c.lastSpecUnclear) {
      c.specQuestions = questions;
      return text;
    }
    c.lastSpecUnclear = marked;
    // JSON のブロックを付け忘れたときは、本文の番号付きの質問からフォームを作る（あとからブロックだけ届けば、そちらで上書きする）
    if (marked) c.specQuestions = questions || parseMarkdownQuestions(text);
    return text;
  }

  // ---------- 承認（--permission-prompt-tool） ----------

  requestPermission({ cardId, toolName, input, toolUseId }, signal) {
    const c = this.store.card(cardId);
    if (!c) return Promise.resolve({ behavior: 'deny', message: tr('タスクが見つかりません') });
    input = input && typeof input === 'object' ? input : {};
    if (toolName === 'AskUserQuestion') return this.askQuestion(c, input, toolUseId, signal);
    // 完了まで自動で進めるとき: 開発が始まってからの承認は、すべて自動で許す
    if (this.autopilotActive(c)) {
      this.log(c, 'permission', tr('完了まで自動: 自動で許可しました: {toolName}  {summarizeInput}', { toolName, summarizeInput: summarizeInput(input) }));
      return Promise.resolve({ behavior: 'allow', updatedInput: input });
    }
    if ((c.alwaysAllow || []).includes(toolName)) {
      this.log(c, 'permission',tr('自動で許可しました: {toolName}  {summarizeInput}', { toolName, summarizeInput: summarizeInput(input) }));
      return Promise.resolve({ behavior: 'allow', updatedInput: input });
    }
    // Claude Code は CLI 側で見ている。それ以外の CLI の承認はここへ来るので、設定の「許可しておくツール」をここで見る
    if (agentOf(c) !== 'claude' && providers.isAllowedTool(splitList(this.store.repoSettings(c.repoPath).allowedTools), toolName, input)) {
      this.log(c, 'permission',tr('自動で許可しました: {toolName}  {summarizeInput}', { toolName, summarizeInput: summarizeInput(input) }));
      return Promise.resolve({ behavior: 'allow', updatedInput: input });
    }
    return new Promise((resolve) => {
      const id = crypto.randomBytes(6).toString('hex');
      const detail = JSON.stringify(input, null, 2);
      // detailCut: 入力の全文を detail に載せきれなかった（Slack からは許可させない）
      const req = { id, toolName, toolUseId, summary: summarizeInput(input), detail: truncate(detail, 4000), detailCut: detail.length > 4000, at: Date.now() };
      this.pending.set(id, { cardId, toolName, input, resolve });
      c.permissions = c.permissions || [];
      c.permissions.push(req);
      this.log(c, 'permission',tr('承認待ち: {toolName}  {summary}', { toolName, summary: req.summary }));
      this.changed(c);
      this.emit('permission', c, req);
      this.notify(c, 'permission', tr('承認待ち: {title}', { title: c.title }), `${toolName}  ${req.summary}`, { reqId: id });
      signal?.addEventListener('abort', () => {
        if (this.pending.has(id)) this.settle(id, { behavior: 'deny', message: tr('中断されました') }, null);
      });
    });
  }

  // ---------- エージェントからの質問（AskUserQuestion） ----------

  // 選択肢の質問を、カードの回答フォームとして出す。ユーザーが答えるまで待つ
  askQuestion(c, input, toolUseId, signal) {
    const questions = (Array.isArray(input.questions) ? input.questions : [])
      .map((q) => ({
        question: String(q.question || ''),
        header: String(q.header || ''),
        multiSelect: !!q.multiSelect,
        options: (Array.isArray(q.options) ? q.options : []).map((o) => ({ label: String(o.label || ''), description: String(o.description || '') })),
      }))
      .filter((q) => q.question);
    if (!questions.length) return Promise.resolve({ behavior: 'allow', updatedInput: input });
    // 完了まで自動で進めるとき: 仕様の確認が終わったあとの質問は人に回さず、エージェントに決めてもらう
    if (this.autopilotAnswers(c)) {
      this.log(c, 'question', tr('完了まで自動: 質問には答えず、自分で決めて進めてもらいます: {v}', { v: questions.map((q) => q.question).join(' / ') }));
      return Promise.resolve({ behavior: 'deny', message: tr('（完了まで自動で進めています）人への質問には答えられません。いちばん妥当だと思う案を自分で選んで、そのまま進めてください。') });
    }
    return new Promise((resolve) => {
      const id = crypto.randomBytes(6).toString('hex');
      this.pending.set(id, { cardId: c.id, toolName: 'AskUserQuestion', input, resolve, kind: 'question', questions });
      c.questions = [...(c.questions || []), { id, toolUseId, questions, at: Date.now() }];
      this.log(c, 'question',tr('質問: {v}', { v: questions.map((q) => q.question).join(' / ') }));
      this.changed(c);
      this.emit('question', c, questions);
      this.notify(c, 'question', tr('質問: {title}', { title: c.title }), questions.map((q) => q.question).join(' / '), { reqId: id });
      signal?.addEventListener('abort', () => {
        if (this.pending.has(id)) this.settle(id, { behavior: 'deny', message: tr('中断されました') }, null);
      });
    });
  }

  // 実行中に、選択肢の質問（AskUserQuestion など）の返事を待って止まっているか
  waitingAnswer(c) {
    return !!c && c.status === 'running' && (c.questions || []).some((r) => this.pending.has(r.id));
  }

  /**
   * 質問の返事を待っているあいだに送られたメッセージ（追加指示・btw）を、質問への返事として渡す。
   * エージェントは質問の返事が来るまで止まっているので、ほかの経路では届かない
   * @returns {boolean} 渡したら true
   */
  replyToQuestions(c, text) {
    const reqs = (c.questions || []).filter((r) => this.pending.has(r.id));
    if (!reqs.length) return false;
    const said = `${tr('（選択肢から選ばずに、ユーザーが次のメッセージを送りました。これを踏まえて進めてください）')}\n${text}`;
    // メッセージは最初の質問の答えにだけ入れ、ほかの質問はそれを見てもらう（同じ文章を何度も渡さない）
    const see = tr('（最初の質問への答えにある、ユーザーのメッセージを見てください）');
    let first = true;
    for (const r of reqs) {
      const p = this.pending.get(r.id);
      const answers = {};
      for (const q of p.questions) {
        answers[q.question] = first ? said : see;
        first = false;
      }
      this.settle(r.id, { behavior: 'allow', updatedInput: { ...p.input, answers } }, tr('メッセージで答えました'));
    }
    return true;
  }

  /**
   * 質問に答える
   * @param {Record<string, string>|null} answers  質問文 → 回答（複数選択は「, 」でつなぐ）。null なら答えずに続けさせる
   */
  answerQuestion(cardId, reqId, answers) {
    this.must(cardId);
    const p = this.pending.get(reqId);
    if (!p || p.cardId !== cardId || p.kind !== 'question') throw new Error(tr('この質問はもう終わっています'));
    if (!answers) {
      this.settle(reqId, { behavior: 'deny', message: tr('ユーザーは質問に答えずに、そのまま進めるよう求めています。妥当だと思う方法で続けてください。') }, tr('答えずに続ける'));
      return;
    }
    const clean = {};
    for (const q of p.questions) {
      const a = String(answers[q.question] ?? '').trim();
      if (!a) throw new Error(tr('「{v}」に答えてください', { v: q.header || q.question }));
      clean[q.question] = a;
    }
    const c = this.store.card(cardId);
    this.log(c, 'user', Object.entries(clean).map(([q, a]) => `${q} → ${a}`).join('\n'), { answer: true });
    this.settle(reqId, { behavior: 'allow', updatedInput: { ...p.input, answers: clean } }, tr('回答しました'));
  }

  // decision: 'allow' | 'deny' | 'always'
  answerPermission(cardId, reqId, decision, message) {
    const c = this.must(cardId);
    const p = this.pending.get(reqId);
    if (!p || p.cardId !== cardId || p.kind === 'question') throw new Error(tr('この承認リクエストはもう終わっています'));
    if (decision === 'always') {
      c.alwaysAllow = c.alwaysAllow || [];
      if (!c.alwaysAllow.includes(p.toolName)) c.alwaysAllow.push(p.toolName);
      // 同じツールで待っている他のリクエストもまとめて許可
      for (const [id, other] of this.pending) {
        if (other.cardId === cardId && other.toolName === p.toolName) this.settle(id, { behavior: 'allow', updatedInput: other.input }, tr('許可（常に許可）'));
      }
      return;
    }
    if (decision === 'allow') this.settle(reqId, { behavior: 'allow', updatedInput: p.input }, tr('許可'));
    else this.settle(reqId, { behavior: 'deny', message: (message && message.trim()) || tr('ユーザーが拒否しました') }, tr('拒否'));
  }

  settle(reqId, result, label) {
    const p = this.pending.get(reqId);
    if (!p) return;
    this.pending.delete(reqId);
    const c = this.store.card(p.cardId);
    if (c) {
      c.permissions = (c.permissions || []).filter((r) => r.id !== reqId);
      c.questions = (c.questions || []).filter((r) => r.id !== reqId);
      if (label) this.log(c, p.kind === 'question' ? 'question' : 'permission', p.kind === 'question' ? label : `${label}: ${p.toolName}`);
      this.changed(c);
    }
    this.emit('settled', reqId, label);
    p.resolve(result);
  }

  denyAllPending(cardId, message) {
    for (const [id, p] of this.pending) {
      if (p.cardId === cardId) this.settle(id, { behavior: 'deny', message }, null);
    }
  }

  // ---------- 差分・マージ・破棄 ----------

  async diff(id) {
    const c = this.must(id);
    if (isChat(c) || isNoGit(c)) return '';
    if (c.worktreePath && fs.existsSync(c.worktreePath)) return git.diff(c.worktreePath, c.baseCommit, this.diffBaseRefs(c));
    return c.finalDiff || '';
  }

  /**
   * 差分の行について「なぜこうしたの？」を聞く（コードは変えない）。答えはカードの diffQuestions に入る:
   * [{ id, path, side, line, code, question, state: 'running'|'done'|'error', answer, error, agent, at }]
   * 答えを待たずに返す（答えが出たら画面に知らせる）。作業中のタスクにも聞ける（別のプロセスで、読むだけで答える）
   */
  askDiffQuestion(id, input = {}) {
    const c = this.must(id);
    if (isChat(c) || isNoGit(c)) throw new Error(tr('このタスクには差分がありません'));
    const question = String(input.question || '').trim();
    if (!question) throw new Error(tr('質問を入力してください'));
    const filePath = String(input.path || '').trim();
    const line = Number(input.line);
    if (!filePath || !Number.isInteger(line) || line < 1) throw new Error(tr('質問する行が分かりません'));
    const q = {
      id: crypto.randomBytes(4).toString('hex'),
      path: filePath,
      side: input.side === 'old' ? 'old' : 'new',
      line,
      code: String(input.code ?? '').slice(0, DiffQuestion.CODE_MAX),
      question: question.slice(0, DiffQuestion.QUESTION_MAX),
      state: 'running',
      answer: '',
      error: '',
      agent: '',
      at: Date.now(),
    };
    c.diffQuestions = [...(c.diffQuestions || []), q].slice(-DiffQuestion.MAX_QUESTIONS);
    if (!this.asking) this.asking = new Set();
    this.asking.add(q.id);
    this.changed(c);
    const job = this.runDiffQuestion(c.id, q.id)
      .catch((err) => this.patchDiffQuestion(c.id, q.id, { state: 'error', error: err.message }))
      .finally(() => this.asking.delete(q.id));
    this.questionJob = job; // テストで待つため
    return { id: q.id };
  }

  async runDiffQuestion(cardId, qid) {
    const c = this.store.card(cardId);
    const q = c && (c.diffQuestions || []).find((x) => x.id === qid);
    if (!q) return;
    const text = await this.diff(c.id).catch(() => '');
    const file = DiffParse.parseDiff(text || '').find((f) => f.path === q.path);
    const agent = this.helperAgent(c);
    const cwd = c.worktreePath && fs.existsSync(c.worktreePath) ? c.worktreePath : c.repoPath;
    const code = I18n.getLanguage();
    const prompt = DiffQuestion.buildQuestionPrompt({
      title: agentTitle(c),
      prompt: c.prompt,
      path: q.path,
      side: q.side,
      line: q.line,
      code: q.code,
      question: q.question,
      excerpt: file ? DiffQuestion.excerpt(file, q) : '',
      language: code === 'ja' ? '日本語' : REPLY_LANG_NAME[code] || code,
    });
    const reply = await this.askOnce(agent, cwd, prompt, agent === agentOf(c) ? c.model : '', 300000);
    const answer = DiffQuestion.cleanAnswer(reply);
    if (!answer) throw new Error(tr('{agentShort} から答えが返ってきませんでした', { agentShort: agentShort(agent) }));
    this.patchDiffQuestion(cardId, qid, { state: 'done', answer, error: '', agent });
  }

  patchDiffQuestion(cardId, qid, patch) {
    const c = this.store.card(cardId);
    if (!c || !(c.diffQuestions || []).some((x) => x.id === qid)) return; // 消された質問・タスク
    c.diffQuestions = c.diffQuestions.map((x) => (x.id === qid ? { ...x, ...patch } : x));
    this.changed(c);
  }

  deleteDiffQuestion(id, qid) {
    const c = this.must(id);
    const rest = (c.diffQuestions || []).filter((x) => x.id !== qid);
    if (rest.length === (c.diffQuestions || []).length) return { deleted: false };
    if (rest.length) c.diffQuestions = rest;
    else delete c.diffQuestions;
    this.changed(c);
    return { deleted: true };
  }

  // 差分の起点にするベースブランチの候補（PR と同じ差分にするため。ローカルと origin の両方）
  diffBaseRefs(c) {
    const out = [];
    for (const b of [c.prBase, c.baseBranch]) {
      const name = String(b || '').trim();
      if (!name || name.startsWith('-')) continue;
      out.push(name, `origin/${name}`);
    }
    return [...new Set(out)];
  }

  /**
   * 変更の説明ツアーを作る（差分を読む順に並べ直し、ファイルごとに1〜2行の説明を付ける）。
   * 結果はカードの diffTour に入れる: { state: 'running'|'done'|'error', key, summary, steps: [{ path, note }], agent, at, error }
   * 作り終わるのを待たずに返す（できたら画面に知らせる）
   */
  diffTour(id) {
    const c = this.must(id);
    if (isChat(c) || isNoGit(c)) throw new Error(tr('このタスクには差分がありません'));
    if (!this.touring) this.touring = new Set();
    if (this.touring.has(c.id)) return { started: false };
    this.touring.add(c.id);
    const prev = c.diffTour && c.diffTour.state === 'done' ? c.diffTour : null;
    c.diffTour = { ...(prev || {}), state: 'running', error: '', startedAt: Date.now() };
    this.changed(c);
    const job = this.runDiffTour(c, prev)
      .catch((err) => {
        const cc = this.store.card(c.id);
        if (!cc) return;
        cc.diffTour = { ...(prev || {}), state: 'error', error: err.message };
        this.changed(cc);
      })
      .finally(() => this.touring.delete(c.id));
    this.tourJob = job; // テストで待つため
    return { started: true };
  }

  async runDiffTour(c, prev) {
    const text = await this.diff(c.id);
    const files = DiffParse.parseDiff(text || '');
    if (!files.length) throw new Error(tr('まだ変更はありません'));
    const agent = this.helperAgent(c);
    const cwd = c.worktreePath && fs.existsSync(c.worktreePath) ? c.worktreePath : c.repoPath;
    const lang = I18n.LANGUAGES.find((l) => l.code === I18n.getLanguage());
    const prompt = DiffTour.buildTourPrompt({ title: agentTitle(c), prompt: c.prompt, lastMessage: c.lastMessage, files, diff: text, language: lang ? lang.label : '' });
    const reply = await this.askOnce(agent, cwd, prompt, agent === agentOf(c) ? c.model : '', 300000);
    const tour = DiffTour.parseTourReply(reply, files.map((f) => f.path));
    if (!tour) throw new Error(tr('{agentShort} の返事から説明ツアーを読み取れませんでした', { agentShort: agentShort(agent) }));
    const cc = this.store.card(c.id);
    if (!cc) return;
    cc.diffTour = { state: 'done', key: DiffTour.tourKey(files), summary: tour.summary, steps: tour.steps, agent, at: Date.now(), error: '' };
    if (!prev) this.log(cc, 'system', tr('変更の説明ツアーを作りました（{n} ファイル）。「差分」タブで順に見られます', { n: tour.steps.length }));
    this.changed(cc);
  }

  // worktree の作業状況（タブ「worktree」用）
  async worktree(id) {
    const c = this.must(id);
    if (isChat(c) || isNoGit(c)) return { exists: false, status: null, worktrees: [] };
    const repo = c.repoPath || this.store.settings.repoPath;
    const others = repo && fs.existsSync(repo) ? await git.listWorktrees(repo).catch(() => []) : [];
    const exists = !!(c.worktreePath && fs.existsSync(c.worktreePath));
    const status = exists ? await git.worktreeStatus(c.worktreePath, c.baseCommit, c.baseBranch) : null;
    return { exists, status, worktrees: others };
  }

  // ---------- 古い worktree の片付け ----------

  // 片付けの一覧に出すリポジトリ（今のリポジトリ・タブ・タスクのあるリポジトリ）
  knownRepos() {
    const s = this.store.settings || {};
    const seen = new Map();
    const add = (p) => {
      if (!p || seen.has(WorktreeCleanup.samePathKey(p))) return;
      if (!fs.existsSync(p)) return;
      seen.set(WorktreeCleanup.samePathKey(p), p);
    };
    add(s.repoPath);
    for (const p of s.repoTabs || []) add(p);
    for (const c of this.store.cards) if (!isChat(c) && !isNoGit(c)) add(c.repoPath);
    return [...seen.values()];
  }

  // 作業中・ほかのタスクとつながっているので、片付けてはいけないカードか
  worktreeInUse(c) {
    if (this.procs.has(c.id) || ['running', 'queued', 'todo'].includes(c.status)) return true;
    if (this.merging?.has(c.id) || this.rewinding?.has(c.id)) return true;
    if (c.subtasks && c.subtasks.phase !== 'done') return true;
    if (c.relay && c.relay.waiting) return true;
    return !!(this.relayParentOf(c) || this.subtaskParentOf(c));
  }

  /**
   * worktree の一覧と大きさ（node_modules を含む）。メインの作業フォルダは出さない
   * @param {{ sizes?: boolean, staleDays?: number }} opts sizes: false なら大きさを数えない（消す前の確認用）
   */
  async worktreeUsage({ sizes = true, staleDays } = {}) {
    const days = Number(staleDays) > 0 ? Number(staleDays) : WorktreeCleanup.STALE_DAYS;
    const now = Date.now();
    const byPath = new Map();
    for (const c of this.store.cards) if (c.worktreePath && !isChat(c)) byPath.set(WorktreeCleanup.samePathKey(c.worktreePath), c);
    const sizeLimit = WorktreeCleanup.limiter(4);
    const gitLimit = WorktreeCleanup.limiter(8);
    const repos = [];
    for (const repo of this.knownRepos()) {
      let top;
      try {
        top = await git.toplevel(repo);
      } catch {
        continue;
      }
      const storeDir = path.join(path.dirname(top), `${path.basename(top)}.worktrees`);
      const storeKey = WorktreeCleanup.samePathKey(storeDir);
      const inStore = (p) => path.dirname(WorktreeCleanup.samePathKey(p)) === storeKey;
      const listed = (await git.listWorktrees(top).catch(() => [])).filter((w) => !w.main);
      const entries = listed.map((w) => ({ path: w.path, branch: w.branch, detached: w.detached, registered: true }));
      // git に登録されていない、置き場に残ったフォルダ（途中で止まったマージの一時フォルダなど）
      const known = new Set(entries.map((e) => WorktreeCleanup.samePathKey(e.path)));
      let names = [];
      try {
        names = fs.readdirSync(storeDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
      } catch {
        /* 置き場がない */
      }
      for (const n of names) {
        const p = path.join(storeDir, n);
        if (!known.has(WorktreeCleanup.samePathKey(p))) entries.push({ path: p, branch: null, detached: false, registered: false });
      }
      const items = await Promise.all(
        entries.map(async (e) => {
          const card = byPath.get(WorktreeCleanup.samePathKey(e.path)) || null;
          const exists = fs.existsSync(e.path);
          const kind = WorktreeCleanup.classify({ card, busy: card ? this.worktreeInUse(card) : false, inStore: !e.registered || inStore(e.path), now, staleDays: days });
          const usage = sizes && exists ? await sizeLimit(() => WorktreeCleanup.dirUsage(e.path)) : null;
          const dirty = exists && e.registered && kind !== 'active' ? await gitLimit(() => git.isDirty(e.path, { untracked: true }).catch(() => false)) : false;
          return {
            path: e.path,
            repoPath: top,
            branch: e.branch || (card && card.branch) || null,
            detached: e.detached,
            registered: e.registered,
            missing: !exists,
            dirty,
            kind,
            cardId: card ? card.id : null,
            title: card ? card.title : '',
            status: card ? card.status : null,
            lastActive: card ? WorktreeCleanup.lastActivity(card) : exists ? fs.statSync(e.path).mtimeMs : 0,
            bytes: usage ? usage.bytes : 0,
            nodeModules: usage ? usage.nodeModules : 0,
          };
        }),
      );
      items.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
      repos.push({ repoPath: top, items, bytes: items.reduce((n, x) => n + x.bytes, 0), nodeModules: items.reduce((n, x) => n + x.nodeModules, 0) });
    }
    return { repos, staleDays: days, bytes: repos.reduce((n, r) => n + r.bytes, 0), nodeModules: repos.reduce((n, r) => n + r.nodeModules, 0) };
  }

  /**
   * 選んだ worktree をまとめて消す。未コミットの変更はブランチにコミットしてから消し、ブランチは残す。
   * タスクの worktree なら、タスクを完了にして worktree なしにする。作業中のものは消さない
   * @param {string[]} paths
   * @returns {Promise<{ removed: string[], skipped: { path: string, reason: string }[] }>}
   */
  async cleanupWorktrees(paths, { staleDays } = {}) {
    const want = new Set((Array.isArray(paths) ? paths : []).map((p) => WorktreeCleanup.samePathKey(p)));
    const { repos } = await this.worktreeUsage({ sizes: false, staleDays });
    const removed = [];
    const skipped = [];
    for (const item of repos.flatMap((r) => r.items)) {
      if (!want.has(WorktreeCleanup.samePathKey(item.path))) continue;
      want.delete(WorktreeCleanup.samePathKey(item.path));
      if (!WorktreeCleanup.CLEANABLE.has(item.kind)) {
        skipped.push({ path: item.path, reason: tr('作業中のタスクの worktree なので消していません') });
        continue;
      }
      try {
        await this.cleanupWorktree(item);
        removed.push(item.path);
      } catch (err) {
        skipped.push({ path: item.path, reason: err.message });
      }
    }
    for (const p of want) skipped.push({ path: p, reason: tr('worktree が見つかりません') });
    if (removed.length) this.changed(null);
    return { removed, skipped };
  }

  async cleanupWorktree(item) {
    const top = item.repoPath;
    const card = item.cardId ? this.store.card(item.cardId) : null;
    if (item.missing) {
      await git.git(top, ['worktree', 'prune']).catch(() => {});
    } else if (item.registered) {
      const op = await git.operationInProgress(item.path).catch(() => null);
      if (op) throw new Error(tr('{op} の途中なので消していません', { op }));
      if (await git.isDirty(item.path, { untracked: true }).catch(() => false)) {
        if (!item.branch || item.detached) throw new Error(tr('ブランチのない worktree に未コミットの変更があるので消していません'));
        await git.commitAll(item.path, card ? this.commitMessage(card) : `WIP: ${item.branch}`);
      }
    }
    if (!card) {
      if (item.registered && !item.missing) await git.removeWorktree(top, item.path);
      else if (!item.missing) fs.rmSync(item.path, { recursive: true, force: true });
      return;
    }
    if (!item.missing && card.baseCommit) card.finalDiff = truncate(await git.diff(item.path, card.baseCommit).catch(() => card.finalDiff || ''), 300000);
    if (!item.missing) await this.removeWorktreeOf(card, top);
    card.worktreePath = null;
    if (card.status !== 'done') {
      card.status = 'done';
      card.manualDone = true;
      card.error = null;
      card.interrupted = null;
      card.awaitingReply = false;
      card.completedAt = Date.now();
    }
    this.log(card, 'system', card.branch ? tr('worktree の片付けで、worktree を消しました（ブランチ {branch} は残しています）', { branch: card.branch }) : tr('worktree の片付けで、worktree を消しました'));
    this.changed(card);
  }

  /**
   * 指定したブランチにマージする
   * @param {string} id
   * @param {{ target?: string, createNew?: boolean, keep?: boolean }} opts
   *   target: マージ先（省略時はベースブランチ）
   *   createNew: target を新しく作る（ベースブランチから分岐）
   *   keep: マージ後も worktree とブランチを残してタスクを続ける
   *   push: マージしたあと origin に push する（origin/<target> にも反映）
   */
  async merge(id, opts = {}) {
    const c = this.must(id);
    this.assertNotRewinding(c);
    if (!opts.fromQueue) this.assertNotMergeQueueBusy(c);
    if (isChat(c)) throw new Error(tr('会話はマージできません（タスクにすると、worktree で作業してマージできます）'));
    if (isNoGit(c)) throw new Error(tr('git で管理していないフォルダのタスクはマージできません。「完了にする」で完了にしてください'));
    this.assertNotInRelayJoin(c);
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('レビュー中のタスクだけマージできます'));
    if (!c.worktreePath) throw new Error(tr('worktree がありません'));
    if (this.merging?.has(id)) throw new Error(tr('マージ中です'));
    const top = c.repoPath;
    const target = String(opts.target || c.baseBranch || '').trim();
    if (!target) throw new Error(tr('マージ先のブランチを指定してください'));
    if (target === c.branch) throw new Error(tr('タスク自身のブランチにはマージできません'));
    git.assertSafeRef(target, tr('マージ先のブランチ名'));

    if (await git.mergeInProgress(c.worktreePath)) throw new Error(tr('コンフリクトの解消が終わっていません。「解消した」を押すか、取り込みを中止してください'));

    // マージの画面で選んだ ADR の下書きの扱い（承認ならコミットしてからマージする）
    await this.settleAdrBefore(c, opts.adr);

    this.merging = this.merging || new Set();
    this.merging.add(id);
    try {
      await git.commitAll(c.worktreePath, this.commitMessageFor(c));
      if (opts.createNew) {
        await git.checkBranchName(top, target);
        if (await git.branchExists(top, target)) throw new Error(tr('ブランチ {target} はもうあります。一覧から選んでください', { target }));
        await git.createBranch(top, target, c.baseBranch);
        this.log(c, 'system',tr('ブランチ {target} を {baseBranch} から作成しました', { target, baseBranch: c.baseBranch }));
      } else if (!(await git.branchExists(top, target))) {
        throw new Error(tr('ブランチ {target} が見つかりません', { target }));
      }

      // origin にも反映するときは、先に origin の最新を取ってきてローカルをそろえる
      const remote = 'origin';
      const remoteHas = opts.push ? await this.syncWithOrigin(c, top, target) : false;

      const finalDiff = await git.diff(c.worktreePath, c.baseCommit, this.diffBaseRefs(c));
      const ahead = await git.countCommits(top, `${target}..${c.branch}`);
      if (ahead > 0) {
        // target をチェックアウトしている場所でマージする。どこにもなければ一時的な worktree を使い、
        // 自分の作業中のフォルダには触らない
        let dir = await git.worktreeForBranch(top, target);
        let temp = null;
        if (!dir) {
          temp = path.join(path.dirname(c.worktreePath), `_merge-${c.id}-${Date.now()}`);
          try {
            await git.addWorktreeForBranch(top, temp, target);
            dir = temp;
          } catch (err) {
            // 「main は <フォルダ> で使われています」と断られたら、そのフォルダでマージする
            const at = git.checkedOutAtFromError(err, top);
            if (!at) throw err;
            temp = null;
            dir = at;
          }
        }
        if (!temp) {
          const op = await git.operationInProgress(dir);
          if (op) throw new Error(tr('{target} をチェックアウトしている {dir} で {op} が途中です。終わらせるか中止してから、もう一度マージしてください。', { target, dir, op }));
          if (await git.isDirty(dir)) throw new Error(tr('{target} をチェックアウトしている {dir} に未コミットの変更があります。コミットするか退避してからマージしてください。', { target, dir }));
        }
        try {
          await git.merge(dir, c.branch, (c.issue ? `Merge agent task: ${IssueRef.stripKey(c.title, c.issue)} (${IssueRef.keyOf(c.issue)})` : `Merge agent task: ${c.title}`), target);
        } catch (err) {
          if (!err.conflictFiles) throw err;
          // コンフリクト: マージは中止済み。カードに出して、解消の方法を選んでもらう
          c.conflict = { target, files: err.conflictFiles, push: !!opts.push, keep: !!opts.keep, at: Date.now() };
          c.conflictResolved = null;
          this.log(c, 'error',tr('{target} とコンフリクトしています: {v}', { target, v: err.conflictFiles.join(', ') }));
          this.changed(c);
          return { conflict: c.conflict };
        } finally {
          if (temp) await git.removeWorktree(top, temp);
        }
        this.log(c, 'system',tr('{target} にマージしました', { target }));
      } else {
        this.log(c, 'system',tr('{target} にはもう取り込まれているので、マージする変更はありませんでした', { target }));
      }
      c.mergedInto = [...new Set([...(c.mergedInto || []), target])];
      c.lastMergeTarget = target;
      this.emit('hook', 'merged', c, { title: tr('マージしました: {title}', { title: c.title }), message: tr('{target} にマージしました', { target }), target });
      setImmediate(() => this.checkBaseSync().catch(() => {})); // ほかのレビュー待ちのタスクの「◯ コミット遅れ」を出し直す
      setImmediate(() => this.overlapPeerMerged(c, target)); // このタスクのマージを待っていたタスクを続ける
      c.conflict = null;
      c.conflictResolved = null;

      if (opts.push) {
        try {
          await git.push(top, remote, target, !remoteHas);
        } catch (err) {
          this.changed(c);
          throw new Error(tr('ローカルの {target} へのマージは済みましたが、origin への push に失敗しました。ターミナルで git push origin {target2} を試してください。\n{message}', { target, target2: target, message: err.message }));
        }
        this.log(c, 'system',tr('origin/{target} に push しました', { target }));
        c.pushedTo = [...new Set([...(c.pushedTo || []), target])];
      }

      if (opts.keep) {
        this.changed(c);
        return { merged: true };
      }
      await this.removeWorktreeOf(c, top);
      await git.deleteBranch(top, c.branch);
      c.finalDiff = truncate(finalDiff, 300000);
      c.worktreePath = null;
      c.status = 'done';
      c.mergedAt = Date.now();
      this.completed(c);
      await this.deleteTaskSessions(c);
      this.changed(c);
      return { merged: true };
    } finally {
      this.merging.delete(id);
    }
  }

  // PR の本文に入れる、Issue を閉じる・つなぐ行（タスクの Issue と、マージ済みのサブIssue）
  prLinkLines(c) {
    const lines = [];
    if (c.issue) lines.push(IssueRef.linkLine(c.issue));
    // サブIssue も、このタスクのブランチで閉じる
    if (c.subtasks) lines.push(...c.subtasks.items.filter((x) => x.issue && x.state === 'merged').map((x) => IssueRef.linkLine(x.issue)));
    return lines.filter(Boolean);
  }

  // PR の既定のタイトルと本文
  prDefaults(c) {
    const title = c.issue ? IssueRef.stripKey(c.title, c.issue) : c.title;
    const lines = [];
    if (c.issue) lines.push(IssueRef.linkLine(c.issue), '');
    const subIssues = this.prLinkLines(c).slice(c.issue ? 1 : 0);
    if (subIssues.length) lines.push(...subIssues, '');
    if (c.lastMessage) lines.push(c.lastMessage, '');
    lines.push('---', tr('Worktree Kanban のタスクから作成しました。'));
    return { title, body: lines.join('\n') };
  }

  /**
   * PR のタイトルと本文の下書き。リポジトリに PR テンプレートか PR のルールを書いたドキュメントがあれば、
   * それに従ってカードのエージェントに書いてもらう。なければ（または失敗したら）既定の文面
   * @param {string} id
   * @param {{ base?: string }} [opts]
   * @returns {Promise<{ title: string, body: string, ai: boolean, template: string|null, docs: string[], error?: string }>}
   */
  async prDraft(id, opts = {}) {
    const c = this.must(id);
    const def = this.prDefaults(c);
    const dir = c.worktreePath || c.repoPath;
    // プロジェクトの設定のひな形・ルールは、リポジトリのファイルより優先する
    const rs = this.store.repoSettings(c.repoPath);
    const tplText = String(rs.prTemplate || '').trim();
    const prRule = String(rs.prRule || '').trim();
    const template = tplText ? { path: tr('プロジェクトの設定の PR のひな形'), text: tplText } : PrMessage.findPrTemplate(dir);
    const docs = [...(prRule ? [{ path: tr('プロジェクトの設定の PR のルール'), text: prRule, setting: true }] : []), ...PrMessage.findRuleDocs(dir)];
    const sources = { template: template ? template.path : null, docs: docs.map((d) => d.path) };
    if (!template && !docs.length) return { ...def, ai: false, ...sources };
    const base = String(opts.base || c.prBase || c.baseBranch || '').trim();
    const from = c.baseCommit || base;
    const run = (args) => (from && c.worktreePath ? git.git(c.worktreePath, args).catch(() => '') : Promise.resolve(''));
    const [commits, diffStat] = await Promise.all([run(['log', '--no-merges', '--format=%s%n%b', `${from}..HEAD`]), run(['diff', '--stat', from])]);
    try {
      this.log(c, 'system', this.prText(c, tr('PR のテンプレートとドキュメントのルールに従って、{agentShort} に PR の文面を書いてもらっています…'), { agentShort: agentShort(agentOf(c)) }));
      const r = await PrMessage.draftPullRequest((prompt) => this.askOnce(agentOf(c), dir, prompt, c.model, 300000), {
        template,
        docs,
        title: def.title,
        prompt: c.prompt,
        lastMessage: c.lastMessage,
        linkLines: this.prLinkLines(c),
        commits,
        diffStat,
        base,
        branch: c.branch,
      });
      return { ...r, ai: true, ...sources };
    } catch (err) {
      this.log(c, 'error', this.prText(c, tr('PR の文面を書いてもらえなかったので、既定の文面にしました: {message}'), { message: err.message }));
      return { ...def, ai: false, ...sources, error: err.message };
    }
  }

  /**
   * ブランチを origin に push して、プルリクエストを作る（すでに開いている PR があれば push だけして更新する）
   * @param {string} id
   * @param {{ base?: string, title?: string, body?: string, keep?: boolean }} opts
   *   base: PR のマージ先（省略時はベースブランチ）
   *   keep: PR を作ったあとも worktree とブランチを残してタスクを続ける（既定は続ける）
   * @returns {Promise<{ url: string, created: boolean }>}
   */
  async createPullRequest(id, opts = {}) {
    const c = this.must(id);
    this.assertNotRewinding(c);
    this.assertNotMergeQueueBusy(c);
    if (isChat(c)) throw new Error(this.prText(c, tr('会話からは PR を作れません（タスクにすると、worktree で作業して PR を作れます）')));
    if (isNoGit(c)) throw new Error(this.prText(c, tr('git で管理していないフォルダのタスクからは PR を作れません。「完了にする」で完了にしてください')));
    this.assertNotInRelayJoin(c);
    if (!['review', 'failed'].includes(c.status)) throw new Error(this.prText(c, tr('レビュー中のタスクだけ PR を作れます')));
    if (!c.worktreePath) throw new Error(tr('worktree がありません'));
    if (this.merging?.has(id)) throw new Error(tr('処理中です'));
    const top = c.repoPath;
    const base = String(opts.base || c.prBase || c.baseBranch || '').trim();
    if (!base) throw new Error(this.prText(c, tr('PR のマージ先のブランチを指定してください')));
    if (base === c.branch) throw new Error(this.prText(c, tr('タスク自身のブランチには PR を作れません')));
    git.assertSafeRef(base, this.prText(c, tr('PR のマージ先のブランチ名')));
    if (!(await git.hasRemote(top, 'origin'))) throw new Error(this.prText(c, tr('このリポジトリに origin がありません。GitHub のリポジトリを origin に設定してください')));
    if (await git.mergeInProgress(c.worktreePath)) throw new Error(tr('コンフリクトの解消が終わっていません。「解消した」を押すか、取り込みを中止してください'));

    // PR を作る画面で選んだ ADR の下書きの扱い（承認ならコミットしてから push する）
    await this.settleAdrBefore(c, opts.adr);

    this.merging = this.merging || new Set();
    this.merging.add(id);
    try {
      await git.commitAll(c.worktreePath, this.commitMessageFor(c));
      if ((await git.countCommits(top, `${base}..${c.branch}`)) === 0 && (await git.branchExists(top, base))) {
        throw new Error(this.prText(c, tr('{base} との差分がないので PR を作れません'), { base }));
      }
      await git.push(c.worktreePath, 'origin', c.branch, true);
      this.log(c, 'system',tr('ブランチ {branch} を origin に push しました', { branch: c.branch }));
      // スプリントのブランチへの PR: origin にまだなければ、先にスプリントのブランチを push する
      if (await this.isSprintBranch(c.repoPath, base)) {
        const remote = await git.git(top, ['ls-remote', '--heads', 'origin', base], { network: true }).catch(() => '');
        if (!String(remote).trim()) {
          await git.push(top, 'origin', base, false);
          this.log(c, 'system', tr('スプリントのブランチ {branch} を origin に push しました', { branch: base }));
        }
      }
      // 本文を渡されなかったとき（CLI・API から）も、PR テンプレートとドキュメントのルールに従って書く
      const noBody = !(opts.body != null && String(opts.body).trim());
      const def = noBody && !c.prUrl ? await this.prDraft(id, { base }) : this.prDefaults(c);
      const fields = {
        head: c.branch,
        base,
        title: String(opts.title || '').trim() || def.title,
        body: opts.body != null && String(opts.body).trim() ? String(opts.body) : def.body,
      };
      const host = await this.codeHostOf(top);
      let pr;
      if (host) {
        pr = await this.trackers.call(host, 'createMergeRequest', { repoPath: top }, fields);
      } else {
        const slug = await github.repoSlug(top).catch(() => null);
        pr = await ghCli.createPullRequest({ ...fields, cwd: c.worktreePath, repo: slug ? `${slug.owner}/${slug.repo}` : undefined, gh: this.opts.ghPath });
      }
      this.log(c, 'system', pr.created ? this.prText(c, tr('PR を作成しました: {url}'), { url: pr.url }) : this.prText(c, tr('開いている PR を更新しました: {url}'), { url: pr.url }));
      c.prUrl = pr.url;
      c.prBase = base;
      c.prState = 'OPEN';
      c.prMergedAt = null;
      c.prCheckError = null;
      // push したので、コンフリクトしているかと CI の結果は GitHub でもう一度確かめる
      c.prMergeable = null;
      c.prChecks = null;
      if (c.conflictResolved && c.conflictResolved.pr) c.conflictResolved = null;
      if (c.conflict && c.conflict.pr) c.conflict = null;

      const finalDiff = await git.diff(c.worktreePath, c.baseCommit);
      if (opts.keep === false) {
        // ブランチは origin に残っているので、ローカルの worktree とブランチは片付ける
        await this.removeWorktreeOf(c, top);
        await git.deleteBranch(top, c.branch);
        c.finalDiff = truncate(finalDiff, 300000);
        c.worktreePath = null;
        c.status = 'done';
        c.mergedAt = Date.now();
        this.completed(c);
      }
      this.changed(c);
      return { url: pr.url, created: pr.created };
    } finally {
      this.merging.delete(id);
    }
  }

  // ---------- 作った PR のマージを見張る ----------

  // テストで差し替えられるようにメソッドにしておく
  pullRequestState(c) {
    const host = IssueRef.reviewHostOf(c.prUrl);
    if (host) return this.trackers.call(host, 'mergeRequestState', { repoPath: c.repoPath }, { url: c.prUrl });
    return ghCli.pullRequestState({ url: c.prUrl, cwd: c.worktreePath || c.repoPath, gh: this.opts.ghPath });
  }

  // PR をマージする（完了まで自動で進めるとき）。テストで差し替えられるようにメソッドにしておく
  mergePullRequest(c) {
    const host = IssueRef.reviewHostOf(c.prUrl);
    if (host) return this.trackers.call(host, 'mergeMergeRequest', { repoPath: c.repoPath }, { url: c.prUrl });
    return ghCli.mergePullRequest({ url: c.prUrl, cwd: c.worktreePath || c.repoPath, gh: this.opts.ghPath });
  }

  // 落ちたチェックをやり直す（不安定なテスト）。テストで差し替えられるようにメソッドにしておく
  rerunChecks(c, checks) {
    const host = IssueRef.reviewHostOf(c.prUrl);
    if (host) return this.trackers.call(host, 'retryChecks', { repoPath: c.repoPath }, { url: c.prUrl, checks });
    return ghCli.rerunChecks({ checks, cwd: c.worktreePath || c.repoPath, gh: this.opts.ghPath });
  }

  // origin を gh の代わりに扱うコードのホスト（gitlab）。GitHub なら ''
  async codeHostOf(repoPath) {
    const url = await git.git(repoPath, ['remote', 'get-url', 'origin']).catch(() => '');
    return url ? this.trackers.codeHostOf(url.trim()) : '';
  }

  // カードのコードのホスト。MR を作ったあとは URL で、作る前はプロジェクトの設定で決める
  reviewHost(c) {
    return (c.prUrl ? IssueRef.reviewHostOf(c.prUrl) : this.store.repoSettings(c.repoPath).codeHost) || '';
  }

  // PR の文言を、カードのコードのホストに合わせる（GitLab なら MR）。template は tr() の結果
  prText(c, template, vars) {
    return I18n.forHost(template, this.reviewHost(c), vars);
  }

  // 一定の間隔で、作った PR がマージされたかを確かめる
  watchPullRequests(intervalMs = 60000) {
    this.unwatchPullRequests();
    this.checkPullRequests().catch(() => {});
    this.prTimer = setInterval(() => this.checkPullRequests().catch(() => {}), intervalMs);
    this.prTimer.unref?.();
  }

  unwatchPullRequests() {
    if (this.prTimer) clearInterval(this.prTimer);
    this.prTimer = null;
  }

  /**
   * PR を作ったタスクについて、GitHub で PR の状態を確かめる。マージされていれば完了にする
   * （worktree に PR に入っていない変更が残っているときは、消さずにレビュー中のまま残す）
   * @returns {Promise<number>} 完了にしたタスクの数
   */
  async checkPullRequests() {
    if (this.checkingPrs) return this.checkingPrs;
    const run = (async () => {
      let n = 0;
      const list = this.store.cards.filter((c) => c.prUrl && !c.prMergedAt && ['review', 'failed', 'done'].includes(c.status));
      for (const c of list) {
        if (this.shuttingDown) break;
        try {
          if (await this.checkPullRequest(c)) n++;
        } catch (err) {
          if (!this.store.card(c.id)) continue;
          if (c.prCheckError !== err.message) this.log(c, 'error',this.prText(c, tr('PR の状態を確かめられませんでした: {message}'), { message: err.message }));
          c.prCheckError = err.message;
          this.store.save();
        }
      }
      return n;
    })();
    this.checkingPrs = run;
    try {
      return await run;
    } finally {
      this.checkingPrs = null;
    }
  }

  async checkPullRequest(c) {
    const url = c.prUrl;
    const pr = await this.pullRequestState(c);
    // 確かめているあいだに、消された・別の PR に変わった・動き出したときは何もしない
    if (!this.store.card(c.id) || c.prUrl !== url || c.prMergedAt || !['review', 'failed', 'done'].includes(c.status)) return false;
    c.prCheckError = null;
    if (pr.state !== 'MERGED') {
      let changed = false;
      if (c.prState !== pr.state) {
        if (pr.state === 'CLOSED') this.log(c, 'system',this.prText(c, tr('PR はマージされずに閉じられました: {url}'), { url }));
        c.prState = pr.state;
        changed = true;
      }
      if (this.updatePrConflict(c, pr)) changed = true;
      if (this.updatePrChecks(c, pr)) changed = true;
      if (changed) this.changed(c);
      await this.handleCiFailure(c);
      await this.updatePrReview(c, pr);
      await this.handleReviewComments(c, pr);
      // 完了まで自動: CI が通った・CI がなければ、PR をマージする
      if (c.autopilot && this.store.card(c.id)) await this.autopilotOnPr(c, pr);
      return false;
    }

    const base = pr.baseRefName || c.prBase;
    c.prState = 'MERGED';
    c.prMergedAt = Date.parse(pr.mergedAt) || Date.now();
    if (base) {
      c.mergedInto = [...new Set([...(c.mergedInto || []), base])];
      c.lastMergeTarget = base;
    }
    this.log(c, 'system', base ? this.prText(c, tr('PR がマージされました（{base}）: {url}'), { base, url }) : this.prText(c, tr('PR がマージされました: {url}'), { url }));
    this.emit('hook', 'merged', c, { title: this.prText(c, tr('PR がマージされました: {title}'), { title: c.title }), message: url || '', target: base || '' });

    if (c.status !== 'done' && c.worktreePath) {
      if (this.merging?.has(c.id)) {
        this.changed(c);
        return false;
      }
      const keep = await this.unmergedWork(c, pr.headRefOid);
      if (!this.store.card(c.id) || !['review', 'failed'].includes(c.status)) return false;
      if (keep) {
        this.log(c, 'system',this.prText(c, tr('worktree に PR に入っていない変更（{keep}）があるので、タスクはレビュー中のまま残します。不要なら「破棄」、続きは追加指示か PR の作成で進められます'), { keep }));
        this.changed(c);
        return false;
      }
      const top = c.repoPath;
      const finalDiff = await git.diff(c.worktreePath, c.baseCommit).catch(() => '');
      // 片付けスクリプトのあいだに、次の見回りが同じタスクを片付けないようにする
      this.merging = this.merging || new Set();
      this.merging.add(c.id);
      try {
        await this.removeWorktreeOf(c, top);
      } finally {
        this.merging.delete(c.id);
      }
      if (!this.store.card(c.id)) return false;
      await git.deleteBranch(top, c.branch);
      c.finalDiff = truncate(finalDiff, 300000);
      c.worktreePath = null;
    }
    const wasDone = c.status === 'done';
    c.status = 'done';
    c.error = null;
    c.interrupted = null;
    c.mergedAt = c.prMergedAt;
    if (c.autopilot) this.autopilotMerged(c);
    if (!wasDone) this.completed(c);
    else this.notify(c, 'done', this.prText(c, tr('PR がマージされました: {title}'), { title: c.title }), url);
    await this.deleteTaskSessions(c);
    this.changed(c);
    return true;
  }

  /**
   * 開いている PR がマージ先とコンフリクトしていたら、カードに出して解消の導線を作る。
   * コンフリクトがなくなったら（GitHub 上で解消された・マージ先が戻ったなど）、まだ手をつけていなければ消す。
   * @returns {boolean} カードを変えたら true
   */
  updatePrConflict(c, pr) {
    const before = c.prMergeable || null;
    const now = pr.state === 'OPEN' ? pr.mergeable || null : null;
    // GitHub が計算中（UNKNOWN）のときは、前の状態のままにしておく
    if (now === 'UNKNOWN') return false;
    let changed = before !== now;
    c.prMergeable = now;
    const base = pr.baseRefName || c.prBase;
    const active = c.conflict && (c.conflict.manual || c.conflict.resolving);
    if (now === 'CONFLICTING' && before !== 'CONFLICTING') {
      // 新しくコンフリクトした。worktree があればアプリの中で解消できる
      if (c.worktreePath && ['review', 'failed'].includes(c.status) && base && !(c.conflict && !c.conflict.pr)) {
        if (!active) this.raisePrConflict(c, base);
        if (c.autopilot) this.autopilotStop(c, this.prText(c, tr('PR がマージ先とコンフリクトしています')));
        this.log(c, 'error',this.prText(c, tr('PR が {base} とコンフリクトしています。「エージェントに解消してもらう」か「自分で解消する」で直して、PR を更新してください: {prUrl}'), { base, prUrl: c.prUrl }));
        this.notify(c, 'conflict', this.prText(c, tr('PR がコンフリクトしています: {title}'), { title: c.title }), c.prUrl);
      } else if (!c.worktreePath) {
        this.log(c, 'error',this.prText(c, tr('PR が {v} とコンフリクトしています（worktree を片付けたので、GitHub 上で解消してください）: {prUrl}'), { v: base || tr('マージ先'), prUrl: c.prUrl }));
      }
      changed = true;
    } else if (now !== 'CONFLICTING' && c.conflict && c.conflict.pr && !active) {
      // もうコンフリクトしていない（PR が閉じられた・ほかで解消された）
      c.conflict = null;
      changed = true;
    }
    return changed;
  }

  /**
   * PR の CI の結果をカードに載せる。通ったら、自動修正の回数を数え直す
   * @returns {boolean} カードを変えたら true
   */
  updatePrChecks(c, pr) {
    const now = pr.state === 'OPEN' ? pr.checks || null : null;
    if (JSON.stringify(c.prChecks || null) === JSON.stringify(now)) return false;
    c.prChecks = now;
    this.recordCiTests(c);
    this.recordCiResults(c, now);
    const fr = c.flakyRetry;
    if (fr && now && now.sha === fr.sha && (now.pending > 0 || now.state === 'PENDING')) fr.seen = true;
    if (fr && now && now.state === 'SUCCESS') {
      if (now.sha === fr.sha) this.log(c, 'system', tr('やり直したら CI が通りました（不安定なテスト: {names}）', { names: fr.names.join(', ') }));
      c.flakyRetry = null;
    }
    if (now && now.state === 'SUCCESS' && c.ciFix) {
      if (c.ciFix.attempts > 0) {
        this.log(c, 'system', tr('CI が通りました: {url}', { url: c.prUrl }));
        this.notify(c, 'review', tr('CI が通りました: {title}', { title: c.title }), c.prUrl);
      }
      c.ciFix = null;
    }
    return true;
  }

  // CI の失敗を、コミットごとに1回だけ扱う。チェックがすべて終わってから、自動で直すか知らせるかを決める
  async handleCiFailure(c) {
    const ch = c.prChecks;
    if (!ch || ch.state !== 'FAILURE' || ch.pending > 0 || !ch.sha) return;
    if (c.ciFix && c.ciFix.sha === ch.sha) return;
    const fr = c.flakyRetry && c.flakyRetry.sha === ch.sha ? c.flakyRetry : null;
    // やり直しを頼んだが、まだ CI が動き出していない（前の失敗が見えている）
    if (fr && !fr.seen && !fr.error && Date.now() - fr.at < FLAKY_RETRY_WAIT_MS) return;
    const flaky = this.flakyOf(c, ch);
    // 落ちたのが不安定なテストだけなら、エージェントに直させる前に、そのコミットで1回だけやり直す
    if (!fr && flaky.length && flaky.length === ch.failed.length && (this.store.repoSettings(c.repoPath).ciAutoFix !== false || c.autopilot?.stage === 'ci')) {
      if (await this.retryFlakyChecks(c, ch, flaky)) return;
    }
    const blocked = await this.ciAutoFixBlock(c, ch);
    if (!this.store.card(c.id) || c.prChecks !== ch || (c.ciFix && c.ciFix.sha === ch.sha)) return;
    const names = ch.failed.map((x) => x.name).join(', ');
    if (fr && !fr.error) this.log(c, 'error', tr('やり直しても CI が落ちました（{names}）', { names }));
    if (flaky.length) this.log(c, 'system', tr('落ちたうち、{names} は不安定なテストです（このタスクと関係なく落ちたり通ったりしています）', { names: flaky.join(', ') }));
    c.ciFix = { sha: ch.sha, attempts: c.ciFix?.attempts || 0, running: false };
    if (!blocked) {
      this.log(c, 'error', tr('CI が失敗したので、自動で直します（{n}/{max} 回目）: {names}', { n: c.ciFix.attempts + 1, max: CI_FIX_MAX_ATTEMPTS, names }));
      this.startCiFix(c);
      return;
    }
    this.log(c, 'error', blocked === 'limit'
      ? tr('CI の自動修正を {max} 回試しましたが、まだ失敗しています（{names}）: {url}', { max: CI_FIX_MAX_ATTEMPTS, names, url: c.prUrl })
      : tr('CI が失敗しました（{names}）: {url}', { names, url: c.prUrl }));
    this.notify(c, 'failed', tr('CI が失敗しました: {title}', { title: c.title }), flaky.length ? tr('{names}（不安定なテスト: {flaky}）', { names, flaky: flaky.join(', ') }) : names);
    if (blocked === 'limit' && c.autopilot) this.autopilotStop(c, tr('CI の自動修正を {max} 回試しましたが、まだ失敗しています（{names}）', { max: CI_FIX_MAX_ATTEMPTS, names }));
    this.changed(c);
  }

  // 落ちたチェックのうち、不安定なものの名前
  flakyOf(c, ch) {
    return (ch?.failed || []).map((x) => x.name).filter((n) => this.store.isFlakyCheck(c.repoPath, n));
  }

  /**
   * CI の結果を、不安定なテストを見分けるために記録する（チェックがすべて終わったときだけ）。
   * 通ったほうは、このタスクで前に落ちたことのあるチェックだけを記録する（見分けるのに使うのはそれだけなので）
   */
  recordCiResults(c, ch) {
    if (!ch || !ch.sha || ch.pending > 0 || !['FAILURE', 'SUCCESS'].includes(ch.state) || !c.repoPath) return;
    const failed = ch.failed.map((x) => x.name);
    const before = this.store.checksFailedBefore(c.repoPath, c.id);
    // 通ったチェックの名前が分からない（GitLab）・すべて通ったときは、前に落ちて今は落ちていないものを通ったとみなす
    const ok = Array.isArray(ch.ok) && ch.state !== 'SUCCESS' ? before.filter((n) => ch.ok.includes(n)) : before.filter((n) => !failed.includes(n));
    const at = Date.now();
    for (const name of ok) this.store.recordCheck({ repo: c.repoPath, name, card: c.id, sha: ch.sha, ok: true, at, workAt: c.startedAt || 0, src: 'ci' });
    for (const name of failed) this.store.recordCheck({ repo: c.repoPath, name, card: c.id, sha: ch.sha, ok: false, at, src: 'ci' });
  }

  /**
   * マージキューなど、PR の CI 以外で動かしたテストの結果を記録する（不安定なテストを見分けるため）
   * @param {object} c カード
   * @param {{ name: string, ok: boolean, sha?: string, src?: 'queue'|'ci' }} r
   * @returns {{ flaky: boolean }} 記録したあと、そのテストが不安定か
   */
  recordTestResult(c, { name, ok, sha, src = 'queue' }) {
    if (c && c.repoPath && name) this.store.recordCheck({ repo: c.repoPath, name, card: c.id, sha: sha || '', ok: !!ok, at: Date.now(), workAt: c.startedAt || 0, src });
    return { flaky: !!(c && c.repoPath && name && this.store.isFlakyCheck(c.repoPath, name)) };
  }

  /**
   * マージキューなどで、落ちたテストが不安定なら、エージェントに直させる前に1回だけやり直す。
   * runTest は ok（通ったか）を返す。落ちた結果も、やり直した結果も記録する
   * @param {object} c カード
   * @param {{ name: string, sha?: string, src?: string, runTest: () => Promise<boolean> }} p
   * @returns {Promise<{ ok: boolean, retried: boolean, flaky: boolean }>}
   */
  async runTestWithFlakyRetry(c, { name, sha, src = 'queue', runTest }) {
    let ok = !!(await runTest());
    const first = this.recordTestResult(c, { name, ok, sha, src });
    if (ok || !first.flaky) return { ok, retried: false, flaky: first.flaky };
    this.log(c, 'system', tr('不安定なテスト（{names}）が落ちたので、エージェントに直させる前に、1回だけ自動でやり直します', { names: name }));
    ok = !!(await runTest());
    this.recordTestResult(c, { name, ok, sha, src });
    this.log(c, ok ? 'system' : 'error', ok ? tr('やり直したら通りました（不安定なテスト: {names}）', { names: name }) : tr('やり直しても落ちました（{names}）', { names: name }));
    return { ok, retried: true, flaky: true };
  }

  // 不安定なテストだけが落ちたときに、CI でやり直す。頼めたら true
  async retryFlakyChecks(c, ch, flaky) {
    c.flakyRetry = { sha: ch.sha, at: Date.now(), seen: false, names: flaky };
    this.log(c, 'system', tr('不安定なテスト（{names}）が落ちたので、エージェントに直させる前に、1回だけ自動でやり直します', { names: flaky.join(', ') }));
    this.changed(c);
    try {
      await this.rerunChecks(c, ch.failed);
    } catch (err) {
      if (c.flakyRetry) c.flakyRetry.error = err.message;
      this.log(c, 'error', tr('CI をやり直せませんでした: {msg}', { msg: err.message }));
      return false;
    }
    return true;
  }

  // 自動で直してはいけないときは、その理由（'limit' / 'off' / 'busy'）を返す
  async ciAutoFixBlock(c, ch) {
    // 完了まで自動で進めるタスクは、設定によらず CI の失敗を直してもらう
    if (this.store.repoSettings(c.repoPath).ciAutoFix === false && !(c.autopilot && c.autopilot.stage === 'ci')) return 'off';
    if ((c.ciFix?.attempts || 0) >= CI_FIX_MAX_ATTEMPTS) return 'limit';
    return (await this.prBusy(c, ch.sha)) ? 'busy' : null;
  }

  // PR を自動で直してはいけない状態か（動いている・コンフリクト・手元に PR に入っていない作業があるなど）
  async prBusy(c, sha) {
    if (!c.worktreePath || c.status !== 'review' || c.awaitingReply || c.conflict || c.prMergeable === 'CONFLICTING') return true;
    if (this.merging?.has(c.id) || c.relay?.waiting || c.subtasks?.phase === 'run') return true;
    try {
      // 手元に PR に入っていない作業があるときは、勝手に混ぜて push しない
      if (!sha || (await git.revParse(c.worktreePath, 'HEAD')) !== sha || (await git.isDirty(c.worktreePath))) return true;
    } catch {
      return true;
    }
    return false;
  }

  startCiFix(c) {
    const ch = c.prChecks;
    c.ciFix = { sha: ch.sha, attempts: (c.ciFix?.attempts || 0) + 1, running: true };
    const prompt = buildCiFixPrompt(c, ch, this.flakyOf(c, ch));
    this.log(c, 'user', prompt);
    this.enqueue(c, prompt);
  }

  // 「直してもらう」ボタン。自動修正を切っているとき・上限に達したときも、ここからは頼める
  fixCi(id) {
    const c = this.must(id);
    if (!c.prUrl || c.prState !== 'OPEN' || c.prChecks?.state !== 'FAILURE') throw new Error(tr('CI は失敗していません'));
    if (!c.worktreePath) throw new Error(this.prText(c, tr('worktree がないので、アプリの中では直せません。GitHub 上で直してください')));
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('実行中は直し始められません'));
    if (c.conflict) throw new Error(tr('コンフリクトを解消してから直してください'));
    if (this.merging?.has(id)) throw new Error(tr('処理中です'));
    this.assertNotInRelayJoin(c);
    this.startCiFix(c);
  }

  // CI を直す実行が終わったら、PR のブランチに push して、もう一度 CI を動かす
  async pushCiFix(c) {
    if (!c.worktreePath || !c.prUrl || this.merging?.has(c.id)) return;
    this.merging = this.merging || new Set();
    this.merging.add(c.id);
    try {
      if ((await git.revParse(c.worktreePath, 'HEAD')) === c.ciFix?.sha) {
        this.log(c, 'error', tr('CI を直す変更はありませんでした。内容を確かめてください: {url}', { url: c.prUrl }));
        this.notify(c, 'failed', tr('CI を自動で直せませんでした: {title}', { title: c.title }), c.lastText || c.prUrl);
        return;
      }
      await git.push(c.worktreePath, 'origin', c.branch, true);
      this.log(c, 'system', tr('CI の修正を push しました。結果を確かめます: {url}', { url: c.prUrl }));
      c.prChecks = null;
      c.prMergeable = null;
      this.changed(c);
    } catch (err) {
      this.log(c, 'error', tr('CI の修正を push できませんでした: {message}', { message: err.message }));
      this.notify(c, 'failed', tr('CI の修正を push できませんでした: {title}', { title: c.title }), err.message);
    } finally {
      this.merging.delete(c.id);
    }
  }

  // ---------- PR のレビューコメント ----------

  // テストで差し替えられるようにメソッドにしておく
  reviewComments(c) {
    const host = IssueRef.reviewHostOf(c.prUrl);
    if (host) return this.trackers.call(host, 'mergeRequestComments', { repoPath: c.repoPath }, { url: c.prUrl });
    return ghCli.pullRequestComments({ url: c.prUrl, cwd: c.worktreePath || c.repoPath, gh: this.opts.ghPath });
  }

  replyReviewComments(c, payload) {
    const host = IssueRef.reviewHostOf(c.prUrl);
    if (host) return this.trackers.call(host, 'replyMergeRequestComments', { repoPath: c.repoPath }, { url: c.prUrl, ...payload });
    return ghCli.replyPullRequestComments({ url: c.prUrl, cwd: c.worktreePath || c.repoPath, gh: this.opts.ghPath, ...payload });
  }

  /**
   * まだ扱っていないレビューコメントをカードに載せる。新しく付いたら知らせる
   * （worktree がない・PR が開いていないときは、直せないので読まない）
   */
  async updatePrReview(c, pr) {
    if (pr.state !== 'OPEN' || !c.worktreePath) {
      if (c.prReview) {
        c.prReview = null;
        this.changed(c);
      }
      return;
    }
    const url = c.prUrl;
    let items;
    try {
      items = (await this.reviewComments(c)).items || [];
    } catch (err) {
      // 読めなくても（gh が古い・トークンの権限が足りないなど）、PR の見張りは止めない
      if (this.store.card(c.id) && c.prUrl === url) c.prReviewError = err.message;
      return;
    }
    if (!this.store.card(c.id) || c.prUrl !== url || c.prMergedAt) return;
    c.prReviewError = null;
    const pending = ReviewComments.pendingOf(items, c.reviewHandled);
    const before = new Set((c.prReview?.items || []).map((i) => i.key));
    const fresh = pending.filter((i) => !before.has(i.key));
    const now = pending.length ? { items: pending } : null;
    if (JSON.stringify(c.prReview || null) === JSON.stringify(now)) return;
    c.prReview = now;
    if (fresh.length) {
      const who = [...new Set(fresh.map((i) => i.author))].join(', ');
      this.log(c, 'system', this.prText(c, tr('PR にレビューコメントが {n} 件付きました（{who}）: {url}'), { n: fresh.length, who, url }));
      this.notify(c, 'review', this.prText(c, tr('PR にレビューコメントが付きました: {title}'), { title: c.title }), who);
    }
    this.changed(c);
  }

  // 設定で自動にしているときだけ、レビューコメントを直してもらう
  async handleReviewComments(c, pr) {
    const rv = c.prReview;
    if (!rv || !rv.items.length || c.reviewFix?.running) return;
    if (this.store.repoSettings(c.repoPath).reviewAutoFix !== true) return;
    // コメントは続けて付くことが多いので、最後のコメントから少し待ってまとめて渡す
    const settle = this.opts.reviewSettleMs ?? REVIEW_SETTLE_MS;
    const newest = Math.max(0, ...rv.items.map((i) => Date.parse(i.at) || 0));
    if (Date.now() - newest < settle) return;
    if ((c.reviewFix?.attempts || 0) >= REVIEW_FIX_MAX_ATTEMPTS) {
      const sig = rv.items.map((i) => i.key).join(',');
      if (c.reviewFix.limitSig === sig) return;
      c.reviewFix.limitSig = sig;
      this.log(c, 'error', tr('レビューコメントの自動修正を続けて {max} 回行ったので、ここで止めます。「直してもらう」で頼むと数え直します: {url}', { max: REVIEW_FIX_MAX_ATTEMPTS, url: c.prUrl }));
      this.notify(c, 'review', this.prText(c, tr('PR のレビューコメントが残っています: {title}'), { title: c.title }), c.prUrl);
      this.changed(c);
      return;
    }
    if (await this.prBusy(c, pr.headRefOid)) return;
    if (!this.store.card(c.id) || c.prReview !== rv || c.reviewFix?.running) return;
    this.log(c, 'system', tr('レビューコメントが付いたので、自動で直します（{n}/{max} 回目）', { n: (c.reviewFix?.attempts || 0) + 1, max: REVIEW_FIX_MAX_ATTEMPTS }));
    await this.startReviewFix(c, true);
  }

  async startReviewFix(c, auto) {
    const items = c.prReview?.items || [];
    const sha = await git.revParse(c.worktreePath, 'HEAD');
    if (!this.store.card(c.id) || !items.length || !['review', 'failed'].includes(c.status)) return;
    c.reviewFix = {
      running: true,
      sha,
      // 自動のときだけ数える。手で頼んだら数え直す
      attempts: auto ? (c.reviewFix?.attempts || 0) + 1 : 0,
      items: items.map(({ key, kind, id, author, url }) => ({ key, kind, id, author, url })),
    };
    const prompt = ReviewComments.buildFixPrompt({ url: c.prUrl, noun: prNoun(c.prUrl) }, items);
    this.log(c, 'user', prompt);
    this.enqueue(c, prompt);
  }

  // 「直してもらう」ボタン。自動にしていないときも、ここから頼める
  async fixReviewComments(id) {
    const c = this.must(id);
    if (!c.prUrl || c.prState !== 'OPEN' || !c.prReview?.items?.length) throw new Error(tr('直していないレビューコメントはありません'));
    if (!c.worktreePath) throw new Error(this.prText(c, tr('worktree がないので、アプリの中では直せません。GitHub 上で直してください')));
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('実行中は直し始められません'));
    if (c.conflict) throw new Error(tr('コンフリクトを解消してから直してください'));
    if (this.merging?.has(id)) throw new Error(tr('処理中です'));
    this.assertNotInRelayJoin(c);
    await this.startReviewFix(c, false);
  }

  // 直したコメントは、次から取り込まない
  markReviewHandled(c, items) {
    const handled = { ...(c.reviewHandled || {}) };
    for (const i of items) handled[i.key] = true;
    c.reviewHandled = handled;
    const rest = (c.prReview?.items || []).filter((i) => !handled[i.key]);
    c.prReview = rest.length ? { items: rest } : null;
  }

  // レビューコメントを直す実行が終わったら、PR のブランチに push して、コメントに返信する
  async pushReviewFix(c) {
    const fix = c.reviewFix;
    if (!fix || !c.worktreePath || !c.prUrl || this.merging?.has(c.id)) return;
    this.merging = this.merging || new Set();
    this.merging.add(c.id);
    let pushed = null;
    try {
      const head = await git.revParse(c.worktreePath, 'HEAD');
      if (head === fix.sha) {
        this.markReviewHandled(c, fix.items);
        this.log(c, 'system', tr('レビューコメントを直す変更はありませんでした。エージェントの返事を確かめてください: {url}', { url: c.prUrl }));
        this.notify(c, 'review', tr('レビューコメントで直すところはありませんでした: {title}', { title: c.title }), c.lastText || c.prUrl);
        this.changed(c);
        return;
      }
      await git.push(c.worktreePath, 'origin', c.branch, true);
      this.markReviewHandled(c, fix.items);
      this.log(c, 'system', tr('レビューコメントの修正を push しました: {url}', { url: c.prUrl }));
      c.prChecks = null;
      c.prMergeable = null;
      this.changed(c);
      pushed = head;
    } catch (err) {
      this.log(c, 'error', tr('レビューコメントの修正を push できませんでした: {message}', { message: err.message }));
      this.notify(c, 'failed', tr('レビューコメントの修正を push できませんでした: {title}', { title: c.title }), err.message);
    } finally {
      this.merging.delete(c.id);
    }
    if (pushed) await this.replyAfterReviewFix(c, fix, pushed);
  }

  // 行コメントのスレッドには返信して解決し、ほかのコメントにはまとめて1回だけ返信する
  async replyAfterReviewFix(c, fix, sha) {
    const threads = fix.items.filter((i) => i.kind === 'thread').map((i) => ({ id: i.id, body: ReviewComments.threadReply(sha) }));
    const others = fix.items.filter((i) => i.kind !== 'thread');
    const comment = others.length ? ReviewComments.summaryReply(sha, others, c.lastText) : null;
    if (!threads.length && !comment) return;
    try {
      const r = await this.replyReviewComments(c, { threads, comment });
      if (!this.store.card(c.id)) return;
      if (threads.length) this.log(c, 'system', tr('レビューのスレッドに返信して、{resolved}/{total} 件を解決しました', { resolved: r.resolved, total: threads.length }));
      if (comment && r.commented) this.log(c, 'system', this.prText(c, tr('PR にレビューへの返信を書きました')));
      if (r.errors.length) this.log(c, 'error', tr('レビューへの返信で、うまくいかなかったものがあります: {message}', { message: r.errors[0] }));
    } catch (err) {
      if (this.store.card(c.id)) this.log(c, 'error', tr('レビューに返信できませんでした: {message}', { message: err.message }));
    }
  }

  raisePrConflict(c, base) {
    c.conflict = { target: base, files: [], pr: true, push: true, keep: true, at: Date.now() };
    c.conflictResolved = null;
  }

  // 閉じたコンフリクトの案内を、もう一度出す（PR がコンフリクトしているあいだだけ）
  reopenPrConflict(id) {
    const c = this.must(id);
    if (!c.prUrl || c.prState !== 'OPEN' || c.prMergeable !== 'CONFLICTING') throw new Error(this.prText(c, tr('PR はコンフリクトしていません')));
    if (!c.worktreePath) throw new Error(this.prText(c, tr('worktree がないので、アプリの中では解消できません。GitHub 上で解消してください')));
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('実行中は解消を始められません'));
    if (c.conflict) return c.conflict;
    this.raisePrConflict(c, c.prBase || c.baseBranch);
    this.changed(c);
    return c.conflict;
  }

  // worktree に、マージされた PR に入っていない作業が残っていれば、その説明を返す（なければ null）
  async unmergedWork(c, headRefOid) {
    const wt = c.worktreePath;
    if (!fs.existsSync(wt)) return null;
    try {
      if (await git.mergeInProgress(wt)) return tr('コンフリクトの解消中');
      if (await git.isDirty(wt, { untracked: true })) return tr('未コミットの変更');
      if (!headRefOid) return this.prText(c, tr('PR の最後のコミットが分からない'));
      const ahead = await git.countCommits(c.repoPath, `${headRefOid}..${c.branch}`);
      return ahead > 0 ? this.prText(c, tr('PR にないコミット {n} 件'), { n: ahead }) : null;
    } catch {
      // PR の最後のコミットが手元にないなど。消してよいか分からないので残す
      return this.prText(c, tr('PR と手元のブランチを比べられない'));
    }
  }

  // origin の target を取ってきて、ローカルの target を早送りでそろえる。origin に target があれば true
  async syncWithOrigin(c, top, target) {
    const remote = 'origin';
    if (!(await git.hasRemote(top, remote))) throw new Error(tr('このリポジトリには origin がありません。push せずにマージするか、origin を設定してください'));
    let has;
    try {
      has = await git.fetchBranch(top, remote, target);
    } catch (err) {
      throw new Error(this.prText(c, tr('origin の最新を取ってこられませんでした（ネットワークや GitHub のログインを確認してください）。\n{message}'), { message: err.message }));
    }
    if (!has) return false;
    const behind = await git.countCommits(top, `${target}..${remote}/${target}`);
    const localAhead = await git.countCommits(top, `${remote}/${target}..${target}`);
    if (behind > 0 && localAhead > 0) {
      throw new Error(tr('ローカルの {target} と origin/{target2} が別々に進んでいます。先にターミナルで {target3} を origin/{target4} とそろえてから（git pull など）、もう一度マージしてください', { target, target2: target, target3: target, target4: target }));
    }
    if (behind > 0) {
      const dir = await git.worktreeForBranch(top, target);
      if (dir && (await git.isDirty(dir))) throw new Error(tr('{target} をチェックアウトしている {dir} に未コミットの変更があるため、origin の最新を取り込めません', { target, dir }));
      await git.fastForward(top, target, `${remote}/${target}`, dir);
      this.log(c, 'system',tr('origin/{target} の新しいコミット {behind} 件をローカルの {target2} に取り込みました', { target, behind, target2: target }));
    }
    return true;
  }

  // ---------- ベースブランチへの追いつき ----------

  // 一定の間隔で、レビュー待ちのタスクがベースブランチから何コミット遅れているか・取り込むとコンフリクトしそうかを確かめる
  watchBaseSync(intervalMs = 60000) {
    this.unwatchBaseSync();
    this.checkBaseSync().catch(() => {});
    this.baseSyncTimer = setInterval(() => this.checkBaseSync().catch(() => {}), intervalMs);
    this.baseSyncTimer.unref?.();
  }

  unwatchBaseSync() {
    if (this.baseSyncTimer) clearInterval(this.baseSyncTimer);
    this.baseSyncTimer = null;
  }

  // 追いつきの見込みを出すタスク（レビュー待ちで worktree があるもの。サブタスク・合流待ちは親が取り込むので除く）
  baseSyncTarget(c) {
    return !!c && !isChat(c) && !isNoGit(c) && !c.readOnly && ['review', 'failed'].includes(c.status) && !!c.worktreePath && !!c.branch && !!c.baseBranch && !this.subtaskParentOf(c) && !(c.relay && c.relay.waiting);
  }

  /**
   * レビュー待ちのタスクごとに、ベースブランチから何コミット遅れているかと、取り込むとコンフリクトしそうかを c.baseSync に入れる
   * （ベースブランチとタスクのブランチの先頭が変わっていなければ、git merge-tree の見込みは前のものを使う）
   */
  async checkBaseSync() {
    if (this.checkingBaseSync) return this.checkingBaseSync;
    const run = (async () => {
      for (const c of [...this.store.cards]) {
        if (this.shuttingDown) break;
        try {
          await this.refreshBaseSync(c);
        } catch {
          /* git が動かないなど。次の回にまた確かめる */
        }
        try {
          await this.refreshRisk(c);
        } catch {
          /* 同上 */
        }
      }
    })();
    this.checkingBaseSync = run;
    try {
      await run;
    } finally {
      this.checkingBaseSync = null;
    }
  }

  async refreshBaseSync(c) {
    if (!this.store.card(c.id)) return;
    if (!this.baseSyncTarget(c) || !fs.existsSync(c.worktreePath)) {
      if (c.baseSync && c.status !== 'running' && c.status !== 'queued') {
        c.baseSync = null;
        this.changed(c);
      }
      return;
    }
    const base = c.baseBranch;
    const repo = c.repoPath;
    const [baseSha, headSha] = await Promise.all([git.revParse(repo, base).catch(() => null), git.revParse(repo, c.branch).catch(() => null)]);
    if (!baseSha || !headSha) return;
    const prev = c.baseSync;
    const key = `${headSha}:${baseSha}`;
    if (prev && prev.key === key && prev.base === base) return;
    const behind = await git.countCommits(repo, `${headSha}..${baseSha}`);
    let next;
    if (!behind) next = null;
    else {
      const p = await git.predictMerge(repo, headSha, baseSha);
      next = { base, behind, conflict: p ? p.conflict : null, files: p ? p.files.slice(0, 20) : [], key, at: Date.now() };
    }
    if (!this.store.card(c.id)) return;
    if (JSON.stringify(prev ? { ...prev, at: 0 } : null) === JSON.stringify(next ? { ...next, at: 0 } : null)) return;
    c.baseSync = next;
    this.changed(c);
  }

  // ---------- 差分の「危ないところ」 ----------

  // 危ないところを見つけるタスク（レビュー待ちで worktree があるもの）
  riskTarget(c) {
    return !!c && !isChat(c) && !isNoGit(c) && !c.readOnly && ['review', 'failed'].includes(c.status) && !!c.worktreePath && !!c.baseCommit;
  }

  // changed() から呼ぶ。続けて変わっても1回にまとめる
  queueRisk(c) {
    this.riskTimers = this.riskTimers || new Map();
    if (this.shuttingDown || this.riskTimers.has(c.id)) return;
    const t = setTimeout(() => {
      this.riskTimers.delete(c.id);
      const cur = this.store.card(c.id);
      if (cur && !this.shuttingDown) this.refreshRisk(cur).catch(() => {});
    }, 300);
    t.unref?.();
    this.riskTimers.set(c.id, t);
  }

  /**
   * レビュー待ちの差分から、注意して見るべきところ（認証・お金・データの削除・マイグレーション・設定ファイル・公開 API など）を c.risk に入れる
   * （差分が前と同じなら、前の結果を使う）。c.risk: { level, reasons, files, lines, key, at }（renderer/diff-risk.js）
   */
  async refreshRisk(c) {
    if (!this.store.card(c.id)) return;
    if (!this.riskTarget(c) || !fs.existsSync(c.worktreePath)) {
      if (c.risk) {
        c.risk = null;
        this.changed(c);
      }
      return;
    }
    const text = await git.diff(c.worktreePath, c.baseCommit);
    const key = crypto.createHash('sha1').update(text).digest('hex');
    if (c.risk && c.risk.key === key) return;
    const r = DiffRisk.analyze(DiffParse.parseDiff(text));
    if (!this.store.card(c.id) || !this.riskTarget(c)) return;
    c.risk = { ...r, key, at: Date.now() };
    this.changed(c);
  }

  /**
   * ベースブランチの新しいコミットを、タスクのブランチに取り込む（ボタン1つで）。
   * merge: ベースブランチをマージする。コンフリクトしたら、今のコンフリクトの解消の仕組みでエージェントに直してもらう
   * rebase: ベースブランチの上に積み直す。コンフリクトで止まったら、エージェントに解消して rebase を最後まで進めてもらう
   * @param {'merge'|'rebase'} mode
   */
  async catchUpBase(id, mode = 'merge') {
    const c = this.must(id);
    this.assertNotRewinding(c);
    if (isChat(c) || isNoGit(c)) throw new Error(tr('このタスクにはベースブランチがありません'));
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('レビュー中のタスクだけ追いつけます'));
    if (!c.worktreePath || !fs.existsSync(c.worktreePath)) throw new Error(tr('worktree がありません'));
    if (c.conflict) throw new Error(tr('コンフリクトを解消してから追いついてください'));
    if (c.mergeQueue && c.mergeQueue.state === 'running') throw new Error(tr('マージキューで処理しているところです。終わるのを待つか、キューから外してください'));
    if (this.merging?.has(id)) throw new Error(tr('マージ中です'));
    if (mode !== 'merge' && mode !== 'rebase') throw new Error(tr('追いつき方は merge か rebase を選んでください'));
    const wt = c.worktreePath;
    const base = c.baseBranch;
    if (!base) throw new Error(tr('このタスクにはベースブランチがありません'));
    git.assertSafeRef(base, tr('ベースブランチ名'));
    const op = await git.operationInProgress(wt);
    if (op) throw new Error(tr('worktree で {op} が途中です。終わらせるか中止してから、もう一度試してください', { op }));
    if (mode === 'rebase' && c.prUrl && c.prState === 'OPEN') throw new Error(this.prText(c, tr('PR を出したブランチは rebase すると強制 push が必要になるので、merge で追いついてください')));
    const behind = await git.countCommits(c.repoPath, `${c.branch}..${base}`);
    if (!behind) {
      await this.refreshBaseSync(c);
      return { upToDate: true };
    }
    await this.holdHumanEdits(c);
    await git.commitAll(wt, this.commitMessageFor(c));
    if (mode === 'merge') {
      c.conflict = { target: base, files: [], catchUp: true, at: Date.now() };
      c.conflictResolved = null;
      this.log(c, 'system', tr('{base} の新しいコミット {n} 件を merge で取り込みます', { base, n: behind }));
      return this.resolveConflict(id, 'agent');
    }
    this.log(c, 'system', tr('{base} の新しいコミット {n} 件の上に rebase します', { base, n: behind }));
    const files = await git.startRebase(wt, base);
    if (!files.length) {
      this.log(c, 'system', tr('{base} の上に rebase しました', { base }));
      await this.afterCatchUp(c);
      return { resolved: true };
    }
    c.conflict = { target: base, files, catchUp: true, rebase: true, at: Date.now() };
    c.conflictResolved = null;
    this.log(c, 'error', tr('rebase の途中で {base} とコンフリクトしました: {v}', { base, v: files.join(', ') }));
    return this.resolveConflict(id, 'agent');
  }

  // 追いつけたあと: 見込みを確かめ直す
  async afterCatchUp(c) {
    await this.markWorktree(c);
    c.baseSync = null;
    this.changed(c);
    await this.refreshBaseSync(c).catch(() => {});
    if (c.prUrl && c.prState === 'OPEN') this.log(c, 'system', this.prText(c, tr('PR を更新（push）すると、GitHub にも反映されます')));
  }

  rebasePrompt(c, files) {
    const target = c.conflict.target;
    return [
      `このブランチを \`${target}\` の上に rebase しようとしたところ、コンフリクトで止まりました（git rebase は途中の状態です）。`,
      '',
      'いまコンフリクトしているファイル:',
      ...files.map((f) => `- ${f}`),
      '',
      'それぞれのファイルの <<<<<<< / ======= / >>>>>>> を、両方の変更の意図を保つように解消し、`git add` してから `GIT_EDITOR=true git rebase --continue` で進めてください。',
      '次のコミットでもコンフリクトしたら、同じように解消して、rebase が最後まで終わるまで続けてください（`git rebase --abort` はしないでください）。テストがあれば実行して確かめてください。',
      '最後に、どう解消したかを短くまとめてください。',
    ].join('\n');
  }

  // ---------- コンフリクトの解消 ----------

  /**
   * マージ先のブランチをタスクの worktree に取り込み、コンフリクトを解消する
   * @param {'agent'|'manual'} mode  agent: エージェントに解消してもらう / manual: 自分でエディタで直す
   */
  async resolveConflict(id, mode) {
    const c = this.must(id);
    if (isChat(c)) throw new Error(tr('会話にはコンフリクトはありません'));
    if (!c.conflict) throw new Error(tr('コンフリクトはありません'));
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('実行中は解消を始められません'));
    const wt = c.worktreePath;
    const target = c.conflict.target;
    if (c.conflict.rebase) return this.resolveRebaseConflict(c, mode);
    const files = await this.beginConflictMerge(c);
    if (!files) return { resolved: true };
    c.conflict = { ...c.conflict, files, manual: mode === 'manual', resolving: mode === 'agent', inChild: undefined, unresolved: undefined };
    if (mode === 'manual') {
      this.log(c, 'system',tr('自分で解消するモード: {wt} の {v} を直してから「解消した」を押してください', { wt, v: files.join(', ') }));
      this.changed(c);
      return { manual: true, path: wt };
    }
    const prompt = [
      `ブランチ \`${c.conflict.pr ? `origin/${target}` : target}\` をこのブランチに取り込もうとしたところ、コンフリクトが起きました（git merge は途中の状態です）。`,
      '',
      'コンフリクトしているファイル:',
      ...files.map((f) => `- ${f}`),
      '',
      'それぞれのファイルの <<<<<<< / ======= / >>>>>>> を、両方の変更の意図を保つように解消してください。',
      `解消したら \`git add\` してから \`git commit --no-edit\` でマージを完了してください。テストがあれば実行して確かめてください。`,
      '最後に、どう解消したかを短くまとめてください。',
    ].join('\n');
    this.log(c, 'user', prompt);
    this.enqueue(c, prompt);
    return { agent: true };
  }

  // rebase で追いつく途中のコンフリクト: rebase が止まっていなければ、もう一度始める
  async resolveRebaseConflict(c, mode) {
    const wt = c.worktreePath;
    let files;
    if (await git.rebaseInProgress(wt)) {
      files = await git.conflictFiles(wt);
      if (!files.length) files = c.conflict.files || [];
    } else {
      await git.commitAll(wt, this.commitMessageFor(c));
      files = await git.startRebase(wt, c.conflict.target);
      if (!files.length) {
        this.markResolved(c, tr('コンフリクトなしで rebase できました'));
        return { resolved: true };
      }
    }
    c.conflict = { ...c.conflict, files, manual: mode === 'manual', resolving: mode === 'agent', inChild: undefined, unresolved: undefined };
    if (mode === 'manual') {
      this.log(c, 'system', tr('自分で解消するモード: {wt} で {v} を直して git rebase --continue で最後まで進めてから「解消した」を押してください', { wt, v: files.join(', ') }));
      this.changed(c);
      return { manual: true, path: wt };
    }
    const prompt = this.rebasePrompt(c, files);
    this.log(c, 'user', prompt);
    this.enqueue(c, prompt);
    return { agent: true };
  }

  /**
   * マージ先のブランチを worktree に取り込み始める（もう取り込みの途中なら、そのまま）。
   * コンフリクトしているファイルを返す。コンフリクトなしで取り込めたときは、解消済みにして null を返す
   */
  async beginConflictMerge(c) {
    const wt = c.worktreePath;
    const target = c.conflict.target;
    let files;
    if (await git.mergeInProgress(wt)) {
      files = await git.conflictFiles(wt);
    } else {
      await this.holdHumanEdits(c);
      await git.commitAll(wt, this.commitMessageFor(c));
      let ref = target;
      if (c.conflict.pr) {
        // PR のコンフリクトは、GitHub 上のマージ先（origin/<base>）と起きているので、それを取り込む
        let has;
        try {
          has = await git.fetchBranch(c.repoPath, 'origin', target);
        } catch (err) {
          throw new Error(this.prText(c, tr('origin の最新を取ってこられませんでした（ネットワークや GitHub のログインを確認してください）。\n{message}'), { message: err.message }));
        }
        if (!has) throw new Error(tr('origin に {target} が見つかりません', { target }));
        ref = `origin/${target}`;
      } else if (c.conflict.push) await this.syncWithOrigin(c, c.repoPath, target);
      files = await git.startMerge(wt, ref);
      this.log(c, 'system',tr('{ref} をタスクのブランチに取り込み始めました', { ref }));
      if (!files.length) {
        await git.finishMerge(wt);
        this.markResolved(c, tr('コンフリクトなしで取り込めました'));
        return null;
      }
    }
    return files;
  }

  /**
   * サブタスク・合流のマージでコンフリクトしているときに、下の欄から文章で送った指示。
   * 取り込みの途中の状態にしてから、指示に「コンフリクトの解消」の説明を添えてエージェントに渡す。
   * 終わったら afterConflictRun で解消できたかを確かめ、できていればサブタスク・Pipelineの続きへ進む
   */
  async sendConflictFollow(c, message, skill, files) {
    if (c.conflict.inChild) throw new Error(tr('サブタスクの側でコンフリクトを解消しています。親のタスクで解消するときは、先に「マージをやり直す」を押してください'));
    const merging = await this.beginConflictMerge(c);
    const parsed = attachments.parseAttachments(files);
    const atts = attachments.saveAttachments(this.attachRoot, c.id, parsed);
    this.log(c, 'user', message, userLogExtra(cleanSkill(skill), atts, parsed));
    if (!merging) {
      this.log(c, 'system', tr('コンフリクトなしで取り込めたので、この指示はエージェントに送りませんでした'));
      return { resolved: true };
    }
    c.conflict = { ...c.conflict, files: merging, manual: false, resolving: true, inChild: undefined, unresolved: undefined };
    const note = [
      '',
      '---',
      `補足: ブランチ \`${c.conflict.target}\` をこのブランチに取り込もうとしたところコンフリクトが起き、git merge は途中の状態です。`,
      '',
      'コンフリクトしているファイル:',
      ...merging.map((f) => `- ${f}`),
      '',
      '上の指示に沿って <<<<<<< / ======= / >>>>>>> を解消し、`git add` してから `git commit --no-edit` でマージを完了してください。終わったら、どう解消したかを短くまとめてください。',
    ].join('\n');
    const body = this.withAttachments(c, `${message}${note}`, atts);
    this.enqueue(c, this.skillPrompt(c, cleanSkill(skill), body), atts);
    return { agent: true };
  }

  // サブタスクのマージでのコンフリクト: そのサブタスクのカード
  conflictSubtaskOf(p) {
    if (!p || !p.conflict || !p.conflict.subtask || !p.subtasks) return null;
    const k = this.store.card(p.conflict.subtask);
    const item = p.subtasks.items.find((x) => x.cardId === p.conflict.subtask);
    return k && item ? { k, item } : null;
  }

  /**
   * サブタスクのマージでのコンフリクト: 親の取り込みを中止して、そのサブタスクのマージをやり直す
   * （サブタスクの側で直したあと。またコンフリクトしたら、今までと同じく親のエージェントに解消してもらう）
   */
  async retrySubtaskMerge(id) {
    const p = this.must(id);
    if (!p.conflict || !p.conflict.subtask) throw new Error(tr('サブタスクのマージでのコンフリクトはありません'));
    if (p.status === 'running' || p.status === 'queued') throw new Error(tr('実行中はやり直せません'));
    const sub = this.conflictSubtaskOf(p);
    if (p.worktreePath && (await git.mergeInProgress(p.worktreePath))) await git.abortMerge(p.worktreePath);
    p.conflict = null;
    p.conflictResolved = null;
    p.error = null;
    this.log(p, 'system', sub ? tr('サブタスク「{title}」のマージをやり直します', { title: sub.item.title }) : tr('サブタスクのマージをやり直します'));
    this.changed(p);
    await this.advanceSubtasks(p.id);
    return { retried: true };
  }

  /**
   * サブタスクのマージでのコンフリクトを、サブタスクの側で解消してもらう:
   * 親のブランチをサブタスクのブランチに取り込んで直してもらい、終わったら親へのマージをやり直す
   */
  async resolveSubtaskConflictInChild(id) {
    const p = this.must(id);
    const sub = this.conflictSubtaskOf(p);
    if (!sub) throw new Error(tr('サブタスクのマージでのコンフリクトはありません'));
    const { k, item } = sub;
    if (p.status === 'running' || p.status === 'queued') throw new Error(tr('親のタスクがコンフリクトを解消しているあいだは頼めません'));
    if (!['review', 'failed'].includes(k.status)) throw new Error(tr('サブタスクが動いているあいだは頼めません'));
    // 親の取り込みの途中の状態は、サブタスクの側で直したあとにやり直すので、いったん中止しておく
    if (p.worktreePath && (await git.mergeInProgress(p.worktreePath))) await git.abortMerge(p.worktreePath);
    const files = p.conflict.files || [];
    p.conflict = { ...p.conflict, inChild: true, manual: false, resolving: false, unresolved: undefined };
    this.log(p, 'system', tr('サブタスク「{title}」の側で、コンフリクトを解消してもらいます。終わったら、このブランチへのマージをやり直します', { title: item.title }));
    this.changed(p);
    const prompt = [
      `このサブタスクのブランチを、親のタスクのブランチ \`${p.branch}\` にマージしようとしたところ、ほかのサブタスクの変更とぶつかってコンフリクトしました。`,
      ...(files.length ? ['', 'ぶつかったファイル:', ...files.map((f) => `- ${f}`)] : []),
      '',
      `\`git merge ${p.branch}\` で親のブランチをこのブランチに取り込み、<<<<<<< / ======= / >>>>>>> を両方の変更の意図を保つように解消してから、\`git add\` して \`git commit --no-edit\` でマージを完了してください。テストがあれば実行して確かめてください。`,
      '最後に、どう解消したかを短くまとめてください。終わると、親のブランチへのマージを自動でやり直します。',
    ].join('\n');
    this.send(k.id, prompt);
    return { child: k.id };
  }

  // サブタスクの作業が終わったとき: 親へのマージでコンフリクトしていたサブタスクを（文章の指示などで）直したなら、マージをやり直す
  async retryAfterSubtaskFix(p, k) {
    if (!p || !p.conflict || p.conflict.subtask !== k.id) return false;
    if (p.status === 'running' || p.status === 'queued' || p.conflict.resolving) return false;
    if (!this.subtaskReady(k, { manual: !!(k.subtaskOf && k.subtaskOf.approved) })) return false;
    const head = await git.revParse(p.repoPath, k.branch).catch(() => null);
    if (!p.conflict.inChild && head && head === p.conflict.head) return false; // サブタスクのブランチは変わっていない
    // 親で自分で解消している途中なら、その作業を消さないように、やり直しはボタンに任せる
    if (!p.conflict.inChild && p.conflict.manual && (await git.mergeInProgress(p.worktreePath))) {
      this.log(p, 'system', tr('サブタスク「{title}」が更新されました。サブタスクの側で解消したなら、「マージをやり直す」を押してください', { title: k.title }));
      this.changed(p);
      return false;
    }
    await this.retrySubtaskMerge(p.id);
    return true;
  }

  // 自分で直したあと「解消した」
  async completeConflict(id) {
    const c = this.must(id);
    if (!c.conflict) throw new Error(tr('コンフリクトはありません'));
    const wt = c.worktreePath;
    if (c.conflict.rebase) {
      if (await git.rebaseInProgress(wt)) throw new Error(tr('rebase がまだ途中です。コンフリクトを直して git add し、git rebase --continue で最後まで進めてから押してください'));
      this.markResolved(c, tr('rebase のコンフリクトを解消しました'));
      return;
    }
    if (!(await git.mergeInProgress(wt))) {
      const marked = await git.filesWithMarkers(wt, c.conflict.files);
      if (marked.length) throw new Error(tr('まだコンフリクトの印（<<<<<<< など）が残っています: {v}', { v: marked.join(', ') }));
      this.markResolved(c, tr('コンフリクトを解消しました'));
      return;
    }
    // git add 済みでも、印が残っていればまだ
    const marked = await git.filesWithMarkers(wt, c.conflict.files);
    if (marked.length) throw new Error(tr('まだコンフリクトの印（<<<<<<< など）が残っています: {v}', { v: marked.join(', ') }));
    await git.finishMerge(wt);
    this.markResolved(c, tr('コンフリクトを解消して、取り込みを完了しました'));
  }

  async abortConflict(id) {
    const c = this.must(id);
    if (c.worktreePath && (await git.mergeInProgress(c.worktreePath))) await git.abortMerge(c.worktreePath);
    if (c.worktreePath && (await git.rebaseInProgress(c.worktreePath))) await git.abortRebase(c.worktreePath);
    if (c.conflict) c.conflict = { ...c.conflict, manual: false, resolving: false, unresolved: undefined };
    await this.markWorktree(c);
    this.log(c, 'system',tr('取り込みを中止しました'));
    this.changed(c);
  }

  dismissConflict(id) {
    const c = this.must(id);
    c.conflict = null;
    c.conflictResolved = null;
    this.changed(c);
  }

  markResolved(c, msg) {
    // 取り込んだ変更は人の直しではないので、ここからを新しい基準にする
    this.markWorktree(c);
    // サブタスクのマージでのコンフリクト: そのサブタスクはマージできたので、残りのサブタスクへ進む
    if (c.conflict.subtask && c.subtasks) {
      const kid = this.store.card(c.conflict.subtask);
      const item = c.subtasks.items.find((x) => x.cardId === c.conflict.subtask);
      c.conflict = null;
      c.conflictResolved = null;
      c.error = null;
      this.log(c, 'system',tr('{msg}。サブタスクの続きへ進みます', { msg }));
      if (item) this.settleSubtaskMerge(c, item, kid);
      this.changed(c);
      setImmediate(() => this.advanceSubtasks(c.id));
      return;
    }
    // Pipelineの合流でのコンフリクト: その枝はマージできたので、残りの枝のマージと次の工程へ進む
    if (c.conflict.join && c.relay && c.relay.waiting) {
      const w = c.relay.waiting;
      if (!w.merged.includes(c.conflict.join)) w.merged.push(c.conflict.join);
      c.conflict = null;
      c.conflictResolved = null;
      c.error = null;
      this.log(c, 'system',tr('{msg}。合流の続き（残りの枝のマージと次の工程）へ進みます', { msg }));
      this.changed(c);
      setImmediate(() => this.tryJoin(c.id)); // エージェントが解消したときは、動き終わってから（tryJoin は動いている間は何もしない）
      return;
    }
    // ベースブランチへの追いつき: 取り込めたら、それで終わり（マージやり直しの案内は出さない）
    if (c.conflict.catchUp) {
      const target = c.conflict.target;
      c.conflict = null;
      c.conflictResolved = null;
      c.error = null;
      this.log(c, 'system', tr('{msg}。{target} に追いつきました', { msg, target }));
      setImmediate(() => this.afterCatchUp(c).catch(() => {}));
      this.changed(c);
      return;
    }
    const pr = !!c.conflict.pr;
    c.conflictResolved = { target: c.conflict.target, push: c.conflict.push, keep: c.conflict.keep, ...(pr ? { pr: true } : {}) };
    c.conflict = null;
    this.log(c, 'system', pr ? this.prText(c, tr('{msg}。PR を更新（push）すると、GitHub 上のコンフリクトも解消されます'), { msg }) : tr('{msg}。もう一度マージすると、コンフリクトなしでマージできます', { msg }));
    this.changed(c);
  }

  // エージェントの作業が終わったとき: コンフリクトの解消中なら、ちゃんと解消できたかを確かめる
  async afterConflictRun(c) {
    const wt = c.worktreePath;
    if (!c.conflict || !c.conflict.resolving) {
      // 取り込みの途中（自分で解消中）なら、印の残ったファイルをコミットしない
      return !(await git.mergeInProgress(wt)) && !(await git.rebaseInProgress(wt));
    }
    if (c.conflict.rebase) {
      if (await git.rebaseInProgress(wt)) {
        const left = await git.conflictFiles(wt);
        const files = left.length ? left : c.conflict.files || [];
        c.conflict = { ...c.conflict, resolving: false, manual: true, files, unresolved: files };
        this.log(c, 'error', tr('rebase がまだ終わっていません: {v}。もう一度 {agentShort} に頼むか、自分で直してください', { v: files.join(', '), agentShort: agentShort(agentOf(c)) }));
        return false;
      }
      this.markResolved(c, tr('{who} が rebase のコンフリクトを解消しました', { who: agentShort(agentOf(c)) }));
      return true;
    }
    const inProgress = await git.mergeInProgress(wt);
    const marked = await git.filesWithMarkers(wt, c.conflict.files);
    const unmerged = inProgress ? await git.conflictFiles(wt) : [];
    const left = [...new Set([...marked, ...unmerged])];
    if (left.length) {
      c.conflict = { ...c.conflict, resolving: false, manual: inProgress, unresolved: left };
      this.log(c, 'error',tr('コンフリクトがまだ残っています: {v}。もう一度 {agentShort} に頼むか、自分で直してください', { v: left.join(', '), agentShort: agentShort(agentOf(c)) }));
      return false;
    }
    if (inProgress) await git.finishMerge(wt);
    this.markResolved(c, tr('{who} がコンフリクトを解消しました', { who: agentShort(agentOf(c)) }));
    return true;
  }

  /**
   * git で管理していないフォルダのタスクを「完了」にする（マージや PR の代わり。フォルダの中身はそのまま）
   */
  complete(id) {
    const c = this.must(id);
    if (!isNoGit(c)) return this.completeWithoutMerge(c);
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('レビュー中のタスクだけ完了にできます'));
    c.status = 'done';
    c.error = null;
    c.interrupted = null;
    c.awaitingReply = false;
    c.completedAt = Date.now();
    this.log(c, 'system',tr('タスクを完了にしました'));
    this.completed(c);
    this.changed(c);
    this.checkCompetitionDone(c);
  }

  /**
   * git のリポジトリのタスクを、マージや PR を作らずに「完了」にする。
   * ベースからの差分（コミット済み・未コミット・未追跡）がなければ、worktree とブランチを片付けて完了にする。
   * 差分があれば、マージはせずに worktree とブランチを残して完了にする（「レビュー」の列へ戻せば続けられる）
   * @returns {Promise<{cleaned: boolean}>}
   */
  async completeWithoutMerge(c) {
    this.assertNotRewinding(c);
    if (isChat(c)) throw new Error(tr('会話は完了にできません'));
    const check = () => {
      if (!['review', 'failed'].includes(c.status)) throw new Error(tr('レビュー中のタスクだけ完了にできます'));
      if (c.afterDone) throw new Error(tr('完了したタスクについて話しているあいだは動かせません'));
      if (this.subtaskParentOf(c)) throw new Error(tr('サブタスクの状態は、親のタスクの「サブタスク」タブで変えてください'));
      if (c.subtasks && (c.subtasks.phase === 'run' || c.subtasks.phase === 'plan')) throw new Error(tr('サブタスクが残っています。サブタスクタブでサブタスクをすべて完了にしてから動かしてください'));
      if (c.conflict) throw new Error(tr('コンフリクトを解消するか、取り込みを中止してから完了にしてください'));
      if (c.relay && c.relay.waiting) throw new Error(tr('Pipelineの並列の枝が終わるのを待っています'));
      if (this.merging?.has(c.id)) throw new Error(tr('マージ中です'));
    };
    check();
    const wt = c.worktreePath && fs.existsSync(c.worktreePath) ? c.worktreePath : null;
    let changed = false;
    if (wt) {
      // 差分が取れないとき（ベースのコミットが無いなど）は、変更があるものとして worktree を残す
      const d = c.baseCommit ? await git.diff(wt, c.baseCommit).catch(() => null) : null;
      changed = d === null || d.trim().length > 0;
    }
    check(); // 差分を見ているあいだに、追加の指示などで状態が変わっていないか
    const cleaned = !!wt && !changed;
    if (cleaned) {
      await this.removeWorktreeOf(c, c.repoPath);
      await git.deleteBranch(c.repoPath, c.branch);
      c.worktreePath = null;
      c.finalDiff = '';
    }
    c.status = 'done';
    c.manualDone = true;
    c.error = null;
    c.interrupted = null;
    c.awaitingReply = false;
    c.subtaskProposal = null;
    c.completedAt = Date.now();
    this.log(
      c,
      'system',
      cleaned
        ? tr('変更がなかったので、worktree とブランチ {branch} を片付けて完了にしました', { branch: c.branch })
        : wt
          ? tr('完了にしました（マージはしていません。worktree とブランチ {branch} は残しています。続けるときは「レビュー」の列へ戻します）', { branch: c.branch })
          : tr('タスクを完了にしました'),
    );
    this.completed(c);
    this.changed(c);
    this.checkCompetitionDone(c);
    return { cleaned };
  }

  // 完了したタスク（完了後の会話の途中も含む）は削除できない。会話（chat）は対象外
  isUndeletable(c) {
    return !!c && !isChat(c) && (c.status === 'done' || !!c.afterDone);
  }

  // Pipelineの並列の途中（枝を待っている・枝のタスク）は、マージ・PR の作成ができない
  assertNotInRelayJoin(c) {
    if (c.subtaskOf && this.subtaskParentOf(c)) throw new Error(tr('サブタスクは、親のタスクのブランチに取り込みます。「親のタスクに取り込む」を使うか、自動でマージされるのを待ってください'));
    if (c.subtasks && (c.subtasks.phase === 'run' || (c.subtasks.phase === 'plan' && c.status !== 'todo'))) throw new Error(tr('サブタスクがすべて終わって、親のタスクの仕上げが済んでから取り込んでください'));
    if (c.relay && c.relay.waiting) throw new Error(tr('Pipelineの並列の枝が終わるのを待っています。合流してPipelineが終わってから取り込んでください'));
    if (this.relayParentOf(c)) throw new Error(tr('Pipelineの並列の枝のタスクは、合流で元のタスクにマージします。元のタスクから取り込んでください'));
  }

  async discard(id) {
    const c = this.must(id);
    this.assertNotRewinding(c);
    this.assertNotMergeQueueBusy(c);
    if (this.isUndeletable(c)) throw new Error(tr('完了したタスクは削除できません'));
    // 並列の枝を待っているカードを消すときは、枝のタスクも消す。枝のタスクを消したら、親は合流できなくなる
    const kids = c.relay && c.relay.waiting ? [...c.relay.waiting.children] : [];
    // サブタスクのある親を消すときは、サブタスクも消す
    if (c.subtasks) for (const x of c.subtasks.items) if (x.cardId && x.state === 'running') kids.push(x.cardId);
    const parent = this.relayParentOf(c);
    const subParent = this.subtaskParentOf(c);
    const child = this.procs.get(id);
    const execution = this.executions.get(id);
    execution?.stop();
    this.store.removeCard(id);
    this.denyAllPending(id, tr('破棄されました'));
    if (child) {
      killTree(child);
      await new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.once('close', r)));
    }
    if (execution) {
      await this.stopRunningScript(id);
      await execution.done;
    }
    if (c.worktreePath) await this.removeWorktreeOf(c, c.repoPath);
    else await this.stopRunningScript(id);
    this.scriptRuns.delete(id);
    if (c.branch && c.status !== 'done' && !c.afterDone) await git.deleteBranch(c.repoPath, c.branch);
    fs.rmSync(path.join(this.opts.mcpDir, `${id}.json`), { force: true });
    attachments.removeCardAttachments(this.attachRoot, id);
    this.changed(null);
    if (execution) this.pump();
    this.soonCheckOverlaps(); // このタスクを待っていたタスクを続ける・重なりの表示を消す
    for (const k of kids) if (this.store.card(k)) await this.discard(k);
    if (parent) this.tryJoin(parent.id);
    if (subParent) {
      // サブタスクを破棄した（マージして片付けたときは、もう merged になっている）
      const item = subParent.subtasks.items.find((x) => x.cardId === id);
      if (item && item.state === 'running') {
        item.state = 'skipped';
        this.log(subParent, 'system',tr('サブタスク「{title}」が破棄されたので、マージせずに先へ進みます', { title: item.title }));
        this.changed(subParent);
      }
      this.advanceSubtasks(subParent.id);
    }
  }
}

MergeQueue.install(AgentManager, { scriptPassed, scriptFailReason, isChat, isNoGit, SHARED_REL });
Autopilot.install(AgentManager, { scriptPassed, scriptFailReason, isChat, isNoGit, inSpecCheck, truncate, SHARED_REL, providers });
Overlap.install(AgentManager, { isChat, isNoGit });

module.exports = { READ_ONLY_DISALLOWED_TOOLS, withReadOnlyNote, withProgressNote, PROGRESS_NOTE, withProgressFollowNote, PROGRESS_FOLLOW_NOTE, PROGRESS_TODO_NOTE, PROGRESS_TODO_FOLLOW_NOTE, relayStepsOf, whoLabel, AgentManager, isNoGit, toolResultText, toolResultImages, agentOf, promptWithSkill, buildRelayStepPrompt, buildComparePrompt, PERMISSION_TOOL, endsWithQuestion, SPEC_MARKER, withSpecCheck, stripSpecMarker, extractSpecQuestions, parseMarkdownQuestions, isOtherOption, withReplyLanguage, takeChromeCommand, isQuitInterrupt, SKILL_SUGGEST_PROMPT, SKILL_SUGGEST_REPEAT_NOTE, buildSkillSuggestPrompt, buildAfterDonePrompt, isChat, isSessionId, quoteForCmd, cleanBranchName, buildBranchNamePrompt, cleanModel, modelOf };
