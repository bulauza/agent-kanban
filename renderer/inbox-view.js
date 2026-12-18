// 承認と質問をまとめて片付ける画面（受信箱）。
// 全部のリポジトリ・タスクの承認待ちと質問を縦に並べ、キーボード（Y・N・A）で次々に処理する。似た承認は「この N 件をまとめて許可」にする。
// 中身はメインプロセスがボードの inbox に載せる（src/inbox.js の collect）。並べ方・似た承認のまとめ方も src/inbox.js。
// 画面の部品（api・esc・icon・questionItemsHtml など）は renderer.js のものを使う。それらは関数の中でだけ触る。
//
// 境界: window.InboxView = { render(), onKey(e), count(board) }
/* global repoColor */
/* global api, icon, esc, $, state, toast, Inbox, questionItemsHtml, collectAnswers, specAnswerMessage, agentShort, repoFolderName,
   setView, select, card, afterRepoChanged, remoteClient, viewingHost */
(function (root) {
  const i18n = typeof module === 'object' && module.exports ? require('./i18n.js') : root.I18n;
  function tr(key, vars) {
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }

  const view = {
    selected: null, // 選んでいるもの（entry.key）
    keys: [], // 今並べているもの（entry.key の並び）
    done: new Set(), // 片付けたが、まだボードから消えていないもの（item.key）
    busy: false,
  };

  const items = () => ((state.board && state.board.inbox) || []).filter((it) => !view.done.has(it.key));
  const entries = () => Inbox.group(items());
  const entryItems = (e) => (e.type === 'group' ? e.items : [e.item]);

  function count(board) {
    return Inbox.count((board && board.inbox) || []);
  }

  // ---------- 描く ----------

  function metaHtml(it) {
    const c = it.card;
    const repo = c.repoPath ? repoFolderName(c.repoPath) : '';
    return `<div class="ib-meta">${repo ? `<span class="ib-repo" title="${esc(c.repoPath)}">${typeof repoColor === 'function' ? `<span class="repo-dot" style="--repo:${repoColor(c.repoPath)}"></span>` : icon('folder')}${esc(repo)}</span>` : ''}<a class="ib-task" data-ib-open="${esc(c.id)}" title="${esc(tr('タスクを開く（O）'))}">${esc(c.title || tr('(無題)'))}</a><span class="ib-agent muted small">${esc(agentShort(c.agent || 'claude'))}</span></div>`;
  }
  const kbd = (k) => `<kbd>${k}</kbd>`;

  function permHtml(it) {
    return `${metaHtml(it)}
      <div class="perm-title">${icon('alert')}${tr('承認待ち: <b>{toolName}</b>', { toolName: esc(it.toolName) })}</div>
      ${it.summary ? `<code class="perm-summary">${esc(it.summary)}</code>` : ''}
      <details><summary>${tr('入力の全文')}</summary><pre>${esc(it.detail)}</pre></details>
      <div class="ib-actions">
        <button class="btn ib-btn allow" data-ib="allow">${icon('check')}${tr('許可')} ${kbd('Y')}</button>
        <button class="btn ib-btn deny" data-ib="deny">${icon('x')}${tr('拒否')} ${kbd('N')}</button>
        <button class="btn ib-btn always" data-ib="always" title="${esc(tr('このタスクでは {toolName} を今後も自動で許可', { toolName: it.toolName }))}">${icon('zap')}${tr('常に許可')} ${kbd('A')}</button>
        <input class="deny-reason" placeholder="${esc(tr('拒否する理由（任意）'))}" />
      </div>`;
  }

  function groupHtml(e) {
    const n = e.items.length;
    const tools = [...new Set(e.items.map((it) => it.toolName))].join(', ');
    const rows = e.items
      .map(
        (it) => `<li class="ib-row" data-item="${esc(it.key)}">
          ${metaHtml(it)}
          ${it.summary ? `<code class="perm-summary">${esc(it.summary)}</code>` : ''}
          <span class="ib-row-actions"><button class="btn ib-btn-one allow" data-ib-one="allow">${icon('check')}${tr('許可')}</button><button class="btn ib-btn-one deny" data-ib-one="deny">${icon('x')}${tr('拒否')}</button></span>
        </li>`,
      )
      .join('');
    return `<div class="perm-title">${icon('alert')}${tr('似た承認が {n} 件: <b>{label}</b>', { n, label: esc(e.label) })}</div>
      <ul class="ib-rows">${rows}</ul>
      <div class="ib-actions">
        <button class="btn ib-btn allow" data-ib="allow">${icon('check')}${tr('この {n} 件をまとめて許可', { n })} ${kbd('Y')}</button>
        <button class="btn ib-btn deny" data-ib="deny">${icon('x')}${tr('まとめて拒否')} ${kbd('N')}</button>
        <button class="btn ib-btn always" data-ib="always" title="${esc(tr('これらのタスクでは {toolName} を今後も自動で許可', { toolName: tools }))}">${icon('zap')}${tr('まとめて常に許可')} ${kbd('A')}</button>
        <input class="deny-reason" placeholder="${esc(tr('拒否する理由（任意）'))}" />
      </div>`;
  }

  function questionHtml(it) {
    const who = esc(agentShort(it.card.agent || 'claude'));
    return `${metaHtml(it)}
      <div class="qform ib-qform">
        <div class="q-title">${icon('question')}${tr('{who} からの質問', { who })}</div>
        ${questionItemsHtml(`ib-${it.reqId}`, it.questions)}
        <div class="ib-actions">
          <button class="btn ib-btn primary" data-ib="allow">${icon('send')}${tr('回答する')} ${kbd('Y')}</button>
          <button class="btn ib-btn skip" data-ib="deny" title="${esc(tr('{who} に、妥当だと思う方法で進めてもらいます', { who: agentShort(it.card.agent || 'claude') }))}">${icon('arrowRight')}${tr('答えずに続ける')} ${kbd('N')}</button>
        </div>
      </div>`;
  }

  function specHtml(it) {
    return `${metaHtml(it)}
      <div class="qform ib-qform">
        <div class="q-title">${icon('question')}${tr('仕様の質問（内容が詰まっていないので、開発を始める前の確認です）')}</div>
        ${questionItemsHtml(`ib-spec-${it.card.id}`, it.questions)}
        <div class="q-item"><div class="q-head">${tr('補足（任意）')}</div><textarea class="q-note" rows="2"></textarea></div>
        <div class="ib-actions">
          <button class="btn ib-btn primary" data-ib="allow">${icon('send')}${tr('回答して送る')} ${kbd('Y')}</button>
          <button class="btn ib-btn skip" data-ib="deny" title="${esc(tr('答えていない質問は、妥当な案で決めてもらいます'))}">${icon('arrowRight')}${tr('おまかせで進める')} ${kbd('N')}</button>
        </div>
      </div>`;
  }

  function entryHtml(e) {
    if (e.type === 'group') return groupHtml(e);
    const it = e.item;
    if (it.kind === 'question') return questionHtml(it);
    if (it.kind === 'spec') return specHtml(it);
    return permHtml(it);
  }
  const entryKind = (e) => (e.type === 'group' ? 'group' : e.item.kind);
  // 中身が変わったときだけ作り直す（入力中の答えを消さないため）
  const entrySig = (e) => JSON.stringify(e.type === 'group' ? ['g', e.label, e.items.map((it) => it.key)] : [e.item.kind, e.item.key, e.item.card.title]);

  function keysHelpHtml() {
    return `<div class="ib-keys muted small">
      <span>${kbd('J')}${kbd('K')} / ${kbd('↓')}${kbd('↑')} ${tr('上下に移動')}</span>
      <span>${kbd('Y')} ${tr('許可・回答')}</span>
      <span>${kbd('N')} ${tr('拒否・答えずに続ける')}</span>
      <span>${kbd('A')} ${tr('常に許可')}</span>
      <span>${kbd('1')}–${kbd('9')} ${tr('選択肢を選ぶ')}</span>
      <span>${kbd('O')} ${tr('タスクを開く')}</span>
    </div>`;
  }

  function render() {
    const el = $('inboxView');
    if (!el) return;
    for (const k of [...view.done]) if (!((state.board && state.board.inbox) || []).some((it) => it.key === k)) view.done.delete(k);
    const list = entries();
    const prev = view.keys;
    view.keys = list.map((e) => e.key);
    view.selected = Inbox.nextSelection(prev, list, view.selected);
    const total = items().length;
    if (!el.querySelector('.inbox')) {
      el.innerHTML = `<div class="inbox">
        <div class="ib-head"><h2>${icon('bell')}${tr('承認と質問')}</h2><span class="ib-count pill"></span></div>
        ${keysHelpHtml()}
        <div class="ib-list"></div>
        <div class="ib-empty empty-state hidden"><h2>${tr('待っている承認と質問はありません')}</h2><p>${tr('全部のリポジトリのタスクの承認待ちと質問が、ここに並びます。')}</p></div>
      </div>`;
      bind(el);
    }
    el.querySelector('.ib-count').textContent = tr('{n} 件', { n: total });
    el.querySelector('.ib-empty').classList.toggle('hidden', list.length > 0);
    const box = el.querySelector('.ib-list');
    const old = new Map([...box.querySelectorAll(':scope > .ib-entry')].map((n) => [n.dataset.key, n]));
    const nodes = list.map((e) => {
      const sig = entrySig(e);
      const was = old.get(e.key);
      if (was && was.dataset.sig === sig) return was;
      const n = document.createElement('section');
      n.className = `ib-entry ib-${entryKind(e)}`;
      n.dataset.key = e.key;
      n.dataset.sig = sig;
      n.innerHTML = entryHtml(e);
      return n;
    });
    box.replaceChildren(...nodes);
    markSelected(false);
  }

  function markSelected(scroll) {
    const box = $('inboxView')?.querySelector('.ib-list');
    if (!box) return;
    let cur = null;
    box.querySelectorAll(':scope > .ib-entry').forEach((n) => {
      const on = n.dataset.key === view.selected;
      n.classList.toggle('sel', on);
      if (on) cur = n;
    });
    if (cur && scroll) cur.scrollIntoView({ block: 'nearest' });
    if (cur) markCurrentQuestion(cur);
  }

  // 数字キーで選ぶ質問（まだ答えていない最初の質問）に印を付ける
  function currentQuestion(node) {
    const qs = [...node.querySelectorAll('.q-item[data-qi]')];
    return qs.find((q) => !q.querySelector('input:checked') && !(q.querySelector('.q-free') && q.querySelector('.q-free').value.trim())) || qs[qs.length - 1] || null;
  }
  function markCurrentQuestion(node) {
    const cur = currentQuestion(node);
    node.querySelectorAll('.q-item[data-qi]').forEach((q) => q.classList.toggle('ib-cur', q === cur));
  }

  // ---------- 操作 ----------

  const entryByKey = (key) => entries().find((e) => e.key === key) || null;
  const nodeOf = (key) => [...($('inboxView')?.querySelectorAll('.ib-list > .ib-entry') || [])].find((n) => n.dataset.key === key) || null;

  // 片付けたものを先に消して、次のものを選ぶ。失敗したら戻す
  async function settle(itemsDone, fn, okMsg) {
    if (view.busy) return;
    view.busy = true;
    const keys = itemsDone.map((it) => it.key);
    keys.forEach((k) => view.done.add(k));
    render();
    try {
      await fn();
      if (okMsg) toast(okMsg);
    } catch (e) {
      keys.forEach((k) => view.done.delete(k));
      toast((e && e.message) || String(e));
      render();
    } finally {
      view.busy = false;
    }
  }

  // 承認をまとめて返す。「常に許可」は同じタスクの同じツールの承認を全部片付けるので、タスクごとに1回だけ送る
  async function answerPermissions(list, decision, message) {
    const seen = new Set();
    const calls = [];
    for (const it of list) {
      if (decision === 'always') {
        const k = `${it.card.id}\n${it.toolName}`;
        if (seen.has(k)) continue;
        seen.add(k);
      }
      calls.push(api.answerPermission(it.card.id, it.reqId, decision, message));
    }
    const res = await Promise.allSettled(calls);
    const failed = res.filter((r) => r.status === 'rejected');
    // 1件だけのときの失敗は知らせる。まとめたときは、ほかの操作で先に片付いたものがあっても止めない
    if (failed.length && failed.length === res.length) throw failed[0].reason;
  }

  function act(key, action) {
    const e = entryByKey(key);
    if (!e) return;
    const node = nodeOf(key);
    const list = entryItems(e);
    const it = list[0];
    if (e.type === 'group' || it.kind === 'permission') {
      if (action === 'answer') action = 'allow';
      if (action === 'skip') action = 'deny';
      if (!['allow', 'deny', 'always'].includes(action)) return;
      const reason = (node && node.querySelector('.deny-reason') && node.querySelector('.deny-reason').value.trim()) || '';
      const msg = action === 'deny' ? (list.length > 1 ? tr('{n} 件を拒否しました', { n: list.length }) : tr('拒否しました')) : list.length > 1 ? tr('{n} 件を許可しました', { n: list.length }) : tr('許可しました');
      return settle(list, () => answerPermissions(list, action, reason), msg);
    }
    if (action === 'always') return;
    const answer = action === 'allow' || action === 'answer';
    if (it.kind === 'question') {
      if (!answer) return settle(list, () => api.answerQuestion(it.card.id, it.reqId, null), tr('そのまま続けてもらいます'));
      const answers = collectAnswers(node, it.questions);
      const missing = it.questions.find((q) => !String(answers[q.question] || '').trim());
      if (missing) return toast(tr('「{v}」に答えてください', { v: missing.header || missing.question }));
      return settle(list, () => api.answerQuestion(it.card.id, it.reqId, answers), tr('回答しました'));
    }
    if (it.kind === 'spec') {
      const answers = answer ? collectAnswers(node, it.questions) : {};
      const note = (node.querySelector('.q-note') && node.querySelector('.q-note').value.trim()) || '';
      if (answer && !note && !Object.values(answers).some(Boolean)) return toast(tr('どれかの質問に答えてください（すべて任せるときは「おまかせで進める」）'));
      const msg = specAnswerMessage(it.questions, answers, note, !answer);
      return settle(list, () => api.send(it.card.id, msg, null), answer ? tr('回答を送りました') : tr('おまかせで進めてもらいます'));
    }
  }

  // 1件だけ（まとまりの中の1行）を許可・拒否する
  function actOne(itemKey, decision) {
    const it = items().find((x) => x.key === itemKey);
    if (!it) return;
    return settle([it], () => api.answerPermission(it.card.id, it.reqId, decision, ''), decision === 'deny' ? tr('拒否しました') : tr('許可しました'));
  }

  // タスクを開く（ほかのリポジトリなら、そのリポジトリに切り替えてから）
  async function openTask(cardId) {
    const it = ((state.board && state.board.inbox) || []).find((x) => x.card.id === cardId);
    const repo = it && it.card.repoPath;
    try {
      if (repo && repo !== state.board.settings.repoPath) {
        const tabs = (state.board.repoTabs || []).map((t) => t.path);
        const opts = remoteClient() ? { remote: !!viewingHost() } : {};
        if (tabs.includes(repo)) await api.switchRepoTab(repo, opts);
        else await api.openRepo(repo, opts);
        await afterRepoChanged();
      }
      setView('kanban');
      if (card(cardId)) select(cardId);
      else toast(tr('タスクが見つかりません'));
    } catch (e) {
      toast((e && e.message) || String(e));
    }
  }

  function bind(el) {
    el.addEventListener('click', (ev) => {
      const t = ev.target;
      const open = t.closest('[data-ib-open]');
      if (open) return void openTask(open.dataset.ibOpen);
      const entry = t.closest('.ib-entry');
      if (!entry) return;
      if (view.selected !== entry.dataset.key) {
        view.selected = entry.dataset.key;
        markSelected(false);
      }
      const one = t.closest('[data-ib-one]');
      if (one) return void actOne(one.closest('[data-item]').dataset.item, one.dataset.ibOne);
      const b = t.closest('[data-ib]');
      if (b) act(entry.dataset.key, b.dataset.ib);
    });
    el.addEventListener('change', (ev) => {
      const entry = ev.target.closest('.ib-entry');
      if (entry) markCurrentQuestion(entry);
    });
  }

  function move(d) {
    if (!view.keys.length) return;
    const i = view.keys.indexOf(view.selected);
    const next = i < 0 ? 0 : Math.max(0, Math.min(view.keys.length - 1, i + d));
    view.selected = view.keys[next];
    markSelected(true);
  }

  // 数字キー: 今の質問の n 番目の選択肢を選ぶ（1つだけ選ぶ質問は、選んだら次の質問へ）
  function pickOption(n) {
    const node = nodeOf(view.selected);
    if (!node) return;
    const q = currentQuestion(node);
    if (!q) return;
    const opts = [...q.querySelectorAll('input[type=radio], input[type=checkbox]')].filter((x) => x.value !== '__other__');
    const x = opts[n - 1];
    if (!x) return;
    x.checked = x.type === 'checkbox' ? !x.checked : true;
    markCurrentQuestion(node);
  }

  /**
   * 画面が開いているときのキー操作。入力欄にいるときは Esc で抜けるだけ
   * @returns {boolean} キーを使ったら true
   */
  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    const t = e.target;
    const typing = t && (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && !['radio', 'checkbox'].includes(t.type)) || t.isContentEditable);
    if (typing) {
      if (e.key === 'Escape') {
        t.blur();
        return true;
      }
      return false;
    }
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'j' || k === 'ArrowDown') return move(1), true;
    if (k === 'k' || k === 'ArrowUp') return move(-1), true;
    if (!view.selected) return false;
    if (k === 'y') return act(view.selected, 'answer'), true;
    if (k === 'n') return act(view.selected, 'skip'), true;
    if (k === 'a') return act(view.selected, 'always'), true;
    if (k === 'o' || k === 'Enter') {
      const e2 = entryByKey(view.selected);
      if (e2) openTask(entryItems(e2)[0].card.id);
      return true;
    }
    if (/^[1-9]$/.test(k)) return pickOption(Number(k)), true;
    return false;
  }

  root.InboxView = { render, onKey, count };
})(typeof self !== 'undefined' ? self : this);
