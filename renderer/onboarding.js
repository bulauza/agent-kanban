// 初めて使う人の案内。
// 1) 「ようこそ」のダイアログで、git・gh・エージェントの CLI が入っているか・ログインしているかを確かめる
// 2) 練習用の小さなリポジトリを作り、「タスクを作る → 承認 → 差分を見る → マージ」を、吹き出しで案内しながら一通り体験してもらう
// 何をどこに出すか（stepOf / TARGETS）は画面に依らないので、テストから require して確かめる
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Onboarding = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const tr = (k, v) => (root.I18n ? root.I18n.tr(k, v) : k);
  const KEY = 'onboarding';

  // ---- 案内の段階（画面に依らない） ----
  // tour: { repo, cardId, sawDiff }, ctx: { repoPath, card, modalNew, selected, tab }
  function stepOf(tour, ctx) {
    if (!tour) return null;
    if (ctx.repoPath !== tour.repo) return 'away';
    const c = ctx.card;
    if (!tour.cardId || !c) return ctx.modalNew ? 'submit' : 'create';
    if ((c.permissions || []).length) return 'approve';
    if (c.status === 'done') return 'finish';
    if (c.status === 'todo') return 'start';
    if (c.status === 'running' || c.status === 'queued') return ctx.selected === c.id ? 'watch' : 'open';
    if (c.status === 'review' || c.status === 'failed') {
      if (c.mergeQueue) return 'watch';
      if (ctx.selected !== c.id) return 'open';
      if (!tour.sawDiff) return 'diff';
      return c.status === 'failed' ? 'failed' : 'merge';
    }
    return 'watch';
  }

  // 段階ごとの、吹き出しを向ける部品（見つからなければ画面の真ん中に出す）と番号
  const TARGETS = {
    create: { sel: '#newBtn', num: 1 },
    submit: { sel: '#nOk', num: 1 },
    start: { sel: '[data-act="start"]', num: 1 },
    open: { sel: 'card', num: 2 },
    watch: { sel: '#tabs [data-tab="chat"]', num: 2 },
    approve: { sel: '.perm .allow', num: 2 },
    diff: { sel: '#tabs [data-tab="diff"]', num: 3 },
    failed: { sel: '#followInput', num: 3 },
    merge: { sel: '[data-act="merge"], [data-act="pr"]', num: 4 },
    finish: { sel: null, num: 4 },
    away: { sel: null, num: 0 },
  };

  function messageOf(step) {
    switch (step) {
      case 'create': return tr('まずは「新しいタスク」を押して、練習のタスクを作りましょう。指示の文は入れておきます。');
      case 'submit': return tr('エージェントへの指示です。中身を確かめて「作成」を押すと、このタスク専用の worktree でエージェントが動き出します。');
      case 'start': return tr('タスクができました。カードを開いて「開始」を押すと動き出します。');
      case 'open': return tr('カードを押すと、右にタスクの詳しい様子が開きます。');
      case 'watch': return tr('エージェントが作業しています。「チャット」で返事を、カードのロボットで進み具合を見られます。コマンドを動かすときは承認を求めてくるので、少し待ちましょう。');
      case 'approve': return tr('承認待ちです。エージェントが動かそうとしているコマンドを確かめて、よければ「許可」を押します。');
      case 'diff': return tr('作業が終わり、レビュー待ちになりました。「差分」タブで、変わったところを確かめましょう。');
      case 'failed': return tr('うまくいかなかったようです。チャットで理由を確かめ、ここから追加の指示を送るとやり直せます。差分がよければ、そのままマージもできます。');
      case 'merge': return tr('変更がよければ「マージ…」を押して、main ブランチに取り込みます。worktree とブランチは片付けられます。');
      case 'finish': return tr('おつかれさまでした！ タスクを作る → 承認 → 差分を見る → マージ を一通り体験しました。次は自分のリポジトリで試してみましょう。');
      case 'away': return tr('練習用リポジトリのタブに戻ると、案内の続きが出ます。');
      default: return '';
    }
  }

  // ---- 保存（このパソコンだけ） ----
  function load() {
    try {
      return JSON.parse(root.localStorage.getItem(KEY) || '{}') || {};
    } catch {
      return {};
    }
  }
  function save(v) {
    try {
      root.localStorage.setItem(KEY, JSON.stringify(v));
    } catch {
      /* 覚えられないだけ */
    }
  }
  const data = () => load();
  const patch = (p) => save({ ...load(), ...p });

  // 初めての起動か（案内をまだ見ておらず、開いたことのあるリポジトリもない）
  function isFirstRun(settings, saved) {
    if (saved && saved.seen) return false;
    return !(settings && settings.repoPath) && !((settings && settings.recentRepoPaths) || []).length;
  }

  // ---- CLI の入れ方・ログインのしかた（コマンドは訳さない） ----
  const HINTS = {
    claude: { install: 'npm install -g @anthropic-ai/claude-code', login: 'claude  →  /login' },
    codex: { install: 'npm install -g @openai/codex', login: 'codex login' },
    gemini: { install: 'npm install -g @google/gemini-cli', login: 'gemini' },
    cursor: { install: 'curl https://cursor.com/install -fsS | bash', login: 'cursor-agent login' },
    copilot: { install: 'npm install -g @github/copilot', login: 'copilot  →  /login' },
    opencode: { install: 'npm install -g opencode-ai', login: 'opencode auth login' },
    amp: { install: 'npm install -g @sourcegraph/amp', login: 'export AMP_API_KEY=…' },
  };

  // 確かめた結果を、行（{ ok, warn, label, text, cmd }）にする。使う設定のエージェントと、入っているエージェントだけを並べる
  function statusRows(env, enabled) {
    const rows = [];
    if (!env) return rows;
    rows.push(env.git ? { ok: true, label: 'git', text: tr('入っています') } : { ok: false, label: 'git', text: tr('見つかりません。git を入れてから、アプリを起動し直してください。'), cmd: env.platform === 'darwin' ? 'xcode-select --install' : env.platform === 'win32' ? 'winget install Git.Git' : '' });
    const on = new Set(enabled || []);
    const agents = (env.agents || []).filter((a) => on.has(a.id) || a.path);
    for (const a of agents) {
      const h = HINTS[a.id] || {};
      if (!a.path) rows.push({ ok: false, label: a.label, text: tr('見つかりません。入れてからログインしてください。'), cmd: h.install || '' });
      else if (a.login === 'ok') rows.push({ ok: true, label: a.label, text: tr('入っています・ログインしています') });
      else if (a.login === 'no') rows.push({ ok: false, warn: true, label: a.label, text: tr('入っていますが、ログインしていません。ターミナルで次を実行してください。'), cmd: h.login || '' });
      else rows.push({ ok: true, warn: true, label: a.label, text: tr('入っています（ログインしているかは、タスクを動かすと分かります）') });
    }
    if (!agents.some((a) => a.path)) rows.push({ ok: false, label: tr('エージェント'), text: tr('エージェントの CLI が1つも見つかりません。どれか1つ（おすすめは Claude Code）を入れてログインしてください。') });
    const g = env.gh || {};
    rows.push(g.installed && g.loggedIn ? { ok: true, label: 'gh', text: tr('入っています・ログインしています（PR や Issue を使えます）') } : { ok: true, warn: true, label: tr('gh（なくても練習できます）'), text: g.installed ? tr('ログインしていません。PR や Issue を使うときに、設定の画面からログインできます。') : tr('入っていません。PR や Issue を使うときに、設定の画面から入れられます。') });
    return rows;
  }
  // 練習を始められるか（git と、ログインしていないとは言い切れないエージェントが1つ以上ある）
  function canPractice(env) {
    return !!(env && env.git && (env.agents || []).some((a) => a.path && a.login !== 'no'));
  }

  // ---- ここから画面 ----
  const doc = root.document;
  const $ = (id) => doc && doc.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ctx = {}; // renderer.js から受け取る関数（init で渡す）
  let timer = null;
  let lastKey = '';

  function init(c) {
    Object.assign(ctx, c);
  }

  // 「ようこそ」のダイアログ
  async function openWelcome() {
    patch({ seen: true });
    ctx.openModal(
      `<div class="onb-welcome">
        <h2>${tr('Worktree Kanban へようこそ')}</h2>
        <p>${tr('タスクごとに git worktree を作って、AI のエージェントを並べて動かすアプリです。まず、使う道具がそろっているかを確かめます。')}</p>
        <div id="onbStatus" class="onb-status"><p class="muted">${tr('確かめています…')}</p></div>
        <h3>${tr('練習用のリポジトリで試す')}</h3>
        <p class="muted small">${tr('小さなリポジトリを作り、「タスクを作る → 承認 → 差分を見る → マージ」を、吹き出しの案内に沿って一通り体験します（5分ほど）。作ったフォルダは、いつ消してもかまいません。')}</p>
        <p class="muted small" id="onbParent"></p>
        <div class="modal-actions">
          <button class="btn ghost" id="onbSkip">${tr('あとで')}</button>
          <button class="btn" id="onbRecheck">${tr('もう一度確かめる')}</button>
          <button class="btn primary" id="onbPractice" disabled>${tr('練習を始める')}</button>
        </div>
      </div>`,
      () => {
        $('onbSkip').onclick = ctx.closeModal;
        $('onbRecheck').onclick = () => refreshStatus();
        $('onbPractice').onclick = () => startPractice();
        refreshStatus();
        ctx.api.repoDefaultParent({ target: 'local' }).then((p) => {
          if (p && $('onbParent')) $('onbParent').textContent = tr('作る場所: {p}', { p });
        }, () => {});
      },
    );
  }

  async function refreshStatus() {
    const box = $('onbStatus');
    if (!box) return;
    box.innerHTML = `<p class="muted">${esc(tr('確かめています…'))}</p>`;
    let env;
    try {
      env = await ctx.api.onboardingCheck();
    } catch (err) {
      box.innerHTML = `<p class="upd-warn">${esc(err.message)}</p>`;
      return;
    }
    if (!$('onbStatus')) return; // 確かめているあいだに閉じた
    const rows = statusRows(env, ctx.enabledAgents());
    box.innerHTML = `<ul class="onb-list">${rows
      .map((r) => `<li class="${r.ok ? (r.warn ? 'onb-warn' : 'onb-ok') : 'onb-ng'}">${ctx.icon(r.ok && !r.warn ? 'checkCircle' : 'alert')}<div><b>${esc(r.label)}</b> <span>${esc(r.text)}</span>${r.cmd ? `<code>${esc(r.cmd)}</code>` : ''}</div></li>`)
      .join('')}</ul>`;
    const ok = canPractice(env);
    $('onbPractice').disabled = !ok;
    $('onbPractice').title = ok ? '' : tr('git とエージェントの CLI を入れてログインしてから、「もう一度確かめる」を押してください');
  }

  async function startPractice() {
    const parent = await ctx.api.repoDefaultParent({ target: 'local' }).catch(() => '');
    const r = await ctx.runBusy(tr('練習用のリポジトリを作っています…'), () => ctx.api.createPracticeRepo({ parent }));
    if (!r) return;
    ctx.closeModal();
    patch({ tour: { repo: r.dir, cardId: null, sawDiff: false, task: r.task } });
    start();
  }

  // ---- 吹き出し ----
  function start() {
    if (timer || !doc) return;
    timer = root.setInterval(update, 400);
    root.addEventListener('resize', update);
    update();
  }
  function stop() {
    if (timer) root.clearInterval(timer);
    timer = null;
    root.removeEventListener?.('resize', update);
    clearHighlight();
    $('coach')?.remove();
  }
  function quit() {
    patch({ tour: null });
    stop();
  }

  function clearHighlight() {
    doc.querySelectorAll('.coach-target').forEach((el) => el.classList.remove('coach-target'));
  }

  function visible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function currentStep(tour) {
    const st = ctx.state();
    let c = tour.cardId ? ctx.card(tour.cardId) : null;
    // 練習のタスクを消したら、作るところからやり直す
    // （作った直後はボードがまだ届いていないことがあるので、一度ボードで見えたものだけ）
    if (tour.cardId && !c && tour.cardSeen && st.board && st.board.settings.repoPath === tour.repo) {
      Object.assign(tour, { cardId: null, cardSeen: false, sawDiff: false });
      patch({ tour });
    } else if (c && !tour.cardSeen) {
      tour.cardSeen = true;
      patch({ tour });
    }
    const modalNew = !!$('nPrompt') && !$('modal').classList.contains('hidden');
    // 吹き出しのボタンを使わずに「新しいタスク」を開いたときも、練習の指示を入れておく
    if (modalNew && !tour.cardId && !$('nPrompt').value && !$('nPrompt').dataset.coachFilled && tour.task) {
      $('nPrompt').dataset.coachFilled = '1';
      $('nPrompt').value = tour.task.prompt || '';
      if ($('nTitle') && !$('nTitle').value) $('nTitle').value = tour.task.title || '';
    }
    // 自分で作ったときは、練習用リポジトリにできた最初のタスクを練習のタスクにする
    if (!tour.cardId && st.board && st.board.settings.repoPath === tour.repo) {
      const first = (st.board.cards || []).find((x) => !ctx.isChat(x));
      if (first) {
        Object.assign(tour, { cardId: first.id, cardSeen: true });
        patch({ tour });
        c = ctx.card(first.id);
      }
    }
    if (tour.cardId && st.selected === tour.cardId && st.tab === 'diff' && !tour.sawDiff) {
      tour.sawDiff = true;
      patch({ tour });
    }
    return stepOf(tour, { repoPath: st.board && st.board.settings.repoPath, card: c, modalNew, selected: st.selected, tab: st.tab });
  }

  function targetOf(step, tour) {
    const t = TARGETS[step];
    if (!t || !t.sel) return null;
    const cardEl = () => (tour.cardId ? doc.querySelector(`#board .card[data-id="${CSS.escape(tour.cardId)}"]`) : null);
    if (t.sel === 'card') return cardEl();
    // 承認はカードの上と詳細パネルの両方に出るので、見えている方。無ければカードに向ける
    return [...doc.querySelectorAll(t.sel)].find(visible) || cardEl();
  }

  function actionsOf(step, tour) {
    if (step === 'create') return `<button class="btn primary small" data-coach="new">${esc(tr('タスクを作る'))}</button>`;
    if (step === 'open' || step === 'start') return `<button class="btn primary small" data-coach="open">${esc(tr('カードを開く'))}</button>`;
    if (step === 'diff') return `<button class="btn primary small" data-coach="diff">${esc(tr('差分を開く'))}</button>`;
    if (step === 'finish') return `<button class="btn primary small" data-coach="own">${esc(tr('自分のリポジトリを開く'))}</button><button class="btn small" data-coach="quit">${esc(tr('閉じる'))}</button>`;
    return tour ? '' : '';
  }

  function update() {
    const saved = data();
    const tour = saved.tour;
    if (!tour) return stop();
    const step = currentStep(tour);
    if (step === 'finish' && !tour.finished) {
      patch({ tour: { ...tour, finished: true } });
      // 最初の実績（はじめの一歩）を記録する。取れなくても案内は続ける
      Promise.resolve(ctx.api.practiceDone && ctx.api.practiceDone()).catch(() => {});
    }
    let box = $('coach');
    if (!box) {
      box = doc.createElement('div');
      box.id = 'coach';
      box.className = 'coach';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-live', 'polite');
      doc.body.appendChild(box);
      box.addEventListener('click', onClick);
    }
    const target = targetOf(step, tour);
    // 中身は段階が変わったときだけ作り直す（ボタンを押している途中に消えないように）
    const key = `${step}|${root.I18n ? root.I18n.getLanguage() : ''}`;
    if (key !== lastKey) {
      lastKey = key;
      const num = TARGETS[step] ? TARGETS[step].num : 0;
      box.innerHTML = `<div class="coach-head">${num ? `<span class="coach-step">${esc(tr('ステップ {n} / 4', { n: num }))}</span>` : ''}<span class="coach-title">${esc(tr('練習'))}</span><button class="icon coach-close" data-coach="quit" title="${esc(tr('練習をやめる'))}" aria-label="${esc(tr('練習をやめる'))}">✕</button></div>
        <p>${esc(messageOf(step))}</p>
        <div class="coach-actions">${actionsOf(step, tour)}</div>
        <div class="coach-arrow"></div>`;
    }
    clearHighlight();
    // ダイアログの後ろの部品には向けない（ダイアログの中の部品だけ）
    const modalOpen = !$('modal').classList.contains('hidden');
    const usable = target && visible(target) && (!modalOpen || $('modal').contains(target));
    if (modalOpen && !usable) {
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    if (usable) target.classList.add('coach-target');
    place(box, usable ? target : null);
  }

  // 部品の下（入らなければ上・横）に置き、矢印を部品に向ける
  function place(box, target) {
    const W = root.innerWidth;
    const H = root.innerHeight;
    const bw = box.offsetWidth;
    const bh = box.offsetHeight;
    const gap = 12;
    box.classList.remove('below', 'above', 'center');
    if (!target) {
      box.classList.add('center');
      box.style.left = `${Math.round((W - bw) / 2)}px`;
      box.style.top = `${Math.round((H - bh) / 2)}px`;
      return;
    }
    const r = target.getBoundingClientRect();
    const below = r.bottom + gap + bh <= H - 8;
    const top = below ? r.bottom + gap : Math.max(8, r.top - gap - bh);
    const cx = r.left + r.width / 2;
    const left = Math.min(Math.max(8, cx - bw / 2), W - bw - 8);
    box.classList.add(below ? 'below' : 'above');
    box.style.left = `${Math.round(left)}px`;
    box.style.top = `${Math.round(top)}px`;
    box.style.setProperty('--arrow-x', `${Math.round(Math.min(Math.max(16, cx - left), bw - 16))}px`);
  }

  function onClick(e) {
    const b = e.target.closest('[data-coach]');
    if (!b) return;
    const tour = data().tour;
    const act = b.dataset.coach;
    if (act === 'quit') return quit();
    if (!tour) return;
    if (act === 'new') {
      const t = tour.task || {};
      ctx.newTask({
        title: t.title,
        prompt: t.prompt,
        onCreated: (id) => patch({ tour: { ...data().tour, cardId: id, cardSeen: false, sawDiff: false } }),
      });
    } else if (act === 'open') ctx.select(tour.cardId);
    else if (act === 'diff') {
      if (ctx.state().selected !== tour.cardId) ctx.select(tour.cardId);
      ctx.setTab('diff');
    } else if (act === 'own') {
      quit();
      ctx.chooseRepo();
    }
    lastKey = '';
    update();
  }

  // 起動したとき: 初めてなら「ようこそ」を出し、練習の途中なら吹き出しを続ける
  function boot(board) {
    const saved = data();
    if (saved.tour && !saved.tour.finished) return start();
    if (saved.tour && saved.tour.finished) {
      // 終えたあと閉じずにアプリを閉じたとき。実績の記録が届いていなかったときのために、もう一度送る（取っていれば何もしない）
      Promise.resolve(ctx.api && ctx.api.practiceDone && ctx.api.practiceDone()).catch(() => {});
      return patch({ tour: null });
    }
    if (isFirstRun(board && board.settings, saved)) openWelcome();
  }

  return { stepOf, TARGETS, messageOf, statusRows, canPractice, isFirstRun, HINTS, init, boot, openWelcome, start, stop, quit };
});
