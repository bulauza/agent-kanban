// One execution owns one label. Only the project Codex volume survives disposal.
const { spawn, execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const wsl = require('./wsl');
const { isWin, resolveCommand } = require('./env');
const { tr } = require('../renderer/i18n');

const HOME = '/kanban-codex';
const GIT = '/kanban-git';

function unsupported(feature) {
  return new Error(tr('Dev Container では {feature} を使用できません', { feature }));
}

// A small guard against common mistakes, not a sandbox or a full Docker parser.
function auditMount(mount, key, workspace) {
  const invalid = () => unsupported(key + ' (bind mount)');
  if (!mount || (typeof mount !== 'string' && (typeof mount !== 'object' || Array.isArray(mount)))) throw invalid();
  // Only accept unambiguous fields. Docker also accepts src as an alias for source.
  const fields = Object.create(null);
  const entries = typeof mount === 'string'
    ? mount.split(',').map(part => part.split(/=(.*)/s, 2))
    : Object.entries(mount);
  for (const [name, value] of entries) {
    let field = name.trim().toLowerCase();
    if (field === 'src') field = 'source';
    if (field in fields || field === 'volume-opt' || /[=",\r\n]/.test(name) || /[",\r\n]/.test(value)) throw invalid();
    fields[field] = value;
  }
  const { type, source } = fields;
  if (type === 'bind' && (source === '${localWorkspaceFolder}' || (workspace && source === workspace))) return;
  if (type === 'volume' && (!('source' in fields) || (typeof source === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(source)))) return;
  if (type === 'tmpfs' && !('source' in fields)) return;
  throw invalid();
}

function audit(config, workspace) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw unsupported('devcontainer.json');
  if ('dockerComposeFile' in config || 'service' in config) throw unsupported('Docker Compose');
  if ('initializeCommand' in config) throw unsupported('initializeCommand');
  for (const key of ['securityOpt', 'capAdd']) {
    if (config[key] != null && (!Array.isArray(config[key]) || config[key].length)) throw unsupported(key);
  }
  const args = (config.runArgs || []).join(' ');
  if (/docker\.sock/i.test(JSON.stringify([config.mounts, config.workspaceMount, args]))) throw unsupported('docker.sock');
  const option = args.match(/(?:^|\s)(--(?:security-opt|cap-add|device|volume|mount|env-file|device-cgroup-rule|gpus|runtime))(?=[=\s]|$)/i);
  if (option) throw unsupported(option[1]);
  if ((config.runArgs || []).some(arg => /^-[ditPq]*v/.test(arg))) throw unsupported('-v');
  const namespace = args.match(/(?:^|\s)(--(?:pid|ipc|uts|userns))[=\s]+host\b/i);
  if (namespace) throw unsupported(namespace[1] + '=host');
  if (config.privileged || /(?:^|\s)--privileged\b/i.test(args)) throw unsupported('privileged');
  if (config.mounts != null && !Array.isArray(config.mounts)) throw unsupported('mounts');
  for (const mount of config.mounts || []) auditMount(mount, 'mounts', workspace);
  if (config.workspaceMount != null) auditMount(config.workspaceMount, 'workspaceMount', workspace);
  if (/--net(?:work)?[=\s]+host\b/i.test(args)) throw unsupported('--network=host');
}

function volumeName(repo) {
  return 'kanban-codex-' + createHash('sha256').update(repo).digest('hex').slice(0, 24);
}

class Execution {
  constructor(repo) {
    this.label = 'agent-kanban.run=' + randomUUID();
    this.volume = volumeName(repo);
    this.cli = process.env.AGENT_KANBAN_DEVCONTAINER || 'devcontainer';
    this.docker = process.env.AGENT_KANBAN_DOCKER || 'docker';
    this.done = new Promise((resolve) => { this.resolve = resolve; });
  }

  command(file, args) {
    if (this.w) return wsl.command(this.w.distro, this.cwd, file, args, { path: this.shellPath });
    // npm on Windows installs a .cmd shim. Avoid passing project paths or
    // remote environment values through cmd.exe.
    if (isWin && file === this.cli) {
      const shim = resolveCommand(file);
      if (shim && /\.cmd$/i.test(shim)) {
        const pkg = path.join(path.dirname(shim), 'node_modules', '@devcontainers', 'cli');
        const { bin } = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
        const script = path.resolve(pkg, typeof bin === 'string' ? bin : bin.devcontainer);
        return { file: resolveCommand('node.exe') || 'node.exe', args: [script, ...args] };
      }
    }
    return { file, args };
  }

  async run(file, args, cleanup = false) {
    if (!cleanup && this.cancelled) throw new Error(tr('停止されました'));
    const cmd = this.command(file, args);
    const opts = { windowsHide: true, cwd: this.w ? undefined : this.cwd, timeout: cleanup ? 4000 : 600000, maxBuffer: 4194304, killSignal: 'SIGKILL' };
    return new Promise((resolve, reject) => {
      const child = execFile(cmd.file, cmd.args, opts, (err, stdout, stderr) => {
        if (!cleanup) this.pending = null;
        if (err) reject(new Error(`${file} ${args[0]}: ${(stderr || stdout || err.message).trim().slice(-1500)}`));
        else resolve(stdout.trim());
      });
      if (!cleanup) this.pending = child;
      child.stdin.end();
    });
  }

  async prepare(cwd) {
    this.w = wsl.parseWslPath(cwd);
    this.cwd = this.w?.linux || cwd;
    if (this.w) this.shellPath = await wsl.shellPath(this.w.distro);
    const workspace = ['--workspace-folder', this.cwd, '--id-label', this.label];
    const info = JSON.parse(await this.run(this.cli, ['read-configuration', '--include-merged-configuration', ...workspace]));
    audit(info.configuration, this.cwd);
    audit(info.mergedConfiguration, this.cwd);

    // Absolute worktree pointers break inside the container. Mount the common
    // directory read-only and point Git at this worktree's administrative dir.
    const [common, admin] = (await this.run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'])).split(/\r?\n/);
    const paths = this.w ? path.posix : path;
    const rel = paths.relative(common, admin).split(paths.sep).join('/');
    if (!/^worktrees\/[^/]+$/.test(rel) || common.includes(',')) throw unsupported('git worktree');
    this.gitDir = GIT + '/' + rel;
    // CLI --mount cannot express readonly. Keep the override outside the checkout.
    const temp = this.w && isWin ? wsl.toUnc(this.w.distro, '/tmp') : os.tmpdir();
    this.temp = fs.mkdtempSync(path.join(temp, 'kanban-dev-'));
    const override = path.join(this.temp, 'devcontainer.json');
    const config = { ...info.configuration };
    delete config.configFilePath;
    config.runArgs = [...(config.runArgs || []), '--mount', `type=bind,source=${common},target=${GIT},readonly`];
    // Codex also reads .git directly, ignoring GIT_DIR. Only the default
    // workspace layout reliably puts the checkout root at workspaceFolder.
    const folder = info.workspace?.workspaceFolder;
    if (!config.workspaceMount && !config.workspaceFolder && folder?.startsWith('/') && !/[,"\r\n$]/.test(folder)) {
      const pointer = path.join(this.temp, 'gitfile');
      fs.writeFileSync(pointer, `gitdir: ${this.gitDir}\n`, { mode: 0o644 });
      const source = this.w ? wsl.toLinux(pointer) : pointer;
      config.runArgs.push('--mount', `type=bind,source=${source},target=${folder}/.git,readonly`);
    }
    fs.writeFileSync(override, JSON.stringify(config), { mode: 0o600 });
    this.options = [...workspace, '--override-config', this.w ? wsl.toLinux(override) : override];
    this.started = true;
    const result = JSON.parse(await this.run(this.cli, ['up', ...this.options, '--mount', `type=volume,source=${this.volume},target=${HOME}`]));
    if (result.outcome !== 'success' || !result.remoteWorkspaceFolder?.startsWith('/')) {
      throw new Error(result.message || 'devcontainer up: remoteWorkspaceFolder');
    }
    this.workspace = result.remoteWorkspaceFolder;
  }

  remoteEnv(extraEnv) {
    const env = { ...extraEnv, CODEX_HOME: HOME, GIT_DIR: this.gitDir, GIT_WORK_TREE: this.workspace, GIT_OPTIONAL_LOCKS: '0' };
    // Append to the command-scoped Git config supplied by the caller.
    const count = Number(env.GIT_CONFIG_COUNT ?? 0);
    if (Number.isSafeInteger(count) && count >= 0) {
      env.GIT_CONFIG_COUNT = String(count + 1);
      env[`GIT_CONFIG_KEY_${count}`] = 'safe.directory';
      env[`GIT_CONFIG_VALUE_${count}`] = this.workspace;
    }
    return env;
  }

  spawn(args, extraEnv) {
    if (this.cancelled) throw new Error(tr('停止されました'));
    const env = this.remoteEnv(extraEnv);
    const flags = Object.entries(env).flatMap(([key, value]) => ['--remote-env', key + '=' + value]);
    const cmd = this.command(this.cli, ['exec', ...this.options, ...flags, 'codex', ...args]);
    const child = spawn(cmd.file, cmd.args, { windowsHide: true, cwd: this.w ? undefined : this.cwd });
    // A docker exec descendant can keep the pipes open after the CLI exits.
    // Start removal at exit, then await the same promise on close.
    child.once('exit', () => this.dispose().catch(() => {}));
    child.agentCmd = 'devcontainer exec codex ' + args[0];
    return child;
  }

  stop() {
    this.cancelled = true;
    if (this.pending) this.pending.kill('SIGKILL');
    return this.done;
  }

  dispose() {
    return this.cleanup ||= this.remove().finally(() => this.resolve());
  }

  async remove() {
    try {
      if (!this.started) return;
      const ids = await this.run(this.docker, ['ps', '-aq', '--filter', 'label=' + this.label], true);
      if (ids) await this.run(this.docker, ['rm', '-f', ...ids.split(/\s+/)], true);
    } finally {
      // Windows can hold the override briefly after the CLI exits.
      if (this.temp) fs.rmSync(this.temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
}

module.exports = { Execution, audit, unsupported, volumeName };
