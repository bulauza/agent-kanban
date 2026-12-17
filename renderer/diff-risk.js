// 差分の「危ないところ」を見つける（認証・お金・データの削除・DB のマイグレーション・秘密情報・設定ファイル・公開 API の形の変更・大きな差分）
// ファイルのパスと、足した／消した行の中身から、決まった規則で見分ける（AI は使わない）。
// アプリ本体（src/agent.js がレビュー待ちのタスクの c.risk を作る）と、レンダラ（カード・差分のタブ）の両方から使う。
// 結果は、自動レビューの指摘の重みづけにも使えるように、ファイルごとの度合い（fileLevel）も返す。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DiffRisk = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function tr(key, vars) {
    const api = typeof module === 'object' && module.exports ? require('./i18n.js') : typeof I18n !== 'undefined' ? I18n : null;
    return api ? api.tr(key, vars) : key;
  }

  const LEVELS = { low: 1, medium: 2, high: 3 };
  const rank = (level) => LEVELS[level] || 0;
  const MAX_FILES = 20; // 理由ごとに覚えておくファイルの数
  const MAX_FILE_MAP = 300; // ファイルごとの度合いを覚えておく数
  const BIG_LINES = 800; // これより多く変わったら「大きな差分」

  // 見分けない（中身を見ても意味がない）ファイル
  const SKIP = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|composer\.lock|go\.sum|Podfile\.lock|Package\.resolved|uv\.lock)$|(^|\/)(node_modules|vendor|dist|build)\/|\.min\.(js|css)$|\.(map|snap)$/i;
  // テスト・ドキュメントは、中身の言葉では見分けない（パスで分かるものだけ）
  const TEST = /(^|\/)(tests?|__tests__|spec|specs|fixtures?|__mocks__|e2e)\/|[._-](test|spec)\.[a-z0-9]+$|_test\.go$|(^|\/)test_[^/]+\.py$/i;
  const DOC = /\.(md|mdx|markdown|rst|txt|adoc|html?)$|(^|\/)(docs?|CHANGELOG|LICENSE)(\/|$|\.)/i;

  // 規則。path: ファイルのパスで見分ける。added / removed: 足した行・消した行の中身で見分ける（テストとドキュメントは除く）
  const RULES = [
    {
      kind: 'migration',
      level: 'high',
      path: /(^|\/)(migrations?|migrate|alembic|flyway|liquibase|db\/schema|schema_migrations)(\/|\.|$)|(^|\/)schema\.(prisma|rb|sql)$|(^|\/)structure\.sql$|\.(up|down)\.sql$|(^|\/)\d{3,}[_-][^/]*\.sql$/i,
      added: /\b(ALTER\s+TABLE|DROP\s+(TABLE|COLUMN|INDEX|CONSTRAINT)|RENAME\s+(COLUMN|TABLE)|CREATE\s+(UNIQUE\s+)?INDEX|add_column|remove_column|rename_column|change_column|drop_table|createTable|dropTable|addColumn|removeColumn|op\.(add|drop|alter)_column)\b/i,
    },
    {
      kind: 'delete',
      level: 'high',
      added: /\b(DELETE\s+FROM|TRUNCATE(\s+TABLE)?\s+\w|DROP\s+(TABLE|DATABASE|SCHEMA|COLLECTION)|deleteMany|delete_all|destroy_all|bulk_delete|bulkDelete|dropDatabase|flushall|flushdb)\b|\brm\s+-(r[a-z]*f|f[a-z]*r)[a-z]*\b|\b(fs|fsp|fs\.promises)\.(rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync)\s*\(|\bshutil\.rmtree\b|\bos\.(remove|unlink|rmdir)\s*\(|\bFileUtils\.rm_rf?\b|\bos\.RemoveAll\b|\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|push\s+(-f\b|--force))/i,
    },
    {
      kind: 'auth',
      level: 'high',
      path: /(^|\/|[._-])(auth|authn|authz|authentication|authorization|login|logout|signin|signup|oauth2?|jwt|sso|saml|openid|oidc|passwords?|credentials?|permissions?|acl|rbac|csrf|middleware\/auth)([._\/-]|$)/i,
      added: /\b(bcrypt|argon2|scrypt|jsonwebtoken|jwt\.(sign|verify|decode)|passport\.|authenticate|authorize|isAuthenticated|requireAuth|requireLogin|verifyToken|checkPermission|hasPermission|isAdmin|is_admin|is_superuser|login_required|permission_required|csrf|setPassword|hashPassword|checkPassword|access_token|refresh_token|Authorization:|Set-Cookie|httpOnly|sameSite)\b/i,
      removed: /\b(requireAuth|requireLogin|login_required|permission_required|authenticate|authorize|isAuthenticated|verifyToken|checkPermission|hasPermission|csrf|before_action\s+:authenticate)/i,
    },
    {
      kind: 'money',
      level: 'high',
      path: /(^|\/|[._-])(payments?|billing|invoices?|checkout|stripe|paypal|pricing|prices?|subscriptions?|refunds?|wallets?|ledger|charges?|purchases?|cart|coupons?|tax|currency|payouts?)([._\/-]|$)/i,
      added: /\b(stripe|paypal|braintree|adyen|square\.|PaymentIntent|paymentIntents|checkout\.sessions|refunds?\.create|charges?\.create|invoices?\.create|subscriptions?\.(create|update|cancel)|unit_amount|amount_cents|price_cents|currency|exchange_rate)\b/i,
    },
    {
      kind: 'secret',
      level: 'high',
      path: /(^|\/)\.env(\.[^/]*)?$|\.(pem|key|p12|pfx|keystore|jks)$|(^|\/)(id_rsa|id_ed25519|credentials\.json|service-account[^/]*\.json|\.npmrc|\.pypirc|\.netrc)$/i,
      pathSkip: /\.(example|sample|template|dist)$/i,
      added: /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bxox[abpr]-[A-Za-z0-9-]{10,}|\bsk-(live|proj|ant)?[A-Za-z0-9_-]{20,}|\b(api[_-]?key|secret[_-]?key|client[_-]?secret|password|passwd|private[_-]?key|access[_-]?token|auth[_-]?token)\b["']?\s*[:=]\s*["'][^"'\s$<{]{8,}["']/i,
      allFiles: true, // テストに書いた鍵も危ない
    },
    {
      kind: 'config',
      level: 'medium',
      path: /(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose\.ya?ml|Makefile|Procfile|package\.json|requirements[^/]*\.txt|pyproject\.toml|setup\.(py|cfg)|Pipfile|go\.mod|Cargo\.toml|Gemfile|pom\.xml|build\.gradle(\.kts)?|tsconfig[^/]*\.json|\.npmrc|\.nvmrc|\.babelrc|\.eslintrc[^/]*|\.gitlab-ci\.yml|\.gitattributes|\.gitignore|nginx[^/]*\.conf|app\.json|vercel\.json|netlify\.toml|firebase\.json|wrangler\.toml|serverless\.ya?ml|settings\.py|application[^/]*\.(ya?ml|properties)|appsettings[^/]*\.json|electron-builder[^/]*|Info\.plist|AndroidManifest\.xml|[^/]*\.entitlements)$|(^|\/)\.github\/(workflows|actions)\/|(^|\/)(\.circleci|\.husky|k8s|kubernetes|helm|charts|terraform|ansible|deploy|infra)\/|\.(tf|tfvars)$|(^|\/)[^/]*\.config\.(js|cjs|mjs|ts)$|(^|\/)config\/[^/]+\.(ya?ml|json|toml|ini|js|ts|rb|exs?)$/i,
    },
    {
      kind: 'api',
      level: 'medium',
      path: /(^|\/)(openapi|swagger)[^/]*\.(ya?ml|json)$|\.(proto|graphql|gql|thrift|avsc)$|(^|\/)schema\.graphqls?$/i,
      // 公開しているもの（export・ルート・公開メソッド）を消した・書き換えた
      removed: /^\s*(export\s+(default\s+)?(async\s+)?(function|class|const|let|var|interface|type|enum)\b|export\s*\{|module\.exports\b|exports\.\w+\s*=|pub\s+(fn|struct|enum|trait|mod)\b|public\s+[\w<>\[\],\s]+\s+\w+\s*\(|(app|router|server|api)\.(get|post|put|patch|delete|route)\s*\(|@(Get|Post|Put|Patch|Delete|RequestMapping|GetMapping|PostMapping)\b|@(app|router|bp|blueprint)\.(get|post|put|patch|delete|route)\b|func\s+(\([^)]*\)\s*)?[A-Z]\w*\s*\()/,
    },
  ];
  const KINDS = RULES.map((r) => r.kind).concat('large');

  // 理由の名前（カードの「リスク: 高（◯◯）」の括弧の中）
  const LABELS = {
    migration: () => tr('マイグレーションあり'),
    delete: () => tr('データの削除'),
    auth: () => tr('認証まわり'),
    money: () => tr('お金まわり'),
    secret: () => tr('秘密情報'),
    config: () => tr('設定ファイル'),
    api: () => tr('公開 API の形の変更'),
    large: () => tr('大きな差分'),
  };
  const labelOf = (kind) => (LABELS[kind] ? LABELS[kind]() : kind);
  const LEVEL_LABELS = { high: () => tr('高'), medium: () => tr('中'), low: () => tr('低') };
  const levelLabel = (level) => (LEVEL_LABELS[level] ? LEVEL_LABELS[level]() : level);

  function changedLines(file, type) {
    const out = [];
    for (const h of file.hunks || []) for (const l of h.lines || []) if (l.type === type) out.push(l.text);
    return out;
  }

  // 1つのファイルに当てはまる規則（kind の配列）
  function matchFile(file) {
    const p = file.path || '';
    if (!p || SKIP.test(p)) return [];
    const words = !TEST.test(p) && !DOC.test(p);
    let added = null;
    let removed = null;
    const kinds = [];
    for (const r of RULES) {
      let hit = !!(r.path && r.path.test(p) && !(r.pathSkip && r.pathSkip.test(p)));
      if (!hit && r.added && (words || r.allFiles) && !DOC.test(p)) {
        added = added || changedLines(file, 'add');
        hit = added.some((t) => r.added.test(t));
      }
      if (!hit && r.removed && words) {
        removed = removed || changedLines(file, 'del');
        hit = removed.some((t) => r.removed.test(t));
      }
      if (hit) kinds.push(r.kind);
    }
    return kinds;
  }

  /**
   * 差分（DiffParse.parseDiff の結果）から危ないところを見つける
   * @param {Array<{path: string, add: number, del: number, hunks: Array}>} files
   * @returns {{ level: 'high'|'medium'|'low', reasons: Array<{kind: string, level: string, files: string[], count: number}>, files: Object<string, string>, lines: number }}
   *   reasons は度合いの高い順。files はファイルごとの度合い（当てはまったファイルだけ）
   */
  function analyze(files) {
    const by = new Map();
    const fileLevels = {};
    let lines = 0;
    let mapped = 0;
    for (const f of files || []) {
      if (!f || !f.path) continue;
      if (!SKIP.test(f.path)) lines += (f.add || 0) + (f.del || 0);
      const kinds = matchFile(f);
      if (!kinds.length) continue;
      let top = 'low';
      for (const kind of kinds) {
        const r = RULES.find((x) => x.kind === kind);
        if (!by.has(kind)) by.set(kind, { kind, level: r.level, files: [], count: 0 });
        const e = by.get(kind);
        e.count++;
        if (e.files.length < MAX_FILES) e.files.push(f.path);
        if (rank(r.level) > rank(top)) top = r.level;
      }
      if (mapped < MAX_FILE_MAP) {
        fileLevels[f.path] = top;
        mapped++;
      }
    }
    if (lines >= BIG_LINES) by.set('large', { kind: 'large', level: 'medium', files: [], count: 0 });
    const reasons = [...by.values()].sort((a, b) => rank(b.level) - rank(a.level) || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
    const level = reasons.length ? reasons[0].level : 'low';
    return { level, reasons, files: fileLevels, lines };
  }

  // ファイルの度合い（自動レビューの指摘の重みづけに使う）。当てはまらないファイルは 'low'
  function fileLevel(risk, path) {
    return (risk && risk.files && risk.files[path]) || 'low';
  }

  // 指摘の重み（高: 3、中: 2、低: 1）
  function weightOf(risk, path) {
    return rank(fileLevel(risk, path));
  }

  // ファイルに当てはまった理由（度合いの高い順）
  function reasonsForFile(risk, path) {
    return ((risk && risk.reasons) || []).filter((r) => r.files.includes(path));
  }

  // 「リスク: 高（マイグレーションあり）」。理由がなければ ''
  function summary(risk) {
    if (!risk || !risk.reasons || !risk.reasons.length) return '';
    const top = risk.reasons.filter((r) => r.level === risk.level);
    const names = top.slice(0, 2).map((r) => labelOf(r.kind)).join(tr('・'));
    const more = risk.reasons.length - Math.min(top.length, 2);
    const why = more > 0 ? tr('{names} ほか {n} 件', { names, n: more }) : names;
    return tr('リスク: {level}（{why}）', { level: levelLabel(risk.level), why });
  }

  // 理由ごとの1行（ツールチップや、エージェントへの指示に使う）
  function detailLines(risk) {
    return ((risk && risk.reasons) || []).map((r) => {
      const head = `${levelLabel(r.level)}: ${labelOf(r.kind)}`;
      if (r.kind === 'large') return `${head}（${tr('{n} 行', { n: risk.lines })}）`;
      const more = r.count > r.files.length ? ` ${tr('ほか {n} ファイル', { n: r.count - r.files.length })}` : '';
      return `${head} — ${r.files.slice(0, 5).join(', ')}${r.files.length > 5 ? ` ${tr('ほか {n} ファイル', { n: r.count - 5 })}` : more}`;
    });
  }

  return { LEVELS, KINDS, BIG_LINES, analyze, matchFile, fileLevel, weightOf, reasonsForFile, summary, detailLines, labelOf, levelLabel, rank };
});
