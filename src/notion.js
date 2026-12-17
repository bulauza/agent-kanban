// Notion 連携。課題管理ではないので src/trackers には置かず、ここに置く（Slack と同じ）。
// 今は「日・週のまとめ」（src/digest.js）を、決めたページの下に子ページとして書き込むためだけに使う。
// - provider: 設定の「連携」の欄（src/trackers に登録する）
// - NotionPoster: まとめを1ページにして作る（POST /v1/pages）
// トークンは書き込む直前に読み、返り値・エラーの文には入れない（request が secrets から消す）
const { tr } = require('../renderer/i18n');
const { request } = require('./trackers/http');

const API_BASE = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const LABEL = 'Notion';
const MAX_TEXT = 2000; // rich_text 1つの上限
const MAX_CHILDREN = 100; // 1回のリクエストで作れるブロックの上限

/** ページの URL か ID から、32桁の ID を取り出す（ハイフンの有無は問わない）。読めなければ空文字 */
function parsePageId(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  const path = s.replace(/[?#].*$/, '');
  const m = path.replace(/-/g, '').match(/([0-9a-fA-F]{32})$/);
  return m ? m[1].toLowerCase() : '';
}

async function notionApi(method, pathName, token, json) {
  const { data } = await request(`${API_BASE}${pathName}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION },
    json,
    secrets: [token],
    label: LABEL,
  });
  return data;
}

const rich = (text, url) => [{ type: 'text', text: { content: String(text).slice(0, MAX_TEXT), ...(url ? { link: { url } } : {}) } }];
const block = (type, text, url) => ({ object: 'block', type, [type]: { rich_text: rich(text, url) } });
const isHttp = (u) => /^https?:\/\//.test(String(u || ''));

/**
 * まとめを Notion のブロックにする（src/digest.js の digestSections の形）
 * @param {{ summary: string, sections: { heading, items: { text, url }[], more }[], footer: string }} d
 */
function digestBlocks(d) {
  const out = [block('paragraph', d.summary)];
  for (const s of d.sections) {
    out.push(block('heading_2', s.heading));
    if (!s.items.length) out.push(block('paragraph', tr('なし')));
    for (const x of s.items) {
      const b = block('bulleted_list_item', x.text);
      if (isHttp(x.url)) b.bulleted_list_item.rich_text.push(...rich(' '), ...rich(x.url, x.url));
      out.push(b);
    }
    if (s.more) out.push(block('paragraph', tr('ほか {n} 件', { n: s.more })));
  }
  out.push(block('paragraph', d.footer));
  return out.slice(0, MAX_CHILDREN);
}

// ---------- 設定の「連携」の欄 ----------

const provider = {
  id: 'notion',
  label: LABEL,
  configFields: [
    { name: 'token', type: 'secret', label: 'Internal Integration Secret', placeholder: 'ntn_...', required: true },
    { name: 'parentPage', type: 'text', label: 'まとめを書き込むページ', placeholder: 'https://www.notion.so/... またはページ ID', help: '日・週のまとめを投稿するたびに、このページの下に子ページを1つ作ります' },
  ],
  guide: [
    'https://www.notion.so/profile/integrations で、内部インテグレーションを作ります（機能は「コンテンツを挿入」があれば足ります）',
    'できた Internal Integration Secret を下の欄に入れます',
    'まとめを書き込むページを開き、右上の「…」→「接続」から、作ったインテグレーションを追加します',
    'そのページの URL を「まとめを書き込むページ」に入れます',
  ],

  validateConfig(config, secrets = {}) {
    if (secrets.token && !/^(ntn_|secret_)/.test(secrets.token)) throw new Error(tr('Notion のトークンは ntn_ か secret_ で始まるものを入れてください'));
    if (config.parentPage && !parsePageId(config.parentPage)) throw new Error(tr('Notion のページの URL か ID を読めません: {value}', { value: config.parentPage }));
  },

  async testConnection(ctx) {
    const token = ctx.secret('token');
    if (!token) return { ok: false, message: tr('Internal Integration Secret を入れてください') };
    const me = await notionApi('GET', '/users/me', token);
    const name = (me && (me.name || (me.bot && me.bot.workspace_name))) || LABEL;
    const page = parsePageId(ctx.config.parentPage);
    if (!page) return { ok: true, message: tr('{name} として接続できました（まとめを書き込むページはまだ入っていません）', { name }) };
    await notionApi('GET', `/pages/${page}`, token);
    return { ok: true, message: tr('{name} として接続でき、まとめを書き込むページも開けました', { name }) };
  },
};

// ---------- 書き込み ----------

class NotionPoster {
  /** trackers: src/trackers の Trackers */
  constructor({ trackers }) {
    this.trackers = trackers;
  }

  /**
   * まとめを、設定したページの子ページとして作る
   * @returns {Promise<{ url: string }>}
   */
  async post(d) {
    const ctx = this.trackers.context(provider);
    const token = ctx.secret('token');
    if (!token) throw new Error(tr('{label} に接続していません。設定の「連携」で接続してください。', { label: LABEL }));
    const parent = parsePageId(ctx.config.parentPage);
    if (!parent) throw new Error(tr('Notion の「まとめを書き込むページ」を設定の「連携」で入れてください'));
    const res = await notionApi('POST', '/pages', token, {
      parent: { page_id: parent },
      properties: { title: { title: rich(d.title) } },
      children: digestBlocks(d),
    });
    return { url: (res && res.url) || '' };
  }
}

module.exports = { provider, NotionPoster, parsePageId, digestBlocks, NOTION_VERSION };
