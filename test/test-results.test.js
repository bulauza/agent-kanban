const test = require('node:test');
const assert = require('node:assert');
const TR = require('../src/test-results');

test('jest の要約と落ちたテストの名前を読む', () => {
  const out = [
    ' FAIL  src/a.test.js',
    '  ● math › adds numbers',
    '',
    '    expect(received).toBe(expected)',
    '  ✕ adds numbers (5 ms)',
    '  ✓ subtracts (1 ms)',
    'Tests:       1 failed, 1 skipped, 10 passed, 12 total',
  ].join('\n');
  const r = TR.parseOutput(out);
  assert.deepStrictEqual([r.passed, r.failed, r.skipped], [10, 1, 1]);
  assert.deepStrictEqual(r.failedTests, ['math › adds numbers']);
  assert.deepStrictEqual(r.frameworks, ['jest']);
});

test('vitest の要約を読む', () => {
  const out = ' FAIL  src/a.test.ts > suite > works\n × works 3ms\n\n Test Files  1 failed (2)\n      Tests  2 failed | 8 passed | 1 skipped (11)\n';
  const r = TR.parseOutput(out);
  assert.deepStrictEqual([r.passed, r.failed, r.skipped], [8, 2, 1]);
  assert.deepStrictEqual(r.failedTests, ['src/a.test.ts > suite > works']);
});

test('node --test（spec と TAP）を読む。色の付いた出力も読める', () => {
  const spec = '\x1b[31m✖ breaks (1.2ms)\x1b[39m\n✔ ok (0.3ms)\nℹ tests 3\nℹ pass 2\nℹ fail 1\nℹ skipped 0\n✖ failing tests:\n\n✖ breaks (1.2ms)\n';
  const r = TR.parseOutput(spec);
  assert.deepStrictEqual([r.passed, r.failed], [2, 1]);
  assert.deepStrictEqual(r.failedTests, ['breaks']);
  const tap = 'ok 1 - a\nnot ok 2 - b\nnot ok 3 - c # SKIP\n# pass 1\n# fail 1\n# skip 1\n';
  const t = TR.parseOutput(tap);
  assert.deepStrictEqual([t.passed, t.failed, t.skipped], [1, 1, 1]);
  assert.deepStrictEqual(t.failedTests, ['b']);
});

test('pytest・go・cargo・mocha・rspec を読む', () => {
  const py = TR.parseOutput('FAILED tests/test_a.py::test_x - AssertionError: no\n===== 1 failed, 4 passed, 2 skipped in 0.52s =====\n');
  assert.deepStrictEqual([py.passed, py.failed, py.skipped], [4, 1, 2]);
  assert.deepStrictEqual(py.failedTests, ['tests/test_a.py::test_x']);

  const go = TR.parseOutput('=== RUN TestA\n--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.01s)\nFAIL\nFAIL\texample.com/x\t0.02s\nok  \texample.com/y\t0.01s\n');
  assert.deepStrictEqual([go.passed, go.failed], [1, 1]);
  assert.deepStrictEqual(go.failedTests, ['TestB']);

  const cargo = TR.parseOutput('test a::b ... ok\ntest a::c ... FAILED\ntest result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured\n');
  assert.deepStrictEqual([cargo.passed, cargo.failed], [1, 1]);
  assert.deepStrictEqual(cargo.failedTests, ['a::c']);

  const mocha = TR.parseOutput('  3 passing (20ms)\n  1 pending\n  1 failing\n\n  1) Suite\n       does thing:\n     Error: boom\n');
  assert.deepStrictEqual([mocha.passed, mocha.failed, mocha.skipped], [3, 1, 1]);
  assert.deepStrictEqual(mocha.failedTests, ['Suite']);

  const rspec = TR.parseOutput('10 examples, 2 failures, 1 pending\n\nrspec ./spec/a_spec.rb:12 # A works\nrspec ./spec/b_spec.rb:3 # B works\n');
  assert.deepStrictEqual([rspec.passed, rspec.failed, rspec.skipped], [7, 2, 1]);
  assert.deepStrictEqual(rspec.failedTests, ['A works (./spec/a_spec.rb:12)', 'B works (./spec/b_spec.rb:3)']);
});

test('テストの要約がない出力は null', () => {
  assert.strictEqual(TR.parseOutput('Server listening on 3000\n'), null);
  assert.strictEqual(TR.parseOutput(''), null);
});

test('新しく落ちたテストは、前の結果と比べて出す（前の結果がなければ 0）', () => {
  const run = (out) => ({ kind: 'run', code: 1, output: out });
  const first = TR.fromScript(null, run('FAILED t::a\n=== 1 failed, 3 passed in 1s ===\n'));
  assert.deepStrictEqual(first.newFailed, []);
  const second = TR.fromScript(first, run('FAILED t::a\nFAILED t::b\n=== 2 failed, 2 passed in 1s ===\n'));
  assert.deepStrictEqual(second.newFailed, ['t::b']);
  assert.strictEqual(TR.fromScript(second, run('hello')), null);
});

test('CI のチェックを結果にする。終わっていなければ null、同じコミットは比べる相手を変えない', () => {
  const pending = { state: 'PENDING', sha: 'a', total: 2, passed: 1, pending: 1, failed: [] };
  assert.strictEqual(TR.fromChecks(null, pending), null);
  const ok = TR.fromChecks(null, { state: 'SUCCESS', sha: 'a', total: 2, passed: 2, pending: 0, failed: [] });
  assert.deepStrictEqual([ok.passed, ok.failed, ok.newFailed], [2, 0, []]);
  const bad = TR.fromChecks(ok, { state: 'FAILURE', sha: 'b', total: 2, passed: 1, pending: 0, failed: [{ name: 'CI / test', url: 'https://x/runs/1' }] });
  assert.deepStrictEqual(bad.newFailed, ['CI / test']);
  assert.strictEqual(bad.urls['CI / test'], 'https://x/runs/1');
  const again = TR.fromChecks(bad, { state: 'FAILURE', sha: 'b', total: 2, passed: 1, pending: 0, failed: [{ name: 'CI / test', url: 'https://x/runs/1' }] });
  assert.deepStrictEqual(again.newFailed, ['CI / test']);
});

test('summarize と mergeGate', () => {
  assert.strictEqual(TR.summarize(null), null);
  assert.deepStrictEqual(TR.mergeGate({}), { ok: true, reason: null, passed: 0, failed: 0, newFailed: 0 });
  assert.strictEqual(TR.mergeGate({}, { requireResults: true }).reason, 'no-results');
  const c = {
    testReport: {
      script: { passed: 5, failed: 1, failedTests: ['old'], newFailed: [] },
      ci: { passed: 2, failed: 0, failedTests: [], newFailed: [] },
    },
  };
  const s = TR.summarize(c.testReport);
  assert.deepStrictEqual([s.passed, s.failed, s.newFailed], [7, 1, 0]);
  assert.deepStrictEqual(s.items, [{ source: 'script', name: 'old', url: null, isNew: false }]);
  assert.strictEqual(TR.mergeGate(c).reason, 'failed');
  assert.strictEqual(TR.mergeGate(c, { allowKnownFailures: true }).ok, true);
  c.testReport.script.newFailed = ['old'];
  assert.strictEqual(TR.mergeGate(c, { allowKnownFailures: true }).reason, 'new-failures');
});

test('直させる指示には、テストの名前と出力を入れる', () => {
  const r = { passed: 1, failed: 2, failedTests: ['a', 'b'], newFailed: ['b'], tail: 'boom' };
  const p = TR.buildFixPrompt(r, ['b'], '実行スクリプト');
  assert.match(p, /- b（新しく落ちた）/);
  assert.doesNotMatch(p, /- a\n/);
  assert.match(p, /boom/);
  assert.match(TR.buildFixPrompt(r, [], 'x'), /- a\n- b（新しく落ちた）/);
});
