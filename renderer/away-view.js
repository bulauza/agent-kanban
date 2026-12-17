// 「留守のあいだ」の画面と、アプリに戻ったときにボードの上に出す帯。
// まとめの中身は away-model.js（メインプロセスが、開いているリポジトリのタブすべてから作る）。
// 画面の部品（api・icon・esc・state・setView・select など）は renderer.js のものを使う。
// このファイルは renderer.js のあとに読み込む。
//
// 境界: window.AwayView = {
//   render()     #awayView を描き直す（まとめを読み直す）
//   onReturn()   アプリに戻った・起動したときに呼ぶ。しばらく離れていて、何か起きていたら帯を出す
//   renderBanner() ボードの上の帯（#awayBanner）を描き直す
// }
/* global api, icon, esc, $, state, setView, select, switchRepoTab, toast, AwayModel, I18n */
(function (root) {
  const i18n = root.I18n;
  function tr(key, vars) {
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }
  const M = () => root.AwayModel;
  const storage = () => {
    try {
      return root.localStorage || null;
    } catch {
      return null;
    }
  };
  const TOUCH_MS = 30 * 1000;
  const GROUP_ICON = { waiting: 'bell', ci: 'alert', failed: 'alert', human: 'users', done: 'checkCircle', running: 'play' };

  const V = { summary: null, loading: false, seq: 0, banner: null, bannerClosed: false, timer: null };

  const folderName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p || '';
  function when(t) {
    const d = new Date(t);
    return d.toLocaleString(I18n.locale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function ago(t) {
    const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (s < 60) return tr('たった今');
    if (s < 3600) return tr('{n}分前', { n: Math.floor(s / 60) });
    if (s < 86400) return tr('{n}時間前', { n: Math.floor(s / 3600) });
    return tr('{n}日前', { n: Math.floor(s / 86400) });
  }

  // まとめを読む。古いホスト（away:summary を知らない）などで読めないときは、今のボードのカードだけでまとめる
  async function load() {
    const since = M().Seen.since(storage());
    try {
      return await api.awaySummary(since);
    } catch {
      return { ...M().summarize(state.board.cards, { since }), repos: [state.board.settings.repoPath || ''] };
    }
  }

  async function refresh() {
    const seq = ++V.seq;
    V.loading = !V.summary;
    if (state.view === 'away') draw();
    const s = await load();
    if (seq !== V.seq) return;
    V.summary = s;
    V.loading = false;
    if (state.view === 'away') draw();
  }

  // ボードが変わるたびに呼ばれるので、続けて来たらまとめて1回だけ読む
  function render() {
    if (!V.summary) draw();
    clearTimeout(V.timer);
    V.timer = setTimeout(refresh, V.summary ? 400 : 0);
  }

  function itemHtml(it, showRepo) {
    const repo = showRepo && it.repoPath ? `<span class="away-repo">${icon('folder')}${esc(folderName(it.repoPath))}</span>` : '';
    return `<li><button type="button" class="away-item k-${esc(it.kind)}" data-id="${esc(it.id)}" data-repo="${esc(it.repoPath)}">
      <span class="away-item-main">
        <span class="away-item-title">${it.isNew && it.kind !== 'running' ? `<span class="away-new">${esc(tr('新しく'))}</span>` : ''}${esc(it.title || tr('（無題）'))}</span>
        <span class="away-item-sub muted">${esc(it.reason)}${repo}</span>
      </span>
      <span class="away-item-time muted" title="${esc(new Date(it.at).toLocaleString(I18n.locale()))}">${it.at ? esc(ago(it.at)) : ''}</span>
    </button></li>`;
  }

  function draw() {
    const el = $('awayView');
    if (!el) return;
    const s = V.summary;
    const head = `<div class="away-head">
      <div>
        <h2>${icon('clock')}${esc(tr('留守のあいだ'))}</h2>
        <p class="muted small">${s ? esc(tr('{when}（{ago}）から今までのことを、対応してほしい順に並べています', { when: when(s.since), ago: ago(s.since) })) : ''}</p>
      </div>
      <div class="away-actions">
        <button type="button" class="btn ghost" id="awayReload" title="${esc(tr('読み直します'))}">${icon('refresh')}</button>
        <button type="button" class="btn" id="awayRead" title="${esc(tr('今の時刻から、次のまとめを数え直します'))}">${icon('check')}${esc(tr('ここまで見た'))}</button>
      </div>
    </div>`;
    if (!s) {
      el.innerHTML = `${head}<p class="muted pad">${esc(tr('読み込んでいます…'))}</p>`;
      bind();
      return;
    }
    const stats = M()
      .GROUPS.map((k) => {
        const n = s.counts[k] || 0;
        const fresh = s.newCounts[k] || 0;
        return `<a class="away-stat k-${k}${n ? '' : ' zero'}" href="#away-${k}">
          <span class="away-stat-n">${n}</span>
          <span class="away-stat-label">${esc(M().groupLabel(k))}</span>
          ${fresh && k !== 'running' && fresh !== n ? `<span class="away-stat-new">${esc(tr('うち新しく {n}', { n: fresh }))}</span>` : ''}
        </a>`;
      })
      .join('');
    const showRepo = (s.repos || []).length > 1;
    const groups = s.groups.length
      ? s.groups
          .map(
            (g) => `<section class="away-group k-${esc(g.key)}" id="away-${esc(g.key)}">
          <h3>${icon(GROUP_ICON[g.key] || 'note')}${esc(g.label)}<span class="away-count">${s.counts[g.key]}</span></h3>
          <ul class="away-list">${g.items.map((it) => itemHtml(it, showRepo)).join('')}</ul>
          ${g.more ? `<p class="muted small">${esc(tr('ほかに {n} 件あります', { n: g.more }))}</p>` : ''}
        </section>`,
          )
          .join('')
      : `<div class="empty-state"><h2>${esc(tr('前に見てから、新しい出来事はありません'))}</h2><p>${esc(tr('タスクが終わったり、あなたの対応が必要になったりすると、ここにまとまります。'))}</p></div>`;
    el.innerHTML = `${head}<p class="away-headline">${esc(M().headline(s))}</p><nav class="away-stats">${stats}</nav>${groups}`;
    bind();
  }

  function bind() {
    const el = $('awayView');
    const read = $('awayRead');
    if (read)
      read.onclick = () => {
        M().Seen.markRead(storage());
        hideBanner();
        V.summary = null;
        refresh();
        toast(tr('ここまで見たことにしました'), 'ok');
      };
    const reload = $('awayReload');
    if (reload) reload.onclick = () => refresh();
    el.querySelectorAll('.away-stat').forEach((a) => {
      a.onclick = (e) => {
        e.preventDefault();
        const target = el.querySelector(a.getAttribute('href'));
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    });
    el.querySelectorAll('.away-item').forEach((b) => {
      b.onclick = () => openItem(b.dataset.id, b.dataset.repo);
    });
  }

  // 別のリポジトリのタスクなら、そのタブに切り替えてから開く
  async function openItem(id, repo) {
    const cur = state.board.settings.repoPath || '';
    if (repo && repo !== cur) {
      const tab = (state.board.repoTabs || []).find((t) => t && t.path === repo);
      await switchRepoTab(repo, tab ? !!tab.remote : undefined);
    }
    if ((state.board.cards || []).some((c) => c.id === id)) select(id);
    else toast(tr('このタスクはボードから無くなりました'));
  }

  // ---- ボードの上の帯 ----
  function hideBanner() {
    V.banner = null;
    renderBanner();
  }
  function renderBanner() {
    const el = $('awayBanner');
    if (!el) return;
    const s = V.banner;
    if (!s || V.bannerClosed || state.view === 'away') {
      el.classList.add('hidden');
      return;
    }
    el.innerHTML = `<span>${icon('clock')}${esc(M().headline(s))}</span>
      <button class="btn small primary" type="button" id="awayOpen">${esc(tr('まとめを見る'))}</button>
      <button class="btn small ghost" type="button" id="awayLater">${esc(tr('閉じる'))}</button>`;
    el.classList.remove('hidden');
    $('awayOpen').onclick = () => setView('away');
    $('awayLater').onclick = () => {
      V.bannerClosed = true;
      renderBanner();
    };
  }

  async function onReturn() {
    const since = M().Seen.onReturn(storage());
    if (!since) return;
    V.summary = null;
    const s = await load();
    V.summary = s;
    if (state.view === 'away') return draw();
    V.bannerClosed = false;
    V.banner = s && s.hasNews ? s : null;
    renderBanner();
  }

  // 見ているあいだは、最後に見た時刻を進める（落ちても、だいたいの時刻が残る）
  const looking = () => !document.hidden && document.hasFocus();
  setInterval(() => looking() && M().Seen.touch(storage()), TOUCH_MS);
  root.addEventListener('blur', () => M().Seen.touch(storage()));
  root.addEventListener('focus', () => onReturn());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) M().Seen.touch(storage());
    else if (document.hasFocus()) onReturn();
  });

  root.AwayView = { render, onReturn, renderBanner };
})(typeof window !== 'undefined' ? window : globalThis);
