'use strict';
// 音声で指示する（PC）: 録音した声を、この PC に入っている Whisper で文字にする。
// Electron ではブラウザの音声認識（Web Speech API）が動かないので、レンダラが録った音（webm など）を受け取り、
// ffmpeg で 16kHz・モノラルの wav に変えてから Whisper に渡す。声は PC の外には出さない。
// - whisper.cpp（whisper-cli / whisper-cpp）: モデル（ggml-*.bin）が要る。設定・WHISPER_MODEL・よくある置き場所から探す
// - Python の whisper（openai-whisper）: モデルは名前で渡す（初回は whisper が自分でダウンロードする）
// 見つからないときは、レンダラがマイクのボタンを出さずに OS の音声入力を案内する。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { resolveCommand } = require('./env');

const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // 録音の上限（数分ぶんの webm より十分大きい）
const TIMEOUT_MS = 3 * 60 * 1000;
const PY_DEFAULT_MODEL = 'small'; // Python の whisper で、モデルの指定が無いときに使う（日本語でも実用になる大きさ）
// whisper.cpp のモデルを選ぶ順（精度と速さの兼ね合い。見つかったものから）
const CPP_MODEL_ORDER = ['large-v3-turbo', 'medium', 'small', 'base', 'large-v3', 'large', 'tiny'];
const LANGS = new Set(['ja', 'en', 'es', 'fr', 'zh']);

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// whisper.cpp のモデルを置きがちな場所
function modelDirs(env = process.env, home = os.homedir()) {
  const dirs = [
    path.join(home, '.cache', 'whisper.cpp'),
    path.join(home, '.cache', 'whisper-cpp'),
    path.join(home, '.cache', 'whisper'),
    path.join(home, '.local', 'share', 'whisper.cpp'),
    path.join(home, '.local', 'share', 'whisper-cpp'),
    path.join(home, 'whisper.cpp', 'models'),
    path.join(home, 'models'),
    '/opt/homebrew/share/whisper-cpp',
    '/opt/homebrew/share/whisper.cpp',
    '/usr/local/share/whisper-cpp',
    '/usr/local/share/whisper.cpp',
    '/usr/share/whisper.cpp',
  ];
  if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'whisper.cpp'), path.join(env.LOCALAPPDATA, 'whisper-cpp'));
  return dirs;
}

/** ggml-*.bin の名前から、選ぶ順の番号（小さいほど先） */
function modelRank(file) {
  const m = /^ggml-(.+?)(?:\.en)?(?:-q\w+)?\.bin$/i.exec(path.basename(file));
  if (!m) return Infinity;
  const i = CPP_MODEL_ORDER.indexOf(m[1].toLowerCase());
  // 英語専用（.en）は日本語が読めないので後回しにする
  const enOnly = /\.en(?:-q\w+)?\.bin$/i.test(file) ? 100 : 0;
  return (i < 0 ? CPP_MODEL_ORDER.length : i) + enOnly;
}

function findCppModel({ setting, env = process.env, home = os.homedir(), dirs } = {}) {
  for (const p of [setting, env.WHISPER_MODEL, env.WHISPER_CPP_MODEL]) if (p && isFile(p)) return p;
  const found = [];
  for (const dir of dirs || modelDirs(env, home)) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) if (/^ggml-.+\.bin$/i.test(n) && !/silero|vad/i.test(n)) found.push(path.join(dir, n));
  }
  found.sort((a, b) => modelRank(a) - modelRank(b));
  return found[0] || null;
}

/** コマンドの名前・パスから、whisper.cpp か Python の whisper かを決める */
function engineOf(cmd) {
  const base = path.basename(String(cmd || '')).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  return base === 'whisper' ? 'python' : 'cpp';
}

/**
 * 使える Whisper を探す
 * @param {{whisperPath?: string, whisperModel?: string}} settings
 * @returns {{available: boolean, engine?: 'cpp'|'python', command?: string, model?: string, ffmpeg?: string, reason?: 'whisper'|'model'|'ffmpeg'}}
 */
function detect(settings = {}, { resolve = resolveCommand, env = process.env, home = os.homedir(), dirs } = {}) {
  const want = String(settings.whisperPath || '').trim();
  const command = want ? resolve(want) : resolve('whisper-cli') || resolve('whisper-cpp') || resolve('whisper');
  if (!command) return { available: false, reason: 'whisper' };
  const engine = engineOf(command);
  const ffmpeg = resolve('ffmpeg');
  const modelSetting = String(settings.whisperModel || '').trim();
  let model;
  if (engine === 'cpp') {
    model = findCppModel({ setting: modelSetting, env, home, dirs });
    if (!model) return { available: false, reason: 'model', engine, command };
  } else {
    model = modelSetting || PY_DEFAULT_MODEL;
  }
  if (!ffmpeg) return { available: false, reason: 'ffmpeg', engine, command, model };
  return { available: true, engine, command, model, ffmpeg };
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const tail = String(stderr || '').trim().split('\n').slice(-3).join('\n');
        reject(new Error(`${path.basename(cmd)}: ${tail || err.message}`));
      } else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/** Whisper に渡す引数（テストから見るために分けておく） */
function whisperArgs(info, wav, outBase, lang) {
  const l = LANGS.has(lang) ? lang : 'auto';
  if (info.engine === 'cpp') return ['-m', info.model, '-f', wav, '-l', l, '-nt', '-np', '-otxt', '-of', outBase];
  const args = [wav, '--model', info.model, '--output_format', 'txt', '--output_dir', path.dirname(outBase), '--fp16', 'False', '--verbose', 'False'];
  if (l !== 'auto') args.push('--language', l);
  return args;
}

/** Whisper の書いた文から、時刻・[音楽] などの注記を除く */
function cleanOutput(text) {
  return String(text || '')
    .replace(/^\s*\[\d[\d:.]*\s*-->\s*[\d:.]+\]\s*/gm, '')
    .replace(/\[(?:BLANK_AUDIO|MUSIC|音楽|拍手|笑)\]|\((?:music|音楽|拍手|笑)\)|（(?:音楽|拍手|笑)）/gi, '')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/**
 * 録音を文字にする
 * @param {Buffer} audio 録音（webm / ogg / mp4 / wav など、ffmpeg が読めるもの）
 * @param {{settings?: object, lang?: string, detectFn?: Function, runFn?: Function}} opts
 * @returns {Promise<string>} 文字にした内容（整える前）
 */
async function transcribe(audio, { settings = {}, lang = '', detectFn = detect, runFn = run } = {}) {
  if (!Buffer.isBuffer(audio) || !audio.length) throw new Error('empty audio');
  if (audio.length > MAX_AUDIO_BYTES) throw new Error('audio too large');
  const info = detectFn(settings);
  if (!info.available) throw new Error(`whisper unavailable: ${info.reason}`);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'wk-voice-'));
  try {
    const input = path.join(dir, 'input.bin');
    const wav = path.join(dir, 'voice.wav');
    const outBase = path.join(dir, 'voice');
    await fs.promises.writeFile(input, audio);
    await runFn(info.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
    const { stdout } = await runFn(info.command, whisperArgs(info, wav, outBase, lang), { cwd: dir });
    let text = '';
    try {
      text = await fs.promises.readFile(`${outBase}.txt`, 'utf8');
    } catch {
      text = stdout; // 古い whisper.cpp は -otxt が無く、標準出力に書く
    }
    return cleanOutput(text);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { detect, transcribe, findCppModel, modelRank, engineOf, whisperArgs, cleanOutput, MAX_AUDIO_BYTES };
