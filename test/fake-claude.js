#!/usr/bin/env node
// テスト用の偽 claude。本物と同じく --mcp-config の MCP サーバーを起動して承認ツールを呼び、
// 許可されたら cwd にファイルを書き、stream-json を出力する。
// --input-format stream-json のときは、stdin の各行をメッセージとして受け取り、
// --replay-user-messages と同じように受け取ったメッセージをそのまま返す。
// 作業中に届いたメッセージ（btw）は、そのターンの返事に含める。
const { spawn } = require('child_process');
const fs = require('fs');
const readline = require('readline');

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
// 受け取った引数は FAKE_ARGS_LOG があればそこに1行ずつ追記する
if (process.env.FAKE_ARGS_LOG) fs.appendFileSync(process.env.FAKE_ARGS_LOG, `${JSON.stringify({ kind: 'claude', args })}\n`);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function askPermission(configPath, toolName, input) {
  const conf = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const [, server] = Object.entries(conf.mcpServers)[0];
  const child = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiters = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      waiters.get(msg.id)?.(msg);
    }
  });
  const rpc = (id, method, params) =>
    new Promise((resolve) => {
      waiters.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '0' } });
  const list = await rpc(2, 'tools/list', {});
  if (list.result.tools[0].name !== 'approve') throw new Error('tool missing');
  const res = await rpc(3, 'tools/call', { name: 'approve', arguments: { tool_name: toolName, input, tool_use_id: 'toolu_1' } });
  child.stdin.end();
  return JSON.parse(res.result.content[0].text);
}

// ---- 入力 ----
const streamIn = opt('--input-format') === 'stream-json';
const inbox = []; // まだ処理していないメッセージ
let inputEnded = false;
let bgPending = 0; // 終わるのを待っているバックグラウンドの作業（本物は、stdin が閉じられても終わるまで待つ）
let wake = null;
const notify = () => {
  if (wake) {
    const w = wake;
    wake = null;
    w();
  }
};
function startInput() {
  if (!streamIn) {
    let all = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (all += c));
    process.stdin.on('end', () => {
      inbox.push(all);
      inputEnded = true;
      notify();
    });
    return;
  }
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((b) => b.text || '').join('');
    if (args.includes('--replay-user-messages')) out({ type: 'user', isReplay: true, message: { role: 'user', content: text } });
    inbox.push(text);
    notify();
  });
  rl.on('close', () => {
    inputEnded = true;
    notify();
  });
}
async function nextMessage() {
  while (!inbox.length) {
    if (inputEnded && !bgPending) return null;
    await new Promise((r) => (wake = r));
  }
  return inbox.shift();
}

// ---- 1ターン分の作業 ----
async function turn(prompt, sessionId) {
  // バックグラウンドの作業が終わった知らせ（本物は task_notification を受けて次のターンを動かす）
  if (prompt === '[bg-done]') {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'bg finished' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'bg finished', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // [bg] があれば、run_in_background のコマンドを動かしてターンを終える（FAKE_BG_MS のあとで終わる）
  if (prompt.includes('[bg]')) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_bg', name: 'Bash', input: { command: 'sleep 1', run_in_background: true } }] } });
    bgPending++;
    out({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bg1', task_type: 'local_bash', description: 'Sleep then echo' }], session_id: sessionId });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_bg', content: 'Command running in background with ID: bg1' }] } });
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'started' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'started', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    setTimeout(() => {
      bgPending--;
      out({ type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id: sessionId });
      inbox.push('[bg-done]');
      notify();
    }, Number(process.env.FAKE_BG_MS || 1500));
    return;
  }
  out({ type: 'assistant', message: { content: [{ type: 'text', text: `了解: ${prompt}` }] } });
  if (process.env.FAKE_SLEEP) await sleep(Number(process.env.FAKE_SLEEP));

  // [ask] があれば、選択肢の質問（AskUserQuestion）をする
  const cfgQ = opt('--mcp-config');
  if (prompt.includes('[ask]') && cfgQ) {
    const qinput = { questions: [
      { question: 'どの色にしますか？', header: '色', multiSelect: false, options: [{ label: '赤', description: '情熱' }, { label: '青', description: '落ち着き' }] },
      { question: '対応する OS は？', header: 'OS', multiSelect: true, options: [{ label: 'Mac', description: '' }, { label: 'Windows', description: '' }] },
    ] };
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: qinput }] } });
    const d = await askPermission(cfgQ, 'AskUserQuestion', qinput);
    const text = d.behavior === 'allow' && d.updatedInput.answers
      ? `Your questions have been answered: ${Object.entries(d.updatedInput.answers).map(([q, a]) => `"${q}"="${a}"`).join(', ')}`
      : 'The user did not answer the questions.';
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_q', content: text }] } });
    prompt += `\n[answers] ${text}`;
  }
  // コンフリクトの解消を頼まれたら、印を消して取り込みを完了する（FAKE_BAD_RESOLVE なら何もしない）
  if (prompt.includes('コンフリクトしているファイル:')) {
    const files = prompt.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim());
    if (!process.env.FAKE_BAD_RESOLVE) {
      const { execFileSync } = require('child_process');
      for (const f of files) {
        const body = fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^(<<<<<<<|=======|>>>>>>>)/.test(l)).join('\n');
        fs.writeFileSync(f, body);
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_e', name: 'Edit', input: { file_path: f } }] } });
      }
      execFileSync('git', ['add', '-A']);
      // rebase の途中なら、コミットせずに rebase を進める
      if (prompt.includes('rebase しようとしたところ')) execFileSync('git', ['-c', 'user.name=f', '-c', 'user.email=f@f', '-c', 'core.editor=true', 'rebase', '--continue']);
      else execFileSync('git', ['-c', 'user.name=f', '-c', 'user.email=f@f', 'commit', '-q', '--no-edit']);
    }
    out({ type: 'result', subtype: 'success', is_error: false, result: '両方の変更を残して解消しました', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // サブタスクの順番を頼まれたら、印とブロックで返す（[serial] なら直列、なければ並列）
  if (prompt.includes('このタスクはサブタスクに分けて進めます')) {
    const keys = [...prompt.matchAll(/^### key: (\S+)/gm)].map((m) => m[1]);
    const serial = prompt.includes('[serial]');
    const items = keys.map((k, i) => ({ key: k, title: k, prompt: k, after: serial && i ? [keys[i - 1]] : [] }));
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `[[SUBTASKS]]\n順番を決めました。\n\n\`\`\`subtasks\n${JSON.stringify(items)}\n\`\`\`` }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: '順番を決めました。', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // [delegate] があれば（作業の委託を頼まれていれば）、1つを codex-astra に、1つを自分で（agent なし）やるサブタスクにして止まる
  if (prompt.includes('[delegate]') && prompt.includes('# 作業の委託')) {
    const items = [{ key: 'api', title: 'API', prompt: 'API を作る', after: [], agent: 'Codex Astra' }, { key: 'ui', title: '画面', prompt: '画面を作る', after: ['api'] }];
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `[[SUBTASKS]]\nAPI は codex-astra に任せます。\n\n\`\`\`subtasks\n${JSON.stringify(items)}\n\`\`\`` }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'API は codex-astra に任せます。', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // [split-me] があれば（サブタスクの提案を頼まれていれば）、2つのサブタスクを提案して止まる
  if (prompt.includes('[split-me]') && prompt.includes('[[SUBTASKS]]')) {
    const items = [{ key: 'api', title: 'API', prompt: 'API を作る [same-file]', after: [] }, { key: 'ui', title: '画面', prompt: '画面を作る [same-file]', after: [] }];
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `[[SUBTASKS]]\n2つに分けると速く進められます。\n1. API\n2. 画面\nこの分け方で、サブタスクにして進めますか？\n\n\`\`\`subtasks\n${JSON.stringify(items)}\n\`\`\`` }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'この分け方で、サブタスクにして進めますか？', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // [vague] があれば（仕様の確認を頼まれていて、まだ答え [spec-ok] をもらっていなければ）、印を付けて質問して止まる
  if (prompt.includes('[vague]') && prompt.includes('[[SPEC_UNCLEAR]]') && !prompt.includes('[spec-ok]')) {
    // [split] なら、質問の本文とフォーム用のブロックを別々のメッセージで返す
    if (prompt.includes('[split]')) {
      out({ type: 'assistant', message: { content: [{ type: 'text', text: '[[SPEC_UNCLEAR]]\n内容が詰まっていないので、開発を開始できません。\n1. 色はどうしますか？' }] } });
      out({ type: 'assistant', message: { content: [{ type: 'text', text: '```spec-questions\n[{"question":"色はどうしますか？","options":[]}]\n```' }] } });
      out({ type: 'result', subtype: 'success', is_error: false, result: '[[SPEC_UNCLEAR]]\n色はどうしますか？\n```spec-questions\n[]\n```', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
      return;
    }
    out({ type: 'assistant', message: { content: [{ type: 'text', text: '[[SPEC_UNCLEAR]]\n内容が詰まっていないので、開発を開始できません。\n1. 対象の画面はどれですか？\n\n```spec-questions\n[{"question":"対象の画面はどれですか？","header":"画面","options":[{"label":"設定画面（おすすめ）","description":"いちばん使われる画面"},{"label":"一覧画面"}]}]\n```' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: '対象の画面はどれですか？', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // [plan] があれば（実装の前に計画を出すよう頼まれていれば）、印を付けた計画を出して止まる（作業の種類も頼まれていれば印を書く）。指摘（[fix]）が来たら直した計画にする
  if (prompt.includes('[plan]') && prompt.includes('[[PLAN]]')) {
    const head = prompt.includes('[fix]') ? '直した計画' : '最初の計画';
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `[[PLAN]]\n## 変えるファイル\n- README.md（${head}）\n## やり方\n- 1行足す\n## 確かめ方\n- npm test\n## 完了の条件\n- README に1行ある\n\nこの計画で進めてよいですか？${prompt.includes('## 作業の種類（モデルの振り分け）') ? `\n\n[[KIND:${process.env.FAKE_KIND || 'small'}]]` : ''}` }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: '[[PLAN]]\nこの計画で進めてよいですか？', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // 作業の種類（モデルの振り分け）を頼まれたら、決まった仕様と [[KIND:…]]（FAKE_KIND、なければ small）を書いて止まる
  if (prompt.includes('## 作業の種類（モデルの振り分け）')) {
    const kind = process.env.FAKE_KIND || 'small';
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `## 決まった仕様\n- そのまま作る\n\n[[KIND:${kind}]]` }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: '決まった仕様', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // [q] があれば、最後に文章で質問して止まる
  // [progress] があれば（進み具合の報告を頼まれていれば）、進み具合の印を付けて返事をする
  if (prompt.includes('[progress]') && prompt.includes('[[PROGRESS:')) {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: '調べ終えました\n[[PROGRESS:40]]\n次は直します' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: '[[PROGRESS:40]]\n直しました', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // [human] があれば（人の作業を書き出すように頼まれていれば）、環境変数を読むコードを書き、人の作業のブロックを付けて返事をする
  if (prompt.includes('[human]') && prompt.includes('```human-tasks')) {
    fs.writeFileSync('config.js', 'module.exports = { key: process.env.NEW_SECRET_KEY, old: process.env.OLD_KEY, stripe: process.env.STRIPE_KEY };\n');
    out({ type: 'assistant', message: { content: [{ type: 'text', text: '作りました。\n\n```human-tasks\n[{"text": "本番の環境変数 STRIPE_KEY を足す", "detail": "Stripe の管理画面から"}, {"text": "Apple の管理画面で設定する"}]\n```' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: '作りました。', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // [checklist] があれば（完了の条件のチェックリストを頼まれていれば）、満たした／未確認と根拠を付けたブロックで返す
  if (prompt.includes('[checklist]') && prompt.includes('```done-checklist')) {
    const items = [
      { item: 'ボタンを押すと保存される', status: 'met', evidence: 'test/save.test.js の「保存できる」' },
      { item: '既存のテストがすべて通る', status: 'met', evidence: 'npm test（120 件すべて通った）' },
      { item: 'スマホの画面でも崩れない', status: 'unverified', evidence: '画面の比較を動かせなかった' },
    ];
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `直しました。\n\n\`\`\`done-checklist\n${JSON.stringify(items)}\n\`\`\`` }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: '直しました。', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  if (prompt.includes('[q]')) {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'どちらの方法で進めますか？\n- A: 速い\n- B: 安全' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'どちらの方法で進めますか？', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // ファイルを書き換えるツールを止められていれば、ファイルを変えず、止められたツールと文章で答えるだけ
  if (args.includes('--disallowedTools')) {
    const i = args.indexOf('--disallowedTools');
    const tools = [];
    for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) tools.push(args[j]);
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `（書き換え禁止: ${tools.join(',')} / 権限モード: ${opt('--permission-mode')}）\n\n\`\`\`sql\nSELECT 1;\n\`\`\`` }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'SELECT 1;', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // 計画モードではファイルを変えず、文章で答えるだけ（本物の claude と同じ）
  if (opt('--permission-mode') === 'plan') {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `（計画モード）${prompt.slice(-200)}` }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: sessionId, total_cost_usd: 0, duration_ms: 10 });
    return;
  }
  // [same-file] があれば、同じファイル（shared.txt）に書く（サブタスク同士のコンフリクトを起こす）
  const file = prompt.includes('[same-file]') ? 'shared.txt' : `out-${Date.now()}-${process.pid}.txt`; // 同じミリ秒に動いても重ならないように
  const input = { command: `echo > ${file}` };
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input }] } });
  const cfg = opt('--mcp-config');
  const decision = cfg ? await askPermission(cfg, 'Bash', input) : { behavior: 'allow', updatedInput: input };
  // 作業中に届いた btw はこのターンに取り込む（本物の claude と同じ）
  const btw = inbox.splice(0);
  if (decision.behavior === 'allow') {
    fs.writeFileSync(file, `${[prompt, ...btw].join('\n')}\n`);
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] } });
  } else {
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: decision.message }] } });
  }
  const extra = btw.length ? ` / btw: ${btw.join(' | ')}` : '';
  out({ type: 'result', subtype: 'success', is_error: false, result: `done (${decision.behavior})${extra}`, session_id: sessionId, total_cost_usd: 0.01, duration_ms: 1200 });
}

(async () => {
  // --output-format text は、ブランチ名を考えてもらうときの1回だけの呼び出し。
  // FAKE_BRANCH_NAME があればそれを返し、FAKE_BRANCH_FAIL なら失敗する。なければ命名規則の行をそのまま返す
  if (opt('--output-format') === 'text') {
    let all = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) all += chunk;
    // 設計の判断の記録（ADR）を頼まれたら、FAKE_ADR（なければ「なし」）を返す
    if (all.includes('設計の判断の記録（ADR）の下書き')) {
      if (process.env.FAKE_ARGS_LOG) fs.appendFileSync(process.env.FAKE_ARGS_LOG, `${JSON.stringify({ kind: 'adr', prompt: all })}\n`);
      process.stdout.write(`${process.env.FAKE_ADR || 'なし'}\n`);
      process.exit(0);
    }
    // リポジトリの地図を頼まれたら、FAKE_MAP（なければ短い地図）を返す
    if (all.includes('このリポジトリの「地図」を書いてください')) {
      if (process.env.FAKE_ARGS_LOG) fs.appendFileSync(process.env.FAKE_ARGS_LOG, `${JSON.stringify({ kind: 'map', prompt: all, cwd: process.cwd() })}\n`);
      if (process.env.FAKE_MAP_FAIL) {
        process.stderr.write('map boom\n');
        process.exit(1);
      }
      process.stdout.write(`${process.env.FAKE_MAP || '# 地図\n\n## 概要\nテスト用のリポジトリです。README.md だけがあります。\n\n## テストのやり方\n```sh\nnpm test\n```'}\n`);
      process.exit(0);
    }
    // 「学んだこと」を頼まれたら、FAKE_LEARN（なければ「なし」）を返す
    if (all.includes('このリポジトリでのはまりどころ')) {
      if (process.env.FAKE_ARGS_LOG) fs.appendFileSync(process.env.FAKE_ARGS_LOG, `${JSON.stringify({ kind: 'learn', prompt: all })}\n`);
      process.stdout.write(`${process.env.FAKE_LEARN || 'なし'}\n`);
      process.exit(0);
    }
    if (process.env.FAKE_BRANCH_FAIL) {
      process.stderr.write('boom\n');
      process.exit(1);
    }
    const lines = all.split('\n');
    const rule = lines[lines.indexOf('## 命名規則') + 1] || '';
    process.stdout.write(`${process.env.FAKE_BRANCH_NAME || `\`${rule.trim()}\``}\n`);
    process.exit(0);
  }
  startInput();
  // --fork-session なら、引き継いだ会話から新しい ID の会話を作る（本物と同じ）
  const resumed = opt('--resume');
  const sessionId = resumed ? (args.includes('--fork-session') ? `fork-of-${resumed}` : resumed) : `sess-new-${process.pid}`;
  out({ type: 'system', subtype: 'init', session_id: sessionId, model: 'fake-model', permissionMode: opt('--permission-mode') });
  // 本物と同じく、stdin が閉じられるまで次のメッセージを待って処理する
  for (;;) {
    const msg = await nextMessage();
    if (msg === null) break;
    await turn(msg, sessionId);
  }
  process.exit(0);
})();
