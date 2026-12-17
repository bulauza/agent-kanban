// マージの順番待ち（マージキュー）
// レビューが済んだカードをキューに入れておくと、リポジトリごとに1つずつ
// 「マージ先（base）に追いつく → テスト（セットアップ・実行のスクリプト）→ マージ」を進める。
// キューの中身はカードの mergeQueue に持つので、アプリを終えても残り、次の起動で続きから進める。
//
// c.mergeQueue = { target, push, keep, at, state: 'waiting'|'running', step?: 'sync'|'setup'|'run'|'merge', startedAt? }
// c.mergeQueueError = 最後にキューから外れた理由（キューに入れ直す・追加指示を送ると消える）
const fs = require('fs');
const git = require('./git');
const { tr } = require('../renderer/i18n');

const MERGE_QUEUE_SCRIPT_TIMEOUT_MS = 30 * 60 * 1000; // 実行スクリプトが開発サーバーのように終わらないときも、キューを止め続けない
const MAX_CATCH_UP = 3; // テストのあいだに base が進んだら、追いつき直す回数
const STEPS = ['sync', 'setup', 'run', 'merge'];

class QueueCancelled extends Error {}

/**
 * AgentManager にマージキューのメソッドを足す
 * @param {Function} AgentManager
 * @param {{ scriptPassed: Function, scriptFailReason: Function, isChat: Function, isNoGit: Function, SHARED_REL: string }} deps
 */
function install(AgentManager, deps) {
  const { scriptPassed, scriptFailReason, isChat, isNoGit, SHARED_REL } = deps;
  const proto = AgentManager.prototype;

  // リポジトリのキュー（入れた順）
  proto.mergeQueueOf = function mergeQueueOf(repoPath) {
    return this.store.cards.filter((c) => c.mergeQueue && c.repoPath === repoPath).sort((a, b) => a.mergeQueue.at - b.mergeQueue.at);
  };

  // キューで処理している途中のカードは、追加指示・破棄・PR などを受け付けない
  proto.assertNotMergeQueueBusy = function assertNotMergeQueueBusy(c) {
    if (c && c.mergeQueue && c.mergeQueue.state === 'running') throw new Error(tr('マージキューで処理しているところです。終わるのを待つか、キューから外してください'));
  };

  /**
   * キューに入れる
   * @param {string} id
   * @param {{ target?: string, push?: boolean, keep?: boolean }} opts
   */
  proto.queueMerge = async function queueMerge(id, opts = {}) {
    const c = this.must(id);
    this.assertNotRewinding(c);
    if (isChat(c)) throw new Error(tr('会話はマージできません（タスクにすると、worktree で作業してマージできます）'));
    if (isNoGit(c)) throw new Error(tr('git で管理していないフォルダのタスクはマージできません。「完了にする」で完了にしてください'));
    this.assertNotInRelayJoin(c);
    if (c.mergeQueue) throw new Error(tr('もうマージキューに入っています'));
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('レビュー中のタスクだけマージキューに入れられます'));
    if (!c.worktreePath || !fs.existsSync(c.worktreePath)) throw new Error(tr('worktree がありません'));
    if (c.conflict) throw new Error(tr('コンフリクトを解消してから、マージキューに入れてください'));
    const target = String(opts.target || c.baseBranch || '').trim();
    if (!target) throw new Error(tr('マージ先のブランチを指定してください'));
    if (target === c.branch) throw new Error(tr('タスク自身のブランチにはマージできません'));
    git.assertSafeRef(target, tr('マージ先のブランチ名'));
    if (!(await git.branchExists(c.repoPath, target))) throw new Error(tr('ブランチ {target} が見つかりません', { target }));
    if (c.mergeQueue) throw new Error(tr('もうマージキューに入っています')); // 確かめているあいだに入った
    c.mergeQueue = { target, push: !!opts.push, keep: !!opts.keep, at: Date.now(), state: 'waiting' };
    c.mergeQueueError = null;
    const position = this.mergeQueueOf(c.repoPath).indexOf(c) + 1;
    this.log(c, 'system', tr('マージキューに入れました（{n} 番目・マージ先 {target}）。順番が来たら {target2} に追いついて、テストしてからマージします', { n: position, target, target2: target }));
    this.changed(c);
    this.kickMergeQueue(c.repoPath);
    return { position };
  };

  // キューから外す。処理の途中なら、動いているスクリプトを止めてから外す（マージしているところは外せない）
  proto.unqueueMerge = async function unqueueMerge(id) {
    const c = this.must(id);
    const q = c.mergeQueue;
    if (!q) return { removed: false };
    if (q.state === 'running') {
      if (q.step === 'merge') throw new Error(tr('マージしているところなので、キューから外せません'));
      this.mqCancel = this.mqCancel || new Set();
      this.mqCancel.add(c.id);
      await this.stopRunningScript(c.id);
      return { removed: true, stopping: true };
    }
    c.mergeQueue = null;
    this.log(c, 'system', tr('マージキューから外しました'));
    this.changed(c);
    return { removed: true };
  };

  // 起動したとき: 前回の途中だったものを待ちに戻し、キューを動かす
  proto.resumeMergeQueues = async function resumeMergeQueues() {
    const repos = new Set();
    for (const c of this.store.cards) {
      const q = c.mergeQueue;
      if (!q) continue;
      if (!STEPS.includes(q.step) && q.state === 'running') q.step = 'sync';
      if (q.state === 'running') {
        // 追いつく途中で終わった: 取り込みの途中の状態を戻す
        if (q.step === 'sync' && c.worktreePath && fs.existsSync(c.worktreePath) && (await git.mergeInProgress(c.worktreePath).catch(() => false))) {
          await git.abortMerge(c.worktreePath).catch(() => {});
        }
        q.state = 'waiting';
        delete q.step;
        delete q.startedAt;
      }
      repos.add(c.repoPath);
    }
    if (repos.size) this.store.save();
    for (const r of repos) this.kickMergeQueue(r);
  };

  // リポジトリのキューを動かす（もう動いていれば何もしない）。終わるまで待つ Promise を返す
  proto.kickMergeQueue = function kickMergeQueue(repoPath) {
    this.mqRunning = this.mqRunning || new Map();
    if (this.mqRunning.has(repoPath)) return this.mqRunning.get(repoPath);
    const p = (async () => {
      for (;;) {
        if (this.shuttingDown) return;
        const next = this.mergeQueueOf(repoPath).find((c) => c.mergeQueue.state === 'waiting');
        if (!next) return;
        await this.runMergeQueueItem(next).catch((err) => this.dropFromMergeQueue(next, err.message));
      }
    })().finally(() => this.mqRunning.delete(repoPath));
    this.mqRunning.set(repoPath, p);
    return p;
  };

  // キューから外して、理由をカードに残す
  proto.dropFromMergeQueue = function dropFromMergeQueue(c, reason, { notify = true } = {}) {
    if (this.mqCancel) this.mqCancel.delete(c.id);
    if (!this.store.card(c.id)) return;
    c.mergeQueue = null;
    c.mergeQueueError = reason;
    this.log(c, 'error', tr('マージキューから外しました: {reason}', { reason }));
    if (notify) this.notify(c, 'failed', tr('マージキュー: {title}', { title: c.title }), reason);
    this.changed(c);
  };

  proto.mqCheck = function mqCheck(c) {
    if (this.shuttingDown) throw new QueueCancelled('shutdown');
    if (!this.store.card(c.id) || !c.mergeQueue) throw new QueueCancelled('removed');
    if (this.mqCancel && this.mqCancel.has(c.id)) throw new QueueCancelled('cancel');
  };

  proto.mqStep = function mqStep(c, step) {
    c.mergeQueue.step = step;
    this.changed(c);
  };

  /**
   * 1つ進める: base に追いつく → テスト → マージ
   */
  proto.runMergeQueueItem = async function runMergeQueueItem(c) {
    const q = c.mergeQueue;
    const top = c.repoPath;
    const target = q.target;
    const wt = c.worktreePath;
    // 待っているあいだに変わったこと
    if (!['review', 'failed'].includes(c.status)) return this.dropFromMergeQueue(c, tr('レビュー中ではなくなりました'));
    if (!wt || !fs.existsSync(wt)) return this.dropFromMergeQueue(c, tr('worktree がありません'));
    if (c.conflict) return this.dropFromMergeQueue(c, tr('コンフリクトの解消が終わっていません'));
    if (this.rewinding.has(c.id) || (this.merging && this.merging.has(c.id))) return this.dropFromMergeQueue(c, tr('ほかの操作をしているところでした'));
    if (await git.mergeInProgress(wt)) return this.dropFromMergeQueue(c, tr('コンフリクトの解消が終わっていません'));
    if (!(await git.branchExists(top, target))) return this.dropFromMergeQueue(c, tr('ブランチ {target} が見つかりません', { target }));

    q.state = 'running';
    q.startedAt = Date.now();
    this.log(c, 'system', tr('マージキューの順番が来ました。{target} に追いついて、テストしてからマージします', { target }));
    try {
      let rounds = 0;
      for (;;) {
        rounds += 1;
        // 1. base に追いつく
        this.mqStep(c, 'sync');
        const ok = await this.mqCatchUp(c, top, target, wt);
        if (!ok) return;
        // 2. テスト
        await this.mqTest(c);
        // テストのあいだに base が進んでいたら、もう一度追いついてテストする
        this.mqCheck(c);
        if (q.push) await this.syncWithOrigin(c, top, target);
        const behind = await git.countCommits(top, `${c.branch}..${target}`);
        if (behind === 0) break;
        if (rounds >= MAX_CATCH_UP) return this.dropFromMergeQueue(c, tr('テストしているあいだに {target} が何度も進んだので、マージしませんでした。もう一度キューに入れてください', { target }));
        this.log(c, 'system', tr('テストしているあいだに {target} が進んだので、もう一度追いついてテストします', { target }));
      }
      // 3. マージ
      this.mqCheck(c);
      this.mqStep(c, 'merge');
      const res = await this.merge(c.id, { target, push: q.push, keep: q.keep, fromQueue: true });
      if (res && res.conflict) return this.dropFromMergeQueue(c, tr('{target} とコンフリクトしたので、マージを中止しました', { target }));
      if (this.store.card(c.id)) {
        c.mergeQueue = null;
        c.mergeQueueError = null;
        this.log(c, 'system', tr('マージキュー: {target} にマージしました', { target }));
        this.changed(c);
      }
    } catch (err) {
      const cancelled = err instanceof QueueCancelled;
      // 追いつく途中で止めた・失敗したら、取り込みの途中の状態を戻す
      if ((cancelled || q.step === 'sync') && wt && fs.existsSync(wt) && (await git.mergeInProgress(wt).catch(() => false))) await git.abortMerge(wt).catch(() => {});
      if (!cancelled) throw err;
      if (this.mqCancel) this.mqCancel.delete(c.id);
      if (err.message === 'shutdown' || !this.store.card(c.id)) return; // 終わるとき: 次の起動で続きから
      c.mergeQueue = null;
      this.log(c, 'system', tr('マージキューから外しました'));
      this.changed(c);
    }
  };

  // base（マージ先）をタスクのブランチに取り込む。コンフリクトしたら取り込みを戻し、カードにコンフリクトとして出して false
  proto.mqCatchUp = async function mqCatchUp(c, top, target, wt) {
    const q = c.mergeQueue;
    await this.holdHumanEdits(c);
    await git.commitAll(wt, this.commitMessageFor(c));
    this.mqCheck(c);
    if (q.push) await this.syncWithOrigin(c, top, target);
    this.mqCheck(c);
    const behind = await git.countCommits(top, `${c.branch}..${target}`);
    if (behind === 0) {
      this.log(c, 'system', tr('{target} の最新はもう取り込まれています', { target }));
      return true;
    }
    const files = await git.startMerge(wt, target);
    if (files.length) {
      await git.abortMerge(wt).catch(() => {});
      c.conflict = { target, files, push: q.push, keep: q.keep, at: Date.now() };
      c.conflictResolved = null;
      this.dropFromMergeQueue(c, tr('{target} に追いつこうとしたところ、コンフリクトしました（{v}）。解消してから、もう一度キューに入れてください', { target, v: files.join(', ') }));
      return false;
    }
    await git.finishMerge(wt);
    await this.markWorktree(c);
    this.log(c, 'system', tr('{target} の新しいコミット {n} 件をタスクのブランチに取り込みました', { target, n: behind }));
    this.changed(c);
    return true;
  };

  // テスト: セットアップ・実行のスクリプトを順に動かす。失敗したらキューから外す（throw）
  proto.mqTest = async function mqTest(c) {
    const kinds = ['setup', 'run'].filter((k) => this.scriptOf(c, k));
    if (!kinds.length) {
      this.log(c, 'system', tr('テストに使うスクリプト（セットアップ・実行）が設定されていないので、テストせずに進めます'));
      return;
    }
    const names = { setup: tr('セットアップスクリプト'), run: tr('実行スクリプト') };
    for (const kind of kinds) {
      this.mqCheck(c);
      const script = this.scriptOf(c, kind);
      if (!(await this.allowScript(c, kind, script))) throw new Error(tr('リポジトリで共有しているスクリプト（{file}）を動かすのを許可しませんでした', { file: SHARED_REL }));
      this.mqCheck(c);
      await this.stopRunningScript(c.id);
      await this.ensureDevPort(c);
      this.mqStep(c, kind);
      this.log(c, 'system', tr('マージキューのテスト: {name}を実行します', { name: names[kind] }));
      // 結果を記録し、不安定なテストが落ちたときは、キューから外す前に1回だけやり直す（名前は言語によらないものにする）
      const sha = await git.revParse(c.worktreePath, 'HEAD').catch(() => '');
      let run;
      // この実行から読み取ったテスト結果（src/test-results.js）。終了コードが 0 でも、落ちたテストがあれば通らなかったとみなす
      const testsOf = (r) => (c.testReport && c.testReport.script && r && c.testReport.script.at === r.endedAt ? c.testReport.script : null);
      const res = await this.runTestWithFlakyRetry(c, {
        name: `merge-queue:${kind}`,
        sha,
        src: 'queue',
        runTest: async () => {
          this.mqCheck(c);
          if (run) await this.stopRunningScript(c.id);
          run = await this.execScript(c, kind, script, { auto: true, timeoutMs: (this.opts && this.opts.mergeQueueTimeoutMs) || MERGE_QUEUE_SCRIPT_TIMEOUT_MS });
          this.mqCheck(c);
          const tests = testsOf(run);
          return scriptPassed(run) && !(tests && tests.failed);
        },
      });
      if (!res.ok) {
        const tests = testsOf(run);
        const failedNames = tests && tests.failed ? `\n${tr('落ちたテスト: {names}', { names: (tests.failedTests || []).slice(0, 10).join(', ') || tests.failed })}` : '';
        if (scriptPassed(run) && tests && tests.failed) throw new Error(tr('{name}は終わりましたが、テストが {n} 件落ちています', { name: names[kind], n: tests.failed }) + failedNames);
        const out = String(run.output || '').slice(-2000).trim();
        throw new Error(tr('{name}が失敗しました（{reason}）', { name: names[kind], reason: scriptFailReason(run) }) + failedNames + (out ? `\n${out}` : ''));
      }
      if (kind === 'setup') delete c.setupPending;
      this.log(c, 'system', tr('マージキューのテスト: {name}が通りました', { name: names[kind] }));
    }
  };
}

module.exports = { install, MERGE_QUEUE_SCRIPT_TIMEOUT_MS, MAX_CATCH_UP };
