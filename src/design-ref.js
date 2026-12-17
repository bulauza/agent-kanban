// デザインのファイル（指示に付けた画像・Figma のリンク）から作り、できた画面と比べる
//
// - 指示に Figma のリンクや、デザインの画像（ファイル名か指示に「デザイン」「モック」などがあるもの）を付けると、
//   エージェントへの最初の指示に「このデザインに合わせて作る」説明を添える（designNote）
// - 画面の比較（src/visual-compare.js）では、デザインと、タスクの開発サーバーで撮った「できた画面」を並べ、
//   違うところに色を付ける。比べるページ・比べるかどうかは、詳細の「画面」タブで決められる（c.designSettings）
// - 完了の条件のチェックリスト（src/done-checklist.js）の「デザインと一致」の項目に、比べた結果を入れる
//
// ここは純粋な関数と、Figma の画像を取る関数だけ（fetch は差し替えられる）
const path = require('path');
const { tr } = require('../renderer/i18n');

const MAX_DESIGNS = 10;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
// 画像がデザインだと判断する言葉（指示かファイル名に入っていれば）
const DESIGN_WORDS = /デザイン|design|figma|モック|mock|カンプ|ワイヤー|wireframe|ui\s*案|画面案/i;
const FIGMA_RE = /https?:\/\/(?:www\.)?figma\.com\/(?:file|design|proto|board)\/([A-Za-z0-9]{10,64})[^\s<>"'）)\]]*/g;
// 完了の条件のチェックリストに入れてもらう項目の名前
const CHECKLIST_ITEM = 'デザインと一致';
const DEFAULT_MAX_PERCENT = 10; // これ以下の違いなら「デザインと一致」を満たしたことにする（プロジェクトの設定で変えられる）
const MAX_WIDTH = 1920; // これより広い画像は、2倍（Retina）で書き出したものとみなして半分の幅で撮る
const MIN_WIDTH = 320;

/**
 * 文章から Figma のリンクを取り出す（同じリンクは1つに）
 * @returns {{ url: string, fileKey: string, nodeId: string }[]}
 */
function figmaLinks(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text || '').matchAll(FIGMA_RE)) {
    const url = m[0].replace(/[.,、。]+$/, '');
    let nodeId = '';
    try {
      nodeId = new URL(url).searchParams.get('node-id') || '';
    } catch {
      continue;
    }
    // リンクの node-id は「1-2」、API では「1:2」
    nodeId = nodeId.replace(/-/g, ':');
    if (!/^[0-9A-Za-z:;]*$/.test(nodeId)) nodeId = '';
    const key = `${m[1]}#${nodeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url, fileKey: m[1], nodeId });
  }
  return out;
}

// 比べるページのパスを整える（/ で始まるパス。だめなら ''）
function cleanPage(s) {
  let p = String(s || '').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) {
    try {
      const u = new URL(p);
      p = u.pathname + u.search + u.hash;
    } catch {
      return '';
    }
  }
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 500 || /[\s<>"]/.test(p)) return '';
  return p;
}

/**
 * カードのデザインの一覧（添付の画像と、指示の Figma のリンク）
 * @param {object} c カード（prompt・attachments・designSettings）
 * @param {string[]} [pages] 画面の比較で撮るページ（比べるページの既定に、最初のものを使う）
 * @returns {{ key: string, kind: 'image'|'figma', name: string, path?: string, url?: string, fileKey?: string, nodeId?: string, use: boolean, auto: boolean, page: string }[]}
 */
function designsOf(c, pages) {
  if (!c) return [];
  const prompt = String(c.prompt || '');
  const figma = figmaLinks(prompt);
  const wordy = DESIGN_WORDS.test(prompt) || figma.length > 0;
  const set = (c.designSettings && typeof c.designSettings === 'object' && c.designSettings) || {};
  const firstPage = (pages && pages[0]) || '/';
  const out = [];
  for (const a of c.attachments || []) {
    if (!a || !IMAGE_TYPES.has(a.mediaType) || !a.path) continue;
    const key = `image:${a.name}`;
    out.push({ key, kind: 'image', name: a.name, path: a.path, auto: wordy || DESIGN_WORDS.test(a.name) });
  }
  for (const f of figma) {
    const key = `figma:${f.fileKey}#${f.nodeId}`;
    out.push({ key, kind: 'figma', name: f.nodeId ? `Figma ${f.nodeId}` : 'Figma', url: f.url, fileKey: f.fileKey, nodeId: f.nodeId, auto: true });
  }
  return out.slice(0, MAX_DESIGNS).map((d) => {
    const s = set[d.key] || {};
    return { ...d, use: typeof s.use === 'boolean' ? s.use : d.auto, page: cleanPage(s.page) || firstPage };
  });
}

// 画面から届いた「比べるか・比べるページ」を整えて、カードに入れる形にする（知らないデザインの分は捨てる）
function cleanDesignSettings(c, patch) {
  const keys = new Set(designsOf({ ...c, designSettings: {} }).map((d) => d.key));
  const out = { ...((c && c.designSettings) || {}) };
  for (const k of Object.keys(out)) if (!keys.has(k)) delete out[k];
  for (const [k, v] of Object.entries(patch || {})) {
    if (!keys.has(k) || !v || typeof v !== 'object') continue;
    const cur = { ...(out[k] || {}) };
    if ('use' in v) cur.use = !!v.use;
    if ('page' in v) {
      const p = cleanPage(v.page);
      if (p) cur.page = p;
      else delete cur.page;
    }
    out[k] = cur;
  }
  return out;
}

// 指示に添える説明（デザインが無ければ ''）
function designNote(designs, { toAgentPath = (p) => p, compare = false } = {}) {
  const list = (designs || []).filter((d) => d.use);
  if (!list.length) return '';
  const lines = ['## デザイン', 'この指示にはデザインが付いています。レイアウト・余白・色・文字の大きさや太さ・角の丸み・アイコンを、できるだけデザインに合わせて作ってください。デザインに無い部分は、まわりの見た目に合わせてください。'];
  for (const d of list) {
    if (d.kind === 'image') lines.push(`- 画像「${d.name}」: ${toAgentPath(d.path)}（ページ ${d.page}）`);
    else lines.push(`- Figma: ${d.url}（ページ ${d.page}）`);
  }
  if (list.some((d) => d.kind === 'figma')) {
    lines.push('', 'Figma のリンクは、Figma の MCP（get_design_context・get_screenshot など）が使えれば、それで読んでください。使えないときは、リンクから分かることで作り、読めなかったことを最後の返事に書いてください。');
    if (list.some((d) => d.kind === 'figma' && !d.nodeId)) lines.push('node-id の無い Figma のリンクは、どのフレームか分からないので、アプリでは比べられません。');
  }
  if (compare) lines.push('', `作業を終えてレビュー待ちになると、アプリがこのデザインと、できた画面（タスクの開発サーバーで撮ったもの）を並べて比べ、違うところに色を付けます。完了の条件のチェックリストには「${CHECKLIST_ITEM}」の項目を入れてください（結果はアプリが比べた違いの割合で付け直します）。`);
  return lines.join('\n');
}

function withDesignNote(prompt, designs, o) {
  const note = designNote(designs, o);
  return note ? `${prompt}\n\n${note}` : prompt;
}

// デザインの画像を撮る幅（とても広い画像は 2倍で書き出したものとみなす）
function captureWidth(w) {
  let n = Math.round(Number(w) || 0);
  if (!n) return 1280;
  if (n > MAX_WIDTH) n = Math.round(n / 2);
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, n));
}

// 「デザインと一致」の基準（%）。プロジェクトの設定の値を整える
function cleanMaxPercent(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_PERCENT;
  return Math.min(100, Math.round(n * 10) / 10);
}

/**
 * Figma のフレームを PNG で取る（REST API・個人のアクセストークン）
 * @param {{ fileKey: string, nodeId: string, token: string, fetch?: Function }} p
 * @returns {Promise<Buffer>}
 */
async function fetchFigmaPng({ fileKey, nodeId, token, fetch: f = globalThis.fetch }) {
  if (!nodeId) throw new Error(tr('Figma のリンクに node-id がありません（フレームを選んで「リンクをコピー」したものを貼ってください）'));
  if (!token) throw new Error(tr('Figma のアクセストークンを設定してください（設定の「スクリプト」）'));
  const api = `https://api.figma.com/v1/images/${encodeURIComponent(fileKey)}?ids=${encodeURIComponent(nodeId)}&format=png&scale=1`;
  const r = await f(api, { headers: { 'X-Figma-Token': token } });
  let j = null;
  try {
    j = await r.json();
  } catch {
    j = null;
  }
  if (!r.ok || !j || j.err) throw new Error(tr('Figma から画像を取れませんでした（{reason}）', { reason: (j && (j.err || j.message)) || r.status }));
  const url = j.images && (j.images[nodeId] || Object.values(j.images)[0]);
  if (!url) throw new Error(tr('Figma から画像を取れませんでした（{reason}）', { reason: 'no image' }));
  const img = await f(url);
  if (!img.ok) throw new Error(tr('Figma から画像を取れませんでした（{reason}）', { reason: img.status }));
  return Buffer.from(await img.arrayBuffer());
}

function pct(ratio) {
  const p = (ratio || 0) * 100;
  return `${p < 10 ? p.toFixed(1).replace(/\.0$/, '') : Math.round(p)}%`;
}

/**
 * 比べた結果から、チェックリストの「デザインと一致」の項目を作る
 * @param {{ name: string, page: string, ratio?: number, error?: string }[]} results
 * @param {number} maxPercent
 */
function checklistItem(results, maxPercent = DEFAULT_MAX_PERCENT) {
  const list = results || [];
  if (!list.length) return null;
  const ok = list.every((r) => !r.error && (r.ratio || 0) * 100 <= maxPercent);
  const ev = list.map((r) => (r.error ? tr('{name}（{page}）: 比べられませんでした', { name: r.name, page: r.page }) : tr('{name}（{page}）: 違い {ratio}', { name: r.name, page: r.page, ratio: pct(r.ratio) })));
  return { text: CHECKLIST_ITEM, status: ok ? 'met' : 'unverified', evidence: `${tr('画面の比較（基準 {max}% 以下）', { max: maxPercent })}: ${ev.join(' / ')}`.slice(0, 600) };
}

// チェックリストの「デザインと一致」の項目を、比べた結果で置きかえる（無ければ足す）
function withChecklistItem(cl, item, now = Date.now()) {
  if (!item) return cl || null;
  const items = ((cl && cl.items) || []).slice();
  const i = items.findIndex((x) => x && typeof x.text === 'string' && x.text.includes(CHECKLIST_ITEM));
  if (i >= 0) items[i] = item;
  else items.push(item);
  return { ...(cl || {}), items, final: items.every((x) => x.status !== 'todo'), at: now, startedAt: (cl && cl.startedAt) || now };
}

const fileLabel = (d) => (d.kind === 'image' ? path.basename(d.name) : d.name);

module.exports = {
  CHECKLIST_ITEM,
  DEFAULT_MAX_PERCENT,
  figmaLinks,
  cleanPage,
  designsOf,
  cleanDesignSettings,
  designNote,
  withDesignNote,
  captureWidth,
  cleanMaxPercent,
  fetchFigmaPng,
  checklistItem,
  withChecklistItem,
  fileLabel,
};
