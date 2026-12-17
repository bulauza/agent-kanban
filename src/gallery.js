// 成果物のギャラリー: タスクをまたいで、できた画像・GIF・動画と、エージェントが撮った画面を一覧にする
//
// 集めるもの（カードごと）:
//   - file: タスクがベースから足した・変えたメディアのファイル
//       worktree があれば、ベースとの差分（未コミット・未追跡も含む）。worktree を消していても、ブランチが残っていれば git から読む
//       git で管理していないフォルダのタスクは、タスクが動いていたあいだにフォルダの中でできた・変わったファイル
//   - log: ログに残った画像（ツールの結果のスクリーンショットなど）→ 種類は「画面」
//   - vc:  画面の比較（src/visual-compare.js）で撮った、このタスクの画面 → 種類は「画面」
//
// 一覧（list）には中身を入れず、画面がサムネイルを出すときに 1 つずつ read で読む（遠隔操作でも 1 行に収まるように）
const fs = require('fs');
const path = require('path');
const git = require('./git');
const { tr } = require('../renderer/i18n');

const EXT = {
  png: ['image', 'image/png'],
  jpg: ['image', 'image/jpeg'],
  jpeg: ['image', 'image/jpeg'],
  webp: ['image', 'image/webp'],
  avif: ['image', 'image/avif'],
  bmp: ['image', 'image/bmp'],
  svg: ['image', 'image/svg+xml'],
  gif: ['gif', 'image/gif'],
  mp4: ['video', 'video/mp4'],
  m4v: ['video', 'video/mp4'],
  mov: ['video', 'video/quicktime'],
  webm: ['video', 'video/webm'],
};
const KINDS = ['image', 'gif', 'video', 'screen'];
const MAX_READ_BYTES = 20 * 1024 * 1024; // 遠隔操作の 1 行（32MB）に base64 で収まる大きさ
const MAX_FILES_PER_CARD = 200;
const MAX_ITEMS = 3000;
const SCAN_MAX_ENTRIES = 20000; // git でないフォルダを見るときに辿るファイル・フォルダの数の上限
const SCAN_MAX_DEPTH = 8;
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '.cache', '__pycache__', '.venv', 'venv', '.next', 'Library']);
const SLACK_MS = 5 * 60 * 1000; // タスクが止まった直後に書き終わるファイルも拾う

// ファイル名から種類と形式を決める。メディアでなければ null
function mediaOf(name) {
  const ext = path.extname(String(name || '')).slice(1).toLowerCase();
  const e = EXT[ext];
  return e ? { kind: e[0], mediaType: e[1] } : null;
}

const isChat = (c) => !!c && c.kind === 'chat';

function cardTime(c) {
  const logs = Array.isArray(c.logs) ? c.logs : [];
  const last = logs.length ? Number(logs[logs.length - 1].t) || 0 : 0;
  return Math.max(last, ...['finishedAt', 'completedAt', 'startedAt', 'createdAt'].map((k) => Number(c[k]) || 0));
}

// 相対パスが、フォルダの外を指していないか
function safeRel(rel) {
  const s = String(rel || '').replace(/\\/g, '/');
  if (!s || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || s.split('/').some((p) => p === '..' || p === '')) return null;
  return s;
}

function inside(root, p) {
  try {
    const r = fs.realpathSync(root);
    const f = fs.realpathSync(p);
    const rel = path.relative(r, f);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function limiter(n) {
  let active = 0;
  const q = [];
  const next = () => {
    if (active >= n || !q.length) return;
    active++;
    const { fn, resolve, reject } = q.shift();
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        active--;
        next();
      });
  };
  return (fn) => new Promise((resolve, reject) => {
    q.push({ fn, resolve, reject });
    next();
  });
}

const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);

async function branchExists(repo, branch) {
  if (!branch) return false;
  try {
    await git.git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

// git のタスクで、ベースから足した・変えたメディアのファイル
async function gitFiles(c) {
  const out = [];
  const wt = c.worktreePath && fs.existsSync(c.worktreePath) ? c.worktreePath : '';
  if (wt) {
    const base = c.baseCommit || c.baseBranch;
    if (!base) return out;
    const changed = lines(await git.git(wt, ['-c', 'core.quotepath=off', 'diff', '--name-only', '--diff-filter=AMR', base]).catch(() => ''));
    const untracked = lines(await git.git(wt, ['-c', 'core.quotepath=off', 'ls-files', '--others', '--exclude-standard']).catch(() => ''));
    for (const rel of [...new Set([...changed, ...untracked])]) {
      const m = mediaOf(rel);
      if (!m || !safeRel(rel)) continue;
      let st;
      try {
        st = fs.statSync(path.join(wt, rel));
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      out.push({ src: 'file', key: rel, name: path.basename(rel), path: rel, at: st.mtimeMs, size: st.size, ...m });
      if (out.length >= MAX_FILES_PER_CARD) break;
    }
    return out;
  }
  // worktree を消したタスク: ブランチが残っていれば、そこから
  if (!c.repoPath || !fs.existsSync(c.repoPath) || !(await branchExists(c.repoPath, c.branch))) return out;
  const base = c.baseCommit || c.baseBranch;
  if (!base) return out;
  const changed = lines(await git.git(c.repoPath, ['-c', 'core.quotepath=off', 'diff', '--name-only', '--diff-filter=AMR', base, `refs/heads/${c.branch}`]).catch(() => ''));
  const at = cardTime(c);
  for (const rel of changed) {
    const m = mediaOf(rel);
    if (!m || !safeRel(rel)) continue;
    out.push({ src: 'file', key: rel, name: path.basename(rel), path: rel, at, size: null, fromBranch: true, ...m });
    if (out.length >= MAX_FILES_PER_CARD) break;
  }
  return out;
}

// フォルダの中のメディアのファイルを辿る（git でないフォルダのタスク用）
function scanMedia(root) {
  const found = [];
  let count = 0;
  const walk = (dir, rel, depth) => {
    if (depth > SCAN_MAX_DEPTH || count > SCAN_MAX_ENTRIES) return;
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (++count > SCAN_MAX_ENTRIES) return;
      if (e.name.startsWith('.') && e.isDirectory()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), r, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      const m = mediaOf(e.name);
      if (!m) continue;
      try {
        const st = fs.statSync(path.join(dir, e.name));
        found.push({ rel: r, mtime: st.mtimeMs, size: st.size, ...m });
      } catch {
        /* 消えた */
      }
    }
  };
  walk(root, '', 0);
  return found;
}

// git でないフォルダのタスク: 動いていたあいだ（始めてから、最後の動き + 少し）にできた・変わったファイルを、
// その時に動いていたタスクのうち、いちばん後に始めたものに割り当てる
function noGitFiles(cards) {
  const byFolder = new Map();
  for (const c of cards) {
    if (!c.noGit || isChat(c) || !c.startedAt || !c.repoPath) continue;
    const k = path.resolve(c.repoPath);
    if (!byFolder.has(k)) byFolder.set(k, []);
    byFolder.get(k).push(c);
  }
  const out = new Map(); // cardId → items
  for (const [folder, list] of byFolder) {
    if (!fs.existsSync(folder)) continue;
    const files = scanMedia(folder);
    const windows = list.map((c) => ({ c, from: Number(c.startedAt) - 1000, to: cardTime(c) + SLACK_MS })).sort((a, b) => b.from - a.from);
    for (const f of files) {
      const w = windows.find((x) => f.mtime >= x.from && f.mtime <= x.to);
      if (!w) continue;
      const items = out.get(w.c.id) || [];
      if (items.length >= MAX_FILES_PER_CARD) continue;
      items.push({ src: 'file', key: f.rel, name: path.basename(f.rel), path: f.rel, at: f.mtime, size: f.size, kind: f.kind, mediaType: f.mediaType });
      out.set(w.c.id, items);
    }
  }
  return out;
}

function logScreens(c) {
  const out = [];
  for (const e of Array.isArray(c.logs) ? c.logs : []) {
    if (!Array.isArray(e.images)) continue;
    e.images.forEach((im, j) => {
      if (!im || !im.data) return;
      const label = String(e.text || '').split('\n')[0].trim().slice(0, 80);
      out.push({ src: 'log', key: `${e.t}:${j}`, name: label || tr('スクリーンショット'), path: '', at: Number(e.t) || 0, size: Math.floor((im.data.length * 3) / 4), kind: 'screen', mediaType: im.mediaType || 'image/png' });
    });
  }
  return out;
}

function compareScreens(c) {
  const v = c.visualCompare;
  if (!v || v.state !== 'done' || !Array.isArray(v.pages)) return [];
  return v.pages
    .map((p, i) => (p && p.files && p.files.task ? { src: 'vc', key: String(i), name: tr('画面の比較: {path}', { path: p.path || '/' }), path: p.path || '/', at: Number(v.endedAt) || cardTime(c), size: null, kind: 'screen', mediaType: 'image/png' } : null))
    .filter(Boolean);
}

/**
 * ギャラリーの一覧（中身は入れない）
 * @param {object[]} cards ストアのカード
 * @returns {Promise<{ items: object[], cards: object[], truncated: boolean }>}
 */
async function list(cards) {
  const all = (Array.isArray(cards) ? cards : []).filter(Boolean);
  const noGit = noGitFiles(all);
  const gitLimit = limiter(6); // タスクが多くても、git を一度にたくさん動かさない
  const perCard = await Promise.all(
    all.map(async (c) => {
      const files = isChat(c) ? [] : c.noGit ? noGit.get(c.id) || [] : await gitLimit(() => gitFiles(c)).catch(() => []);
      return [...files, ...logScreens(c), ...compareScreens(c)].map((x) => ({ ...x, id: `${c.id}|${x.src}|${x.key}`, cardId: c.id, cardTitle: String(c.title || '').slice(0, 200), chat: isChat(c), repoPath: c.repoPath || '' }));
    }),
  );
  let items = perCard.flat().sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  const truncated = items.length > MAX_ITEMS;
  if (truncated) items = items.slice(0, MAX_ITEMS);
  const seen = new Map();
  for (const x of items) {
    const s = seen.get(x.cardId) || { id: x.cardId, title: x.cardTitle, chat: x.chat, repoPath: x.repoPath, count: 0, at: 0 };
    s.count++;
    s.at = Math.max(s.at, x.at);
    seen.set(x.cardId, s);
  }
  return { items, cards: [...seen.values()].sort((a, b) => b.at - a.at), truncated };
}

// 1 つ分の場所（ファイルなら絶対パス）。見つからなければエラー
function locate(cards, visualDir, id) {
  const [cardId, src, ...rest] = String(id || '').split('|');
  const key = rest.join('|');
  const c = (cards || []).find((x) => x && x.id === cardId);
  if (!c) throw new Error(tr('タスクが見つかりません'));
  if (src === 'file') {
    const rel = safeRel(key);
    const m = mediaOf(key);
    if (!rel || !m) throw new Error(tr('ファイルが見つかりません'));
    const root = c.noGit ? c.repoPath : c.worktreePath && fs.existsSync(c.worktreePath) ? c.worktreePath : '';
    if (root) {
      const p = path.join(root, rel);
      if (!inside(root, p)) throw new Error(tr('ファイルが見つかりません'));
      return { c, src, file: p, ...m };
    }
    if (!c.noGit && c.branch && c.repoPath) return { c, src, gitRef: `refs/heads/${c.branch}:${rel}`, repo: c.repoPath, ...m };
    throw new Error(tr('ファイルが見つかりません'));
  }
  if (src === 'log') {
    const [t, j] = key.split(':').map(Number);
    const e = (c.logs || []).find((x) => Number(x.t) === t && Array.isArray(x.images));
    const im = e && e.images[j];
    if (!im || !im.data) throw new Error(tr('古い画像なので消しました'));
    return { c, src, data: im.data, kind: 'screen', mediaType: im.mediaType || 'image/png' };
  }
  if (src === 'vc') {
    const v = c.visualCompare;
    const p = v && Array.isArray(v.pages) ? v.pages[Number(key)] : null;
    if (!p || !p.files || !p.files.task || !visualDir) throw new Error(tr('ファイルが見つかりません'));
    return { c, src, file: path.join(visualDir, 'cards', path.basename(c.id), path.basename(p.files.task)), kind: 'screen', mediaType: 'image/png' };
  }
  throw new Error(tr('ファイルが見つかりません'));
}

/**
 * 1 つ分の中身（base64）。大きすぎるものは中身を入れずに tooBig を返す
 * @returns {Promise<{ mediaType: string, kind: string, size: number, data?: string, tooBig?: boolean }>}
 */
async function read(cards, visualDir, id, { maxBytes = MAX_READ_BYTES } = {}) {
  const loc = locate(cards, visualDir, id);
  if (loc.data) return { mediaType: loc.mediaType, kind: loc.kind, size: Math.floor((loc.data.length * 3) / 4), data: loc.data };
  if (loc.file) {
    let st;
    try {
      st = fs.statSync(loc.file);
    } catch {
      throw new Error(tr('ファイルが見つかりません'));
    }
    if (st.size > maxBytes) return { mediaType: loc.mediaType, kind: loc.kind, size: st.size, tooBig: true };
    return { mediaType: loc.mediaType, kind: loc.kind, size: st.size, data: fs.readFileSync(loc.file).toString('base64') };
  }
  const sizeOut = await git.git(loc.repo, ['cat-file', '-s', loc.gitRef]).catch(() => '');
  const size = parseInt(sizeOut, 10);
  if (!Number.isFinite(size)) throw new Error(tr('ファイルが見つかりません'));
  if (size > maxBytes) return { mediaType: loc.mediaType, kind: loc.kind, size, tooBig: true };
  const buf = await git.git(loc.repo, ['cat-file', 'blob', loc.gitRef], { buffer: true });
  return { mediaType: loc.mediaType, kind: loc.kind, size, data: Buffer.from(buf).toString('base64') };
}

// フォルダで表示するときのパス（ファイルが手元にあるときだけ）
function filePath(cards, visualDir, id) {
  const loc = locate(cards, visualDir, id);
  if (!loc.file || !fs.existsSync(loc.file)) throw new Error(tr('このファイルはブランチの中にだけあります（worktree を消したため）'));
  return loc.file;
}

module.exports = { list, read, filePath, mediaOf, safeRel, scanMedia, KINDS, MAX_READ_BYTES };
