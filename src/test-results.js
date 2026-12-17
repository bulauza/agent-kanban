// テスト結果をカードにまとめる。
// セットアップ・実行スクリプトの出力（よく使うテストランナーの要約）と、PR の CI のチェックを読み取り、
// 「通った ◯ / 落ちた ◯ / 新しく落ちた ◯」として c.testReport に覚えておく。
// 「新しく落ちた」は、同じ読み取り元（スクリプト / CI）の前の結果では落ちていなかったもの。前の結果がないときは 0。
// マージしてよいかを決めるとき（マージキューなど）は mergeGate(c) を使う。

const MAX_NAMES = 200; // 落ちたテストの名前は、これだけ覚えておく
const MAX_TAIL = 6000; // 直させるときに渡す、スクリプトの出力の最後の分
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g; // eslint-disable-line no-control-regex

const num = (s) => (s === undefined || s === null || s === '' ? 0 : parseInt(String(s).replace(/,/g, ''), 10) || 0);
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 300);

function lastMatch(text, re) {
  let m;
  let last = null;
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  while ((m = g.exec(text))) last = m;
  return last;
}

function allMatches(text, re) {
  const out = [];
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  let m;
  while ((m = g.exec(text))) out.push(m);
  return out;
}

// 「2 failed, 10 passed, 1 skipped」のような並びから、数を取り出す
function countWords(s) {
  const out = { passed: 0, failed: 0, skipped: 0 };
  for (const m of String(s).matchAll(/(\d[\d,]*)\s+(passed|passing|failed|failing|failures?|errors?|skipped|ignored|pending|todo|xfailed|xpassed|deselected)/gi)) {
    const n = num(m[1]);
    const w = m[2].toLowerCase();
    if (w === 'passed' || w === 'passing' || w === 'xpassed') out.passed += n;
    else if (/^(failed|failing|failures?|errors?)$/.test(w)) out.failed += n;
    else if (w !== 'deselected') out.skipped += n;
  }
  return out;
}

// それぞれのテストランナーの読み方。見つからなければ null を返す
const PARSERS = [
  {
    name: 'jest',
    parse(t) {
      const ms = allMatches(t, /^\s*Tests:\s+(.+?\d+ total.*)$/m);
      if (!ms.length) return null;
      const r = { passed: 0, failed: 0, skipped: 0 };
      for (const m of ms) {
        const c = countWords(m[1]);
        r.passed += c.passed;
        r.failed += c.failed;
        r.skipped += c.skipped;
      }
      // 「● Suite › name」の見出し（ログの「● Console」などは除く）
      let names = allMatches(t, /^\s*● (.+›.+)$/m).map((m) => m[1]);
      if (!names.length) names = allMatches(t, /^\s*[✕×]\s+(.+?)(?:\s+\(\d+(?:\.\d+)?\s*m?s\))?$/m).map((m) => m[1]);
      return { ...r, names };
    },
  },
  {
    name: 'vitest',
    parse(t) {
      const ms = allMatches(t, /^\s*Tests\s{2,}(.+?)\(\d+\)\s*$/m);
      if (!ms.length) return null;
      const r = { passed: 0, failed: 0, skipped: 0 };
      for (const m of ms) {
        const c = countWords(m[1]);
        r.passed += c.passed;
        r.failed += c.failed;
        r.skipped += c.skipped;
      }
      let names = allMatches(t, /^\s*FAIL\s+(\S.*?>.+?)\s*$/m).map((m) => m[1]);
      if (!names.length) names = allMatches(t, /^\s*[×✕]\s+(.+?)(?:\s+\d+\s*ms)?$/m).map((m) => m[1]);
      return { ...r, names };
    },
  },
  {
    name: 'node',
    parse(t) {
      // node --test（spec の「ℹ pass 10」、TAP の「# pass 10」）
      const pass = allMatches(t, /^\s*(?:ℹ|#)\s+pass\s+(\d+)\s*$/m);
      const fail = allMatches(t, /^\s*(?:ℹ|#)\s+fail\s+(\d+)\s*$/m);
      if (!pass.length && !fail.length) return null;
      const sum = (ms) => ms.reduce((a, m) => a + num(m[1]), 0);
      const skipped = sum(allMatches(t, /^\s*(?:ℹ|#)\s+(?:skipped|skip|todo)\s+(\d+)\s*$/m));
      const names = [
        ...allMatches(t, /^\s*not ok \d+ - (.+?)\s*$/m)
          .filter((m) => !/#\s*(SKIP|TODO)\b/i.test(m[1]))
          .map((m) => m[1]),
        ...allMatches(t, /^\s*✖\s+(.+?)(?:\s+\(\d+(?:\.\d+)?m?s\))?\s*$/m)
          .map((m) => m[1])
          .filter((n) => !/^failing tests:?$/i.test(n)),
      ];
      return { passed: sum(pass), failed: sum(fail), skipped, names };
    },
  },
  {
    name: 'pytest',
    parse(t) {
      const ms = allMatches(t, /^=+ (.*?\b(?:passed|failed|error|errors|skipped)\b.*?) in [\d.]+s(?: \([^)]*\))? =+\s*$/m);
      if (!ms.length) return null;
      const c = countWords(ms[ms.length - 1][1]);
      const names = allMatches(t, /^(?:FAILED|ERROR) (\S+?)(?: - .*)?$/m).map((m) => m[1]);
      return { ...c, names };
    },
  },
  {
    name: 'go',
    parse(t) {
      const fails = allMatches(t, /^\s*--- FAIL: (\S+)/m);
      const passes = allMatches(t, /^\s*--- PASS: (\S+)/m);
      const skips = allMatches(t, /^\s*--- SKIP: (\S+)/m);
      const pkgOk = allMatches(t, /^ok\s+\S+\s+(?:[\d.]+s|\(cached\))/m);
      const pkgFail = allMatches(t, /^FAIL\s+\S+\s+[\d.]+s/m);
      if (!fails.length && !passes.length && !pkgOk.length && !pkgFail.length) return null;
      // -v を付けていないと、通ったテストは数えられないので、パッケージの数で数える
      const passed = passes.length || (fails.length ? 0 : pkgOk.length);
      return { passed, failed: fails.length || pkgFail.length, skipped: skips.length, names: fails.map((m) => m[1]) };
    },
  },
  {
    name: 'cargo',
    parse(t) {
      const ms = allMatches(t, /^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/m);
      if (!ms.length) return null;
      const r = { passed: 0, failed: 0, skipped: 0 };
      for (const m of ms) {
        r.passed += num(m[1]);
        r.failed += num(m[2]);
        r.skipped += num(m[3]);
      }
      const names = allMatches(t, /^test (\S+) \.\.\. FAILED$/m).map((m) => m[1]);
      return { ...r, names };
    },
  },
  {
    name: 'mocha',
    parse(t) {
      const passing = lastMatch(t, /^\s*(\d+) passing\b/m);
      const failing = lastMatch(t, /^\s*(\d+) failing\s*$/m);
      if (!passing && !failing) return null;
      const pending = lastMatch(t, /^\s*(\d+) pending\s*$/m);
      let names = [];
      if (failing) {
        const after = t.slice(failing.index + failing[0].length);
        names = allMatches(after, /^\s{2}\d+\) (.+?):?\s*$/m).map((m) => m[1]).slice(0, num(failing[1]));
      }
      return { passed: passing ? num(passing[1]) : 0, failed: failing ? num(failing[1]) : 0, skipped: pending ? num(pending[1]) : 0, names };
    },
  },
  {
    name: 'rspec',
    parse(t) {
      const m = lastMatch(t, /^(\d+) examples?, (\d+) failures?(?:, (\d+) pending)?/m);
      if (!m) return null;
      const total = num(m[1]);
      const failed = num(m[2]);
      const skipped = num(m[3]);
      const names = allMatches(t, /^rspec (\S+) # (.+)$/m).map((x) => `${x[2].trim()} (${x[1]})`);
      return { passed: Math.max(0, total - failed - skipped), failed, skipped, names };
    },
  },
];

function uniqueNames(list) {
  const seen = new Set();
  const out = [];
  for (const n of list) {
    const s = clean(n);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= MAX_NAMES) break;
  }
  return out;
}

/**
 * スクリプトの出力から、テストの結果を読み取る（テストの要約が見つからなければ null）
 * @param {string} output
 * @returns {{ passed: number, failed: number, skipped: number, failedTests: string[], frameworks: string[] } | null}
 */
function parseOutput(output) {
  const t = String(output || '').replace(ANSI, '').replace(/\r\n?/g, '\n');
  if (!t.trim()) return null;
  const r = { passed: 0, failed: 0, skipped: 0, failedTests: [], frameworks: [] };
  let names = [];
  for (const p of PARSERS) {
    let got = null;
    try {
      got = p.parse(t);
    } catch {
      got = null;
    }
    if (!got) continue;
    r.frameworks.push(p.name);
    r.passed += got.passed;
    r.failed += got.failed;
    r.skipped += got.skipped;
    names = names.concat(got.names || []);
  }
  if (!r.frameworks.length) return null;
  r.failedTests = uniqueNames(names);
  // 名前が読めなかった分も、落ちた数には入れる
  if (r.failed < r.failedTests.length) r.failed = r.failedTests.length;
  return r;
}

// 前の結果では落ちていなかった名前（前の結果がないときは空）
function newlyFailed(prev, names) {
  if (!prev) return [];
  const before = new Set(prev.failedTests || []);
  return names.filter((n) => !before.has(n));
}

/**
 * スクリプトの実行結果を、カードの結果にする（テストが読み取れなければ null）
 * @param {object|null} prev 前のスクリプトの結果（c.testReport.script）
 * @param {{ kind: string, output: string, code: number|null, endedAt?: number }} run
 */
function fromScript(prev, run) {
  const r = parseOutput(run && run.output);
  if (!r) return null;
  return {
    kind: run.kind,
    at: run.endedAt || Date.now(),
    code: typeof run.code === 'number' ? run.code : null,
    passed: r.passed,
    failed: r.failed,
    skipped: r.skipped,
    frameworks: r.frameworks,
    failedTests: r.failedTests,
    newFailed: newlyFailed(prev, r.failedTests),
    tail: String(run.output || '').replace(ANSI, '').slice(-MAX_TAIL),
  };
}

/**
 * PR のチェックの結果（gh.summarizeChecks の形）を、カードの結果にする。終わっていない・チェックがないときは null
 * @param {object|null} prev 前の CI の結果（c.testReport.ci）
 * @param {object|null} checks c.prChecks
 */
function fromChecks(prev, checks) {
  if (!checks || !checks.total || checks.pending > 0 || checks.state === 'PENDING' || checks.state === 'NONE') return null;
  const failedTests = uniqueNames((checks.failed || []).map((x) => x.name));
  const urls = {};
  for (const x of checks.failed || []) if (x.url) urls[clean(x.name)] = x.url;
  // 同じコミットの結果は、前の結果と比べない（読み直しただけなので）
  const base = prev && prev.sha && prev.sha === checks.sha ? prev.base || null : prev;
  return {
    sha: checks.sha || null,
    at: Date.now(),
    passed: checks.passed || 0,
    failed: failedTests.length,
    skipped: 0,
    failedTests,
    urls,
    newFailed: newlyFailed(base, failedTests),
    // 同じコミットで読み直したときに、比べる相手を変えないように覚えておく
    base: base ? { sha: base.sha || null, failedTests: base.failedTests || [] } : null,
  };
}

// 結果の中身が変わったか（at・tail の違いは見ない）
function sameResult(a, b) {
  const key = (x) => (x ? JSON.stringify([x.kind, x.sha, x.code, x.passed, x.failed, x.skipped, x.failedTests, x.newFailed]) : 'null');
  return key(a) === key(b);
}

/**
 * カードに出す形にまとめる（結果がなければ null）
 * @returns {{ passed: number, failed: number, newFailed: number, items: Array<{ source: 'script'|'ci', name: string, url: string|null, isNew: boolean }> } | null}
 */
function summarize(report) {
  if (!report) return null;
  const parts = [['script', report.script], ['ci', report.ci]].filter(([, r]) => r);
  if (!parts.length) return null;
  const out = { passed: 0, failed: 0, newFailed: 0, items: [] };
  for (const [source, r] of parts) {
    out.passed += r.passed || 0;
    out.failed += r.failed || 0;
    out.newFailed += (r.newFailed || []).length;
    const fresh = new Set(r.newFailed || []);
    for (const name of r.failedTests || []) out.items.push({ source, name, url: (r.urls && r.urls[name]) || null, isNew: fresh.has(name) });
  }
  return out;
}

/**
 * マージしてよいか（マージキューなどで使う）
 * @param {object} c カード
 * @param {{ allowKnownFailures?: boolean, requireResults?: boolean }} [opts]
 *   allowKnownFailures: 前からある失敗は見逃し、新しく落ちたテストがあるときだけ止める
 *   requireResults: テスト結果がないときも止める
 * @returns {{ ok: boolean, reason: 'no-results'|'failed'|'new-failures'|null, passed: number, failed: number, newFailed: number }}
 */
function mergeGate(c, opts = {}) {
  const s = summarize(c && c.testReport);
  if (!s) return { ok: !opts.requireResults, reason: opts.requireResults ? 'no-results' : null, passed: 0, failed: 0, newFailed: 0 };
  const base = { passed: s.passed, failed: s.failed, newFailed: s.newFailed };
  if (s.newFailed > 0) return { ok: false, reason: 'new-failures', ...base };
  if (s.failed > 0 && !opts.allowKnownFailures) return { ok: false, reason: 'failed', ...base };
  return { ok: true, reason: null, ...base };
}

/**
 * スクリプトで落ちたテストを直させる指示
 * @param {object} r c.testReport.script
 * @param {string[]} names 直させるテスト（空ならすべて）
 * @param {string} scriptLabel どのスクリプトの結果か（画面の言葉）
 */
function buildFixPrompt(r, names, scriptLabel) {
  const list = names && names.length ? names : r.failedTests || [];
  const lines = [
    `${scriptLabel}の出力で、テストが落ちています（通った ${r.passed} / 落ちた ${r.failed}）。`,
    '',
  ];
  if (list.length) lines.push(names && names.length ? '直してほしいテスト:' : '落ちたテスト:', ...list.map((n) => `- ${n}${(r.newFailed || []).includes(n) ? '（新しく落ちた）' : ''}`), '');
  lines.push(
    'スクリプトの出力（最後の部分）:',
    '```',
    String(r.tail || '').trim(),
    '```',
    '',
    '原因を確かめてから直してください。テストを消す・スキップする・期待値をむやみに変えるといった方法で通すのはやめてください。テストのほうが間違っているとはっきりしたときだけ、テストを直し、その理由を書いてください。',
    '直したら、落ちていたテストを実行して通ることを確かめてください。',
    '最後に、原因とどう直したかを短くまとめてください。',
  );
  return lines.join('\n');
}

module.exports = { parseOutput, fromScript, fromChecks, sameResult, summarize, mergeGate, buildFixPrompt, MAX_TAIL };
