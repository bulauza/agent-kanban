// ふだんの操作の手ざわり（カードの FLIP・ドラッグの持ち上げ・置いたときの弾み・閉じるときのフェード）
// - 強さは fx.js の Fx.level()（lively=にぎやか / subtle=控えめ / off=オフ。OS の reduced-motion はオフ）に合わせる
//   にぎやか: そのまま / 控えめ: 動きの量を半分 / オフ: 動かさない
// - CSS 側（motion.css）は html[data-fx] から --m（動きの倍率）を決めて、同じ倍率で動かす
// レンダラ（<script> で読み込む。グローバルの Motion）とテスト（require）の両方から使う。
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Motion = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  // 動きの倍率（にぎやか 1・控えめ 0.5・オフ 0）
  const SCALE = { lively: 1, subtle: 0.5, off: 0 };
  const scaleOf = (level) => (level in SCALE ? SCALE[level] : SCALE.subtle);
  const currentLevel = () => (root && root.Fx && typeof root.Fx.level === 'function' ? root.Fx.level() : 'subtle');
  const scale = () => scaleOf(currentLevel());

  // 持ち上げたときの傾き（度）
  const tiltOf = (level) => 3 * scaleOf(level);
  // FLIP の時間（ms）。控えめは短くする
  const flipMsOf = (level) => (level === 'lively' ? 420 : level === 'subtle' ? 260 : 0);

  /**
   * 前と後の位置から、FLIP で戻す量を出す（動かなくてよいときは null）
   * 控えめのときは、元の場所までの半分の所から動かす（動きの量を半分にする）
   */
  function flipDelta(before, after, s) {
    if (!before || !after || !s) return null;
    const dx = (before.left - after.left) * s;
    const dy = (before.top - after.top) * s;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return null;
    return { dx: Math.round(dx), dy: Math.round(dy) };
  }

  // カードの居場所（列・レーン・スプリントの段）。列を移ったかを見る
  function placeKey(el) {
    const col = el.closest && el.closest('[data-col]');
    const slot = el.closest && el.closest('[data-slot]');
    return [col ? col.dataset.col : '', col ? col.dataset.lane || '' : '', slot ? slot.dataset.slot : ''].join('|');
  }

  // 色をなめらかに移す部品（カードの左の帯とバッジ）
  const badgeOf = (el) => el.querySelector('.card-top > .badge');
  const colorsOf = (el) => {
    const cs = root.getComputedStyle(el);
    return { color: cs.color, bg: cs.backgroundColor };
  };

  /**
   * 描き直す前のカードの位置と色を覚える
   * @param {Element} container
   * @returns {{ rects: Map, colors: Map, places: Map, ids: Set } | null}
   */
  function snapshot(container) {
    if (!container || !scale()) return null;
    const rects = new Map();
    const colors = new Map();
    const places = new Map();
    for (const el of container.querySelectorAll('.card[data-id]')) {
      const id = el.dataset.id;
      if (rects.has(id)) continue;
      rects.set(id, el.getBoundingClientRect());
      places.set(id, placeKey(el));
      const b = badgeOf(el);
      colors.set(id, { cls: el.className, edge: root.getComputedStyle(el).borderLeftColor, badge: b ? { cls: b.className, ...colorsOf(b) } : null });
    }
    return { rects, colors, places, ids: new Set(rects.keys()) };
  }

  // 置いたカード（ドロップした場所から、新しい列へ吸い込まれるように動かして弾ませる）
  let landing = null;
  /**
   * ドロップしたことを覚える。次に別の列で描かれたとき、その位置から動かして弾ませる
   * @param {string} id
   * @param {string} fromPlace placeKey（ドラッグを始めた場所）
   * @param {{left:number, top:number}} rect ドロップしたときのカードの位置（画面の座標）
   */
  function expectLanding(id, fromPlace, rect) {
    landing = { id, fromPlace, rect, until: Date.now() + 6000 };
  }

  // 一度だけアニメを付ける（終わったら外す）
  function once(el, cls, ms) {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    const off = () => el.classList.remove(cls);
    el.addEventListener('animationend', off, { once: true });
    root.setTimeout(off, ms);
  }

  // 前の色から今の色へ transition で移す（要素は作り直されるので、前の色をいったん付けてから外す）。
  // 一度に付けて外す（ひとつずつだと、あとの transition: none が先の transition を止めてしまう）
  function carryColors(el, from) {
    const props = Object.keys(from).filter((p) => from[p]);
    if (!props.length) return;
    for (const p of props) el.style.setProperty(p, from[p]);
    el.style.transition = 'none';
    void el.offsetWidth;
    el.style.transition = '';
    for (const p of props) el.style.removeProperty(p);
  }

  /**
   * 描き直したあとに、前の位置から今の位置へ動かす（FLIP）。状態の色もなめらかに移す
   * @param {Element} container
   * @param {ReturnType<typeof snapshot>} before
   */
  function play(container, before) {
    const level = currentLevel();
    const s = scaleOf(level);
    if (!container || !before || !s) return;
    if (landing && landing.until < Date.now()) landing = null;
    const ms = flipMsOf(level);
    const els = [...container.querySelectorAll('.card[data-id]')];
    // 前の画面と1枚も重ならなければ（リポジトリや画面を切り替えたとき）、現れる動きは付けない
    const overlap = els.some((el) => before.ids.has(el.dataset.id));
    const seen = new Set();
    for (const el of els) {
      const id = el.dataset.id;
      if (seen.has(id)) continue;
      seen.add(id);
      const now = el.getBoundingClientRect();
      let from = before.rects.get(id);
      let land = false;
      if (landing && landing.id === id && placeKey(el) !== landing.fromPlace) {
        from = landing.rect;
        land = true;
        landing = null;
      }
      if (!from) {
        if (overlap) once(el, 'mo-enter', 800);
        continue;
      }
      const old = before.colors.get(id);
      if (old && old.cls !== el.className) {
        carryColors(el, { 'border-left-color': old.edge });
        const b = badgeOf(el);
        if (b && old.badge && old.badge.cls !== b.className) {
          carryColors(b, { color: old.badge.color, 'background-color': old.badge.bg });
          once(b, 'mo-badge-change', 900);
        }
      }
      const d = flipDelta(from, now, land ? 1 : s);
      if (d) {
        const tilt = land ? tiltOf(level) : 0;
        const anim = el.animate(
          [
            { transform: `translate(${d.dx}px, ${d.dy}px) rotate(${tilt}deg)`, opacity: land ? 1 : level === 'subtle' ? 0.6 : 1 },
            { transform: 'translate(0, 0) rotate(0deg)', opacity: 1 },
          ],
          { duration: ms, easing: land ? 'cubic-bezier(0.22, 1, 0.36, 1)' : 'cubic-bezier(0.65, 0, 0.35, 1)' }
        );
        if (land) anim.onfinish = () => once(el, 'mo-land', 700);
      } else if (land) once(el, 'mo-land', 700);
    }
  }

  /**
   * ドラッグを始めたとき: 少し傾けて影を濃くしたカードの写しを、ドラッグの画像にする
   * @param {DragEvent} e
   * @param {Element} el ドラッグしたカード
   * @returns {{ dx:number, dy:number }} 掴んだ位置（カードの左上から）
   */
  function liftCard(e, el) {
    const r = el.getBoundingClientRect();
    const grab = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    const level = currentLevel();
    const s = scaleOf(level);
    if (!s || !e.dataTransfer || typeof e.dataTransfer.setDragImage !== 'function') return grab;
    try {
      const doc = el.ownerDocument;
      // 傾けた写しは、余白のある入れ物に入れて画面の外に置く（入れ物ごと画像にするので、傾けても切れない）
      const pad = 24;
      const wrap = doc.createElement('div');
      wrap.className = 'mo-drag-ghost';
      wrap.style.cssText = `position:fixed;left:-10000px;top:-10000px;padding:${pad}px;width:${r.width}px;pointer-events:none;`;
      const ghost = el.cloneNode(true);
      ghost.removeAttribute('id');
      ghost.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
      ghost.classList.add('mo-lifted');
      ghost.classList.remove('selected', 'mo-dragging');
      ghost.style.width = `${r.width}px`;
      ghost.style.transform = `rotate(${tiltOf(level)}deg) scale(${1 + 0.03 * s})`;
      wrap.appendChild(ghost);
      doc.body.appendChild(wrap);
      e.dataTransfer.setDragImage(wrap, grab.dx + pad, grab.dy + pad);
      root.setTimeout(() => wrap.remove(), 0);
    } catch {
      // 写しが作れなくても、ふつうのドラッグの画像で続ける
    }
    // 元の場所は「抜けた跡」に見せる（ドラッグの画像を撮ったあとに付ける）
    root.requestAnimationFrame(() => el.classList.add('mo-dragging'));
    return grab;
  }

  /**
   * 閉じた要素の写しを上に重ねて、フェードで消す（元の要素はすぐ hidden にしてよい）
   * id は写しから外すので、$('…') で写しを拾うことはない
   */
  function fadeOut(el, cls = 'mo-ghost-out') {
    if (!el || !scale() || !el.ownerDocument) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const ghost = el.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.classList.remove('hidden');
    ghost.classList.add(cls);
    el.parentNode.insertBefore(ghost, el.nextSibling);
    const done = () => ghost.remove();
    ghost.addEventListener('animationend', (ev) => ev.target === ghost && done());
    root.setTimeout(done, 600);
  }

  // 空の列で待っているロボット（色は currentColor とアクセントの変数から取る）
  function robotSvg() {
    return `<svg class="mo-robot" viewBox="0 0 64 64" width="56" height="56" aria-hidden="true" focusable="false">
  <g class="mo-robot-body">
    <line x1="32" y1="6" x2="32" y2="13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    <circle class="mo-robot-lamp" cx="32" cy="5" r="3"/>
    <rect x="14" y="13" width="36" height="26" rx="9" fill="var(--surface-3)" stroke="currentColor" stroke-width="2"/>
    <rect x="19" y="18" width="26" height="15" rx="6" fill="var(--bg-1)"/>
    <g class="mo-robot-eyes">
      <ellipse cx="26.5" cy="25.5" rx="2.6" ry="3.2"/>
      <ellipse cx="37.5" cy="25.5" rx="2.6" ry="3.2"/>
    </g>
    <path d="M28 30.5 q4 2.4 8 0" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round"/>
    <rect x="10" y="22" width="4" height="9" rx="2" fill="currentColor"/>
    <rect x="50" y="22" width="4" height="9" rx="2" fill="currentColor"/>
    <rect x="20" y="41" width="24" height="15" rx="6" fill="var(--surface-3)" stroke="currentColor" stroke-width="2"/>
    <circle cx="32" cy="48.5" r="2.4" fill="var(--accent)"/>
  </g>
  <ellipse class="mo-robot-shadow" cx="32" cy="61" rx="13" ry="2" fill="currentColor"/>
</svg>`;
  }

  return { SCALE, scaleOf, tiltOf, flipMsOf, flipDelta, placeKey, snapshot, play, expectLanding, liftCard, fadeOut, robotSvg };
});
