// 時間の流れで見る画面（タイムライン）。横が時間、縦がタスク（またはエージェントごとのまとまり）。
// 走っていた時間・人待ち（承認／質問・レビュー待ち）の時間を帯で、マージ（完了）の時点を印で出す。
// 帯の計算は timeline-model.js。画面の部品（esc・icon・select・agentLabel など）は renderer.js のものを使う。
//
// 境界: window.TimelineView = { render() }
//   render()  #timelineView を今のボードの内容で描き直す
/* global $, state, esc, icon, select, agentLabel, agentOf, TimelineModel, viewTabs, allCards, repoColor, openCardInRepo, repoFolderName */
(function (root) {
  const i18n = typeof module === 'object' && module.exports ? require('./i18n.js') : root.I18n;
  const Model = typeof module === 'object' && module.exports ? require('./timeline-model.js') : root.TimelineModel;
  function tr(key, vars) {
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }
  const RANGE_KEY = 'agent-kanban.timeline.range';
  const GROUP_KEY = 'agent-kanban.timeline.group';
  // どのリポジトリのタスクを出すか（repo: 今のリポジトリ / all: タブで開いている全部のリポジトリ）
  const SCOPE_KEY = 'agent-kanban.timeline.scope';
  const normalizeScope = (v) => (v === 'all' ? 'all' : 'repo');
  // 全部のリポジトリを出せるか（タブが2つ以上。renderer.js の部品が読めないテストなどでは出さない）
  const canAll = () => typeof viewTabs === 'function' && typeof allCards === 'function' && viewTabs().length > 1;
  const repoDot = (path) => (typeof repoColor === 'function' && path ? `<span class="repo-dot" style="--repo:${repoColor(path)}" title="${esc(path)}"></span>` : '');
  const repoName = (path) => (typeof repoFolderName === 'function' ? repoFolderName(path) : String(path || ''));
  // カードを開く（全部のリポジトリを出しているときは、そのリポジトリのタブに切り替えてから）
  function openCard(id, repo) {
    if (repo && typeof openCardInRepo === 'function') return openCardInRepo(id, repo);
    return select(id);
  }

  const pad2 = (n) => String(n).padStart(2, '0');

  // 「1時間5分」「12分」「30秒未満」
  function fmtDur(ms) {
    const m = Math.round(Math.max(0, ms) / 60000);
    if (ms > 0 && m < 1) return tr('1分未満');
    const h = Math.floor(m / 60);
    const mm = m % 60;
    if (h && mm) return tr('{h}時間{m}分', { h, m: mm });
    if (h) return tr('{h}時間', { h });
    return tr('{m}分', { m: mm });
  }
  // 「12/17 09:05」（ローカル時刻）
  function fmtTime(t) {
    const d = new Date(t);
    return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  // 目盛りの文字。日の変わり目は日付、ほかは時刻
  function fmtTick(t) {
    const d = new Date(t);
    if (d.getHours() === 0) return `${d.getMonth() + 1}/${d.getDate()}`;
    return `${pad2(d.getHours())}:00`;
  }
  function phaseLabel(p) {
    if (p === 'run') return tr('走っていた');
    if (p === 'queue') return tr('順番待ち');
    if (p === 'approval') return tr('承認・質問の答え待ち');
    if (p === 'review') return tr('レビュー・マージ待ち');
    return p;
  }

  function load(key, normalize) {
    try {
      return normalize(localStorage.getItem(key));
    } catch {
      return normalize(null);
    }
  }
  function save(key, v) {
    try {
      localStorage.setItem(key, v);
    } catch {
      // 覚えられないだけなので、表示は止めない
    }
  }

  const pct = (t, from, to) => (((t - from) / (to - from)) * 100).toFixed(3);

  function bandsHtml(segs, from, to) {
    return segs
      .map((s) => {
        const left = pct(s.from, from, to);
        const width = Math.max(0.15, ((s.to - s.from) / (to - from)) * 100).toFixed(3);
        const tip = `${phaseLabel(s.p)}  ${tr('{from}〜{to}（{dur}）', { from: fmtTime(s.from), to: fmtTime(s.to), dur: fmtDur(s.to - s.from) })}${s.est ? tr('・記録が始まる前のため、おおまか') : ''}`;
        return `<span class="tl-band tl-${s.p}${s.est ? ' est' : ''}" style="left:${left}%;width:${width}%" title="${esc(tip)}"></span>`;
      })
      .join('');
  }
  function markerHtml(m, from, to) {
    if (!m) return '';
    const tip = `${m.kind === 'merge' ? tr('マージ') : tr('完了')}  ${fmtTime(m.at)}`;
    return `<span class="tl-marker tl-${m.kind}" style="left:${pct(m.at, from, to)}%" title="${esc(tip)}"></span>`;
  }
  function rowHtml(r, from, to, showRepo) {
    const wait = r.totals.wait ? `<span class="tl-row-wait" title="${esc(tr('人待ちの合計'))}">${esc(fmtDur(r.totals.wait))}</span>` : '';
    return `<div class="tl-row">
      <button class="tl-label" type="button" data-card="${esc(r.id)}" data-repo="${esc(r.repo || '')}" title="${esc(showRepo ? `${repoName(r.repo)} / ${r.title}` : r.title)}">${showRepo ? repoDot(r.repo) : ''}<span class="tl-label-title">${esc(r.title || tr('（無題）'))}</span>${wait}</button>
      <div class="tl-track">${bandsHtml(r.segs, from, to)}${markerHtml(r.marker, from, to)}</div>
    </div>`;
  }
  function axisHtml(from, to) {
    const ticks = Model.ticks(from, to)
      .map((t) => `<span class="tl-tick" style="left:${pct(t, from, to)}%">${esc(fmtTick(t))}</span>`)
      .join('');
    return `<div class="tl-row tl-axis"><span class="tl-label"></span><div class="tl-track">${ticks}</div></div>`;
  }
  function gridHtml(from, to) {
    return Model.ticks(from, to)
      .map((t) => `<span class="tl-gridline" style="left:${pct(t, from, to)}%"></span>`)
      .join('');
  }
  function legendHtml() {
    const item = (cls, label) => `<span class="tl-legend-item"><span class="tl-swatch ${cls}"></span>${esc(label)}</span>`;
    return `<div class="tl-legend">${item('tl-run', tr('走っていた'))}${item('tl-queue', tr('順番待ち'))}${item('tl-approval', tr('承認・質問の答え待ち'))}${item('tl-review', tr('レビュー・マージ待ち'))}${item('tl-merge-swatch', tr('マージ・完了'))}</div>`;
  }
  function summaryHtml(data, showRepo) {
    const t = data.totals;
    if (!data.rows.length) return '';
    const top = Model.topWaits(data.rows, 3);
    const topHtml = top.length
      ? `<div class="tl-top"><span class="muted">${esc(tr('人待ちが長かったタスク:'))}</span> ${top
          .map((r) => `<button class="tl-link" type="button" data-card="${esc(r.id)}" data-repo="${esc(r.repo || '')}">${showRepo ? repoDot(r.repo) : ''}${esc(r.title || tr('（無題）'))}</button> <span class="muted">${esc(fmtDur(r.totals.wait))}</span>`)
          .join(tr('、'))}</div>`
      : '';
    const share = t.run + t.wait > 0 ? Math.round((t.wait / (t.run + t.wait)) * 100) : 0;
    return `<div class="tl-summary">
      <div class="tl-stats">
        <span class="tl-stat"><b>${esc(fmtDur(t.run))}</b> ${esc(tr('走っていた'))}</span>
        <span class="tl-stat wait"><b>${esc(fmtDur(t.wait))}</b> ${esc(tr('人待ち'))}<span class="muted">${esc(tr('（承認・質問 {a} ／ レビュー・マージ {r}）', { a: fmtDur(t.approval), r: fmtDur(t.review) }))}</span></span>
        <span class="tl-stat"><b>${share}%</b> ${esc(tr('人待ちの割合'))}</span>
      </div>
      ${topHtml}
    </div>`;
  }

  function render() {
    const el = $('timelineView');
    if (!el) return;
    const all = canAll() && load(SCOPE_KEY, normalizeScope) === 'all';
    const cards = all ? allCards() : (state.board && state.board.cards) || [];
    const range = load(RANGE_KEY, Model.normalizeRange);
    let group = load(GROUP_KEY, Model.normalizeGroup);
    // リポジトリごとは、全部のリポジトリを出しているときだけ
    if (group === 'repo' && !all) group = 'task';
    const data = Model.build(cards, { range, group, agentOf });
    const { from, to } = data;
    const rangeBtns = Object.keys(Model.RANGES)
      .map((k) => {
        const label = k === '24h' ? tr('24時間') : k === '3d' ? tr('3日') : tr('7日');
        return `<button class="btn ghost small tl-seg${k === range ? ' active' : ''}" type="button" data-range="${k}" aria-pressed="${k === range}">${esc(label)}</button>`;
      })
      .join('');
    const scopeBtns = canAll()
      ? ['repo', 'all']
          .map((k) => {
            const on = (k === 'all') === all;
            const label = k === 'all' ? tr('全部のリポジトリ') : tr('今のリポジトリ');
            return `<button class="btn ghost small tl-seg${on ? ' active' : ''}" type="button" data-scope="${k}" aria-pressed="${on}">${esc(label)}</button>`;
          })
          .join('')
      : '';
    const groupBtns = Model.GROUPS.filter((g) => g !== 'repo' || all).map((g) => {
      const label = g === 'task' ? tr('タスクごと') : g === 'repo' ? tr('リポジトリごと') : tr('エージェントごと');
      return `<button class="btn ghost small tl-seg${g === group ? ' active' : ''}" type="button" data-group="${g}" aria-pressed="${g === group}">${esc(label)}</button>`;
    }).join('');

    let body;
    if (!data.rows.length) {
      body = `<div class="empty-state"><h2>${esc(tr('この期間に動いたタスクはありません'))}</h2><p>${esc(tr('タスクを動かすと、走っていた時間や人待ちの時間がここに帯で出ます。期間を広げると、前のタスクも見られます。'))}</p></div>`;
    } else {
      const nowLine = `<span class="tl-now" style="left:100%" title="${esc(tr('いま'))}"></span>`;
      let rows;
      if (group !== 'task') {
        rows = data.groups
          .map(
            (g) => `<div class="tl-group">
              <div class="tl-group-head">${group === 'repo' ? `${repoDot(g.repo)}${esc(repoName(g.repo))}` : esc(agentLabel(g.agent))}<span class="muted">${esc(tr('{n}件・走っていた {run}・人待ち {wait}', { n: g.rows.length, run: fmtDur(g.totals.run), wait: fmtDur(g.totals.wait) }))}</span></div>
              ${g.rows.map((r) => rowHtml(r, from, to, all && group !== 'repo')).join('')}
            </div>`
          )
          .join('');
      } else {
        rows = data.rows.map((r) => rowHtml(r, from, to, all)).join('');
      }
      body = `<div class="tl-chart">
        ${axisHtml(from, to)}
        <div class="tl-rows"><div class="tl-overlay"><span class="tl-label"></span><div class="tl-track">${gridHtml(from, to)}${nowLine}</div></div>${rows}</div>
      </div>`;
    }

    el.innerHTML = `<div class="sched-head tl-head">
        <div>
          <h2>${icon('timeline')}${esc(tr('タイムライン'))}</h2>
          <p class="muted">${esc(tr('タスクが走っていた時間と、人の承認やレビューを待って止まっていた時間を、時間の流れで並べます。'))}</p>
        </div>
        <div class="tl-controls">
          ${scopeBtns ? `<div class="tl-segs" role="group" aria-label="${esc(tr('表示するリポジトリ'))}">${scopeBtns}</div>` : ''}
          <div class="tl-segs" role="group" aria-label="${esc(tr('期間'))}">${rangeBtns}</div>
          <div class="tl-segs" role="group" aria-label="${esc(tr('並べ方'))}">${groupBtns}</div>
        </div>
      </div>
      ${legendHtml()}
      ${summaryHtml(data, all)}
      ${body}`;

    el.querySelectorAll('[data-range]').forEach((b) => {
      b.onclick = () => {
        save(RANGE_KEY, b.dataset.range);
        render();
      };
    });
    el.querySelectorAll('[data-scope]').forEach((b) => {
      b.onclick = () => {
        save(SCOPE_KEY, b.dataset.scope);
        render();
      };
    });
    el.querySelectorAll('[data-group]').forEach((b) => {
      b.onclick = () => {
        save(GROUP_KEY, b.dataset.group);
        render();
      };
    });
    el.querySelectorAll('[data-card]').forEach((b) => {
      b.onclick = () => openCard(b.dataset.card, b.dataset.repo);
    });
  }

  const api = { render, fmtDur, fmtTick };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TimelineView = api;
})(typeof self !== 'undefined' ? self : this);
