// 計画を見てから実装させる
// コードを書き始める前に、エージェントに「変えるファイル・やり方・確かめ方・完了の条件」の計画を出してもらい、
// 人が OK・直す・やめるを選んでから実装に進む。
// どのタスクで計画を挟むかは、プロジェクトの設定（planGate）で決める:
//   off（挟まない・既定）/ always（毎回）/ risky（指示の文からリスクが高そうなものだけ）/ flagged（カードで「計画を見る」を付けたものだけ）
// カードには c.planGate = { state, reason, risk, text, round, at, approvedText, edited } として覚える。
//   state: planning（計画を頼んでいる）/ pending（計画が出て、人の返事を待っている）/ approved（OK で実装に進んだ）/
//          cancelled（やめた）/ skipped（エージェントが計画を出さずに進めた）
// 30（完了の条件のチェックリスト: c.doneChecklist）と 46（リポジトリの地図: .worktree-kanban/map.md）があれば、計画を作るときの材料として使う。
// 地図を最初の指示に添える設定のときは、もう添えてあるので、それを使うように言うだけにする（二重に渡さない）。
const fs = require('fs');
const path = require('path');

const PLAN_MARKER = '[[PLAN]]';
const MODES = ['off', 'always', 'risky', 'flagged'];
const MAX_PLAN = 20000;
const MAX_MAP = 6000;

function cleanMode(v) {
  return MODES.includes(v) ? v : 'off';
}

// 指示の文から見る危なさ。観点は 20（差分の「危ないところ」）と同じ。実装の前なので差分はなく、言葉で見分ける
// high: 認証・お金・データの削除・DB のマイグレーション・秘密情報 / medium: 設定ファイル・公開 API の形の変更
const RISK_RULES = [
  { kind: 'migration', level: 'high', re: /マイグレーション|migrat(e|ion)|スキーマ(を|の)?(変更|変え)|schema change|alter\s+table|drop\s+(table|column)|カラム(を|の)?(追加|削除|変更|消)|テーブル(を|の)?(追加|削除|変更|消)|列を(足|消|追加|削除)/i },
  { kind: 'delete', level: 'high', re: /データ(を|の)?(削除|消)|一括(削除|で消)|(全件|全部|すべて)(を)?(削除|消)|delete\s+from|truncate|purge|wipe|rm\s+-rf|bulk\s*delete|delete\s+all|(ユーザー|アカウント|レコード)(を|の)?(削除|消)|退会/i },
  { kind: 'auth', level: 'high', re: /認証|認可|ログイン|ログアウト|サインイン|サインアップ|パスワード|権限|アクセス制御|セッション(管理|の有効)|(アクセス|リフレッシュ|認証)トークン|\b(auth|authn|authz|oauth2?|jwt|sso|saml|oidc|login|signin|sign[- ]in|signup|password|permission|rbac|acl|csrf)\b/i },
  { kind: 'money', level: 'high', re: /決済|課金|支払|請求|料金|価格|返金|売上|サブスク|クーポン|税(率|金)|ポイント付与|\b(payments?|billing|invoices?|checkout|stripe|paypal|pricing|refunds?|subscriptions?|charges?|payouts?|coupons?)\b/i },
  { kind: 'secret', level: 'high', re: /秘密鍵|シークレット|api\s*キー|apiキー|認証情報|\.env\b|\b(secrets?|api[_ -]?keys?|credentials?|private[_ -]?keys?)\b/i },
  { kind: 'config', level: 'medium', re: /設定ファイル|環境変数|デプロイ|本番環境|ci\s*の設定|インフラ|\b(dockerfile|docker-compose|kubernetes|k8s|terraform|github actions|workflows?|deploy(ment)?|infra(structure)?|production)\b/i },
  { kind: 'api', level: 'medium', re: /公開\s*api|api\s*の(形|仕様|互換)|エンドポイント(を|の)?(変更|削除|変え|消)|後方互換|破壊的変更|\b(openapi|swagger|graphql|protobuf|breaking change|public api)\b/i },
];
const LEVELS = { low: 1, medium: 2, high: 3 };

/**
 * 指示の文（タイトル・本文）から、実装の前の危なさを見積もる（AI は使わない）
 * @returns {{ level: 'low'|'medium'|'high', kinds: string[] }}
 */
function estimateRisk(text) {
  const src = String(text || '');
  let level = 'low';
  const kinds = [];
  for (const r of RISK_RULES) {
    if (!r.re.test(src)) continue;
    kinds.push(r.kind);
    if (LEVELS[r.level] > LEVELS[level]) level = r.level;
  }
  return { level, kinds };
}

/**
 * このタスクで計画を挟むかを決める
 * @param {{ mode: string, flagged?: boolean, text?: string }} p
 * @returns {{ reason: 'always'|'risky'|'flagged', risk: ReturnType<typeof estimateRisk> } | null} 挟まないなら null
 */
function decide({ mode, flagged, text } = {}) {
  const m = cleanMode(mode);
  const risk = estimateRisk(text);
  if (m === 'always') return { reason: 'always', risk };
  if (m === 'flagged' && flagged) return { reason: 'flagged', risk };
  if (m === 'risky' && risk.level === 'high') return { reason: 'risky', risk };
  return null;
}

// 46（リポジトリの地図）が置かれていれば読む（なければ空）
function readRepoMap(repoPath) {
  if (!repoPath) return '';
  for (const rel of ['.worktree-kanban/map.md', '.worktree-kanban/repo-map.md']) {
    try {
      const s = fs.readFileSync(path.join(repoPath, rel), 'utf8').trim();
      if (s) return s.length > MAX_MAP ? `${s.slice(0, MAX_MAP)}\n…` : s;
    } catch {
      /* なければ次 */
    }
  }
  return '';
}

// 30（完了の条件のチェックリスト）の項目（c.doneChecklist.items）を文にする
function checklistLines(checklist) {
  const items = (checklist && Array.isArray(checklist.items) ? checklist.items : Array.isArray(checklist) ? checklist : [])
    .map((x) => (typeof x === 'string' ? x : x && x.text) || '')
    .map((s) => String(s).trim())
    .filter(Boolean);
  return items.map((s) => `- ${s}`);
}

function planInstructions({ checklist, repoMap, mapIncluded } = {}) {
  const lines = [
    '# 実装を始める前に、計画を出して止まってください',
    '',
    'このタスクでは、コードを書き始める前に人が計画を確かめます。仕様が詰まっている（または、仕様の確認で詰まった）ときも、すぐには実装を始めず、ファイルを変えずに次の形で計画を返事にして、そこで止まってください。コードを読んだり、ファイルを変えないコマンドで調べたりするのはかまいません。',
    '',
    `1. 1行目に \`${PLAN_MARKER}\` とだけ書く（アプリがこの印で「計画の確認」にします。ユーザーには表示されません）`,
    '2. 続けて、次の見出しで計画を書く（短く、箇条書きで）',
    '   - `## 変えるファイル`: 作る・変える・消すファイルと、それぞれで何をするか',
    '   - `## やり方`: 進め方と、選んだ理由（大きく分かれる選択肢があれば、選ばなかった案も一言）',
    '   - `## 確かめ方`: どのテストを足す・動かすか、画面やコマンドで何を確かめるか',
    '   - `## 完了の条件`: どうなれば完了か（3〜7 項目）',
    '   - `## 気になること`: リスク・決めきれないこと（なければ省く）',
    '3. 最後に「この計画で進めてよいですか？」と書いて終える',
    '',
    '- 人が OK すると「この計画で実装してください」と届くので、そこから実装を始めてください',
    `- 直してほしい点が届いたら、それを反映した計画を、もう一度同じ形（1行目に \`${PLAN_MARKER}\`）で出して止まってください`,
    '- 仕様の確認で質問するときは、そちらが先です（計画はまだ出さずに、質問だけして止まってください）',
  ];
  const done = checklistLines(checklist);
  if (done.length) lines.push('', '## 計画の材料: 決まっている完了の条件', '', '「完了の条件」の見出しには、次の項目を入れてください（足りないものは足してかまいません）。', '', ...done);
  if (mapIncluded) lines.push('', '「変えるファイル」は、最初に添えたリポジトリの地図（`.worktree-kanban/map.md`）も使って決めてください。');
  else if (repoMap) lines.push('', '## 計画の材料: リポジトリの地図', '', '変えるファイルを決めるときに使ってください。', '', repoMap);
  return lines.join('\n');
}

// 最初の指示に、計画を出して止まってもらう指示を添える
function withPlanNote(prompt, ctx) {
  return `${prompt}\n\n---\n\n${planInstructions(ctx)}`;
}

// 計画を頼んでいるあいだの追加の指示（仕様の確認の答え・質問への答え）に添える一言
const PLAN_FOLLOW_NOTE = `（このタスクでは、実装を始める前に人が計画を確かめます。仕様が詰まって実装に進めるときも、すぐには実装を始めず、1行目に \`${PLAN_MARKER}\` を付けて「変えるファイル・やり方・確かめ方・完了の条件」の計画を出して止まってください）`;
// 計画を「直す」の指摘に添える一言
const PLAN_REVISE_NOTE = `（計画への指摘です。まだ実装は始めず、この指摘を反映した計画を、もう一度 1行目に \`${PLAN_MARKER}\` を付けた同じ形で出して止まってください）`;

function withFollowNote(message) {
  return `${message}\n\n${PLAN_FOLLOW_NOTE}`;
}
function withReviseNote(message) {
  return `${message}\n\n${PLAN_REVISE_NOTE}`;
}

// 計画を OK したときの指示。人が計画を書き換えたときは、書き換えた計画をそのまま渡す
function buildApprovePrompt(plan, { edited = false } = {}) {
  if (!edited) return '計画を OK しました。この計画のとおりに実装を進めてください（計画から変えたところがあれば、終わったときに理由と一緒に教えてください）。';
  return [
    '計画を OK しました。ただし、人が計画を書き換えています。次の計画のとおりに実装を進めてください（前に出した計画と違うところは、こちらを優先してください。計画から変えたところがあれば、終わったときに理由と一緒に教えてください）。',
    '',
    '---',
    '',
    String(plan || '').trim(),
  ].join('\n');
}

// 印は返事の1行目にあるときだけ見る（本文で印に触れただけのときは数えない）
function hasPlanMarker(text) {
  return String(text || '').trimStart().startsWith(PLAN_MARKER);
}
function stripPlanMarker(text) {
  return hasPlanMarker(text) ? String(text).trimStart().slice(PLAN_MARKER.length).replace(/^[ \t]*\n?/, '') : String(text || '');
}
function extractPlan(text) {
  const marked = hasPlanMarker(text);
  return { marked, text: marked ? stripPlanMarker(text) : String(text || '') };
}

function cleanPlanText(text) {
  const s = String(text || '').replace(/\r\n/g, '\n').trim();
  return s.length > MAX_PLAN ? s.slice(0, MAX_PLAN) : s;
}

// 計画を頼んでいるあいだか / 人の返事を待っているか
function isPlanning(c) {
  return !!(c && c.planGate && c.planGate.state === 'planning');
}
function isPlanPending(c) {
  return !!(c && c.planGate && c.planGate.state === 'pending');
}

module.exports = {
  PLAN_MARKER,
  MODES,
  cleanMode,
  estimateRisk,
  decide,
  readRepoMap,
  withPlanNote,
  planInstructions,
  PLAN_FOLLOW_NOTE,
  PLAN_REVISE_NOTE,
  withFollowNote,
  withReviseNote,
  buildApprovePrompt,
  hasPlanMarker,
  stripPlanMarker,
  extractPlan,
  cleanPlanText,
  isPlanning,
  isPlanPending,
};
