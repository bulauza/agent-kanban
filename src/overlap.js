// 走っているタスクどうしで、変更しているファイル・関数が重なっていないかを調べる（衝突の予告）
// git の差分（-U0）から「どのファイルの、どの関数を触っているか」を取り出し、2つのタスクで比べる
// 重なっていたら両方のカードに出し、「片方を待たせる」「先に片方をマージ」「そのまま続ける」を選べるようにする
const fs = require('fs');
const git = require('./git');
const { tr } = require('../renderer/i18n');
const IssueRef = require('../renderer/issue-ref');

const MAX_FILES = 20; // 1組の重なりで覚えておくファイルの数
const MAX_FUNCS = 8; // 1つのファイルで覚えておく関数の数

// 関数名に見えない言葉（ハンクの見出しの行に出やすい制御構文など）
const NOT_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'async', 'await', 'new', 'typeof', 'sizeof', 'else', 'do', 'try', 'with', 'elif', 'except']);

/**
 * ハンクの見出し（@@ -1,2 +3,4 @@ の後ろ。git が見つけた、変更を囲む関数やクラスの行）から関数名を取り出す
 * @returns {string|null}
 */
function funcName(context) {
  const s = String(context || '').trim();
  if (!s) return null;
  const pats = [
    /\b(?:def|func|fn|function|sub|proc)\s+\*?\s*(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]*)/, // def foo / func (r *T) foo / function* foo
    /\b([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/, // foo = () => / foo: function
    /([A-Za-z_$][\w$]*)\s*\(/, // foo(…) { / int foo(…)
    /\b(?:class|struct|interface|trait|enum|impl|module|type)\s+([A-Za-z_$][\w$]*)/,
  ];
  for (const p of pats) {
    const m = s.match(p);
    if (m && !NOT_NAMES.has(m[1])) return m[1];
  }
  return null;
}

/**
 * git diff -U0 の出力から、ファイルごとに触っている関数を取り出す
 * @returns {Map<string, Set<string>>} ファイル → 関数名（分からなければ空の Set）
 */
function touchesFromDiff(diffText) {
  const out = new Map();
  let file = null;
  for (const line of String(diffText || '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = null;
      continue;
    }
    if (line.startsWith('+++ ') || line.startsWith('--- ')) {
      const p = line.slice(4).trim();
      if (p === '/dev/null') continue;
      const name = p.replace(/^[ab]\//, '');
      // 消したファイルは --- 側にしか名前がないので、--- でも覚える（+++ があれば上書き）
      if (line.startsWith('+++ ') || !file) file = name;
      if (!out.has(file)) out.set(file, new Set());
      continue;
    }
    if (file && line.startsWith('@@')) {
      const m = line.match(/^@@[^@]*@@(.*)$/);
      const f = m && funcName(m[1]);
      if (f) out.get(file).add(f);
    }
  }
  return out;
}

// ほかの形（{ file: [funcs] } など）からも Map にそろえる
function toMap(touches) {
  if (touches instanceof Map) return touches;
  const m = new Map();
  for (const [k, v] of Object.entries(touches || {})) m.set(k, new Set(v || []));
  return m;
}

/**
 * 2つのタスクの「触っているところ」が重なっているところ
 * @returns {{file: string, funcs: string[]}[]} 重なっているファイル（両方で同じ関数を触っていれば funcs に入る）
 */
function overlapOf(a, b) {
  const ma = toMap(a);
  const mb = toMap(b);
  const out = [];
  for (const [file, fa] of ma) {
    if (!mb.has(file)) continue;
    const fb = mb.get(file);
    const funcs = [...fa].filter((f) => fb.has(f)).sort().slice(0, MAX_FUNCS);
    out.push({ file, funcs });
  }
  out.sort((x, y) => y.funcs.length - x.funcs.length || x.file.localeCompare(y.file));
  return out.slice(0, MAX_FILES);
}

// 「そのまま続ける」を押したときの重なりと比べるための印（ファイル名だけ。関数が増えただけでは出し直さない）
function filesKey(files) {
  return [...new Set((files || []).map((f) => f.file))].sort().join('\n');
}

// 前に「そのまま続ける」を押したときより、重なるファイルが増えたか
function grewSince(files, ackKey) {
  if (ackKey == null) return true;
  const acked = new Set(String(ackKey).split('\n').filter(Boolean));
  return (files || []).some((f) => !acked.has(f.file));
}

// 画面・ログでほかのタスクを指すときの名前（Issue があれば #15 など、なければタイトル）
function labelOf(c) {
  if (!c) return '';
  if (c.issue) return IssueRef.keyOf(c.issue);
  const t = String(c.title || '').trim();
  return tr('「{name}」', { name: t.length > 24 ? `${t.slice(0, 23)}…` : t });
}

// ログに出す、重なっているところの短い説明（auth.js の login() ほか 2 件）
function placeText(files) {
  const list = files || [];
  if (!list.length) return '';
  const f = list[0];
  const name = f.funcs && f.funcs.length ? tr('{file} の {func}()', { file: f.file, func: f.funcs[0] }) : f.file;
  return list.length > 1 ? tr('{v} ほか {n} ファイル', { v: name, n: list.length - 1 }) : name;
}

const CONTINUE_LINE = 'worktree の今の状態を確かめて、止まったところから作業を続けてください。';

// 待たせていたタスクを、相手がマージされたあとに続けるときの指示
function continuePrompt(other, base, merged) {
  const who = labelOf(other) || 'ほかのタスク';
  const lines = merged
    ? [`同じファイルを触っていた ${who} が \`${base}\` にマージされたので、待っていた作業を続けます。`, `まず \`git merge ${base}\` で ${base} の新しい変更をこのブランチに取り込み、コンフリクトしたら両方の変更の意図を保つように解消してコミットしてください。`]
    : [`同じファイルを触っていた ${who} が終わったので、待っていた作業を続けます。`];
  lines.push(CONTINUE_LINE);
  return lines.join('\n');
}

/**
 * AgentManager に衝突の予告のメソッドを足す
 * @param {Function} AgentManager
 * @param {{ isChat: Function, isNoGit: Function }} deps
 */
function install(AgentManager, deps) {
  const { isChat, isNoGit } = deps;
  const proto = AgentManager.prototype;

  // 一定の間隔で、走っているタスクどうしの重なりを確かめる
  proto.watchOverlaps = function watchOverlaps(intervalMs = 30000) {
    this.unwatchOverlaps();
    this.checkOverlaps().catch(() => {});
    this.overlapTimer = setInterval(() => this.checkOverlaps().catch(() => {}), intervalMs);
    this.overlapTimer.unref?.();
  };

  proto.unwatchOverlaps = function unwatchOverlaps() {
    if (this.overlapTimer) clearInterval(this.overlapTimer);
    this.overlapTimer = null;
  };

  // 少しあとで確かめ直す（マージ・破棄・実行の終わりのあと。続けて呼ばれても1回にまとめる）
  proto.soonCheckOverlaps = function soonCheckOverlaps() {
    if (this.overlapSoon || this.shuttingDown) return;
    this.overlapSoon = setTimeout(() => {
      this.overlapSoon = null;
      this.checkOverlaps().catch(() => {});
    }, 200);
    this.overlapSoon.unref?.();
  };

  // 重なりを調べるタスク（マージ前で、worktree で作業しているもの）
  proto.overlapTarget = function overlapTarget(c) {
    return !!c && !isChat(c) && !isNoGit(c) && !c.readOnly && !c.afterDone && ['running', 'queued', 'review', 'failed'].includes(c.status) && !!c.worktreePath && !!c.branch;
  };

  // 重なっていて当たり前の組（親とサブタスク・Pipeline の親と枝・同じ指示で競争しているタスク）
  proto.overlapRelated = function overlapRelated(a, b) {
    if (this.subtaskParentOf(a) === b || this.subtaskParentOf(b) === a) return true;
    if (this.relayParentOf(a) === b || this.relayParentOf(b) === a) return true;
    return !!(a.compete && b.compete && a.compete.group === b.compete.group);
  };

  /**
   * 走っているタスクどうしで、変更しているファイル・関数が重なっていないかを確かめて c.overlaps に入れる。
   * 新しく重なり始めたら、両方のカードのログと通知で知らせる。待たせているタスクの相手が終わっていたら、続きを動かす
   */
  proto.checkOverlaps = async function checkOverlaps() {
    // 確かめている途中なら、それが終わってから確かめ直す（途中のものは、呼ばれる前の状態を見ているかもしれない）
    while (this.checkingOverlaps) await this.checkingOverlaps.catch(() => {});
    const run = (async () => {
      await this.releaseFinishedOverlapHolds();
      const cards = this.store.cards.filter((c) => this.overlapTarget(c) && fs.existsSync(c.worktreePath));
      const touches = new Map();
      for (const c of cards) {
        if (this.shuttingDown) return;
        try {
          touches.set(c.id, touchesFromDiff(await git.touchDiff(c.worktreePath, c.baseBranch, c.baseCommit)));
        } catch {
          /* git が動かないなど。次の回にまた確かめる */
        }
      }
      const next = new Map(cards.map((c) => [c.id, []]));
      const now = Date.now();
      for (let i = 0; i < cards.length; i++) {
        for (let j = i + 1; j < cards.length; j++) {
          const a = cards[i];
          const b = cards[j];
          if (a.repoPath !== b.repoPath || !touches.has(a.id) || !touches.has(b.id) || this.overlapRelated(a, b)) continue;
          const files = overlapOf(touches.get(a.id), touches.get(b.id));
          if (!files.length) continue;
          next.get(a.id).push({ with: b.id, files });
          next.get(b.id).push({ with: a.id, files });
        }
      }
      const fresh = []; // 新しく重なり始めた（または重なるファイルが増えた）組
      for (const c of this.store.cards) {
        let list;
        if (!next.has(c.id)) list = []; // 作業中ではなくなった
        else if (!touches.has(c.id)) continue; // git が動かなかった: 前のまま
        else {
          list = next.get(c.id);
          // 相手の git が動かなかったときは、その相手との重なりを前のまま残す
          for (const x of c.overlaps || []) if (next.has(x.with) && !touches.has(x.with)) list.push(x);
        }
        const prev = new Map((c.overlaps || []).map((x) => [x.with, x]));
        const ack = { ...(c.overlapAck || {}) };
        const items = list.map((x) => {
          if (x.at) return x;
          const p = prev.get(x.with);
          const acked = !grewSince(x.files, ack[x.with]);
          const grew = !p || grewSince(x.files, filesKey(p.files));
          if (grew && !acked && c.id < x.with) fresh.push({ a: c.id, b: x.with, files: x.files }); // 組ごとに1回
          return { with: x.with, files: x.files, at: p ? p.at : now, ...(acked ? { acked: true } : {}) };
        });
        // 重ならなくなった組の「そのまま続ける」は忘れる（また重なったら、もう一度知らせる）
        for (const k of Object.keys(ack)) if (!items.some((x) => x.with === k)) delete ack[k];
        const strip = (l) => JSON.stringify((l || []).map((x) => ({ ...x, at: 0 })));
        const ackChanged = JSON.stringify(ack) !== JSON.stringify(c.overlapAck || {});
        if (strip(items) === strip(c.overlaps) && !ackChanged) continue;
        if (items.length) c.overlaps = items;
        else delete c.overlaps;
        if (Object.keys(ack).length) c.overlapAck = ack;
        else delete c.overlapAck;
        this.changed(c);
      }
      for (const f of fresh) this.announceOverlap(this.store.card(f.a), this.store.card(f.b), f.files);
    })();
    this.checkingOverlaps = run;
    try {
      await run;
    } finally {
      this.checkingOverlaps = null;
    }
  };

  // 重なり始めたことを、両方のカードのログと通知で知らせる
  proto.announceOverlap = function announceOverlap(a, b, files) {
    if (!a || !b) return;
    if ((a.overlapHold && a.overlapHold.with === b.id) || (b.overlapHold && b.overlapHold.with === a.id)) return; // もう待たせている
    const where = placeText(files);
    for (const [c, o] of [[a, b], [b, a]]) {
      const body = tr('{other} と {where} が重なっています。開いて「片方を待たせる」「先に片方をマージ」「そのまま続ける」から選べます', { other: labelOf(o), where });
      this.log(c, 'system', body);
      this.notify(c, 'overlap', tr('ファイルの重なり: {title}', { title: c.title }), body);
    }
  };

  /**
   * 重なっている相手（withId）がマージされるまで、このタスク（id）を待たせる。
   * 動いていれば止め、相手がマージされるか完了したら、自動で続きを動かす
   */
  proto.waitForOverlap = function waitForOverlap(id, withId) {
    const c = this.must(id);
    const o = this.must(withId);
    if (id === withId) throw new Error(tr('相手のタスクを選んでください'));
    if (c.overlapHold) throw new Error(tr('このタスクはもう {other} を待っています', { other: labelOf(this.store.card(c.overlapHold.with)) }));
    if (o.overlapHold && o.overlapHold.with === id) throw new Error(tr('{other} がこのタスクを待っているので、待たせ合いにはできません', { other: labelOf(o) }));
    if (!this.overlapTarget(c)) throw new Error(tr('作業中のタスクだけ待たせられます'));
    if (!this.overlapTarget(o)) throw new Error(tr('{other} はもう作業中ではありません', { other: labelOf(o) }));
    if (c.mergeQueue) throw new Error(tr('マージキューに入っているタスクは待たせられません。キューから外してください'));
    const entry = (c.overlaps || []).find((x) => x.with === withId);
    const hold = { with: withId, at: Date.now(), files: entry ? entry.files.map((f) => f.file).slice(0, 10) : [] };
    if (c.status === 'queued') {
      // まだ動かしていない指示は、相手を待ったあとに渡す
      if (c.pendingPrompt) hold.pending = { prompt: c.pendingPrompt, attachments: c.pendingAttachments || null };
      this.stop(id);
    } else if (c.status === 'running') {
      hold.stopped = true;
      this.stop(id);
    }
    c.overlapHold = hold;
    this.log(c, 'system', tr('{other} のマージを待ちます（{where} が重なっているため）。{other2} がマージされるか完了したら、自動で続けます', { other: labelOf(o), other2: labelOf(o), where: entry ? placeText(entry.files) : tr('同じファイル') }));
    this.log(o, 'system', tr('{other} を待たせています。先にこのタスクをマージしてください', { other: labelOf(c) }));
    this.changed(c);
    this.changed(o);
    return { waiting: true, stopped: !!hold.stopped };
  };

  // 待たせているタスクの相手が、なくなったか完了していたら、待つのをやめて続きを動かす
  proto.releaseFinishedOverlapHolds = async function releaseFinishedOverlapHolds() {
    for (const c of [...this.store.cards]) {
      const h = c.overlapHold;
      if (!h || !this.store.card(c.id)) continue;
      if (!this.overlapTarget(c)) {
        // 待っているあいだに、このタスク自身がマージ・完了された: 動かさずに、待つのをやめるだけ
        c.overlapHold = null;
        this.changed(c);
        continue;
      }
      const o = this.store.card(h.with);
      if (o && o.status !== 'done') continue;
      this.releaseOverlapHoldSafe(c, { other: o, merged: !!(o && c.baseBranch && (o.mergedInto || []).includes(c.baseBranch)) });
    }
  };

  // マージした（merged をマージ先 target に）: このタスクを待っていたタスクの、待つのをやめる
  proto.overlapPeerMerged = function overlapPeerMerged(merged, target) {
    for (const c of [...this.store.cards]) {
      if (!c.overlapHold || c.overlapHold.with !== merged.id) continue;
      this.releaseOverlapHoldSafe(c, { other: merged, merged: !c.baseBranch || c.baseBranch === target, base: target });
    }
    this.soonCheckOverlaps();
  };

  proto.releaseOverlapHoldSafe = function releaseOverlapHoldSafe(c, opts) {
    try {
      this.releaseOverlapHold(c.id, opts);
    } catch (err) {
      c.overlapHold = null;
      this.log(c, 'error', tr('待っていたタスクを続けられませんでした: {message}', { message: err.message }));
      this.changed(c);
    }
  };

  /**
   * 待つのをやめる（相手が終わったとき、または「今すぐ続ける」）。止めていたら続きを動かす
   * @param {{ other?: object, merged?: boolean, manual?: boolean, base?: string }} opts
   */
  proto.releaseOverlapHold = function releaseOverlapHold(id, { other, merged = false, manual = false, base } = {}) {
    const c = this.must(id);
    const h = c.overlapHold;
    if (!h) throw new Error(tr('このタスクは待っていません'));
    const o = other || this.store.card(h.with) || null;
    c.overlapHold = null;
    const who = labelOf(o) || tr('相手のタスク');
    const into = base || c.baseBranch;
    if (manual) this.log(c, 'system', tr('{other} を待つのをやめました', { other: who }));
    else if (merged) this.log(c, 'system', tr('{other} が {base} にマージされたので、待つのをやめました', { other: who, base: into }));
    else this.log(c, 'system', tr('{other} が終わったので、待つのをやめました', { other: who }));
    if (!this.overlapTarget(c) || c.status === 'running' || c.status === 'queued') {
      this.changed(c);
      return { resumed: false };
    }
    if (h.pending && h.pending.prompt) {
      this.enqueue(c, h.pending.prompt, h.pending.attachments);
      return { resumed: true };
    }
    if (h.stopped) {
      const prompt = manual ? CONTINUE_LINE : continuePrompt(o, into, merged);
      this.log(c, 'user', prompt);
      this.enqueue(c, prompt, null, { progressFollow: true });
      return { resumed: true };
    }
    this.changed(c);
    return { resumed: false };
  };

  // 「そのまま続ける」: この組の今の重なりは知らせない（重なるファイルが増えたら、また知らせる）
  proto.continueOverlap = function continueOverlap(id, withId) {
    const c = this.must(id);
    const o = this.store.card(withId);
    const entry = (c.overlaps || []).find((x) => x.with === withId);
    if (!entry) throw new Error(tr('このタスクとの重なりはもうありません'));
    const key = filesKey(entry.files);
    for (const [x, y] of [[c, o], [o, c]]) {
      if (!x) continue;
      x.overlapAck = { ...(x.overlapAck || {}), [y.id]: key };
      x.overlaps = (x.overlaps || []).map((e) => (e.with === y.id ? { ...e, acked: true } : e));
      this.changed(x);
    }
    this.log(c, 'system', tr('{other} との重なりはそのまま続けます', { other: labelOf(o) }));
    return { ok: true };
  };
}

module.exports = { install, labelOf, continuePrompt, funcName, touchesFromDiff, overlapOf, filesKey, grewSince, MAX_FILES };
