// タスクの振り返り: 指示 → 主な操作 → 画面の変化（なければ変更の要約）→ マージ を、GIF とスライドにまとめる
//
// - カードの詳細の「振り返り」ボタンから作る（自動では作らない）
// - コマ（frame）を作るのはこのファイルの純粋な関数。描く（HTML → PNG）・画像を読むのは Electron の部品なので、main.js から渡す
//     render(files: string[], { width, height }) → PNG Buffer[]（HTML のファイルを画面に出さないウィンドウで開いて撮る）
//     toBitmap(png, { width, height }) → { width, height, data: Buffer (BGRA) }（その大きさに縮める）
// - できたもの（アプリのデータフォルダ / recap / cards / <id>）:
//     recap.gif（GIF）・recap.html（スライド。画像を中に入れた1つのファイル）・slides/slide-01.png …（1コマずつの PNG）
// - 「費用を隠す」「指示の本文を隠す」で、SNS などに出すときに見せたくないところを外せる
// - 画面の変化は「変更の前と後の画面を並べて比べる」（src/visual-compare.js）で撮った画像を使う。撮っていないタスクでは、
//   そのコマを飛ばして、変更の要約（ファイル・行数）のコマにする
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { tr } = require('../renderer/i18n');
const DiffParse = require('../renderer/diff-parse');
const providers = require('./providers');
const { digestTitle } = require('./digest');

const SLIDE_W = 1200;
const SLIDE_H = 675;
const GIF_W = 960;
const GIF_H = 540;
const FRAME_DELAY_CS = 250; // 1コマの長さ（1/100 秒）
const LAST_DELAY_CS = 400; // 最後のコマは少し長く見せる
const MAX_SCREENS = 3;
const MAX_TODOS = 8;
const MAX_TOOLS = 6;
const MAX_FILES = 8;
const PROMPT_CHARS = 360;
const MAX_LIST = 8;

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

function clip(s, n) {
  const t = String(s || '').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// 指示の本文: アプリが足した印（[[...]]）や長い空行を除いて、はじめのところだけ
function promptExcerpt(text) {
  const t = String(text || '')
    .replace(/\[\[[A-Z_]+(?::[^\]]*)?\]\]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return clip(t, PROMPT_CHARS);
}

// 使ったツールを数える（ログの kind: 'tool' の1語目）。多い順
function toolCounts(logs) {
  const m = new Map();
  for (const l of logs || []) {
    if (!l || l.kind !== 'tool') continue;
    const name = String(l.text || '').trim().split(/\s+/)[0].slice(0, 40);
    if (name) m.set(name, (m.get(name) || 0) + 1);
  }
  return [...m.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}

// unified diff → [{ path, add, del, binary }]（多く変えた順）
function diffFiles(diffText) {
  if (!diffText) return [];
  let files = [];
  try {
    files = DiffParse.parseDiff(String(diffText));
  } catch {
    return [];
  }
  return files.map((f) => ({ path: f.path || f.newPath || f.oldPath || '', add: f.add || 0, del: f.del || 0, binary: !!f.binary })).sort((a, b) => b.add + b.del - (a.add + a.del));
}

function durationText(ms) {
  if (!(ms > 0)) return '';
  const min = Math.round(ms / 60000);
  if (min < 1) return tr('1分未満');
  if (min < 60) return tr('{n}分', { n: min });
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? tr('{h}時間{m}分', { h, m }) : tr('{h}時間', { h });
}

function prNumber(url) {
  const m = String(url || '').match(/\/(?:pull|merge_requests)\/(\d+)/);
  return m ? `#${m[1]}` : '';
}

/**
 * カードからコマを作る（純粋な関数）
 * @param {object} c カード
 * @param {{ logs?: object[], files?: object[], screens?: Array<{ path: string, ratio?: number, changed?: boolean, base: string, task: string }>, hideCost?: boolean, hidePrompt?: boolean, now?: number }} o
 * @returns {Array<{ kind: string, label: string, title: string, [k: string]: any }>}
 */
function buildFrames(c, o = {}) {
  const now = o.now || Date.now();
  const frames = [];
  const repo = c.repoPath ? path.basename(String(c.repoPath).replace(/[\\/]+$/, '')) : '';
  const agent = providers.agentLabel ? providers.agentLabel(c.agent || 'claude') : String(c.agent || '');
  const started = c.startedAt || c.createdAt || null;

  // 1. 指示
  frames.push({
    kind: 'prompt',
    label: tr('指示'),
    title: clip(c.title || tr('（タイトルなし）'), 90),
    body: o.hidePrompt ? '' : promptExcerpt(c.prompt),
    meta: [repo, c.branch || '', agent].filter(Boolean),
  });

  // 2. 主な操作: エージェントの TODO。なければ、使ったツールの回数
  const todos = c.todos && Array.isArray(c.todos.items) ? c.todos.items.filter((t) => t && t.text) : [];
  const tools = toolCounts(o.logs);
  const toolTotal = tools.reduce((s, t) => s + t.n, 0);
  if (todos.length) {
    frames.push({
      kind: 'todos',
      label: tr('主な操作'),
      title: tr('TODO {done} / {n} 完了', { done: todos.filter((t) => t.status === 'completed').length, n: todos.length }),
      items: todos.slice(0, MAX_TODOS).map((t) => ({ text: clip(t.text, 80), done: t.status === 'completed', active: t.status === 'in_progress' })),
      more: Math.max(0, todos.length - MAX_TODOS),
      tools: tools.slice(0, MAX_TOOLS),
    });
  } else if (tools.length) {
    frames.push({
      kind: 'tools',
      label: tr('主な操作'),
      title: tr('ツールを {n} 回使いました', { n: toolTotal }),
      tools: tools.slice(0, MAX_TOOLS),
    });
  }

  // 3. 画面の変化（前と後）。撮っていなければ、変更の要約
  const files = o.files || [];
  const add = files.reduce((s, f) => s + f.add, 0);
  const del = files.reduce((s, f) => s + f.del, 0);
  const screens = (o.screens || []).filter((s) => s && s.base && s.task).slice(0, MAX_SCREENS);
  if (screens.length) {
    for (const s of screens) {
      frames.push({
        kind: 'screen',
        label: tr('画面の変化'),
        title: s.path || '/',
        note: s.changed === false ? tr('見た目の違いはありません') : typeof s.ratio === 'number' ? tr('画面の {ratio} が変わりました', { ratio: ratioText(s.ratio) }) : '',
        base: s.base,
        task: s.task,
      });
    }
  } else if (files.length) {
    frames.push({
      kind: 'diff',
      label: tr('変更の要約'),
      title: tr('{n} ファイルを変更', { n: files.length }),
      add,
      del,
      files: files.slice(0, MAX_FILES).map((f) => ({ path: clip(f.path, 70), add: f.add, del: f.del, binary: f.binary })),
      more: Math.max(0, files.length - MAX_FILES),
    });
  }

  // 4. マージ（または PR・今の状態）
  const merged = (c.mergedInto || []).length > 0 || !!c.mergedAt || c.prState === 'MERGED';
  const end = c.mergedAt || c.prMergedAt || c.completedAt || now;
  const rows = [];
  if ((c.mergedInto || []).length) rows.push({ k: tr('マージ先'), v: c.mergedInto.join(', ') });
  if (c.prUrl) rows.push({ k: 'PR', v: `${prNumber(c.prUrl) || c.prUrl}${c.prState === 'MERGED' ? tr('（マージ済み）') : ''}` });
  if (!merged && !c.prUrl) rows.push({ k: tr('状態'), v: statusText(c.status) });
  if (started) rows.push({ k: tr('かかった時間'), v: durationText(end - started) });
  if (files.length) rows.push({ k: tr('変更'), v: tr('{n} ファイル · +{add} −{del}', { n: files.length, add, del }) });
  const rep = c.testReport || {};
  const tests = ['script', 'ci'].map((k) => rep[k]).filter((r) => r && (r.passed || r.failed));
  if (tests.length) {
    const passed = tests.reduce((s, r) => s + (r.passed || 0), 0);
    const failed = tests.reduce((s, r) => s + (r.failed || 0), 0);
    rows.push({ k: tr('テスト'), v: failed ? tr('{p} 件通過 · {f} 件失敗', { p: passed, f: failed }) : tr('{p} 件すべて通過', { p: passed }) });
  }
  if (!o.hideCost && c.costUsd) rows.push({ k: tr('コスト'), v: `$${Number(c.costUsd).toFixed(2)}` });
  frames.push({
    kind: 'result',
    label: merged ? tr('マージ') : c.prUrl ? 'PR' : tr('結果'),
    title: merged ? tr('マージしました') : c.prUrl ? tr('PR を作りました') : tr('レビュー待ちです'),
    rows,
    merged,
  });
  return frames;
}

/**
 * 日・週のまとめからコマを作る（純粋な関数）: 数のまとめ → マージしたもの → レビュー待ち → 止まっているもの（空の項目は飛ばす）
 * @param {ReturnType<import('./digest').buildDigest>} d
 * @param {{ hideCost?: boolean }} o
 */
function buildDigestFrames(d, o = {}) {
  const label = d.period === 'week' ? tr('週のまとめ') : tr('日のまとめ');
  const stats = [
    { k: tr('マージしたもの'), n: d.merged.length, tone: 'ok' },
    { k: tr('レビュー待ち'), n: d.review.length, tone: '' },
    { k: tr('止まっているもの'), n: d.stopped.length, tone: d.stopped.length ? 'bad' : '' },
  ];
  const frames = [{ kind: 'stats', label, title: d.target, note: digestRange(d), stats, cost: o.hideCost ? '' : `$${(Math.round((d.usd || 0) * 100) / 100).toFixed(2)}` }];
  const list = (heading, items, tone) => {
    if (!items.length) return;
    frames.push({
      kind: 'list',
      label,
      title: tr('{heading}（{n}件）', { heading, n: items.length }),
      tone,
      items: items.slice(0, MAX_LIST).map((x) => ({ text: clip(x.title, 70), repo: d.multiRepo ? x.repo : '', reason: x.reason || '', pr: prNumber(x.url) })),
      more: Math.max(0, items.length - MAX_LIST),
    });
  };
  list(tr('マージしたもの'), d.merged, 'ok');
  list(tr('レビュー待ち'), d.review, '');
  list(tr('止まっているもの'), d.stopped, 'bad');
  return frames;
}

function digestRange(d) {
  const t = digestTitle(d);
  const m = t.match(/[（(]([^（）()]*)[）)]\s*$/);
  return m ? m[1] : t;
}

function ratioText(r) {
  if (!(r > 0)) return '0%';
  if (r < 0.0001) return '<0.01%';
  const p = r * 100;
  return `${p >= 10 ? Math.round(p) : Math.round(p * 10) / 10}%`;
}

function statusText(s) {
  return { review: tr('レビュー待ち'), done: tr('完了'), failed: tr('エラー'), running: tr('作業中'), queued: tr('作業中'), todo: tr('未着手') }[s] || String(s || '');
}

const FONT = `-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Meiryo", "Noto Sans CJK JP", "Noto Sans JP", "Segoe UI", sans-serif`;
const MONO = `ui-monospace, "SF Mono", Menlo, Consolas, "Noto Sans Mono CJK JP", monospace`;

const CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${SLIDE_W}px;height:${SLIDE_H}px;overflow:hidden}
body{font-family:${FONT};background:#0f172a;color:#e2e8f0;-webkit-font-smoothing:antialiased}
.s{position:relative;width:100%;height:100%;padding:44px 56px 40px;display:flex;flex-direction:column}
.top{display:flex;align-items:center;gap:14px;margin-bottom:18px}
.lbl{background:#6366f1;color:#fff;font-weight:700;font-size:20px;padding:6px 16px;border-radius:999px}
.lbl.k-result.m{background:#16a34a}
.step{color:#94a3b8;font-size:18px;font-weight:600}
.dots{margin-left:auto;display:flex;gap:8px}
.dots i{width:12px;height:12px;border-radius:50%;background:#334155;display:block}
.dots i.on{background:#a5b4fc}
h1{font-size:40px;line-height:1.3;font-weight:800;color:#f8fafc;margin-bottom:18px;word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.body{flex:1;min-height:0;overflow:hidden}
.prompt{font-size:24px;line-height:1.6;color:#cbd5e1;white-space:pre-wrap;word-break:break-word;border-left:5px solid #6366f1;padding:6px 0 6px 20px;max-height:100%;overflow:hidden}
.meta{display:flex;gap:10px;flex-wrap:wrap;margin-top:auto;padding-top:16px}
.meta span{font-size:18px;color:#cbd5e1;background:#1e293b;border:1px solid #334155;border-radius:8px;padding:5px 12px;font-family:${MONO}}
ul{list-style:none}
.todo li{font-size:24px;line-height:1.35;padding:7px 0;display:flex;gap:14px;align-items:flex-start;color:#e2e8f0}
.todo li b{flex:none;width:30px;height:30px;border-radius:8px;border:2px solid #475569;display:inline-flex;align-items:center;justify-content:center;font-size:20px;margin-top:1px}
.todo li.d b{background:#16a34a;border-color:#16a34a;color:#fff}
.todo li.a b{border-color:#a5b4fc;color:#a5b4fc}
.todo li.d span{color:#94a3b8}
.more{color:#94a3b8;font-size:20px;padding-top:6px}
.tools{display:flex;gap:10px;flex-wrap:wrap;margin-top:auto;padding-top:14px}
.tools span{font-size:20px;background:#1e293b;border:1px solid #334155;border-radius:8px;padding:6px 14px;font-family:${MONO}}
.tools span em{font-style:normal;color:#a5b4fc;margin-left:8px}
.big .tools span{font-size:28px;padding:12px 22px}
.pair{display:flex;gap:24px;height:100%}
.pair figure{flex:1;min-width:0;display:flex;flex-direction:column}
.pair figcaption{font-size:20px;font-weight:700;margin-bottom:8px;color:#cbd5e1}
.pair figure.after figcaption{color:#86efac}
.pair .img{flex:1;min-height:0;border-radius:10px;overflow:hidden;border:2px solid #334155;background:#fff}
.pair figure.after .img{border-color:#22c55e}
.pair img{width:100%;height:100%;object-fit:cover;object-position:top left;display:block}
.note{font-size:20px;color:#94a3b8;margin:-8px 0 12px}
.sum{font-size:30px;font-weight:700;margin-bottom:14px}
.sum .a{color:#4ade80}.sum .r{color:#f87171}
.files li{display:flex;align-items:center;gap:14px;font-size:21px;padding:5px 0;font-family:${MONO}}
.files li .p{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#e2e8f0}
.files li .n{flex:none;width:150px;text-align:right}
.files .a{color:#4ade80}.files .r{color:#f87171}
.bar{flex:none;width:120px;height:12px;border-radius:6px;background:#1e293b;overflow:hidden;display:flex}
.bar i{display:block;height:100%}
.bar i.a{background:#22c55e}.bar i.r{background:#ef4444}
.rows{display:grid;grid-template-columns:auto 1fr;gap:14px 28px;font-size:28px;align-items:baseline}
.rows dt{color:#94a3b8;font-size:22px}
.rows dd{color:#f8fafc;font-weight:600;word-break:break-word}
.check{font-size:120px;line-height:1;color:#4ade80;position:absolute;right:64px;bottom:56px;opacity:.9}
.tiles{display:flex;gap:24px;margin-top:10px}
.tile{flex:1;background:#1e293b;border:1px solid #334155;border-radius:14px;padding:26px 24px;display:flex;flex-direction:column;gap:8px}
.tile b{font-size:72px;line-height:1;font-weight:800;color:#f8fafc}
.tile span{font-size:22px;color:#94a3b8}
.tile.ok b{color:#4ade80}.tile.bad b{color:#f87171}
.cost{margin-top:28px;font-size:24px;color:#94a3b8;display:flex;align-items:baseline;gap:16px}
.cost b{font-size:40px;color:#f8fafc}
.dl li{display:flex;align-items:center;gap:12px;font-size:24px;padding:7px 0;min-width:0}
.dl li i{flex:none;width:12px;height:12px;border-radius:50%;background:#a5b4fc}
.dl li.ok i{background:#22c55e}.dl li.bad i{background:#ef4444}
.dl li span{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#e2e8f0}
.dl li em{flex:none;font-style:normal;font-size:18px;color:#cbd5e1;background:#1e293b;border:1px solid #334155;border-radius:6px;padding:2px 8px;font-family:${MONO}}
.dl li small{flex:none;font-size:18px;color:#94a3b8;border:1px solid #334155;border-radius:999px;padding:2px 10px}
.brand{position:absolute;right:56px;bottom:18px;font-size:15px;color:#64748b;letter-spacing:.04em}
`;

// コマ1つの HTML（JS は使わない）
function slideHtml(f, i, n) {
  const dots = Array.from({ length: n }, (_, k) => `<i class="${k <= i ? 'on' : ''}"></i>`).join('');
  let body = '';
  if (f.kind === 'prompt') {
    body = `${f.body ? `<div class="prompt">${esc(f.body)}</div>` : ''}`;
    body = `<div class="body">${body}</div>${f.meta.length ? `<div class="meta">${f.meta.map((m) => `<span>${esc(m)}</span>`).join('')}</div>` : ''}`;
  } else if (f.kind === 'todos') {
    const lis = f.items.map((t) => `<li class="${t.done ? 'd' : t.active ? 'a' : ''}"><b>${t.done ? '✓' : t.active ? '…' : ''}</b><span>${esc(t.text)}</span></li>`).join('');
    body = `<div class="body"><ul class="todo">${lis}</ul>${f.more ? `<div class="more">${esc(tr('ほか {n} 件', { n: f.more }))}</div>` : ''}</div>${toolsHtml(f.tools)}`;
  } else if (f.kind === 'tools') {
    body = `<div class="body big">${toolsHtml(f.tools)}</div>`;
  } else if (f.kind === 'screen') {
    body = `${f.note ? `<div class="note">${esc(f.note)}</div>` : ''}<div class="body"><div class="pair">
      <figure><figcaption>${esc(tr('前'))}</figcaption><div class="img"><img src="${esc(f.baseUrl || '')}" /></div></figure>
      <figure class="after"><figcaption>${esc(tr('後'))}</figcaption><div class="img"><img src="${esc(f.taskUrl || '')}" /></div></figure>
    </div></div>`;
  } else if (f.kind === 'diff') {
    const max = Math.max(1, ...f.files.map((x) => x.add + x.del));
    const lis = f.files
      .map((x) => {
        const w = Math.round(((x.add + x.del) / max) * 120);
        const wa = x.add + x.del ? Math.round((w * x.add) / (x.add + x.del)) : 0;
        return `<li><span class="p">${esc(x.path)}</span><span class="n">${x.binary ? esc(tr('バイナリ')) : `<span class="a">+${x.add}</span> <span class="r">−${x.del}</span>`}</span><span class="bar"><i class="a" style="width:${wa}px"></i><i class="r" style="width:${w - wa}px"></i></span></li>`;
      })
      .join('');
    body = `<div class="sum"><span class="a">+${f.add}</span> <span class="r">−${f.del}</span></div><div class="body"><ul class="files">${lis}</ul>${f.more ? `<div class="more">${esc(tr('ほか {n} ファイル', { n: f.more }))}</div>` : ''}</div>`;
  } else if (f.kind === 'stats') {
    const tiles = f.stats.map((x) => `<div class="tile ${x.tone}"><b>${x.n}</b><span>${esc(x.k)}</span></div>`).join('');
    body = `${f.note ? `<div class="note">${esc(f.note)}</div>` : ''}<div class="body"><div class="tiles">${tiles}</div>${f.cost ? `<div class="cost">${esc(tr('使った金額'))}<b>${esc(f.cost)}</b></div>` : ''}</div>`;
  } else if (f.kind === 'list') {
    const lis = f.items
      .map((x) => `<li class="${f.tone}"><i></i>${x.repo ? `<em>${esc(x.repo)}</em>` : ''}<span>${esc(x.text)}</span>${x.reason ? `<small>${esc(x.reason)}</small>` : ''}${x.pr ? `<small>${esc(x.pr)}</small>` : ''}</li>`)
      .join('');
    body = `<div class="body"><ul class="dl">${lis}</ul>${f.more ? `<div class="more">${esc(tr('ほか {n} 件', { n: f.more }))}</div>` : ''}</div>`;
  } else if (f.kind === 'result') {
    body = `<div class="body"><dl class="rows">${f.rows.map((r) => `<dt>${esc(r.k)}</dt><dd>${esc(r.v)}</dd>`).join('')}</dl></div>${f.merged ? '<div class="check">✓</div>' : ''}`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file: data:; style-src 'unsafe-inline'"><style>${CSS}</style></head><body><div class="s">
  <div class="top"><span class="lbl k-${f.kind}${f.merged ? ' m' : ''}">${esc(f.label)}</span><span class="step">${i + 1} / ${n}</span><span class="dots">${dots}</span></div>
  <h1>${esc(f.title)}</h1>
  ${body}
  <div class="brand">Worktree Kanban</div>
</div></body></html>`;
}

function toolsHtml(tools) {
  if (!tools || !tools.length) return '';
  return `<div class="tools">${tools.map((t) => `<span>${esc(t.name)}<em>×${t.n}</em></span>`).join('')}</div>`;
}

// スライド（1つの HTML。撮った PNG を中に入れる。← → とクリックでめくる）
function deckHtml(title, pngs) {
  const imgs = pngs.map((p, i) => `<img class="sl${i ? '' : ' on'}" src="data:image/png;base64,${p.toString('base64')}" alt="${i + 1}" />`).join('\n');
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
html,body{margin:0;height:100%;background:#020617;color:#cbd5e1;font-family:${FONT}}
.wrap{position:fixed;inset:0 0 44px 0;display:flex;align-items:center;justify-content:center}
.sl{display:none;max-width:100%;max-height:100%;box-shadow:0 10px 40px rgba(0,0,0,.5)}
.sl.on{display:block}
.bar{position:fixed;left:0;right:0;bottom:0;height:44px;display:flex;align-items:center;justify-content:center;gap:16px;font-size:15px}
button{background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:6px;padding:6px 14px;font-size:15px;cursor:pointer}
@media print{.bar{display:none}.wrap{position:static;display:block}.sl{display:block;page-break-after:always;box-shadow:none;width:100%}}
</style></head><body>
<div class="wrap">
${imgs}
</div>
<div class="bar"><button id="p" type="button">←</button><span id="n">1 / ${pngs.length}</span><button id="x" type="button">→</button></div>
<script>
(function(){var s=document.querySelectorAll('.sl'),i=0;function go(k){s[i].classList.remove('on');i=(k+s.length)%s.length;s[i].classList.add('on');document.getElementById('n').textContent=(i+1)+' / '+s.length;}
document.getElementById('p').onclick=function(){go(i-1)};document.getElementById('x').onclick=function(){go(i+1)};
document.querySelector('.wrap').onclick=function(){go(i+1)};
document.addEventListener('keydown',function(e){if(e.key==='ArrowRight'||e.key===' '||e.key==='PageDown')go(i+1);if(e.key==='ArrowLeft'||e.key==='PageUp')go(i-1);});})();
</script>
</body></html>`;
}

// ---------- GIF ----------

// 色を 256 色に減らす（各色 5bit のヒストグラムをメディアンカットで分ける）
function quantize(bgra, pixels) {
  const counts = new Uint32Array(32768);
  const sums = new Float64Array(32768 * 3);
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    const b = bgra[o];
    const g = bgra[o + 1];
    const r = bgra[o + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    counts[key]++;
    sums[key * 3] += r;
    sums[key * 3 + 1] += g;
    sums[key * 3 + 2] += b;
  }
  const bins = [];
  for (let k = 0; k < 32768; k++) if (counts[k]) bins.push({ k, n: counts[k], r: sums[k * 3] / counts[k], g: sums[k * 3 + 1] / counts[k], b: sums[k * 3 + 2] / counts[k] });
  let boxes = [bins];
  while (boxes.length < 256) {
    // いちばん色の幅が広い箱を、その色の向きで、画素の数が半分になるところで分ける
    let best = -1;
    let bestRange = 0;
    let bestCh = 'r';
    boxes.forEach((box, bi) => {
      if (box.length < 2) return;
      for (const ch of ['r', 'g', 'b']) {
        let lo = 255;
        let hi = 0;
        for (const x of box) {
          if (x[ch] < lo) lo = x[ch];
          if (x[ch] > hi) hi = x[ch];
        }
        if (hi - lo > bestRange) {
          bestRange = hi - lo;
          best = bi;
          bestCh = ch;
        }
      }
    });
    if (best < 0) break;
    const box = boxes[best].sort((a, b) => a[bestCh] - b[bestCh]);
    const total = box.reduce((s, x) => s + x.n, 0);
    let acc = 0;
    let cut = 1;
    for (; cut < box.length - 1; cut++) {
      acc += box[cut - 1].n;
      if (acc >= total / 2) break;
    }
    boxes.splice(best, 1, box.slice(0, cut), box.slice(cut));
  }
  const palette = Buffer.alloc(256 * 3);
  const keyToIdx = new Int16Array(32768).fill(-1);
  const pal = [];
  boxes.forEach((box, i) => {
    let n = 0;
    let r = 0;
    let g = 0;
    let b = 0;
    for (const x of box) {
      n += x.n;
      r += x.r * x.n;
      g += x.g * x.n;
      b += x.b * x.n;
      keyToIdx[x.k] = i;
    }
    const c = n ? [Math.round(r / n), Math.round(g / n), Math.round(b / n)] : [0, 0, 0];
    pal.push(c);
    palette.set(c, i * 3);
  });
  const idx = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    idx[i] = keyToIdx[((bgra[o + 2] >> 3) << 10) | ((bgra[o + 1] >> 3) << 5) | (bgra[o] >> 3)];
  }
  return { palette, indices: idx, colors: pal.length };
}

// LZW（GIF の圧縮）。符号の長さが変わるところは omggif と同じ
function lzw(indices, minCode = 8) {
  const out = [];
  let cur = 0;
  let bits = 0;
  const clear = 1 << minCode;
  const eoi = clear + 1;
  let size = minCode + 1;
  let next = eoi + 1;
  let dict = new Map();
  const emit = (code) => {
    cur |= code << bits;
    bits += size;
    while (bits >= 8) {
      out.push(cur & 0xff);
      cur >>>= 8;
      bits -= 8;
    }
  };
  emit(clear);
  if (!indices.length) {
    emit(eoi);
    if (bits > 0) out.push(cur & 0xff);
    return Buffer.from(out);
  }
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const hit = dict.get(key);
    if (hit !== undefined) {
      prefix = hit;
      continue;
    }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      next = eoi + 1;
      size = minCode + 1;
      dict = new Map();
    } else {
      if (next >= 1 << size) size++;
      dict.set(key, next++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits > 0) out.push(cur & 0xff);
  return Buffer.from(out);
}

function subBlocks(buf) {
  const parts = [];
  for (let i = 0; i < buf.length; i += 255) {
    const chunk = buf.subarray(i, i + 255);
    parts.push(Buffer.from([chunk.length]), chunk);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

/**
 * アニメーション GIF を作る（くり返し再生）
 * @param {Array<{ width: number, height: number, data: Buffer, delay?: number }>} frames data は BGRA。delay は 1/100 秒
 */
function encodeGif(frames) {
  if (!frames.length) throw new Error('no frames');
  const W = frames[0].width;
  const H = frames[0].height;
  const u16 = (n) => Buffer.from([n & 0xff, (n >> 8) & 0xff]);
  const parts = [Buffer.from('GIF89a', 'ascii'), u16(W), u16(H), Buffer.from([0x00, 0x00, 0x00])];
  // くり返し（NETSCAPE2.0、0 = ずっと）
  parts.push(Buffer.from([0x21, 0xff, 0x0b]), Buffer.from('NETSCAPE2.0', 'ascii'), Buffer.from([0x03, 0x01, 0x00, 0x00, 0x00]));
  for (const f of frames) {
    if (f.width !== W || f.height !== H) throw new Error('frame size mismatch');
    const { palette, indices } = quantize(f.data, W * H);
    const delay = Math.max(2, Math.min(65535, Math.round(f.delay || FRAME_DELAY_CS)));
    parts.push(Buffer.from([0x21, 0xf9, 0x04, 0x04]), u16(delay), Buffer.from([0x00, 0x00])); // 前のコマは残さず置き換える（disposal 1）
    parts.push(Buffer.from([0x2c]), u16(0), u16(0), u16(W), u16(H), Buffer.from([0x87]), palette); // ローカルの色表（256 色）
    parts.push(Buffer.from([8]), subBlocks(lzw(indices, 8)));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

// ---------- 作る ----------

class Recap {
  /**
   * @param {{ agents: any, store: any, dir: string, visualCompareDir?: string, render: Function, toBitmap: Function }} deps
   */
  constructor({ agents, store, dir, visualCompareDir, render, toBitmap }) {
    this.agents = agents;
    this.store = store;
    this.dir = dir;
    this.visualCompareDir = visualCompareDir || '';
    this.render = render;
    this.toBitmap = toBitmap;
    this.busy = new Set();
  }

  outDir(id) {
    return path.join(this.dir, 'cards', path.basename(String(id)));
  }

  // 画面の比較で撮った画像（前・後）のファイル
  screensOf(c) {
    const v = c.visualCompare;
    if (!this.visualCompareDir || !v || v.state !== 'done' || !Array.isArray(v.pages)) return [];
    const dir = path.join(this.visualCompareDir, 'cards', path.basename(String(c.id)));
    const out = [];
    for (const p of v.pages) {
      if (!p || !p.files) continue;
      const base = path.join(dir, path.basename(String(p.files.base || '')));
      const task = path.join(dir, path.basename(String(p.files.task || '')));
      if (p.files.base && p.files.task && fs.existsSync(base) && fs.existsSync(task)) out.push({ path: p.path, ratio: p.ratio, changed: p.changed, base, task });
    }
    // 違いの大きいページを先に
    return out.sort((a, b) => (b.ratio || 0) - (a.ratio || 0));
  }

  /**
   * 振り返りの GIF とスライドを作る
   * @param {string} id
   * @param {{ hideCost?: boolean, hidePrompt?: boolean }} opts
   */
  async generate(id, opts = {}) {
    const c = this.store.card(id);
    if (!c) throw new Error(tr('タスクが見つかりません'));
    if (this.busy.has(c.id)) throw new Error(tr('振り返りを作っているところです'));
    this.busy.add(c.id);
    try {
      const diff = await Promise.resolve(this.agents.diff(c.id)).catch(() => '');
      const frames = buildFrames(c, {
        logs: c.logs || [],
        files: diffFiles(diff),
        screens: this.screensOf(c),
        hideCost: !!opts.hideCost,
        hidePrompt: !!opts.hidePrompt,
      });
      await this.write(this.outDir(c.id), frames, c.title || 'recap');
      return this.result(c.id);
    } finally {
      this.busy.delete(c.id);
    }
  }

  // コマを描いて、GIF・スライドの HTML・PNG を out に書く
  async write(out, frames, title) {
    const work = path.join(out, 'work');
    const slidesDir = path.join(out, 'slides');
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
    try {
      const htmlFiles = frames.map((f, i) => {
        if (f.kind === 'screen') {
          f.baseUrl = pathToFileURL(f.base).href;
          f.taskUrl = pathToFileURL(f.task).href;
        }
        const file = path.join(work, `slide-${String(i + 1).padStart(2, '0')}.html`);
        fs.writeFileSync(file, slideHtml(f, i, frames.length));
        return file;
      });
      const pngs = await this.render(htmlFiles, { width: SLIDE_W, height: SLIDE_H });
      if (!pngs || pngs.length !== frames.length) throw new Error(tr('スライドを描けませんでした'));
      const gif = encodeGif(
        pngs.map((png, i) => ({ ...this.toBitmap(png, { width: GIF_W, height: GIF_H }), delay: i === pngs.length - 1 ? LAST_DELAY_CS : frames[i].kind === 'screen' ? 300 : FRAME_DELAY_CS })),
      );
      fs.rmSync(slidesDir, { recursive: true, force: true });
      fs.mkdirSync(slidesDir, { recursive: true });
      pngs.forEach((png, i) => fs.writeFileSync(path.join(slidesDir, `slide-${String(i + 1).padStart(2, '0')}.png`), png));
      fs.writeFileSync(path.join(out, 'recap.gif'), gif);
      fs.writeFileSync(path.join(out, 'recap.html'), deckHtml(title, pngs));
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  // 日・週のまとめ（src/digest.js の buildDigest の結果）を GIF・スライドにする
  digestDir(period, scope) {
    return path.join(this.dir, 'digest', `${period === 'week' ? 'week' : 'day'}-${scope === 'all' ? 'all' : 'repo'}`);
  }

  async generateDigest(d, opts = {}) {
    if (this.busy.has('digest')) throw new Error(tr('振り返りを作っているところです'));
    this.busy.add('digest');
    try {
      const frames = buildDigestFrames(d, { hideCost: !!opts.hideCost });
      const out = this.digestDir(d.period, d.scope);
      await this.write(out, frames, digestTitle(d));
      return { ...this.resultAt(out), title: digestTitle(d) };
    } finally {
      this.busy.delete('digest');
    }
  }

  digestResult(period, scope) {
    return this.resultAt(this.digestDir(period, scope));
  }

  // 作ったもの（なければ null）。GIF は画面に見せるため data URL にする
  result(id) {
    return this.resultAt(this.outDir(id));
  }

  resultAt(out) {
    const gif = path.join(out, 'recap.gif');
    if (!fs.existsSync(gif)) return null;
    const slidesDir = path.join(out, 'slides');
    const slides = fs.existsSync(slidesDir) ? fs.readdirSync(slidesDir).filter((f) => f.endsWith('.png')).sort().map((f) => path.join(slidesDir, f)) : [];
    const buf = fs.readFileSync(gif);
    return { gif, html: path.join(out, 'recap.html'), slides, size: buf.length, at: fs.statSync(gif).mtimeMs, gifUrl: `data:image/gif;base64,${buf.toString('base64')}` };
  }

  forget(id) {
    fs.rmSync(this.outDir(id), { recursive: true, force: true });
  }

  // 消したタスクの振り返りを片付ける
  prune() {
    let ids = [];
    try {
      ids = fs.readdirSync(path.join(this.dir, 'cards'));
    } catch {
      return;
    }
    for (const id of ids) {
      if (this.store.card(id) || this.busy.has(id)) continue;
      try {
        this.forget(id);
      } catch {
        /* 消せなくても次で消す */
      }
    }
  }
}

function fileName(title, ext) {
  const base = String(title || 'recap').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || 'recap';
  return `${base}-recap.${ext}`;
}

module.exports = { Recap, buildFrames, buildDigestFrames, slideHtml, deckHtml, encodeGif, quantize, lzw, diffFiles, toolCounts, promptExcerpt, durationText, fileName, SLIDE_W, SLIDE_H, GIF_W, GIF_H };
