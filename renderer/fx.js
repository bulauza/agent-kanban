// 演出（お祝い・効果音）の共通の入り口
// - 設定の「演出の強さ」（fxLevel: lively=にぎやか / subtle=控えめ / off=オフ。既定は控えめ）と「効果音」（fxSound。既定はオフ）で決める
// - OS で「視差効果を減らす」（prefers-reduced-motion）を選んでいれば、演出の強さはオフとして扱う
// - document.documentElement に data-fx="lively|subtle|off" を付けるので、CSS から [data-fx="off"] などで参照できる
// - fx.celebrate(kind, anchorEl): にぎやかなら紙吹雪、控えめなら小さな光と弾み、オフなら何もしない。終われば片付ける
// - fx.sound(name): WebAudio で音を合成する（外部ファイルは使わない）。効果音がオフなら鳴らさない
// レンダラ（<script> で読み込む。グローバルの Fx と fx）とテスト（require）の両方から使う。
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.Fx = api;
    root.fx = api;
  }
})(typeof self !== 'undefined' ? self : this, function (root) {
  const LEVELS = ['lively', 'subtle', 'off'];
  const KINDS = ['done', 'merged', 'reviewPassed', 'achievement'];
  const SOUNDS = ['success', 'merge', 'click', 'achievement', 'error'];
  const DEFAULTS = { fxLevel: 'subtle', fxSound: false };
  // お祝いの種類ごとの、合わせて鳴らすとよい音（つなぐ側で使う）
  const SOUND_OF = { done: 'success', merged: 'merge', reviewPassed: 'success', achievement: 'achievement' };
  const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

  const cleanLevel = (v) => (LEVELS.includes(v) ? v : DEFAULTS.fxLevel);
  const cleanSound = (v) => v === true;
  // 設定の値と OS の reduced-motion から、実際に使う強さを決める
  const resolveLevel = (setting, reducedMotion) => (reducedMotion ? 'off' : cleanLevel(setting));

  // ---- いまの設定（configure で受け取る） ----
  let setting = DEFAULTS.fxLevel;
  let soundOn = DEFAULTS.fxSound;
  let mq = null;
  const reducedMotion = () => {
    if (!mq && root && typeof root.matchMedia === 'function') {
      mq = root.matchMedia(REDUCED_QUERY);
      // OS の設定が変わったら、data-fx も付け直す
      if (mq && typeof mq.addEventListener === 'function') mq.addEventListener('change', apply);
    }
    return !!(mq && mq.matches);
  };
  const level = () => resolveLevel(setting, reducedMotion());
  const soundEnabled = () => soundOn;

  function apply() {
    const doc = root && root.document;
    if (doc && doc.documentElement) doc.documentElement.dataset.fx = level();
  }

  // 設定（board.settings）を受け取って、data-fx を付け直す
  function configure(settings) {
    const s = settings || {};
    setting = cleanLevel(s.fxLevel);
    soundOn = cleanSound(s.fxSound);
    apply();
    return level();
  }

  // ---- お祝い ----
  const PALETTE = {
    done: ['#3fb950', '#7ee787', '#56d4dd', '#f2cc60'],
    merged: ['#a371f7', '#d2a8ff', '#58a6ff', '#f778ba'],
    reviewPassed: ['#58a6ff', '#79c0ff', '#3fb950', '#f2cc60'],
    achievement: ['#f2cc60', '#ffa657', '#f778ba', '#a371f7', '#58a6ff', '#3fb950'],
  };
  const COUNT = { done: 70, merged: 90, reviewPassed: 60, achievement: 160 };
  const cleanKind = (k) => (KINDS.includes(k) ? k : 'done');

  // 起点（要素の真ん中。なければ画面の上のほうの真ん中）
  function originOf(anchorEl) {
    const w = root.innerWidth || 800;
    const h = root.innerHeight || 600;
    if (anchorEl && typeof anchorEl.getBoundingClientRect === 'function') {
      const r = anchorEl.getBoundingClientRect();
      if (r.width || r.height) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return { x: w / 2, y: h / 3 };
  }

  // にぎやか: canvas に紙吹雪を飛ばして、落ちきったら canvas ごと消す
  function confetti(kind, anchorEl) {
    const doc = root.document;
    const canvas = doc.createElement('canvas');
    canvas.className = 'fx-layer';
    canvas.setAttribute('aria-hidden', 'true');
    const dpr = root.devicePixelRatio || 1;
    const w = root.innerWidth;
    const h = root.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    doc.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.remove();
      return null;
    }
    ctx.scale(dpr, dpr);
    const o = originOf(anchorEl);
    const colors = PALETTE[kind];
    const parts = Array.from({ length: COUNT[kind] }, () => {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.9;
      const v = 6 + Math.random() * 8;
      return {
        x: o.x,
        y: o.y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        r: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.4,
        w: 5 + Math.random() * 5,
        h: 3 + Math.random() * 4,
        c: colors[(Math.random() * colors.length) | 0],
        round: Math.random() < 0.3,
      };
    });
    const LIFE = 1800;
    const start = performance.now();
    let last = start;
    const frame = (now) => {
      const t = now - start;
      const k = Math.min(3, (now - last) / 16.7);
      last = now;
      ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = t > LIFE - 400 ? Math.max(0, (LIFE - t) / 400) : 1;
      for (const p of parts) {
        p.vx *= Math.pow(0.985, k);
        p.vy = p.vy * Math.pow(0.985, k) + 0.28 * k;
        p.x += p.vx * k;
        p.y += p.vy * k;
        p.r += p.vr * k;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.r);
        ctx.fillStyle = p.c;
        if (p.round) {
          ctx.beginPath();
          ctx.arc(0, 0, p.h / 1.5, 0, Math.PI * 2);
          ctx.fill();
        } else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)) + 1);
        ctx.restore();
      }
      if (t < LIFE) root.requestAnimationFrame(frame);
      else canvas.remove();
    };
    root.requestAnimationFrame(frame);
    return canvas;
  }

  // 控えめ: 起点に小さな光の輪を出し、要素を少し弾ませる
  function glow(kind, anchorEl) {
    const doc = root.document;
    const o = originOf(anchorEl);
    const el = doc.createElement('div');
    el.className = `fx-glow fx-${kind}`;
    el.setAttribute('aria-hidden', 'true');
    el.style.left = `${o.x}px`;
    el.style.top = `${o.y}px`;
    el.style.setProperty('--fx-color', PALETTE[kind][0]);
    doc.body.appendChild(el);
    const done = () => el.remove();
    el.addEventListener('animationend', done, { once: true });
    root.setTimeout(done, 1200); // animationend が来なくても片付ける
    if (anchorEl && anchorEl.classList) {
      anchorEl.classList.remove('fx-pop');
      void anchorEl.offsetWidth; // 続けて呼ばれても、もう一度弾ませる
      anchorEl.classList.add('fx-pop');
      const off = () => anchorEl.classList.remove('fx-pop');
      anchorEl.addEventListener('animationend', off, { once: true });
      root.setTimeout(off, 800);
    }
    return el;
  }

  /**
   * お祝いの演出を出す
   * @param {'done'|'merged'|'reviewPassed'|'achievement'} kind
   * @param {Element} [anchorEl] 演出の起点にする要素（なければ画面の上のほうの真ん中）
   * @param {{ level?: 'lively'|'subtle'|'off' }} [opts] level: 設定の代わりに使う強さ（設定画面の「試す」用。reduced-motion は守る）
   * @returns {Element|null} 出した要素（何も出さなければ null）
   */
  function celebrate(kind, anchorEl, opts = {}) {
    const lv = opts.level ? resolveLevel(opts.level, reducedMotion()) : level();
    if (lv === 'off' || !root || !root.document || !root.document.body) return null;
    const k = cleanKind(kind);
    try {
      return lv === 'lively' ? confetti(k, anchorEl) : glow(k, anchorEl);
    } catch {
      return null; // 演出が出せなくても、呼んだ側の処理は止めない
    }
  }

  // ---- 効果音 ----
  // 音符: [開始(秒), 周波数(Hz), 長さ(秒), 波形, 音量]
  const NOTES = {
    success: [
      [0, 784, 0.12, 'triangle', 0.5],
      [0.09, 1175, 0.22, 'triangle', 0.5],
    ],
    merge: [
      [0, 523, 0.1, 'triangle', 0.45],
      [0.07, 659, 0.1, 'triangle', 0.45],
      [0.14, 784, 0.1, 'triangle', 0.45],
      [0.21, 1047, 0.28, 'sine', 0.55],
    ],
    click: [[0, 1800, 0.035, 'square', 0.18]],
    achievement: [
      [0, 523, 0.12, 'square', 0.22],
      [0.1, 659, 0.12, 'square', 0.22],
      [0.2, 784, 0.12, 'square', 0.22],
      [0.3, 1047, 0.45, 'triangle', 0.5],
      [0.3, 1319, 0.45, 'sine', 0.3],
      [0.42, 2093, 0.25, 'sine', 0.15],
    ],
    error: [
      [0, 330, 0.14, 'sawtooth', 0.22],
      [0.13, 220, 0.24, 'sawtooth', 0.22],
    ],
  };
  const MASTER = 0.18;
  let audio = null;
  function context() {
    if (audio) return audio;
    const AC = root && (root.AudioContext || root.webkitAudioContext);
    if (!AC) return null;
    audio = new AC();
    return audio;
  }

  /**
   * 効果音を鳴らす
   * @param {'success'|'merge'|'click'|'achievement'|'error'} name
   * @param {{ enabled?: boolean }} [opts] enabled: 設定の代わりに使う「効果音」の値（設定画面の「試す」用）
   * @returns {boolean} 鳴らしたか
   */
  function sound(name, opts = {}) {
    const on = 'enabled' in opts ? !!opts.enabled : soundOn;
    const notes = NOTES[name];
    if (!on || !notes) return false;
    try {
      const ac = context();
      if (!ac) return false;
      if (ac.state === 'suspended' && ac.resume) ac.resume();
      const t0 = ac.currentTime + 0.01;
      const master = ac.createGain();
      master.gain.value = MASTER;
      master.connect(ac.destination);
      let end = 0;
      for (const [at, freq, dur, type, vol] of notes) {
        const osc = ac.createOscillator();
        const g = ac.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0 + at);
        // 立ち上がりと減衰を付けて、プツッと鳴らないようにする
        g.gain.setValueAtTime(0.0001, t0 + at);
        g.gain.exponentialRampToValueAtTime(vol, t0 + at + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
        osc.connect(g);
        g.connect(master);
        osc.start(t0 + at);
        osc.stop(t0 + at + dur + 0.02);
        end = Math.max(end, at + dur + 0.05);
      }
      root.setTimeout(() => master.disconnect(), Math.ceil(end * 1000) + 100);
      return true;
    } catch {
      return false;
    }
  }

  return { LEVELS, KINDS, SOUNDS, DEFAULTS, SOUND_OF, REDUCED_QUERY, cleanLevel, cleanSound, resolveLevel, reducedMotion, configure, level, soundEnabled, apply, celebrate, sound };
});
