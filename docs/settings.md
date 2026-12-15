[English](settings.md) · [日本語](settings.ja.md)

# Settings

Choose **"Settings"** from the menu button (three lines) at the left end of the top bar, and the settings screen opens across the whole area below the top bar.

The list of sections is on the left, and all sections run down the right side. Press a section on the left to scroll to it. As you scroll on the right, the blue bar on the left follows the section you are viewing.

| Group | Sections |
| --- | --- |
| (no heading) | [General](#general), [App updates](#app-updates), [Integrations](#integrations), [CLI and MCP](#cli-and-mcp) |
| This project | [Branches and landing](#branches-and-landing), [Issue sync](#issue-sync), [Permissions](#permissions), [Task defaults](#task-defaults), [Share with team](#share-with-team) |
| Agent | [Agents to use](#agents-to-use), [Custom agents](#custom-agents), [Orchestration](#orchestration) |
| This app | [About](#about) |

## How saving works

- Changes are saved together with **"Save"** at the bottom. The screen stays open after saving
- **"Undo"** throws away unsaved changes and returns to the saved values
- Only changes to the list of Pipelines, and the items in "CLI / MCP", are saved on the spot
- If you move to another screen or tab without saving, your changes are discarded without asking
- When the app starts, it returns to whichever of Kanban or Task scheduler you had open, not to the settings screen

Sections under "This project", and items marked "per project" below, are remembered for each project (repository). Switching tabs at the top switches to that project's settings. Tasks of other projects running in the background also use their own project's settings. A project opened for the first time starts from the defaults. All other items are the same across projects.

Projects that were in use before this version keep their existing settings (including how they land changes).

## General

| Item | Description |
| --- | --- |
| How many run at once | 1 to 10 |
| Offer to make a skill when similar work keeps coming up | When a task finishes, if similar work keeps appearing among earlier finished tasks, a notification asks you (the bell at the top right) |
| Delete conversations after a merge | Deletes the Claude Code conversations used for work by a task finished with a merge (also when its PR is merged). The original conversation it continued from is kept (on by default) |

## App updates

Shows the current version and whether a new one is available. You can also open this by pressing the update notice next to the version at the top left. See [install.md](install.md) for details.

## Integrations

Enter the address and token for GitLab, Linear, Jira, and Slack. These are the same for every project. Each service has "Save", "Test connection", and "Delete". Saved tokens are not shown on screen. See [integrations.md](integrations.md) for details.

## CLI and MCP

Turns on the API that the `wtk` command and its MCP server use (on by default), installs `wtk`, shows the MCP settings to copy for agents, shows pairing codes for other computers, and lists paired computers so you can revoke them. These are the same for every project and are saved on the spot. See [cli.md](cli.md) for details.

## Branches and landing

| Item | Description |
| --- | --- |
| Base branch | Where worktrees are created from. It is also the default merge target. If empty, the checked-out branch is used |
| How to land after review | **Create a PR** (default; **Create an MR** in a connected GitLab repository) or **Merge directly**. Repositories with no origin or not on GitHub or a connected GitLab, and folders not managed by git, start with "Merge directly" |
| Branch naming rule | The agent comes up with branch names that follow a rule written in plain language |
| Commit message template | The message of commits the app makes. `{title}`, `{issue}` and `{branch}` are replaced. If empty, `agent: Title (#12)` |
| Commit message rules | The agent writes commit messages following rules written in plain language (and the rules in the repository's docs and commitlint config) |
| PR description template | PR descriptions are written following this template's headings. Takes priority over the repository's PR template |
| PR rules | Rules for PR titles and descriptions. Take priority over the rules in the repository's docs |
| Setup, teardown, and run scripts | Scripts run right after a worktree is created, just before it is removed, and from the button in the detail panel ([Usage](usage.md)) |
| First port to search for tasks, Ports assigned to each task | The development server ports given to each task. By default, 10 at a time from 20000 |

"After merging, push to origin", chosen in the merge dialog, is also remembered per project.

## Issue sync

| Item | Description |
| --- | --- |
| Issue tracker to use | Choose GitHub, GitLab, Linear, or Jira. Used by the Issue field of "+ New task" |
| Update Issue status automatically | Changes the Issue's status in the service to match the task's column. On GitHub, this is the Status in Projects (the field and option names are also per project) |
| Comment on the issue when a task starts, a PR is created, and the task is done | Shown for GitLab, Linear, and Jira (on by default) |

See [usage.md](usage.md#update-issue-status-automatically) and [integrations.md](integrations.md) for details.

## Permissions

| Item | Description |
| --- | --- |
| Permission mode | `acceptEdits` (file edits are automatic, commands need approval) is recommended. With `default`, every action is approved on the card. Even with `bypassPermissions` (allow everything), tasks created from Issues and tasks requested from Slack (and their subtasks) run with `acceptEdits`. Issue bodies and Slack messages can be written by outsiders, so they never run commands without approval |
| Tools to allow Claude Code from the start | Passed to `--allowedTools`. Example: `Bash(npm test:*), WebSearch` |

### Dev Container

Enable this experiment under **Permissions** for one project. Host execution is the default. Team settings cannot change it. Only regular Codex tasks with a Git worktree can run. Other agents, chats, post-completion conversations, non-Git folders, attachments, Compose and `bypassPermissions` produce errors. Failures never trigger a host retry.

The container is the isolation boundary. Inside the container, the app turns off the Codex sandbox (`danger-full-access`). It cannot enforce read-only access, so `plan`, read-only tasks and read-only pipeline stages are unavailable. Use host execution with `plan` for planning, and Dev Container execution for implementation. Approval policies stay at `untrusted` for `default` and `on-request` for `acceptEdits`, but `acceptEdits` may prompt less often. Container code, including lifecycle scripts, can read and modify the project’s login and session volume. Host sandbox settings stay unchanged.

You can ignore the startup warning `Codex could not find bubblewrap on PATH.` because Dev Container execution disables the built-in Codex sandbox.

**Use trusted projects only.** Each run gets a fresh container to separate dependencies. There is no guarantee of isolation from untrusted code. Setup, teardown, run scripts, auxiliary AI calls (`askOnce`) and commits still run on the host. Limited preflight checks of the base and merged configurations reject `initializeCommand`, privileged mode, docker.sock, host networking, security overrides, added capabilities, device flags and sharing host PID, IPC, UTS or user namespaces. Review the worktree configuration, mounts, images, Features and lifecycle commands before every run, including changes made by agents.

Put Docker and the Dev Containers CLI on PATH. Use a worktree devcontainer.json with Git and Codex installed in the image. The app never copies host credentials. For first login, run the following from the project root with YOUR_TRUSTED_IMAGE replaced by your image. Use the same user as the container and ensure it can write the volume. The hash input must exactly match the app’s stored repoPath. Substitute that string for process.cwd() if different, especially for WSL paths.

```sh
# Run from the project root
volume=$(node -e 'console.log("kanban-codex-" + require("node:crypto").createHash("sha256").update(process.cwd()).digest("hex").slice(0,24))')
docker run --rm -it --mount "type=volume,source=$volume,target=/kanban-codex" \
  -e CODEX_HOME=/kanban-codex --entrypoint codex YOUR_TRUSTED_IMAGE login --device-auth
```

All runs in the project share this persistent login and session volume. Concurrent writes and resuming host sessions are unverified. The app skips host probes and starts app-server directly for default and acceptEdits. An incompatible server fails the run.

The CLI worktree helper expects relative pointers. To handle absolute pointers, a temporary override binds the common Git directory read-only and sets GIT_DIR and GIT_WORK_TREE. For the standard workspace layout, a read-only `.git` file points Codex at the mounted worktree metadata. Custom `workspaceFolder` or `workspaceMount` settings skip this overlay, so Codex may still fail to resolve host paths. Other branches’ metadata is visible. Staging, committing and other Git writes may fail. Real Docker behavior, custom mounts, file ownership, bidirectional RPC and WSL (tools run in the worktree distro) are unverified. A forced exit can leave containers labeled agent-kanban.run.

## Task defaults

| Item | Description |
| --- | --- |
| Skill selected by default on a new task | The skill already selected when you open "+ New task" (for both plain language and Issues) |
| Pin down the spec | If a new task is not specific enough, the agent asks questions to pin down the spec before development starts (on by default) |
| When a subtask finishes | The default for whether to merge into the parent branch automatically or after you check it. Each task can change this before it starts |

## Share with team

Put this project's settings (scripts, ports, base branch, how to land, permissions, Pipelines, custom agents, competitions, and more) in `.worktree-kanban/settings.json` in the repository and commit it, and your teammates' PCs get the same settings.

- **"Save to repository file"** writes this project's saved settings to the file. Commit and push it yourself. Secrets such as tokens are not written
- The file is read again when you open the repository, switch tabs, or come back to the app window (after a `git pull`, for example)
- Items in the file use the file's value. Only items you change in Settings on this PC become **"Overridden on this PC"** and use this PC's value. **"Use the file's value"** goes back to the file's value
- The file can list only the items you want. Unknown items and values of the wrong type are not used. If the file cannot be read, the values read last time are kept
- Setup, teardown, and run scripts from the file ask for confirmation the first time they run and whenever their contents change (headless mode cannot ask, so allow them with **"Allow the current contents"** in Settings over remote control). If a setup script is not allowed, the agent does not start

```json
{
  "version": 1,
  "settings": {
    "setupScript": "npm ci",
    "runScript": "npm run dev -- --port \"$WORKTREE_KANBAN_PORT\"",
    "portStart": 40000,
    "portCount": 4,
    "integration": "pr"
  }
}
```

## Agents to use

| Item | Description |
| --- | --- |
| Agents to use | Check the ones you use out of Claude Code / Codex CLI / Antigravity CLI / Gemini CLI / Cursor CLI / OpenCode / Copilot CLI / Amp / Pi / Droid. Only checked agents can have the items below set, and only they can be chosen for tasks, conversations, Pipeline, and competition |
| (per agent) Command path | Set the full path when the command is not found after launching from Finder or the like |
| (per agent) Model | Passed to `--model` / `-m`. If empty, the default model is used |
| Selected by default for new tasks and chats | What is already selected when you open a new task or conversation (per project; one of the agents to use, this project's custom agents, Pipelines, or competitions; with a Pipeline or competition, conversations and cases where it cannot be used get the first of the agents to use; if you delete the chosen item or uncheck its base agent, it goes back to the first of the agents to use) |

## Custom agents

Give a base agent (CLI) and model a name, icon and color, description, and behavior instructions (per project; see [agents.md](agents.md)).

## Orchestration

Settings for Pipeline and competition. Each project can have any number of both, and you choose one in the "Agent" field when creating a task. For Pipeline, use "Edit flowchart" to build a flowchart that connects steps, branches (if), loops, parallel paths, and joins (`.json` and zip export and import are here too). For a competition, set a name and the agents (two or more) that solve the same task. See [agents.md](agents.md) for details.

## About

Shows the version, links to GitHub and the license, and buttons to support development on GitHub Sponsors or Ko-fi (they open in your browser). On a Mac, the same donation links are also under **About Worktree Kanban** in the app menu (on Windows and Linux, in the Help menu).

## Settings found elsewhere

Remote control (RC) settings are not in the Settings menu. They are under **"RC settings"** at the top ([remote.md](remote.md)).

---

[← Back to README](../README.md)
