// エディタ（VS Code・Cursor・JetBrains）で worktree を開く（src/editors.js）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const editors = require('../src/editors');

test('macOS: /Applications か ~/Applications にあるアプリを見つけ、open -a で開く', () => {
  const apps = new Set(['/Applications/Visual Studio Code.app', '/Users/me/Applications/WebStorm.app', '/Users/me/Applications/JetBrains Toolbox/PyCharm Community Edition.app']);
  const found = editors.detectEditors({ platform: 'darwin', home: '/Users/me', isDir: (p) => apps.has(p), which: () => null });
  assert.deepStrictEqual(found.map((e) => e.id), ['vscode', 'webstorm', 'pycharm']);
  const cmd = editors.openCommand(found[0], '/repo/wt', { platform: 'darwin' });
  assert.deepStrictEqual(cmd, { file: 'open', args: ['-a', '/Applications/Visual Studio Code.app', '/repo/wt'] });
});

test('macOS: アプリがなくても CLI（Homebrew の cursor など）があれば使う', () => {
  const found = editors.detectEditors({ platform: 'darwin', home: '/Users/me', isDir: () => false, which: (c) => (c === 'cursor' ? '/opt/homebrew/bin/cursor' : null) });
  assert.deepStrictEqual(found, [{ id: 'cursor', label: 'Cursor', family: 'cursor', command: '/opt/homebrew/bin/cursor' }]);
  assert.deepStrictEqual(editors.openCommand(found[0], '/w', { platform: 'darwin' }), { file: '/opt/homebrew/bin/cursor', args: ['/w'] });
});

test('Linux: PATH にあるコマンドで開く。JetBrains は Toolbox のスクリプト名も見る', () => {
  const bins = { code: '/usr/bin/code', 'intellij-idea-community': '/snap/bin/intellij-idea-community', goland: '/home/me/.local/share/JetBrains/Toolbox/scripts/goland' };
  const found = editors.detectEditors({ platform: 'linux', which: (c) => bins[c] || null });
  assert.deepStrictEqual(found.map((e) => [e.id, e.family]), [['vscode', 'vscode'], ['idea', 'jetbrains'], ['goland', 'jetbrains']]);
  assert.deepStrictEqual(editors.openCommand(found[1], '/home/me/wt', { platform: 'linux' }), { file: '/snap/bin/intellij-idea-community', args: ['/home/me/wt'] });
});

test('Windows: .cmd はシェルを通し、引数を "…" で囲む。WSL のフォルダは VS Code・Cursor の --remote で開く', () => {
  const wsl = require('../src/wsl');
  const code = { id: 'vscode', command: 'C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd' };
  assert.deepStrictEqual(editors.openCommand(code, 'C:\\work\\wt', { platform: 'win32', parseWslPath: wsl.parseWslPath }), {
    file: '"C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd"',
    args: ['"C:\\work\\wt"'],
    shell: true,
  });
  const r = editors.openCommand(code, '\\\\wsl.localhost\\Ubuntu\\home\\me\\wt', { platform: 'win32', parseWslPath: wsl.parseWslPath });
  assert.deepStrictEqual(r.args, ['"--remote"', '"wsl+Ubuntu"', '"/home/me/wt"']);
  // JetBrains は WSL でも、Windows から見えるパスをそのまま渡す
  const idea = { id: 'idea', command: 'C:\\JetBrains\\bin\\idea64.exe' };
  assert.deepStrictEqual(editors.openCommand(idea, '\\\\wsl.localhost\\Ubuntu\\home\\me\\wt', { platform: 'win32', parseWslPath: wsl.parseWslPath }), { file: 'C:\\JetBrains\\bin\\idea64.exe', args: ['\\\\wsl.localhost\\Ubuntu\\home\\me\\wt'] });
  // cmd.exe で意味が変わる文字を含むパスは開かない
  assert.throws(() => editors.openCommand(code, 'C:\\a%PATH%b', { platform: 'win32' }), /unsafe/);
});

test('知らないエディタ・見つからないエディタはエラー', () => {
  assert.throws(() => editors.openCommand({ id: 'emacs', command: '/usr/bin/emacs' }, '/w'), /unknown editor/);
  assert.throws(() => editors.openCommand({ id: 'vscode' }, '/w'), /not found/);
});

test('画面: タスクの詳細に「エディタで開く」があり、遠隔でホストのタブを見ているときは出さない', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  assert.match(src, /\(c\.worktreePath \|\| isNoGit\(c\)\) && editorButtonHtml\(\)/);
  const fn = src.slice(src.indexOf('function editorButtonHtml()'), src.indexOf('function openInEditor('));
  assert.match(fn, /if \(viewingHost\(\)\) return '';/);
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(preload, /openInEditor: \(id, editor\) => call\('card:openEditor', \{ id, editor \}\)/);
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('locales/editors.js') > 0 && html.indexOf('locales/editors.js') < html.indexOf('renderer.js'));
});

test('エディタの文は、どの言語にも訳がある', () => {
  const I18n = require('../renderer/i18n.js');
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', 'editors.js'), 'utf8');
  const keys = [...src.matchAll(/^ {2}"((?:\\"|[^"])+)": \{/gm)].map((m) => JSON.parse(`"${m[1]}"`));
  assert.ok(keys.length >= 5);
  for (const lang of ['en', 'es', 'fr', 'zh']) {
    I18n.setLanguage(lang);
    for (const k of keys) assert.notStrictEqual(I18n.tr(k), k, `${lang}: ${k}`);
  }
  I18n.setLanguage('ja');
});
