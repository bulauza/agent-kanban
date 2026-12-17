// 不安定なテスト（CI のチェック）の記録と見分け方、CI のやり直し
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Flaky = require('../src/flaky-checks');
const gh = require('../src/gh');
const I18n = require('../renderer/i18n.js');

const NOW = 1_800_000_000_000;
const R = '/repo';
const rec = (runs, card, sha, ok, at, workAt = 0, name = 'test') => Flaky.recordRun(runs, { repo: R, name, card, sha, ok, at: NOW - at, workAt: workAt ? NOW - workAt : 0 });

test('同じ結果が続くときは記録しない。古い記録は消す', () => {
  const runs = [];
  assert.strictEqual(rec(runs, 'a', 's1', false, 100), true);
  assert.strictEqual(rec(runs, 'a', 's1', false, 90), false);
  assert.strictEqual(rec(runs, 'a', 's1', true, 80), true);
  assert.strictEqual(rec(runs, 'b', 's1', false, 70), true);
  assert.strictEqual(runs.length, 3);
  rec(runs, 'c', 's9', false, Flaky.WINDOW_MS + 1000);
  assert.strictEqual(Flaky.prune(runs, NOW), true);
  assert.strictEqual(runs.length, 3);
  assert.deepStrictEqual(Flaky.cleanRuns([...runs, null, { repo: R }, { repo: R, name: 'x', card: 'c', at: 1 }], NOW).length, 3);
});

test('同じコミットで落ちたあとに通ったら不安定', () => {
  const runs = [];
  rec(runs, 'a', 's1', false, 100);
  assert.strictEqual(Flaky.isFlaky(runs, R, 'test', { now: NOW }), false);
  rec(runs, 'a', 's1', true, 50);
  const info = Flaky.flakyInfo(runs, R, 'test', { now: NOW });
  assert.strictEqual(info.flaky, true);
  assert.strictEqual(info.sameCommit, true);
  assert.strictEqual(info.tasks, 1);
});

test('2 つ以上のタスクで落ちて、どこかでコードを変えずに通ったら不安定。エージェントが直して通ったものは数えない', () => {
  const runs = [];
  // a: 落ちたあと、エージェントが動いて（workAt）別のコミットで通った → 直したので数えない
  rec(runs, 'a', 's1', false, 100);
  rec(runs, 'a', 's2', true, 50, 60);
  rec(runs, 'b', 't1', false, 40);
  assert.strictEqual(Flaky.isFlaky(runs, R, 'test', { now: NOW }), false, '直して通っただけ');
  // b: エージェントが動かないまま（base に追いついただけなど）、別のコミットで通った
  rec(runs, 'b', 't2', true, 20, 45);
  const info = Flaky.flakyInfo(runs, R, 'test', { now: NOW });
  assert.strictEqual(info.flaky, true);
  assert.strictEqual(info.acrossTasks, true);
  assert.strictEqual(info.sameCommit, false);
  assert.strictEqual(info.tasks, 2);
  // 1 つのタスクだけなら、変えずに通っても（同じコミットでなければ）不安定にしない
  const one = [];
  rec(one, 'a', 's1', false, 100);
  rec(one, 'a', 's2', true, 50);
  assert.strictEqual(Flaky.isFlaky(one, R, 'test', { now: NOW }), false);
});

test('一覧から外したら、それまでの記録は数えない。一覧は新しい順', () => {
  const runs = [];
  rec(runs, 'a', 's1', false, 100, 0, 'x');
  rec(runs, 'a', 's1', true, 90, 0, 'x');
  rec(runs, 'a', 's1', false, 80, 0, 'y');
  rec(runs, 'a', 's1', true, 70, 0, 'y');
  assert.deepStrictEqual(Flaky.flakyList(runs, R, { now: NOW }).map((x) => x.name), ['y', 'x']);
  assert.deepStrictEqual(Flaky.flakyList(runs, R, { now: NOW, dismissed: { [R]: { y: NOW - 75 } } }).map((x) => x.name), ['x']);
  assert.deepStrictEqual(Flaky.flakyList(runs, '/other', { now: NOW }), []);
  assert.deepStrictEqual(Flaky.failedBefore(runs, R, 'a'), ['x', 'y']);
  assert.deepStrictEqual(Flaky.cleanDismissed({ [R]: { y: 5, z: 'bad' }, bad: null }), { [R]: { y: 5 } });
});

test('通ったチェックの名前もまとめる（スキップは入れない）', () => {
  const run = (name, conclusion) => ({ __typename: 'CheckRun', name, workflowName: 'W', status: 'COMPLETED', conclusion });
  const s = gh.summarizeChecks([run('a', 'SUCCESS'), run('b', 'SKIPPED'), run('c', 'FAILURE'), { __typename: 'StatusContext', context: 'ext', state: 'SUCCESS' }], 'x');
  assert.deepStrictEqual(s.ok, ['W / a', 'ext']);
});

test('GitHub Actions のチェックは、実行ごとに失敗したジョブだけやり直す。Actions 以外はやり直さない', async () => {
  assert.deepStrictEqual(gh.parseRunUrl('https://github.com/o/r/actions/runs/12/job/34'), { host: 'github.com', repo: 'o/r', run: '12' });
  assert.strictEqual(gh.parseRunUrl('https://ci.example.com/x'), null);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flaky-gh-'));
  const log = path.join(tmp, 'args');
  const bin = path.join(tmp, 'gh');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> '${log}'\nexit 0\n`, { mode: 0o755 });
  const r = await gh.rerunChecks({
    gh: bin,
    checks: [
      { name: 'a', url: 'https://github.com/o/r/actions/runs/12/job/1' },
      { name: 'b', url: 'https://github.com/o/r/actions/runs/12/job/2' },
      { name: 'c', url: 'https://ghe.example.com/o/r/actions/runs/13/job/3' },
      { name: 'ext', url: 'https://ci.example.com/x' },
    ],
  });
  assert.deepStrictEqual(r, { rerun: 2, skipped: ['ext'] });
  assert.deepStrictEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['run rerun 12 --failed --repo o/r', 'run rerun 13 --failed --repo ghe.example.com/o/r']);
  await assert.rejects(gh.rerunChecks({ gh: bin, checks: [{ name: 'ext', url: null }] }), /やり直せるチェックがありません/);
});

test('不安定なテストの表示文は、4言語とも訳があり、差し込みが一致する。画面より先に読む', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', 'flaky.js'), 'utf8');
  const keys = [...src.matchAll(/^ {2}"((?:\\"|[^"])*)": \{/gm)].map((m) => JSON.parse(`"${m[1]}"`));
  assert.ok(keys.length >= 15);
  const names = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  try {
    for (const key of keys) {
      for (const lang of ['en', 'es', 'fr', 'zh']) {
        assert.strictEqual(I18n.has(key, lang), true, `${lang}: ${key}`);
        I18n.setLanguage(lang);
        assert.strictEqual(names(I18n.tr(key)), names(key), `${lang}: ${key}`);
        I18n.setLanguage('ja');
      }
    }
  } finally {
    I18n.setLanguage('ja');
  }
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('locales/flaky.js') < html.indexOf('renderer.js'));
  // 足した tr() の文は、どれも訳がある
  const used = ['src/agent.js', 'src/gh.js', 'src/trackers/gitlab.js', 'renderer/renderer.js']
    .map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8'))
    .join('\n');
  for (const key of keys) assert.ok(used.includes(key), `使っていない訳: ${key}`);
});
