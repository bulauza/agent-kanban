// 指示の入力の補助（画面）。判断は renderer/prompt-assist.js、ファイル・関数・Issue の候補はアプリ本体（prompt:refs）
// - 指示の欄で @ を打つと、ファイル名・関数名の候補を出す。選ぶと @src/foo.js / `name` (src/foo.js:12) を入れる
// - # を打つと、タスク・Issue の候補を出す。選ぶと #task-xxxx / #12 を入れ、送るときに詳しいことを最後に書き足す（expand）
// - エラーのログ・スタックトレースを貼り付けると、要点の行だけを入れて、全文はテキストファイルで添付する
//
// 境界: window.PromptAssistView = {
//   init(deps)          renderer.js の部品（api・esc・icon・toast・cards・enabled・statusLabel）を受け取る
//   bind(input, opts)   入力欄に付ける。opts: { cardId?: () => string|null, attach?: attachField の戻り値 }
//                       戻り値: { expand(text) → 送る文字, reset() }
// }
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PromptAssistView = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  const Assist = typeof module === 'object' && module.exports ? require('./prompt-assist.js') : root.PromptAssist;
  const i18n = typeof module === 'object' && module.exports ? require('./i18n.js') : root.I18n;
  function tr(key, vars) {
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }

  const FETCH_DELAY = 120;
  const MAX_SHOWN = 8; // 種類ごとに出す数
  let deps = null;
  let menu = null; // 候補の一覧（画面に1つ）
  let active = null; // 今、候補を出している入力欄の状態

  function init(d) {
    deps = d;
  }

  const on = () => !!deps && (!deps.enabled || deps.enabled());

  // テキストエリアの中のカーソルの位置（画面の座標）。同じ見た目の div を作って測る
  const MIRROR_PROPS = ['boxSizing', 'width', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize', 'lineHeight', 'fontFamily', 'textAlign', 'textTransform', 'textIndent', 'letterSpacing', 'wordSpacing', 'tabSize'];
  function caretRect(input, pos) {
    const doc = input.ownerDocument;
    const cs = root.getComputedStyle(input);
    const div = doc.createElement('div');
    for (const p of MIRROR_PROPS) div.style[p] = cs[p];
    Object.assign(div.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', top: '0', left: '-9999px' });
    div.textContent = input.value.slice(0, pos);
    const span = doc.createElement('span');
    span.textContent = input.value.slice(pos) || '.';
    div.appendChild(span);
    doc.body.appendChild(div);
    const r = input.getBoundingClientRect();
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4 || 18;
    const top = r.top + span.offsetTop - input.scrollTop;
    const left = r.left + span.offsetLeft - input.scrollLeft;
    div.remove();
    return { top: Math.min(Math.max(top, r.top), r.bottom - lh), left: Math.min(left, r.right - 20), height: lh };
  }

  function ensureMenu() {
    if (menu) return menu;
    menu = document.createElement('div');
    menu.className = 'pa-menu hidden';
    menu.setAttribute('role', 'listbox');
    // マウスで選ぶあいだ、入力欄から focus を外さない
    menu.addEventListener('mousedown', (e) => e.preventDefault());
    menu.addEventListener('click', (e) => {
      const row = e.target.closest('.pa-item');
      if (row && active) pick(active, Number(row.dataset.i));
    });
    document.body.appendChild(menu);
    return menu;
  }

  function hide() {
    if (menu) menu.classList.add('hidden');
    if (active) {
      active.items = [];
      active.trigger = null;
    }
    active = null;
  }

  function itemHtml(x, i, sel) {
    const { esc, icon } = deps;
    const cls = `pa-item${i === sel ? ' sel' : ''}`;
    if (x.kind === 'file') {
      const slash = x.path.lastIndexOf('/');
      return `<div class="${cls}" data-i="${i}" role="option">${icon('file')}<b>${esc(x.path.slice(slash + 1))}</b><span class="muted">${esc(slash >= 0 ? x.path.slice(0, slash + 1) : '')}</span></div>`;
    }
    if (x.kind === 'symbol') return `<div class="${cls}" data-i="${i}" role="option">${icon('zap')}<b class="mono">${esc(x.name)}</b><span class="muted">${esc(`${x.path}:${x.line}`)}</span></div>`;
    if (x.kind === 'task') return `<div class="${cls}" data-i="${i}" role="option">${icon('flag')}<b>${esc(x.card.title || '')}</b><span class="muted">${esc(`#task-${x.card.id}`)}${x.status ? ` · ${esc(x.status)}` : ''}</span></div>`;
    return `<div class="${cls}" data-i="${i}" role="option">${icon('note')}<b>${esc(x.issue.key)}</b><span>${esc(x.issue.title || '')}</span></div>`;
  }

  function draw(st) {
    const m = ensureMenu();
    if (!st.items.length) {
      if (st.loading) {
        m.innerHTML = `<div class="pa-empty muted">${deps.esc(tr('候補を探しています…'))}</div>`;
      } else {
        const hint = st.trigger.char === '@' ? tr('当てはまるファイル・関数がありません') : tr('当てはまるタスク・Issue がありません');
        m.innerHTML = `<div class="pa-empty muted">${deps.esc(hint)}</div>`;
      }
    } else {
      let html = '';
      let group = '';
      st.items.forEach((x, i) => {
        const g = { file: tr('ファイル名'), symbol: tr('関数・クラス'), task: tr('タスク'), issue: tr('Issue') }[x.kind];
        if (g !== group) html += `<div class="pa-group">${deps.esc(g)}</div>`;
        group = g;
        html += itemHtml(x, i, st.sel);
      });
      html += `<div class="pa-foot muted">${deps.esc(tr('↑↓ で選び、Enter / Tab で入れます（Esc で閉じる）'))}</div>`;
      m.innerHTML = html;
    }
    const r = caretRect(st.input, st.trigger.start);
    m.classList.remove('hidden');
    const h = m.offsetHeight;
    const w = m.offsetWidth;
    const below = r.top + r.height + 4;
    const top = below + h > root.innerHeight - 8 && r.top - h - 4 > 8 ? r.top - h - 4 : Math.min(below, root.innerHeight - h - 8);
    m.style.top = `${Math.max(8, top)}px`;
    m.style.left = `${Math.max(8, Math.min(r.left, root.innerWidth - w - 8))}px`;
    const sel = m.querySelector('.pa-item.sel');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }

  async function lookup(st) {
    const t = st.trigger;
    const seq = ++st.seq;
    const cardId = st.opts.cardId ? st.opts.cardId() : null;
    let items = [];
    if (t.char === '#') {
      const cards = (deps.cards ? deps.cards() : []).filter((c) => c.id !== cardId);
      const tasks = Assist.rank(t.query.replace(/^task-?/i, ''), cards, (c) => [c.id, c.title || '', c.branch || ''], MAX_SHOWN).map((c) => ({ kind: 'task', card: c, status: deps.statusLabel ? deps.statusLabel(c) : '' }));
      items = tasks;
      st.items = items;
      st.loading = true;
      st.sel = Math.min(st.sel, Math.max(0, items.length - 1));
      draw(st);
      const issues = await deps.api.promptRefs({ kind: 'issues', query: t.query, cardId, limit: MAX_SHOWN }).catch(() => []);
      if (seq !== st.seq || active !== st) return;
      items = [...tasks, ...(issues || []).map((x) => ({ kind: 'issue', issue: x }))];
    } else {
      st.loading = true;
      if (!st.items.length) draw(st);
      const [files, symbols] = await Promise.all([
        deps.api.promptRefs({ kind: 'files', query: t.query, cardId, limit: MAX_SHOWN }).catch(() => []),
        t.query.length >= 2 ? deps.api.promptRefs({ kind: 'symbols', query: t.query, cardId, limit: MAX_SHOWN }).catch(() => []) : [],
      ]);
      if (seq !== st.seq || active !== st) return;
      items = [...(files || []).map((p) => ({ kind: 'file', path: p })), ...(symbols || []).map((s) => ({ kind: 'symbol', ...s }))];
    }
    st.loading = false;
    st.items = items;
    st.sel = Math.min(st.sel, Math.max(0, items.length - 1));
    draw(st);
  }

  function insert(input, start, end, text) {
    input.focus();
    input.setSelectionRange(start, end);
    // 元に戻す（Ctrl/⌘ + Z）が効くように、打ったのと同じ形で入れる
    let ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch {
      ok = false;
    }
    if (!ok) {
      input.setRangeText(text, start, end, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function pick(st, i) {
    const x = st.items[i];
    if (!x) return;
    const t = st.trigger;
    let token;
    if (x.kind === 'file') token = Assist.fileToken(x.path);
    else if (x.kind === 'symbol') token = Assist.symbolToken(x);
    else if (x.kind === 'task') token = Assist.taskToken(x.card);
    else {
      token = x.issue.key;
      if (!st.issues.some((it) => it.token === token)) st.issues.push({ token, key: x.issue.key, title: x.issue.title, url: x.issue.url });
    }
    const after = st.input.value.slice(t.end, t.end + 1);
    hide();
    st.suppress = true;
    insert(st.input, t.start, t.end, after && /\s/.test(after) ? token : `${token} `);
    st.suppress = false;
  }

  // 貼り付けたログを要点だけにする（添付できないときは、そのまま貼る）
  function foldLog(st, e) {
    const cd = e.clipboardData;
    if (!cd || (cd.files && cd.files.length)) return;
    const text = cd.getData('text/plain');
    if (!text || !Assist.looksLikeLog(text)) return;
    const attach = st.opts.attach;
    if (!attach || !attach.addText) return;
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
    const name = `pasted-log-${stamp}.txt`;
    if (!attach.addText(name, text)) return;
    e.preventDefault();
    const sum = Assist.summarizeLog(text);
    const block = `${tr('（貼り付けたログ {total} 行の要点です。全文は添付の {name} にあります）', { total: sum.total, name })}\n\`\`\`text\n${sum.text}\n\`\`\`\n`;
    const start = st.input.selectionStart;
    insert(st.input, start, st.input.selectionEnd, block);
    showFoldNote(st, { start, block, text, name, total: sum.total, kept: sum.kept });
  }

  // 「元のまま貼る」: 要点の代わりに全文を入れ、添付を外す
  function showFoldNote(st, f) {
    const { esc } = deps;
    // 送信ボタンと並んだ欄（追加の指示）は、その行の下に出す
    const anchor = st.input.closest('.composer') || st.input;
    let note = anchor.nextElementSibling && anchor.nextElementSibling.classList.contains('pa-fold') ? anchor.nextElementSibling : null;
    if (!note) {
      note = document.createElement('div');
      note.className = 'pa-fold';
      anchor.insertAdjacentElement('afterend', note);
    }
    note.innerHTML = `<span>${esc(tr('ログ {total} 行を要点の {kept} 行にまとめ、全文を「{name}」で添付しました', { total: f.total, kept: f.kept, name: f.name }))}</span><button type="button" class="btn small ghost" data-pa="raw">${esc(tr('元のまま貼る'))}</button><button type="button" class="icon" data-pa="close" title="${esc(tr('閉じる'))}">✕</button>`;
    clearTimeout(note._timer);
    const close = () => note.remove();
    note._timer = setTimeout(close, 15000);
    note.querySelector('[data-pa="close"]').onclick = close;
    note.querySelector('[data-pa="raw"]').onclick = () => {
      const v = st.input.value;
      const at = v.indexOf(f.block, Math.max(0, f.start - 50));
      if (at >= 0) insert(st.input, at, at + f.block.length, f.text);
      else insert(st.input, st.input.selectionStart, st.input.selectionEnd, f.text);
      if (st.opts.attach.removeByName) st.opts.attach.removeByName(f.name);
      close();
    };
  }

  function bind(input, opts = {}) {
    if (!input) return { expand: (s) => s, reset() {} };
    const st = { input, opts, trigger: null, items: [], sel: 0, seq: 0, loading: false, issues: [], timer: null, suppress: false };
    const refresh = () => {
      if (!on() || st.suppress) return;
      const t = input.selectionStart === input.selectionEnd ? Assist.findTrigger(input.value, input.selectionStart) : null;
      if (!t) {
        if (active === st) hide();
        return;
      }
      const changed = !st.trigger || st.trigger.start !== t.start || st.trigger.query !== t.query;
      if (active && active !== st) hide();
      active = st;
      st.trigger = t;
      if (!changed) return;
      st.sel = 0;
      clearTimeout(st.timer);
      st.timer = setTimeout(() => lookup(st).catch(() => {}), FETCH_DELAY);
    };
    input.addEventListener('input', refresh);
    input.addEventListener('click', refresh);
    input.addEventListener('keyup', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') refresh();
    });
    input.addEventListener('blur', () => {
      if (active === st) hide();
    });
    // 候補を出しているあいだは、↑↓・Enter・Tab・Esc を候補の操作に使う（送信のキーより先に受け取る）
    input.addEventListener(
      'keydown',
      (e) => {
        if (active !== st || !st.trigger || e.isComposing || e.keyCode === 229) return;
        const n = st.items.length;
        const stop = () => {
          e.preventDefault();
          e.stopImmediatePropagation();
        };
        if (e.key === 'Escape') {
          stop();
          hide();
        } else if (e.key === 'ArrowDown' && n) {
          stop();
          st.sel = (st.sel + 1) % n;
          draw(st);
        } else if (e.key === 'ArrowUp' && n) {
          stop();
          st.sel = (st.sel - 1 + n) % n;
          draw(st);
        } else if ((e.key === 'Enter' || e.key === 'Tab') && n && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
          stop();
          pick(st, st.sel);
        }
      },
      true,
    );
    input.addEventListener('paste', (e) => {
      if (on()) foldLog(st, e);
    });
    return {
      // 送る文字: 指示の中のタスク・選んだ Issue の詳しいことを最後に書き足す
      expand(text) {
        if (!on()) return text;
        return Assist.expandRefs(text, {
          cards: deps.cards ? deps.cards() : [],
          issues: st.issues,
          statusLabel: deps.statusLabel,
          labels: { head: tr('参照（指示の中の # で指したもの）'), status: tr('状態'), branch: tr('ブランチ'), worktree: 'worktree', pr: 'PR', prompt: tr('指示'), last: tr('最後の報告') },
        });
      },
      reset() {
        st.issues = [];
        if (active === st) hide();
      },
    };
  }

  // 画面の大きさが変わった・スクロールしたら、候補は閉じる（位置がずれるため）
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('resize', hide);
    root.addEventListener('scroll', (e) => {
      // 打っているうちに入力欄そのものが送られる（スクロールする）ときは閉じない
      if (menu && !menu.contains(e.target) && !(active && e.target === active.input)) hide();
    }, true);
  }

  return { init, bind, hide };
});
