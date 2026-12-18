// 完了まで自動で進める（オートパイロット）
// プロジェクトの設定 autopilot をオンにしたリポジトリで作ったタスクは、
//   設計の段階（仕様の確認の質問）だけ人とやり取りし、
//   開発が始まってからは、承認・質問・計画の確認・サブタスクの提案で止まらずに進め、
//   終わったら テスト（セットアップ・実行のスクリプト）→ 別のエージェントのレビュー → PR → CI（あれば）→ 自動マージ
// まで進めて「完了」にする。うまくいかなければ、そこで止めてレビュー待ちに戻し、人に知らせる。
//
// カードには c.autopilot = { stage, testRounds, reviewRounds, nudges, reason, at, prAt, reviewer } として覚える。
//   stage: build（作業中）/ test（テスト中）/ review（レビュー中）/ pr（PR を作っている）/ ci（CI を待っている）/
//          merging（マージしている）/ done（マージされた）/ stopped（止めて人に渡した）
// サブタスクのカードは c.autopilot を持たず、親のカードの c.autopilot に従う（承認・質問だけ自動にする。テスト・レビュー・PR は親がする）
const git = require('./git');
const { tr } = require('../renderer/i18n');

const MAX_TEST_ROUNDS = 3; // テストが落ちたときに直させる回数
const MAX_REVIEW_ROUNDS = 3; // レビューの指摘を直させる回数
const MAX_NUDGES = 3; // 文章で質問して止まったときに「自分で決めて進めて」と返す回数
const NO_CI_GRACE_MS = 90 * 1000; // PR を作ってから、CI のチェックが1つも出てこなければ「CI なし」とみなすまでの時間
const REVIEW_TIMEOUT_MS = 15 * 60 * 1000;
const TEST_TIMEOUT_MS = 30 * 60 * 1000; // 実行スクリプトが開発サーバーのように終わらないときも、止め続けない
const MAX_REVIEW_DIFF = 60000;
const STAGES = ['build', 'test', 'review', 'pr', 'ci', 'merging', 'done', 'stopped'];

const REVIEW_OK = '[[REVIEW:OK]]';
const REVIEW_CHANGES = '[[REVIEW:CHANGES]]';

function newState() {
  return { stage: 'build', testRounds: 0, reviewRounds: 0, nudges: 0, reason: null, at: Date.now() };
}

/**
 * レビューの返事を読む。印がなければ、指摘ありとみなさない（読めない返事で止め続けない）
 * @returns {{ ok: boolean, comments: string }}
 */
function parseReview(text) {
  const t = String(text || '').trim();
  if (t.includes(REVIEW_CHANGES)) {
    const comments = t.split(REVIEW_CHANGES).slice(1).join('\n').replace(REVIEW_OK, '').trim();
    return { ok: !comments, comments };
  }
  return { ok: true, comments: '' };
}

function buildReviewPrompt(c, diff) {
  const cut = diff.length > MAX_REVIEW_DIFF;
  const checklist = (c.doneChecklist && Array.isArray(c.doneChecklist.items) ? c.doneChecklist.items : []).map((x) => `- ${x.item}`).join('\n');
  return [
    tr('あなたはコードレビューをする人です。下のタスクの変更（差分）をレビューしてください。ファイルは読んでかまいませんが、書き換えないでください。'),
    '',
    `## ${tr('タスク')}`,
    c.title,
    '',
    String(c.prompt || '').slice(0, 8000),
    ...(checklist ? ['', `## ${tr('完了の条件')}`, checklist] : []),
    '',
    `## ${tr('差分')}${cut ? tr('（長いので途中まで。続きは worktree のファイルを読んでください）') : ''}`,
    '```diff',
    cut ? diff.slice(0, MAX_REVIEW_DIFF) : diff,
    '```',
    '',
    `## ${tr('返事の形')}`,
    tr('- マージしてよければ、1行目に {ok} とだけ書いてください', { ok: REVIEW_OK }),
    tr('- 直すべきところ（バグ・タスクの指示を満たしていない・テストが足りない・危ない変更）があれば、1行目に {changes} と書き、2行目から直すことを番号付きで短く書いてください', { changes: REVIEW_CHANGES }),
    tr('- 好みの違い・小さな言い回しだけなら、指摘にせず {ok} にしてください', { ok: REVIEW_OK }),
  ].join('\n');
}

function buildReviewFixPrompt(comments, round, max) {
  return [
    tr('（完了まで自動で進めています）別のエージェントのレビューで、次の指摘がありました（{n}/{max} 回目）。直してください。直したら、確かめた内容を短く報告してください。人への質問はせず、迷うところは妥当な判断で決めて進めてください。', { n: round, max }),
    '',
    comments,
  ].join('\n');
}

function buildTestFixPrompt(message, round, max) {
  return [
    tr('（完了まで自動で進めています）テスト（セットアップ・実行のスクリプト）が通りませんでした（{n}/{max} 回目）。原因を調べて直してください。人への質問はせず、迷うところは妥当な判断で決めて進めてください。', { n: round, max }),
    '',
    '```',
    String(message || '').slice(-6000),
    '```',
  ].join('\n');
}

function nudgePrompt() {
  return tr('（完了まで自動で進めています）人への質問には答えられません。いちばん妥当だと思う案を自分で選び、選んだ理由を1行書いてから、作業を最後まで進めてください。');
}

/**
 * PR の CI の結果から、次にすることを決める
 * @param {object|null} checks  gh.summarizeChecks の形
 * @param {number} prAt  PR を作った時刻
 * @returns {'merge'|'wait'|'fail'|'attention'}
 */
function decideCi(checks, prAt, now = Date.now()) {
  if (!checks || !checks.total) return now - (prAt || 0) >= NO_CI_GRACE_MS ? 'merge' : 'wait';
  if (checks.pending > 0 || checks.state === 'PENDING') return 'wait';
  if (checks.state === 'SUCCESS') return 'merge';
  if (checks.state === 'FAILURE') return 'fail';
  return 'attention';
}

/**
 * AgentManager に、完了まで自動で進めるためのメソッドを足す
 * @param {Function} AgentManager
 * @param {{ isChat: Function, isNoGit: Function, inSpecCheck: Function, truncate: Function, scriptPassed: Function, scriptFailReason: Function, SHARED_REL: string, providers: object }} deps
 */
function install(AgentManager, deps) {
  const { isChat, isNoGit, inSpecCheck, truncate, scriptPassed, scriptFailReason, SHARED_REL, providers } = deps;
  const proto = AgentManager.prototype;

  // 作るタスクを、完了まで自動で進めるか（プロジェクトの設定）
  proto.autopilotFor = function autopilotFor(repo, { readOnly, noGit, relay, compete } = {}) {
    if (this.store.repoSettings(repo).autopilot !== true) return false;
    return !readOnly && !noGit && !compete && !(relay && relay.branchOf);
  };

  // カードの自動の状態（サブタスクのカードは親のもの）
  proto.autopilotOf = function autopilotOf(c) {
    if (!c) return null;
    if (c.autopilot) return c.autopilot;
    const p = c.subtaskOf && this.store.card(c.subtaskOf.parent);
    return (p && p.autopilot) || null;
  };

  // 承認を自動で許すか: 自動で進めていて、仕様の質問の答えを待っていないとき
  proto.autopilotActive = function autopilotActive(c) {
    const a = this.autopilotOf(c);
    return !!a && a.stage !== 'stopped' && a.stage !== 'done' && c.specState !== 'pending';
  };

  // エージェントからの質問を人に回さないか: 仕様の確認（設計の段階）が終わってから
  proto.autopilotAnswers = function autopilotAnswers(c) {
    return this.autopilotActive(c) && !inSpecCheck(c);
  };

  proto.autopilotSet = function autopilotSet(c, stage, extra = {}) {
    if (!c.autopilot) return;
    Object.assign(c.autopilot, { stage, at: Date.now() }, extra);
    this.changed(c);
  };

  /**
   * 自動を止めて、人に渡す（カードはレビュー待ちのまま）
   */
  proto.autopilotStop = function autopilotStop(c, reason) {
    const a = c && c.autopilot;
    if (!a || a.stage === 'stopped' || a.stage === 'done') return;
    this.autopilotSet(c, 'stopped', { reason: String(reason || '') });
    this.log(c, 'error', tr('完了まで自動: 止めました。ここからは人が進めてください（{reason}）', { reason: a.reason }));
    this.notify(c, 'failed', tr('自動で進められませんでした: {title}', { title: c.title }), a.reason);
  };

  /**
   * 止めたあとで、もう一度自動で進める（回数を数え直す）
   */
  proto.autopilotResume = function autopilotResume(id) {
    const c = this.must(id);
    if (!c.autopilot) throw new Error(tr('このタスクは完了まで自動で進めるタスクではありません'));
    if (c.autopilot.stage !== 'stopped') throw new Error(tr('止まっていないので、再開する必要はありません'));
    if (!['review', 'failed'].includes(c.status)) throw new Error(tr('実行中は再開できません'));
    if (c.conflict) throw new Error(tr('コンフリクトを解消してから再開してください'));
    const pr = c.prUrl && c.prState === 'OPEN';
    c.autopilot = { ...newState(), stage: pr ? 'ci' : 'build', prAt: pr ? Date.now() : null };
    if (c.ciFix) c.ciFix.attempts = 0;
    c.error = null;
    if (c.status === 'failed') c.status = 'review';
    this.log(c, 'user', tr('完了まで自動: 再開します'));
    this.changed(c);
    if (pr) this.checkPullRequest(c).catch((err) => this.log(c, 'error', err.message));
    else this.autopilotContinue(c);
  };

  /**
   * エージェントの実行が終わったあと（finishRun の最後）に呼ぶ。止まらずに次へ進める
   * @param {{ settled: boolean, failed: boolean, stopped: boolean }} p
   *   settled: レビュー待ちになった（Pipeline の途中・サブタスクの途中・モデルの切り替えなどではない）
   */
  proto.autopilotAfterRun = function autopilotAfterRun(c, { settled, failed, stopped }) {
    const a = this.autopilotOf(c);
    if (!a || a.stage === 'stopped' || a.stage === 'done') return false;
    // サブタスクのカード: 失敗・止めたときは親の自動を止める。質問で止まったときは自分で決めてもらう。テスト・レビュー・PR は親がする
    const parent = c.autopilot ? null : this.subtaskParentOf(c);
    const owner = parent || c;
    if (stopped) {
      this.autopilotStop(owner, parent ? tr('サブタスク「{title}」を人が止めました', { title: c.title }) : tr('人が止めました'));
      return false;
    }
    if (failed) {
      const why = c.error || tr('エージェントが失敗しました');
      this.autopilotStop(owner, parent ? tr('サブタスク「{title}」が失敗しました: {why}', { title: c.title, why }) : why);
      return false;
    }
    // 仕様の確認の質問は、人に答えてもらう（設計の段階）
    if (c.specState === 'pending') return false;
    if (!settled) return false;
    // 文章で質問して止まった: 自分で決めて進めてもらう（回数に上限）
    if (c.awaitingReply) {
      const n = c.autopilot ? a.nudges || 0 : c.autoNudges || 0;
      if (n >= MAX_NUDGES) {
        this.autopilotStop(owner, tr('エージェントが {n} 回続けて質問で止まりました', { n: MAX_NUDGES }));
        return false;
      }
      if (c.autopilot) a.nudges = n + 1;
      else c.autoNudges = n + 1;
      const prompt = nudgePrompt();
      this.log(c, 'system', tr('完了まで自動: 質問には答えず、自分で決めて進めてもらいます（{n}/{max} 回目）', { n: n + 1, max: MAX_NUDGES }));
      this.log(c, 'user', prompt);
      this.enqueue(c, prompt);
      return true;
    }
    if (parent) {
      c.autoNudges = 0;
      return false;
    }
    a.nudges = 0;
    // CI の直しなど、PR を作ったあとの実行: CI の見張り（checkPullRequest）で続ける
    if (['ci', 'merging'].includes(a.stage)) {
      if (c.prUrl) setImmediate(() => this.checkPullRequest(c).catch(() => {}));
      return false;
    }
    this.autopilotContinue(c);
    return true;
  };

  // テスト → レビュー → PR を進める（裏で動かす）
  proto.autopilotContinue = function autopilotContinue(c) {
    this.autopilotRunning = this.autopilotRunning || new Set();
    if (this.autopilotRunning.has(c.id)) return;
    this.autopilotRunning.add(c.id);
    this.autopilotStep(c)
      .catch((err) => {
        if (this.store.card(c.id)) this.autopilotStop(c, err.message);
      })
      .finally(() => {
        this.autopilotRunning.delete(c.id);
      });
  };

  // 動いている・人の手が要る状態なら、自動で先へ進めない
  proto.autopilotHold = function autopilotHold(c) {
    if (!this.store.card(c.id) || this.shuttingDown) return tr('アプリを終了しています');
    if (!c.autopilot || c.autopilot.stage === 'stopped') return 'stopped';
    if (c.status !== 'review') return 'busy';
    if (c.conflict) return tr('コンフリクトしています');
    return null;
  };

  proto.autopilotStep = async function autopilotStep(c) {
    const a = c.autopilot;
    if (isChat(c) || isNoGit(c) || !c.worktreePath) {
      this.autopilotStop(c, tr('worktree がないので、自動では進められません'));
      return;
    }
    if (c.conflict) {
      this.autopilotStop(c, tr('コンフリクトしています'));
      return;
    }
    // 1) テスト
    if (this.autopilotHold(c)) return;
    this.autopilotSet(c, 'test');
    const test = await this.autopilotTest(c);
    if (this.autopilotHold(c)) return;
    if (!test.ok) {
      if (a.testRounds >= MAX_TEST_ROUNDS) {
        this.autopilotStop(c, tr('テストを {n} 回直してもらいましたが、まだ通りません', { n: MAX_TEST_ROUNDS }));
        return;
      }
      a.testRounds++;
      this.autopilotSet(c, 'build');
      const prompt = buildTestFixPrompt(test.message, a.testRounds, MAX_TEST_ROUNDS);
      this.log(c, 'system', tr('完了まで自動: テストが通らなかったので、直してもらいます（{n}/{max} 回目）', { n: a.testRounds, max: MAX_TEST_ROUNDS }));
      this.log(c, 'user', prompt);
      this.enqueue(c, prompt);
      return;
    }
    // 2) 別のエージェントのレビュー
    this.autopilotSet(c, 'review');
    const review = await this.autopilotReview(c);
    if (this.autopilotHold(c)) return;
    if (!review.ok) {
      if (a.reviewRounds >= MAX_REVIEW_ROUNDS) {
        this.autopilotStop(c, tr('レビューの指摘を {n} 回直してもらいましたが、まだ指摘があります', { n: MAX_REVIEW_ROUNDS }));
        return;
      }
      a.reviewRounds++;
      this.autopilotSet(c, 'build');
      const prompt = buildReviewFixPrompt(review.comments, a.reviewRounds, MAX_REVIEW_ROUNDS);
      this.log(c, 'system', tr('完了まで自動: レビューで指摘があったので、直してもらいます（{n}/{max} 回目）', { n: a.reviewRounds, max: MAX_REVIEW_ROUNDS }));
      this.log(c, 'user', prompt);
      this.enqueue(c, prompt);
      return;
    }
    // 3) PR を作る
    this.autopilotSet(c, 'pr');
    let pr;
    try {
      pr = await this.createPullRequest(c.id, {});
    } catch (err) {
      this.autopilotStop(c, tr('PR を作れませんでした: {message}', { message: err.message }));
      return;
    }
    if (!this.store.card(c.id)) return;
    this.autopilotSet(c, 'ci', { prAt: Date.now() });
    this.log(c, 'system', this.prText(c, tr('完了まで自動: PR を作りました。CI があれば通るのを待って、なければそのままマージします: {url}'), { url: pr.url }));
    await this.checkPullRequest(c).catch((err) => this.log(c, 'error', err.message));
  };

  /**
   * テスト: セットアップ・実行のスクリプトを順に動かす（マージキューと同じ）。スクリプトがなければ通ったとみなす
   * @returns {Promise<{ ok: boolean, message?: string }>}
   */
  proto.autopilotTest = async function autopilotTest(c) {
    const kinds = ['setup', 'run'].filter((k) => this.scriptOf(c, k));
    if (!kinds.length) {
      this.log(c, 'system', tr('完了まで自動: テストに使うスクリプト（セットアップ・実行）が設定されていないので、テストせずに進めます'));
      return { ok: true };
    }
    const names = { setup: tr('セットアップスクリプト'), run: tr('実行スクリプト') };
    for (const kind of kinds) {
      const script = this.scriptOf(c, kind);
      if (!(await this.allowScript(c, kind, script))) throw new Error(tr('リポジトリで共有しているスクリプト（{file}）を動かすのを許可しませんでした', { file: SHARED_REL }));
      if (this.autopilotHold(c)) return { ok: true };
      await this.stopRunningScript(c.id);
      await this.ensureDevPort(c);
      this.log(c, 'system', tr('完了まで自動: {name}でテストします', { name: names[kind] }));
      const sha = await git.revParse(c.worktreePath, 'HEAD').catch(() => '');
      let run;
      const testsOf = (r) => (c.testReport && c.testReport.script && r && c.testReport.script.at === r.endedAt ? c.testReport.script : null);
      const res = await this.runTestWithFlakyRetry(c, {
        name: `autopilot:${kind}`,
        sha,
        src: 'queue',
        runTest: async () => {
          if (run) await this.stopRunningScript(c.id);
          run = await this.execScript(c, kind, script, { auto: true, timeoutMs: (this.opts && this.opts.autopilotTestTimeoutMs) || TEST_TIMEOUT_MS });
          const tests = testsOf(run);
          // 終わらないスクリプト（開発サーバーなど）で、テストの結果も読めなければ、テストではないとみなす
          if (run.timedOut && !tests) return true;
          return scriptPassed(run) && !(tests && tests.failed);
        },
      });
      if (!res.ok) {
        const tests = testsOf(run);
        const failedNames = tests && tests.failed ? `\n${tr('落ちたテスト: {names}', { names: (tests.failedTests || []).slice(0, 10).join(', ') || tests.failed })}` : '';
        const out = String(run.output || '').slice(-4000).trim();
        const head = scriptPassed(run) && tests && tests.failed ? tr('{name}は終わりましたが、テストが {n} 件落ちています', { name: names[kind], n: tests.failed }) : tr('{name}が失敗しました（{reason}）', { name: names[kind], reason: scriptFailReason(run) });
        this.log(c, 'error', tr('完了まで自動: {v}', { v: head }));
        return { ok: false, message: `${head}${failedNames}${out ? `\n${out}` : ''}` };
      }
      if (kind === 'setup') delete c.setupPending;
      if (run && run.timedOut) this.log(c, 'system', tr('完了まで自動: {name}が時間内に終わらず、テストの結果も読めなかったので、テストではないとみなして進めます', { name: names[kind] }));
      else this.log(c, 'system', tr('完了まで自動: {name}が通りました', { name: names[kind] }));
    }
    return { ok: true };
  };

  // レビューを頼むエージェント: 作業したエージェントと違うものが使えればそれ、なければ同じ CLI の別の会話
  proto.autopilotReviewer = function autopilotReviewer(c) {
    const s = this.store.settings;
    const mine = this.helperAgent(c);
    const list = providers.enabledAgents(s).filter((x) => providers.isAgent(x));
    const order = ['claude', 'codex', ...list];
    return order.find((x) => x !== mine && list.includes(x)) || mine;
  };

  /**
   * 別のエージェントにレビューしてもらう
   * @returns {Promise<{ ok: boolean, comments: string }>}
   */
  proto.autopilotReview = async function autopilotReview(c) {
    await git.commitAll(c.worktreePath, this.commitMessageFor(c)).catch(() => false);
    const diff = await git.diff(c.worktreePath, c.baseCommit).catch(() => '');
    if (!String(diff).trim()) {
      this.log(c, 'system', tr('完了まで自動: 差分がないので、レビューはせずに進めます'));
      return { ok: true, comments: '' };
    }
    const reviewer = this.autopilotReviewer(c);
    c.autopilot.reviewer = reviewer;
    this.log(c, 'system', tr('完了まで自動: {who} に差分をレビューしてもらいます', { who: providers.agentShort(reviewer) }));
    this.changed(c);
    let text;
    try {
      text = await this.askOnce(reviewer, c.worktreePath, buildReviewPrompt(c, String(diff)), null, (this.opts && this.opts.autopilotReviewTimeoutMs) || REVIEW_TIMEOUT_MS);
    } catch (err) {
      throw new Error(tr('レビューを頼めませんでした: {message}', { message: err.message }));
    }
    const r = parseReview(text);
    this.log(c, r.ok ? 'system' : 'error', r.ok ? tr('完了まで自動: レビューで指摘はありませんでした') : tr('完了まで自動: レビューの指摘\n{v}', { v: truncate(r.comments, 4000) }));
    return r;
  };

  /**
   * PR の見張り（checkPullRequest）から呼ぶ。CI が通った・CI がなければ、PR をマージする
   */
  proto.autopilotOnPr = async function autopilotOnPr(c, pr) {
    const a = c.autopilot;
    if (!a || a.stage !== 'ci') return;
    if (pr.state === 'CLOSED') {
      this.autopilotStop(c, this.prText(c, tr('PR がマージされずに閉じられました')));
      return;
    }
    if (pr.state !== 'OPEN') return;
    if (pr.mergeable === 'CONFLICTING' || c.conflict) {
      this.autopilotStop(c, this.prText(c, tr('PR がマージ先とコンフリクトしています')));
      return;
    }
    // push し直した（CI の直しなど）: 新しいコミットのチェックが出てくるまで、もう一度待つ
    if (pr.headRefOid && a.sha !== pr.headRefOid) {
      if (a.sha) a.prAt = Date.now();
      a.sha = pr.headRefOid;
      this.changed(c);
    }
    const next = decideCi(pr.checks, a.prAt);
    if (next === 'wait' || next === 'fail') return; // 落ちたときは、CI の自動修正（handleCiFailure）に任せる
    if (next === 'attention') {
      this.autopilotStop(c, tr('CI のチェックに、人が見る必要があるもの（取り消しなど）があります'));
      return;
    }
    if (pr.mergeable === 'UNKNOWN') return; // コンフリクトの有無を計算中
    this.autopilotSet(c, 'merging');
    this.log(c, 'system', pr.checks && pr.checks.total ? this.prText(c, tr('完了まで自動: CI が通ったので、PR をマージします')) : this.prText(c, tr('完了まで自動: CI がないので、PR をそのままマージします')));
    try {
      await this.mergePullRequest(c);
    } catch (err) {
      a.stage = 'ci';
      this.autopilotStop(c, this.prText(c, tr('PR をマージできませんでした: {message}'), { message: err.message }));
      return;
    }
    if (this.store.card(c.id)) setImmediate(() => this.checkPullRequest(c).catch(() => {}));
  };

  // マージされた（checkPullRequest から）
  proto.autopilotMerged = function autopilotMerged(c) {
    if (!c.autopilot || c.autopilot.stage === 'done') return;
    this.autopilotSet(c, 'done', { reason: null });
    this.log(c, 'system', tr('完了まで自動: マージまで終わりました'));
  };
}

module.exports = {
  install,
  parseReview,
  buildReviewPrompt,
  buildReviewFixPrompt,
  buildTestFixPrompt,
  decideCi,
  newState,
  STAGES,
  MAX_TEST_ROUNDS,
  MAX_REVIEW_ROUNDS,
  MAX_NUDGES,
  NO_CI_GRACE_MS,
  REVIEW_OK,
  REVIEW_CHANGES,
};
