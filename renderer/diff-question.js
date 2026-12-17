// 差分の行への「質問」: コードを変えずに「なぜこうしたの？」を聞く。
// 質問の文章づくり（エージェントに聞く指示）と、答えの片付け、「直させる」コメントへの切り替え。
// レンダラ（<script> で読み込む）・メインプロセス・テスト（require）から使う。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DiffQuestion = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const MAX_QUESTIONS = 50; // 1つのタスクに残しておく質問の数（古いものから消す）
  const QUESTION_MAX = 2000;
  const ANSWER_MAX = 8000;
  const CODE_MAX = 2000;
  const AROUND = 15; // 質問された行の前後に見せる差分の行数
  const TASK_MAX = 3000;

  const clip = (s, n) => {
    const t = String(s || '');
    return t.length > n ? `${t.slice(0, n)}…` : t;
  };

  // 差分の1行がどの行か（DiffComments.lineRef と同じ決まり。消した行は変更前、それ以外は変更後の行番号）
  function refOf(l) {
    return l.type === 'del' ? { side: 'old', line: l.oldNo } : { side: 'new', line: l.newNo };
  }

  /**
   * 質問された行のまわりの差分を、unified diff の形で切り出す（質問された行には「>>」を付ける）
   * @param {{ hunks: { header: string, lines: { type: string, text: string, oldNo?: number, newNo?: number }[] }[] }} file
   * @param {{ side: string, line: number }} ref
   */
  function excerpt(file, ref, around = AROUND) {
    if (!file || !file.hunks) return '';
    for (const h of file.hunks) {
      const i = h.lines.findIndex((l) => {
        if (l.type === 'meta') return false;
        const r = refOf(l);
        return r.side === ref.side && r.line === ref.line;
      });
      if (i < 0) continue;
      const from = Math.max(0, i - around);
      const to = Math.min(h.lines.length, i + around + 1);
      const out = [h.header];
      for (let k = from; k < to; k++) {
        const l = h.lines[k];
        const sign = l.type === 'add' ? '+' : l.type === 'del' ? '-' : l.type === 'meta' ? '' : ' ';
        out.push(`${k === i ? '>>' : '  '}${sign}${clip(l.text, 400)}`);
      }
      return out.join('\n');
    }
    return '';
  }

  /**
   * 差分の行についての質問を、エージェントに1回だけ聞く指示にする（ファイルは変えずに答えてもらう）
   * @param {{ title?: string, prompt?: string, path: string, side: string, line: number, code: string, question: string, excerpt?: string, language?: string }} o
   */
  function buildQuestionPrompt(o) {
    const where = `${o.path}:${o.line}${o.side === 'old' ? '（変更前の行。この変更で消した行）' : ''}`;
    const lang = o.language ? `${o.language}で` : '質問と同じ言葉で';
    return [
      'あなたはこの差分（タスクで行った変更）を書いた側として、レビューする人の質問に答えます。',
      '**ファイルは一切変えないでください**（編集・作成・削除・コミット・変更するコマンドはしない）。必要ならファイルを読んで調べるだけにしてください。',
      '',
      '## タスク',
      o.title ? `タイトル: ${clip(o.title, 200)}` : '',
      o.prompt ? `指示:\n${clip(o.prompt, TASK_MAX)}` : '',
      '',
      '## 質問された行',
      `\`${where}\``,
      '```',
      clip(o.code, CODE_MAX),
      '```',
      o.excerpt ? ['', '## その行のまわりの差分（>> が質問された行）', '```diff', o.excerpt, '```'].join('\n') : '',
      '',
      '## 質問',
      clip(o.question, QUESTION_MAX),
      '',
      '## 答え方',
      `- ${lang}、短く答えてください（目安は3〜8行）。前置き・見出し・質問の繰り返しは要りません`,
      '- なぜこう書いたのか・この行が何をしているのかを、根拠（関係するファイルや関数）と一緒に説明してください',
      '- 確かめられなかったことは「推測ですが」と書いてください',
      '- 直したほうがよいと気づいたら、最後に「直すなら: …」と1行で書いてください（直すのはレビューする人が決めます）',
    ]
      .filter((x, i, a) => x !== '' || a[i - 1] !== '')
      .join('\n')
      .trim();
  }

  // エージェントの返事から答えの文章を取り出す（前後の空白と、全体を囲むコードブロックを外す）
  function cleanAnswer(reply) {
    let s = String(reply || '').trim();
    const m = s.match(/^```[\w-]*\n([\s\S]*?)\n```$/);
    if (m) s = m[1].trim();
    return clip(s, ANSWER_MAX);
  }

  // 答えに納得できないとき、「直させる」コメントの下書きにする文章
  function fixDraft(q) {
    return String((q && q.question) || '').trim();
  }

  // 「直させる」コメントに添える、前の質問と答え（エージェントに送る指示に入れる）
  function qaContext(q) {
    if (!q || !q.answer) return '';
    return { question: clip(String(q.question || '').trim(), 600), answer: clip(String(q.answer || '').trim(), 1500) };
  }

  return { MAX_QUESTIONS, QUESTION_MAX, CODE_MAX, refOf, excerpt, buildQuestionPrompt, cleanAnswer, fixDraft, qaContext };
});
