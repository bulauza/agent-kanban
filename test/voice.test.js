// 音声で指示する: 話した内容を整える（renderer/voice-text.js）と、PC の Whisper で文字にする（src/voice.js）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VoiceText = require('../renderer/voice-text.js');
const voice = require('../src/voice.js');
const PromptLint = require('../renderer/prompt-lint.js');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('言いよどみを除き、空白と句読点を整え、文の終わりに句点を付ける', () => {
  assert.strictEqual(VoiceText.tidy('えーと、あのー、ログイン画面に パスワード 表示ボタンを 付けて'), 'ログイン画面にパスワード表示ボタンを付けて。');
  assert.strictEqual(VoiceText.tidy('えっと えー 設定画面を直す、、。'), '設定画面を直す。');
  assert.strictEqual(VoiceText.tidy('まあ、なんか、テストが通ること'), 'テストが通ること。');
  assert.strictEqual(VoiceText.tidy('um so, uh add a button to the login page'), 'So, add a button to the login page.');
  // 言いよどみだけなら何も残さない
  assert.strictEqual(VoiceText.tidy('えー、あのー'), '');
  assert.strictEqual(VoiceText.tidy(''), '');
  assert.strictEqual(VoiceText.tidy(null), '');
});

test('単語の一部やファイル名は消さない・変えない', () => {
  // 「あの画面」の「あの」は言いよどみではない
  assert.strictEqual(VoiceText.tidy('あの画面のボタンを直して'), 'あの画面のボタンを直して。');
  assert.strictEqual(VoiceText.tidy('その、settings.js を直して'), 'settings.js を直して。');
  assert.strictEqual(VoiceText.tidy('Fix the umbrella icon'), 'Fix the umbrella icon.');
  // 疑問符・閉じかっこで終わるときは句点を足さない
  assert.strictEqual(VoiceText.tidy('これで動く?'), 'これで動く?');
  assert.strictEqual(VoiceText.tidy('「保存」'), '「保存」');
});

test('append は今の文を消さずに後ろへ足す。日本語どうしは続けて、それ以外は改行して足す', () => {
  assert.strictEqual(VoiceText.append('', 'えーと、画面を直す'), '画面を直す。');
  assert.strictEqual(VoiceText.append('画面を直す。', 'えっと、テストも足して'), '画面を直す。テストも足して。');
  assert.strictEqual(VoiceText.append('画面を直す\n', 'テストも足して'), '画面を直す\nテストも足して。');
  assert.strictEqual(VoiceText.append('Fix it', 'テストも足して'), 'Fix it\nテストも足して。');
  // 何も聞き取れなければ元のまま
  assert.strictEqual(VoiceText.append('そのまま ', 'えー'), 'そのまま ');
});

test('整えた文は、そのまま指示の点検にかけられる', () => {
  const text = VoiceText.tidy('えーと、いい感じに直しておいて、あのー、よろしく');
  const ids = PromptLint.check(text).map((x) => x.id);
  assert.ok(ids.includes('done'));
  assert.ok(ids.includes('vague'));
});

test('ブラウザの音声認識の言語は画面の言語から決める（知らなければ日本語）', () => {
  assert.strictEqual(VoiceText.speechLang('ja'), 'ja-JP');
  assert.strictEqual(VoiceText.speechLang('en'), 'en-US');
  assert.strictEqual(VoiceText.speechLang('zh'), 'zh-CN');
  assert.strictEqual(VoiceText.speechLang('xx'), 'ja-JP');
});

// ---- PC: Whisper ----

const fakeResolve = (have) => (cmd) => (have[cmd] ? have[cmd] : null);

test('whisper.cpp を探し、モデルは設定 → 環境変数 → よくある置き場所の順に使う', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-voice-test-'));
  try {
    for (const n of ['ggml-tiny.bin', 'ggml-small.bin', 'ggml-medium.en.bin', 'ggml-silero-v5.1.2.bin', 'notes.txt']) fs.writeFileSync(path.join(tmp, n), 'x');
    const resolve = fakeResolve({ 'whisper-cli': '/bin/whisper-cli', ffmpeg: '/bin/ffmpeg' });
    const info = voice.detect({}, { resolve, env: {}, dirs: [tmp] });
    assert.strictEqual(info.available, true);
    assert.strictEqual(info.engine, 'cpp');
    assert.strictEqual(info.command, '/bin/whisper-cli');
    // 英語専用（.en）と VAD のモデルは選ばず、small を tiny より先に選ぶ
    assert.strictEqual(path.basename(info.model), 'ggml-small.bin');
    // 設定のモデルを優先する
    const mine = path.join(tmp, 'ggml-tiny.bin');
    assert.strictEqual(voice.detect({ whisperModel: mine }, { resolve, env: {}, dirs: [tmp] }).model, mine);
    assert.strictEqual(voice.detect({}, { resolve, env: { WHISPER_MODEL: mine }, dirs: [tmp] }).model, mine);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('足りないもの（Whisper・モデル・ffmpeg）を理由として返す', () => {
  const none = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-voice-none-'));
  try {
    assert.deepStrictEqual(voice.detect({}, { resolve: fakeResolve({ ffmpeg: '/bin/ffmpeg' }), env: {}, dirs: [none] }), { available: false, reason: 'whisper' });
    assert.strictEqual(voice.detect({}, { resolve: fakeResolve({ 'whisper-cli': '/bin/whisper-cli', ffmpeg: '/bin/ffmpeg' }), env: {}, dirs: [none] }).reason, 'model');
    // Python の whisper はモデルを名前で渡す（無ければ small）。ffmpeg が無ければ使えない
    const py = voice.detect({}, { resolve: fakeResolve({ whisper: '/usr/bin/whisper' }), env: {}, dirs: [none] });
    assert.strictEqual(py.engine, 'python');
    assert.strictEqual(py.model, 'small');
    assert.strictEqual(py.reason, 'ffmpeg');
    assert.strictEqual(py.available, false);
    // 設定のコマンドがあればそれを使う
    const set = voice.detect({ whisperPath: '/opt/w/whisper', whisperModel: 'medium' }, { resolve: (c) => (c === 'ffmpeg' || c === '/opt/w/whisper' ? c : null), env: {}, dirs: [none] });
    assert.strictEqual(set.available, true);
    assert.strictEqual(set.command, '/opt/w/whisper');
    assert.strictEqual(set.model, 'medium');
  } finally {
    fs.rmSync(none, { recursive: true, force: true });
  }
});

test('Whisper の引数: 言語を渡し、時刻を付けずに txt に書かせる。知らない言語は auto', () => {
  const cpp = voice.whisperArgs({ engine: 'cpp', model: '/m/ggml-small.bin' }, '/t/voice.wav', '/t/voice', 'ja');
  assert.deepStrictEqual(cpp, ['-m', '/m/ggml-small.bin', '-f', '/t/voice.wav', '-l', 'ja', '-nt', '-np', '-otxt', '-of', '/t/voice']);
  assert.ok(voice.whisperArgs({ engine: 'cpp', model: 'm' }, 'w', 'o', 'xx').includes('auto'));
  const py = voice.whisperArgs({ engine: 'python', model: 'small' }, '/t/voice.wav', '/t/voice', 'en');
  assert.deepStrictEqual(py.slice(0, 7), ['/t/voice.wav', '--model', 'small', '--output_format', 'txt', '--output_dir', '/t']);
  assert.deepStrictEqual(py.slice(-2), ['--language', 'en']);
  assert.ok(!voice.whisperArgs({ engine: 'python', model: 'small' }, 'w', '/t/o', '').includes('--language'));
});

test('transcribe: ffmpeg で wav にしてから Whisper に渡し、書かれた txt から注記を除いて返す。一時フォルダは消す', async () => {
  const calls = [];
  let dir = null;
  const runFn = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === '/bin/ffmpeg') {
      dir = path.dirname(args[args.length - 1]);
      assert.ok(fs.existsSync(path.join(dir, 'input.bin')));
      return { stdout: '' };
    }
    const of = args[args.indexOf('-of') + 1];
    fs.writeFileSync(`${of}.txt`, '[BLANK_AUDIO]\n えーと、設定画面を直して\n');
    return { stdout: '' };
  };
  const detectFn = () => ({ available: true, engine: 'cpp', command: '/bin/whisper-cli', model: '/m/ggml-small.bin', ffmpeg: '/bin/ffmpeg' });
  const text = await voice.transcribe(Buffer.from('webm'), { lang: 'ja', detectFn, runFn });
  assert.strictEqual(text, 'えーと、設定画面を直して');
  assert.strictEqual(calls[0][0], '/bin/ffmpeg');
  assert.deepStrictEqual(calls[0][1].slice(-7), ['-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', path.join(dir, 'voice.wav')]);
  assert.strictEqual(calls[1][0], '/bin/whisper-cli');
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(fs.existsSync(dir), false);
});

test('transcribe: 空・大きすぎる録音、使えない Whisper はエラー', async () => {
  const ok = () => ({ available: true, engine: 'cpp', command: 'w', model: 'm', ffmpeg: 'f' });
  await assert.rejects(voice.transcribe(Buffer.alloc(0), { detectFn: ok, runFn: async () => ({}) }));
  await assert.rejects(voice.transcribe(Buffer.alloc(voice.MAX_AUDIO_BYTES + 1), { detectFn: ok, runFn: async () => ({}) }));
  await assert.rejects(voice.transcribe(Buffer.from('x'), { detectFn: () => ({ available: false, reason: 'whisper' }) }), /whisper unavailable: whisper/);
});

test('cleanOutput は時刻と [音楽] などの注記を除く', () => {
  assert.strictEqual(voice.cleanOutput('[00:00:00.000 --> 00:00:02.000]  画面を直す\n(音楽)'), '画面を直す');
});

// ---- 画面のつなぎ ----

test('デスクトップ: 新しいタスクの指示の欄にマイクのボタンを付け、音声入力の Whisper はこのマシンの設定として ipcMain で受ける', () => {
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('voice-text.js') > 0 && html.indexOf('voice-text.js') < html.indexOf('renderer.js'));
  const r = read('renderer/renderer.js');
  assert.match(r, /bindVoiceInput\(\{ slot: \$\('nVoice'\), input: \$\('nPrompt'\) \}\)/);
  // 足したあとは input を起こす（指示の点検が動く）
  assert.match(r, /input\.dispatchEvent\(new Event\('input'/);
  const main = read('main.js');
  for (const ch of ['voice:status', 'voice:setConfig', 'voice:askMic', 'voice:transcribe']) assert.ok(main.includes(`ipcMain.handle(\n    '${ch}'`), ch);
  // マイクは音だけの求めのときだけ許す
  assert.match(main, /permission === 'media'\) return cb\(wc === win\?\.webContents && micOnlyRequest\(details\)\)/);
  const pre = read('preload.js');
  for (const fn of ['voiceStatus', 'setVoiceConfig', 'askMic', 'transcribe']) assert.ok(pre.includes(`${fn}:`), fn);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.build.mac.extendInfo.NSMicrophoneUsageDescription);
});

test('スマホ: 作成画面に音声入力のボタンと指示の点検を付け、点検と整える処理のスクリプトを返す', () => {
  const html = read('mobile/index.html');
  const order = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(order.indexOf('/similar.js') < order.indexOf('/prompt-lint.js'));
  assert.ok(order.indexOf('/voice-text.js') < order.indexOf('/assets/app.js'));
  const app = read('mobile/assets/app.js');
  assert.match(app, /voiceButton\(prompt\)/);
  assert.match(app, /bindPromptLint\(lintBox, prompt, title/);
  assert.match(app, /window\.SpeechRecognition \|\| window\.webkitSpeechRecognition/);
  const { MobileServer } = require('../src/mobile-server.js');
  const srv = new MobileServer({ invoke: async () => null });
  assert.strictEqual(srv.resolveStatic('/prompt-lint.js'), path.join(root, 'renderer', 'prompt-lint.js'));
  assert.strictEqual(srv.resolveStatic('/voice-text.js'), path.join(root, 'renderer', 'voice-text.js'));
  assert.strictEqual(srv.resolveStatic('/similar.js'), path.join(root, 'src', 'similar.js'));
  // src の他のファイルは返さない
  assert.strictEqual(srv.resolveStatic('/voice.js'), null);
  assert.strictEqual(srv.resolveStatic('/store.js'), null);
});
