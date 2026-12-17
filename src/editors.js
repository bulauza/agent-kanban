// タスクの worktree をエディタ（VS Code・Cursor・JetBrains の IDE）で開く
//
// - macOS: アプリ（/Applications か ~/Applications の .app）を `open -a <アプリ> <フォルダ>` で開く
// - Windows・Linux: エディタの CLI（code・cursor・idea など。JetBrains Toolbox のシェルスクリプトも含む）に、フォルダを渡す
// - Windows で WSL のフォルダを開くとき、VS Code・Cursor は `--remote wsl+<ディストロ> <Linux のパス>` で開く
//   （Windows 側のエディタで \\wsl.localhost\… を開くと、拡張機能や git が Windows 側で動いてしまうため）
const fs = require('fs');
const os = require('os');
const path = require('path');

// apps: macOS のアプリの名前（先に見つかったものを使う）。cli: Windows・Linux のコマンド名
const EDITORS = [
  { id: 'vscode', label: 'VS Code', family: 'vscode', apps: ['Visual Studio Code', 'Visual Studio Code - Insiders'], cli: ['code', 'code-insiders'], wslRemote: true },
  { id: 'cursor', label: 'Cursor', family: 'cursor', apps: ['Cursor'], cli: ['cursor'], wslRemote: true },
  { id: 'idea', label: 'IntelliJ IDEA', family: 'jetbrains', apps: ['IntelliJ IDEA', 'IntelliJ IDEA Ultimate', 'IntelliJ IDEA CE', 'IntelliJ IDEA Community Edition'], cli: ['idea', 'idea64', 'intellij-idea-ultimate', 'intellij-idea-community'] },
  { id: 'webstorm', label: 'WebStorm', family: 'jetbrains', apps: ['WebStorm'], cli: ['webstorm', 'webstorm64'] },
  { id: 'pycharm', label: 'PyCharm', family: 'jetbrains', apps: ['PyCharm', 'PyCharm Professional Edition', 'PyCharm CE', 'PyCharm Community Edition'], cli: ['pycharm', 'pycharm64', 'pycharm-professional', 'pycharm-community'] },
  { id: 'goland', label: 'GoLand', family: 'jetbrains', apps: ['GoLand'], cli: ['goland', 'goland64'] },
  { id: 'phpstorm', label: 'PhpStorm', family: 'jetbrains', apps: ['PhpStorm'], cli: ['phpstorm', 'phpstorm64'] },
  { id: 'rubymine', label: 'RubyMine', family: 'jetbrains', apps: ['RubyMine'], cli: ['rubymine', 'rubymine64'] },
  { id: 'clion', label: 'CLion', family: 'jetbrains', apps: ['CLion'], cli: ['clion', 'clion64'] },
  { id: 'rider', label: 'Rider', family: 'jetbrains', apps: ['Rider'], cli: ['rider', 'rider64'] },
  { id: 'rustrover', label: 'RustRover', family: 'jetbrains', apps: ['RustRover'], cli: ['rustrover', 'rustrover64'] },
  { id: 'fleet', label: 'Fleet', family: 'jetbrains', apps: ['Fleet'], cli: ['fleet'] },
];

const EDITOR_IDS = EDITORS.map((e) => e.id);

function editorById(id) {
  return EDITORS.find((e) => e.id === id) || null;
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * このマシンで使えるエディタを探す
 * @param {object} [o]
 * @param {string} [o.platform]
 * @param {(cmd: string) => string|null} [o.which]  コマンドのフルパス（見つからなければ null）
 * @param {(p: string) => boolean} [o.isDir]
 * @param {string} [o.home]
 * @returns {Array<{ id: string, label: string, family: string, app?: string, command?: string }>}
 */
function detectEditors({ platform = process.platform, which = () => null, isDir: dirExists = isDir, home = os.homedir() } = {}) {
  const found = [];
  for (const e of EDITORS) {
    if (platform === 'darwin') {
      const roots = ['/Applications', path.join(home, 'Applications'), path.join(home, 'Applications', 'JetBrains Toolbox')];
      let app = null;
      for (const name of e.apps) {
        const hit = roots.map((r) => path.posix.join(r, `${name}.app`)).find((p) => dirExists(p));
        if (hit) {
          app = hit;
          break;
        }
      }
      // アプリが無くても CLI があれば使う（Homebrew で入れた code など）
      const cmd = app ? null : e.cli.map((c) => which(c)).find(Boolean);
      if (app) found.push({ id: e.id, label: e.label, family: e.family, app });
      else if (cmd) found.push({ id: e.id, label: e.label, family: e.family, command: cmd });
      continue;
    }
    const cmd = e.cli.map((c) => which(c)).find(Boolean);
    if (cmd) found.push({ id: e.id, label: e.label, family: e.family, command: cmd });
  }
  return found;
}

// Windows の .cmd・.bat はシェル（cmd.exe）を通さないと動かない。引数は "…" で囲む
// （" と % は cmd.exe で意味が変わるので、含むパスは開かない）
function winShellArg(a) {
  const s = String(a);
  if (/["%\r\n]/.test(s)) throw new Error(`unsafe path for cmd.exe: ${s}`);
  return `"${s}"`;
}

/**
 * エディタでフォルダを開くコマンドを組み立てる
 * @param {{ id: string, app?: string, command?: string }} found  detectEditors で見つけたもの
 * @param {string} dir 開くフォルダ
 * @param {object} [o]
 * @param {string} [o.platform]
 * @param {(p: string) => ({ distro: string, linux: string }|null)} [o.parseWslPath]
 * @returns {{ file: string, args: string[], shell?: boolean }}
 */
function openCommand(found, dir, { platform = process.platform, parseWslPath = () => null } = {}) {
  const def = editorById(found && found.id);
  if (!def) throw new Error(`unknown editor: ${found && found.id}`);
  if (!dir) throw new Error('no folder');
  if (found.app) return { file: 'open', args: ['-a', found.app, dir] };
  if (!found.command) throw new Error(`editor not found: ${def.label}`);
  let args = [dir];
  const w = platform === 'win32' && def.wslRemote ? parseWslPath(dir) : null;
  if (w) args = ['--remote', `wsl+${w.distro}`, w.linux];
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(found.command)) {
    return { file: winShellArg(found.command), args: args.map(winShellArg), shell: true };
  }
  return { file: found.command, args };
}

module.exports = { EDITORS, EDITOR_IDS, editorById, detectEditors, openCommand };
