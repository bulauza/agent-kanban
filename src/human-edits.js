// 人が worktree を直接直したところを見つけて、次の追加指示でエージェントに伝える
//
// - エージェントの実行が終わったとき（とアプリが worktree を変えたあと）に、worktree の中身（未追跡のファイルも含む。
//   .gitignore したものは除く）を git のツリーとして記録する（snapshot）。本物の index やブランチは変えない
// - 次にエージェントを動かすとき、記録したツリーと今の中身を比べて、変わっていれば人の直しとして差分を伝える（diffSince・noteText）
// - アプリが worktree を変える操作（ベースへの追いつき・サブタスクのマージなど）の前には、それまでの人の直しを取っておき（mergeHeld）、
//   操作のあとに記録を取り直す。こうすると、アプリが取り込んだ変更を人の直しと取り違えない
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const git = require('./git');
const wsl = require('./wsl');

// エージェントに渡す差分の長さの上限（長いときは、ファイルの一覧だけは全部伝える）
const MAX_PATCH = 16000;
const MAX_FILES = 200;

function fsPathOf(dir, p) {
  return wsl.isWslPath(dir) ? wsl.fromLinux(dir, p) : p;
}

async function gitPath(dir, name) {
  try {
    return (await git.git(dir, ['rev-parse', '--path-format=absolute', '--git-path', name])).trim();
  } catch {
    // --path-format がない古い git: 相対パスで返るので、worktree のフォルダから見たパスにする
    const p = (await git.git(dir, ['rev-parse', '--git-path', name])).trim();
    return wsl.isWslPath(dir) || path.isAbsolute(p) ? p : path.join(dir, p);
  }
}

/**
 * worktree の今の中身を git のツリーにする（一時的な index を使うので、本物の index は変えない）
 * @returns {Promise<{ tree: string, head: string|null, at: number }>}
 */
async function snapshot(dir) {
  const real = await gitPath(dir, 'index');
  const tmp = await gitPath(dir, `wtk-human-${process.pid}-${crypto.randomBytes(4).toString('hex')}.index`);
  const tmpFs = fsPathOf(dir, tmp);
  try {
    // 本物の index を写して使う（ファイルの更新日時の記録が使えるので、変わっていないファイルを読み直さずに済む）
    try {
      const realFs = fsPathOf(dir, real);
      fs.copyFileSync(realFs, tmpFs);
      // 写しの更新日時を本物にそろえる。そろえないと、写しが新しく見えて git の「同じ秒に書き換えたファイルは中身を読み直す」
      // 仕組み（racy git）が効かず、同じ大きさのまま直したファイルを変わっていないと見てしまう
      // （少しでも古く見える分には読み直しが増えるだけなので、秒未満は切り捨てる）
      const st = fs.statSync(realFs);
      const t = Math.floor(st.mtimeMs / 1000);
      fs.utimesSync(tmpFs, t, t);
    } catch {
      /* index がまだない: 空から作る */
    }
    const env = { GIT_INDEX_FILE: tmp };
    await git.git(dir, ['add', '-A', '--', '.'], { env });
    const tree = (await git.git(dir, ['write-tree'], { env })).trim();
    const head = await git.revParse(dir, 'HEAD').catch(() => null);
    return { tree, head, at: Date.now() };
  } finally {
    try {
      fs.unlinkSync(tmpFs);
    } catch {
      /* もうない */
    }
  }
}

function parseNameStatus(out) {
  const files = [];
  for (const line of String(out || '').split('\n')) {
    if (!line.trim()) continue;
    const [status, ...rest] = line.split('\t');
    const file = rest.join('\t');
    if (file) files.push({ status: status.charAt(0), path: file });
  }
  return files;
}

/**
 * 記録したツリーから今のツリーまでの変更
 * @returns {Promise<{ files: Array<{ status: string, path: string }>, patch: string, truncated: boolean }|null>} 変わっていなければ null
 */
async function diffBetween(dir, fromTree, toTree) {
  if (!fromTree || !toTree || fromTree === toTree) return null;
  const files = parseNameStatus(await git.git(dir, ['diff', '--no-renames', '--name-status', fromTree, toTree]));
  if (!files.length) return null;
  let patch = await git.git(dir, ['diff', '--no-color', '--no-ext-diff', '--no-renames', '-U3', fromTree, toTree]);
  let truncated = false;
  if (patch.length > MAX_PATCH) {
    patch = patch.slice(0, MAX_PATCH);
    truncated = true;
  }
  return { files: files.slice(0, MAX_FILES), patch, truncated: truncated || files.length > MAX_FILES };
}

/**
 * base（snapshot の結果）から今までの人の直し。あわせて今の状態も返す（次の base にする）
 * @returns {Promise<{ edits: object|null, now: { tree: string, head: string|null, at: number } }>}
 */
async function diffSince(dir, base) {
  const now = await snapshot(dir);
  if (!base || !base.tree) return { edits: null, now };
  let from = base.tree;
  // 記録のあとに人がマージ（ブランチの取り込み）をしていたら、取り込んだ変更まで人の直しに見えてしまう。
  // そのときは、コミットしていない直しだけを伝える
  if (base.head && now.head && base.head !== now.head) {
    const merges = await git.git(dir, ['rev-list', '--merges', '-n', '1', `${base.head}..${now.head}`]).catch(() => 'x');
    if (merges.trim()) from = (await git.git(dir, ['rev-parse', `${now.head}^{tree}`])).trim();
  }
  return { edits: await diffBetween(dir, from, now.tree), now };
}

/** 取っておいた人の直しに、新しい分を足す（同じファイルは1つにまとめ、差分はつなげて長さの上限で切る） */
function mergeHeld(held, edits) {
  if (!edits) return held || null;
  if (!held) return edits;
  const files = [...held.files];
  for (const f of edits.files) {
    const i = files.findIndex((x) => x.path === f.path);
    if (i >= 0) files[i] = { path: f.path, status: held.files[i].status === 'A' && f.status !== 'D' ? 'A' : f.status };
    else files.push(f);
  }
  let patch = `${held.patch}${held.patch && !held.patch.endsWith('\n') ? '\n' : ''}${edits.patch}`;
  let truncated = !!(held.truncated || edits.truncated);
  if (patch.length > MAX_PATCH) {
    patch = patch.slice(0, MAX_PATCH);
    truncated = true;
  }
  return { files: files.slice(0, MAX_FILES), patch, truncated: truncated || files.length > MAX_FILES };
}

const STATUS_TEXT = { A: '追加', D: '削除', M: '変更', T: '種類の変更' };

/** エージェントへの指示の前に付ける文 */
function noteText(edits) {
  if (!edits || !edits.files || !edits.files.length) return '';
  const list = edits.files.map((f) => `- ${f.path}（${STATUS_TEXT[f.status] || '変更'}）`).join('\n');
  const fence = edits.patch.includes('```') ? '~~~~' : '```';
  const lines = [
    '（お知らせ: 前回あなたが作業を終えたあと、人がこのタスクの worktree を直接直しました）',
    '',
    '人が直したファイル:',
    list,
    '',
    '人が直した部分（前回あなたが終えた時点からの差分）:',
    `${fence}diff`,
    edits.patch.trimEnd(),
    fence,
  ];
  if (edits.truncated) lines.push('（差分が長いので途中までです。残りは git diff やファイルを読んで確かめてください）');
  lines.push(
    '',
    'これは人が意図して入れた直しです。下の指示のために必要な場合を除いて、この部分を元に戻したり書き換えたりせず、人の直しを生かしたまま作業してください。直しと指示が食い違うときは、勝手に上書きせずに、そのことを返事で伝えてください。',
    '',
    '---',
    '',
    '',
  );
  return lines.join('\n');
}

module.exports = { snapshot, diffBetween, diffSince, mergeHeld, noteText, parseNameStatus, MAX_PATCH };
