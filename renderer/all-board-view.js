// 全部のリポジトリを1枚で見るボード。タブで開いているリポジトリのカードを、共通の4つの列（Todo・実行中・レビュー・完了）に並べる。
// カードの左の帯と札は、リポジトリごとの色（all-board-model.js の colorsFor）。
// 列の中は「あなた待ち → 優先度の高い順 → 新しい順」。優先度はカードの上で変えられ、順番待ちには全部のリポジトリを通した順番を出す。
// カードを押すと、そのリポジトリのタブに切り替えて詳細を開く。
// 画面の部品（api・icon・esc・state・setView・badgeHtml・openCardInRepo など）は renderer.js のものを使う。
// このファイルは renderer.js のあとに読み込む。
//
// 境界: window.AllBoardView = { render() }
//   render()  #allBoardView を今のボードの内容で描き直す
/* global api, icon, esc, $, state, setView, toast, AllBoardModel, BoardColumns, Priority, badgeHtml, needsYou, elapsed, openCardInRepo, viewTabs, repoColor, allCards, globalRunning, MAX_REPO_TABS */
(function (root) {
  const i18n = root.I18n;
  function tr(key, vars) {
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }
  const M = () => root.AllBoardModel;
  const storage = () => {
    try {
      return root.localStorage || null;
    } catch {
      return null;
    }
  };
  const PRIORITY_SHORT = () => ({ high: tr('高'), normal: tr('中'), low: tr('低') });
  const STAGE_HINT = () => ({
    todo: tr('まだ始めていないタスクはありません'),
    running: tr('動いているタスクはありません'),
    review: tr('確かめるのを待っているタスクはありません'),
    done: tr('完了したタスクはまだありません'),
  });

  function priorityHtml(c) {
    const cur = Priority.clean(c.priority);
    const short = PRIORITY_SHORT();
    const opts = Priority.LEVELS.map((p) => `<option value="${p}"${p === cur ? ' selected' : ''}>${esc(short[p])}</option>`).join('');
    return `<select class="ab-prio prio-${cur}" data-ab-prio="${esc(c.id)}" title="${esc(tr('優先度（同時に動かす数の上限に達しているときは、全部のリポジトリを通して優先度の高いタスクから始めます）'))}" aria-label="${esc(tr('優先度'))}">${opts}</select>`;
  }

  function cardHtml(c, data) {
    const color = repoColor(c.repoPath);
    const name = M().folderName(c.repoPath);
    const order = data.queueOrder.get(c.id);
    const kids = data.childCount.get(c.id) || 0;
    const waiting = needsYou(c);
    const since = c.status === 'running' ? c.startedAt : null;
    return `<div class="ab-card s-${esc(c.status)}${waiting ? ' needs-you' : ''}" style="--repo:${color}" data-ab-open="${esc(c.id)}" data-repo="${esc(c.repoPath)}" tabindex="0" role="button" title="${esc(tr('{repo} のタブに切り替えて、このタスクを開きます', { repo: name }))}">
      <div class="ab-card-top">
        <span class="ab-repo" title="${esc(c.repoPath)}"><span class="ab-dot"></span>${esc(name)}</span>
        ${badgeHtml(c)}
        ${order ? `<span class="ab-order" title="${esc(tr('全部のリポジトリを通して、{n} 番目に始まります', { n: order }))}">${esc(tr('順番 {n}', { n: order }))}</span>` : ''}
        ${since ? `<span class="elapsed" data-since="${since}">${elapsed(since)}</span>` : ''}
      </div>
      <div class="ab-title">${esc(c.title || tr('(無題)'))}</div>
      <div class="ab-meta">
        ${c.status !== 'done' ? priorityHtml(c) : ''}
        ${kids ? `<span class="muted small">${icon('branch')}${esc(tr('サブタスク {n}', { n: kids }))}</span>` : ''}
        ${c.branch ? `<span class="muted small ab-branch" title="${esc(c.branch)}">${esc(c.branch.replace(/^agent\//, ''))}</span>` : ''}
      </div>
    </div>`;
  }

  function columnHtml(col, data) {
    const label = BoardColumns.stageLabel(col.stage);
    const body = col.cards.map((c) => cardHtml(c, data)).join('') || `<div class="col-empty"><span class="mo-hint">${esc(STAGE_HINT()[col.stage] || '')}</span></div>`;
    const more = col.more ? `<div class="ab-more muted small">${esc(tr('ほかに古い完了が {n} 件あります（各リポジトリのボードで見られます）', { n: col.more }))}</div>` : '';
    return `<section class="column ab-col" data-stage="${col.stage}">
      <header><span>${esc(label)}</span><span class="count">${col.cards.length + col.more}</span></header>
      <div class="cards">${body}${more}</div>
    </section>`;
  }

  function filterHtml(data) {
    return data.repos
      .map(
        (r) => `<button class="ab-filter${r.hidden ? ' off' : ''}" type="button" data-ab-filter="${esc(r.path)}" style="--repo:${repoColor(r.path)}" aria-pressed="${!r.hidden}" title="${esc(r.hidden ? tr('{path}\nクリックで、このリポジトリのカードを出します', { path: r.path }) : tr('{path}\nクリックで、このリポジトリのカードを隠します', { path: r.path }))}">
          <span class="ab-dot"></span><span class="ab-filter-name">${esc(r.name)}</span><span class="count">${r.total}</span>${r.attention ? `<span class="repo-tab-badge warn" title="${esc(tr('あなたの対応を待っているタスクが {n} 件あります', { n: r.attention }))}">${r.attention}</span>` : ''}
        </button>`
      )
      .join('');
  }

  function render() {
    const el = $('allBoardView');
    if (!el) return;
    const tabs = viewTabs();
    const repos = tabs.map((t) => t.path);
    const hidden = M().loadHidden(storage());
    const data = M().build(allCards(), { repos, hidden });
    const max = Number(state.board.settings.maxParallel) || 1;
    const head = `<div class="sched-head ab-head">
        <div>
          <h2>${icon('layers')}${esc(tr('全部のリポジトリ'))}</h2>
          <p class="muted">${esc(tr('タブで開いているリポジトリのタスクを、1枚のボードにまとめて見ます。カードを押すと、そのリポジトリのタブで開きます。'))}</p>
        </div>
        <div class="ab-stats">
          <span class="ab-stat" title="${esc(tr('同時に動かす数の上限は、全部のリポジトリで共有します'))}">${esc(tr('実行中 {running}/{max}', { running: globalRunning(), max }))}</span>
          ${data.attention ? `<button class="btn small ab-inbox" type="button" data-ab-inbox>${icon('bell')}${esc(tr('あなた待ち {n} 件を片付ける', { n: data.attention }))}</button>` : ''}
        </div>
      </div>
      <div class="ab-filters" role="group" aria-label="${esc(tr('表示するリポジトリ'))}">${filterHtml(data)}</div>
      ${repos.length < 2 ? `<p class="muted small ab-hint">${esc(tr('タブの「＋」でほかのリポジトリを開くと、ここにまとめて並びます（タブは {n} つまで）。', { n: MAX_REPO_TABS }))}</p>` : ''}`;
    // 列の横スクロール位置を残す
    const prev = el.querySelector('.ab-board');
    const scroll = prev ? [prev.scrollLeft, [...prev.querySelectorAll('.cards')].map((x) => x.scrollTop)] : null;
    el.innerHTML = `${head}<div class="board ab-board" style="--cols:4">${data.columns.map((col) => columnHtml(col, data)).join('')}</div>`;
    if (scroll) {
      const b = el.querySelector('.ab-board');
      b.scrollLeft = scroll[0];
      b.querySelectorAll('.cards').forEach((x, i) => (x.scrollTop = scroll[1][i] || 0));
    }
  }

  let bound = false;
  function bind() {
    const el = $('allBoardView');
    if (!el || bound) return;
    bound = true;
    el.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('[data-ab-prio]')) return; // 優先度のセレクトを押しただけでは開かない
      const f = t.closest('[data-ab-filter]');
      if (f) {
        M().saveHidden(storage(), M().toggleHidden(M().loadHidden(storage()), f.dataset.abFilter));
        return render();
      }
      if (t.closest('[data-ab-inbox]')) return setView('inbox');
      const c = t.closest('[data-ab-open]');
      if (c) openCardInRepo(c.dataset.abOpen, c.dataset.repo);
    });
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const c = e.target.closest && e.target.closest('[data-ab-open]');
      if (!c || e.target !== c) return;
      e.preventDefault();
      openCardInRepo(c.dataset.abOpen, c.dataset.repo);
    });
    el.addEventListener('change', async (e) => {
      const s = e.target.closest('[data-ab-prio]');
      if (!s) return;
      try {
        await api.setPriority(s.dataset.abPrio, s.value);
      } catch (err) {
        toast((err && err.message) || String(err));
      }
    });
  }

  root.AllBoardView = {
    render() {
      bind();
      render();
    },
  };
})(typeof self !== 'undefined' ? self : this);
