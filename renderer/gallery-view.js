// 成果物のギャラリー（その他 → 成果物のギャラリー）: タスクをまたいで、できた画像・GIF・動画と、撮った画面を一覧にする。
// 期間・タスク・種類・ファイル名で絞り込み、クリックで大きく見る（動画はその場で再生）。
// 一覧と中身はメインプロセス（src/gallery.js）から api.galleryList / api.galleryRead で受け取る（遠隔操作でもホストから届く）。
//
// 境界: window.GalleryView = { open(), filterItems(items, f, now), kindCounts(items), periodStart(period, now) }
// 画面の部品（openModal・closeModal・run・toast・esc・icon・fmtTime・select・card）は renderer.js のものを、関数の中でだけ使う
/* global api, $, esc, icon, openModal, closeModal, run, toast, fmtTime, select, card */
(function (root) {
  const i18n = typeof module === 'object' && module.exports ? require('./i18n.js') : root.I18n;
  function tr(key, vars) {
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }

  const KINDS = ['image', 'gif', 'video', 'screen'];
  const KIND_LABEL = { all: () => tr('すべて'), image: () => tr('画像'), gif: () => tr('GIF'), video: () => tr('動画'), screen: () => tr('画面') };
  const PERIODS = ['all', 'today', '7', '30'];
  const PERIOD_LABEL = { all: () => tr('いつでも'), today: () => tr('今日'), 7: () => tr('この7日'), 30: () => tr('この30日') };
  const DAY_MS = 24 * 60 * 60 * 1000;
  const PREF_KEY = 'galleryFilter';

  // 期間の始まり（ミリ秒）。'all' なら 0
  function periodStart(period, now = Date.now()) {
    if (period === 'today') {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    }
    const days = Number(period);
    return days > 0 ? now - days * DAY_MS : 0;
  }

  // 絞り込み。f = { period, cardId, kind, q }
  function filterItems(items, f = {}, now = Date.now()) {
    const from = periodStart(f.period || 'all', now);
    const q = String(f.q || '').trim().toLowerCase();
    return (items || []).filter((x) => {
      if (from && !(x.at >= from)) return false;
      if (f.cardId && x.cardId !== f.cardId) return false;
      if (f.kind && f.kind !== 'all' && x.kind !== f.kind) return false;
      if (q && ![x.name, x.path, x.cardTitle].some((s) => String(s || '').toLowerCase().includes(q))) return false;
      return true;
    });
  }

  function kindCounts(items) {
    const n = { all: 0, image: 0, gif: 0, video: 0, screen: 0 };
    for (const x of items || []) {
      n.all++;
      if (x.kind in n) n[x.kind]++;
    }
    return n;
  }

  function fmtSize(n) {
    if (n == null) return '';
    if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
    if (n >= 1024) return `${Math.round(n / 1024)}KB`;
    return `${n}B`;
  }

  function loadPrefs() {
    try {
      const p = JSON.parse(root.localStorage.getItem(PREF_KEY) || '{}');
      return { period: PERIODS.includes(p.period) ? p.period : 'all', kind: p.kind === 'all' || KINDS.includes(p.kind) ? p.kind : 'all' };
    } catch {
      return { period: 'all', kind: 'all' };
    }
  }
  function savePrefs(f) {
    try {
      root.localStorage.setItem(PREF_KEY, JSON.stringify({ period: f.period, kind: f.kind }));
    } catch {
      /* 保存できなくてもかまわない */
    }
  }

  function b64ToBlobUrl(data, type) {
    const bin = atob(data);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([buf], { type }));
  }

  // 開いているあいだだけ使う、読んだ中身の置き場（閉じたら blob の URL を片付ける）
  function makeCache() {
    const got = new Map(); // id → Promise<{ url?, tooBig?, error?, size, mediaType }>
    const urls = [];
    return {
      get(id) {
        if (!got.has(id)) {
          got.set(
            id,
            api
              .galleryRead(id)
              .then((r) => {
                if (!r || r.tooBig || !r.data) return { ...(r || {}), data: undefined };
                const url = b64ToBlobUrl(r.data, r.mediaType);
                urls.push(url);
                return { size: r.size, mediaType: r.mediaType, kind: r.kind, url };
              })
              .catch((err) => ({ error: err.message || String(err) })),
          );
        }
        return got.get(id);
      },
      clear() {
        for (const u of urls) URL.revokeObjectURL(u);
        urls.length = 0;
        got.clear();
      },
    };
  }

  // サムネイルを、同時に少しずつ読む
  function limiter(n) {
    let active = 0;
    const q = [];
    const next = () => {
      if (active >= n || !q.length) return;
      active++;
      const [fn, res] = q.shift();
      fn()
        .then(res, res)
        .finally(() => {
          active--;
          next();
        });
    };
    return (fn) => new Promise((res) => {
      q.push([fn, res]);
      next();
    });
  }

  function open() {
    const f = { ...loadPrefs(), cardId: '', q: '' };
    let data = null;
    let shown = [];
    const cache = makeCache();
    const limit = limiter(4);
    let observer = null;
    let onKey = null;

    openModal(
      `<h2>${tr('成果物のギャラリー')}</h2>
       <p class="muted small">${tr('タスクをまたいで、できた画像・GIF・動画と、エージェントが撮った画面を新しい順に出します。期間・タスク・種類で絞り込めます。')}</p>
       <div class="row gl-tools">
         <select id="glPeriod" title="${esc(tr('期間'))}">${PERIODS.map((p) => `<option value="${p}">${esc(PERIOD_LABEL[p]())}</option>`).join('')}</select>
         <select id="glCard" class="gl-card" title="${esc(tr('タスク'))}"></select>
         <input id="glQuery" type="search" class="gl-query" placeholder="${esc(tr('ファイル名で探す'))}" />
         <button class="btn small ghost" id="glReload" type="button">${tr('読み直す')}</button>
       </div>
       <div id="glKinds" class="gl-kinds" role="tablist"></div>
       <div id="glSummary" class="muted small gl-summary"></div>
       <div id="glGrid" class="gl-grid"><p class="muted small">${tr('成果物を集めています…')}</p></div>
       <div id="glViewer" class="gl-viewer hidden" role="dialog" aria-modal="true"></div>
       <div class="modal-actions"><button class="btn ghost" id="glClose">${tr('閉じる')}</button></div>`,
      () => {
        $('modalBox').classList.add('gallery-box');
        $('glPeriod').value = f.period;
        // モーダルが閉じたら、blob の URL と監視を片付ける
        const mo = new MutationObserver(() => {
          if (!$('modal').classList.contains('hidden') && $('glGrid')) return;
          mo.disconnect();
          if (onKey) document.removeEventListener('keydown', onKey, true);
          if (observer) observer.disconnect();
          cache.clear();
          $('modalBox').classList.remove('gallery-box');
        });
        mo.observe($('modal'), { attributes: true, attributeFilter: ['class'] });
        mo.observe($('modalBox'), { childList: true });

        const renderCards = () => {
          const sel = $('glCard');
          const cards = data ? data.cards : [];
          if (f.cardId && !cards.some((c) => c.id === f.cardId)) f.cardId = '';
          sel.innerHTML = `<option value="">${esc(tr('すべてのタスク'))}</option>${cards.map((c) => `<option value="${esc(c.id)}">${esc(`${c.chat ? tr('会話') + ': ' : ''}${c.title || c.id}`.slice(0, 80))} (${c.count})</option>`).join('')}`;
          sel.value = f.cardId;
        };

        const renderKinds = () => {
          const n = kindCounts(filterItems(data ? data.items : [], { ...f, kind: 'all' }));
          $('glKinds').innerHTML = ['all', ...KINDS]
            .map((k) => `<button type="button" role="tab" class="gl-kind ${f.kind === k ? 'on' : ''}" data-kind="${k}" aria-selected="${f.kind === k}">${esc(KIND_LABEL[k]())} <span class="muted">${n[k]}</span></button>`)
            .join('');
          $('glKinds').querySelectorAll('.gl-kind').forEach((b) => {
            b.onclick = () => {
              f.kind = b.dataset.kind;
              savePrefs(f);
              render();
            };
          });
        };

        const thumbHtml = (x, i) => {
          const ic = x.kind === 'video' ? 'play' : 'image';
          return `<button type="button" class="gl-tile" data-i="${i}" title="${esc(x.path || x.name)}">
            <span class="gl-thumb gl-k-${esc(x.kind)}" data-id="${esc(x.id)}"><span class="gl-ph">${icon(ic)}</span></span>
            <span class="gl-cap"><span class="gl-name">${esc(x.name)}</span>
            <span class="gl-meta muted">${esc(KIND_LABEL[x.kind] ? KIND_LABEL[x.kind]() : x.kind)} · ${esc(fmtTime(x.at))}</span>
            <span class="gl-task muted">${esc(x.cardTitle || '')}</span></span></button>`;
        };

        const fillThumb = (el) => {
          const id = el.dataset.id;
          const x = shown.find((s) => s.id === id);
          if (!x || el.dataset.loaded) return;
          el.dataset.loaded = '1';
          limit(() => cache.get(id)).then((r) => {
            if (!el.isConnected) return;
            if (r.error) el.innerHTML = `<span class="gl-ph" title="${esc(r.error)}">${icon('alert')}</span>`;
            else if (r.tooBig) el.innerHTML = `<span class="gl-ph">${icon(x.kind === 'video' ? 'play' : 'image')}<small>${esc(fmtSize(r.size))}</small></span>`;
            else if (x.kind === 'video') el.innerHTML = `<video src="${esc(r.url)}#t=0.1" muted preload="metadata"></video><span class="gl-play">${icon('play')}</span>`;
            else el.innerHTML = `<img src="${esc(r.url)}" alt="" loading="lazy" />`;
          });
        };

        const render = () => {
          const grid = $('glGrid');
          if (!grid || !data) return;
          renderCards();
          renderKinds();
          shown = filterItems(data.items, f);
          $('glSummary').textContent = tr('{n} 件（全部で {total} 件）', { n: shown.length, total: data.items.length }) + (data.truncated ? ` ${tr('多すぎるので、新しいものだけを出しています')}` : '');
          if (observer) observer.disconnect();
          if (!shown.length) {
            grid.innerHTML = `<p class="muted small">${data.items.length ? tr('条件に合う成果物はありません') : tr('（まだ成果物はありません。タスクが画像・GIF・動画を作ったり、画面を撮ったりすると、ここに出ます）')}</p>`;
            return;
          }
          grid.innerHTML = shown.map((x, i) => thumbHtml(x, i)).join('');
          observer = new IntersectionObserver(
            (ents) => {
              for (const e of ents) {
                if (!e.isIntersecting) continue;
                observer.unobserve(e.target);
                fillThumb(e.target);
              }
            },
            { root: grid, rootMargin: '200px' },
          );
          grid.querySelectorAll('.gl-thumb').forEach((el) => observer.observe(el));
          grid.querySelectorAll('.gl-tile').forEach((b) => {
            b.onclick = () => view(Number(b.dataset.i));
          });
        };

        const closeViewer = () => {
          const v = $('glViewer');
          if (!v) return;
          v.querySelectorAll('video').forEach((el) => el.pause());
          v.classList.add('hidden');
          v.innerHTML = '';
        };

        const view = async (i) => {
          const x = shown[i];
          const v = $('glViewer');
          if (!x || !v) return;
          const meta = [KIND_LABEL[x.kind] ? KIND_LABEL[x.kind]() : x.kind, fmtTime(x.at), x.size != null ? fmtSize(x.size) : '', x.fromBranch ? tr('ブランチの中のファイル') : ''].filter(Boolean).join(' · ');
          const canOpenTask = typeof card === 'function' && !!card(x.cardId);
          v.innerHTML = `<div class="gl-v-bar">
              <div class="gl-v-title"><b>${esc(x.name)}</b><span class="muted small">${esc(meta)}</span><span class="muted small">${esc(x.path && x.path !== x.name ? x.path : '')}</span><span class="small">${esc(x.cardTitle || '')}</span></div>
              <div class="gl-v-btns">
                <button class="btn small ghost" id="glPrev" type="button" ${i <= 0 ? 'disabled' : ''} aria-label="${esc(tr('前へ'))}">‹</button>
                <button class="btn small ghost" id="glNext" type="button" ${i >= shown.length - 1 ? 'disabled' : ''} aria-label="${esc(tr('次へ'))}">›</button>
                ${x.src === 'file' || x.src === 'vc' ? `<button class="btn small ghost" id="glReveal" type="button">${icon('folder')} ${tr('フォルダで表示')}</button>` : ''}
                ${canOpenTask ? `<button class="btn small ghost" id="glTask" type="button">${tr('タスクを開く')}</button>` : ''}
                <button class="btn small ghost" id="glBack" type="button" aria-label="${esc(tr('閉じる'))}">${icon('x')}</button>
              </div></div>
            <div class="gl-v-body"><p class="muted small">${tr('読み込んでいます…')}</p></div>`;
          v.classList.remove('hidden');
          $('glBack').onclick = closeViewer;
          $('glPrev').onclick = () => view(i - 1);
          $('glNext').onclick = () => view(i + 1);
          if ($('glReveal')) $('glReveal').onclick = () => run(() => api.galleryReveal(x.id));
          if ($('glTask'))
            $('glTask').onclick = () => {
              closeModal();
              select(x.cardId);
            };
          const r = await cache.get(x.id);
          const body = v.querySelector('.gl-v-body');
          if (!body || $('glViewer').classList.contains('hidden')) return;
          if (r.error) body.innerHTML = `<p class="muted small">${esc(r.error)}</p>`;
          else if (r.tooBig) body.innerHTML = `<p class="muted small">${esc(tr('大きいファイル（{size}）なので、ここでは出しません。「フォルダで表示」から開いてください。', { size: fmtSize(r.size) }))}</p>`;
          else if (x.kind === 'video') body.innerHTML = `<video src="${esc(r.url)}" controls autoplay></video>`;
          else body.innerHTML = `<img src="${esc(r.url)}" alt="${esc(x.name)}" />`;
        };

        const load = async () => {
          closeViewer();
          $('glGrid').innerHTML = `<p class="muted small">${tr('成果物を集めています…')}</p>`;
          cache.clear();
          const r = await run(() => api.galleryList());
          if (!r || !$('glGrid')) return;
          data = r;
          render();
        };

        $('glPeriod').onchange = () => {
          f.period = $('glPeriod').value;
          savePrefs(f);
          render();
        };
        $('glCard').onchange = () => {
          f.cardId = $('glCard').value;
          render();
        };
        let qTimer = null;
        $('glQuery').oninput = () => {
          clearTimeout(qTimer);
          qTimer = setTimeout(() => {
            f.q = $('glQuery').value;
            render();
          }, 150);
        };
        $('glReload').onclick = load;
        $('glClose').onclick = closeModal;
        // 大きく見ているあいだは、Esc で一覧に戻り（ダイアログは閉じない）、← → で前後へ
        onKey = (e) => {
          const v = $('glViewer');
          if (!v || v.classList.contains('hidden')) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopImmediatePropagation();
            closeViewer();
          } else if (e.key === 'ArrowLeft' && $('glPrev') && !$('glPrev').disabled) $('glPrev').click();
          else if (e.key === 'ArrowRight' && $('glNext') && !$('glNext').disabled) $('glNext').click();
        };
        document.addEventListener('keydown', onKey, true);
        load();
      },
    );
  }

  const GalleryView = { open, filterItems, kindCounts, periodStart, KINDS };
  if (typeof module === 'object' && module.exports) module.exports = GalleryView;
  else root.GalleryView = GalleryView;
})(typeof window !== 'undefined' ? window : globalThis);
