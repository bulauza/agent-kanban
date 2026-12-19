// A file per label models Docker state, including partial starts.
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const dir = process.env.FAKE_DC;
const option = (name) => args[args.indexOf(name) + 1];
const id = (option('--filter') || '').replace(/^label=/, '');
const label = option('--id-label');
const state = (name) => path.join(dir, name);
fs.appendFileSync(state('calls'), JSON.stringify(args) + '\n');
switch (args[0]) {
  case 'read-configuration':
    console.log(JSON.stringify({ workspace: { workspaceFolder: '/workspace/mock' },
      configuration: JSON.parse(process.env.FAKE_CONFIG || '{}'),
      mergedConfiguration: args.includes('--include-merged-configuration') ? JSON.parse(process.env.FAKE_MERGED || '{}') : undefined }));
    break;
  case 'up':
    fs.writeFileSync(state(label), fs.readFileSync(option('--override-config')));
    if (process.env.FAKE_UP === 'wait') setInterval(() => {}, 1000);
    else if (process.env.FAKE_UP === 'fail') {
      console.error('up failed');
      process.exitCode = 1;
    } else console.log(JSON.stringify({ outcome: 'success', remoteWorkspaceFolder: '/workspace/mock' }));
    break;
  case 'exec':
    if (!fs.existsSync(state(label))) process.exit(2);
    process.argv = [process.execPath, __filename, ...args.slice(args.indexOf('codex'))];
    require('./fake-agent-cli');
    break;
  case 'ps':
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith('agent-kanban.run=') && (!args.includes('--filter') || name === id)) console.log(name);
    }
    break;
  case 'rm':
    for (const name of args.slice(2)) fs.unlinkSync(state(name));
    break;
  default:
    process.exit(3);
}
