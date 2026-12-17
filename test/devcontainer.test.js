const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { AgentManager } = require('../src/agent');
const { Store, pickRepoSettings, SHARED_SPEC, switchRepoSettings } = require('../src/store');
const { parseShared } = require('../src/shared-settings');
const { Execution, audit, volumeName } = require('../src/devcontainer');

async function wait(pred, card) {
  const end = Date.now() + 15000;
  while (!pred()) {
    if (Date.now() > end || card?.status === 'failed') assert.fail(JSON.stringify(card?.logs?.slice(-4)) || 'timeout');
    await delay(20);
  }
}

function setup(t, env = {}, settings = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-dc-'));
  const file = (name) => path.join(tmp, name);
  const repo = file('project A');
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init'], { cwd: repo, stdio: 'ignore' });
  const bin = (name, script, pre = '') => {
    if (process.platform === 'win32') {
      const shim = file(name + '.cmd');
      const entry = path.join(__dirname, script);
      fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${entry}" ${pre} %*\r\n`);
      // Execution.command resolves the npm shim to Node directly, including
      // when the same fake handles Docker cleanup.
      if (name === 'devcontainer') {
        const pkg = file('node_modules/@devcontainers/cli');
        fs.mkdirSync(pkg, { recursive: true });
        fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ bin: { devcontainer: entry } }));
      }
      return shim;
    }
    fs.writeFileSync(file(name), `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, script)}" ${pre} "$@"\n`, { mode: 0o755 });
    return file(name);
  };
  const saved = { ...process.env };
  const cli = bin('devcontainer', 'fake-devcontainer.js');
  Object.assign(process.env, { AGENT_KANBAN_DEVCONTAINER: cli, AGENT_KANBAN_DOCKER: cli, FAKE_DC: tmp,
    FAKE_RPC: '1', FAKE_RPC_LOG: file('rpc'), FAKE_ARGS_LOG: file('agents'), ...env });
  const store = new Store(file('board.json'));
  Object.assign(store.settings, { repoPath: repo, enabledAgents: ['codex'], specCheck: false, maxParallel: 2,
    permissionMode: 'default', codexPath: bin('codex', 'fake-agent-cli.js', 'codex'), executionBackend: 'devcontainer', ...settings });
  const agents = new AgentManager(store, { mcpDir: file('mcp'), nodeBin: process.execPath });
  t.after(async () => {
    await agents.shutdown();
    process.env = saved;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const create = () => agents.createTask({ title: 'dc', prompt: 'hello', agent: 'codex' })[0];
  const start = () => {
    const c = create();
    agents.start(c.id);
    return c;
  };
  const read = (name) => fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8').trim().split('\n').map(JSON.parse) : [];
  const live = () => fs.readdirSync(tmp).filter((x) => x.startsWith('agent-kanban.run='));
  return { agents, store, repo, create, start, live, read, file, bin };
}

test('safe.directory uses the remote workspace and preserves existing Git config', () => {
  const execution = new Execution('/repo');
  execution.workspace = '/workspace/project A';
  const defaults = execution.remoteEnv();
  assert.equal(defaults.GIT_CONFIG_COUNT, '1');
  assert.equal(defaults.GIT_CONFIG_KEY_0, 'safe.directory');
  assert.equal(defaults.GIT_CONFIG_VALUE_0, execution.workspace);

  const env = execution.remoteEnv({
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fileMode', GIT_CONFIG_VALUE_0: 'false',
  });
  assert.equal(env.GIT_CONFIG_COUNT, '2');
  assert.equal(env.GIT_CONFIG_KEY_0, 'core.fileMode');
  assert.equal(env.GIT_CONFIG_VALUE_0, 'false');
  assert.equal(env.GIT_CONFIG_KEY_1, 'safe.directory');
  assert.equal(env.GIT_CONFIG_VALUE_1, execution.workspace);
});

test('project default, unknown backend and shared settings', () => {
  assert.equal(pickRepoSettings({}).executionBackend, 'host');
  assert.throws(() => pickRepoSettings({ executionBackend: 'other' }), /other/);
  assert.equal(parseShared('{"executionBackend":"devcontainer"}', SHARED_SPEC).values.executionBackend, undefined);
  assert.notEqual(volumeName('a'), volumeName('b'));
});

test('configuration deny list', () => {
  for (const config of [{ initializeCommand: '' }, { privileged: true }, { dockerComposeFile: ['a'] },
    { runArgs: ['--privileged'] }, { runArgs: ['--network', 'host'] }, { runArgs: ['--net=host'] },
    { mounts: [{ source: '/var/run/docker.sock' }] }, { runArgs: ['-v', '/run/docker.sock:/socket'] }]) {
    assert.throws(() => audit(config), /Dev Container/);
  }
});

test('host task stays on host with another project selected', async (t) => {
  const { create, agents, store, file, read } = setup(t, {}, { executionBackend: 'host', permissionMode: 'plan' });
  const c = create();
  switchRepoSettings(store.settings, file('other'));
  store.settings.executionBackend = 'devcontainer';
  agents.start(c.id);
  await wait(() => c.status === 'review', c);
  assert.deepEqual(read('calls'), []);
  assert.ok(read('agents').at(-1).args.includes('sandbox_mode=read-only'));
});

test('Codex approvals, remote cwd, permissions, environment and cleanup', async (t) => {
  const { create, agents, read, live, repo, file, store } = setup(t);
  agents.rpcReady = () => assert.fail('host probe');
  const c = create();
  switchRepoSettings(store.settings, file('other'));
  assert.equal(store.settings.executionBackend, 'host');
  agents.start(c.id);
  await wait(() => c.permissions[0]?.toolName === 'Bash', c);
  agents.answerPermission(c.id, c.permissions[0].id, 'allow');
  await wait(() => c.permissions[0]?.toolName === 'Edit', c);
  const config = JSON.parse(fs.readFileSync(file(live()[0])));
  const mount = config.runArgs.find(a => a.endsWith('target=/workspace/mock/.git,readonly'));
  const pointer = mount.match(/source=(.*),target=/)[1];
  assert.equal(fs.readFileSync(pointer, 'utf8'), `gitdir: ${agents.executions.get(c.id).gitDir}\n`);
  assert.doesNotMatch(fs.readFileSync(path.join(c.worktreePath, '.git'), 'utf8'), /^gitdir: \/kanban-git\//);
  assert.match(config.runArgs.find(a => a.includes('target=/kanban-git')), /target=\/kanban-git,readonly/);
  agents.answerPermission(c.id, c.permissions[0].id, 'allow');
  await wait(() => c.status === 'review', c);
  assert.equal(fs.existsSync(pointer), false);
  const { params } = read('rpc').find((m) => m.method === 'thread/start');
  assert.equal(params.cwd, '/workspace/mock');
  assert.equal(params.approvalPolicy, 'untrusted');
  assert.equal(params.sandbox, 'danger-full-access');
  const exec = read('calls').find(([op]) => op === 'exec');
  assert.ok(exec.includes('MCP_TOOL_TIMEOUT=86400000'));
  assert.ok(exec.includes('GIT_CONFIG_COUNT=1'));
  assert.ok(exec.includes('GIT_CONFIG_KEY_0=safe.directory'));
  assert.ok(exec.includes('GIT_CONFIG_VALUE_0=/workspace/mock'));
  assert.ok(exec.includes('CODEX_HOME=/kanban-codex'));
  assert.ok(read('calls').flat().some((s) => s.includes(volumeName(repo))));
  assert.deepEqual(live(), []);
});

for (const flow of ['ask', 'btw']) test('app-server ' + flow, async (t) => {
  const { start, agents, read } = setup(t, { FAKE_RPC_FLOW: flow });
  const c = start();
  if (flow === 'ask') {
    await wait(() => c.questions?.length, c);
    agents.answerQuestion(c.id, c.questions[0].id, { 'どの色？': '赤' });
  } else {
    await wait(() => read('rpc').some((m) => m.method === 'turn/start'), c);
    await delay(100);
    agents.btw(c.id, '追加');
  }
  await wait(() => c.status === 'review', c);
  assert.match(c.lastText, flow === 'ask' ? /赤/ : /追加/);
});

for (const env of [{ FAKE_UP: 'fail' }, { AGENT_KANBAN_DEVCONTAINER: '/missing/devcontainer' }]) {
  test('failed startup advances queue ' + JSON.stringify(env), async (t) => {
    const { start, live, read, agents } = setup(t, env, { maxParallel: 1, permissionMode: 'acceptEdits' });
    const a = start();
    const b = start();
    agents.on('changed', (id) => {
      if (id !== a.id || a.status !== 'failed') return;
      delete process.env.FAKE_UP;
      process.env.AGENT_KANBAN_DEVCONTAINER = process.env.AGENT_KANBAN_DOCKER;
    });
    await wait(() => a.status === 'failed');
    assert.match(a.error, /up failed|ENOENT/);
    assert.match(a.pendingPrompt, /hello/);
    for (const tool of ['Bash', 'Edit']) {
      await wait(() => b.permissions[0]?.toolName === tool, b);
      agents.answerPermission(b.id, b.permissions[0].id, 'allow');
    }
    await wait(() => b.status === 'review', b);
    const { params } = read('rpc').find(m => m.method === 'thread/start');
    assert.equal(params.sandbox, 'danger-full-access');
    assert.equal(params.approvalPolicy, 'on-request');
    assert.equal(read('agents').length, 1);
    assert.ok(read('calls').some((args) => args.includes('codex') && args.includes('app-server')));
    assert.deepEqual(live(), []);
  });
}

test('unsupported requests retain pending instructions', async (t) => {
  const { create, agents, read } = setup(t, { FAKE_CONFIG: '{"dockerComposeFile":"compose.yml"}' });
  for (const patch of [{ kind: 'chat' }, { afterDone: true }, { noGit: true }, { agent: 'claude' },
    { permissionMode: 'bypassPermissions' }, { pendingAttachments: [{ name: 'a' }] }, {}]) {
    const c = Object.assign(create(), { pendingPrompt: 'keep' }, patch);
    await assert.rejects(agents.launch(c), /Dev Container/);
    assert.equal(c.pendingPrompt, 'keep');
    if (patch.pendingAttachments) assert.equal(c.pendingAttachments, patch.pendingAttachments);
  }
  assert.deepEqual(read('calls').map(([op]) => op), ['read-configuration']);
});

for (const stage of ['up', 'run']) for (const action of ['stop', 'stopAll', 'discard', 'shutdown']) {
  test(action + ' during ' + stage, async (t) => {
    const { agents, start, live, read } = setup(t, stage === 'up' ? { FAKE_UP: 'wait' } : {});
    const c = start();
    await wait(() => stage === 'up' ? live().length : c.permissions.length, c);
    const execution = agents.executions.get(c.id);
    if (action === 'shutdown' || action === 'stopAll') await agents[action]();
    else await agents[action](c.id);
    await wait(() => !agents.executions.has(c.id) && !agents.procs.has(c.id));
    await execution.dispose();
    assert.deepEqual(live(), []);
    assert.equal(read('calls').filter(([op]) => op === 'rm').length, 1);
  });
}

test('parallel runs have distinct owners', async (t) => {
  const { agents, start, live } = setup(t);
  const a = start();
  const b = start();
  await wait(() => a.permissions.length && b.permissions.length);
  assert.equal(live().length, 2);
  agents.stop(a.id);
  await wait(() => a.status === 'review');
  assert.deepEqual(live(), [agents.executions.get(b.id).label]);
  await agents.shutdown();
  assert.deepEqual(live(), []);
});

test('container app-server errors never retry exec or a host CLI', async (t) => {
  const { start, read, live, store, repo } = setup(t, { FAKE_RPC: '' });
  assert.throws(() => store.setRepoSettings(repo, { executionBackend: 'bad' }), /bad/);
  assert.equal(store.settings.executionBackend, 'devcontainer');
  const c = start();
  await wait(() => c.status === 'failed');
  assert.match(c.error, /devcontainer exec codex app-server/);
  assert.equal(read('calls').filter(([op]) => op === 'exec').length, 1);
  assert.deepEqual(read('agents'), []);
  assert.deepEqual(live(), []);
});

test('shutdown while preparing preserves the unsent follow-up on restart', async (t) => {
  const { create, agents, live, file } = setup(t, { FAKE_UP: 'wait' });
  const c = create();
  agents.enqueue(c, 'follow up');
  await wait(() => live().length, c);
  await agents.shutdown();
  const restored = new Store(file('board.json'));
  const manager = new AgentManager(restored, { mcpDir: file('mcp') });
  manager.recoverInterrupted();
  assert.equal(restored.card(c.id).interrupted.prompt, 'follow up');
  restored.flush();
});

test('WSL tooling stays in the worktree distro', async (t) => {
  const { repo, file, bin, read, live } = setup(t);
  if (process.platform === 'win32') {
    // No real WSL share or bash on Windows. Inspect the generated wsl.exe
    // invocation without opening a UNC path or running a .cmd via execFile.
    const execution = new Execution(repo);
    execution.w = { distro: 'DevTest' };
    execution.cwd = '/linked tree';
    for (const op of ['read-configuration', 'up', 'exec', 'ps', 'rm']) {
      const { args } = execution.command(['ps', 'rm'].includes(op) ? 'docker' : 'devcontainer', [op]);
      assert.deepEqual(args.slice(0, 5), ['-d', 'DevTest', '--cd', '/linked tree', '--exec']);
      assert.equal(args.at(-1), op);
    }
    return;
  }
  process.env.AGENT_KANBAN_WSL = bin('wsl', 'fake-wsl.js');
  process.env.FAKE_WSL_LOG = file('wsl.log');
  const cwd = file('linked tree');
  execFileSync('git', ['worktree', 'add', '--detach', cwd], { cwd: repo, stdio: 'ignore' });
  const execution = new Execution(repo);
  try {
    await execution.prepare('//wsl.localhost/DevTest' + cwd);
    const child = execution.spawn(['exec', '--json', '-'], { PORT: '3210' });
    child.stdin.end('hello');
    child.stdout.resume();
    const [code] = await require('node:events').once(child, 'close');
    assert.equal(code, 0);
  } finally {
    await execution.dispose();
  }
  assert.deepEqual(live(), []);
  const calls = read('wsl.log').filter((c) => c.cwd !== '/');
  assert.equal(calls.length, 6);
  for (const c of calls) {
    assert.deepEqual(c.seen, ['distro=DevTest']);
    assert.equal(c.cwd, cwd);
  }
  assert.ok(calls.some((c) => c.rest.includes('PORT=3210')));
});

test('deny capability, security, device and host namespace overrides', () => {
  audit({ securityOpt: [], capAdd: [], runArgs: ['--ipc=private'] });
  for (const key of ['securityOpt', 'capAdd']) assert.throws(() => audit({ [key]: ['x'] }), new RegExp(key));
  for (const flag of ['security-opt', 'cap-add', 'device', 'pid', 'ipc', 'uts', 'userns']) {
    for (const runArgs of [[`--${flag}=host`], [`--${flag}`, 'host']]) {
      assert.throws(() => audit({ runArgs }), new RegExp(flag));
    }
  }
});

test('merged configuration is checked before up', async (t) => {
  const { agents, create, read } = setup(t, { FAKE_MERGED: '{"capAdd":["NET_ADMIN"]}' });
  await assert.rejects(agents.launch(create()), /capAdd/);
  assert.deepEqual(read('calls').map(a => a[0]), ['read-configuration']);
});

test('plan and read-only stages fail before container setup', async (t) => {
  const { agents, create, read, store } = setup(t);
  const parent = Object.assign(create(), { permissionMode: 'plan' });
  for (const c of [parent, Object.assign(create(), { readOnly: true, noGit: true }),
    Object.assign(create(), { relay: { branchOf: { parent: parent.id } } })]) {
    await assert.rejects(agents.launch(c), /plan/);
  }
  store.settings.permissionMode = 'plan';
  await assert.rejects(agents.launch(create()), /plan/);
  assert.deepEqual(read('calls'), []);
});

test('container exec and resume preserve approval policy', () => {
  const { buildArgs } = require('../src/providers');
  for (const [mode, policy] of [['default', 'untrusted'], ['acceptEdits', 'on-request']]) {
    for (const sessionId of [null, 'abc']) {
      const args = buildArgs('codex', { mode, sessionId, devcontainer: true });
      assert.ok(args.includes('sandbox_mode=danger-full-access'));
      assert.ok(args.includes('approval_policy=' + policy));
      assert.ok(!buildArgs('codex', { mode, sessionId }).includes('sandbox_mode=danger-full-access'));
    }
  }
  for (const mode of ['plan', 'bypassPermissions']) assert.throws(() => buildArgs('codex', { mode, devcontainer: true }), /Dev Container/);
});

test('only bind the workspace root and allow ordinary volumes', () => {
  const workspace = '/work/task';
  audit({
    workspaceMount: 'source=${localWorkspaceFolder},target=/workspace,type=bind',
    mounts: [
      { type: 'bind', source: workspace, target: '/project' },
      'type=volume,src=deps-cache,target=/deps,readonly',
      { type: 'volume', target: '/cache' },
      'type=tmpfs,target=/tmp',
    ],
  }, workspace);
  audit({ workspaceMount: 'type=bind,src=/work/task,dst=/repo' }, workspace);
  for (const mount of [
    'type=bind,source=/etc,target=/data,readonly',
    { type: 'bind', source: '/work/task/../other', target: '/data' },
    'type=bind,src=${localWorkspaceFolder}/.ssh,target=/data',
    'source=/etc,target=/data',
    'type=bind,source=/work/task,src=/etc,target=/data',
    'type=bind,source=/etc,type=volume,target=/data',
    'type=volume,source=cache,volume-opt=device=/etc,target=/data',
  ]) {
    assert.throws(() => audit({ mounts: [mount] }, workspace), /mounts/);
    assert.throws(() => audit({ workspaceMount: mount }, workspace), /workspaceMount/);
  }
  assert.throws(() => audit({ mounts: ['type=volume,target=/docker.sock'] }), /docker\.sock/);
});

test('reject host access options in runArgs with separate and attached values', () => {
  for (const flag of ['-v', '--volume', '--mount', '--env-file', '--device-cgroup-rule', '--gpus', '--runtime']) {
    for (const runArgs of [[flag, 'value'], [flag + '=value']]) {
      assert.throws(() => audit({ runArgs }), new RegExp(flag));
    }
  }
  for (const arg of ['-v/etc:/data', '-itv/etc:/data']) assert.throws(() => audit({ runArgs: [arg] }), /-v/);
  audit({ runArgs: ['-it', '--env', 'NAME=value', '--network=bridge'] });
});
