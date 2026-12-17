// git コマンドの薄いラッパー
const { execFile } = require('child_process');
const fs = require('fs');
const wsl = require('./wsl');
const I18n = require('../renderer/i18n');
const { tr } = I18n;

// 画面のボタン「マージ」とは別の文。ボタンは Merge、ここは文の中に入れる操作名
function mergeOperationName() {
  return I18n.getLanguage() === 'ja' ? 'マージ' : tr('文中の操作名（マージ）');
}

// extraEnv: git に足す環境変数（GIT_INDEX_FILE など。WSL のときは WSL の中へ渡す）
function git(cwd, args, { allowExitCodes = [], network = false, timeout, env: extraEnv, buffer = false } = {}) {
  return new Promise((resolve, reject) => {
    // ネットワークを使うときは、パスワード入力を待って止まらないようにする（認証はキーチェーンや SSH の設定を使う）
    const netEnv = network ? { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } : {};
    const env = network || extraEnv ? { ...process.env, ...netEnv, ...(extraEnv || {}) } : process.env;
    // WSL のフォルダなら、git は WSL の中で動かす（パスは Linux の形にして渡す）
    let file = 'git';
    let argv = args;
    let opts = { cwd, env, maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: timeout ?? (network ? 120000 : 0) };
    if (buffer) opts.encoding = 'buffer'; // バイナリ（画像など）をそのまま受け取る
    const w = wsl.parseWslPath(cwd);
    if (w) {
      const c = wsl.command(w.distro, w.linux, 'git', args.map((a) => (wsl.isWslPath(a) ? wsl.toLinux(a) : a)), {
        env: { ...(network ? { GIT_TERMINAL_PROMPT: '0' } : {}), ...(extraEnv || {}) },
      });
      file = c.file;
      argv = c.args;
      opts = { ...opts, cwd: undefined };
    }
    execFile(file, argv, opts, (err, stdout, stderr) => {
      if (err) {
        if (typeof err.code === 'number' && allowExitCodes.includes(err.code)) return resolve(stdout);
        const e = new Error(tr('git {v} に失敗しました: {v2}', { v: args.join(' '), v2: String(stderr || err.message).trim() }));
        e.stdout = stdout;
        e.stderr = stderr;
        return reject(e);
      }
      resolve(stdout);
    });
  });
}

async function toplevel(dir) {
  try {
    return wsl.fromLinux(dir, (await git(dir, ['rev-parse', '--show-toplevel'])).trim());
  } catch {
    return null;
  }
}

async function currentBranch(repo) {
  return (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
}

// 戻す先のコミット。40桁の16進数だけ受け付ける（HEAD や「-」で始まる値は git に渡さない）
function assertCommitSha(sha) {
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(tr('コミットの指定が正しくありません'));
  return sha;
}

async function commitExists(repo, sha) {
  assertCommitSha(sha);
  try {
    await git(repo, ['cat-file', '-e', `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

// 作業ツリーをそのコミットに戻し、未追跡ファイルを消す。ignore されたもの（node_modules など）は残す
async function resetHardClean(wt, sha) {
  assertCommitSha(sha);
  await git(wt, ['reset', '--hard', sha]);
  await git(wt, ['clean', '-fd']);
}

async function revParse(repo, ref) {
  try {
    return (await git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])).trim();
  } catch {
    throw new Error(tr('{ref} が見つかりません（リポジトリにコミットが1つもない可能性があります）', { ref }));
  }
}

async function branches(repo) {
  const out = await git(repo, ['branch', '--format=%(refname:short)']);
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

// user.name / user.email が未設定でもコミットできるようにする
async function identityArgs(cwd) {
  try {
    const email = (await git(cwd, ['config', 'user.email'])).trim();
    if (email) return [];
  } catch {
    /* 未設定 */
  }
  return ['-c', 'user.name=Worktree Kanban', '-c', 'user.email=worktree-kanban@localhost'];
}

async function addWorktree(repo, wtPath, branch, baseCommit) {
  await git(repo, ['worktree', 'add', '-b', branch, wtPath, baseCommit]);
}

async function removeWorktree(repo, wtPath) {
  if (!wtPath) return;
  try {
    await git(repo, ['worktree', 'remove', '--force', wtPath]);
  } catch {
    fs.rmSync(wtPath, { recursive: true, force: true });
    await git(repo, ['worktree', 'prune']).catch(() => {});
  }
}

async function deleteBranch(repo, branch) {
  if (!branch) return;
  await git(repo, ['branch', '-D', branch]).catch(() => {});
}

async function isDirty(repo, { untracked = false } = {}) {
  const out = await git(repo, ['status', '--porcelain', untracked ? '--untracked-files=normal' : '--untracked-files=no']);
  return out.trim().length > 0;
}

// 変更があればすべてコミットする。コミットしたら true
// message は文字列か、変更があるときだけ呼ぶ関数（エージェントに書いてもらうときなど。async でもよい）
async function commitAll(cwd, message) {
  await git(cwd, ['add', '-A']);
  const status = await git(cwd, ['status', '--porcelain']);
  if (!status.trim()) return false;
  const text = typeof message === 'function' ? await message() : message;
  await git(cwd, [...(await identityArgs(cwd)), 'commit', '-q', '-m', text]);
  return true;
}

async function countCommits(repo, range) {
  return parseInt((await git(repo, ['rev-list', '--count', range])).trim(), 10) || 0;
}

// cwd でチェックアウトしているブランチに branch をマージする
async function merge(cwd, branch, message, target) {
  try {
    await git(cwd, [...(await identityArgs(cwd)), 'merge', '--no-ff', '-m', message, branch]);
  } catch (err) {
    const files = await conflictFiles(cwd).catch(() => []);
    await git(cwd, ['merge', '--abort']).catch(() => {});
    if (files.length) {
      const e = new Error(tr('{v} へのマージでコンフリクトが起きたため、マージを中止しました（{v2}）', { v: target || tr('マージ先'), v2: files.join(', ') }));
      e.conflictFiles = files;
      throw e;
    }
    throw err;
  }
}

// ---------- コンフリクト ----------

async function conflictFiles(dir) {
  const out = await git(dir, ['diff', '--name-only', '--diff-filter=U']);
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

async function mergeInProgress(dir) {
  try {
    await git(dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
    return true;
  } catch {
    return false;
  }
}

// dir（タスクの worktree）に ref を取り込み始める。コンフリクトしたら途中の状態のまま、そのファイルを返す
async function startMerge(dir, ref) {
  await git(dir, [...(await identityArgs(dir)), 'merge', '--no-ff', '--no-commit', ref], { allowExitCodes: [1] });
  return conflictFiles(dir);
}

// <<<<<<< などの印が残っているファイル
async function filesWithMarkers(dir, files) {
  if (!files || !files.length) return [];
  const out = await git(dir, ['grep', '-l', '-E', '^(<<<<<<<|>>>>>>>)( |$)', '--', ...files], { allowExitCodes: [1] }).catch(() => '');
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

// 取り込みを終える。取り込むものがなかった（Already up to date: もう取り込み済み）ときは、取り込みの途中の状態にならないので何もしない
async function finishMerge(dir) {
  if (!(await mergeInProgress(dir))) return;
  await git(dir, ['add', '-A']);
  await git(dir, [...(await identityArgs(dir)), 'commit', '-q', '--no-edit']);
}

async function abortMerge(dir) {
  await git(dir, ['merge', '--abort']);
}

/**
 * ours に theirs を取り込んだらコンフリクトするかを、作業ツリーに触らずに確かめる（git merge-tree --write-tree。git 2.38 以降）。
 * @returns {Promise<{conflict: boolean, files: string[]} | null>} 確かめられなかったときは null
 */
async function predictMerge(dir, ours, theirs) {
  let out;
  try {
    out = await git(dir, ['merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs], { allowExitCodes: [1] });
  } catch {
    return null;
  }
  const lines = out.split('\n').map((s) => s.trim());
  if (!/^[0-9a-f]{40,64}$/.test(lines[0] || '')) return null;
  const files = [];
  for (const l of lines.slice(1)) {
    if (!l) break;
    if (!files.includes(l)) files.push(l);
  }
  return { conflict: files.length > 0, files };
}

async function rebaseInProgress(dir) {
  return (await operationInProgress(dir)) === 'rebase';
}

// dir（タスクの worktree）を ref の上に rebase する。コンフリクトで止まったら、途中の状態のまま、そのファイルを返す（終わったら []）
async function startRebase(dir, ref) {
  try {
    await git(dir, [...(await identityArgs(dir)), '-c', 'core.editor=true', 'rebase', ref]);
    return [];
  } catch (err) {
    if (!(await rebaseInProgress(dir))) throw err;
    const files = await conflictFiles(dir).catch(() => []);
    return files.length ? files : ['(rebase)'];
  }
}

async function abortRebase(dir) {
  await git(dir, ['rebase', '--abort']);
}

async function branchExists(repo, name) {
  try {
    await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);
    return true;
  } catch {
    return false;
  }
}

// 外から受け取ったブランチ名を git / gh の引数に渡す前に確かめる。
// 「-」で始まる名前はオプションとして解釈されてしまう（引数インジェクション）ので受け付けない
function assertSafeRef(name, label = tr('ブランチ名')) {
  const s = String(name ?? '');
  if (!s || s.startsWith('-') || /[\x00-\x20\x7f~^:?*[\\]/.test(s) || s.includes('..') || s.includes('@{')) {
    throw new Error(tr('「{s}」は{label}に使えません', { s, label }));
  }
  return s;
}

async function checkBranchName(repo, name) {
  assertSafeRef(name);
  try {
    await git(repo, ['check-ref-format', '--branch', name]);
  } catch {
    throw new Error(tr('「{name}」はブランチ名に使えません', { name }));
  }
}

async function createBranch(repo, name, startPoint) {
  await git(repo, ['branch', name, startPoint]);
}

// branch をチェックアウトしている worktree のパス（なければ null）
async function worktreeForBranch(repo, branch) {
  const want = `refs/heads/${branch}`;
  const out = await git(repo, ['worktree', 'list', '--porcelain']).catch(() => '');
  let current = null;
  for (const raw of out.split('\n')) {
    const line = raw.replace(/\r$/, '').trim();
    if (line.startsWith('worktree ')) current = wsl.fromLinux(repo, line.slice('worktree '.length).trim());
    else if (line.startsWith('branch ') && line.slice('branch '.length).trim() === want) return current;
  }
  // 念のため、メインのフォルダの HEAD も見る
  const head = (await git(repo, ['symbolic-ref', '-q', 'HEAD']).catch(() => '')).trim();
  if (head === want) return (await toplevel(repo)) || repo;
  return null;
}

// worktree add で「そのブランチは <フォルダ> で使われています」と断られたときの、そのフォルダ
function checkedOutAtFromError(err, repo) {
  const m = String((err && err.message) || '').match(/(?:already used by worktree at|already checked out at|is already checked out at) '([^']+)'/);
  return m ? wsl.fromLinux(repo, m[1]) : null;
}

// そのフォルダで rebase / マージ / cherry-pick などが途中か
async function operationInProgress(dir) {
  const fs = require('fs');
  const path = require('path');
  const checks = [
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase'],
    ['MERGE_HEAD', mergeOperationName()],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
    ['BISECT_LOG', 'bisect'],
  ];
  for (const [name, label] of checks) {
    const p = wsl.fromLinux(dir, (await git(dir, ['rev-parse', '--git-path', name]).catch(() => '')).trim());
    if (p && fs.existsSync(path.isAbsolute(p) ? p : path.join(dir, p))) return label;
  }
  return null;
}

async function addWorktreeForBranch(repo, wtPath, branch) {
  await git(repo, ['worktree', 'add', wtPath, branch]);
}

// 日本語などのファイル名を "\343..." のようにエスケープさせない
const Q = ['-c', 'core.quotepath=false'];

// a が b の祖先（または同じ）か
async function isAncestor(dir, a, b) {
  try {
    await git(dir, ['merge-base', '--is-ancestor', a, b]);
    return true;
  } catch {
    return false;
  }
}

/**
 * 差分の起点（PR の差分と同じ、ベースブランチとの分かれ目）を決める。
 * 作業の途中でベースブランチを取り込む（merge・rebase）と、作ったときのベースコミットからの差分には
 * 取り込んだ分まで入ってしまうので、HEAD とベースブランチの merge-base のうち一番新しいものを使う。
 * ・ブランチがもうベースブランチに入っている（マージ済み）ときは、その ref は使わない（差分が空になるため）
 * ・merge-base が取れない・ベースコミットより古いときは、ベースコミットのまま
 * @param {string} wt worktree
 * @param {string} baseCommit タスクを作ったときのベースコミット
 * @param {string[]} refs ベースブランチの候補（例: main, origin/main）
 */
async function diffBase(wt, baseCommit, refs = []) {
  let best = baseCommit || '';
  const head = (await git(wt, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => '')).trim();
  if (!head) return best;
  for (const ref of [...new Set(refs.filter(Boolean))]) {
    if (String(ref).startsWith('-')) continue;
    const mb = (await git(wt, ['merge-base', 'HEAD', ref]).catch(() => '')).trim();
    if (!mb || mb === head || mb === best) continue;
    if (!best || (await isAncestor(wt, best, mb))) best = mb;
  }
  return best;
}

// ベースコミットからの差分（コミット済み＋未コミット＋未追跡ファイル）
// refs（ベースブランチ）を渡すと、PR と同じくベースブランチとの分かれ目からの差分にする（取り込んだベースの変更を入れない）
// index を触らないので、エージェントの実行中に呼んでも安全
async function diff(wt, baseCommit, refs) {
  const from = refs && refs.length ? await diffBase(wt, baseCommit, refs) : baseCommit;
  let out = await git(wt, [...Q, 'diff', from]);
  const untracked = (await git(wt, [...Q, 'ls-files', '--others', '--exclude-standard']))
    .split('\n')
    .filter(Boolean);
  for (const file of untracked.slice(0, 200)) {
    out += await git(wt, [...Q, 'diff', '--no-index', '--', '/dev/null', file], { allowExitCodes: [1] }).catch(() => '');
  }
  return out;
}

/**
 * タスクが触っているファイルと関数（衝突の予告用）。ベースブランチとの分かれ目から今の作業ツリーまで（未コミット・未追跡も含む）。
 * index を触らないので、エージェントの実行中に呼んでも安全
 * @returns {Promise<string>} git diff -U0 の出力（未追跡のファイルは「+++ b/名前」の行だけ足す）
 */
async function touchDiff(wt, baseBranch, baseCommit) {
  let from = null;
  if (baseBranch) from = (await git(wt, ['merge-base', 'HEAD', baseBranch]).catch(() => '')).trim() || null;
  if (!from) from = baseCommit;
  if (!from) return '';
  let out = await git(wt, [...Q, 'diff', '-U0', '--no-color', '--no-ext-diff', from]);
  const untracked = (await git(wt, [...Q, 'ls-files', '--others', '--exclude-standard'])).split('\n').filter(Boolean);
  for (const file of untracked.slice(0, 500)) out += `diff --git a/${file} b/${file}\n--- /dev/null\n+++ b/${file}\n`;
  return out;
}

// ---------- リモート（origin） ----------

async function hasRemote(repo, remote = 'origin') {
  const out = await git(repo, ['remote']).catch(() => '');
  return out.split('\n').map((s) => s.trim()).includes(remote);
}

// origin が GitHub のリポジトリか（origin がない・ほかのサービスなら false）。github.com と GitHub Enterprise（ホスト名に github を含む）
async function isGitHubRemote(repo, remote = 'origin') {
  if (!(await hasRemote(repo, remote))) return false;
  const url = (await git(repo, ['remote', 'get-url', remote]).catch(() => '')).trim();
  return isGitHubUrl(url);
}

function isGitHubUrl(url) {
  const m = String(url || '').trim().match(/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]+@)?([^/:]+)/i);
  return !!m && /github/i.test(m[1]);
}

// remote の branch を取ってくる。remote にそのブランチがなければ false
async function fetchBranch(repo, remote, branch) {
  const heads = await git(repo, ['ls-remote', '--heads', remote, branch], { network: true });
  if (!heads.trim()) return false;
  await git(repo, ['fetch', '--no-tags', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], { network: true });
  return true;
}

async function push(repo, remote, branch, setUpstream) {
  await git(repo, ['push', ...(setUpstream ? ['-u'] : []), remote, `refs/heads/${branch}:refs/heads/${branch}`], { network: true });
}

// ローカルのブランチを、remote のブランチまで早送りする（チェックアウト中ならそのフォルダで）
async function fastForward(repo, branch, toRef, checkedOutDir) {
  if (checkedOutDir) await git(checkedOutDir, ['merge', '--ff-only', toRef]);
  else await git(repo, ['fetch', '-q', '.', `${toRef}:refs/heads/${branch}`]);
}

// `git diff --numstat` と `--name-status` の出力をまとめて [{ path, status, add, del, binary }] にする
function parseChanges(numstat, nameStatus) {
  const stat = new Map();
  for (const line of numstat.split('\n')) {
    const m = line.match(/^(-|\d+)\t(-|\d+)\t(.+)$/);
    if (!m) continue;
    stat.set(m[3], { add: m[1] === '-' ? 0 : +m[1], del: m[2] === '-' ? 0 : +m[2], binary: m[1] === '-' });
  }
  const out = [];
  for (const line of nameStatus.split('\n')) {
    const m = line.match(/^([A-Z])\d*\t(.+)$/);
    if (!m) continue;
    const s = stat.get(m[2]) || { add: 0, del: 0, binary: false };
    out.push({ path: m[2], status: m[1], ...s });
  }
  return out;
}

function countLines(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return { add: 0, binary: st.isFile() };
    const buf = fs.readFileSync(file);
    if (buf.includes(0)) return { add: 0, binary: true };
    const text = buf.toString('utf8');
    return { add: text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0, binary: false };
  } catch {
    return { add: 0, binary: false };
  }
}

function mtime(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * worktree の作業状況（ベースからのコミット・未コミットの変更・ベースブランチの進み具合）
 * index を触らないので、エージェントの実行中に呼んでも安全
 */
async function worktreeStatus(wt, baseCommit, baseBranch) {
  const path = require('path');
  const head = (await git(wt, ['rev-parse', 'HEAD'])).trim();
  const branch = (await git(wt, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();

  // ブランチに積まれたコミット（古い順）
  const SEP = '\x1f';
  const logOut = baseCommit === head ? '' : await git(wt, ['log', '--reverse', '--no-merges', `--format=%H${SEP}%s${SEP}%an${SEP}%aI`, '--shortstat', `${baseCommit}..HEAD`]);
  const commits = [];
  for (const line of logOut.split('\n')) {
    if (line.includes(SEP)) {
      const [sha, subject, author, date] = line.split(SEP);
      commits.push({ sha, subject, author, date, files: 0, add: 0, del: 0 });
    } else if (commits.length && /changed/.test(line)) {
      const c = commits[commits.length - 1];
      c.files = +(line.match(/(\d+) files? changed/) || [0, 0])[1];
      c.add = +(line.match(/(\d+) insertions?/) || [0, 0])[1];
      c.del = +(line.match(/(\d+) deletions?/) || [0, 0])[1];
    }
  }

  // コミット済みの変更（ベース → HEAD）
  const committed =
    baseCommit === head
      ? []
      : parseChanges(
          await git(wt, [...Q, 'diff', '--no-renames', '--numstat', baseCommit, 'HEAD']),
          await git(wt, [...Q, 'diff', '--no-renames', '--name-status', baseCommit, 'HEAD']),
        );

  // 未コミットの変更（HEAD → 作業ツリー）と未追跡ファイル
  const uncommitted = parseChanges(
    await git(wt, [...Q, 'diff', '--no-renames', '--numstat', 'HEAD']),
    await git(wt, [...Q, 'diff', '--no-renames', '--name-status', 'HEAD']),
  );
  const untracked = (await git(wt, [...Q, 'ls-files', '--others', '--exclude-standard'])).split('\n').filter(Boolean);
  for (const file of untracked.slice(0, 500)) {
    uncommitted.push({ path: file, status: '?', del: 0, ...countLines(path.join(wt, file)) });
  }
  for (const f of uncommitted) f.mtime = f.status === 'D' ? null : mtime(path.join(wt, f.path));

  // ベースブランチがその後どれだけ進んだか
  let behind = 0;
  if (baseBranch) {
    behind = await countCommits(wt, `${baseCommit}..${baseBranch}`).catch(() => 0);
  }

  const headInfo = (await git(wt, ['log', '-1', `--format=%h${SEP}%s${SEP}%aI`, 'HEAD'])).trim().split(SEP);
  const baseInfo = (await git(wt, ['log', '-1', `--format=%h${SEP}%s${SEP}%aI`, baseCommit]).catch(() => '')).trim().split(SEP);

  return {
    path: wt,
    branch,
    baseBranch: baseBranch || null,
    base: { sha: baseCommit, short: baseInfo[0] || baseCommit.slice(0, 7), subject: baseInfo[1] || '', date: baseInfo[2] || null },
    head: { sha: head, short: headInfo[0], subject: headInfo[1] || '', date: headInfo[2] || null },
    behind,
    commits,
    committed,
    uncommitted,
    untrackedTruncated: Math.max(0, untracked.length - 500),
  };
}

// リポジトリにある worktree の一覧
async function listWorktrees(repo) {
  const out = await git(repo, ['worktree', 'list', '--porcelain']);
  const list = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) list.push((cur = { path: wsl.fromLinux(repo, line.slice(9)), branch: null, head: null, detached: false, main: list.length === 0 }));
    else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'detached') cur.detached = true;
  }
  return list;
}

module.exports = {
  diffBase,
  isAncestor,
  worktreeStatus,
  listWorktrees,
  checkedOutAtFromError,
  operationInProgress,
  conflictFiles,
  mergeInProgress,
  startMerge,
  filesWithMarkers,
  finishMerge,
  abortMerge,
  predictMerge,
  touchDiff,
  rebaseInProgress,
  startRebase,
  abortRebase,
  hasRemote,
  isGitHubRemote,
  isGitHubUrl,
  fetchBranch,
  push,
  fastForward,
  git,
  toplevel,
  currentBranch,
  revParse,
  assertCommitSha,
  commitExists,
  resetHardClean,
  branches,
  addWorktree,
  removeWorktree,
  deleteBranch,
  isDirty,
  identityArgs,
  commitAll,
  countCommits,
  merge,
  branchExists,
  checkBranchName,
  assertSafeRef,
  createBranch,
  worktreeForBranch,
  addWorktreeForBranch,
  diff,
};
