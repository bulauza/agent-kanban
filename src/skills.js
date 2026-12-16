// 使えるスキルの一覧を読む（読み取りのみ）
// - プロジェクト: <リポジトリ>/.claude/skills/<名前>/SKILL.md
// - 自分用:       ~/.claude/skills/<名前>/SKILL.md
// - プラグイン:   ~/.claude/plugins/installed_plugins.json に載っているプラグインの skills/<名前>/SKILL.md
//                 （「プラグイン名:スキル名」で呼ぶ。settings.json の enabledPlugins で無効なものは除く）
// - ほかのエージェントの置き場所: エージェントごとに決まったフォルダ（AGENT_SKILL_DIRS）と、
//   どのエージェントでも使う .agents/skills（プロジェクト）・~/.agents/skills（自分用）
// スキルは、Claude Code には指示の先頭に「/スキル名」を付けて渡す。
// ほかのエージェント（と、Claude Code の置き場所にないスキル）には、SKILL.md の場所を添えて「読んで従って」と渡す
const fs = require('fs');
const os = require('os');
const path = require('path');

function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// SKILL.md の先頭の --- で囲まれた部分（name / description）を読む
function parseFrontmatter(text) {
  const m = String(text).match(/^﻿?---\r?\n([\s\S]*?)\r?\n---/);
  const out = {};
  if (!m) return out;
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!kv) continue;
    let [, key, val] = kv;
    val = val.trim();
    // 「description: >」や「|」で複数行になっている場合
    if (val === '>' || val === '|' || val === '>-' || val === '|-') {
      const buf = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) buf.push(lines[++i].trim());
      val = buf.join(val.startsWith('>') ? ' ' : '\n');
    }
    out[key] = val.replace(/^["']|["']$/g, '');
  }
  return out;
}

// エージェントごとのスキルの置き場所（project: リポジトリからの相対、user: ホームからの相対）。
// Claude Code の置き場所（.claude/skills・~/.claude/skills・プラグイン）は listSkills で別に読む
const AGENT_SKILL_DIRS = {
  codex: { project: ['.codex/skills'], user: ['.codex/skills'], homeEnv: 'CODEX_HOME' },
  antigravity: { project: ['.agent/skills'], user: ['.gemini/antigravity/skills'] },
  gemini: { project: ['.gemini/skills'], user: ['.gemini/skills'] },
  cursor: { project: ['.cursor/skills'], user: ['.cursor/skills'] },
  opencode: { project: ['.opencode/skills', '.opencode/skill'], user: ['.config/opencode/skills', '.config/opencode/skill'] },
  copilot: { project: ['.github/skills'], user: ['.copilot/skills'] },
  amp: { project: [], user: ['.config/amp/skills', '.config/agents/skills'] },
  pi: { project: ['.pi/skills'], user: ['.pi/agent/skills'] },
  droid: { project: ['.factory/skills'], user: ['.factory/skills'] },
};
// どのエージェントでも読む置き場所（Agent Skills の共通の場所）
const SHARED_SKILL_DIRS = { project: ['.agents/skills'], user: ['.agents/skills'] };

// スキルの置き場所の説明（画面に出す）。agent を渡すと、そのエージェントで読む場所（優先する順）
function skillDirsOf(agent) {
  const own = (agent && AGENT_SKILL_DIRS[agent]) || { project: [], user: [] };
  const uniq = (a) => a.filter((x, i) => a.indexOf(x) === i);
  return {
    project: uniq([...own.project, ...SHARED_SKILL_DIRS.project, '.claude/skills']),
    user: uniq([...own.user, ...SHARED_SKILL_DIRS.user, '.claude/skills'].map((d) => `~/${d}`)),
  };
}

function readSkillDir(skillsDir, source, prefix, extra = {}) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const file = path.join(skillsDir, e.name, 'SKILL.md');
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const fm = parseFrontmatter(text);
    const base = fm.name || e.name;
    // user-invocable: false のスキルは、ユーザーが選んで使うものではないので出さない
    if (String(fm['user-invocable']).toLowerCase() === 'false') continue;
    out.push({
      name: prefix ? `${prefix}:${base}` : base,
      description: fm.description || '',
      source,
      plugin: prefix || undefined,
      path: file,
      // native: そのスキルを置き場所から自分で読めるエージェント（'claude' / 'codex' など。'shared' はどのエージェントでも）
      native: extra.native || 'claude',
      // プロジェクトのスキルは、リポジトリからの相対の場所（worktree の中でも同じ場所にある）
      ...(extra.rel ? { rel: `${extra.rel}/${e.name}/SKILL.md` } : {}),
    });
  }
  return out;
}

function pluginSkills(dir = configDir()) {
  const installed = readJson(path.join(dir, 'plugins', 'installed_plugins.json'));
  if (!installed || !installed.plugins) return [];
  const settings = readJson(path.join(dir, 'settings.json')) || {};
  const enabled = settings.enabledPlugins || {};
  const out = [];
  for (const [key, val] of Object.entries(installed.plugins)) {
    if (enabled[key] === false) continue;
    const pluginName = key.split('@')[0];
    // v1: { installPath } / v2: [{ installPath, scope, ... }]
    const installs = Array.isArray(val) ? val : [val];
    const install = installs.find((x) => x && x.installPath);
    if (!install) continue;
    out.push(...readSkillDir(path.join(require('./wsl').fromLinux(dir, install.installPath), 'skills'), 'plugin', pluginName));
  }
  return out;
}

/**
 * @param {string} repoPath
 * @param {{ configDir?: string, homeDir?: string, agent?: string }} [opts]
 *   configDir: Claude Code の設定フォルダ（WSL のリポジトリなら、WSL の中の ~/.claude）
 *   homeDir:   ほかのエージェントの自分用のスキルを探すホーム（省略時: configDir を渡したらその親、なければ OS のホーム）
 *   agent:     そのエージェントで使えるスキルだけにする（省略時は Claude Code と共通の置き場所だけ）
 * @returns {Array<{name: string, description: string, source: 'project'|'user'|'plugin', plugin?: string, path: string, rel?: string, native: string}>}
 */
function listSkills(repoPath, opts = {}) {
  const cfg = opts.configDir || configDir();
  const home = opts.homeDir || (opts.configDir ? path.dirname(opts.configDir) : os.homedir());
  const agent = opts.agent && opts.agent !== 'claude' ? opts.agent : null;
  const own = agent && AGENT_SKILL_DIRS[agent];
  const proj = (dirs, native) => (repoPath ? dirs.flatMap((d) => readSkillDir(path.join(repoPath, ...d.split('/')), 'project', undefined, { native, rel: d })) : []);
  const user = (dirs, native, base = home) => dirs.flatMap((d) => readSkillDir(path.join(base, ...d.split('/')), 'user', undefined, { native }));
  const ownUser = () => {
    if (!own) return [];
    // Codex は CODEX_HOME があればそこの skills（WSL のときは使わない）
    if (own.homeEnv && process.env[own.homeEnv] && !opts.configDir) return readSkillDir(path.join(process.env[own.homeEnv], 'skills'), 'user', undefined, { native: agent });
    return user(own.user, agent);
  };
  // 同じ名前は、そのエージェント自身の置き場所 → 共通の置き場所 → Claude Code の置き場所の順（それぞれプロジェクト → 自分用）で優先
  const list = [
    ...(own ? proj(own.project, agent) : []),
    ...ownUser(),
    ...proj(SHARED_SKILL_DIRS.project, 'shared'),
    ...user(SHARED_SKILL_DIRS.user, 'shared'),
    ...proj(['.claude/skills'], 'claude'),
    ...readSkillDir(path.join(cfg, 'skills'), 'user', undefined, { native: 'claude' }),
    ...pluginSkills(cfg),
  ];
  const seen = new Set();
  return list.filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true)));
}

// そのエージェントで、選んだスキルを使えるか（設定の「スキルを使わない」エージェントに入っていないか）
function skillsEnabledFor(settings, agent) {
  const off = settings && Array.isArray(settings.skillsOffAgents) ? settings.skillsOffAgents : [];
  return !off.includes(agent || 'claude');
}

// 指示にスキルを付ける（「/スキル名 指示」の形にする）
function withSkill(skill, prompt) {
  const name = String(skill || '').trim().replace(/^\//, '');
  return name ? `/${name} ${prompt}` : prompt;
}

module.exports = { listSkills, withSkill, parseFrontmatter, skillsEnabledFor, skillDirsOf, AGENT_SKILL_DIRS, SHARED_SKILL_DIRS };
