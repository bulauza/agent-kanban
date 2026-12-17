// 新しいタスクの指示を書いているあいだに、足りない点を軽く指摘する（指示の点検）
// - 完了の条件が無い（どうなれば完了か・何で確かめるかが書かれていない）
// - 対象があいまい（ファイル・関数・画面などの場所が書かれていない）
// - あいまいな言葉（「いい感じに」「適当に」など）を使っている
// 足りない点があれば、似た過去のタスク（src/similar.js で探す）の指示から、書き足せそうな行を案として出す。
// エージェントや外のサービスは使わず、手元の文字の並びだけで決める（打つたびに動くため）。
// 画面の言葉は持たない（レンダラが tr() で作る）。レンダラとテストの両方から使う。
(function (root, factory) {
  const api = factory(() => (typeof module === 'object' && module.exports ? require('../src/similar.js') : root.Similar));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PromptLint = api;
})(typeof self !== 'undefined' ? self : this, function (similar) {
  // これより短いあいだは、まだ書き始めたところなので何も言わない（記号・空白を除いた文字数）
  const MIN_CHARS = 12;
  // 案に使う行の長さの上限・1つのタスクから出す行の数・案を出す似たタスクの数
  const MAX_LINE = 200;
  const LINES_PER_TASK = 3;
  const MAX_TASKS = 2;
  // 似ているとみなす下限。書きかけの指示は過去のタスクより短く、似ている度合いが低めに出るので、
  // スキルの提案（src/similar.js の既定 0.3）より緩める
  const SUGGEST_THRESHOLD = 0.2;
  // この数以上のタスクの指示に同じ行があれば、決まり文句として案に使わない
  const COMMON_LINE_MIN = 3;

  // どうなれば完了か・何で確かめるかを書いているか
  const DONE_RE = new RegExp(
    [
      // 日本語
      '完了', 'ゴール', '条件', '受け入れ', 'テスト', '確か?め', '確認', '検証', '期待', '通る', '通れば', '通ること',
      'になれば', 'になること', 'できること', 'されること', 'なること', 'であること', '返ること', '出ること', '消えること', '動くこと',
      'ば\\s*(?:ok|ＯＫ|よい|良い|いい|完了)', 'ように(?:なれば|なっていれば)',
      // 英語
      '\\btests?\\b', '\\bdone when\\b', '\\bacceptance\\b', '\\bverify\\b', '\\bmake sure\\b', '\\bensure\\b', '\\bexpect(?:ed)?\\b', '\\bshould\\b', '\\bmust\\b', '\\bpass(?:es)?\\b', '\\bsuccess criteria\\b',
      // 中国語・スペイン語・フランス語
      '完成', '测试', '验证', '确认', '预期', '应该', '\\bprueba', '\\bverificar', '\\bdebe\\b', '\\bcriterio', '\\bvérifier', '\\bdoit\\b', '\\bcritère',
      // チェックリスト
      '^\\s*[-*]\\s*\\[[ xX]\\]',
    ].join('|'),
    'im',
  );

  // ファイルの場所・コードの名前（これがあれば、対象ははっきりしている）
  const PATH_RE = /(?:^|[\s`'"(（「『:：])\.{0,2}[\w@~-]+(?:\/[\w.@-]+)+|\b[\w-]+\.(?:m?js|cjs|tsx?|jsx|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|vue|svelte|css|scss|less|html?|md|json|ya?ml|toml|ini|sh|ps1|sql|xml|gradle|lock)\b/i;
  const CODE_RE = /`[^`\n]+`|\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[a-z][a-z0-9]*_[a-z0-9_]+\b|\b[A-Za-z_$][\w$]*\(\)/;
  // 画面や仕組みの場所を指す言葉（ファイル名でなくても、どこを触るかは分かる）
  const PLACE_RE = new RegExp(
    [
      '画面', 'ボタン', 'メニュー', 'ダイアログ', 'モーダル', 'ページ', '入力欄', '一覧', 'タブ', 'ヘッダー', 'フッター', 'サイドバー', 'カード', 'フォーム', '通知',
      '関数', 'メソッド', 'クラス', 'モジュール', 'コンポーネント', 'エンドポイント', 'テーブル', 'カラム', 'コマンド', 'スクリプト', '設定ファイル', 'リポジトリ', 'ライブラリ',
      '\\bscreen\\b', '\\bbutton\\b', '\\bmenu\\b', '\\bdialog\\b', '\\bmodal\\b', '\\bpage\\b', '\\btab\\b', '\\bform\\b', '\\bsidebar\\b',
      '\\bfunction\\b', '\\bmethod\\b', '\\bclass\\b', '\\bmodule\\b', '\\bcomponent\\b', '\\bendpoint\\b', '\\btable\\b', '\\bcolumn\\b', '\\bcommand\\b', '\\bscript\\b', '\\bapi\\b', '\\bcli\\b',
      '界面', '按钮', '菜单', '页面', '函数', '文件', '\\bpantalla\\b', '\\bbotón\\b', '\\bfunción\\b', '\\barchivo\\b', '\\bécran\\b', '\\bbouton\\b', '\\bfonction\\b', '\\bfichier\\b',
    ].join('|'),
    'i',
  );

  // あいまいな言葉（エージェントが自分の好みで決めてしまいやすい）
  const VAGUE_WORDS = ['いい感じ', '良い感じ', '適当に', '適宜', 'なんとか', 'うまいこと', 'それっぽく', 'ちゃんと', 'いろいろ', '色々', 'よしなに', 'somehow', 'nicely', 'properly', 'and so on', '之类', '适当'];

  const chars = (s) => String(s || '').replace(/[\s\p{P}\p{S}]+/gu, '').length;
  const hasTarget = (s) => PATH_RE.test(s) || CODE_RE.test(s) || PLACE_RE.test(s);

  /**
   * 指示の足りない点を返す
   * @param {string} text 指示
   * @returns {{id: 'done'|'target'|'vague', words?: string[]}[]} 足りない点（書き始めたばかりなら空）
   */
  function check(text) {
    const s = String(text || '');
    if (chars(s) < MIN_CHARS) return [];
    const out = [];
    if (!DONE_RE.test(s)) out.push({ id: 'done' });
    if (!hasTarget(s)) out.push({ id: 'target' });
    const low = s.toLowerCase();
    const words = VAGUE_WORDS.filter((w) => low.includes(w.toLowerCase()));
    if (words.length) out.push({ id: 'vague', words });
    return out;
  }

  const norm = (s) => (similar().normalize ? similar().normalize(s) : String(s || '').toLowerCase().replace(/\s+/g, ''));
  // 行の頭の箇条書きの印を外す
  const stripBullet = (l) => l.replace(/^\s*(?:[-*・]|\d+[.)]|\[[ xX]\])\s*/, '').replace(/^\[[ xX]\]\s*/, '').trim();

  // 案に使える行か（見出し・アプリの印・長すぎる行・URL だけの行は使わない）
  function usableLine(l) {
    if (!l || l.length > MAX_LINE) return false;
    if (/^#/.test(l) || /\[\[[A-Z_]+/.test(l) || /^https?:\/\/\S+$/.test(l)) return false;
    return chars(l) >= 4;
  }

  /**
   * 足りない点を埋めるのに使えそうな行を、似た過去のタスクの指示から探す
   * @param {string} text 書いている指示
   * @param {object[]} pool 比べる過去のタスク（{id, title, prompt}。会話は渡さない）
   * @param {{title?: string, issues?: object[]}} opts issues を渡さなければ check(text) を使う
   * @returns {{card: {id: string, title: string}, lines: {text: string, kind: 'done'|'target'}[]}[]}
   */
  function suggest(text, pool, { title = '', issues } = {}) {
    const need = new Set((issues || check(text)).map((x) => x.id));
    if (!need.has('done') && !need.has('target')) return [];
    const cards = (pool || []).filter((c) => c && c.id && c.prompt);
    if (!cards.length) return [];
    // 決まり文句（多くのタスクに同じ行がある）は外す
    const freq = new Map();
    for (const c of cards) for (const l of new Set(String(c.prompt).split('\n').map((x) => norm(stripBullet(x))).filter(Boolean))) freq.set(l, (freq.get(l) || 0) + 1);
    const common = (n) => cards.length > COMMON_LINE_MIN && (freq.get(n) || 0) >= COMMON_LINE_MIN;
    const have = norm(`${title}\n${text}`);
    const draft = { id: '\u0000draft', title, prompt: text };
    const found = similar().findSimilarTasks(draft, cards, { threshold: SUGGEST_THRESHOLD, max: MAX_TASKS * 2 });
    const out = [];
    const used = new Set();
    for (const { card } of found) {
      const lines = [];
      for (const raw of String(card.prompt).slice(0, 3000).split('\n')) {
        const l = stripBullet(raw);
        const n = norm(l);
        if (!usableLine(l) || !n || used.has(n) || common(n) || have.includes(n)) continue;
        const kind = need.has('done') && DONE_RE.test(raw) ? 'done' : need.has('target') && (PATH_RE.test(l) || CODE_RE.test(l)) ? 'target' : null;
        if (!kind) continue;
        used.add(n);
        lines.push({ text: l, kind });
        if (lines.length >= LINES_PER_TASK) break;
      }
      if (lines.length) out.push({ card: { id: card.id, title: card.title || '' }, lines });
      if (out.length >= MAX_TASKS) break;
    }
    return out;
  }

  /**
   * 書いている指示に、行を書き足した文を返す（最後に改行が無ければ足してから、箇条書きで足す）
   */
  function appendLine(text, line) {
    const s = String(text || '').replace(/\s+$/, '');
    return `${s}${s ? '\n' : ''}- ${line}\n`;
  }

  return { MIN_CHARS, DONE_RE, check, suggest, appendLine, hasTarget };
});
