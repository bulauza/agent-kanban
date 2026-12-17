// 初めて使う人の案内: 入っている CLI とログインの状態を確かめる・練習用の小さなリポジトリを作る
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { tr } = require('../renderer/i18n');

// コマンドを動かして、終了コードと出力を返す（失敗しても例外にしない）
function runCmd(cmd, args, { timeout = 15000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, env: { ...process.env, NO_COLOR: '1' } }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout || ''}\n${stderr || ''}`, timedOut: !!(err && err.killed) });
    });
  });
}

const exists = (p) => {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
};

// エージェントごとのログインの確かめ方。'ok' / 'no' / 'unknown' を返す
const CHECKS = {
  async claude(cmd, { run, env, home }) {
    if (env.ANTHROPIC_API_KEY) return 'ok';
    const r = await run(cmd, ['auth', 'status']);
    if (r.timedOut) return 'unknown';
    const m = r.out.match(/"loggedIn"\s*:\s*(true|false)/);
    if (m) return m[1] === 'true' ? 'ok' : 'no';
    if (r.code === 0) return 'ok';
    if (/not logged in|login/i.test(r.out)) return 'no';
    // 古い版で auth status が無いときは、認証ファイルで見る
    return exists(path.join(home, '.claude', '.credentials.json')) ? 'ok' : 'unknown';
  },
  async codex(cmd, { run, env }) {
    if (env.OPENAI_API_KEY) return 'ok';
    const r = await run(cmd, ['login', 'status']);
    if (r.timedOut) return 'unknown';
    if (/not logged in/i.test(r.out)) return 'no';
    if (r.code === 0 && /logged in/i.test(r.out)) return 'ok';
    return r.code === 0 ? 'unknown' : 'no';
  },
  async cursor(cmd, { run, env }) {
    if (env.CURSOR_API_KEY) return 'ok';
    const r = await run(cmd, ['status']);
    if (r.timedOut) return 'unknown';
    if (/not logged in|not authenticated/i.test(r.out)) return 'no';
    if (/logged in/i.test(r.out)) return 'ok';
    return 'unknown';
  },
  async gemini(_cmd, { env, home }) {
    if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) return 'ok';
    return exists(path.join(home, '.gemini', 'oauth_creds.json')) ? 'ok' : 'no';
  },
  // Amp はタスクで動かすときに AMP_API_KEY が要る（amp login では動かない）
  async amp(_cmd, { env }) {
    return env.AMP_API_KEY ? 'ok' : 'no';
  },
};

/**
 * 入っているエージェントのログイン状態を確かめる。
 * @param {Record<string, string|null>} installed エージェント → コマンドのフルパス（無ければ null）
 * @returns {Promise<Record<string, 'ok'|'no'|'unknown'|'missing'>>}
 */
async function checkLogins(installed, { run = runCmd, env = process.env, home = os.homedir() } = {}) {
  const entries = await Promise.all(
    Object.entries(installed || {}).map(async ([agent, cmd]) => {
      if (!cmd) return [agent, 'missing'];
      const check = CHECKS[agent];
      if (!check) return [agent, 'unknown'];
      try {
        return [agent, await check(cmd, { run, env, home })];
      } catch {
        return [agent, 'unknown'];
      }
    }),
  );
  return Object.fromEntries(entries);
}

const PRACTICE_NAME = 'worktree-kanban-practice';

// 置き場所の中で、まだ無い（または空の）練習用リポジトリの名前を決める
function practiceName(parent) {
  for (let i = 1; i < 100; i++) {
    const name = i === 1 ? PRACTICE_NAME : `${PRACTICE_NAME}-${i}`;
    const dir = path.join(parent, name);
    if (!exists(dir)) return name;
    try {
      if (fs.statSync(dir).isDirectory() && !fs.readdirSync(dir).length) return name;
    } catch {
      /* 次の名前を試す */
    }
  }
  throw new Error(tr('練習用リポジトリの名前を決められませんでした（{parent}）', { parent }));
}

// 練習用リポジトリの中身（小さな JavaScript のプログラム）
const PRACTICE_FILES = {
  'README.md': `# Worktree Kanban practice

This is a small practice repository for Worktree Kanban.
Feel free to break it: you can delete this folder any time.

Run it with:

    node hello.js
`,
  'hello.js': `// A tiny program for practicing with Worktree Kanban
function greet(name) {
  return \`Hello, \${name}!\`;
}

console.log(greet('world'));

module.exports = { greet };
`,
};

// 練習用のタスク（タイトルと指示）
function practiceTask() {
  return {
    title: tr('練習: hello.js に farewell 関数を足す'),
    prompt: tr('hello.js に、名前を受け取って「Goodbye, 名前!」を返す farewell 関数を足して、greet と同じように console.log で表示し、module.exports にも足してください。\n終わったら node hello.js を実行して、2行表示されることを確かめてください。\nREADME.md の使い方にも farewell のことを1行書き足してください。'),
  };
}

/**
 * 練習用リポジトリを parent の中に作る（最初のコミットまで）
 * @returns {Promise<{ dir: string, name: string }>}
 */
async function createPracticeRepo({ parent, createRepo, git }) {
  const p = String(parent || '').trim() || os.homedir();
  const name = practiceName(p);
  const r = await createRepo({ parent: p, name, github: '' });
  for (const [file, body] of Object.entries(PRACTICE_FILES)) fs.writeFileSync(path.join(r.dir, file), body);
  await git.git(r.dir, ['add', '-A']);
  await git.git(r.dir, [...(await git.identityArgs(r.dir)), 'commit', '-q', '-m', 'Add practice files']);
  return { dir: r.dir, name };
}

module.exports = { checkLogins, practiceName, practiceTask, createPracticeRepo, PRACTICE_NAME, PRACTICE_FILES };
