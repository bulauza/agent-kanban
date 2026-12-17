// 改善タスクの提案: リポジトリを見て、改善の候補をボードの「提案」列に並べる。
// - アプリが手がかり（TODO / FIXME のコメント・lint の警告・古い依存・不安定なテスト・カバレッジの低い所）を集め、
//   補助のエージェントに1回だけ聞いて、タスクの形（タイトル・理由・指示）にまとめてもらう
// - できたカードは「提案」のしるし（card.proposal）を付けて Todo の段階に置く。人が「タスクにする」を押すまで開始しない
// - 「見送る」を押した提案は覚えておき、同じ提案はもう出さない
//
// card.proposal: { source, reason, by, at, state: 'pending' | 'accepted', acceptedAt? }
//   source: 'todo' | 'lint' | 'deps' | 'flaky' | 'coverage' | 'other'   どの手がかりから出た提案か
//   by: 提案したエージェント（claude / codex など）
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { tr } = require('../renderer/i18n');
const { SUGGEST_SOURCES: SOURCES, SUGGEST_MAX_DEFAULT, SUGGEST_MAX_LIMIT, cleanSuggest } = require('../renderer/schedule-model');

const ALL_SOURCES = [...SOURCES, 'other'];
const MAX_DEFAULT = SUGGEST_MAX_DEFAULT;
const MAX_LIMIT = SUGGEST_MAX_LIMIT;
const TODO_MAX = 60; // 指示に入れる TODO / FIXME の数
const LINT_TAIL = 6000; // lint の出力のうち、指示に入れる末尾の長さ
const DEPS_MAX = 40;
const COVERAGE_MAX = 15;
const COVERAGE_LOW = 80; // これより低い（%）ファイルを候補にする
const TITLE_MAX = 60;
const REASON_MAX = 300;
const PROMPT_MAX = 4000;
const DISMISSED_MAX = 300;
const ASK_TIMEOUT_MS = 10 * 60 * 1000;
const TASK_TIMEOUT_MS = 3 * 60 * 1000;

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const oneLine = (v, max) => [...str(v).replace(/\s+/g, ' ').trim()].slice(0, max).join('').trim();

// どの手がかりから出た提案かの表示名
function sourceLabel(source) {
  return (
    {
      todo: tr('TODO / FIXME'),
      lint: tr('lint の警告'),
      deps: tr('古い依存'),
      flaky: tr('不安定なテスト'),
      coverage: tr('カバレッジ'),
      other: tr('その他'),
    }[source] || tr('その他')
  );
}

// 同じ提案かを比べる鍵（大文字・小文字、空白、記号の違いは見ない）
function proposalKey(title) {
  return str(title)
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .slice(0, 80);
}

// ---------- 手がかりを集める ----------

// コマンドを動かして { code, stdout, stderr } を返す（失敗しても例外にしない）
function runCommand(cmd, args, { cwd, timeout = TASK_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, shell: process.platform === 'win32' && cmd === 'npm' }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
      resolve({ code, stdout: str(stdout), stderr: str(stderr), error: err && typeof err.code !== 'number' ? str(err.message) : '' });
    });
  });
}

// コメントの中の TODO / FIXME か（「TODO リスト」などの文章は数えない）
const TODO_RE = /(?:\/\/|\/\*|^\s*\*|#|<!--|--|;)\s*(?:@?)(TODO|FIXME)\b[:：(\s]?/;

/** git grep の出力から、コメントの TODO / FIXME を取り出す */
function parseTodos(out, max = TODO_MAX) {
  const list = [];
  for (const line of str(out).split('\n')) {
    const m = /^(.+?):(\d+):(.*)$/.exec(line);
    if (!m) continue;
    const [, file, no, text] = m;
    if (!TODO_RE.test(text)) continue;
    list.push({ file, line: Number(no), text: oneLine(text, 200) });
    if (list.length >= max) break;
  }
  return list;
}

async function collectTodos(repoPath, run) {
  const r = await run('git', ['grep', '-n', '-I', '-w', '-e', 'TODO', '-e', 'FIXME', '--', '.', ':!*.min.js', ':!*.lock', ':!package-lock.json', ':!*.map'], { cwd: repoPath });
  // 1 は「見つからなかった」
  if (r.code !== 0 && r.code !== 1) return { error: oneLine(r.stderr || r.error, 300), items: [] };
  return { error: '', items: parseTodos(r.stdout) };
}

function readPackageJson(repoPath) {
  try {
    return JSON.parse(fs.readFileSync(path.join(repoPath, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

// lint のスクリプトを動かしてよいか（ファイルを書き換えるもの（--fix）は動かさない）
function lintScriptOf(pkg) {
  const s = pkg && pkg.scripts && typeof pkg.scripts.lint === 'string' ? pkg.scripts.lint : '';
  if (!s) return { ok: false, reason: tr('package.json に lint のスクリプトがありません') };
  if (/--fix\b|--write\b|\bformat\b/.test(s)) return { ok: false, reason: tr('lint のスクリプトがファイルを書き換えるので、動かしませんでした') };
  return { ok: true, script: s };
}

async function collectLint(repoPath, run) {
  const pkg = readPackageJson(repoPath);
  const lint = lintScriptOf(pkg);
  if (!lint.ok) return { ran: false, note: lint.reason, output: '' };
  const r = await run('npm', ['run', '--silent', 'lint'], { cwd: repoPath });
  const text = `${r.stdout}\n${r.stderr}`.trim();
  return { ran: true, code: r.code, note: r.error ? oneLine(r.error, 300) : '', output: text.length > LINT_TAIL ? text.slice(-LINT_TAIL) : text };
}

/** npm outdated --json の出力を整える */
function parseOutdated(out, max = DEPS_MAX) {
  let data;
  try {
    data = JSON.parse(str(out) || '{}');
  } catch {
    return [];
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const list = [];
  for (const [name, v0] of Object.entries(data)) {
    const v = Array.isArray(v0) ? v0[0] : v0; // ワークスペースでは配列のことがある
    if (!v || typeof v !== 'object') continue;
    const current = str(v.current);
    const latest = str(v.latest);
    if (!latest || current === latest) continue;
    list.push({ name, current: current || '-', wanted: str(v.wanted), latest, type: str(v.type) });
    if (list.length >= max) break;
  }
  return list;
}

async function collectDeps(repoPath, run) {
  const pkg = readPackageJson(repoPath);
  if (!pkg) return { ran: false, note: tr('package.json がないので、npm の依存は調べませんでした'), items: [] };
  // 古いものがあると終了コード 1 で終わる
  const r = await run('npm', ['outdated', '--json'], { cwd: repoPath });
  if (r.error) return { ran: false, note: oneLine(r.error, 300), items: [] };
  return { ran: true, note: '', items: parseOutdated(r.stdout) };
}

/** istanbul の coverage-summary.json から、カバレッジの低いファイルを取り出す */
function parseCoverageSummary(json, repoPath, max = COVERAGE_MAX) {
  if (!json || typeof json !== 'object') return null;
  const files = [];
  for (const [file, v] of Object.entries(json)) {
    if (file === 'total' || !v || !v.lines) continue;
    const pct = Number(v.lines.pct);
    if (!Number.isFinite(pct) || pct >= COVERAGE_LOW) continue;
    files.push({ file: repoPath && path.isAbsolute(file) ? path.relative(repoPath, file) : file, pct });
  }
  files.sort((a, b) => a.pct - b.pct);
  const total = json.total && json.total.lines ? Number(json.total.lines.pct) : NaN;
  return { total: Number.isFinite(total) ? total : null, files: files.slice(0, max) };
}

/** lcov.info から、カバレッジの低いファイルを取り出す */
function parseLcov(text, repoPath, max = COVERAGE_MAX) {
  const files = [];
  let cur = null;
  let lf = 0;
  let lh = 0;
  for (const line of str(text).split(/\r?\n/)) {
    if (line.startsWith('SF:')) cur = { file: line.slice(3).trim(), lf: 0, lh: 0 };
    else if (cur && line.startsWith('LF:')) cur.lf = Number(line.slice(3)) || 0;
    else if (cur && line.startsWith('LH:')) cur.lh = Number(line.slice(3)) || 0;
    else if (cur && line.trim() === 'end_of_record') {
      lf += cur.lf;
      lh += cur.lh;
      if (cur.lf > 0) {
        const pct = Math.round((cur.lh / cur.lf) * 1000) / 10;
        if (pct < COVERAGE_LOW) files.push({ file: repoPath && path.isAbsolute(cur.file) ? path.relative(repoPath, cur.file) : cur.file, pct });
      }
      cur = null;
    }
  }
  if (!lf) return null;
  files.sort((a, b) => a.pct - b.pct);
  return { total: Math.round((lh / lf) * 1000) / 10, files: files.slice(0, max) };
}

function collectCoverage(repoPath) {
  const candidates = [
    ['coverage/coverage-summary.json', (t) => parseCoverageSummary(JSON.parse(t), repoPath)],
    ['coverage/lcov.info', (t) => parseLcov(t, repoPath)],
    ['lcov.info', (t) => parseLcov(t, repoPath)],
  ];
  for (const [rel, parse] of candidates) {
    const full = path.join(repoPath, rel);
    let text;
    let mtimeMs;
    try {
      text = fs.readFileSync(full, 'utf8');
      mtimeMs = fs.statSync(full).mtimeMs;
    } catch {
      continue;
    }
    try {
      const r = parse(text);
      if (r) return { found: true, file: rel, at: mtimeMs, ...r };
    } catch {
      /* 壊れたファイルは次の候補へ */
    }
  }
  return { found: false, file: '', files: [], total: null };
}

/**
 * 改善の手がかりを集める
 * @param {string} repoPath
 * @param {{ sources?: string[], flaky?: object[], run?: Function }} opts flaky: store.flakyChecks(repo) の結果
 */
async function collectSignals(repoPath, { sources = SOURCES, flaky = [], run = runCommand } = {}) {
  const want = new Set(sources);
  const [todos, lint, deps] = await Promise.all([
    want.has('todo') ? collectTodos(repoPath, run) : null,
    want.has('lint') ? collectLint(repoPath, run) : null,
    want.has('deps') ? collectDeps(repoPath, run) : null,
  ]);
  return {
    todos,
    lint,
    deps,
    flaky: want.has('flaky') ? (flaky || []).slice(0, 20).map((x) => ({ name: str(x.name), fails: Number(x.fails) || 0, passes: Number(x.passes) || 0, tasks: Number(x.tasks) || 0 })) : null,
    coverage: want.has('coverage') ? collectCoverage(repoPath) : null,
  };
}

// ---------- エージェントへの指示と返事 ----------

function signalsText(sig) {
  const out = [];
  if (sig.todos) {
    out.push(`### ${sourceLabel('todo')}（source: "todo"）`);
    if (sig.todos.error) out.push(tr('（調べられませんでした: {error}）', { error: sig.todos.error }));
    else if (!sig.todos.items.length) out.push(tr('（見つかりませんでした）'));
    else out.push(...sig.todos.items.map((t) => `- ${t.file}:${t.line} ${t.text}`));
  }
  if (sig.lint) {
    out.push(`### ${sourceLabel('lint')}（source: "lint"）`);
    if (!sig.lint.ran) out.push(`（${sig.lint.note}）`);
    else {
      out.push(tr('npm run lint の終了コード: {code}', { code: sig.lint.code }));
      out.push('```', sig.lint.output || tr('（出力なし）'), '```');
    }
  }
  if (sig.deps) {
    out.push(`### ${sourceLabel('deps')}（source: "deps"）`);
    if (!sig.deps.ran) out.push(`（${sig.deps.note}）`);
    else if (!sig.deps.items.length) out.push(tr('（古い依存はありませんでした）'));
    else out.push(...sig.deps.items.map((d) => `- ${d.name}: ${d.current} → ${d.latest}${d.wanted && d.wanted !== d.latest ? `（wanted ${d.wanted}）` : ''}${d.type ? ` [${d.type}]` : ''}`));
  }
  if (sig.flaky) {
    out.push(`### ${sourceLabel('flaky')}（source: "flaky"）`);
    if (!sig.flaky.length) out.push(tr('（直近 30 日で、不安定と見分けたテストはありません）'));
    else out.push(...sig.flaky.map((f) => tr('- {name}: 落ちた {fails} 回・通った {passes} 回（{tasks} 件のタスク）', f)));
  }
  if (sig.coverage) {
    out.push(`### ${sourceLabel('coverage')}（source: "coverage"）`);
    if (!sig.coverage.found) out.push(tr('（カバレッジのレポート（coverage/coverage-summary.json・coverage/lcov.info）がありません。テストが手薄そうなところを、コードを読んで判断してかまいません）'));
    else {
      out.push(tr('{file}（全体の行カバレッジ {total}%）。{low}% より低いファイル:', { file: sig.coverage.file, total: sig.coverage.total ?? '-', low: COVERAGE_LOW }));
      out.push(...(sig.coverage.files.length ? sig.coverage.files.map((f) => `- ${f.file}: ${f.pct}%`) : [tr('（ありません）')]));
    }
  }
  return out.join('\n');
}

/**
 * 改善の提案を頼む指示
 * @param {object} sig collectSignals の結果
 * @param {{ max?: number, existing?: string[], dismissed?: string[], extra?: string }} opts
 *   existing: もうあるタスクのタイトル / dismissed: 見送った提案のタイトル / extra: スケジュールの追加の指示
 */
function buildImprovePrompt(sig, { max = MAX_DEFAULT, existing = [], dismissed = [], extra = '' } = {}) {
  const lines = [
    tr('このリポジトリの改善の候補を、タスクとして提案してください。下の「集めた手がかり」をもとに、必要ならコードを読んで確かめてください。'),
    tr('ファイルは変えないでください（提案だけです。タスクにするかは人が選びます）。'),
    '',
    tr('## 決まり'),
    tr('- 提案は {max} 件まで。効果が大きく、1つのタスク（1つのブランチ）で終わる大きさのものを優先してください', { max }),
    tr('- 似たものはまとめてください（同じファイルの TODO をまとめる、関連する依存の更新をまとめる、など）'),
    tr('- 「もうあるタスク」「見送った提案」と同じ内容は出さないでください'),
    tr('- 手がかりが薄い・直す価値が低いものは、無理に出さないでください。1件もなければ空の配列にしてください'),
    tr('- prompt は、それだけ読んでエージェントが作業を始められるように書いてください（対象のファイル・直すこと・完了の条件）'),
    '',
    tr('## 返事の形'),
    tr('最後に、次の形の JSON を ```improvements のコードブロックで1つだけ書いてください。'),
    '```improvements',
    '[{"title": "短いタイトル", "source": "todo | lint | deps | flaky | coverage | other", "reason": "なぜ直すとよいか（1〜2文）", "prompt": "タスクの指示"}]',
    '```',
    tr('title・reason・prompt は日本語で書いてください。'),
  ];
  if (extra && extra.trim()) lines.push('', tr('## 追加の指示'), extra.trim());
  lines.push('', tr('## 集めた手がかり'), signalsText(sig));
  const ex = existing.map((t) => oneLine(t, 80)).filter(Boolean).slice(0, 80);
  if (ex.length) lines.push('', tr('## もうあるタスク'), ...ex.map((t) => `- ${t}`));
  const dis = dismissed.map((t) => oneLine(t, 80)).filter(Boolean).slice(-80);
  if (dis.length) lines.push('', tr('## 見送った提案'), ...dis.map((t) => `- ${t}`));
  return lines.join('\n');
}

/** 返事から提案を取り出す（形の合わないものは捨てる） */
function parseImprovements(text, max = MAX_LIMIT) {
  const s = str(text);
  const blocks = [...s.matchAll(/```improvements\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  if (!blocks.length) blocks.push(...[...s.matchAll(/```json\s*\n([\s\S]*?)```/g)].map((m) => m[1]));
  let list = null;
  for (const b of blocks.reverse()) {
    try {
      const v = JSON.parse(b);
      if (Array.isArray(v)) {
        list = v;
        break;
      }
    } catch {
      /* 次のブロックへ */
    }
  }
  if (!list) return null;
  const out = [];
  const keys = new Set();
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const title = oneLine(x.title, TITLE_MAX);
    const prompt = [...str(x.prompt).trim()].slice(0, PROMPT_MAX).join('');
    if (!title || !prompt) continue;
    const key = proposalKey(title);
    if (!key || keys.has(key)) continue;
    keys.add(key);
    out.push({ title, prompt, source: ALL_SOURCES.includes(x.source) ? x.source : 'other', reason: oneLine(x.reason, REASON_MAX) });
    if (out.length >= max) break;
  }
  return out;
}

/** 提案の行き先を決める: 見送ったもの・もうあるタスクと同じものを外す */
function freshProposals(list, { existing = [], dismissed = [] } = {}) {
  const have = new Set([...existing, ...dismissed].map(proposalKey).filter(Boolean));
  return list.filter((x) => !have.has(proposalKey(x.title)));
}

// ---------- 見送った提案の記録 { [repo]: [title, ...] } ----------

function cleanDismissed(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [repo, list] of Object.entries(raw)) {
    if (!repo || !Array.isArray(list)) continue;
    const titles = list.map((t) => oneLine(t, TITLE_MAX)).filter(Boolean);
    if (titles.length) out[repo] = [...new Set(titles)].slice(-DISMISSED_MAX);
  }
  return out;
}

function addDismissed(map, repo, title) {
  const t = oneLine(title, TITLE_MAX);
  if (!repo || !t) return map;
  map[repo] = [...new Set([...(map[repo] || []), t])].slice(-DISMISSED_MAX);
  return map;
}

const isPendingProposal = (c) => !!(c && c.proposal && c.proposal.state === 'pending');

module.exports = {
  SOURCES,
  ALL_SOURCES,
  MAX_DEFAULT,
  MAX_LIMIT,
  COVERAGE_LOW,
  ASK_TIMEOUT_MS,
  sourceLabel,
  cleanSuggest,
  proposalKey,
  runCommand,
  parseTodos,
  lintScriptOf,
  parseOutdated,
  parseCoverageSummary,
  parseLcov,
  collectCoverage,
  collectSignals,
  signalsText,
  buildImprovePrompt,
  parseImprovements,
  freshProposals,
  cleanDismissed,
  addDismissed,
  isPendingProposal,
};
