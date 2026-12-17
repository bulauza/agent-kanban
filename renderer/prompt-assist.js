// 指示の入力の補助（判断だけ。画面は renderer/prompt-assist-view.js、ファイル・関数の一覧は src/prompt-refs.js）
// - @ のあとに打った文字から、ファイル名・関数名の候補を絞り込む（並べ方: rank）
// - # のあとに打った文字から、タスク・Issue の候補を絞り込む
// - 送るときに、指示の中の #task-xxxx / 選んだ Issue の詳しいこと（ブランチ・PR・URL など）を最後に書き足す（expandRefs）
// - 貼り付けた文字がエラーのログ・スタックトレースなら、要点の行だけを抜き出す（looksLikeLog / summarizeLog）
// 画面の言葉は持たない（呼ぶ側が labels で渡す）。レンダラ・アプリ本体・テストから使う。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PromptAssist = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MAX_QUERY = 80;
  // @ / # の前に来てよい文字（行の先頭・空白・かっこ・句読点）。メールアドレスや URL の # では出さない
  const BEFORE_RE = /[\s(（「『\[{"'`、。，,:：]/;
  // 打っている途中の語に使える文字（空白・かっこの閉じで終わる）
  const QUERY_RE = /^[^\s()（）「」『』\[\]{}"'`、。，,]*$/;

  /**
   * カーソルの直前が @xxx / #xxx なら、その場所と打った文字を返す
   * @param {string} text 入力欄の文字
   * @param {number} caret カーソルの位置
   * @returns {{ char: '@'|'#', query: string, start: number, end: number } | null} start は @ / # の位置、end はカーソル
   */
  function findTrigger(text, caret) {
    const s = String(text || '');
    const end = Math.max(0, Math.min(Number.isFinite(caret) ? caret : s.length, s.length));
    const lineStart = s.lastIndexOf('\n', end - 1) + 1;
    for (let i = end - 1; i >= lineStart && end - i <= MAX_QUERY + 1; i--) {
      const ch = s[i];
      if (ch !== '@' && ch !== '#') continue;
      if (i > lineStart && !BEFORE_RE.test(s[i - 1])) return null;
      const query = s.slice(i + 1, end);
      if (!QUERY_RE.test(query)) return null;
      // ## 見出し・#! などは補完しない
      if (ch === '#' && /^[#!]/.test(query)) return null;
      return { char: ch, query, start: i, end };
    }
    return null;
  }

  // 1つの文字列に対する当たり具合（大きいほど上）。当たらなければ 0
  function scoreText(text, q) {
    const t = String(text || '').toLowerCase();
    if (!q) return 1;
    if (t === q) return 1000;
    if (t.startsWith(q)) return 800 - Math.min(t.length, 200);
    const at = t.indexOf(q);
    if (at >= 0) {
      // 語の頭（/ . _ - 空白 の直後、または小文字→大文字の境目）なら上げる
      const head = at === 0 || /[/._\-\s]/.test(t[at - 1]);
      return (head ? 600 : 400) - Math.min(at, 100) - Math.min(t.length, 200) / 4;
    }
    // 飛び飛びに含む（sv → src/similar.js）
    let i = 0;
    let gaps = 0;
    let last = -1;
    for (const ch of q) {
      const j = t.indexOf(ch, i);
      if (j < 0) return 0;
      if (last >= 0 && j !== last + 1) gaps++;
      last = j;
      i = j + 1;
    }
    return Math.max(1, 200 - gaps * 20 - Math.min(t.length, 200) / 4);
  }

  /**
   * 候補を当たり具合の順に並べる
   * @param {string} query 打った文字
   * @param {T[]} items
   * @param {(x: T) => string[]} keys 比べる文字（先のものほど重い）
   * @param {number} limit
   * @returns {T[]}
   * @template T
   */
  function rank(query, items, keys, limit = 30) {
    const q = String(query || '').toLowerCase();
    const out = [];
    (items || []).forEach((x, i) => {
      let best = 0;
      keys(x).forEach((k, w) => {
        const sc = scoreText(k, q);
        if (sc) best = Math.max(best, sc - w * 50);
      });
      if (best > 0) out.push({ x, best, i });
    });
    out.sort((a, b) => b.best - a.best || a.i - b.i);
    return out.slice(0, limit).map((o) => o.x);
  }

  const baseName = (p) => String(p || '').split('/').pop();
  // ファイルの候補の並べ方: ファイル名 → パス全体
  const rankFiles = (query, paths, limit) => rank(query, paths, (p) => [baseName(p), p], limit);

  // 関数・クラスの定義の行から名前を読む（言語ごとのよくある書き方だけ）。定義でなければ ''
  const SYMBOL_RES = [
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/, // JS
    /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, // JS / TS / Python / Java など
    /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/, // JS の関数の代入
    /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/, // TS
    /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, // Python / Ruby
    /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/, // Ruby
    /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[(<[]/, // Go / Swift
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/, // Rust
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/, // Rust
    /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/, // Go
    /^\s*(?:(?:public|private|protected|internal|open|override|static|final|suspend|abstract)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*\(/, // Kotlin
    /^\s*(?:(?:public|private|protected|internal|static|final|abstract|override|async|virtual)\s+)+[\w<>[\],.?\s]+?\s+([A-Za-z_]\w*)\s*\([^;]*$/, // Java / C# のメソッド
    /^\s*(?:(?:static|async|get|set|public|private|protected|readonly)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/, // JS / TS のクラスのメソッド
  ];
  const NOT_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'else', 'do', 'try', 'with', 'new', 'await', 'typeof', 'super', 'constructor']);
  function symbolFromLine(line) {
    const s = String(line || '');
    if (s.length > 400) return '';
    for (const re of SYMBOL_RES) {
      const m = re.exec(s);
      if (m && m[1] && !NOT_NAMES.has(m[1])) return m[1];
    }
    return '';
  }

  // 入れる文字
  // ファイル: @src/foo.js（Claude Code はこの形でファイルを読みます。ほかのエージェントにもパスとして伝わる）
  const fileToken = (p) => `@${String(p).replace(/\s/g, '\\ ')}`;
  // 関数: `name`（src/foo.js:12）
  const symbolToken = (s) => `\`${s.name}\` (${s.path}:${s.line})`;
  // タスク: #task-1a2b3c4d（送るときに詳しいことを書き足す）
  const taskToken = (c) => `#task-${c.id}`;
  const TASK_TOKEN_RE = /(^|[^\w-])#task-([0-9a-f]{6,16})\b/g;

  const oneLine = (s, max) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
  };

  /**
   * 指示の中の #task-xxxx と、補完で選んだ Issue の詳しいことを、指示の最後に書き足す
   * @param {string} text 指示
   * @param {{ cards?: object[], issues?: { token: string, key: string, title: string, url: string }[], labels: object, statusLabel?: (c) => string }} o
   *   labels: { head, status, branch, worktree, pr, prompt, last, issue }（画面の言葉。呼ぶ側が tr で作る）
   * @returns {string}
   */
  function expandRefs(text, { cards = [], issues = [], labels = {}, statusLabel } = {}) {
    const L0 = { head: 'References', ...labels };
    let s = String(text || '');
    // 前に書き足したもの（保存し直したとき）は消してから作り直す
    const prev = s.lastIndexOf(`\n---\n${L0.head}\n`);
    if (prev >= 0) s = s.slice(0, prev).replace(/\s+$/, '');
    const L = { head: 'References', status: 'status', branch: 'branch', worktree: 'worktree', pr: 'PR', prompt: 'instructions', last: 'latest report', ...labels };
    const lines = [];
    const seen = new Set();
    for (const m of s.matchAll(TASK_TOKEN_RE)) {
      const id = m[2];
      if (seen.has(`task:${id}`)) continue;
      seen.add(`task:${id}`);
      const c = cards.find((x) => x.id === id);
      if (!c) continue;
      const meta = [];
      if (statusLabel) meta.push(`${L.status}: ${statusLabel(c)}`);
      if (c.branch) meta.push(`${L.branch}: ${c.branch}`);
      if (c.worktreePath) meta.push(`${L.worktree}: ${c.worktreePath}`);
      if (c.prUrl) meta.push(`${L.pr}: ${c.prUrl}`);
      lines.push(`- #task-${id} 「${oneLine(c.title, 120)}」${meta.length ? ` (${meta.join(' / ')})` : ''}`);
      if (c.prompt) lines.push(`  - ${L.prompt}: ${oneLine(c.prompt, 300)}`);
      if (c.lastMessage) lines.push(`  - ${L.last}: ${oneLine(c.lastMessage, 300)}`);
    }
    for (const it of issues) {
      if (!it || !it.token || seen.has(`issue:${it.token}`)) continue;
      // 書いたあとで消したものは渡さない（語の途中にあるものは数えない）
      const re = new RegExp(`(^|[^\\w-])${it.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
      if (!re.test(s)) continue;
      seen.add(`issue:${it.token}`);
      lines.push(`- ${it.token} 「${oneLine(it.title, 160)}」${it.url ? ` ${it.url}` : ''}`);
    }
    if (!lines.length) return s;
    return `${s.replace(/\s+$/, '')}\n\n---\n${L.head}\n${lines.join('\n')}`;
  }

  // ---- 貼り付けたログ ----

  const MIN_LOG_LINES = 8; // これより短いものは、そのまま貼る
  const MAX_SUMMARY_LINES = 30;
  const MAX_LINE_CHARS = 300;
  // エラーの行
  const ERROR_RE = /\b(?:error|exception|fatal|panic(?:ked)?|fail(?:ed|ure|s)?|traceback|caused by|assertion|denied|refused|cannot|can't|unable to|not found|undefined is not|segmentation fault|timed? ?out|uncaught|unhandled|errno|ENOENT|EACCES|ECONNREFUSED|EADDRINUSE)\b|npm ERR!|^\s*(?:E|F)\s+\S|✗|✖|×|エラー|失敗|例外/i;
  // スタックトレースの行（JS / Python / Java / Go / Rust / Ruby / .NET）
  const FRAME_RE = /^\s*at\s+\S|^\s*File\s+"[^"]+",\s+line\s+\d+|^\s+at\s+[\w$.<>]+\(.*\)$|^\s*[\w./-]+\.go:\d+|^\s*\d+:\s+0x[0-9a-f]+|^\s*from\s+\S+:\d+:in\s|^\s*[\w/.-]+\.rb:\d+:in\s|^\s*at\s+[\w.]+\s+in\s+\S+:line\s+\d+|^\s*#\d+\s+0x[0-9a-f]+/i;
  // ライブラリ・ランタイムの中の行（自分のコードの行を先に残す）
  const VENDOR_RE = /node_modules|node:internal|internal\/|site-packages|dist-packages|\/usr\/lib|\/rustc\/|\.cargo\/registry|\/go\/pkg\/mod|\bjava\.base\b|^\s*at\s+(?:java|javax|jdk|sun|kotlin|org\.junit)\./;
  // 時刻・ログの段階で始まる行
  const LOGLINE_RE = /^\s*(?:\[?\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}|\[?\d{1,2}:\d{2}:\d{2}|\[?(?:INFO|WARN(?:ING)?|ERROR|DEBUG|TRACE|FATAL)\b)/;

  // ANSI の色の指定を消す
  const stripAnsi = (s) => String(s || '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');

  /**
   * 貼り付けた文字がエラーのログ・スタックトレースらしいか
   * @param {string} text
   * @returns {boolean}
   */
  function looksLikeLog(text) {
    const lines = stripAnsi(text).split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < MIN_LOG_LINES) return false;
    // コードのブロックとして貼ったものは、書いた人が形を決めているのでそのまま
    if (/^\s*```/.test(lines[0])) return false;
    const frames = lines.filter((l) => FRAME_RE.test(l)).length;
    const errors = lines.filter((l) => ERROR_RE.test(l)).length;
    const logLines = lines.filter((l) => LOGLINE_RE.test(l)).length;
    if (frames >= 3 && errors >= 1) return true;
    if (logLines >= lines.length * 0.5 && errors >= 1) return true;
    return frames >= lines.length * 0.4;
  }

  const clip = (l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS - 1)}…` : l);

  /**
   * ログから要点の行を抜き出す。エラーの行（と続く1行）、各スタックトレースの先頭のほう（自分のコードの行を優先）、最後の数行を残す
   * @param {string} text
   * @returns {{ text: string, total: number, kept: number }} text は省いたところに「⋮ (n)」を入れたもの
   */
  function summarizeLog(text) {
    const all = stripAnsi(text).replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
    const total = all.length;
    const keep = new Set();
    const add = (i) => {
      if (i >= 0 && i < total && all[i].trim()) keep.add(i);
    };
    let framesInRun = 0;
    let ownInRun = 0;
    for (let i = 0; i < total; i++) {
      const l = all[i];
      if (FRAME_RE.test(l)) {
        // スタックトレースは、ひと続きの先頭2行と、自分のコードの行を3つまで
        if (framesInRun < 2) add(i);
        else if (!VENDOR_RE.test(l) && ownInRun < 3) add(i);
        if (!VENDOR_RE.test(l)) ownInRun++;
        framesInRun++;
        continue;
      }
      framesInRun = 0;
      ownInRun = 0;
      if (ERROR_RE.test(l)) {
        add(i);
        // 次の行にエラーの中身が続くことが多い（Python の最後の行の前・Jest の期待値など）
        if (i + 1 < total && !FRAME_RE.test(all[i + 1])) add(i + 1);
      }
    }
    // 最後の3行（いちばん最後にまとめのエラーが出ることが多い）と、最初の1行（コマンド・見出し）
    add(0);
    for (let i = Math.max(0, total - 3); i < total; i++) add(i);
    let idx = [...keep].sort((a, b) => a - b);
    // 多すぎるときは、前のほうのエラーと最後のほうを残して真ん中を省く
    if (idx.length > MAX_SUMMARY_LINES) {
      const head = Math.ceil(MAX_SUMMARY_LINES * 0.6);
      idx = [...idx.slice(0, head), ...idx.slice(idx.length - (MAX_SUMMARY_LINES - head))];
    }
    const out = [];
    let prev = -1;
    let prevText = null;
    for (const i of idx) {
      if (i - prev > 1) out.push(`⋮ (${i - prev - 1})`);
      const t = clip(all[i]);
      // 同じ行が続くときは1つにする
      if (t !== prevText) out.push(t);
      prevText = t;
      prev = i;
    }
    if (prev < total - 1) out.push(`⋮ (${total - 1 - prev})`);
    return { text: out.join('\n'), total, kept: idx.length };
  }

  return { findTrigger, rank, rankFiles, scoreText, symbolFromLine, fileToken, symbolToken, taskToken, expandRefs, looksLikeLog, summarizeLog, stripAnsi };
});
