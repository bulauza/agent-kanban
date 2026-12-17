// リポジトリの地図（.worktree-kanban/map.md）
// 初めて開いたリポジトリで、構成・主なモジュール・動かし方・テストのやり方をエージェントにまとめてもらう。
// エージェントには新しいタスクの最初の指示に添えて渡し（前提として）、人には「リポジトリの地図」の画面で見せる（新しく入った人向けの説明として）。
// 「学んだこと」メモ（learnings.js）が失敗から学ぶものなのに対して、こちらは最初から分かっていることを用意するもの
const fs = require('fs');
const path = require('path');
const { SHARED_DIR } = require('./shared-settings');

const MAP_FILE = 'map.md';
const MAP_REL = `${SHARED_DIR}/${MAP_FILE}`;
const MAX_FILE_BYTES = 256 * 1024;
// 保存する地図の長さの上限（エージェントの返事が長すぎたら切る）
const MAX_MAP_CHARS = 20000;
// 指示に添える量の上限（長ければ前のほう＝概要・構成・動かし方を残す）
const MAX_PROMPT_CHARS = 8000;
// 手がかりとして集める量の上限
const MAX_ENTRIES = 80;
const MAX_SCRIPTS = 40;
// 地図を書いてもらうときに手がかりとして渡す ADR の数（新しいものから）
const MAX_ADRS = 30;
// 地図を書いてもらう言葉（画面の言葉に合わせる）
const LANG_NAMES = { ja: '日本語', en: '英語（English）', es: 'スペイン語（español）', fr: 'フランス語（français）', zh: '中国語（简体中文）' };
// 一覧に出さないフォルダ（生成物・依存・道具のもの）
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out', 'target', '.next', '.nuxt', 'coverage', '.cache', '.idea', '.vscode', '.gradle', 'Pods', 'DerivedData', 'vendor', '.terraform', '.turbo', '.parcel-cache']);
// あれば、使っている言葉・道具が分かるファイル
const MARKERS = [
  'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', 'bun.lockb', 'deno.json', 'tsconfig.json',
  'pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile', 'poetry.lock', 'uv.lock', 'tox.ini', 'pytest.ini',
  'go.mod', 'Cargo.toml', 'Gemfile', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'composer.json', 'mix.exs', 'Package.swift', 'Podfile', 'pubspec.yaml', 'CMakeLists.txt',
  'Makefile', 'justfile', 'Taskfile.yml', 'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yaml', '.tool-versions', '.nvmrc', '.python-version',
  'README.md', 'README', 'CONTRIBUTING.md', 'CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.github/workflows', '.gitlab-ci.yml',
];

function pathOf(dir) {
  const s = String(dir || '');
  return /^\\\\/.test(s) || /^[A-Za-z]:[\\/]/.test(s) ? path.win32 : path;
}

function mapFilePath(repoDir) {
  return pathOf(repoDir).join(String(repoDir || ''), SHARED_DIR, MAP_FILE);
}

// 地図の中身（なければ・読めなければ空）
function readMap(repoDir) {
  if (!repoDir) return '';
  try {
    const file = mapFilePath(repoDir);
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return '';
    return fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  } catch {
    return '';
  }
}

// 地図のファイルの更新日時（なければ 0）
function mapUpdatedAt(repoDir) {
  if (!repoDir) return 0;
  try {
    return fs.statSync(mapFilePath(repoDir)).mtimeMs || 0;
  } catch {
    return 0;
  }
}

// 書き込む（改行をそろえ、長すぎれば切る）。空なら消す
function writeMap(repoDir, text) {
  if (!repoDir) throw new Error('no repository');
  const file = mapFilePath(repoDir);
  let body = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!body) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* もともと無い */
    }
    return '';
  }
  if (body.length > MAX_MAP_CHARS) body = body.slice(0, MAX_MAP_CHARS).replace(/\n[^\n]*$/, '');
  body += '\n';
  fs.mkdirSync(pathOf(repoDir).dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, body);
  fs.renameSync(tmp, file);
  return body;
}

function safeRead(file, max = 64 * 1024) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > max) return '';
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * 地図を書いてもらうときの手がかり（最上位のファイル・フォルダ、package.json の scripts、Makefile のターゲット、道具のファイル）。
 * ファイルを読むだけで、コマンドは動かさない
 */
function collectFacts(repoDir) {
  const p = pathOf(repoDir);
  const facts = { entries: [], markers: [], scripts: {}, makeTargets: [], packageName: '', workspaces: [] };
  let names = [];
  try {
    names = fs.readdirSync(repoDir, { withFileTypes: true });
  } catch {
    return facts;
  }
  names.sort((a, b) => a.name.localeCompare(b.name));
  for (const d of names) {
    if (SKIP_DIRS.has(d.name) || d.name === '.DS_Store') continue;
    if (facts.entries.length >= MAX_ENTRIES) break;
    facts.entries.push(d.isDirectory() ? `${d.name}/` : d.name);
  }
  for (const m of MARKERS) if (fs.existsSync(p.join(repoDir, m))) facts.markers.push(m);
  try {
    const pkg = JSON.parse(safeRead(p.join(repoDir, 'package.json')) || '{}');
    if (pkg && typeof pkg === 'object') {
      if (typeof pkg.name === 'string') facts.packageName = pkg.name;
      for (const [k, v] of Object.entries(pkg.scripts || {}).slice(0, MAX_SCRIPTS)) if (typeof v === 'string') facts.scripts[k] = v.slice(0, 200);
      const ws = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces && Array.isArray(pkg.workspaces.packages) ? pkg.workspaces.packages : [];
      facts.workspaces = ws.filter((x) => typeof x === 'string').slice(0, 20);
    }
  } catch {
    /* package.json が壊れていても、ほかの手がかりで書いてもらう */
  }
  const make = safeRead(p.join(repoDir, 'Makefile'));
  const seen = new Set();
  for (const m of make.matchAll(/^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:(?!=)/gm)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    facts.makeTargets.push(m[1]);
    if (facts.makeTargets.length >= MAX_SCRIPTS) break;
  }
  return facts;
}

function factsText(facts) {
  const f = facts || {};
  const lines = [];
  if ((f.entries || []).length) lines.push(`- いちばん上のファイル・フォルダ: ${f.entries.join(', ')}`);
  if ((f.markers || []).length) lines.push(`- 道具・説明のファイル: ${f.markers.join(', ')}`);
  if (f.packageName) lines.push(`- package.json の name: ${f.packageName}`);
  if ((f.workspaces || []).length) lines.push(`- workspaces: ${f.workspaces.join(', ')}`);
  const scripts = Object.entries(f.scripts || {});
  if (scripts.length) lines.push('- package.json の scripts:', ...scripts.map(([k, v]) => `  - ${k}: ${v}`));
  if ((f.makeTargets || []).length) lines.push(`- Makefile のターゲット: ${f.makeTargets.join(', ')}`);
  return lines.join('\n');
}

/**
 * 設計の判断の記録（ADR）の手がかり。adrDir があれば（ADR を使う設定）、ADR がまだなくても置き場所を伝える
 * @param {{ adrs?: object[], adrDir?: string }} o adrs: src/adr.js の listAdrs の結果
 */
function adrText({ adrs, adrDir } = {}) {
  const items = (adrs || []).filter((x) => x && x.rel);
  if (!adrDir && !items.length) return '';
  const lines = [`- ADR の置き場所: ${adrDirOf({ adrs: items, adrDir })}/（「何を選び、なぜ別の案を選ばなかったか」を1件1ファイルで残しています）`];
  if (!items.length) lines.push('- ADR はまだありません');
  else {
    const shown = items.slice(-MAX_ADRS).reverse();
    lines.push(`- ADR の一覧（${items.length} 件。新しいものから）:`, ...shown.map((x) => `  - ${x.rel} — ${x.title || ''}${x.date ? `（${x.date}）` : ''}`.trimEnd()));
    if (items.length > shown.length) lines.push(`  - （古いものがほかに ${items.length - shown.length} 件あります）`);
  }
  return lines.join('\n');
}

/**
 * 地図を書いてもらう指示
 * @param {{ facts?: object, current?: string, language?: string, adrs?: object[], adrDir?: string }} o current: 今の地図（作り直すとき）。
 *   adrs / adrDir: 設計の判断の記録（ADR）の一覧と置き場所（あれば地図に「設計の判断」の節を入れてもらう）
 */
function buildMapPrompt({ facts, current, language, adrs, adrDir } = {}) {
  const lang = LANG_NAMES[language] || LANG_NAMES.ja;
  const lines = [
    'このリポジトリの「地図」を書いてください。初めてこのリポジトリで作業するエージェントに毎回の前提として渡し、新しく入った人にも説明として見せます。',
    '',
    'リポジトリのファイル（README・設定ファイル・ソースの入口・テスト・CI の設定など）を実際に読んで、確かめたことだけを書いてください。推測で書かないでください。分からなかったことは書かずに省いてください。',
    '',
  ];
  const ft = factsText(facts);
  if (ft) lines.push('## 手がかり（アプリが集めたもの）', ft, '');
  const at = adrText({ adrs, adrDir });
  if (at) lines.push('## 設計の判断の記録（ADR）', at, '');
  if (current && String(current).trim()) lines.push('## 今の地図（古くなっているかもしれません。今のコードに合わせて書き直してください）', String(current).trim().slice(0, MAX_MAP_CHARS), '');
  lines.push(
    '---',
    '',
    '## 書き方',
    `- ${lang}で、Markdown で書いてください。1行目は「# 」で始まる見出しにしてください`,
    '- 次の見出しを、この順で入れてください（当てはまらないものは省いてかまいません）',
    '  - ## 概要: 何をするものか（2〜3文）。使っている言語・フレームワーク',
    '  - ## 構成: 主なフォルダとファイルの役割（ツリーか箇条書き。細かいファイルまでは並べない）',
    '  - ## 主なモジュール: 中心になるモジュール・クラス・入口と、それぞれの役割。どこからどこが呼ばれるか',
    '  - ## 動かし方: 依存の入れ方・起動の仕方・ビルドの仕方（コマンドはコードブロックで）',
    '  - ## テストのやり方: テスト全体・1つだけの動かし方、テストの置き場所、lint・型チェックがあればそのコマンド',
    '  - ## 気をつけること: 作業するときの決まりごと（コードの書き方・生成されるファイル・触ってはいけない場所など）。README や CLAUDE.md などに書いてあるものだけ',
    ...(at
      ? [`  - ## 設計の判断: 「なぜこうなっているか」は ${adrDirOf({ adrs, adrDir })}/ の ADR を見る、と書いてください。ADR があれば、構成や主なモジュールに関わる主なものを数件（ファイルの場所と一言）挙げてください（全部は並べない）`]
      : []),
    `- 全体で ${Math.round(MAX_PROMPT_CHARS / 2)} 文字くらいまでにまとめてください（エージェントに毎回渡すので、長すぎないように）`,
    '- ファイルは変えないでください。コマンドも動かさないでください（読むだけ）',
    '- 返事は地図の Markdown だけにしてください（前置き・あとがき・コードブロックで全体を囲むのはやめてください）',
  );
  return lines.join('\n');
}

function adrDirOf({ adrs, adrDir } = {}) {
  if (adrDir) return String(adrDir).replace(/\/+$/, '');
  const r = ((adrs || []).find((x) => x && x.rel) || {}).rel || '';
  return r.includes('/') ? r.slice(0, r.lastIndexOf('/')) : 'docs/adr';
}

// 返事から地図を取り出す（全体を囲むコードブロックや、見出しより前の前置きを除く）。地図らしくなければ空
function parseMap(text) {
  let t = String(text || '').replace(/\r\n/g, '\n').trim();
  const fenced = t.match(/^```(?:markdown|md)?\n([\s\S]*?)\n```$/i);
  if (fenced) t = fenced[1].trim();
  const i = t.search(/^#{1,2} \S/m);
  if (i < 0) return '';
  t = t.slice(i).trim();
  // 見出しが1つしかない・中身がほとんどないものは使わない
  if ((t.match(/^#{1,3} \S/gm) || []).length < 2 || t.length < 40) return '';
  if (t.length > MAX_MAP_CHARS) t = t.slice(0, MAX_MAP_CHARS).replace(/\n[^\n]*$/, '');
  return t;
}

// 見出しを1段下げる（コードブロックの中の「# コメント」は変えない）
function demoteHeadings(text) {
  let fence = false;
  return String(text)
    .split('\n')
    .map((l) => {
      if (/^\s*(```|~~~)/.test(l)) fence = !fence;
      return !fence && /^#{1,5} /.test(l) ? `#${l}` : l;
    })
    .join('\n');
}

// 最初の指示に添える（地図が空なら何もしない）
function withMap(prompt, map) {
  let body = String(map || '').trim();
  if (!body) return prompt;
  if (body.length > MAX_PROMPT_CHARS) body = `${body.slice(0, MAX_PROMPT_CHARS).replace(/\n[^\n]*$/, '')}\n（後ろは省略。続きは ${MAP_REL} を読んでください）`;
  // 地図の見出しは1段下げる（添えた見出しの下に入れる）
  body = demoteHeadings(body);
  return [
    `## このリポジトリの地図（${MAP_REL}）`,
    'このリポジトリの構成・主なモジュール・動かし方・テストのやり方です。作業の前提として使ってください（今のコードと食い違うところは、コードのほうを正としてください）。',
    '',
    body,
    '',
    '---',
    '',
    prompt,
  ].join('\n');
}

module.exports = {
  MAP_REL,
  MAX_MAP_CHARS,
  MAX_PROMPT_CHARS,
  mapFilePath,
  readMap,
  mapUpdatedAt,
  writeMap,
  collectFacts,
  factsText,
  adrText,
  buildMapPrompt,
  parseMap,
  withMap,
};
