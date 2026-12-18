// メニューバー（タスクトレイ）の小窓の画面（renderer/tray.html）。
// 走っている数・自分待ちの数と、自分待ちの承認・質問・仕様の確認を古い順に並べ、その場で答えられるようにする。
// 中身は本体（src/tray.js）が送る。並べ方・回答の作り方は src/tray-model.js、仕様の答えの文章は mobile/assets/board-model.js と同じ。
// 文字はすべて textContent で入れる（タスクの題名・コマンドを HTML として扱わない）。アイコンはメインの画面と同じ renderer/icons.js の決まった SVG。
/* global api, I18n, TrayModel, BoardModel, icon, agentIcon */
(function () {
  const tr = (k, v) => I18n.tr(k, v);
  const $ = (id) => document.getElementById(id);
  const AGENT_NAMES = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', gemini: 'Gemini', cursor: 'Cursor', opencode: 'OpenCode', copilot: 'Copilot', amp: 'Amp', pi: 'Pi', droid: 'Droid' };
  const who = (it) => AGENT_NAMES[it.agent] || it.agent || 'Claude';
  const KIND = {
    permission: { icon: 'lock', label: () => tr('承認待ち') },
    question: { icon: 'question', label: () => tr('質問') },
    spec: { icon: 'note', label: () => tr('仕様の確認') },
  };
  const LEAVE_MS = 220; // 片付けたものが縮んで消えるまで

  const view = { items: [], done: new Set(), toastTimer: null };

  // 小窓の OS（Mac はすりガラスの背景にする）
  if (api.platform) document.documentElement.classList.add(`os-${api.platform}`);

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  // icons.js の SVG（中身は決まった文字列だけ）を DOM にする
  function svg(markup) {
    if (!markup || typeof DOMParser === 'undefined') return el('span', 'ic-none');
    const doc = new DOMParser().parseFromString(markup.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '), 'image/svg+xml');
    return document.importNode(doc.documentElement, true);
  }
  const ic = (name) => svg(typeof icon === 'function' ? icon(name) : '');
  function button(label, cls, onclick, opts = {}) {
    const b = el('button', `tr-btn ${cls || ''}`.trim(), label);
    b.type = 'button';
    if (opts.title) b.title = opts.title;
    if (opts.icon) b.prepend(ic(opts.icon));
    b.onclick = onclick;
    return b;
  }

  function toast(msg, kind) {
    const t = $('trToast');
    t.textContent = msg || '';
    t.classList.toggle('show', !!msg);
    t.classList.toggle('err', kind === 'err');
    clearTimeout(view.toastTimer);
    if (msg) view.toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
  }
  const fail = (e) => toast((e && e.message) || String(e), 'err');

  // 片付けたものは縮めて消す。失敗したら戻して知らせる
  async function settle(it, node, fn, okMsg) {
    node.classList.add('busy');
    try {
      await fn();
      view.done.add(it.key);
      node.classList.add('leaving');
      toast(okMsg);
      setTimeout(render, LEAVE_MS);
    } catch (e) {
      node.classList.remove('busy');
      fail(e);
    }
  }

  function headEl(it) {
    const k = KIND[it.kind] || KIND.spec;
    const head = el('div', 'tr-item-head');
    const badge = el('span', 'tr-badge', k.label());
    badge.prepend(ic(k.icon));
    head.append(badge);
    if (it.repo) {
      const r = el('span', 'tr-repo', it.repo);
      r.prepend(ic('folder'));
      r.title = it.repoPath;
      head.append(r);
    }
    const task = el('div', 'tr-task-row');
    const av = el('span', `tr-avatar ag-${it.agent}`);
    av.title = who(it);
    av.append(svg(typeof agentIcon === 'function' ? agentIcon(it.agent) : ''));
    const t = el('button', 'tr-task', it.title || tr('(無題)'));
    t.type = 'button';
    t.title = tr('メインの画面でこのタスクを開く');
    t.onclick = () => api.openMain(it.cardId).catch(fail);
    task.append(av, t);
    return [head, task];
  }

  function actionsEl(...buttons) {
    const a = el('div', 'tr-actions');
    a.append(...buttons);
    return a;
  }
  const openBtn = (it) => button(tr('メインで開く'), 'link', () => api.openMain(it.cardId).catch(fail), { icon: 'arrowRight' });

  // 質問ひとつずつの選択肢（丸いチップ）と自由入力。picks() で answersFrom に渡す形を返す
  function questionsEl(name, questions) {
    const box = el('div', 'tr-qs');
    const reads = questions.map((q, i) => {
      const wrap = el('div', 'tr-q');
      const head = el('div', 'tr-q-head');
      if (q.header) head.append(el('span', 'tr-chip', q.header));
      head.append(el('span', null, q.question));
      if (q.multiSelect && q.options.length) head.append(el('span', 'tr-multi', tr('（複数選べます）')));
      wrap.append(head);
      const inputs = [];
      let other = null;
      if (q.options.length) {
        const opts = el('div', 'tr-opts');
        const opt = (value, label, desc) => {
          const l = el('label', 'tr-opt');
          if (desc) l.title = desc;
          const x = document.createElement('input');
          x.type = q.multiSelect ? 'checkbox' : 'radio';
          x.name = `${name}-${i}`;
          x.value = value;
          inputs.push(x);
          l.append(x, el('span', null, label));
          return l;
        };
        for (const o of q.options) opts.append(opt(o.label, o.label, o.description));
        opts.append(opt('__other__', tr('その他'), ''));
        wrap.append(opts);
        other = el('input', 'tr-input tr-other');
        other.placeholder = tr('自由に入力');
        other.oninput = () => {
          const o = inputs.find((x) => x.value === '__other__');
          if (o && other.value.trim()) o.checked = true;
        };
        wrap.append(other);
      } else {
        other = el('textarea', 'tr-input tr-other');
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
    const tool = el('div', 'tr-tool');
    tool.append(el('span', 'tr-tool-name', it.toolName));
    node.append(tool);
    if (it.summary) node.append(el('pre', 'tr-code', it.summary));
    const answer = (decision, msg) => settle(it, node, () => api.answerPermission(it.cardId, it.reqId, decision, ''), msg);
    node.append(actionsEl(button(tr('許可'), 'primary', () => answer('allow', tr('許可しました')), { icon: 'check' }), button(tr('拒否'), 'danger', () => answer('deny', tr('拒否しました')), { icon: 'x' }), openBtn(it)));
  }

  function questionEl(it, node) {
    const f = questionsEl(`q-${it.reqId}`, it.questions);
    node.append(f.el);
    node.append(
      actionsEl(
        button(
          tr('回答する'),
          'primary',
          () => {
            const answers = TrayModel.answersFrom(it.questions, f.picks());
            const missing = TrayModel.missingAnswer(it.questions, answers);
            if (missing) return toast(tr('「{v}」にまだ答えていません', { v: missing.header || missing.question }), 'err');
            settle(it, node, () => api.answerQuestion(it.cardId, it.reqId, answers), tr('回答を送りました'));
          },
          { icon: 'send' },
        ),
        button(tr('答えずに続ける'), 'ghost', () => settle(it, node, () => api.answerQuestion(it.cardId, it.reqId, null), tr('そのまま続けてもらいます')), { title: tr('{who} に、妥当だと思う方法で進めてもらいます', { who: who(it) }) }),
        openBtn(it),
      ),
    );
  }

  function specEl(it, node) {
    const f = questionsEl(`s-${it.cardId}`, it.questions);
    const note = el('textarea', 'tr-input tr-note');
    note.rows = 2;
    note.placeholder = tr('補足（任意）');
    node.append(f.el, note);
    const send = (auto) => {
      const answers = auto ? {} : TrayModel.answersFrom(it.questions, f.picks());
      const n = note.value.trim();
      if (!auto && !n && !Object.values(answers).some(Boolean)) return toast(tr('どれかの質問に答えてください（すべて任せるときは「おまかせで進める」）'), 'err');
      settle(it, node, () => api.sendSpec(it.cardId, BoardModel.specAnswerMessage(it.questions, answers, n, auto)), auto ? tr('おまかせで進めてもらいます') : tr('回答を送りました'));
    };
    node.append(actionsEl(button(tr('回答して送る'), 'primary', () => send(false), { icon: 'send' }), button(tr('おまかせで進める'), 'ghost', () => send(true), { title: tr('答えていない質問は、妥当な案で決めてもらいます') }), openBtn(it)));
  }

  function itemEl(it) {
    const node = el('section', `tr-item tr-${it.kind}`);
    node.dataset.key = it.key;
    node.append(...headEl(it));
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
    $('trRunning').textContent = String(n.running);
    $('trWaiting').textContent = String(n.waiting);
    $('trRunStat').classList.toggle('on', n.running > 0);
    $('trWaitStat').classList.toggle('on', n.waiting > 0);
    view.items = (st && st.items) || [];
    render();
  }

  // 固定の部分
  $('trLogo').append(ic('logo'));
  $('trSub').textContent = tr('全部のリポジトリの承認と質問');
  $('trRunLabel').textContent = tr('実行中');
  $('trWaitLabel').textContent = tr('自分待ち');
  $('trEmptyIcon').append(ic('check'));
  $('trEmptyTitle').textContent = tr('すべて片付きました');
  $('trEmptyText').textContent = tr('エージェントが承認や答えを待つと、ここに並びます。');
  const open = $('trOpenMain');
  open.textContent = tr('Worktree Kanban を開く');
  open.append(ic('arrowRight'));
  open.onclick = () => api.openMain('').catch(fail);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') api.close().catch(() => {});
  });
  api.onState(setState);
  api.state().then(setState, fail);
})();
