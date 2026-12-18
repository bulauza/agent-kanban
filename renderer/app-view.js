// 画面（カンバン管理 / タスクスケジューラ / タイムライン / 設定）の切り替えと、ハンバーガーメニューの開け閉め、設定画面の左の一覧
// レンダラ（<script> で読み込む）とテスト（require）の両方から使う。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AppView = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const tr = (typeof module === 'object' && module.exports ? require('./i18n.js') : I18n).tr;
  const VIEWS = ['kanban', 'all', 'inbox', 'away', 'scheduler', 'timeline', 'settings'];
  const DEFAULT_VIEW = 'kanban';
  const VIEW_KEY = 'agent-kanban.view';
  // 設定画面は起動時に復元しない（次の起動は、その前のカンバンかスケジューラに戻る）
  const NOT_RESTORED_VIEW = 'settings';

  const normalizeView = (v) => (VIEWS.includes(v) ? v : DEFAULT_VIEW);

  // 選んだ画面を覚えておく。保存先が使えなくても画面は動かす（次の起動で既定の画面に戻るだけ）
  function loadView(storage) {
    try {
      const view = normalizeView(storage.getItem(VIEW_KEY));
      return view === NOT_RESTORED_VIEW ? DEFAULT_VIEW : view;
    } catch {
      return DEFAULT_VIEW;
    }
  }
  function saveView(storage, view) {
    if (view === NOT_RESTORED_VIEW) return;
    try {
      storage.setItem(VIEW_KEY, normalizeView(view));
    } catch {
      // 覚えられないだけなので、画面の切り替えは止めない
    }
  }

  // Pipeline の並列の枝のカードか。ボードの「サブタスク」ラベルはこれで付ける。
  // branchOf を subtaskOf にすると、枝のカードがボードから消え、マージの動きも変わる
  function isPipelineSubtask(c) {
    return !!(c && c.relay && c.relay.branchOf);
  }

  // タスク詳細に「スケジュール登録」を出すか。
  // 会話・サブタスク・Pipeline の枝は、親や元のタスクの一部として動くので、単独では繰り返さない
  function canSchedule(c) {
    return !!c && c.kind !== 'chat' && !c.subtaskOf && !isPipelineSubtask(c);
  }

  // ハンバーガーメニュー。button で開け閉めし、項目（data-view）を選ぶか、Esc・外側のクリックで閉じる
  // item は選べる項目のセレクタ（既定は画面の切り替え）。onSelect には data-view と項目の要素を渡す
  function bindNavMenu({ button, menu, doc, onSelect, item: itemSel = '[data-view]' }) {
    const isOpen = () => !menu.classList.contains('hidden');
    const setOpen = (open) => {
      menu.classList.toggle('hidden', !open);
      button.setAttribute('aria-expanded', String(open));
    };
    button.addEventListener('click', () => setOpen(!isOpen()));
    menu.addEventListener('click', (e) => {
      const item = e.target.closest(itemSel);
      if (!item) return;
      setOpen(false);
      onSelect(item.dataset.view, item);
    });
    doc.addEventListener('mousedown', (e) => {
      if (isOpen() && !button.contains(e.target) && !menu.contains(e.target)) setOpen(false);
    });
    // 開いているあいだの Esc はメニューを閉じるだけにする（モーダルや詳細パネルまで閉じない）
    doc.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || !isOpen()) return;
        e.stopImmediatePropagation();
        setOpen(false);
        button.focus();
      },
      true,
    );
    return { isOpen, setOpen };
  }

  // 設定画面の左の一覧。id は節の要素 settings-<id> と対応する。
  // scope は効く範囲で、画面の上のタブで切り替える（app: どのリポジトリでも同じ / repo: 今のリポジトリだけ）
  const SETTINGS_SCOPES = ['app', 'repo'];
  const SETTINGS_NAV = [
    {
      scope: 'app',
      heading: null,
      items: [
        { id: 'general', label: tr('全般'), icon: 'settings' },
        { id: 'update', label: tr('アプリの更新'), icon: 'download' },
        { id: 'integrations', label: tr('連携'), icon: 'zap' },
        { id: 'cli', label: tr('CLI・MCP'), icon: 'terminal' },
        { id: 'hooks', label: tr('フック'), icon: 'zap' },
      ],
    },
    {
      scope: 'app',
      heading: tr('エージェント'),
      items: [{ id: 'agents', label: tr('使うエージェント'), icon: 'bot' }],
    },
    {
      scope: 'app',
      heading: tr('このアプリ'),
      items: [{ id: 'about', label: tr('このアプリについて'), icon: 'heart' }],
    },
    {
      scope: 'repo',
      heading: null,
      items: [
        { id: 'branch', label: tr('ブランチと取り込み'), icon: 'branch' },
        { id: 'issue', label: tr('Issue 連携'), icon: 'zap' },
        { id: 'permission', label: tr('権限'), icon: 'lock' },
        { id: 'task', label: tr('タスクの既定'), icon: 'note' },
        { id: 'columns', label: tr('ボードの列'), icon: 'logo' },
      ],
    },
    {
      scope: 'repo',
      heading: tr('エージェント'),
      items: [
        { id: 'custom', label: tr('カスタムエージェント'), icon: 'wrench' },
        { id: 'orchestration', label: tr('オーケストレーション'), icon: 'pipeline' },
      ],
    },
    {
      scope: 'repo',
      heading: tr('チーム'),
      items: [{ id: 'share', label: tr('チームで共有'), icon: 'file' }],
    },
  ];
  const normalizeSettingsScope = (v) => (SETTINGS_SCOPES.includes(v) ? v : SETTINGS_SCOPES[0]);
  // 節がどちらのタブにあるか（知らない節は null）
  function sectionScope(id) {
    const g = SETTINGS_NAV.find((x) => x.items.some((i) => i.id === id));
    return g ? g.scope : null;
  }
  // そのタブの節の ID を、上から順に
  const scopeSectionIds = (scope) => SETTINGS_NAV.filter((g) => g.scope === scope).flatMap((g) => g.items.map((i) => i.id));
  // 節の先頭がスクロール位置のこの距離まで近づいたら、その節を現在地にする
  const SECTION_TOP_MARGIN = 24;

  // タブごとに <div class="settings-nav-scope" data-scope="…"> でまとめる（見えるのは選んでいるタブの分だけ）
  function settingsNavHtml(iconFn, active) {
    const current = normalizeSettingsScope(active);
    return SETTINGS_SCOPES.map((scope) => {
      const groups = SETTINGS_NAV.filter((g) => g.scope === scope).map(({ heading, items }) => {
        const head = heading ? `<div class="settings-nav-heading">${heading}</div>` : '';
        const links = items.map(({ id, label, icon }) => `<a class="settings-nav-item" href="#settings-${id}" data-section="${id}">${iconFn(icon)}<span>${label}</span></a>`);
        return head + links.join('');
      });
      return `<div class="settings-nav-scope${scope === current ? '' : ' hidden'}" data-scope="${scope}">${groups.join('')}</div>`;
    }).join('');
  }

  // tops は [{ id, top }] を上から順に並べたもの。どの節にも届いていなければ先頭を現在地にする
  function activeSection(tops, scrollTop) {
    const reached = tops.filter((t) => t.top <= scrollTop + SECTION_TOP_MARGIN);
    const current = reached[reached.length - 1] || tops[0];
    return current ? current.id : null;
  }

  // 設定画面の左の一覧。項目を押すと節までスクロールし、スクロールに合わせて現在地を動かす。
  // section(id) はその節の要素を返す関数（節がなければ null）
  function bindSettingsNav({ nav, scroller, section }) {
    const items = () => [...nav.querySelectorAll('[data-section]')];
    const sync = () => {
      const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
      const tops = items().flatMap((a) => {
        const el = section(a.dataset.section);
        return el ? [{ id: a.dataset.section, top: el.getBoundingClientRect().top - base }] : [];
      });
      const current = activeSection(tops, scroller.scrollTop);
      for (const a of items()) {
        const on = a.dataset.section === current;
        a.classList.toggle('active', on);
        if (on) a.setAttribute('aria-current', 'true');
        else a.removeAttribute('aria-current');
      }
    };
    const scrollTo = (id) => {
      const el = section(id);
      if (!el) return;
      el.scrollIntoView();
      sync();
    };
    nav.addEventListener('click', (e) => {
      const item = e.target.closest('[data-section]');
      if (!item) return;
      e.preventDefault(); // 既定の動きのままだと location の # が変わるので、スクロールだけする
      scrollTo(item.dataset.section);
    });
    scroller.addEventListener('scroll', sync);
    sync();
    return { scrollTo, sync };
  }

  // タスク詳細で隠すタブ（状態によって使えないものは出さない）。
  // noRepo: 会話と、git で管理していないフォルダのタスク（worktree も差分もタスクごとのポートで動かすブラウザもない）
  const WORKTREE_TABS = ['worktree', 'diff', 'browser'];
  function hiddenDetailTabs(c, { noRepo = false } = {}) {
    if (!c) return [];
    const hide = new Set(noRepo ? WORKTREE_TABS : []);
    // 開始前は worktree がまだないので、worktree の中を見る・動かすタブは出さない
    if (c.status === 'todo' && !c.worktreePath) for (const t of [...WORKTREE_TABS, 'terminal']) hide.add(t);
    // btw は動いているあいだだけ送れる（送ったものがあれば、あとから見られるように残す）
    const live = c.status === 'running' || c.status === 'queued';
    if (!live && !(c.btw || []).length) hide.add('btw');
    return [...hide];
  }

  // ボードの余白か（カードや操作できる部品の上でなければ、押すと詳細パネルを閉じる）
  const isBoardBackground = (target) => !target.closest('.card, button, a, input, textarea, select, label, summary');

  return { VIEWS, DEFAULT_VIEW, VIEW_KEY, SETTINGS_NAV, SETTINGS_SCOPES, normalizeSettingsScope, sectionScope, scopeSectionIds, normalizeView, loadView, saveView, isPipelineSubtask, canSchedule, bindNavMenu, settingsNavHtml, activeSection, bindSettingsNav, isBoardBackground, WORKTREE_TABS, hiddenDetailTabs };
});
