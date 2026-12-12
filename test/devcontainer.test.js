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
    fs.rmSync(tmp, { recursive: true, force: true });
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
  assert.equal(read('agents').at(-1).args[0], 'exec');
});

test('Codex approvals, remote cwd, permissions, environment and cleanup', async (t) => {
  const { create, agents, read, live, repo, file, store } = setup(t);
  agents.rpcReady = () => assert.fail('host probe');
  const c = create();
  switchRepoSettings(store.settings, file('other'));
  assert.equal(store.settings.executionBackend, 'host');
  agents.start(c.id);
  for (const tool of ['Bash', 'Edit']) {
    await wait(() => c.permissions[0]?.toolName === tool, c);
    agents.answerPermission(c.id, c.permissions[0].id, 'allow');
  }
  const config = JSON.parse(fs.readFileSync(file(live()[0])));
  assert.match(config.runArgs.at(-1), /target=\/kanban-git,readonly/);
  await wait(() => c.status === 'review', c);
  const { params } = read('rpc').find((m) => m.method === 'thread/start');
  assert.equal(params.cwd, '/workspace/mock');
  assert.equal(params.approvalPolicy, 'untrusted');
  assert.equal(params.sandbox, 'workspace-write');
  const exec = read('calls').find(([op]) => op === 'exec');
  assert.ok(exec.includes('MCP_TOOL_TIMEOUT=86400000'));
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
    const { start, live, read, agents } = setup(t, env, { maxParallel: 1, permissionMode: 'plan' });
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
    await wait(() => b.status === 'review', b);
    assert.equal(read('agents').length, 1);
    assert.ok(read('calls').some((args) => args.includes('codex') && args.includes('exec')));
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
