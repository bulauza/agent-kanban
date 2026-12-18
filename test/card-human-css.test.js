// カードの「人の作業」欄とヘッダーのチェックボックスの見た目: 全体の input { width: 100% } を打ち消している
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'styles.css'), 'utf8');
const rule = (sel) => {
  const m = css.match(new RegExp('^' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' *\\{([^}]*)\\}', 'm'));
  return m ? m[1] : '';
};

test('人の作業欄: チェックボックスは幅を固定して縮まず、文は折り返せる', () => {
  const input = rule('.card-human .ht-row input');
  assert.match(input, /width: *\d+px/, '幅を決める（全体の width:100% を使わない）');
  assert.match(input, /flex: *none/);
  const span = rule('.card-human .ht-row span');
  assert.match(span, /min-width: *0/);
  assert.match(span, /overflow-wrap: *anywhere/);
});

test('ヘッダーの「完了したスプリントを表示」: チェックボックスの余白をなくして行の中央にそろえる', () => {
  const input = rule('.cy-show-done input');
  assert.match(input, /width: *auto/);
  assert.match(input, /padding: *0/);
  assert.match(rule('.cy-show-done'), /align-self: *center/);
});
