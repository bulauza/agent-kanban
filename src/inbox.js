'use strict';
// 承認と質問をまとめて片付ける画面（受信箱）の中身。
// - collect(cards): 全部のリポジトリのタスクから、承認待ち・エージェントの質問（AskUserQuestion）・仕様の確認の質問を集める（メインプロセス）
// - group(items): 似た承認（同じツールで、同じ種類の操作）をまとめる（レンダラ）
// - similarKey(item): 似た承認かどうかを決めるキー
// メインプロセス（ボードに載せる）と、レンダラ（renderer/inbox-view.js）の両方から使う。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Inbox = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // 1語目だけでは何をするか分からないコマンド（2語目まで見て「同じ種類」とする）
  const TWO_WORD = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'git', 'gh', 'glab', 'cargo', 'go', 'docker', 'kubectl', 'make', 'python', 'python3', 'pip', 'pip3', 'uv', 'poetry', 'node', 'dotnet', 'mvn', 'gradle', './gradlew', 'bundle', 'rails', 'rake', 'composer', 'swift', 'xcodebuild', 'flutter', 'dart', 'brew', 'terraform']);
  // ファイルを触るツール（ファイルが違っても、同じツールなら似た承認とする）
  const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'LS']);

  const isSpecPending = (c) => c.specState === 'pending' && (c.status === 'review' || c.status === 'failed');

  // 画面に要る分だけを持つ、タスクの要約
  function cardInfo(c) {
    return { id: c.id, title: String(c.title || ''), repoPath: String(c.repoPath || ''), agent: c.agent || '', status: c.status || '' };
  }

  /**
   * 全部のタスクから、自分の操作を待っている承認と質問を集める（古い順）
   * @returns {Array<{kind:'permission'|'question'|'spec', key:string, card:object, at:number, ...}>}
   */
  function collect(cards) {
    const out = [];
    for (const c of Array.isArray(cards) ? cards : []) {
      if (!c || !c.id) continue;
      const card = cardInfo(c);
      for (const r of Array.isArray(c.permissions) ? c.permissions : []) {
        if (!r || !r.id) continue;
        out.push({ kind: 'permission', key: `p:${r.id}`, card, reqId: r.id, toolName: String(r.toolName || ''), summary: String(r.summary || ''), detail: String(r.detail || ''), at: Number(r.at) || 0 });
      }
      for (const r of Array.isArray(c.questions) ? c.questions : []) {
        if (!r || !r.id || !Array.isArray(r.questions) || !r.questions.length) continue;
        out.push({ kind: 'question', key: `q:${r.id}`, card, reqId: r.id, questions: r.questions, at: Number(r.at) || 0 });
      }
      if (isSpecPending(c) && Array.isArray(c.specQuestions) && c.specQuestions.length) {
        out.push({ kind: 'spec', key: `s:${c.id}`, card, questions: c.specQuestions, at: Number(c.finishedAt || c.startedAt || c.createdAt) || 0 });
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }

  function inputOf(item) {
    try {
      const v = JSON.parse(item.detail || '');
      return v && typeof v === 'object' ? v : null;
    } catch {
      return null;
    }
  }

  // コマンドの最初の語（環境変数の代入と、先頭の「cd ... &&」は飛ばす）
  function commandHead(cmd) {
    let s = String(cmd || '').trim();
    s = s.replace(/^cd\s+\S+\s*(&&|;)\s*/, '');
    const words = s.split(/\s+/).filter(Boolean);
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
    if (!words.length) return '';
    const first = words[0];
    const second = words[1] && !words[1].startsWith('-') && /^[\w:./@-]+$/.test(words[1]) ? words[1] : '';
    if (TWO_WORD.has(first) && second) {
      // npm run test → npm run test（run / exec の次まで見る）
      if ((second === 'run' || second === 'exec' || second === 'run-script') && words[2] && !words[2].startsWith('-')) return `${first} ${second} ${words[2]}`;
      return `${first} ${second}`;
    }
    return first;
  }

  function hostOf(url) {
    try {
      return new URL(String(url)).host;
    } catch {
      return '';
    }
  }

  /**
   * 似た承認かどうかのキー。キーと、まとめたときに見せる名前（label）を返す
   * Bash はコマンドの最初の語（npm・git などは2語目まで）、ファイルを触るツールはツール名、WebFetch はサイトで分ける
   */
  function similarKey(item) {
    const tool = item.toolName || '';
    const input = inputOf(item);
    if (tool === 'Bash' || tool === 'shell' || tool === 'exec_command') {
      const cmd = (input && (typeof input.command === 'string' ? input.command : Array.isArray(input.command) ? input.command.join(' ') : '')) || item.summary;
      const head = commandHead(cmd);
      return { key: `${tool}:${head}`, label: head ? `${tool}: ${head}` : tool };
    }
    if (FILE_TOOLS.has(tool)) return { key: tool, label: tool };
    if (tool === 'WebFetch') {
      const host = hostOf((input && input.url) || item.summary);
      return { key: `${tool}:${host}`, label: host ? `${tool}: ${host}` : tool };
    }
    return { key: tool, label: tool };
  }

  /**
   * 並べる単位にまとめる。似た承認が2件以上あれば1つのまとまり（group）にし、最初の1件の位置に置く
   * @returns {Array<{type:'group', key, label, items} | {type:'item', key, item}>}
   */
  function group(items) {
    const list = Array.isArray(items) ? items : [];
    const byKey = new Map();
    for (const it of list) {
      if (it.kind !== 'permission') continue;
      const k = similarKey(it);
      if (!byKey.has(k.key)) byKey.set(k.key, { label: k.label, items: [] });
      byKey.get(k.key).items.push(it);
    }
    const out = [];
    const placed = new Set();
    for (const it of list) {
      if (it.kind !== 'permission') {
        out.push({ type: 'item', key: it.key, item: it });
        continue;
      }
      const k = similarKey(it).key;
      const g = byKey.get(k);
      if (g.items.length < 2) {
        out.push({ type: 'item', key: it.key, item: it });
        continue;
      }
      if (placed.has(k)) continue;
      placed.add(k);
      out.push({ type: 'group', key: `g:${k}`, label: g.label, items: g.items });
    }
    return out;
  }

  // 並べたものの中で、選んでいたものの次に選ぶもの（片付けたあと、同じ位置か、なければ1つ前）
  function nextSelection(prevKeys, nextEntries, selectedKey) {
    const keys = nextEntries.map((e) => e.key);
    if (!keys.length) return null;
    if (selectedKey && keys.includes(selectedKey)) return selectedKey;
    const at = selectedKey ? prevKeys.indexOf(selectedKey) : -1;
    if (at < 0) return keys[0];
    // 前にあったもののうち、まだ残っている次のもの
    for (let i = at + 1; i < prevKeys.length; i++) if (keys.includes(prevKeys[i])) return prevKeys[i];
    for (let i = at - 1; i >= 0; i--) if (keys.includes(prevKeys[i])) return prevKeys[i];
    return keys[Math.min(at, keys.length - 1)];
  }

  // 件数（まとまりは中の件数で数える）
  function count(items) {
    return Array.isArray(items) ? items.length : 0;
  }

  return { collect, group, similarKey, commandHead, nextSelection, count, isSpecPending };
});
