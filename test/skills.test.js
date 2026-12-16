// スキルの一覧と、スキルを付けて実行する流れ
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listSkills, withSkill, parseFrontmatter } = require('../src/skills');

function skill(dir, name, fm) {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, name, 'SKILL.md'), `---\n${fm}\n---\n本文\n`);
}

test('SKILL.md の先頭（name / description）を読む', () => {
  assert.deepStrictEqual(parseFrontmatter('---\nname: a\ndescription: "説明です"\n---\nx'), { name: 'a', description: '説明です' });
  assert.deepStrictEqual(parseFrontmatter('---\nname: b\ndescription: >\n  1行目\n  2行目\n---\n'), { name: 'b', description: '1行目 2行目' });
  assert.deepStrictEqual(parseFrontmatter('見出しなし'), {});
  assert.strictEqual(withSkill('review', '見て'), '/review 見て');
  assert.strictEqual(withSkill('/review', '見て'), '/review 見て');
  assert.strictEqual(withSkill(null, '見て'), '見て');
});

test('プロジェクト・自分用・プラグインのスキルを集める', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-skill-'));
  const repo = path.join(tmp, 'repo');
  const cfg = path.join(tmp, 'cfg');
  skill(path.join(repo, '.claude', 'skills'), 'deploy', 'name: deploy\ndescription: 本番に出す');
  skill(path.join(repo, '.claude', 'skills'), 'shared', 'name: shared\ndescription: プロジェクト版');
  skill(path.join(cfg, 'skills'), 'shared', 'name: shared\ndescription: 自分用（プロジェクトが優先）');
  skill(path.join(cfg, 'skills'), 'notes', 'name: notes\ndescription: メモを書く');
  skill(path.join(cfg, 'skills'), 'internal', 'name: internal\ndescription: 内部用\nuser-invocable: false');
  const p1 = path.join(tmp, 'plugins', 'p1');
  const p2 = path.join(tmp, 'plugins', 'p2');
  skill(path.join(p1, 'skills'), 'lint', 'name: lint\ndescription: 整形');
  skill(path.join(p2, 'skills'), 'off', 'name: off\ndescription: 無効なプラグイン');
  fs.mkdirSync(path.join(cfg, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'tools@mkt': [{ installPath: p1 }], 'old@mkt': [{ installPath: p2 }] } }));
  fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ enabledPlugins: { 'tools@mkt': true, 'old@mkt': false } }));
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  try {
    const list = listSkills(repo);
    const by = Object.fromEntries(list.map((s) => [s.name, s]));
    assert.deepStrictEqual(Object.keys(by).sort(), ['deploy', 'notes', 'shared', 'tools:lint']);
    assert.strictEqual(by.shared.source, 'project');
    assert.strictEqual(by.notes.source, 'user');
    assert.strictEqual(by['tools:lint'].source, 'plugin');
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test('エージェントごとに、そのエージェントの置き場所・共通の .agents/skills・Claude Code の置き場所からスキルを集める', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-skill-agent-'));
  const repo = path.join(tmp, 'repo');
  const home = path.join(tmp, 'home');
  const cfg = path.join(home, '.claude');
  skill(path.join(repo, '.claude', 'skills'), 'deploy', 'name: deploy\ndescription: Claude 用');
  skill(path.join(repo, '.codex', 'skills'), 'deploy', 'name: deploy\ndescription: Codex 用（Codex ではこちらが優先）');
  skill(path.join(repo, '.agents', 'skills'), 'common', 'name: common\ndescription: どのエージェントでも');
  skill(path.join(home, '.gemini', 'skills'), 'gem', 'name: gem\ndescription: Gemini の自分用');
  skill(path.join(cfg, 'skills'), 'notes', 'name: notes\ndescription: Claude の自分用');
  const codexHome = process.env.CODEX_HOME;
  delete process.env.CODEX_HOME;
  try {
    const codex = Object.fromEntries(listSkills(repo, { configDir: cfg, agent: 'codex' }).map((s) => [s.name, s]));
    assert.deepStrictEqual(Object.keys(codex).sort(), ['common', 'deploy', 'notes']);
    assert.strictEqual(codex.deploy.native, 'codex');
    assert.strictEqual(codex.deploy.rel, '.codex/skills/deploy/SKILL.md');
    assert.strictEqual(codex.common.native, 'shared');
    assert.strictEqual(codex.notes.native, 'claude');
    const gemini = listSkills(repo, { configDir: cfg, agent: 'gemini' }).map((s) => s.name).sort();
    assert.deepStrictEqual(gemini, ['common', 'deploy', 'gem', 'notes']);
    // Claude Code（agent なし）には、ほかのエージェントの置き場所のスキルは出さない
    const claude = Object.fromEntries(listSkills(repo, { configDir: cfg }).map((s) => [s.name, s]));
    assert.deepStrictEqual(Object.keys(claude).sort(), ['common', 'deploy', 'notes']);
    assert.strictEqual(claude.deploy.native, 'claude');
  } finally {
    if (codexHome !== undefined) process.env.CODEX_HOME = codexHome;
  }
});

test('スキルを止めたエージェントと、スキルの渡し方', () => {
  const { skillsEnabledFor } = require('../src/skills');
  const { promptWithSkill } = require('../src/agent');
  assert.strictEqual(skillsEnabledFor({}, 'codex'), true);
  assert.strictEqual(skillsEnabledFor({ skillsOffAgents: ['codex'] }, 'codex'), false);
  assert.strictEqual(skillsEnabledFor({ skillsOffAgents: ['codex'] }, 'claude'), true);
  // Claude Code の置き場所のスキルは /名前、それ以外は SKILL.md の場所を添える
  assert.strictEqual(promptWithSkill('claude', 'deploy', 'x', { native: 'claude', path: '/a/SKILL.md' }), '/deploy x');
  assert.match(promptWithSkill('claude', 'common', 'x', { native: 'shared', rel: '.agents/skills/common/SKILL.md' }), /`\.agents\/skills\/common\/SKILL\.md`[\s\S]*\n\nx$/);
  assert.match(promptWithSkill('codex', 'deploy', 'x', { native: 'claude', rel: '.claude/skills/deploy/SKILL.md' }), /`\.claude\/skills\/deploy\/SKILL\.md` を読み/);
  assert.match(promptWithSkill('codex', 'notes', 'x', { native: 'claude', path: '/home/u/.claude/skills/notes/SKILL.md' }), /\/home\/u\/\.claude\/skills\/notes\/SKILL\.md/);
  // 見つからなければ、そのエージェントが読む場所を並べる
  const fallback = promptWithSkill('gemini', 'tools:lint', 'x');
  assert.match(fallback, /\.gemini\/skills\/lint\/SKILL\.md/);
  assert.match(fallback, /\.claude\/skills\/lint\/SKILL\.md/);
  assert.strictEqual(promptWithSkill('codex', null, 'x'), 'x');
});
