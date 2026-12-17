// 変更の説明ツアー: 差分を「何のために・どの順で読むとよいか」の流れに並べ直し、ファイルごとに1〜2行の説明を付ける。
// エージェントに聞くプロンプトづくり・返事の読み取り・並べ替えをここで行う。
// レンダラ（<script> で読み込む）とアプリ本体・テスト（require）の両方から使う。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DiffTour = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const NOTE_MAX = 240; // 1ファイルの説明（1〜2行）
  const SUMMARY_MAX = 400; // 全体の説明
  const DIFF_TOTAL_MAX = 60000; // プロンプトに入れる差分の合計
  const DIFF_FILE_MAX = 6000; // 1ファイルあたりの差分
  const MAX_FILES = 300; // これより多いファイルは一覧にだけ出す

  const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}\n…` : s);
  const oneLine = (s, n) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  };

  /**
   * 差分の中身が変わったかを見分ける鍵（ファイルのパス・状態・増減から作る）
   * @param {{ path: string, status: string, add: number, del: number }[]} files  DiffParse.parseDiff の結果
   */
  function tourKey(files) {
    const s = (files || [])
      .map((f) => `${f.status}:${f.path}:${f.add}:${f.del}`)
      .sort()
      .join('\n');
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return `${(files || []).length}-${h.toString(36)}`;
  }

  // `git diff` の出力を、ファイルごとの塊に分ける（DiffParse と同じ順）
  function splitChunks(text) {
    return String(text || '')
      .split(/^(?=diff --git )/m)
      .filter((c) => c.startsWith('diff --git '));
  }

  /**
   * エージェントに聞くプロンプト
   * @param {{ title: string, prompt?: string, lastMessage?: string, files: object[], diff: string, language?: string }} input
   */
  function buildTourPrompt({ title, prompt, lastMessage, files, diff, language }) {
    const parts = [];
    parts.push(`レビューする人のために、このタスクの変更の「説明ツアー」を作ってください。
変更を「何のために・どの順で読むとよいか」の流れに並べ直し、ファイルごとに1〜2行の短い説明を付けます。
ファイルの変更・コマンドの実行はしないでください。質問はせず、下の情報から判断してください。
返事は次の形の JSON だけにしてください（説明の文やコードブロックの印は不要です）。
{"summary": "変更全体の目的と読み方（1〜2文）", "steps": [{"path": "ファイルのパス", "note": "このファイルで何をしているか・どこを見るとよいか（1〜2行）"}]}

# 守ること
- steps には、下の「変更したファイル」をすべて1回ずつ、読むとよい順に入れる。path は一覧のとおりに書く
- 読む順は、理解しやすい流れにする（例: 目的の中心になる変更 → それを使う側 → 画面 → 設定・文言 → テスト・ドキュメント）
- note は、そのファイルの変更の目的と、レビューで見るべき点を短く書く。差分から分からないことは書かない（でっちあげない）
- 生成ファイル・ロックファイルなど読まなくてよいものは最後にまとめ、note にそう書く
- summary と note は${language ? ` ${language} で` : '、依頼の内容と同じ言葉で'}書く`);
    parts.push(`\n# このタスク\nタイトル: ${title || ''}`);
    if (prompt && prompt.trim() && prompt.trim() !== String(title || '').trim()) parts.push(`\n## 依頼の内容\n${clip(prompt.trim(), 3000)}`);
    if (lastMessage && lastMessage.trim()) parts.push(`\n## エージェントの作業の結果（最後の返事）\n${clip(lastMessage.trim(), 3000)}`);
    const list = files.slice(0, MAX_FILES).map((f) => `- ${f.path} (${f.status}${f.binary ? ', binary' : `, +${f.add} -${f.del}`})`);
    if (files.length > MAX_FILES) list.push(`- …ほか ${files.length - MAX_FILES} ファイル`);
    parts.push(`\n# 変更したファイル（${files.length}）\n${list.join('\n')}`);
    let room = DIFF_TOTAL_MAX;
    const chunks = [];
    for (const c of splitChunks(diff)) {
      if (room < 400) {
        chunks.push('…（ここから先の差分は長いので省きました。ファイルの一覧から判断してください）');
        break;
      }
      const body = clip(c.replace(/\n+$/, ''), Math.min(DIFF_FILE_MAX, room));
      room -= body.length;
      chunks.push(body);
    }
    parts.push(`\n# 差分\n\`\`\`\`diff\n${chunks.join('\n')}\n\`\`\`\``);
    return parts.join('\n');
  }

  function parseJson(text) {
    const s = String(text || '');
    const tryParse = (t) => {
      try {
        const o = JSON.parse(t);
        return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
      } catch {
        return null;
      }
    };
    const fence = s.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
    if (fence) {
      const r = tryParse(fence[1].trim());
      if (r) return r;
    }
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    return a >= 0 && b > a ? tryParse(s.slice(a, b + 1)) : null;
  }

  /**
   * 返事からツアーを取り出す。差分にないパスは捨て、重なりは先のものだけ残し、抜けたファイルは最後に説明なしで足す
   * @param {string} text  エージェントの返事
   * @param {string[]} paths  差分のファイルのパス（DiffParse の順）
   * @returns {{ summary: string, steps: { path: string, note: string }[] } | null}  1つも使えなければ null
   */
  function parseTourReply(text, paths) {
    const o = parseJson(text);
    if (!o || !Array.isArray(o.steps)) return null;
    const known = new Set(paths);
    // 「./a.js」「b/a.js」のような書き方の揺れを許す
    const norm = (p) => String(p || '').trim().replace(/^\.\//, '').replace(/^[ab]\//, '');
    const seen = new Set();
    const steps = [];
    for (const s of o.steps) {
      if (!s || typeof s !== 'object') continue;
      let p = String(s.path || '').trim();
      if (!known.has(p)) p = norm(p);
      if (!known.has(p) || seen.has(p)) continue;
      seen.add(p);
      steps.push({ path: p, note: oneLine(s.note, NOTE_MAX) });
    }
    if (!steps.length) return null;
    for (const p of paths) if (!seen.has(p)) steps.push({ path: p, note: '' });
    return { summary: oneLine(o.summary, SUMMARY_MAX), steps };
  }

  /**
   * ツアーの順に並べた、files の添字。ツアーにないファイル（あとから変わったもの）は最後に元の順で足す
   * @param {{ path: string }[]} files
   * @param {{ steps: { path: string }[] } | null} tour
   * @returns {number[]}
   */
  function tourOrder(files, tour) {
    const at = new Map(files.map((f, i) => [f.path, i]));
    const out = [];
    const used = new Set();
    for (const s of (tour && tour.steps) || []) {
      const i = at.get(s.path);
      if (i === undefined || used.has(i)) continue;
      used.add(i);
      out.push(i);
    }
    files.forEach((_, i) => {
      if (!used.has(i)) out.push(i);
    });
    return out;
  }

  /** ファイルの説明（ツアーになければ空） */
  function noteFor(tour, path) {
    const s = tour && Array.isArray(tour.steps) ? tour.steps.find((x) => x.path === path) : null;
    return s ? s.note || '' : '';
  }

  return { tourKey, splitChunks, buildTourPrompt, parseTourReply, tourOrder, noteFor, NOTE_MAX, SUMMARY_MAX };
});
