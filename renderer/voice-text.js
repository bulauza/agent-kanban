// 音声で指示する: 話した内容を、タスクの指示の欄に入れる前に手元で整える。
// - 言いよどみ（「えー」「あのー」「えっと」・um / uh など）を除く
// - 日本語の文字のあいだの余計な空白を除き、句読点の重なりを直し、文の終わりに句点を付ける
// エージェントは使わない（すぐ終わる）。整えたあとは、指示の点検（renderer/prompt-lint.js）がそのまま動く。
// デスクトップのレンダラ・スマホのページ（mobile/）・テストの両方から使う。画面の言葉は持たない。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VoiceText = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const CJK = '\\u3040-\\u30ff\\u3400-\\u9fff\\uff01-\\uff60';
  const CJK_RE = new RegExp(`[${CJK}]`);
  // 日本語の言いよどみ。単語の一部（「あの画面」の「あの」など）は消さないよう、伸ばし音・読点・文の頭のものに限る
  const JA_FILLERS = [
    'えー+と?', 'ええ+と', 'えっ+と', 'えーっと', 'あー+', 'あのー+', 'あのぉ+', 'そのー+', 'うーん+', 'うーむ', 'んー+', 'ん+ーと', 'まあー+', 'えと',
  ];
  // 句読点・文の頭・空白の後ろのときだけ言いよどみとみなす
  const JA_FILLER_RE = new RegExp(`(^|[、。，．,.!?！？\\s「」\\n])(?:${JA_FILLERS.join('|')})(?:[、，,]\\s*|\\s+|(?=[。．.!?！？\\n]|$))`, 'g');
  // 文の頭・読点のあとの「あの、」「その、」「まあ、」「なんか、」（読点が付くときだけ）
  const JA_SOFT_RE = /(^|[、。，．,.!?！？\s\n])(?:あの|その|まあ|なんか)[、，,]\s*/g;
  // 英語などの言いよどみ（単語として出てきたものだけ）
  const EN_FILLER_RE = /(^|[\s,.!?])(?:u+m+|u+h+|uhm|erm|er|hmm+|mm+)(?=[\s,.!?]|$)[,]?/gi;
  const EN_PHRASE_RE = /(^|[\s,.!?])(?:you know|i mean),\s*/gi;

  function dropFillers(s) {
    let out = s;
    // 続けて出てくるもの（「えーと、あのー、」）にも効くよう、変わらなくなるまで繰り返す
    for (let i = 0; i < 4; i++) {
      const next = out.replace(JA_FILLER_RE, '$1').replace(JA_SOFT_RE, '$1').replace(EN_FILLER_RE, '$1').replace(EN_PHRASE_RE, '$1');
      if (next === out) break;
      out = next;
    }
    return out;
  }

  function tidyLine(line) {
    let s = dropFillers(line);
    // 日本語の文字・句読点のあいだの空白は消す（音声認識は区切りに空白を入れることがある）
    s = s.replace(new RegExp(`([${CJK}、。])[ \\t\\u3000]+(?=[${CJK}、。])`, 'g'), '$1');
    s = s
      .replace(/[ \t　]+/g, ' ')
      .replace(/\s+([、。，．,.!?！？])/g, '$1')
      .replace(/([、，])(?:\s*[、，])+/g, '$1')
      .replace(/[、，]\s*([。．!?！？])/g, '$1')
      .replace(/。(?:\s*。)+/g, '。')
      .replace(/,(?:\s*,)+/g, ',')
      .replace(/^[\s、，,。．.]+/, '')
      .replace(/[\s、，,]+$/, '')
      .trim();
    if (!s) return '';
    // 文の終わりに句点を付ける（日本語は「。」、それ以外は「.」）
    if (!/[。．.!?！？」』)）:：]$/.test(s)) s += CJK_RE.test(s.slice(-1)) ? '。' : '.';
    // 日本語を含まない文（英語など）は、文の頭を大文字にする
    if (!CJK_RE.test(s)) s = s[0].toUpperCase() + s.slice(1);
    return s;
  }

  /**
   * 話した内容を整える
   * @param {string} text 音声認識・Whisper の結果
   * @returns {string} 整えた文（何も残らなければ空）
   */
  function tidy(text) {
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(tidyLine)
      .filter(Boolean)
      .join('\n');
  }

  /**
   * 指示の欄の今の文の後ろに、整えた文を足す（上書きはしない）
   * 今の文が日本語で終わり、足す文も日本語なら続けて書き、それ以外は改行してから足す
   */
  function append(current, spoken) {
    const add = tidy(spoken);
    const cur = String(current || '').replace(/\s+$/, '');
    if (!add) return String(current || '');
    if (!cur) return add;
    const joinInline = /[。．!?！？]$/.test(cur) && CJK_RE.test(cur.slice(-2)) && CJK_RE.test(add[0]);
    return `${cur}${joinInline ? '' : '\n'}${add}`;
  }

  /** 画面の言語（ja / en / es / fr / zh）から、ブラウザの音声認識に渡す言語タグを作る */
  function speechLang(lang) {
    return { ja: 'ja-JP', en: 'en-US', es: 'es-ES', fr: 'fr-FR', zh: 'zh-CN' }[lang] || 'ja-JP';
  }

  return { tidy, append, speechLang };
});
