// 1枚ずつの画面の作り方。ファイル名（docs/images/<言語>/<name>.png）ごとに1つ
const Inbox = require('../../src/inbox');

module.exports = function scenesFor(ctx) {
  const { page, fx, show, settle } = ctx;
  const { cards: c, adminCards, paths } = fx;
  const list = (over = {}) => Object.values({ ...c, ...over });
  const board = (over) => show({ cards: list(over) });
  const open = (id) => page.evaluate((x) => select(x), id);
  const tab = (name) => page.evaluate(async (n) => {
    setTab(n);
    renderDetailHead();
    await renderDetailBody();
  }, name);
  const conflictCard = { ...c.enter, lastMessage: '', conflict: { target: 'main', files: ['src/components/LoginForm.jsx'] } };
  const rcBoard = (over) => show({
    cards: list(over),
    remoteSession: fx.remoteClient,
    repoTabs: fx.tabs(paths.SHOP, { attention: 0, running: 0 }).map((x) => ({ ...x, remote: true, active: x.path === paths.SHOP })),
  });
  const fillNewTask = async () => {
    await page.evaluate(() => newTask());
    await page.waitForSelector('#nPrompt');
    await settle();
    await page.fill('#nTitle', fx.t.tStock);
    await page.fill('#nPrompt', fx.t.pStock);
  };

  return {
    board: () => board(),
    'repo-tabs': () => show({
      cards: adminCards,
      settings: { repoPath: paths.ADMIN },
      repoTabs: fx.tabs(paths.ADMIN),
      notifications: fx.notifications.slice(0, 2),
    }),
    'repo-switch': async () => {
      await board({ enter: conflictCard });
      await page.evaluate(() => chooseRepo({ tab: 'replace' }));
      await page.waitForSelector('.repo-choices');
    },
    'detail-permission': async () => {
      await board();
      await open('dark');
      await tab('log');
      await page.evaluate(() => { $('detailBody').scrollTop = 1e6; });
    },
    'issue-dialog': async () => {
      await board();
      await page.evaluate(() => newTask());
      await page.waitForSelector('#nPrompt');
      await page.evaluate(() => document.querySelector('[data-task-mode=issue]').click());
      await page.waitForSelector('#nNumbers');
      await page.fill('#nNumbers', '21, 22, 24');
      await page.waitForFunction(() => $('ghPanel') && $('ghPanel').textContent.length > 0);
    },
    question: async () => {
      await board();
      await open('limit');
      await settle();
      await page.evaluate(() => {
        const r = document.querySelectorAll('.qform .q-opt input[type=radio]')[1];
        if (r) r.click();
        $('detailBody').scrollTop = 1e6;
      });
    },
    awaiting: async () => {
      await board();
      await open('readme');
    },
    worktree: async () => {
      await board();
      await open('enter');
      await tab('worktree');
    },
    diff: async () => {
      await board();
      await open('enter');
      await tab('diff');
    },
    'merge-dialog': async () => {
      await board();
      await open('enter');
      await tab('diff');
      await page.evaluate(() => openMerge(card('enter')));
      await page.waitForSelector('#mTarget');
    },
    chat: async () => {
      await board();
      await open('pay');
      await settle();
      await page.evaluate(() => { $('detailBody').scrollTop = 0; });
    },
    notifications: async () => {
      await board();
      await page.evaluate(() => $('notifBtn').click());
      await page.waitForSelector('.notif-item');
    },
    conflict: async () => {
      await board({ enter: conflictCard });
      await open('enter');
      await settle();
    },
    'new-task': async () => {
      await show({ cards: list(), settings: { defaultSkill: 'test-writer' } });
      await fillNewTask();
      // 会話の欄は「詳しい設定」の中にある
      await page.evaluate(() => { $('nMore').open = true; });
      await page.selectOption('#nSession', 's-stock');
    },
    'skill-picker': async () => {
      await board();
      await fillNewTask();
      await page.evaluate(() => openSkillPicker(null, () => {}));
      await page.waitForSelector('.skill-card');
      await settle();
    },
    btw: async () => {
      await board();
      await open('csv');
      await tab('btw');
      await page.evaluate(() => $('btwInput') && $('btwInput').focus());
    },
    'rc-settings': async () => {
      await show({ cards: [], repoTabs: [], notifications: [], settings: { repoPath: '' } });
      await page.evaluate(() => openRemoteSettings());
      await page.waitForSelector('#rcBox [data-rc-role]');
      await page.evaluate(() => document.querySelector('[data-rc-role=client]').click());
      await page.waitForSelector('#rPubKey');
      await page.evaluate(() => { $('modalBox').scrollTop = 0; });
    },
    'rc-client': () => rcBoard({ enter: conflictCard }),
    // 0.3.0 で増えた画面
    inbox: async () => {
      // 全部のリポジトリの承認・質問を集める（同じ種類の npm test は1つにまとまる）
      const now = Date.now();
      const all = [...list(), ...adminCards].map((x, i) => ({
        ...x,
        permissions: (x.permissions || []).map((r) => ({ ...r, id: `${x.id}-${r.id}`, at: now - (40 - i) * 60000 })),
        questions: (x.questions || []).map((r) => ({ ...r, id: `${x.id}-${r.id}`, at: now - (30 - i) * 60000 })),
      }));
      await show({ cards: list(), inbox: Inbox.collect(all) });
      await page.evaluate(() => setView('inbox'));
      await settle();
    },
    // 全部のリポジトリを1枚で見るボード（今のリポジトリ＋ほかのタブのカード。優先度と順番待ちも出す）
    'all-board': async () => {
      const own = list().map((x, i) => (i === 1 ? { ...x, priority: 'high' } : i === 3 ? { ...x, priority: 'low' } : x));
      const now = Date.now();
      const others = [
        ...adminCards.map((x, i) => (i === 0 ? { ...x, priority: 'high' } : x)),
        { ...adminCards[1], id: 'admin-q1', title: fx.t.tChart + ' (2)', status: 'queued', queuedAt: now - 60000, priority: 'high', permissions: [], startedAt: 0 },
        { ...adminCards[1], id: 'api-q1', repoPath: paths.API, title: fx.t.tRoles + ' API', status: 'queued', queuedAt: now - 120000, permissions: [], startedAt: 0 },
        { ...adminCards[2], id: 'api-r1', repoPath: paths.API, title: fx.t.tDates + ' API', status: 'review', priority: 'high' },
      ];
      await show({ cards: own, tabCards: others, runningAll: [...own, ...others].filter((x) => x.status === 'running' && x.kind !== 'chat').length });
      await page.evaluate(() => setView('all'));
      await settle();
    },
    timeline: async () => {
      // 状態が変わった時刻の記録（時間は今からの「時間」。p は run / queue / approval / review / done）
      const now = Date.now();
      const h = (x) => now - x * 3600000;
      const steps = (...a) => a.map(([p, x]) => ({ p, at: h(x) }));
      const tl = {
        speed: steps(['run', 20], ['approval', 18.6], ['run', 17.9], ['review', 16.5], ['done', 13]),
        enter: steps(['queue', 15], ['run', 14.2], ['review', 12], ['run', 9.5], ['review', 8.2]),
        readme: steps(['run', 11], ['approval', 10.2], ['run', 6], ['approval', 4.5]),
        limit: steps(['run', 7], ['review', 5.4], ['run', 3], ['approval', 0.4]),
        dark: steps(['queue', 6], ['run', 5], ['approval', 3.6], ['run', 2.2], ['approval', 0.3]),
        csv: steps(['run', 2.6], ['approval', 1.8], ['run', 1.2]),
      };
      const agents = { enter: 'codex', limit: 'codex', csv: 'cursor' };
      const cards = list().map((x) => (tl[x.id] ? { ...x, timeline: tl[x.id], agent: agents[x.id] || x.agent, startedAt: tl[x.id][0].at } : x));
      await show({ cards });
      await page.evaluate(() => setView('timeline'));
      await settle();
    },
    // タイムラインで全部のリポジトリを、リポジトリごとにまとめて出す
    'timeline-all': async () => {
      const now = Date.now();
      const h = (x) => now - x * 3600000;
      const steps = (...a) => a.map(([p, x]) => ({ p, at: h(x) }));
      const withTl = (x, tl) => ({ ...x, timeline: tl, startedAt: tl[0].at });
      const own = list().map((x) => (x.id === 'enter' ? withTl(x, steps(['run', 14], ['review', 12], ['run', 9.5], ['review', 8.2])) : x.id === 'readme' ? withTl(x, steps(['run', 11], ['approval', 10.2], ['run', 6], ['approval', 4.5])) : x));
      const others = [withTl(adminCards[0], steps(['run', 9], ['approval', 7], ['run', 5], ['approval', 0.5])), withTl({ ...adminCards[2], repoPath: paths.API, id: 'api-r1' }, steps(['queue', 6], ['run', 5], ['review', 2]))];
      await show({ cards: own, tabCards: others });
      await page.evaluate(() => {
        localStorage.setItem('agent-kanban.timeline.scope', 'all');
        localStorage.setItem('agent-kanban.timeline.group', 'repo');
        setView('timeline');
      });
      await settle();
    },
  };
};
