// まとめて探す検索の画面（上部の「検索」ボタン・⌘K / Ctrl+K）。
// 1つの欄から、カード・ADR・学んだこと・リポジトリの地図を探し、種類ごとに分けて出す。押すとカードの詳細や文書を開く
// 探すのはメインプロセス（src/search.js の 'search:query'）。ここでは欄と結果の表示だけ
//
// 境界: window.SearchView = {
//   init(deps)   renderer.js の部品（api・esc・icon・run・openModal・closeModal・openCard・board など）を受け取る
//   open()       検索の画面を開く
// }
// テストからは純粋な関数（markHtml・groupsHtml・isShortcut）を使う
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SearchView = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  const i18n = typeof module === 'object' && module.exports ? require('./i18n.js') : root.I18n;
  function tr(key, vars) {
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }
  const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const KINDS = ['card', 'adr', 'note', 'map'];
  const KIND_LABEL = () => ({ card: tr('カード'), adr: tr('設計の判断（ADR）'), note: tr('学んだこと'), map: tr('リポジトリの地図') });
  const KIND_ICON = { card: 'logo', adr: 'flag', note: 'bulb', map: 'folder' };
  const DEBOUNCE_MS = 200;

  let deps = null;
  // 開き直したときに、前の語と範囲を残す
  const st = { q: '', scope: 'current', result: null, seq: 0, timer: null, active: -1 };

  // 抜粋の文に、当たったところの印（<mark>）を付ける
  function markHtml(text, marks) {
    const s = String(text || '');
    let out = '';
    let at = 0;
    for (const [a, b] of Array.isArray(marks) ? marks : []) {
      if (!(a >= at && b > a && b <= s.length)) continue;
      out += escHtml(s.slice(at, a)) + `<mark>${escHtml(s.slice(a, b))}</mark>`;
      at = b;
    }
    return out + escHtml(s.slice(at));
  }

  // 結果の題名にも、語に当たるところの印を付ける（大文字小文字・全角半角は無視）
  function titleHtml(title, terms) {
    const s = String(title || '');
    const marks = [];
    let norm = '';
    const map = [];
    let i = 0;
    for (const ch of s) {
      const n = ch.normalize('NFKC').toLowerCase();
      for (let k = 0; k < n.length; k++) map.push(i);
      norm += n;
      i += ch.length;
    }
    map.push(s.length);
    for (const t of terms || []) {
      for (let at = norm.indexOf(t); t && at >= 0; at = norm.indexOf(t, at + t.length)) marks.push([map[at], map[at + t.length]]);
    }
    marks.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const m of marks) {
      const last = merged[merged.length - 1];
      if (last && m[0] <= last[1]) last[1] = Math.max(last[1], m[1]);
      else merged.push([...m]);
    }
    return markHtml(s, merged);
  }

  const folderName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p || '');

  function metaOf(it, { multi, statusLabel, timeAgo }) {
    const bits = [];
    if (multi && it.repoPath) bits.push(folderName(it.repoPath));
    if (it.kind === 'card') {
      if (it.chat) bits.push(tr('会話'));
      else if (it.status && statusLabel) bits.push(statusLabel(it.status));
      if (it.time && timeAgo) bits.push(timeAgo(it.time));
    } else if (it.kind === 'adr') {
      bits.push(it.rel);
      if (it.date) bits.push(it.date);
    } else bits.push(it.line ? `${it.rel}:${it.line}` : it.rel);
    return bits.filter(Boolean).join(' · ');
  }

  // 種類ごとの結果の HTML。各行は data-si（並びの番号）で引く
  function groupsHtml(result, opts = {}) {
    const icon = opts.icon || (() => '');
    if (!result || !result.terms || !result.terms.length) return `<div class="muted small search-empty">${escHtml(tr('語を入れると、カード（題名・指示・会話）・ADR・学んだこと・リポジトリの地図をまとめて探します。空白で区切ると、すべての語を含むものだけを出します'))}</div>`;
    if (!result.total) return `<div class="muted small search-empty">${escHtml(tr('見つかりませんでした'))}</div>`;
    const labels = KIND_LABEL();
    const multi = (result.repos || []).length > 1;
    let n = 0;
    return KINDS.filter((k) => (result.groups[k] || []).length)
      .map((k) => {
        const list = result.groups[k];
        const more = (result.counts[k] || 0) - list.length;
        const rows = list
          .map((it) => {
            const i = n++;
            const ex = it.excerpt && it.excerpt.text ? `<div class="search-ex">${markHtml(it.excerpt.text, it.excerpt.marks)}</div>` : '';
            const title = it.kind === 'card' && it.issue && !String(it.title).includes(it.issue) ? `${it.issue} ${it.title}` : it.title;
            return `<button type="button" class="search-item" data-si="${i}"><div class="search-title">${titleHtml(title || it.rel, result.terms)}</div><div class="search-meta muted small">${escHtml(metaOf(it, { ...opts, multi }))}</div>${ex}</button>`;
          })
          .join('');
        return `<section class="search-group"><h3>${icon(KIND_ICON[k])}${escHtml(labels[k])} <span class="muted">${escHtml(String(result.counts[k]))}</span></h3>${rows}${more > 0 ? `<div class="muted small search-more">${escHtml(tr('ほかに {n} 件あります。語を足して絞り込んでください', { n: more }))}</div>` : ''}</section>`;
      })
      .join('');
  }

  // 結果を並び順の1列にする（data-si の番号と同じ順）
  function flatItems(result) {
    if (!result || !result.groups) return [];
    return KINDS.flatMap((k) => result.groups[k] || []);
  }

  // ⌘K（Mac）/ Ctrl+K（Windows・Linux）
  function isShortcut(e, isMac) {
    if (!e || e.altKey || e.shiftKey) return false;
    if (!(e.key === 'k' || e.key === 'K' || e.code === 'KeyK')) return false;
    return isMac ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey;
  }

  // ---------- 画面 ----------

  const $ = (id) => root.document.getElementById(id);

  function multiRepo() {
    const b = deps.board() || {};
    return (b.repoTabs || []).filter((t) => !!t.remote === !!activeTabRemote()).length > 1;
  }
  function activeTabRemote() {
    const t = ((deps.board() || {}).repoTabs || []).find((x) => x.active);
    return !!(t && t.remote);
  }

  function open() {
    const multi = multiRepo();
    if (!multi) st.scope = 'current';
    const scope = multi
      ? `<select id="searchScope" class="search-scope" title="${escHtml(tr('探すリポジトリ'))}"><option value="current"${st.scope === 'current' ? ' selected' : ''}>${escHtml(tr('今のリポジトリ'))}</option><option value="all"${st.scope === 'all' ? ' selected' : ''}>${escHtml(tr('開いているすべてのリポジトリ'))}</option></select>`
      : '';
    deps.openModal(
      `<div class="search-box">
        <h2>${deps.icon('search')}${escHtml(tr('検索'))}</h2>
        <div class="search-bar"><input id="searchQ" type="search" autocomplete="off" spellcheck="false" placeholder="${escHtml(tr('カード・ADR・学んだこと・地図を探す'))}" value="${escHtml(st.q)}" />${scope}</div>
        <div id="searchResults" class="search-results"></div>
      </div>`,
      () => {
        $('modalBox').classList.add('search-modal');
        const q = $('searchQ');
        q.focus();
        q.select();
        q.addEventListener('input', () => {
          st.q = q.value;
          schedule();
        });
        q.addEventListener('keydown', onKey);
        const sc = $('searchScope');
        if (sc) sc.addEventListener('change', () => {
          st.scope = sc.value;
          query();
        });
        $('searchResults').addEventListener('click', (e) => {
          const b = e.target.closest('[data-si]');
          if (b) choose(Number(b.dataset.si));
        });
        draw();
        if (st.q.trim()) query();
      },
    );
  }

  function schedule() {
    clearTimeout(st.timer);
    st.timer = setTimeout(query, DEBOUNCE_MS);
  }

  async function query() {
    clearTimeout(st.timer);
    const seq = ++st.seq;
    const q = st.q;
    if (!q.trim()) {
      st.result = null;
      return draw();
    }
    const r = await deps.run(() => deps.api.search({ q, scope: st.scope }));
    if (seq !== st.seq || !r) return; // 新しい語で探し直している
    st.result = r;
    st.active = flatItems(r).length ? 0 : -1;
    draw();
  }

  function draw() {
    const box = $('searchResults');
    if (!box) return;
    box.innerHTML = groupsHtml(st.result, { icon: deps.icon, statusLabel: deps.statusLabel, timeAgo: deps.timeAgo });
    highlight();
  }

  function highlight() {
    const box = $('searchResults');
    if (!box) return;
    box.querySelectorAll('[data-si]').forEach((b) => b.classList.toggle('active', Number(b.dataset.si) === st.active));
    const a = box.querySelector('.search-item.active');
    if (a && a.scrollIntoView) a.scrollIntoView({ block: 'nearest' });
  }

  function onKey(e) {
    const n = flatItems(st.result).length;
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' && n) {
      e.preventDefault();
      st.active = (st.active + 1) % n;
      highlight();
    } else if (e.key === 'ArrowUp' && n) {
      e.preventDefault();
      st.active = (st.active - 1 + n) % n;
      highlight();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (st.timer) query();
      else if (st.active >= 0) choose(st.active);
    }
  }

  async function choose(i) {
    const it = flatItems(st.result)[i];
    if (!it) return;
    if (it.kind === 'card') return deps.openCard(it.id, it.repoPath, st.result.current);
    const doc = await deps.run(() => deps.api.searchDoc({ repoPath: it.repoPath, kind: it.kind, rel: it.rel }));
    if (doc) showDoc(it, doc);
  }

  function showDoc(it, doc) {
    const labels = KIND_LABEL();
    const multi = (st.result && st.result.repos && st.result.repos.length > 1) || false;
    const body = String(doc.text || '').trim() ? deps.mdHtml(doc.text) : `<div class="muted small">${escHtml(tr('ファイルが空か、読めませんでした'))}</div>`;
    deps.openModal(
      `<div class="search-doc">
        <div class="search-doc-head"><button type="button" class="btn small ghost" id="searchBack">${escHtml(tr('← 検索に戻る'))}</button><span class="muted small">${escHtml(labels[it.kind])}${multi ? ` · ${escHtml(folderName(it.repoPath))}` : ''} · <code>${escHtml(doc.rel)}</code></span></div>
        <div class="search-doc-body">${body}</div>
      </div>`,
      () => {
        $('modalBox').classList.add('search-modal');
        $('searchBack').onclick = () => open();
        // 地図・学んだことは、当たったところの近くまで送る
        const terms = (st.result && st.result.terms) || [];
        const box = root.document.querySelector('.search-doc-body');
        if (!box || !terms.length) return;
        const target = [...box.querySelectorAll('h1,h2,h3,h4,h5,h6,li,p,td,pre')].find((el) => {
          const s = el.textContent.normalize('NFKC').toLowerCase();
          return (it.kind === 'map' && it.title ? s.includes(String(it.title).normalize('NFKC').toLowerCase()) : false) || terms.every((t) => s.includes(t));
        });
        if (target) {
          target.classList.add('search-hit');
          if (target.scrollIntoView) target.scrollIntoView({ block: 'center' });
        }
      },
    );
  }

  function init(d) {
    deps = d;
    const isMac = /Mac/i.test((root.navigator && root.navigator.platform) || '');
    root.document.addEventListener(
      'keydown',
      (e) => {
        if (!isShortcut(e, isMac)) return;
        // ターミナルの中の Ctrl+K（行の後ろを消す）は、そのままシェルに渡す
        if (!isMac && e.target && e.target.closest && e.target.closest('.xterm')) return;
        e.preventDefault();
        e.stopPropagation();
        const m = $('modal');
        const q = $('searchQ');
        if (q && m && !m.classList.contains('hidden')) return q.focus();
        if (m && !m.classList.contains('hidden') && !$('modalBox').classList.contains('search-modal')) return; // ほかのダイアログの上には開かない
        open();
      },
      true,
    );
  }

  return { init, open, markHtml, titleHtml, groupsHtml, flatItems, isShortcut };
});
