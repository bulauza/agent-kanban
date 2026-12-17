// まとめて探す検索。1つの検索欄から、カード（題名・指示・会話のログ・Issue の番号）・ADR・学んだこと（notes.md）・
// リポジトリの地図（map.md）を探す。語は空白で区切った AND 検索で、大文字小文字・全角半角の違いは無視する。
// 結果は種類ごとに、題名に当たったもの・新しいものを上に並べ、当たったところの前後の抜粋を付けて返す
const fs = require('fs');
const path = require('path');
const Adr = require('./adr');
const Learnings = require('./learnings');
const { SHARED_DIR } = require('./shared-settings');
const IssueRef = require('../renderer/issue-ref');

const KINDS = ['card', 'adr', 'note', 'map'];
const MAP_FILE = 'map.md';
const MAP_REL = `${SHARED_DIR}/${MAP_FILE}`;
const NOTES_REL = `${SHARED_DIR}/notes.md`;
const MAX_QUERY_CHARS = 200;
const MAX_TERMS = 10;
// 種類ごとに返す数の上限（既定・最大）
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
// 抜粋の長さ（当たったところの前・後ろ）
const EXCERPT_BEFORE = 40;
const EXCERPT_AFTER = 100;
const MAX_FILE_BYTES = 512 * 1024;
// 1枚のカードで見るログの長さ（新しいほうを残す）
const MAX_LOG_CHARS = 200000;
// 探すログの種類（エージェントの返事・あなたの指示・質問と回答・結果）。ツールの出力やアプリの知らせは入れない
const LOG_KINDS = new Set(['user', 'text', 'result', 'question', 'answer', 'btw']);

// 比べるための形: 全角半角（NFKC）と大文字小文字をそろえ、空白を1つにする
function normalize(s) {
  return String(s == null ? '' : s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

// 検索の語（空白で区切る。同じ語は1つにまとめる）
function terms(query) {
  const out = [];
  for (const t of normalize(String(query || '').slice(0, MAX_QUERY_CHARS)).split(' ')) {
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

// 正規化した文字列と、その各文字が元の文字列のどこから来たか
function normalizeWithMap(s) {
  const src = String(s == null ? '' : s);
  let norm = '';
  const map = [];
  let i = 0;
  for (const ch of src) {
    let n = ch.normalize('NFKC').toLowerCase();
    if (/\s/.test(n)) n = norm.endsWith(' ') ? '' : ' ';
    for (let k = 0; k < n.length; k++) map.push(i);
    norm += n;
    i += ch.length;
  }
  map.push(src.length);
  return { norm, map };
}

const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// 当たったところの前後の抜粋。parts は印を付ける範囲（抜粋の中の位置）
function excerpt(text, ts) {
  const src = String(text || '');
  const { norm, map } = normalizeWithMap(src);
  let first = -1;
  for (const t of ts) {
    const at = norm.indexOf(t);
    if (at >= 0 && (first < 0 || at < first)) first = at;
  }
  if (first < 0) {
    const s = oneLine(src);
    return { text: s.length > EXCERPT_BEFORE + EXCERPT_AFTER ? `${s.slice(0, EXCERPT_BEFORE + EXCERPT_AFTER)}…` : s, marks: [] };
  }
  const o = map[first];
  let a = Math.max(0, o - EXCERPT_BEFORE);
  let b = Math.min(src.length, o + EXCERPT_AFTER);
  // サロゲートペアの途中で切らない
  if (a > 0 && /[\uDC00-\uDFFF]/.test(src[a])) a -= 1;
  if (b < src.length && /[\uDC00-\uDFFF]/.test(src[b])) b += 1;
  const raw = src.slice(a, b);
  // 抜粋の中で、語に当たる範囲を探し直す（改行は空白にしてから）
  const body = raw.replace(/\s/g, ' ');
  const nm = normalizeWithMap(body);
  const marks = [];
  for (const t of ts) {
    let from = 0;
    for (let at = nm.norm.indexOf(t, from); at >= 0; at = nm.norm.indexOf(t, from)) {
      marks.push([nm.map[at], nm.map[at + t.length]]);
      from = at + t.length;
    }
  }
  // 前の空白を詰めたぶん、印の位置もずらす
  const lead = body.length - body.trimStart().length;
  let s = body.trim();
  const shifted = marks.map(([x, y]) => [Math.max(0, x - lead), Math.min(s.length, y - lead)]).filter(([x, y]) => y > x);
  const pre = a > 0 ? '…' : '';
  const post = b < src.length ? '…' : '';
  s = pre + s + post;
  return { text: s, marks: mergeMarks(shifted.map(([x, y]) => [x + pre.length, y + pre.length])) };
}

function mergeMarks(marks) {
  const out = [];
  for (const m of marks.sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && m[0] <= last[1]) last[1] = Math.max(last[1], m[1]);
    else out.push([m[0], m[1]]);
  }
  return out;
}

/**
 * 1件を語で調べる。fields は { name, text } の並び（先に並べたものほど抜粋に使う）
 * すべての語がどれかの欄にあれば当たり。題名（最初の欄）にすべての語があれば titleHit
 * @returns {null | { titleHit: boolean, field: string, excerpt: { text: string, marks: number[][] } }}
 */
function matchFields(fields, ts) {
  if (!ts.length) return null;
  const norms = fields.map((f) => normalize(f.text));
  const all = norms.join('\n');
  if (!ts.every((t) => all.includes(t))) return null;
  const titleHit = ts.every((t) => norms[0].includes(t));
  // 抜粋: 題名でない欄のうち、語がいちばん多く入っている欄（同じなら前のもの）
  let best = -1;
  let bestN = 0;
  for (let i = 1; i < fields.length; i++) {
    const n = ts.filter((t) => norms[i].includes(t)).length;
    if (n > bestN) {
      best = i;
      bestN = n;
    }
  }
  const f = best >= 0 ? fields[best] : null;
  return { titleHit, field: f ? f.name : 'title', excerpt: f ? excerpt(f.text, ts) : { text: '', marks: [] } };
}

// 並べ方: 題名に当たったもの → 新しいもの
function rank(list) {
  return list.sort((a, b) => (b.titleHit ? 1 : 0) - (a.titleHit ? 1 : 0) || (b.time || 0) - (a.time || 0));
}

// ---------- 種類ごとの、探す元 ----------

// カードのログの文（新しいほうから MAX_LOG_CHARS まで）
function cardLogText(c) {
  const logs = Array.isArray(c.logs) ? c.logs : [];
  const out = [];
  let n = 0;
  for (let i = logs.length - 1; i >= 0 && n < MAX_LOG_CHARS; i--) {
    const e = logs[i];
    if (!e || !LOG_KINDS.has(e.kind) || typeof e.text !== 'string' || !e.text) continue;
    out.push(e.text);
    n += e.text.length + 1;
  }
  return out.reverse().join('\n');
}

function cardTime(c) {
  const logs = Array.isArray(c.logs) ? c.logs : [];
  const last = logs.length ? Number(logs[logs.length - 1].t) || 0 : 0;
  return Math.max(last, Number(c.mergedAt) || 0, Number(c.createdAt) || 0);
}

function searchCards(cards, ts) {
  const out = [];
  for (const c of cards || []) {
    if (!c || !c.id) continue;
    const key = c.issue ? IssueRef.keyOf(c.issue) : '';
    const fields = [
      { name: 'title', text: c.title || '' },
      { name: 'issue', text: key ? `${key} ${key.replace(/^#/, '')} ${(c.issue && c.issue.title) || ''}` : '' },
      { name: 'prompt', text: c.prompt || '' },
      { name: 'log', text: cardLogText(c) },
    ];
    const m = matchFields(fields, ts);
    if (!m) continue;
    out.push({
      kind: 'card',
      id: c.id,
      repoPath: c.repoPath || '',
      title: c.title || '',
      status: c.status || '',
      issue: key,
      chat: c.kind === 'chat' || undefined,
      time: cardTime(c),
      titleHit: m.titleHit || (!!key && ts.every((t) => normalize(fields[1].text).includes(t))),
      field: m.field,
      excerpt: m.excerpt,
    });
  }
  return out;
}

function readText(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return '';
    return fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  } catch {
    return '';
  }
}

function joinIn(root, rel) {
  const r = String(root || '');
  const p = /^\\\\/.test(r) || /^[A-Za-z]:[\\/]/.test(r) ? path.win32 : path;
  return p.join(r, ...rel.split('/'));
}

function dateTime(d) {
  const t = d ? Date.parse(`${d}T00:00:00Z`) : NaN;
  return Number.isFinite(t) ? t : 0;
}

function searchAdrs(repoPath, adrDir, ts) {
  const out = [];
  for (const a of Adr.listRepoAdrs(repoPath, adrDir)) {
    const body = readText(a.file);
    const m = matchFields(
      [
        { name: 'title', text: a.title },
        { name: 'body', text: body },
      ],
      ts,
    );
    if (!m) continue;
    // 同じ日付なら番号の大きいほうが新しい
    out.push({ kind: 'adr', repoPath, rel: a.rel, num: a.num, title: a.title, date: a.date, time: dateTime(a.date) + a.num, titleHit: m.titleHit, field: m.field, excerpt: m.field === 'title' ? excerpt(a.summary || body, ts) : m.excerpt });
  }
  return out;
}

// 学んだこと: 1行（1件）ずつ。ファイルの後ろほど新しい
function searchNotes(repoPath, ts) {
  const text = Learnings.readNotes(repoPath);
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const item = line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim();
    if (!item || /^#/.test(item) || !/^\s*(?:[-*]|\d+[.)])\s+/.test(line)) return;
    const m = matchFields([{ name: 'text', text: item }], ts);
    if (!m) return;
    out.push({ kind: 'note', repoPath, rel: NOTES_REL, line: i + 1, title: item, time: i + 1, titleHit: false, field: 'text', excerpt: excerpt(item, ts) });
  });
  return out;
}

// 地図の節（見出しごと）に分ける
function mapSections(text) {
  const out = [];
  let cur = { heading: '', start: 1, lines: [] };
  String(text || '')
    .split(/\r?\n/)
    .forEach((line, i) => {
      const h = /^#{1,6}\s+(.+)$/.exec(line);
      if (h) {
        if (cur.heading || cur.lines.some((l) => l.trim())) out.push(cur);
        cur = { heading: h[1].trim(), start: i + 1, lines: [] };
      } else cur.lines.push(line);
    });
  if (cur.heading || cur.lines.some((l) => l.trim())) out.push(cur);
  return out;
}

function searchMap(repoPath, ts) {
  const text = readText(joinIn(repoPath, MAP_REL));
  if (!text) return [];
  const out = [];
  mapSections(text).forEach((s, i) => {
    const m = matchFields(
      [
        { name: 'title', text: s.heading },
        { name: 'body', text: s.lines.join('\n') },
      ],
      ts,
    );
    if (!m) return;
    // 地図の中では、前にある節ほど上に出す（time は並べ方にだけ使う）
    out.push({ kind: 'map', repoPath, rel: MAP_REL, line: s.start, title: s.heading, time: -i, titleHit: m.titleHit, field: m.field, excerpt: m.excerpt });
  });
  return out;
}

const cleanLimit = (n) => Math.max(1, Math.min(MAX_LIMIT, Math.floor(Number(n)) || DEFAULT_LIMIT));

/**
 * まとめて探す
 * @param {object} o
 * @param {string} o.query 検索の語
 * @param {object[]} o.cards 探すカード（ログ付き）
 * @param {{ path: string, adrDir?: string, adr?: boolean }[]} o.repos 文書を探すリポジトリ
 * @param {number} [o.limit] 種類ごとの上限
 * @returns {{ query: string, terms: string[], groups: Record<string, object[]>, counts: Record<string, number>, total: number }}
 */
function search({ query, cards, repos, limit } = {}) {
  const ts = terms(query);
  const max = cleanLimit(limit);
  const groups = { card: [], adr: [], note: [], map: [] };
  if (ts.length) {
    const paths = new Set((repos || []).map((r) => r && r.path).filter(Boolean));
    groups.card = searchCards((cards || []).filter((c) => c && (!paths.size || paths.has(c.repoPath))), ts);
    for (const r of repos || []) {
      if (!r || !r.path) continue;
      groups.adr.push(...searchAdrs(r.path, r.adrDir, ts));
      groups.note.push(...searchNotes(r.path, ts));
      groups.map.push(...searchMap(r.path, ts));
    }
  }
  const counts = {};
  let total = 0;
  for (const k of KINDS) {
    counts[k] = groups[k].length;
    total += counts[k];
    groups[k] = rank(groups[k]).slice(0, max);
  }
  return { query: String(query || '').slice(0, MAX_QUERY_CHARS), terms: ts, groups, counts, total };
}

/**
 * 結果から開く文書の中身（ADR・学んだこと・地図だけ。リポジトリの外や、ほかのファイルは読まない）
 * @returns {{ kind: string, repoPath: string, rel: string, title: string, text: string }}
 */
function readDoc({ repoPath, adrDir, kind, rel } = {}) {
  if (!repoPath) throw new Error('repoPath is required');
  if (kind === 'adr') {
    const a = Adr.listRepoAdrs(repoPath, adrDir).find((x) => x.rel === rel);
    if (!a) throw new Error(`ADR not found: ${rel}`);
    return { kind, repoPath, rel: a.rel, title: a.title, text: readText(a.file) };
  }
  if (kind === 'note') return { kind, repoPath, rel: NOTES_REL, title: '', text: Learnings.readNotes(repoPath) };
  if (kind === 'map') return { kind, repoPath, rel: MAP_REL, title: '', text: readText(joinIn(repoPath, MAP_REL)) };
  throw new Error(`unknown kind: ${kind}`);
}

module.exports = { KINDS, MAP_REL, DEFAULT_LIMIT, MAX_LIMIT, normalize, terms, excerpt, matchFields, mapSections, cardLogText, search, readDoc };
