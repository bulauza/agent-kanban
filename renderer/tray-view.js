// メニューバー（タスクトレイ）の小窓の画面（renderer/tray.html）。
// 走っている数・自分待ちの数と、自分待ちの承認・質問・仕様の確認を古い順に並べ、その場で答えられるようにする。
// 中身は本体（src/tray.js）が送る。並べ方・回答の作り方は src/tray-model.js、仕様の答えの文章は mobile/assets/board-model.js と同じ。
// 文字はすべて textContent で入れる（タスクの題名・コマンドを HTML として扱わない）。
/* global api, I18n, TrayModel, BoardModel */
(function () {
  const tr = (k, v) => I18n.tr(k, v);
  const $ = (id) => document.getElementById(id);
  const AGENT_NAMES = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', gemini: 'Gemini', cursor: 'Cursor', opencode: 'OpenCode', copilot: 'Copilot', amp: 'Amp', pi: 'Pi', droid: 'Droid' };
  const who = (it) => AGENT_NAMES[it.agent] || it.agent || 'Claude';

  const view = { items: [], done: new Set(), toastTimer: null };

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(label, cls, onclick, title) {
    const b = el('button', `tr-btn ${cls || ''}`.trim(), label);
    b.type = 'button';
    if (title) b.title = title;
    b.onclick = onclick;
    return b;
  }

  function toast(msg) {
    $('trToast').textContent = msg || '';
    clearTimeout(view.toastTimer);
    if (msg) view.toastTimer = setTimeout(() => ($('trToast').textContent = ''), 4000);
  }

  // 片付けたものは先に消す。失敗したら戻して知らせる
  async function settle(it, node, fn, okMsg) {
    node.classList.add('busy');
    view.done.add(it.key);
    try {
      await fn();
      toast(okMsg);
      render();
    } catch (e) {
      view.done.delete(it.key);
      node.classList.remove('busy');
      toast((e && e.message) || String(e));
    }
  }

  function metaEl(it) {
    const m = el('div', 'tr-meta');
    const t = el('span', 'tr-task', it.title || tr('(無題)'));
    t.title = tr('メインの画面でこのタスクを開く');
    t.onclick = () => api.openMain(it.cardId).catch((e) => toast(e.message));
    m.append(t);
    if (it.repo) {
      const r = el('span', 'tr-repo', it.repo);
      r.title = it.repoPath;
      m.append(r);
    }
    return m;
  }

  function openBtn(it) {
    return button(tr('メインで開く'), 'link', () => api.openMain(it.cardId).catch((e) => toast(e.message)));
  }

  // 質問ひとつずつの選択肢と自由入力。picks() で answersFrom に渡す形を返す
  function questionsEl(name, questions) {
    const box = el('div', 'tr-qs');
    const reads = questions.map((q, i) => {
      const wrap = el('div', 'tr-q');
      const head = el('div', 'tr-q-head');
      if (q.header) head.append(el('span', 'tr-chip', q.header));
      head.append(document.createTextNode(q.question));
      wrap.append(head);
      const inputs = [];
      let other = null;
      if (q.options.length) {
        const opt = (value, label, desc) => {
          const l = el('label', 'tr-opt');
          const x = document.createElement('input');
          x.type = q.multiSelect ? 'checkbox' : 'radio';
          x.name = `${name}-${i}`;
          x.value = value;
          inputs.push(x);
          const s = el('span', null, label);
          if (desc) s.append(el('small', null, desc));
          l.append(x, s);
          return l;
        };
        for (const o of q.options) wrap.append(opt(o.label, o.label, o.description));
        wrap.append(opt('__other__', tr('その他'), ''));
        other = el('input', 'tr-other');
        other.placeholder = tr('自由に入力');
        other.oninput = () => {
          const o = inputs.find((x) => x.value === '__other__');
          if (o && other.value.trim()) o.checked = true;
        };
        wrap.append(other);
      } else {
        other = el('textarea', 'tr-other');
        other.rows = 2;
        other.placeholder = tr('自由に入力');
        wrap.append(other);
      }
      box.append(wrap);
      return () => ({ selected: inputs.filter((x) => x.checked).map((x) => x.value), other: other ? other.value : '' });
    });
    return { el: box, picks: () => reads.map((r) => r()) };
  }

  function permissionEl(it, node) {
    node.append(metaEl(it), el('div', 'tr-kind', tr('承認待ち: {toolName}', { toolName: it.toolName })));
    if (it.summary) node.append(el('div', 'tr-summary', it.summary));
    const answer = (decision, msg) => settle(it, node, () => api.answerPermission(it.cardId, it.reqId, decision, ''), msg);
    const actions = el('div', 'tr-actions');
    actions.append(button(tr('許可'), 'allow', () => answer('allow', tr('許可しました'))), button(tr('拒否'), 'deny', () => answer('deny', tr('拒否しました'))), openBtn(it));
    node.append(actions);
  }

  function questionEl(it, node) {
    node.append(metaEl(it), el('div', 'tr-kind', tr('{who} からの質問', { who: who(it) })));
    const f = questionsEl(`q-${it.reqId}`, it.questions);
    node.append(f.el);
    const actions = el('div', 'tr-actions');
    actions.append(
      button(tr('回答する'), 'primary', () => {
        const answers = TrayModel.answersFrom(it.questions, f.picks());
        const missing = TrayModel.missingAnswer(it.questions, answers);
        if (missing) return toast(tr('「{v}」にまだ答えていません', { v: missing.header || missing.question }));
        settle(it, node, () => api.answerQuestion(it.cardId, it.reqId, answers), tr('回答を送りました'));
      }),
      button(tr('答えずに続ける'), '', () => settle(it, node, () => api.answerQuestion(it.cardId, it.reqId, null), tr('そのまま続けてもらいます')), tr('{who} に、妥当だと思う方法で進めてもらいます', { who: who(it) })),
      openBtn(it),
    );
    node.append(actions);
  }

  function specEl(it, node) {
    node.append(metaEl(it), el('div', 'tr-kind', tr('仕様の質問（内容が詰まっていないので、開発を始める前の確認です）')));
    const f = questionsEl(`s-${it.cardId}`, it.questions);
    const note = el('textarea', 'tr-note');
    note.rows = 2;
    note.placeholder = tr('補足（任意）');
    node.append(f.el, note);
    const send = (auto) => {
      const answers = auto ? {} : TrayModel.answersFrom(it.questions, f.picks());
      const n = note.value.trim();
      if (!auto && !n && !Object.values(answers).some(Boolean)) return toast(tr('どれかの質問に答えてください（すべて任せるときは「おまかせで進める」）'));
      settle(it, node, () => api.sendSpec(it.cardId, BoardModel.specAnswerMessage(it.questions, answers, n, auto)), auto ? tr('おまかせで進めてもらいます') : tr('回答を送りました'));
    };
    const actions = el('div', 'tr-actions');
    actions.append(button(tr('回答して送る'), 'primary', () => send(false)), button(tr('おまかせで進める'), '', () => send(true), tr('答えていない質問は、妥当な案で決めてもらいます')), openBtn(it));
    node.append(actions);
  }

  function itemEl(it) {
    const node = el('section', `tr-item tr-${it.kind}`);
    node.dataset.key = it.key;
    if (it.kind === 'permission') permissionEl(it, node);
    else if (it.kind === 'question') questionEl(it, node);
    else specEl(it, node);
    return node;
  }

  // 中身が変わったものだけ作り直す（書きかけの答えを消さないため）
  function render() {
    const items = view.items.filter((it) => !view.done.has(it.key));
    for (const k of [...view.done]) if (!view.items.some((it) => it.key === k)) view.done.delete(k);
    const box = $('trList');
    const old = new Map([...box.children].map((n) => [n.dataset.key, n]));
    box.replaceChildren(...items.map((it) => old.get(it.key) || itemEl(it)));
    $('trEmpty').classList.toggle('hidden', items.length > 0);
    box.classList.toggle('hidden', items.length === 0);
  }

  function setState(st) {
    const n = (st && st.counts) || { running: 0, waiting: 0 };
    $('trRunning').textContent = tr('実行中 {n}', { n: n.running });
    $('trWaiting').textContent = tr('自分待ち {n}', { n: n.waiting });
    $('trWaiting').classList.toggle('on', n.waiting > 0);
    view.items = (st && st.items) || [];
    render();
  }

  $('trEmpty').textContent = tr('待っているものはありません');
  $('trOpenMain').textContent = tr('Worktree Kanban を開く');
  $('trOpenMain').onclick = () => api.openMain('').catch((e) => toast(e.message));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') api.close().catch(() => {});
  });
  api.onState(setState);
  api.state().then(setState, (e) => toast(e.message));
})();
