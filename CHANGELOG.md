# Changelog

Notable changes to Worktree Kanban (named Agent Kanban before 0.1.84). This file is a summary, grouped by version range. The notes for every single version, with download links, are on the [Releases](https://github.com/kazuya83/worktree-kanban/releases) page.

Each release that changes the app raises the last number of the version. There is no separate compatibility promise while the version is 0.x.

## 0.3.0

A large update: a new look, and many features that cut the time people keep agents waiting and the time spent on review. This section also covers the changes released in 0.2.x. A short summary is in [docs/releases/v0.3.0.md](docs/releases/v0.3.0.md) (Japanese).

### Added

- Tidier header: the repository tabs (with "All") now have their own row under the header so they no longer get squeezed out, the remote-session pill is just an icon (the SSH/host address shows in its tooltip, also on keyboard focus), and on narrow windows the gallery, RC settings and terminal buttons move into the "⋯" menu. When creating a task while viewing All repositories, a "Repository" field lets you pick which open repository it goes to.
- Search and sprint controls are easier to use: the scope drop-down in Search no longer squeezes the input box, "New sprint" is a clear button, and "Show done sprints" is now a "Done (n)" toggle button that only appears when there are done sprints.
- Run to completion automatically (project setting, off by default): tasks created after it is turned on ask you only the spec questions. After that they do not stop for approvals, questions, plan review, or subtask proposals; when the work is done they go through the setup and run scripts, a diff review by another agent, a PR, and CI, then the PR is merged automatically (right after it is created if no CI check appears) and the task becomes Done. Failed tests, review comments, and CI failures are sent back to the agent up to 3 times each. If that limit is reached, the PR cannot be created, or the PR conflicts, the task stops in review and you are notified; "Resume auto" continues from there.
- Menu bar (system tray) icon: shows how many tasks are running and how many wait on you (Mac: `▶2 ●3` next to the icon; Windows and Linux: a red dot on the icon and the numbers in the tooltip). Clicking it opens a small window to allow or deny approvals and answer agent and spec questions from all repositories on the spot, or open the task in the main window — so stopped tasks are noticed even with the main window closed or hidden. Can be turned off in Settings → "General"; not shown in headless mode. See [docs/usage.md](docs/usage.md#answer-from-the-menu-bar-system-tray).
- All repositories on one board: with two or more repository tabs, "All" at the left of the tabs (or "All repositories" in the menu) shows the cards of every open repository on one board with the shared stages Todo / Running / Review / Done. Each repository gets its own color (from its folder name; open tabs never share a color), used on the card's left bar and label, on the tabs, in Approvals & questions and on the timeline. Labels at the top hide or show a repository. In each column, cards waiting for you come first, then higher priority, then newer; priority can be changed on the card, and queued cards show their place in line across all repositories. Clicking a card switches to its repository's tab and opens it. The timeline can show all repositories and group them by repository. The tab limit is raised from 3 to 5, and "Running N/limit" now counts tasks in every repository, since the limit is shared.
- Gallery tab in the task detail: lists only that task's images, GIFs and videos and the screenshots it took, with the same filters (period, type, file name), large view and "Show in folder" as the Output gallery.
- Output gallery: a button next to Search at the top ("Output gallery") lists the images, GIFs and videos that tasks produced, and the screenshots agents took (log screenshots and screen comparisons), across all tasks, newest first. Filter by period, task, type and file name; click to view large (videos play in place) or show the file in its folder. Git tasks contribute media files added or changed since the base (read from the branch after the worktree is deleted); tasks in folders without git contribute media created or changed while they ran.
- Robot growth: the robot now gets hats from merges (cap at 3, hard hat at 15, wizard hat at 40) and holds tools from merges with no changes requested (wrench at 1, hammer at 5, glowing pen at 20). The achievements list shows the robot as it looks now and every piece of gear with how many are left, and a toast celebrates new gear. New achievements: "First steps" for finishing the practice from Getting started, "Merge master" (10 merges) and "First-try pass" (5 merges with no changes requested).
- Handoff animation: when a Pipeline moves to the next step, or a task switches agent, the robot on the card hands a baton to the next character. When a task is sent back (a Pipeline step fails and returns to an earlier step, or you send follow-up instructions from review), the robot walks back in holding a paper. Shown once per change, only for changes seen while the app is open; hidden when the effects level is Off or the OS reduces motion.
- Getting started for new users: on first launch, a "Welcome" dialog checks that git, gh, and each agent CLI are installed and signed in, and shows the command to run for anything missing. "Start the practice" creates a small practice repository and walks you through create a task → approve → review the diff → merge with speech bubbles pointing at the buttons to press. It can be opened again from "⋯" → "Getting started". See [docs/usage.md](docs/usage.md#getting-started-first-launch).
- Search everything: the new "Search" button at the top (⌘K on Mac, Ctrl+K on Windows and Linux) searches cards (title, instructions, conversation, Issue number — done tasks included), ADRs, learnings (`.worktree-kanban/notes.md`) and the repository map (`.worktree-kanban/map.md`, if present) from one box. Words separated by spaces must all match; case and full-width/half-width differences are ignored. Results are grouped by kind with an excerpt around the match, title matches and newer items first, and open the card's detail panel or the document. With several repository tabs, search this repository or all of them. Also available to the phone page, remote control and the CLI API (`search:query`). See [docs/usage.md](docs/usage.md#search-everything-k--ctrlk).
- Repository map: when you open a repository for the first time, the agent reads it and writes a "map" — overview, layout, main modules, how to run it, how to test it, and things to watch out for — to `.worktree-kanban/map.md`. The map is passed to the agent as background with the first instruction of each new task, and people can read it as an introduction from "…" at the top right → "Repository map", where it can also be edited or remade to match the current code. While the "what was learned" notes collect lessons from mistakes, the map provides what is known from the start. The map dialog has a "Design decisions (ADR)" section listing the ADRs (number, title, date, summary) that opens each one, and the map the agent writes points to the ADR folder for "why is it like this?". A per-project setting turns it off.
- Improvement proposals: a new schedule type in the Task scheduler, "Improvement proposals", reviews the repository at the set time and lists improvement candidates as cards in a "Proposals" column at the left of the board. The app collects the signals itself — TODO / FIXME comments (`git grep`), lint warnings (the `lint` script in `package.json`; scripts that rewrite files such as `--fix` are not run), outdated npm dependencies (`npm outdated`), flaky tests (the records from "Spot flaky tests"), and low coverage (`coverage/coverage-summary.json` or `lcov.info`) — and the chosen agent turns them into tasks (title, reason, instructions) without changing any files. It runs in idle time: when the time comes, it waits until no task is running in that repository (up to 6 hours or the next scheduled time). Proposals never start on their own: "Make a task" turns one into a normal Todo task, and "Dismiss" removes it and stops the same proposal from coming back. Cards made from proposals keep an "AI proposal" chip with the signal they came from, and the Info tab shows who proposed it and why. "Propose now" in the schedule runs it right away.
- Manual steps on the card: steps outside the code that need a person (such as adding a production environment variable, running a migration in production, or a setting in an admin console) are picked up from the agent's replies and from the diff (environment variables newly read by the code, new migration files) and shown on the card as a checklist that you can check off on the board or in the Info tab. The list stays after merging, finishing a task with steps still left sends a notification, and "While you were away" lists merged tasks with steps left under "Manual steps left". See [docs/usage.md](docs/usage.md#manual-steps-for-a-person).
- Help while writing instructions: in the instruction boxes (new task, conversation, follow-up, edit before start), typing `@` suggests files and function / class definitions from the repository (or the task's worktree) and inserts `@path` or `` `name` (path:line) ``; typing `#` suggests the repository's tasks and open GitHub issues and inserts `#task-<id>` or `#12`, and on send a "References" section with the task's status, branch, worktree, PR and summary, or the issue's title and URL, is added to the instructions. Pasting an error log or stack trace folds it to the key lines (errors, the top of each trace and your own frames, the last lines) and attaches the full log as a text file; "Paste as is" undoes it. It can be turned off in Settings → "General". See [docs/usage.md](docs/usage.md).
- Approvals and questions in one place: the new "Approvals & questions" screen (top bar button with a count, or the ☰ menu) lists every approval request, agent question, and spec question from tasks in all repositories, oldest first. Work through them with the keyboard: J / K (or ↑ / ↓) to move, Y to allow or answer, N to deny or continue without answering, A to always allow, 1–9 to pick an option, O to open the task (switching repositories if needed). Similar approvals — the same tool and the same kind of command (for example `npm test`), the same file tool, or the same site for WebFetch — are grouped into one entry with "Allow these N", so running many tasks in parallel no longer means opening each card.
- Task priority and run order: tasks can be High, Normal, or Low (in "+ New task", on the "Info" tab, or with `kanban create --priority` / MCP `priority`). When the parallel limit is reached, waiting tasks start in priority order. An optional setting (Settings → "General", off by default) lets a waiting High task pause a running lower-priority one; the paused task commits its work, waits, and resumes in the same conversation when a slot frees up. A waiting task can also do this on demand with "Pause a lower-priority task and start now". See [docs/usage.md](docs/usage.md#priority-and-run-order).
- Review a plan before implementing (per-project setting, off by default): before writing code, the agent proposes a plan — files to change, approach, how to verify, done-when — and stops with the card in "Plan review". Choose OK (optionally after editing the plan text, in which case the edited plan is implemented), ask to revise with feedback, or cancel. The setting chooses every task, only tasks whose instructions look high-risk (authentication, money, data deletion, migrations, secrets), or only tasks marked "Review the plan before implementing" in New task. See [docs/usage.md](docs/usage.md#review-a-plan-before-implementing).
- Set tasks aside for later: "Later" in a task's details (or "Save for later" in New task) takes a Todo, Review or Error task off the board without stopping or changing it, and keeps it in the new "Later" list at the top. Pick when it comes back (in 1 hour, tonight, tomorrow morning, next Monday, a date and time, or no time); at that time it returns to its column with a bell and desktop notification (or at the next launch if the app was closed). Tasks with no time stay there until you bring them back, so the list also works as a place to collect ideas without running them. See [docs/usage.md](docs/usage.md).
- Open in an editor and pass your edits to the agent: the task details have an "Open in VS Code" button (with a ▾ to pick Cursor or a JetBrains IDE such as IntelliJ IDEA, WebStorm, PyCharm, GoLand, PhpStorm, RubyMine, CLion, Rider, RustRover or Fleet). Only editors found on this machine are listed (macOS: the app in Applications; Windows/Linux: the `code`, `cursor`, `idea`… command on PATH), and the last one used is remembered. On Windows, VS Code and Cursor open WSL worktrees with `--remote wsl+<distro>`. When you edit a task's worktree yourself after the agent finished, the next follow-up starts with a note to the agent listing the files and the diff of what you changed, asking it to keep your edits instead of overwriting them; the task log shows which files were passed on. Changes the app brings in itself (catching up with the base, merging subtasks or parallel branches, the merge queue) are not reported as your edits.
- Build from a design file and compare with the design: attaching a Figma link or a design image to the instructions tells the agent to build to that design. With screen comparison on, the **Screens** tab also shows the design next to the built screen (captured at the design's width) with differences in red, lets you choose which designs to compare against which page, and the app fills in the "Matches the design" done criterion from the measured difference (threshold set under Settings → Scripts, 10% by default). Figma frames are rendered with a Figma personal access token stored in the OS secure storage. See [docs/usage.md](docs/usage.md#build-from-a-design-file-and-compare-with-the-design).
- Hooks: Settings → "Hooks" runs your own command or webhook when a task is completed, merged (including PR merges), waiting for approval / an answer / a check, ready for review, or failed — for example to post to your team chat, start a deploy, or light up a lamp. Commands get the task's details in `WORKTREE_KANBAN_*` environment variables and a JSON payload; webhooks receive the same JSON as a POST (with `text` / `content`, so Slack and Discord incoming webhooks work as-is). Each hook can be limited to one project, tried before saving, and its recent results are shown; failures are also written to the task's log. Hooks belong to this PC only: they are not in the shared repository settings and cannot be seen or changed over remote control, the phone, or the CLI. See [docs/settings.md](docs/settings.md#hooks).
- Dictate instructions by voice: "New task" has a "Voice input" button on both the desktop app and the phone page. On the PC, the recording is transcribed by Whisper on that machine (whisper.cpp's `whisper-cli` or the Python `whisper`, plus ffmpeg; the command and model can be set under Settings → "General" → "Voice input"); if Whisper is not found, the app explains the OS's dictation instead. On the phone, the browser's speech recognition is used. What you say is tidied up locally (fillers removed, spacing and punctuation cleaned up), appended to the instructions, and checked by the instruction check; the task is created only when you press "Create". The phone's create screen now shows the instruction check too.
- Choose the model to fit the task (per-project setting under Task, off by default): when no model is chosen for a new task, the agent states the kind of work (`[[KIND:small|normal|design]]`) during the spec check, and the app switches to the cheap, standard or strong model for that kind before development starts. The tiers per agent are determined automatically and remembered (Claude Code: haiku / sonnet / opus; other agents are asked), can be re-determined from Settings → Agents, and optionally re-checked on a schedule. Completed tasks record their kind, model, send-backs and model switches on send-back in `.worktree-kanban/model-stats.json`; a kind that keeps getting sent back with a cheaper model moves up one tier.
- Early warning when tasks touch the same files: while tasks run in parallel (before they are merged), the app compares the files and functions each one changes, and when two start to overlap, both cards show "auth.js overlaps with #15" (with the function, such as "login() in auth.js", when both change it) and you get a notification. Choose "Make one wait" (stops it if running and continues automatically after the other is merged), "Merge one first" (opens the merge dialog), or "Keep going" (hidden until more files overlap).
- The agent checks its own changes on screen (per-project setting under Scripts, off by default; Claude Code): the agent gets tools to open the task's dev server in the built-in browser's Chromium and click, type and press keys with real input events, and is asked to try any change that affects the screen before review. Every action is recorded, and `browser_finish` saves the recording as a GIF (with a red ring where it clicked) in the new **Verify** tab together with the verdict, the agent's summary and the steps. The tools return the page's text, its interactive elements, page errors (`console.error`, failed loads) and, on request, a screenshot. The dev server is started with the run script if it is not running, and only this task's ports can be opened. Recordings stay on the card (last 5) and are listed in the CLI / MCP task details.
- While you were away: a new screen (menu at the top left → "While you were away"; on the phone, the clock button above the board) shows what happened since you last looked across all open repositories, in the order it needs your attention — waiting for you, stuck on CI, stopped with errors, done, running — with a one-line summary such as "Since you last looked: 3 done, 2 waiting for you, 1 stuck on CI". Coming back after 10 minutes or more shows that summary as a banner above the board (on the phone, the screen opens first). "Mark as seen" restarts the count. See [docs/usage.md](docs/usage.md#see-what-happened-while-you-were-away).
- Ask about a line in the diff: the line comment box in the Diff tab can switch between "Fix it" (the existing comments that are sent to the agent) and "Ask". A question asks the agent "why was this done this way?" without changing any code — a separate one-shot run that only reads files, so it works while the task is running. The answer appears right under the line and is kept on the card. If it doesn't convince you, "Fix it" turns the question into a fix comment, and the question and answer are sent along with it.
- The Diff tab now shows the same changes as the PR: the diff starts at the merge-base with the base branch (local or `origin`), so changes brought in by merging the base branch into the task branch, or by rebasing onto it, no longer show up as the task's changes.
- Recap a task as a GIF and slides: the "Recap" button in the detail panel of a task that is ready for review, done or failed sums up the task — instructions → main steps (TODOs and tool counts) → screen changes (the Before/After screenshots from screen comparison, or a summary of changed files and lines when there are none) → merge (target, PR, time taken, tests, cost) — as a looping GIF (960×540), a single-file HTML slide deck and one PNG per frame. "Hide cost" and "Hide the instruction text" make it safe to share on social media. The daily & weekly digest dialog has "Make GIF & slides" too (totals → merged → waiting for review → stuck). See [docs/usage.md](docs/usage.md#recap-a-task-as-a-gif-and-slides).
- Done criteria checklist: when a task starts, the agent writes down 3–7 items for "what counts as done" (including conditions decided in the spec check or added when the request was reviewed). When it finishes, it marks each item "met" or "unverified" with evidence (test names, screens, places in the diff); a "met" without evidence counts as unverified. The card shows "Done criteria 3/5 met · 2 unverified", and the Info tab lists each item with its evidence, so a reviewer can check for leftover work at a glance. Follow-up instructions update the same checklist. The checklist is kept on the card (`doneChecklist`). See [docs/usage.md](docs/usage.md).
- Daily and weekly digest (Settings → General, off by default): writes up what was merged in the last 24 hours or 7 days, what awaits review, what is stuck (failed, waiting for an answer or approval, or in conflict), and how much was spent, for this project or all projects. Copy it, post it to Slack's notification channel, or post it to Notion as a subpage of a chosen page. In the task scheduler, the new type "Write the daily & weekly digest" posts it at a set time without creating a card. Notion is added to Integrations for this.
- Risk markers on diffs: tasks waiting for review get a "Risk: High (DB migration)" style chip on the card when their diff touches authentication, payments, data deletion, DB migrations or secrets (high), or config files, public API shapes or is very large (medium). The Diff tab lists the risky files per reason at the top (click to jump) and marks them in the file tree and file headers, so you know where to start reading. The per-file level is kept on the task (`risk`) so automated reviews can weight their findings. See [docs/usage.md](docs/usage.md).
- Guided tour of the changes (Diff tab): "Create guided tour" asks the agent to reorder the diff into a reading order (what it is for and in which order to read it) and add a one- or two-line explanation to each file. The Diff tab then lists the files as numbered steps with their explanations, and "← Previous" / "Next →" step through them one file at a time, to cut the time spent on review. The tour is kept on the card; if the diff changes afterwards, it says so and can be recreated. See [docs/usage.md](docs/usage.md).
- Timeline view: the menu has a new "Timeline" screen that lays tasks out on a time axis (24 hours, 3 days or 7 days), with bars for running, queued, waiting for approval or answers, and waiting for review or merge, and a mark where each task was merged. A summary shows how much time was spent waiting on people and which tasks waited longest; rows can be grouped by agent. Each card now keeps the times its state changed (`timeline`); older tasks are drawn approximately from their start, finish and merge times. See [docs/usage.md](docs/usage.md).
- Celebrations at milestones: when a task finishes, is merged, or passes review, the board shows an effect from that card (confetti in "Lively", a small glow in "Subtle") and the card's character jumps and waves. Several at once are shown as one. Settings → "General" has "Effects" (Lively / Subtle / Off, default Subtle; Off when the OS reduces motion) and "Play sound effects" (synthesized with WebAudio, off by default), with buttons to try them.
- Play stats: the header shows "N done today", a streak of days with at least one finished task, and a robot level that grows with finished tasks and adds small decorations (antenna colors, a badge, a crown at level 10). 13 achievements (first merge, 7-day streak, 5 tasks running at once, …) can be viewed from the header; locked ones show as silhouettes. The record stays in `board.json` on this PC. Settings → "General" → "Show fun extras" hides it all.
- Instruction check while writing a task: in "New task", pausing while you type shows what the instructions are missing — no completion condition, a vague target (no file, function, or screen named), or vague words like “nicely”. When similar past tasks exist in the repository, lines from their instructions that fill the gap are offered with an "Add" button. It runs locally without an agent and can be turned off in Settings → "General".
- Test results on the card: test summaries are read from the setup and run scripts' output (Jest, Vitest, `node --test`, pytest, `go test`, `cargo test`, Mocha, RSpec) and from the PR's finished CI checks, and the card shows "◯ passed / ◯ failed / ◯ newly failed" (newly failed = not failing in the previous result from the same source). A "Fix it" button on the card asks the agent to fix the failing tests; the Info tab has one per failing test. After a script fix, the same script runs again to check; CI fixes are pushed to the PR. The results are kept on the card (`testReport`) and the merge queue uses them: it does not merge when a script exits with 0 but its test summary shows failures.
- Catch up with the base branch: when other tasks are merged into the base branch (such as `main`), tasks waiting for review show "N commits behind main · likely conflicts" (or "· can be merged in without conflicts") on the card, checked every minute and right after each merge with `git merge-tree`, without touching the worktree. The Chat tab has "Catch up (merge)" and "Catch up (rebase)" buttons; if the merge-in or rebase conflicts, the task's agent resolves it through the usual conflict box (you can also resolve it yourself or abort). Rebase is disabled for branches with an open PR, since it would need a force push.
- Spot flaky tests: checks that fail during the PR CI auto-fix and tests that fail in the merge queue are recorded per repository. A check that failed and then passed on the same commit, or that failed in 2 or more tasks and passed somewhere without code changes (last 30 days), is marked "flaky". When only flaky checks fail, the app re-runs them once (GitHub Actions: only the failed jobs; GitLab CI: the job or pipeline; merge queue: the same script) before asking an agent to fix them or taking the card out of the queue, which saves needless fix runs and cost. Logs, notifications and the agent's fix instructions say which checks are flaky. Settings → "Task" → "Flaky tests" lists them, and "Remove from list" ignores the records so far. See [docs/usage.md](docs/usage.md).
- Compare screens before and after a change (per-project setting under Scripts, off by default): when a task becomes ready for review, the app starts the dev server for both the base branch and the task (each on its own port), captures the pages you list in Settings with the built-in browser, and shows Before, After and Differences side by side in the new **Screens** tab, with changed pixels painted red. The result (how much each page changed) is also written to the task's log and returned by the CLI / MCP task details, so it can feed a review. "Capture again" re-runs it. A login page, account and password can be set per project to log in before capturing; the same account is filled in automatically in the built-in browser for that project's dev servers. The password is encrypted with the OS secure storage and never written to the shared settings file.
- Architecture decision records (ADR): when a task is ready for review, the agent drafts a short Markdown record of what was chosen and why the alternatives were not (title, date, task, context, decision, alternatives not chosen, consequences), or nothing if there was no design decision worth keeping. The draft appears at the end of the Chat tab; approving it (after editing, if needed) writes `docs/adr/NNNN-short-title.md` in the worktree and commits it to the task branch, so it is part of the merge or PR. After a send-back the draft is rewritten (updating the approved file). A pending draft is shown in the Merge and Create PR dialogs to approve or drop on the spot; the merge queue merges without it. New tasks get the list of ADR titles and paths (up to 30 newest) with their first instruction. Per-project settings turn it off and change the folder. See [docs/usage.md](docs/usage.md#architecture-decision-records-adr).
- The repository's "what was learned" notes: when a task is completed or sent back, the agent suggests short pitfalls of the repository (for example, "run tests with npm run test:unit; e2e is slow"). They appear at the end of the task's Chat tab; the ones you approve (editable first) are added to `.worktree-kanban/notes.md` and passed along with the first instruction of the next tasks, so the same send-backs do not repeat. A per-project setting turns it off.
- Merge queue: in the "Merge…" dialog, "Add to merge queue" puts a reviewed card in a per-repository queue. One card at a time, the app catches up with the target branch, runs the project's setup and run scripts as tests, and merges if they pass (catching up and testing again if the target moved meanwhile). A conflict while catching up or a failing test takes the card out of the queue with the reason shown on the card and a notification, and the queue moves on to the next card. Cards show their place in the queue; "Remove from queue" stops a running test. The queue continues after restarting the app. See [docs/usage.md](docs/usage.md#merge-queue).
- Switch the agent or model in a follow-up: the follow-up box of a task or conversation has "Agent" and "Model" fields. Changing only the model (or a custom agent on the same CLI) continues the same conversation. Changing the CLI starts a new conversation with a short handoff — the task's instructions, the latest part of the conversation, the previous agent's TODOs, and git commands to check the changes — so the new agent picks up the work without the whole history or diff pasted in.
- Delegate work by naming an agent: write "do this part with codex-astra" or "let claude-opus do the screen" in a task's instructions (or a follow-up), and that work becomes a subtask that runs on the named agent or custom agent ("claude-opus" is read as Claude with the opus model), starting right away without a proposal to confirm. Subtask proposals and "Edit subtasks" also let you pick the agent for each subtask.
- Skills for every agent: the skill picker now lists the skills the selected agent can use — Claude Code's folders, the shared `.agents/skills` / `~/.agents/skills`, and the agent's own folder (such as `.codex/skills`, `.gemini/skills`, `.cursor/skills`, `.github/skills`, `.factory/skills`). Agents other than Claude Code are given the actual path of the chosen SKILL.md and asked to read it and follow its steps, so skills written for Claude Code work on them too. In Settings → "Agents to use", each agent has "Allow choosing a skill for tasks and conversations" to turn skills off for that agent.
- How long until review: a running task shows its progress and the estimated time left (for example "60% · about 8 min left") next to the bar on the card and in the Progress tab. Progress comes from the agent's TODOs, or, without TODOs, from `[[PROGRESS:number]]` lines the agent is asked to write in its replies (they are hidden from the chat). A new per-project setting in Task settings, "Have the agent always make a TODO list when it starts working" (off by default), asks the agent to make TODOs even for small work and follow-up instructions. The time left is worked out from the time taken so far. Parent tasks with subtasks and Pipelines show an estimate for the whole task. After a follow-up instruction to a task waiting for review, the progress and time left cover only the follow-up work until the task is back in review: the agent is asked to report progress for the follow-up, and TODOs finished in the earlier run are no longer shown as 100% ("almost in review").
- PR text that follows the repository's rules: when the "Create PR" dialog opens, the task's agent writes the title and body following the repository's PR template (`.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE/`, `.gitlab/merge_request_templates/`, and so on) and the docs that mention PRs (`CONTRIBUTING.md`, `CLAUDE.md`, `AGENTS.md`, and so on). `Closes #…` lines for the Issue are always kept. You can edit the text or have it rewritten. Without a template or such docs, the usual default text is used. PRs created from the CLI or MCP without a body are written the same way.
- Commit and PR text per project: new project settings "Commit message template" (`{title}`, `{issue}`, `{branch}`), "Commit message rules", "PR description template", and "PR rules" (shareable in `.worktree-kanban/settings.json`). When commit message rules are set, or the repository's `CONTRIBUTING.md`, `CLAUDE.md`, `AGENTS.md` or commitlint config has them, the task's agent writes the commit messages the app makes following them; otherwise the template is used. The PR template and rules in Settings take priority over the repository's files.
- Send messages while Claude Code waits on background work: when Claude Code ends its turn but is still waiting for background work (a command run with `run_in_background`, a Monitor, and so on), the task stays running with a "Waiting on background" badge, the Chat tab lists the work it is waiting for, and the message box at the bottom (also on the phone page) is enabled. What you send is passed to the agent right away as the next message, without waiting for the background work to finish. When the background work finishes, the agent continues as before.
- "Create a fix task" in the chat of a done task: after you talk about a finished task, the end of the Chat tab shows a "Create a fix task" button. One click creates and starts the fix task, carrying over the task's exchange (including the chat after it was done). When the agent judges a fix is needed, it writes the fix task's title and instructions, and the button uses them; "Edit, then create…" opens the usual form filled in with them.
- Custom board columns and lanes (Settings > "Board columns", per project): add, remove, rename, and reorder columns (drag the ⠿ handle or use the ↑ / ↓ buttons), and split a column into lanes stacked top to bottom, which can be reordered the same way (for example, Done and Close under Done). Every column and lane needs a plain-language description. When you save, AI converts the descriptions into a stage (Todo, Running, Review, Done), conditions (merged, PR closed, CI result, waiting for you, and so on), and the columns a card may move to next; you check the result before it is saved to `.worktree-kanban/board.json` in the repository, so the team can share it by committing it. Cards are sorted into columns and lanes automatically by those conditions, without calling AI each time. Cards can be dragged only to the allowed next columns or between lanes of the same column, and a card moved by hand is sorted again when its state changes. The phone page shows the same columns and lanes. Without the file, the board keeps the usual four columns.
- CLI and MCP: `wtk` creates tasks, lists them, shows their status, and operates them (start, stop, resume, follow-up instructions, approvals, answers, merge, PRs, delete, Pipelines) from the shell and scripts, and `wtk mcp` offers the same as an MCP server for agents. Install `wtk` from Settings > "CLI / MCP", which also shows the MCP settings to copy. If the app is not running, wtk starts it in headless mode. The API listens only on 127.0.0.1; other computers pair with a one-time code and connect over an SSH tunnel. See [docs/cli.md](docs/cli.md).
- "Mark done" for tasks in a git repository: the top of the detail panel has a "Mark done" button next to Merge / Create PR, so a task can be finished without merging or opening a PR. If the worktree has no changes, its worktree and branch are cleaned up; if it has changes, they are kept and the task can be moved back to Review. Tasks marked done this way show "Done" instead of "Merged".
- Progress at a glance: each agent is drawn as a pixel-art robot. On the board, the card of every started task shows the robot at a desk with a speech bubble for what it is doing now (editing, running a command, searching, and so on), a blinking antenna while it waits for you, and a segmented TODO bar. In the Progress tab, the robot walks a road of TODO flags to the current TODO, waits before the finish line while the task is in review, and jumps at the goal under confetti when it is done. Each agent has its own color, and custom agents use theirs. With "Reduce motion" on, the robot is drawn still.
- PR review comments: unresolved line comments, review bodies ("Request changes" and comments), and conversation comments on the task's PR, including those from bots, are shown on the card with an "Ask to fix" button. The agent fixes them, the app pushes, then replies to and resolves each line-comment thread and posts one combined reply for the other comments. Comments already handled are not picked up again. A project setting (off by default) fixes new comments automatically, up to 3 times in a row. GitLab merge requests work the same way (unresolved discussions and notes).
- Pipeline and competition are no longer mutually exclusive: both can always be set up, and the "Agent" field when creating a task lists single agents, custom agents, Pipelines, and competitions together. The "Orchestration to use" choice is removed. Each project can have any number of competitions, each with its own name and agents; the earlier "agents to compete" become the first one. "Selected by default for new tasks and chats" can now also be a Pipeline or a competition (conversations, and tasks where it cannot be used, get the first of the agents to use); the Pipeline "Make default" button is removed.
- Built-in browser: the "Browser" tab in the detail panel opens the task's development server on its own port (`WORKTREE_KANBAN_PORT`) and can start it with the run script. In Design Mode, click elements on the page to send their HTML, CSS and screenshots to the agent along with what you want changed. The "+" next to the tabs opens more tabs, so several pages can be open at once (up to 10 per task, remembered per task while the app is open).
- Use from your phone: from anywhere, see the board in a phone browser (iPhone and Android), create and start tasks, send follow-up instructions, approve, and answer questions. The app starts Cloudflare Tunnel (`cloudflared`, Quick Tunnel or a named tunnel), so no port forwarding is needed. Phones pair with a one-time QR code, tokens expire after 30 days, and each phone can be revoked. Merging, PRs, and settings are not available from the phone. The phone page uses a versioned HTTP API (`/api/v1`) that a future native app can also use.
- The agent selected by default for new tasks and conversations can now be one of the project's custom agents, and it is remembered per project. Existing projects keep the value used so far. If the chosen custom agent is deleted or its base agent is unchecked, the first of the agents to use is selected.
- A guide for moving from Conductor, with the steps to export Conductor Cloud data first (English and Japanese).
- Branch per sprint (project setting, off by default): when on, each sprint gets a branch (`sprint/<name>-<ID>`) created from the base branch when its first task starts. Tasks in the sprint start from that branch and merge (or open PRs) into it. A task in several sprints uses the sprint you choose in its "Sprint" dialog; if none is chosen, it starts from the base branch. The sprint shows its branch with "Merge into base" and "Create PR" buttons; completing a sprint does not merge anything by itself.
- Headless mode (`--headless`): keeps the scheduler, Issue watching, Slack, the remote control host, and the mobile page running without a window, including on a Linux server with no display. Approvals and questions wait until answered and are posted to Slack. Tokens can come from environment variables or a token file readable only by you (`chmod 600`). The desktop app and headless mode refuse to run at the same time on one machine. A Linux `tar.gz` with a `worktree-kanban-headless` launcher is added to the release files. See [docs/headless.md](docs/headless.md).
- Share project settings with your team: put the project's settings (setup, teardown, and run scripts, ports, base branch, how to land, permissions, Pipelines, custom agents, competitions, and more) in `.worktree-kanban/settings.json` in the repository. Settings > "Share with team" writes the file from the current settings. Items in the file use the file's value; items changed in Settings on a PC become overrides for that PC and can be put back to the file's value. Scripts from the file ask before they run the first time and whenever they change. The first port and the number of ports per task are now project settings (`WORKTREE_KANBAN_PORT_COUNT` tells scripts the number).
- Terminal panel: the tabs at the bottom can be dragged to change their order. The order is kept after reloading the window.

### Changed

- New look: design tokens (colors, radii, shadows, spacing, type scale, motion), a navy-to-purple palette with a gradient accent in both dark and light themes (text meets WCAG AA), and cards that show their state with a colored edge and a soft glow.
- Smoother feel: dragged cards lift and tilt, the target column lights up, dropped cards bounce, cards glide between columns when their state changes, running badges pulse, and modals and toasts fade in and out. Empty columns show a waiting robot and a hint for the next step. The amount of motion follows the "Effects" setting.

### Security

- Tasks created from Issues and tasks requested from Slack, including their subtasks and relay branches, never run with "Allow everything automatically". They run with `acceptEdits` (file edits automatic, commands need approval) even when the project's permission mode is `bypassPermissions`, so a malicious Issue cannot run commands without approval. The card log says so when this applies.

### Fixed

- Board card layout: the "Manual steps left" box on a card no longer squeezes the step text into a one-character-wide column at the right edge (the checkbox now keeps a fixed size and the text wraps), and "Show done sprints" in the sprint bar lines up with the other items in its row.
- Subtask merge conflicts: when the parent agent could not resolve a conflict from merging a subtask, there was no way forward. The subtask now shows "Resolve conflict" in the Subtasks tab, and the "Conflict" area appears in both the parent task's and the subtask's Chat tab, with "Have the subtask resolve it" and "Retry the merge" in addition to the usual choices. Instructions written in the parent task's message box are now passed to the agent as conflict resolution (they used to be refused), and when a subtask is fixed by instructions sent to it, the merge into the parent branch is retried automatically. Once resolved, the subtask's merge is finished and the remaining subtasks continue.
- Claude Code: an instruction starting with `/chrome` no longer ends with "/chrome isn't available in this environment.". The app removes `/chrome` and starts Claude Code with `--chrome` (Claude in Chrome), and keeps it on for later runs of the same task. Skills (`/skill-name`) now also work when the app language is not Japanese.

## 0.1.96

### Changed

- Clicking outside the detail panel, on its left, closes it.

## 0.1.95

### Added

- Integrations with GitLab, Linear, and Jira, including self-hosted GitLab and Jira Data Center: create tasks from Issue numbers or URLs, link Issues in PRs and MRs, sync status with the card, write comments back, and handle sub-issues.
- GitLab merge requests: create them, check conflicts and pipeline results, and detect merges.
- Slack integration: notifications for completions, failures, and items waiting for you, and starting tasks from Slack for allowed users only. Nobody can start a task by default.
- Approving and answering from Slack: buttons on notifications for permission checks, agent questions, spec checks, and replies, limited to allowed users. Slack offers Allow only when the full tool input can be shown. Needs "Interactivity & Shortcuts" turned on in the Slack app.
- An "Integrations" section in Settings. Tokens are encrypted with a key from the OS secure storage.
- In-card approval for Codex (`codex app-server`) and Cursor (`cursor-agent acp`). Versions that do not support it keep the previous behavior.

## 0.1.94

### Added

- Antigravity CLI as an agent.

## 0.1.93

### Added

- Checkpoints: restore a task to the point before a Pipeline step or an agent run. Files, Pipeline progress, and the conversation go back together.

## 0.1.92

### Added

- Watch Issues on a schedule and create a card for each new Issue.
- More feature GIFs on the website.

### Changed

- The README and website now lead with chaining agents into flowcharts.
- Improved the detail panel layout.

## 0.1.91

### Added

- A guide for moving from Vibe Kanban (English and Japanese).
- "Agents to use" in Settings: pick the agents you use, so the app no longer assumes Claude Code.

## 0.1.90

### Added

- Ports per task: each worktree gets 10 ports, so parallel development servers do not collide.
- `CHANGELOG.md`, `CONTRIBUTING.md`, and `SECURITY.md`.

## 0.1.89

### Added

- English versions of the documents in `docs/`.

## 0.1.88

### Added

- Setup and cleanup scripts for worktrees, and a run button.

## 0.1.87

### Added

- Send line comments on a diff to the agent.

## 0.1.86

### Added

- Show CI results, and fix failures automatically.

## 0.1.85

### Changed

- The license changed from MIT to [FSL-1.1-ALv2](LICENSE). Each version becomes available under the Apache License 2.0 two years after its release. Versions up to 0.1.84 stay under MIT.

## 0.1.84

### Changed

- Renamed from Agent Kanban to Worktree Kanban. Existing data, SSH keys, and updates keep working.
- Added an MIT `LICENSE` file, and a README, screenshots, a demo GIF, and a website in five languages.

## 0.1.83

### Added

- The app is available in English, Spanish, French, and Simplified Chinese, as well as Japanese.

## 0.1.75 – 0.1.82

### Added

- Task scheduler: create and run tasks at a set time (0.1.80).
- Edit a Pipeline flowchart in natural language (0.1.77).
- Copy button on code blocks (0.1.79).
- Labels on cards for subtasks that a Pipeline creates (0.1.82).

### Changed

- Links open in the default browser (0.1.78).
- Settings moved to a full-screen tab in the top-bar menu (0.1.81).

## 0.1.55 – 0.1.74

### Added

- Choose the model for each task or conversation (0.1.55).
- Projects without git (0.1.56), and tasks that do not change source files (0.1.74).
- Settings per repository (0.1.59).
- Pipelines as flowcharts (0.1.60), several Pipelines in one repository (0.1.67), and names for them (0.1.71).
- Custom agents (0.1.61).
- Progress tab (0.1.64).
- Subtasks that run in parallel or in order, with progress shown, and the option to start a single one (0.1.68 – 0.1.70).

## 0.1.33 – 0.1.54

### Added

- Remote control: operate the board from another PC (0.1.33), over an SSH tunnel (0.1.34), with SSH key creation in the app (0.1.36) and reconnecting to the previous destination (0.1.37).
- Image and file attachments (0.1.39).
- Several repositories open as tabs (0.1.44).
- Chat tab in the task details (0.1.45).
- App update from settings, with an automatic update option (0.1.47).

### Changed

- Release notes list the changes since the previous version under headings (0.1.50).

### Fixed

- Several problems when using chat and repository tabs during remote control (0.1.51 – 0.1.54).

## 0.1.19 – 0.1.32

### Added

- WSL repositories on Windows (0.1.19).
- Codex CLI and Gemini CLI (0.1.21), and Cursor CLI (0.1.24).
- Spec check: work out the details of a vague task in a conversation (0.1.21).
- Combinations of several agents (0.1.21 – 0.1.23), and customizable Pipelines (0.1.29).
- Clone from a URL or create a new repository in the app (0.1.31).

## 0.1.9 – 0.1.18

### Added

- Update the status of GitHub Issues automatically or from the app, with a configurable status field (0.1.9 – 0.1.15).
- Choose between merging directly and creating a PR (0.1.9).
- File tree in the diff tab (0.1.9).
- Continue the conversation after a task finishes (0.1.9).
- Conversations that are not tied to a task (0.1.13), and a notification center (0.1.13).
- Natural-language branch naming rules (0.1.14).
- Resolve PR conflicts in the app (0.1.15).

### Security

- Validated outside input such as branch names, session IDs, and approval tokens (0.1.14).

## 0.1.0 – 0.1.8

### Added

- First release: a kanban board that runs Claude Code in parallel, one git worktree per task, with approval on the card.
- Desktop builds and one-line installers.
- Create tasks from GitHub Issues (0.1.1).
- Send messages to a running agent with btw (0.1.2).
- Pick a past conversation (0.1.3) or a skill (0.1.4) for a task.
- Answer agent questions from the card (0.1.5).
- Push after a merge, and resolve conflicts (0.1.6).
- Tab that shows the work in each worktree (0.1.7).
