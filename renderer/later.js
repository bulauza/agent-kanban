// タスクの「あとで」: 列から外して置いておき、決めた時刻（なくてもよい）に列へ戻して知らせる
// カードの c.later = { at: 戻す時刻（ミリ秒。null なら手で戻すまで置いておく）, since: 置いた時刻 }
// 画面（renderer.js）とアプリ本体（src/agent.js）の両方から使う
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./i18n').tr);
  else root.Later = factory(function () {
    return root.tr.apply(null, arguments);
  });
})(typeof self !== 'undefined' ? self : this, function (tr) {
  const HOUR = 60 * 60 * 1000;
  const MAX_AHEAD = 366 * 24 * HOUR; // 1年より先は受け付けない（打ち間違い）

  const isParked = (c) => !!(c && c.later && typeof c.later === 'object');

  // あとでに置けないわけ（置けるときは ''）
  function parkError(c) {
    if (!c) return tr('タスクが見つかりません');
    if (c.kind === 'chat') return tr('会話はあとでに置けません');
    if (c.status === 'running' || c.status === 'queued') return tr('実行中・待機中のタスクはあとでに置けません。止めてから置いてください');
    if (c.status === 'done' || c.afterDone) return tr('完了したタスクはあとでに置けません');
    if (c.subtaskOf) return tr('サブタスクはあとでに置けません');
    if (c.subtasks && c.subtasks.phase === 'run') return tr('サブタスクを進めているあいだは、あとでに置けません');
    if (c.relay && (c.relay.waiting || c.relay.branchOf)) return tr('Pipeline の並列の枝を動かしているあいだは、あとでに置けません');
    if (c.mergeQueue) return tr('マージキューに入っているタスクは、あとでに置けません');
    if (!['todo', 'review', 'failed'].includes(c.status)) return tr('このタスクはあとでに置けません');
    return '';
  }

  // 画面から受け取った戻す時刻を整える。null / '' / undefined は「時刻を決めない」。過ぎた時刻・おかしな値は error
  function cleanAt(v, now) {
    if (v === null || v === undefined || v === '') return { at: null };
    const n = Number(v);
    if (!Number.isFinite(n)) return { error: tr('戻す日時が読み取れません') };
    if (n <= now) return { error: tr('戻す日時が過ぎています。これからの日時を選んでください') };
    if (n - now > MAX_AHEAD) return { error: tr('戻す日時は1年以内にしてください') };
    return { at: Math.floor(n) };
  }

  // よく使う戻す時刻（ローカル時刻）。今夜は 19 時より前のときだけ出す
  function presets(now) {
    const d = new Date(now);
    const at = (days, h) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, h, 0, 0, 0).getTime();
    const out = [{ key: 'hour', at: now + HOUR }];
    if (d.getHours() < 19) out.push({ key: 'tonight', at: at(0, 20) });
    out.push({ key: 'tomorrow', at: at(1, 9) });
    const toMonday = ((8 - d.getDay()) % 7) || 7; // 今日が月曜なら来週の月曜
    out.push({ key: 'monday', at: at(toMonday, 9) });
    return out;
  }

  // 時刻になったカード
  function due(cards, now) {
    return (cards || []).filter((c) => isParked(c) && c.later.at && c.later.at <= now);
  }

  // 置き場に出す順: 戻す時刻が近いものから。時刻のないものは後ろに、新しく置いた順
  function parkedList(cards) {
    return (cards || []).filter(isParked).sort((a, b) => {
      const x = a.later.at || Infinity;
      const y = b.later.at || Infinity;
      if (x !== y) return x - y;
      return (b.later.since || 0) - (a.later.since || 0);
    });
  }

  // <input type="datetime-local"> の値（ローカル時刻）と、ミリ秒の行き来
  const pad = (n) => String(n).padStart(2, '0');
  function toInputValue(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fromInputValue(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(s || ''));
    if (!m) return NaN;
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0).getTime();
  }

  return { isParked, parkError, cleanAt, presets, due, parkedList, toInputValue, fromInputValue, MAX_AHEAD };
});
