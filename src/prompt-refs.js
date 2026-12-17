// 指示の入力の補助（@ / #）の候補を、アプリ本体で集める
// - files: リポジトリ（worktree）のファイル。git ls-files で読み、git で管理していないフォルダは浅く歩いて読む
// - symbols: 関数・クラスの定義。git grep で打った文字を含む行を探し、renderer/prompt-assist.js で定義の名前を読む
// - issues: 開いている Issue（GitHub のときだけ。src/github.js の listIssues）
// どれも読めなければ空の一覧を返す（補完が出ないだけで、指示は書ける）
const fs = require('fs');
const path = require('path');
const PromptAssist = require('../renderer/prompt-assist');

const FILES_TTL = 30 * 1000;
const ISSUES_TTL = 60 * 1000;
const MAX_WALK_FILES = 20000;
const WALK_SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.next', '.cache', 'vendor', 'Pods', 'DerivedData']);
const MAX_SYMBOLS = 30;
// 関数名を探すときの、打った文字に使ってよいもの
const SYMBOL_QUERY_RE = /^[A-Za-z0-9_$]{2,60}$/;

class PromptRefs {
  /**
   * @param {{ git: (cwd: string, args: string[], opts?: object) => Promise<string>, listIssues?: (repoPath: string) => Promise<object[]>, now?: () => number }} deps
   */
  constructor({ git, listIssues, now = Date.now }) {
    this.git = git;
    this.listIssues = listIssues;
    this.now = now;
    this.fileCache = new Map(); // root → { at, files }
    this.issueCache = new Map(); // repoPath → { at, issues }
  }

  async files(root) {
    const hit = this.fileCache.get(root);
    if (hit && this.now() - hit.at < FILES_TTL) return hit.files;
    let files;
    try {
      // 追跡しているファイルと、まだ追加していない新しいファイル（.gitignore のものは除く）
      const out = await this.git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { timeout: 10000 });
      files = [...new Set(out.split('\0').filter(Boolean))];
    } catch {
      files = walk(root);
    }
    this.fileCache.set(root, { at: this.now(), files });
    return files;
  }

  async symbols(root, query) {
    const q = String(query || '');
    if (!SYMBOL_QUERY_RE.test(q)) return [];
    // 打った文字を含む行を速い固定文字列の検索で集め、定義かどうかと名前は symbolFromLine で決める
    let out = '';
    try {
      out = await this.git(root, ['grep', '-n', '-I', '-i', '-F', '--untracked', '--exclude-standard', '-e', q, '--', '.', ':(exclude)*.min.js', ':(exclude)*.map', ':(exclude)*.lock', ':(exclude)package-lock.json'], { allowExitCodes: [1], timeout: 5000 });
    } catch {
      return [];
    }
    const found = [];
    const seen = new Set();
    for (const row of out.split('\n')) {
      const m = /^(.+?):(\d+):(.*)$/.exec(row);
      if (!m) continue;
      const name = PromptAssist.symbolFromLine(m[3]);
      if (!name || !name.toLowerCase().includes(q.toLowerCase())) continue;
      const key = `${m[1]}:${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ name, path: m[1], line: Number(m[2]) });
      if (found.length > 2000) break;
    }
    return PromptAssist.rank(q, found, (s) => [s.name, s.path], MAX_SYMBOLS);
  }

  async issues(repoPath) {
    if (!this.listIssues) return [];
    const hit = this.issueCache.get(repoPath);
    if (hit && this.now() - hit.at < ISSUES_TTL) return hit.issues;
    let issues = [];
    try {
      issues = (await this.listIssues(repoPath)).map((x) => ({ number: x.number, key: `#${x.number}`, title: x.title || '', url: x.url || '' }));
    } catch {
      issues = [];
    }
    this.issueCache.set(repoPath, { at: this.now(), issues });
    return issues;
  }

  /**
   * @param {{ kind: 'files'|'symbols'|'issues', root: string, repoPath?: string, query?: string, limit?: number }} p
   */
  async lookup({ kind, root, repoPath, query = '', limit = 30 }) {
    if (!root || !fs.existsSync(root)) return [];
    const n = Math.max(1, Math.min(Number(limit) || 30, 100));
    if (kind === 'files') return PromptAssist.rankFiles(query, await this.files(root), n);
    if (kind === 'symbols') return (await this.symbols(root, query)).slice(0, n);
    if (kind === 'issues') return PromptAssist.rank(query, await this.issues(repoPath || root), (x) => [String(x.number), x.title], n);
    return [];
  }
}

// git で管理していないフォルダ: 浅く歩いて、よく使わないフォルダは飛ばす
function walk(root) {
  const out = [];
  const stack = [''];
  while (stack.length && out.length < MAX_WALK_FILES) {
    const rel = stack.pop();
    let ents = [];
    try {
      ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!WALK_SKIP.has(e.name) && !e.name.startsWith('.') && r.split('/').length <= 8) stack.push(r);
      } else if (e.isFile()) out.push(r);
      if (out.length >= MAX_WALK_FILES) break;
    }
  }
  return out.sort();
}

module.exports = { PromptRefs, walk };
