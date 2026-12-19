[English](usage.md) · [日本語](usage.ja.md)

# Screen and usage

This is the detailed guide to each feature. How to choose agents, and Pipeline and competition, are in [agents.md](agents.md). Settings items are in [settings.md](settings.md).

## Getting started (first launch)
The first time you start the app (before any repository has been opened), a "Welcome" dialog appears. You can open it again any time from **"⋯" → "Getting started"** at the top right.
- It checks that git, gh, and each agent CLI are installed and signed in (Claude Code: `claude auth status`, Codex CLI: `codex login status`, Cursor CLI: `cursor-agent status`, Gemini CLI: its sign-in file or API key, Amp: `AMP_API_KEY`). For anything missing, it shows the command to run in a terminal. gh is not needed for the practice
- **"Start the practice"** creates a small repository, `worktree-kanban-practice` (`-2`, `-3`, … if the name is taken), in the folder you last used for cloning or creating (your home folder at first) and opens it in a new tab
- Speech bubbles then walk you through **create a task → approve → review the diff → merge**. The task's instructions are filled in for you. If no approval is requested (for example, with a permission mode that allows everything), that step is skipped. "✕" on the bubble stops the practice. You can delete the practice folder any time

## Move between repositories with tabs
The repository area at the top left is a set of tabs, and you can keep **up to 5** repositories open.

- Click a tab to switch to that repository's board
- The "+" on the right opens a repository in a new tab (choose from recently opened, a folder, a clone, or a new repository). If 5 are open, close a tab first
- Click the current tab again to replace its repository with another
- Close a tab with its "×". Closing or switching does not stop tasks running in that repository. Other tabs show the number of running tasks (blue) and tasks waiting for you (yellow)
- The base branch setting is remembered per repository and comes back when you switch tabs. Open tabs are still there at the next launch
- With two or more tabs, **All** appears at the left of the tabs (you can also open it from "All repositories" in the menu). It shows the cards of every open repository on one board (Todo, Running, Review, Done)
  - The bar on the left of each card and its label use the repository's color (the same color is used on the tabs, in Approvals & questions, and on the timeline). Click a label at the top to hide or show that repository
  - In each column, cards waiting for you come first, then higher priority, then newer. You can change priority on the card. Queued cards show their place in line across all repositories (the limit on tasks running at once is shared by all repositories)
  - The Done column shows the 30 newest. Click a card to switch to its repository's tab and open its details
  - On the timeline, choose "All repositories" to list tasks from every repository and group them "By repository"

## Use a folder not managed by git (video production and so on)
For work that is not code (making videos or documents, for example), you can open a folder that is not managed by git as it is.

- If you choose a folder that is not a git repository under "Choose a repository", it opens as a folder without git (this works even if git is not installed on the PC). The same goes for folders on a remote control host and in WSL
- If you choose "not managed by git" under "Source control" in "Create new", only an empty folder is created, without `git init` (it cannot be created on GitHub)
- Tasks do not create a worktree and run **directly in that folder**. They run in parallel up to the concurrency limit, so tasks touching the same files at the same time can collide
- The Diff and worktree tabs, merge, PR, and conflict resolution do not appear. When a task is finished, check the folder's contents and press "Mark done". "Mark done" appears on the card in the Review column, at the top of the detail panel, and at the end of the chat and log (it does not appear while you are in the middle of answering a question or spec check). "Discard" does not restore the folder's files
- Competition (several agents solving the same task) cannot be used, because the candidates cannot have separate working locations. Pipeline can be used (parallel branches run one at a time in the same folder)

## Tasks that do not change source (just generating SQL, for example)
You can also create tasks that end without changing source code, such as only writing MySQL SQL or only looking something up.

- Under "New task", check "**Do not change source (lookup or generating SQL only)**". The card shows "No source changes"
- No worktree or branch is created; the task runs in the repository folder as it is (it can read the code to look things up)
- The agent is told not to change source and to write what it produces in a code block in its reply. Claude Code runs with its file-editing tools (Edit, Write, and so on) blocked, and commands are confirmed on the card every time regardless of the permission mode in Settings (with "Plan only", that mode applies). Codex / Antigravity / Gemini / Cursor / OpenCode / Copilot / Amp / Pi / Droid run in a read-only plan mode
- The SQL or other output appears in the reply on the "Chat" tab. Once you have checked it, press "Mark done" (the same as tasks in a folder not managed by git). Diff, merge, and PR do not appear
- Competition and Pipelines with parallel paths cannot be used. The task cannot be split into subtasks either

## Priority and run order

Each task has a priority: **High**, **Normal** (the default), or **Low**. Choose it in "+ New task", or change it later on the task's "Info" tab. Cards show "↑High" or "↓Low" (Normal shows nothing).

- When the "Max parallel tasks" limit is reached, waiting tasks start in priority order, and tasks with the same priority start in the order they began waiting. Subtasks and parallel Pipeline branches use their parent's priority unless they have their own
- **Give way to urgent tasks**: turn on Settings → "General" → "When a high-priority task is waiting at the limit, pause a running lower-priority task" (off by default). Then a High task waiting for a slot pauses the lowest-priority running task (the most recently started one if there are several). The paused task's work so far is committed to its branch, and it goes back to waiting; when a slot frees up, it resumes automatically in the same conversation, where it stopped
- Even with that setting off, a waiting task's "Info" tab has "Pause a lower-priority task and start now" while a running task with a lower priority exists
- Stopping a paused task yourself sends it to Review instead of resuming it. Conversations (💬), tasks resolving a conflict, and tasks still running their setup script are never paused
- From the CLI / MCP: `kanban create --priority high …` / `create_task` with `priority`

## Drag cards between columns
You can change a card's column (state) by drag and drop on the board. This changes only the state, without waiting for a merge or PR.

- Todo → Running: starts the task
- Review → Done: marks it done without merging (the worktree and branch are kept, so you can bring it back later and continue; the Issue's Status in Projects becomes Done)
- Done → Review: brings back a task you marked done (a task whose worktree was cleaned up by a merge or PR cannot be brought back; use "Create a fix task" instead)
- Running tasks, conversations, and parent tasks with subtasks remaining cannot be moved. Merges and PR merges mark tasks done as before

The "Mark done" button at the top of the detail panel also marks a task done without merging or opening a PR (for example, when a task meant to change the source turned out not to need any change). If the worktree has no changes (committed, uncommitted, or untracked), the worktree and branch are cleaned up; if it has changes, they are kept, the same as dragging.

## Approve on the card
A card waiting for approval glows yellow. Check the command it is about to run and press "Allow / Deny / Always allow" right there.

## Detail panel (waiting for approval)
Opens when you click a card. You can check the full input and write a reason for denying to pass on to Claude. The log streams in real time.

## Worktree scripts (setup, cleanup, run)

Under "Branches and landing" in Settings, you can write three scripts per project. They are saved only on this machine and are not added to the repository. All of them run in the worktree folder, and nothing happens if they are empty.

- **Setup**: runs right after the worktree is created, before the agent starts (`npm install`, copying `.env`, and so on). If it fails, the agent does not start and the task ends in an error. If you fix it and retry, it runs again from setup. While it is running, you can stop it with "Pause"
- **Cleanup**: runs just before a worktree is removed by a merge, PR, or discard. If it fails, or has not finished after 5 minutes, a warning is logged and the worktree is removed anyway
- **Run**: a command for checking by hand, such as a development server. It never starts automatically (except in the [merge queue](#merge-queue), which runs it as a test after setup)

The buttons on the "worktree" tab in the detail panel start and stop the run script, and let you run setup and cleanup by hand (running cleanup by hand does not remove the worktree). Output appears there too. Only one script can run at a time per task. The run script is stopped when the worktree is removed and when the app quits.

Scripts run in sh / bash on macOS, Linux, and WSL, and stop at the first line that fails. On Windows, the lines are joined with `&&` and run in cmd. The following environment variables are available.

| Environment variable | Contents |
| --- | --- |
| `WORKTREE_KANBAN_ROOT` | The repository folder (for example `cp "$WORKTREE_KANBAN_ROOT/.env" .`) |
| `WORKTREE_KANBAN_WORKTREE` | This task's worktree folder |
| `WORKTREE_KANBAN_BRANCH` | This task's branch |
| `WORKTREE_KANBAN_BASE_BRANCH` | The base branch |
| `WORKTREE_KANBAN_TASK_ID` | The task's ID |
| `WORKTREE_KANBAN_PORT` | This task's port (see "Ports per task" below) |
| `WORKTREE_KANBAN_PORT_COUNT` | How many ports this task can use |
| `PORT` | The same number as `WORKTREE_KANBAN_PORT` |

### Done criteria checklist

When a task starts, the agent writes down 3–7 items for "what counts as done" from the instructions, and the card shows "Done criteria 0/5 met · Not checked yet". Besides what the instructions say, the items include what was decided in the spec check and conditions added when the request was reviewed.

When the agent finishes and the task goes to review, it marks each item "met" or "unverified" with evidence: the names of the tests it checked, the screens it looked at (such as the screen comparison), or places in the diff (such as `src/foo.js:120`). A "met" without evidence is treated as "unverified". The card shows "3/5 met · 2 unverified", and the detail panel's "Info" tab lists each item with its result and evidence, so a reviewer can tell from the checklist alone whether anything was left undone.

After a follow-up instruction, the agent is shown the current checklist and asked to add or change items for the follow-up and report them again. The agent writes the checklist as a ` ```done-checklist ` block (JSON) at the end of its reply; the block is not shown in the chat.


### Build from a design file and compare with the design

Attach a Figma link or a design image to the instructions and the agent's first message gets a note to build to that design (layout, spacing, colors, font sizes and so on). An image counts as a design when the instructions mention words such as "design", "mock" or "Figma", or when its file name looks like one (`top-mock.png`). The agent reads Figma links through the Figma MCP when it is available.

With "Compare screens before and after the change" turned on under Settings → Scripts, a task that becomes ready for review also gets the design and the built screen (the task's dev server captured at the design's width) side by side with differences in red, in the **Screens** tab. The **Design** list in that tab chooses which designs to compare and against which page (a plain image can be turned into a design there too). Comparing with a Figma frame needs a `node-id` in the link (select the frame and use "Copy link") and a Figma personal access token under Settings → Scripts.

For tasks with a design, the agent is asked to include a "Matches the design" item in the done criteria checklist, and the app rewrites that item from the comparison: met when every design differs by no more than "Max difference to count as Matches the design" (10% by default), otherwise unverified, with the percentage for each design as evidence.

### Test results on the card

Test results are read from the output of the setup and run scripts and from the PR's CI, and the card shows "◯ passed / ◯ failed / ◯ newly failed". "Newly failed" means tests that did not fail in the previous result from the same source (script or CI); it is 0 for the first result.

- **Scripts**: summaries from Jest, Vitest, `node --test`, pytest, `go test`, `cargo test`, Mocha, and RSpec are read. Output without a summary (such as a dev server) is ignored
- **CI**: once all of the PR's checks finish, each check counts as one

When tests fail, a "Fix it" button appears on the card to ask the agent to fix all of them. In the detail panel's "Info" tab, you can press "Fix it" for each failing test. After fixing script failures, the same script runs again to check (scripts you stopped yourself are not rerun). For CI failures, the fix is pushed to the PR's branch.

The merge queue uses these results too: even if a script exits with code 0, the card is not merged when the test results show failed tests, and it is removed from the queue with the names of the failed tests.

### Ports per task

A worktree only separates files, so running the same development server in parallel would normally make the ports collide. When a worktree is created, each task therefore gets 10 consecutive ports from the 20000–29999 range (`WORKTREE_KANBAN_PORT` through +9). The first port and how many each task gets can be changed per project in Settings > "Branches and landing" (and shared with your team through `.worktree-kanban/settings.json` in the repository; see [Settings](settings.md#share-with-team)). Ports used by other apps are avoided. The number stays the same across app restarts and is freed when the worktree is removed. The current number is shown on the "worktree" tab in the detail panel.

The agent receives the same environment variables as the scripts, so a server that reads `PORT` does not collide when the agent starts it either. Servers that read `PORT` (Next.js, Express, and so on) work as they are. For servers that do not, pass the number in the run script.

```sh
# Vite (a second server uses +1)
npm run dev -- --port "$WORKTREE_KANBAN_PORT" --strictPort &
API_PORT=$((WORKTREE_KANBAN_PORT + 1)) npm run api
```

In cmd on Windows, write `%WORKTREE_KANBAN_PORT%`.

### Built-in browser and Design Mode

The "Browser" tab in the detail panel opens the task's development server (`http://localhost:<WORKTREE_KANBAN_PORT>/`) inside the app. If a run script is set, "Start the dev server with the run script" starts it from the tab, and the page reloads every few seconds until the server is up. The address bar also takes a bare port number (such as `3001`). Sign-ins and other state are kept across app restarts.

The "+" to the right of the tabs above the address bar opens a new tab, so you can keep several pages open (up to 10 per task). A new tab opens the task's development server with the address bar selected, so you can type another URL right away. Close a tab with × or a middle click. While the app is open, each task remembers its tabs, and coming back from another task reopens the same tabs. Design Mode and the pen work on the page in the tab you are looking at.

Press "Design Mode" and click an element on the page to collect its HTML, the CSS rules that match it, its computed styles, and a screenshot (the click is not passed to the page; Esc stops). You can select up to 5 elements. Write what you want changed and send it: for a task that is waiting for review, failed, or done, it goes as a follow-up instruction with the screenshots attached. For a running task it goes as btw (screenshots cannot be sent then, only the HTML and CSS).

Press "Pen" to drag a line around part of the page. The circled area is collected as a screenshot that includes the red line, together with the HTML of the elements inside it (useful when your instruction covers several elements, like "tighten the spacing around here"). Circled areas count toward the same limit of 5, and the "Design Mode" and "Pen" buttons switch between the two tools.

While you are looking at a task on another machine through remote control, its development server runs on that machine, so the built-in browser cannot open it.

## Detail panel (diff and merge)
For a card in the Review column, you can look at the diff from the base branch before merging. You can merge into any branch you choose (or create a new one).

## Recap a task as a GIF and slides
For a task that is ready for review, done, or failed, the "Recap" button at the top of the detail panel sums up the task as a short **GIF** and **slides**. Paste them into a PR description, share them with your team, or post them on social media.

- The frames are: instructions (title and the start of the text) → main steps (the agent's TODOs and how many times each tool was used; only the tool counts when there are no TODOs) → screen changes → merge (target branch, PR, time taken, changed files and lines, tests, cost)
- Screen changes use the screenshots taken by [Compare screens before and after the change](settings.md), with Before and After side by side (up to 3 pages, the most changed first). For tasks without screenshots (the setting is off, or the repository has no screens), this frame is skipped and a change summary (changed files and lines) is shown instead
- You can choose "Hide cost" and "Hide the instruction text (title only)". Your choice is kept for next time
- When it is made, the dialog shows the GIF. "Save GIF…" and "Save slides…" (one HTML file with the images inside; flip with ← → or a click) save them where you like, and "Open PNG folder" opens one PNG per frame (1200×675). The GIF is 960×540, about 2.5 seconds per frame, and loops
- The files are kept in the app's data folder (`recap/cards/<task ID>`) and removed when the task is deleted. Through remote control you can make a recap of a task on the other machine, but saving and opening the folder work only for tasks on this machine

## Answer questions from the agent
Multiple-choice questions can be answered on the spot (multiple selection and free text under "Other" are supported).

When a question comes as text, the card becomes "Waiting for an answer", and you can answer in the box below.

![Waiting for an answer](images/en/awaiting.png)


## Answer from the menu bar (system tray)
An icon stays in the Mac menu bar (the system tray on Windows, and on Linux desktops that support it).
- On Mac it shows `▶2 ●3` next to the icon (tasks running · waiting on you). On Windows and Linux a red dot appears on the icon when something waits on you, and the numbers are in the tooltip
- Click the icon to open a small window listing approvals, agent questions and spec questions from all repositories; answer them on the spot (the same actions as the "Approvals & questions" screen)
- "Open in main" opens that task in the main window. On Mac this works even after the main window is closed
- The right-click menu opens the app or quits it
- Turn it on or off in Settings → "General" ("Stay in the menu bar…"). This is a per-machine setting, on by default. It is not shown in headless mode
## Point out what’s missing while you write instructions (instruction check)

While you write instructions in "New task", pause and the box below the field shows what’s missing. It catches gaps while you are still writing, before the agent starts and has to ask about the spec.

- **No completion condition**: it doesn’t say what “done” looks like (which tests should pass, how the screen should behave)
- **Vague target**: it doesn’t name the file, function, or screen to change
- **Vague words**: words like “nicely” or “somehow” that leave the agent to decide by its own taste

When something is missing and the same repository has similar past tasks, lines from their instructions that could fill the gap (for example “npm test passes” or “fix renderer/login.js”) are offered. Press "Add" to append one as a bullet at the end of the instructions. The check only compares text locally and does not use an agent (Issue boilerplate is never suggested). Press "×" to hide it in that dialog, or turn it off in Settings → "General".

## Help while writing instructions (@ for files and functions, # for tasks and issues)

Works in the instruction boxes of new tasks, conversations, follow-ups, and editing before start.

- **@ for file and function names**: type `@` and part of a name to get files and function / class definitions from the repository (in a task's follow-up box, from that task's worktree). Choose with ↑↓ and insert with Enter / Tab (Esc closes). Files go in as `@src/store.js` (Claude Code reads the file in this form) and functions as `` `loadCards` (src/store.js:12) ``. Files are those tracked by git (plus new files not added yet, excluding `.gitignore`d ones); functions are definitions whose name contains what you typed (2 characters or more)
- **# for tasks and issues**: type `#` to get this repository's tasks (title, ID, branch) and open GitHub issues (number, title). Tasks go in as `#task-1a2b3c4d` and issues as `#12`; when you send, a "References" section is added at the end of the instructions with the task's status, branch, worktree, PR, and a summary of its instructions and latest report, or the issue's title and URL, so the agent gets exactly what you meant without searching
- **Fold pasted logs**: pasting an error log or stack trace (8 lines or more) inserts only the key lines — error lines, the top of each stack trace and your own code's frames, and the last few lines — and attaches the full text as `pasted-log-….txt`. Library frames (`node_modules` and so on) and repeated lines are left out, with the number of skipped lines shown as `⋮ (12)`. "Paste as is" under the box puts the full text back and removes the attachment. Text pasted inside a code block (```) is left as is

It can be turned off in Settings → "General".

## Dictate instructions by voice (PC and phone)

When typing is a hassle, for example while you are out, you can speak a task’s instructions. What you say is tidied up locally first (fillers such as “um” and “uh”, or `えー` and `あのー` in Japanese, are removed, and spacing and punctuation are cleaned up) and then appended to the end of the instructions. Existing text is kept. The instruction check above then runs as usual and shows what’s missing and lines you could add. The task is not created right away: review the text and press "Create". Tidying is plain local text processing and does not use an agent.

- **PC (desktop app)**: press **"Voice input"** below the instructions in "New task" to start recording, and press it again to stop. The recording is transcribed by [Whisper](https://github.com/ggml-org/whisper.cpp) on this PC, and your voice is not sent outside the PC. You need Whisper (whisper.cpp’s `whisper-cli` or the Python `whisper`) and ffmpeg (on a Mac, `brew install whisper-cpp ffmpeg`). whisper.cpp also needs a model (such as `ggml-small.bin`), which is looked up in common places such as `~/.cache/whisper.cpp` or the `WHISPER_MODEL` environment variable. If you keep it elsewhere, enter the command and model under Settings → "General" → "Voice input" (this setting is per machine). When Whisper is not found, the microphone button is not shown; instead the app explains how to use the OS’s dictation (fn twice on a Mac, Win + H on Windows). The OS asks for microphone permission the first time you record.
- **Phone**: press **"Voice input"** below the instructions in "New task", speak, and press "Stop" when you are done. The browser’s speech recognition (Safari on iPhone, Chrome on Android, and so on) transcribes it, so your voice may be sent to the browser’s speech recognition service. Browsers without speech recognition do not show the button. The phone’s create screen also shows the instruction check (what’s missing and lines to add), just like on the PC.

## Pin down the spec through dialogue when a task is not specific enough
When you start a new task (written by hand or created from an Issue), the agent first reads the instructions and the repository, and judges whether the spec is settled enough to start development.

- If it is, development starts right away
- If not, it stops without changing files. The card turns light blue with "**Spec check**" and shows that development cannot start because the spec is not settled (🔔 and desktop notifications also appear). The agent's questions appear in the detail panel, and you answer in the box below
- Each time you answer, the agent judges again and asks further questions if needed. Once the spec is settled, it summarizes the decided spec and starts development in the same conversation
- During the spec check, the Issue's Status in Projects does not move to review (it stays In progress)
- You can turn this off with "If a new task is not specific enough, talk with the agent to pin down the spec before development starts" in Settings

## Review a plan before implementing
For big or risky work, stop before time and money go into an implementation that heads the wrong way. The per-project setting "Review a plan before implementing (when to ask for a plan)" decides which tasks get a plan step (default: "Never").

- For those tasks, before writing any code the agent proposes a plan — files to change, approach, how to verify, done-when, and concerns — and stops. If the spec check has questions, those come first
- The card shows "**Plan review**" (🔔 and desktop notifications also appear), and the end of the "Chat" tab shows the plan with three buttons
  - **OK, implement this plan**: implementation starts with that plan. You can edit the plan text right in the box; if you edit it and press OK, the edited plan is implemented
  - **Ask to revise**: write what to change and the agent redoes the plan, returning to "Plan review" (sending text from the box below does the same)
  - **Cancel**: stops without implementing. The card stays in review; delete it if you don't need it
- "Only tasks that look high-risk" checks locally (no agent) whether the instructions (title, body, Issue) mention authentication, money, data deletion, migrations, or secrets
- With "Only tasks marked on the card", "+ New task" shows "Review the plan before implementing"
- Scheduled tasks that start automatically, tasks that don't change source code, Pipelines, and competitions never get a plan step
- If the repository has `.worktree-kanban/map.md` (a map of the repository), it is given to the agent as material for the plan

## Repository map
When you open a repository for the first time, the agent reads it and writes a "map": an overview, the layout, the main modules, how to run it, how to test it, and things to watch out for. It is passed to the agent as background for every new task, and people can read it as an introduction to the repository. The "what was learned" notes below collect lessons from mistakes; the map prepares what is known from the start.

- The map is saved to `.worktree-kanban/map.md` in the repository. Commit it to share the same map with your team
- It is passed along with the first instruction of new tasks (if it is very long, the beginning is passed and the agent is told to read the rest from the file)
- See it from "…" at the top right → "Repository map". There you can edit it by hand, or press "Remake" to have the agent rewrite it to match the current code. Repositories that were already open before this feature can make one with "Make the map"
- To write the map, the default agent is called once on its own in the repository folder (it only reads files; it does not change them or run commands). It runs in the background, and a message appears when it is done
- At the bottom of the map dialog, the "Design decisions (ADR)" section lists the [ADRs](#architecture-decision-records-adr) (number, title, date and summary, newest first). Click one to read it in the dialog, or press "Open the file" to open it in your default app. The ADR list and folder are also given to the agent when it writes the map, so the map itself gets a section saying "for why things are this way, see `docs/adr/`"
- Folders not managed by git do not get a map
- You can turn this off with "When a repository is opened for the first time, have the agent make a "map" …" in Settings (per project)

## The repository's "what was learned" notes
When a task is completed or sent back (you send a follow-up asking for fixes to a task in review), the agent writes down short "pitfalls in this repository" (for example, "Run tests with npm run test:unit; e2e is slow, so do not use it"). This keeps the same send-backs from happening again.

- The suggestions appear at the end of the task's "Chat" tab (and in 🔔). Edit each one if needed, then choose "Approve and add" or "Skip"
- Only the approved ones are added as bullet points to `.worktree-kanban/notes.md` in the repository. Items already in the notes are not added again
- The notes are passed along with the first instruction of the next tasks. You can also edit the file by hand. Commit it to share the same notes with your team
- To write the suggestions, the task's agent is called once more on its own (it does not change files; if there is nothing worth noting, nothing appears)
- You can turn this off with "When a task is completed or sent back, have the agent write down the pitfalls of this repository" in Settings (per project)

## Architecture decision records (ADR)
When a task is ready for review, the agent drafts a short document (an ADR: Architecture Decision Record) on what was chosen and why the alternatives were not. Six months later, when you wonder "why is it like this?", the answer is in the repository.

- The draft appears at the end of the task's "Chat" tab as awaiting approval (and in 🔔). Edit the title and body (Markdown) if needed, then choose "Approve and commit" or "Don't keep"
- It contains a title, the date, the task name, context, the decision, the alternatives not chosen and why, and the consequences. If there is no design decision worth recording (a small fix, for example), nothing appears
- Approving writes it to `docs/adr/NNNN-short-title.md` in the worktree (numbered from 0001; non-English titles are kept in the file name) and commits it to the task branch as `docs: ADR NNNN title`. It is part of the merge or PR and shows in the diff
- When the task is sent back and is ready for review again, the draft is rewritten. If an ADR was already approved, the revision updates that file ("Don't keep" leaves it as it was)
- If a draft is still awaiting approval when you open "Merge…" or "Create PR", it is shown there, and you can choose "Approve, commit, then continue", "Don't keep", or "Decide later (don't include the ADR)". The merge queue does not stop for a pending draft; it merges without the ADR
- The first instruction of new tasks includes a list of ADR titles and file paths (up to the 30 newest)
- To write the draft, the task's agent is called once more on its own (it does not change files)
- You can turn this off with "When a task is ready for review, have the agent draft an architecture decision record (ADR)" in Settings, and change the folder (both per project)

## Search everything (⌘K / Ctrl+K)
The "Search" button at the top (or ⌘K on Mac, Ctrl+K on Windows and Linux) opens one search box that looks through several things at once:

- **Cards**: title, instructions, the conversation (your instructions and the agent's replies; tool output is not searched), and the Issue number (`#42`, `ENG-123`). Done tasks and conversations are included
- **Design decisions (ADR)**: the title and body of the files in the ADR folder (`docs/adr` unless changed in Settings)
- **Learnings**: each item of `.worktree-kanban/notes.md`
- **Repository map**: each section of `.worktree-kanban/map.md`, if the file exists

How it works:

- Separate words with spaces to find only what contains all of them. Upper/lower case and full-width/half-width differences are ignored
- Results are grouped by kind, with the part around the match. Title matches come first, then the newest. Each kind shows up to 20; add words to narrow down when there are more
- Click a result (or use ↑ / ↓ and Enter) to open it: a card opens its detail panel (switching the repository tab if needed), and a document opens in the dialog, scrolled to the match. "← Back to search" keeps your words
- With several repository tabs open, choose "This repository" or "All open repositories"
- The same search is available to the phone page, remote control, and the CLI API (`search:query`, `search:doc`)

## Manual steps for a person
To avoid "merged, but it does not work in production" (a missing environment variable, a migration nobody ran), steps outside the code that need a person are shown on the card as a checklist (for example, "Add the STRIPE_KEY environment variable in production", "Run the migrations in production", "Configure it in the Apple admin console").

- The agent is asked to list such steps at the end of its final reply (they are hidden from the chat)
- Each time the agent finishes, the diff is also checked: environment variables newly read by the code (not tests) or added to `.env.example` and similar files (names already used in the base commit are skipped), and new migration files are added, marked "from diff". If the agent wrote the same step, they are merged into one
- Board cards show "N manual steps left" with the steps still to do, and you can check them off right there. The detail panel's "Info" tab lets you check, remove, and add your own steps
- The list stays after merging or marking done. If steps are still left when the task is done, 🔔 tells you, and the "While you were away" screen lists the task under "Manual steps left" until they are checked off

## Run tasks at a set time (Task scheduler)

Press the menu button (three lines) at the left end of the top bar to switch between "Kanban", "Task scheduler", and "Settings". Kanban is the usual board. For Settings, see [settings.md](settings.md).

Task scheduler shows the schedules of the repository you have open as cards. Each card shows the task name and the last run date ("Not run yet" if it has not run). Open a card to see the repeat setting, next run time, instructions, agent, skill, and run history. "Open card" in the history takes you to the kanban card created at that time.

**There are two ways to register a schedule.**

- Register a new one from "New schedule" in Task scheduler
- From "Add to schedule" in a kanban task's detail panel, register by copying that task's contents (title, instructions, skill, agent, model). Pipeline, competition, and custom agent choices carry over too. Attachments are not copied. If the original Pipeline or the like no longer exists and cannot be chosen, the edit screen shows a warning

**Repeat** can be once, every N minutes (1–1440), hourly, daily, weekly (several weekdays can be chosen), or monthly. Times are local to the PC running the app. If you choose a day that does not exist in a month, such as the 31st with monthly, it runs on the last day of that month.

**What you can do from an open card:**

| Button | What it does |
|---|---|
| Run now | Creates a task on the kanban and starts it right away. The next scheduled run does not change |
| Create the task only | Creates a task on the kanban without starting it. While that card stays in Todo, the next scheduled runs are skipped |
| Edit | Changes the instructions, repeat setting, and so on |
| Pause / Resume | Nothing runs while it is paused. For a "Once" schedule that has already run, change the date and time with "Edit" before resuming |
| Delete | Deletes the schedule. Tasks already created remain |

At the set time, it creates an ordinary card and starts it. Approvals, the concurrency limit, and review after that are the same as for a task you created by hand. So that it does not stop when nobody is watching, no spec check is done.

**Schedules run only while the app is running** (the OS scheduler is not used). Schedules of repositories not open in a tab also run. During remote control, they run in the host app.

Because they run unattended, they do not run in the following cases. The outcome is kept in the run history.

| Situation | What happens |
|---|---|
| More than 10 minutes late (the app was closed or the PC was asleep) | Skips to the next run. Only schedules with "If the time has passed, catch up once after launch" checked run once |
| The previous card is still in Todo, queued, or running | Skips this run (the same task does not pile up) |
| It cannot run, for example because its Pipeline was deleted | Recorded as a failure with a notification, and moves to the next run. Pressing the notification opens Task scheduler |
| The repository folder is gone | Recorded as a failure with a notification, and the schedule is paused. When the folder is back, open that repository and "Resume" |

### Create a card for each new Issue (Issue watch)

Choose "Issue watch" under "Type" in a schedule, and at each repeat it checks the open GitHub Issues and creates one card per new Issue. "Repeat" sets how often it checks ("Every N minutes", or hourly, daily, and so on). This uses `gh`. Without `gh`, it reads through the GitHub API (public repositories only).

| Setting | What it does |
|---|---|
| Labels | Comma-separated. Only Issues with all of them are included. Leave empty for no filter |
| Author | Only Issues created by this person are included. `@me` is the user signed in to `gh`. Leave empty for no filter |
| What to do with created cards | Choose "Just place them in Todo" or "Start automatically" |
| Additional instructions | Optional. Sent to the agent along with the Issue |

- **Which Issues count**: Issues that already exist at registration are not included. Only Issues created afterward become cards (including ones that receive the target label later)
- **One card per Issue**: an Issue that already became a card, or that already has a card, does not get another. Deleting a card does not recreate it
- **Cards per check**: up to 10 cards per check. The rest are created next time, oldest first
- **Spec check**: cards placed in Todo get the usual spec check when started. Cards started automatically do not
- **When a check is late**: Issues created while the app was closed or the schedule was paused are picked up at the next check
- **Run history**: only card creation and failures are kept. A check with no new Issues only updates "Last checked" in the detail view. If reading keeps failing, you are notified only the first time
- **Check now**: "Check now" in the detail view checks without waiting. Cards are handled according to the schedule's setting

> The Issue body and comments become instructions to the agent as they are. Anyone can write them in a public repository, so narrow the target by label or author when you choose "Start automatically".

### Have AI propose improvement tasks (Improvement proposals)

Choose "Improvement proposals" under "Type" in a schedule, and at each repeat (once a day suits it) the app reviews the repository and places improvement candidates as cards in a **Proposals** column at the left of the board. The column only appears while there are proposals to choose from.

| Setting | What it does |
|---|---|
| Signals to look at | TODO / FIXME comments (`git grep`), lint warnings (runs the `lint` script in `package.json`; scripts that rewrite files, such as ones with `--fix` or `--write`, are not run), outdated npm dependencies (`npm outdated`), flaky tests (the records of "Spot flaky tests"), and low coverage (reads `coverage/coverage-summary.json` or `lcov.info` if present; without a report the agent judges from the code) |
| Maximum proposals per run | 1–10 (5 by default) |
| Agent / model | The agent that writes the proposals, and the agent the created tasks use. Pipelines and competitions write the proposals with the default agent |
| Additional instructions | Optional. Areas to focus on, things to avoid, and so on |

- **In idle time**: when the time comes, it waits until no task is running or queued in that repository, then runs. If tasks keep running for 6 hours or until the next scheduled time, that run is skipped
- **Nothing starts by itself**: proposals stay in the Proposals column and cannot be started. "Make a task" (on the card or in the detail panel) turns one into a normal Todo task; start it as usual. "Dismiss" removes it, and the same proposal is not made again
- **You can see it came from AI**: cards made from proposals keep an "AI proposal" chip with the signal it came from, even after they become tasks. The Info tab shows which agent proposed it, from which signal, and why
- **No duplicates**: titles that match an existing task or a dismissed proposal are not proposed again
- **Propose now**: "Propose now" in the schedule's detail view runs it right away, without waiting for running tasks
- No files are changed while proposals are made. If you defined your own board columns, a column whose condition is "AI improvement proposal" (`proposal: true`) is used instead of adding one Only people with write access can add labels. Also, even when the project's permission mode is "Allow everything automatically", tasks created from Issues run with file edits automatic and commands needing approval (`acceptEdits`). A malicious Issue can never run commands without approval.

## Set a task aside for later (pause it and bring it back at a set time)

Tasks you won't work on right away, or ideas you don't want to run yet, can be taken off the board and kept aside. This is separate from "Stop" (which stops a running agent): the task keeps its state (Todo, Review, or Error) and is just hidden from the columns.

- **Setting aside**: press "Later" in a task's details and choose when to bring it back (in 1 hour, tonight 8:00 PM, tomorrow 9:00 AM, next Monday 9:00 AM, a date and time you pick, or no time). In "New task", "Save for later" creates the task without starting it, sets it aside, and then lets you choose the time (closing that dialog keeps it aside with no time).
- **The Later list**: the "Later" button at the top shows how many tasks are set aside. It lists them with the soonest first, and you can "Change time" or "Bring back now"; click a title to open its details.
- **Coming back**: at the chosen time the task goes back to its column and you get a bell and desktop notification. If the app was closed at that time, it comes back the next time the app starts. Tasks with no time stay aside until you bring them back. Starting a task that is set aside, or sending it a follow-up, also puts it back on the board.
- **Which tasks**: Todo, Review and Error tasks. Running or queued tasks (stop them first), completed tasks, conversations, subtasks, tasks running subtasks or Pipeline parallel branches, and tasks in the merge queue can't be set aside.
- Unlike the Task scheduler (which creates and runs a new task at a set time), this is for putting an existing task aside and being reminded of it later. It is not started automatically when it comes back.

## Write a daily or weekly digest

Turn on "Use the daily & weekly digest" under General in Settings (off by default), and "Daily & weekly digest" appears in the "More" menu (…) of the header. Choose a period and a scope, and the app writes up these four things:

| Item | What it covers |
|---|---|
| Merged | Tasks merged during the period (including merged PRs), with the PR URL |
| Awaiting review | Tasks now in Review that are not stuck |
| Stuck | Tasks that failed, wait for an answer to a question or a spec check, wait for approval, or have a conflict, with the reason |
| Spent | The total amount spent during the period |

- **Period**: "Last 24 hours" or "Last 7 days"
- **Scope**: "This project" or "All projects". For all projects, each line starts with the project name
- **What you can do with it**: "Copy" puts the text on the clipboard. "Post to Slack" posts to Slack's notification channel, and "Post to Notion" creates a subpage under Notion's "Page for the digest" (see [Integrations](integrations.md))
- **Make a GIF and slides**: "Make GIF & slides" turns the digest into a GIF and slides in the same style as a [task recap](#recap-a-task-as-a-gif-and-slides). The frames are: totals (how many were merged, are waiting for review and are stuck, and how much was spent) → merged → waiting for review → stuck; empty ones are skipped (up to 8 items each). You can choose "Hide cost". Save and open the PNG folder with the same buttons as for a task recap. The last one made is kept for each period and scope
- **Post at a set time every day**: in the task scheduler, choose "Write the daily & weekly digest" as the type, and set the period, scope, and where to post (Slack, Notion, or both). At the set time the digest is posted without creating a card, and the result is kept in the run history. You are notified if posting fails. While the digest is turned off in Settings, scheduled runs are skipped

## Estimate before you start
On the new task screen, once you write a title and instructions, an estimate such as "Estimate: about 15 min · $0.8 · 30% sent back" appears under the instructions, based on **similar tasks** finished earlier in the same repository (nothing is shown when there are none). Similarity is decided locally the same way as for skill suggestions, by comparing titles and instructions. Time (how long the agent ran) and cost are the median of the similar tasks. The sent-back rate is the share of those tasks that got follow-up instructions while waiting for review. Send-backs are counted from this version on, so tasks finished earlier are not included in the rate.

- When it looks like 45 minutes or $3 or more, it suggests splitting the work into subtasks. "Add "split into subtasks" to the instructions" appends that request to the end of the instructions
- When the work is large, or half or more of the similar tasks were sent back, it suggests a stronger model. "Choose a model" opens the model field under "More options"

## Split work into subtasks
A large task can be split into several subtasks that separate agents work on in parallel or in order.

- **How it works**: one branch is created for the parent task, and subtasks run in worktrees and branches split from it. A finished subtask is merged into the parent branch. When all subtasks are "Done", the parent agent does the final pass (checking the seams and running tests), then sends the task to review (if nothing was merged, it skips the final pass and leaves things as they are). Review, merge, and PR happen on the parent task
- **In order or in parallel**: for each subtask, the agent looks at the contents and decides which subtasks must finish first. When running automatically, once the earlier subtasks are merged, the following ones start from the parent branch (with the earlier changes in it). This order is a guideline and does not block starting a single subtask (below)
- **Hand work to another agent (delegation)**: when an instruction (the first one or a follow-up) names an agent for some work, such as "do the API with codex-astra" or "let claude-opus do the screen", that work becomes a subtask that runs on the named agent. You can name the agents you use (Codex, Claude, and so on) and this project's custom agents (by name). A name that is not in the list, such as "claude-opus", is split into an agent (Claude) and a model (opus). Because you asked for it explicitly, the subtasks start right away without a proposal to confirm. Work without a named agent becomes a subtask for the parent's agent, or is done in the final pass. In a subtask proposal and in "Edit subtasks" you can also pick the agent for each subtask (empty means the parent's agent). If the named agent is not found or is turned off, the subtask runs on the parent's agent and the log says so.
- **Start a single subtask**: the "Start" button on the "Subtasks" tab (or dragging to the "Working" column) starts just that subtask without running the others. If the parent has not started, only the parent branch is created and the parent agent does not run (no order is decided either). A subtask started individually stops at review when it finishes, so check the diff and press "Merge in" to merge it into the parent branch. To run all the rest, press "Run the rest automatically"
- **Change state by drag and drop**: on the "Subtasks" tab, subtasks are arranged in "Not started / Working / Review / Done" columns, and you can drag them to change state. A merge does not by itself change the state (one started individually stays in the Review column even after being merged in, so move it to Done)
  - Not started → Working: starts just that subtask / Not started → Done: marks it done without starting
  - Review → Done: one already merged in becomes done. One not yet merged in is marked done without merging (that subtask's worktree and branch are removed)
  - Done or merged in → Not started: redo it (changes merged earlier stay on the parent branch) / Done → Review: bring back a merged one
  - A subtask that is working cannot be moved, and none can be moved while the parent is running
- **Proposals from the agent**: during the spec check (above), if the agent decides a task is large enough to split, the card becomes "**Subtask proposal**". At the end of the "Chat" tab, edit the subtasks' names and instructions, then choose to use subtasks or to continue without splitting. When you send a follow-up instruction on the same card, the agent can propose subtasks again for a large instruction (as many times as you like, once the previous subtasks have all finished). The earlier round stays on the "Subtasks" tab, the new round is added and run, and the finishing pass covers the new round. A task created from an Issue can also choose to create sub-issues under the parent Issue in its service (after a confirmation)
- **Decide by hand**: on the "Progress" tab of a task that has not started, add subtasks with "Edit subtasks". After that, edit them on the "Subtasks" tab (the agent decides the order when the task starts)
- **Sub-issues**: when you create a task from an Issue that has open sub-issues, each becomes a subtask. The PR or MR body includes a line for the parent Issue and for each merged sub-issue (`Closes #…` on GitHub). This works with GitHub, GitLab, Linear, and Jira ([integrations.md](integrations.md))
- **How to merge**: before starting (in the subtask editor or the proposal form), choose "Merge into the parent branch automatically" or "Merge after I check it". If you choose to check, a finished subtask becomes "Waiting for review", so look at the diff and press "Merge in". The default can be changed under "Task defaults" in Settings
- **Conflicts**: if subtasks' changes collide, the parent agent resolves them automatically and moves on. If it cannot, the subtask shows "Resolve conflict" in the Subtasks tab, and a "Conflict" area appears at the end of the Chat tab of both the parent task and that subtask. Whichever way you resolve it, the subtask's merge is finished and the remaining subtasks continue automatically
  - "Have … on the parent task resolve it" / "Resolve it myself": resolve it in the parent task's worktree, as with an ordinary conflict
  - Write instructions in the parent task's message box: the merge is started and your instructions are passed to the agent
  - "Have … on the subtask resolve it", or open the subtask and write instructions: the subtask merges in the parent branch and fixes the conflict. When the subtask finishes, the merge into the parent branch is retried automatically
  - "Retry the merge": abort the parent's merge and try merging the subtask's current branch again
- **Progress**: the parent card shows something like "Subtasks 2/4 done" and a bar divided by the number of subtasks. Running subtask cards also appear on the board. Each subtask card starts with a "Parent …" row (click it to open the parent task) and shares a colored stripe on its right edge with its parent, so you can tell at a glance which parent it belongs to. When a subtask is in the same column as its parent, it is listed right under the parent, slightly indented (parallel Pipeline branch cards work the same way). Merged subtask cards are cleared from the board and stay on the parent's "Subtasks" tab. While subtasks are running, the parent appears in the "Running" column. The "Progress" tab in the detail panel shows overall progress (the share done; the numbers done, working, and not started; the subtasks running now; and the cost of the parent and subtasks combined). A task with subtasks gets a "Subtasks" tab showing each subtask's state, assignee, cost, and the report for merged ones. Click a card on the "Subtasks" tab to open that subtask's details in a modal. A running subtask (Working or Review) shows the same contents as a task's detail panel (chat, log, diff, progress and TODO, answering questions, follow-up instructions), and closing it returns you to the parent's "Subtasks" tab. A subtask that has not started or has finished shows what to do, the report, and whether it was merged (one not started can also be started from there, and "Edit" changes its name and contents; the subtask then runs with those contents)
- Pipeline, competition, and tasks in folders not managed by git cannot be split into subtasks
- Cards for branches created automatically by a Pipeline's Parallel get a "Subtasks" label on the board (even if the step's name does not include "subtask")

## Choose a skill
Press "⚡ Choose a skill" to see the available skills as cards. You can choose one. The chosen skill appears as a label above the input box.

![Choosing a skill from cards](images/en/skill-picker.png)

## Attach files to instructions
The input boxes for "New task" and "Conversation" (both when starting and for later messages), the follow-up instruction box at the bottom of a task's details (including answers to questions and conversations about a finished task), and the editor on the "Progress" tab of a task that has not started accept images, PDFs, text, and other files.

- There are three ways to attach: **paste** into the box (⌘V / Ctrl+V; screenshots can be pasted directly), **drag and drop**, and the "Attach files" button below the box
- Attached files are listed below the box (remove them with ×). Up to 10 files, 20 MB in total
- Attachments are saved in an app folder outside the working folder (worktree or repository). The saved location is added at the end of the instruction, so any agent can read them from there
  - Claude Code receives images (PNG / JPEG / GIF / WebP, up to 3.5 MB) directly attached to the message
  - Codex / Antigravity / Gemini / Cursor / OpenCode / Copilot / Amp / Pi / Droid, and files other than images, are read from the saved location
- Files attached from a remote control client are sent to the host and saved there
- The names of attached images and files appear in the log under your instruction. For a task that has not started, they also appear in the editor on the "Progress" tab, where you can remove them with × or add new ones (applied when you press "Save"). Discarding a task also deletes its attachments

## Create from an Issue
Press "+ New task", choose "Create from a GitHub Issue" in the tabs at the top, and choose an Issue number and a conversation (session). If you enter several numbers, each becomes a card and they run in parallel. The tab shows the service chosen under "Issue sync" (for GitLab, Linear, and Jira, see [integrations.md](integrations.md)).

## Resolve conflicts
When a merge conflicts, you can ask the agent to resolve it or fix it yourself. If the merge target moves on after a PR is created and the PR conflicts, you can resolve it the same way in the app and update the PR.

## Early warning when tasks touch the same files
When tasks running in parallel, before they are merged, start changing the same file, both cards show something like "auth.js overlaps with #15" and you get a notification (tasks made from an Issue are named by the Issue number, others by their title). If both change the same function, the function is named too: "login() in auth.js overlaps with #15". The check runs every 30 seconds, when an agent finishes, and after a merge. It compares each task's changes since it branched off the base branch, including uncommitted and untracked files. A parent and its subtasks, a Pipeline step and its branches, and competing tasks are expected to overlap, so they are not reported.

Open the card and choose in the Chat tab:

- **Make one wait**: make "This task" or the other one wait until the other is merged. If it is running, it is stopped; once the other task is merged or finished (or discarded), it continues automatically (if the other task was merged into the base branch, the agent is told to merge that in first). "Stop waiting and continue" continues right away. Sending a follow-up also stops the wait.
- **Merge one first**: opens the "Merge…" dialog for the task you pick. Disabled while that task is running.
- **Keep going**: hides this overlap. You are told again if more files start to overlap.

Catching up with the base branch after a merge is handled by the "commits behind" notice and the "Catch up" buttons; this warning is the earlier step, while the tasks are still in progress.

## Talk to an agent without a task (💬 Conversation)
Press "💬 Conversation" at the top to start a conversation not tied to a task (questions about this repository, lookups, advice, and so on). You can choose which of your agents to talk to. Conversations do not appear in board columns; open the list from the "💬 Conversation" button (the number on the button is the number of conversations, and a yellow count appears when any are waiting for your reply). Choose a conversation to open it in a modal at the center of the screen, and continue in the box below.

The agent's replies and your instructions in the log are rendered as Markdown (headings, lists, tables, code blocks, and so on).

- No worktree or branch is created; it runs in the repository folder as it is. It does not commit, merge, or create PRs
- Because it works on your local working files, file changes and commands are confirmed on the card every time (when the permission mode in Settings is "Plan only" or "Allow everything automatically", that mode applies)
- It does not count toward the concurrency limit, so you get a reply right away even when tasks are backed up
- When you want work done, press "📝 Make a task" to create a task that runs in a worktree as a continuation of the conversation (the conversation itself stays). Between Claude Code agents the conversation itself carries over. In other cases (a Codex / Antigravity / Gemini / Cursor / OpenCode / Copilot / Amp / Pi / Droid conversation, or a task on a different agent), the exchange is passed along with the first instruction

## Switch conversations (sessions)
Under "Conversation" in the detail panel, choose which conversation the next run uses. If a task continued from an existing conversation, it shows where it came from.

## See progress
The "Progress" tab in the detail panel shows how far a task has come.

![The robot works on its card, and in the Progress tab it walks the road of TODO flags to the finish line](images/en/feature-progress.gif)

- State, start time and elapsed time, agent, and cost
- The agent's pixel-art robot walks along a road of TODO flags to the TODO it is on now. A speech bubble shows what it is doing (editing, running a command, searching, and so on); it raises its hand while it waits for your approval or reply, waits just before the finish line while the task is in review, and jumps at the goal when the task is done. Cards on the board show the same robot working at a desk, with a segmented TODO bar (when your OS is set to reduce motion, it is drawn as a still picture)
- TODOs written by the agent (TodoWrite on Claude Code, TODO lists on Codex, Gemini, and Cursor; Antigravity does not report TODOs, so the list stays empty), grouped into done, in progress, and upcoming, with a bar showing the share done. A Pipeline shows the current step's TODOs, and shows each branch's TODOs while waiting for parallel branches
- For a Pipeline, the flowchart from Settings is drawn as is, with steps colored as finished (green), running (blue), stopped (orange), and upcoming. Lines already passed are green, and the line toward the current step animates in blue. Zoom the flowchart with the buttons at the top right, or with ⌘ (Ctrl) + scroll or a pinch ("Fit" fits it to the frame's width). Below it are each step's time, cost, judgment, and the report passed to the next step. When the task is stopped in review or has failed, "Restart from here" on a step returns to just before that step's first run ([Restore an earlier point](#restore-an-earlier-point))
- Recent work (tool calls and replies), newest first. See "Log" for details
- For a task that has not started, you can edit the title and first instruction here (after it starts, the instruction can be seen at the top of "Chat")

For a competition task, the list of candidates, "Adopt", and "Compare" also appear here. For a subtask, the parent task and how it merges appear. For a task split into subtasks, overall progress appears, and each subtask's state and actions are on the "Subtasks" tab.

## Timeline (see work over time)

Choose "Timeline" in the menu (three lines) to see tasks along a time axis: time runs left to right, one row per task.

- Blue: the agent was running
- Gray: queued, waiting for a free slot
- Orange: stopped waiting for a person — a tool approval, an answer to a question, or the spec check
- Purple: the agent finished and the task waited for review or merge
- Green line: when the task was merged (or marked done)

The summary shows the running time, the time spent waiting on people and its share, and the tasks that waited longest. Pick 24 hours, 3 days or 7 days, and switch to "By agent" to group rows per agent. Hover a bar for its times and length; click a task name to open its card. Use it to see where work sat waiting on you, and to rethink when you clear reviews in batches or how you set priorities.

State changes are recorded from this version on. Older tasks are drawn as approximate (striped) bars from their start, finish and merge times.

## Restore an earlier point
This is separate from moving a card between columns ("Move back", from Done to Review). Here, the work itself returns to a recorded point.

You can restore both a **Pipeline step** and a **run of the agent**, with the same action. The point is just before that run started. "Restart from here" on a step returns to just before that step's first run. After restoring, the instruction from that point is sent again and the task starts right away.

What returns is the **files**, the **Pipeline progress**, and the **conversation**. Changes after that point are discarded and not kept. The restore cannot be undone. Money already spent is not refunded. Logs after that point disappear, and the history from that point onward disappears too (it is recorded again once work starts). Files git ignores, such as `node_modules`, stay. Uncommitted changes you made by hand are included in the point taken just before the agent next starts.

A point is recorded each time, just before the agent starts (up to 100, oldest first; older ones are dropped past that). The following runs are not recorded:

- A conversation after the task is done
- A run that resolves a conflict
- Resuming an interrupted task
- A task in a folder not managed by git

### Where to restore from
- In the workflow in the detail panel, "Restart from here" appears when that step has a first run
- The "History" on the Progress tab lists each run newest first, and "Return here" goes back to just before that run
- The confirmation dialog says that later changes are discarded and cannot be undone, and that work starts right away
- When you cannot restore, the button is disabled and the reason is shown

### When you cannot restore
You cannot restore in the following cases. If restoring the files fails partway, the card stays as it is and an error is shown (the same happens when the recorded point has no files to restore).

- Any state other than review or failed (running, queued, done, and so on)
- Waiting for parallel branches to finish, or a conflict is present
- The task has subtasks that have started
- The task is done, already merged, or has no worktree
- A PR has been created
- On a parallel branch, the parent task has already merged it
- A folder not managed by git (the files cannot be restored)

Steps on a parallel branch cannot be restored from the parent task after the join (the branch card has been cleaned up). Only the parent's points are shown.

### How the conversation is handled
How the conversation is restored differs by agent.

- When that point has no conversation: a new conversation starts. The first run of a Pipeline step is always this
- When the run was about to continue another conversation: the source conversation is left unchanged. Only which conversation is used returns to that point
- Claude Code: if no other card is using that conversation, the conversation file is at least as large as it was at that point, and the boundary is a line break, the file is truncated to that size and the same conversation continues. If those conditions are not met, a new conversation starts, as in the next case
- Codex / Antigravity / Gemini / Cursor / OpenCode / Copilot / Amp / Pi / Droid (and Claude Code when the conditions are not met): a new conversation starts, and a handoff built from the instructions and replies in the log (up to 8,000 characters) is placed before the instruction

## Terminal (type commands yourself)

You can open a shell inside the app and type commands yourself. Agents still run in the background as before; this is a separate shell.

- **Task terminal**: the "Terminal" tab in the task details opens a shell in that task's worktree (one per task). For a git task it can be opened once the task has started and its worktree exists. For a folder not managed by git, and for conversations, it opens in that folder
- **Terminal panel**: the "Terminal" button at the top (or Ctrl + `) opens a panel at the bottom of the window. "+" opens a new shell in the current repository's folder (or your home folder), and you can open as many as you like. "This task" shows the open task's terminal in the panel. Drag the top edge to change the height
- A terminal can be shown in one place at a time. If you show it in the panel, the task tab shows "Show here" to bring it back
- Shells keep running when you switch tabs, close the task details, or hide the panel. "×" on a panel tab ends the shell. Deleting a task also ends its terminal, and so does quitting the app
- The shell is your login shell (`$SHELL`) on Mac and Linux, and PowerShell 7 (`pwsh`) on Windows, or Windows PowerShell if it is not installed. For a repository inside WSL, it opens that distribution's shell
- Copy with ⌘C (Ctrl+C on Windows and Linux while text is selected, or Ctrl+Shift+C) and paste with ⌘V / Ctrl+V
- If the built-in terminal cannot start on that PC (neither the bundled node-pty nor python3 can be used), "Open in external terminal" opens the OS terminal in the same folder instead
- During remote control, terminals opened on host tabs run on the host. The panel lists both the host's terminals and this machine's. From a phone, it can be used only after you allow it (see [Use from your phone](mobile.md))

## btw (send a message while running)
From the "btw" tab of a running card, you can send a message to Claude without stopping its work. Once received, it shows "Delivered". Codex (when running on app-server) also receives it without stopping. CLIs that run over ACP, such as Cursor, Gemini, OpenCode, and Copilot CLI, stop the current work and continue with the message added (see [Agents](agents.md)).

![btw tab](images/en/btw.png)

## Choose the merge target
Press "Merge…" to choose the target branch. You can also create a new branch, or keep working on the task after the merge.

![Dialog for choosing the merge target branch](images/en/merge-dialog.png)

## Merge queue
Put reviewed cards in the "queue", and the app works through them one at a time per repository: catch up with the merge target (base) → test → merge. This helps you wrap up many tasks at once when you run lots of them in parallel.

- **Adding a card**: In the "Merge…" dialog, choose the target, whether to push, and whether to keep the task after merging, then press "Add to merge queue" (not available when merging into a new branch). The card shows its place, such as "Merge queue #2"
- **1. Catch up with the base**: New commits on the target are merged into the task branch (when pushing, the local target is first brought up to date with origin). If this conflicts, the merge is undone, the card leaves the queue and shows a "conflict"; resolve it as usual, then add it again
- **2. Test**: The project's **setup** and then **run** scripts run in the worktree (each passes with exit code 0; any that are not set are skipped, and if neither is set the card goes on without tests). You can see the output in the "worktree" tab of the details. If a test fails, the card is not merged: it leaves the queue, and the reason is shown on the card and in the chat, with a notification. Make the run script something that finishes (such as tests). If it does not finish in 30 minutes, it fails with a timeout
- **3. Merge**: If the target moved during testing, it catches up and tests again (up to 3 times). Then it merges the same way as "Merge…"
- **Removing a card**: Press "Remove from queue" at the top of the details. During a test, the running script is stopped first. Sending a follow-up instruction while waiting also removes it from the queue (add it again when done)
- While a card is being processed, you cannot send follow-ups, discard it, create a PR, or move it between columns. If you quit the app, the queue continues on the next launch

## Run to completion automatically
Turn on "Run new tasks to completion automatically" in the project settings (Task defaults), and tasks created after that ask you only the spec questions, then go all the way to merged and Done on their own (off by default; it cannot be chosen per task). The card shows the current stage, such as "Auto: testing".

- **Design stage (with you)**: If a task is not specific enough, it stops for the spec questions as usual. Once you answer and the spec is settled, it no longer waits for people. The agent decides whether to split into subtasks, and if it does, they are created and run right away (and merged into the parent branch automatically). No plan review is inserted
- **Development (fully automatic)**: All approvals are allowed automatically. Questions from the agent are not answered; the agent is asked to decide and keep going (if it stops with a question in text, it is told to decide for itself, up to 3 times in a row). Turn this on only for repositories where you are fine letting the agent run commands
- **1. Test**: When the task is ready for review, the setup and then run scripts run, the same as in the [merge queue](#merge-queue) (skipped if not set). If they fail, the agent is asked to fix them, with the output attached
- **2. Review**: Another agent (a different one from the agent that did the work if available, otherwise a new conversation with the same CLI) reviews the diff. If it has comments, the agent fixes them and the checks start again from the tests. Fixing tests and fixing review comments are each tried up to 3 times
- **3. PR and CI**: Then a PR is created. If there is CI, the PR is merged after it passes; if not, it is merged right after it is created (if no check appears within 90 seconds, there is taken to be no CI). If CI fails, the agent fixes it regardless of the "CI auto-fix" setting (up to 3 times). Once merged, the task is Done
- **When it stops**: If fixing reaches its limit, the PR cannot be created, the PR conflicts or is closed, the agent fails, or you stop it, the task stays in review, the card shows "Auto: stopped" with the reason, and you are notified. After it stops, approvals go to you again. Press "Resume auto" at the top of the details to reset the counts and continue automatically from where it stopped. If you quit the app during testing, review, or PR creation, the task is also stopped on the next launch

## Choose a direct merge or a PR
Under "How to land after review" in Settings, choose per project between **Create a PR** (push to origin and `gh pr create`; the default) and **Merge directly** (local `git merge`). A project opened for the first time starts with "Create a PR" (repositories with no origin or not on GitHub or a connected GitLab, and folders not managed by git, start with "Merge directly"). With PRs, the button on a card in review becomes "Create PR…", where you set the base branch, title, and body (a task created from an Issue gets `Closes #number`). If the repository has a PR template (`.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE/`, `.gitlab/merge_request_templates/`, and so on) or docs that mention how to write PRs (`CONTRIBUTING.md`, `CLAUDE.md`, `AGENTS.md`, and so on), the task's agent writes the title and body following them when the dialog opens (you can edit the result before creating the PR, or press "Rewrite" to have it written again). "PR description template" and "PR rules" in Settings, if set, take priority over the repository's template and docs. Without any of them, the usual default text is used. The same happens when a PR is created from the CLI or MCP without a body. If you press it again after changes from a follow-up instruction, it pushes to the same PR and updates it. Creating a PR requires gh to be installed and signed in. If origin belongs to a connected GitLab, the app creates an MR with the API instead of `gh` ([integrations.md](integrations.md#gitlab)).

The app checks the state of created PRs on GitHub every minute. **When a PR is merged, the task becomes "Done" automatically** (the worktree and local branch are also cleaned up). However, if the worktree has changes not in the PR (uncommitted changes or unpushed commits), nothing is removed and the task stays in review.

## Update Issue status automatically
A task created from an Issue automatically changes the **Status in GitHub Projects** for that Issue to match the card's column. Issues in GitLab, Linear, and Jira follow the same columns, though what changes differs by service ([integrations.md](integrations.md)). The rest of this section is about GitHub.

| Card | Status |
| --- | --- |
| Running or queued | In progress |
| Review (including errors) | In review |
| Merged and done | Done |

- When a PR has been created (and not merged yet), it stays In review. When the app finds that the PR was merged, it marks the task done and sets Done
- Status options are found by name (`In Progress`, `🏗 In progress`, `in-progress`, `進行中`, and so on are treated as the same). A Project with no matching option is left unchanged
- Under "Issue sync" in Settings, you can set the **name of the field to change** (`Status` if empty) and the **option name to use for each column** (for example Review → `QA`, Done → `Released, Shipped`). A column you set uses only options with those names, and an empty column is found automatically by name as usual
- gh needs the **project scope**. Press "Add the Projects scope" under the same "Issue sync" to add it in the browser (or run `gh auth refresh -h github.com -s project` in a terminal)
- You can also turn this off with "Update Issue status automatically" in Settings

## See what happened while you were away

Open "While you were away" from the menu at the top left to see, on one screen, what happened since you last looked at the app, in the order it needs your attention. It covers every repository open in the tabs.

- At the top is a one-line summary such as "Since you last looked: 3 done, 2 waiting for you, 1 stuck on CI", with a count for each group
- The order is **Waiting for you** (questions, permission requests, spec questions, subtask proposals → reviews) → **Stuck on CI** → **Stopped with errors** (errors, conflicts, interruptions) → **Done** → **Running**. Items that happened since you last looked are marked "New"
- Click an item to open that task (if it belongs to another repository, the tab switches first)
- "Mark as seen" makes the next summary count from now

When you come back after 10 minutes or more away from the app (including when it starts), a banner with the same one-line summary and "View summary" appears above the board if anything new happened. The last-seen time is remembered separately on the computer and on the phone.

## Notifications (🔔 at the top right)

Events such as waiting for approval, questions, waiting for an answer, waiting for review, failures, and completions collect in the bell at the top right (desktop notifications also appear). The bell shows the unread count, and pressing a notification opens that task's detail panel. "Mark all read" and "Clear all" are available too. Completions, failures, and items waiting for you can also be posted to Slack ([integrations.md](integrations.md#slack)).

## Keep talking after a task is done, and get skill suggestions
You can send a message from the box below to a task that is "Done" after a merge (or PR creation) and talk about it (questions, lookups, advice, and so on). The task **stays Done**: it does not go back to the Review column and no merge button appears. Without recreating the worktree, the agent answers in the repository folder in **plan mode**, which does not change files (a new conversation starts with the task's instructions and exchange passed to it, and later messages continue that conversation).

If a fix is needed, create a separate task with "🛠 Create a fix task" on the finished task. The new task carries over the original task's exchange (including conversation after it was done).

When a task enters "Done", if there are **tasks with similar work** among earlier finished tasks (similar work keeps coming up), the 🔔 notifications at the top right offer "Similar tasks keep coming up. Turn this into a skill?" (this can be turned off in Settings). This does not happen every time a task finishes. Similarity is decided locally by comparing the titles and instructions of finished tasks in the same repository (Issue boilerplate is excluded; a fix task and its original, and tasks already used for a skill suggestion, are not counted). Pressing "💡 Ask for a skill suggestion" in the notification does not reuse the original task's card. It creates a new conversation card ("💡 Skill suggestion: task name"). The original task's instructions, exchange, and result, plus the similar past tasks, are passed to that conversation. The original task's agent (or the agent selected by default, if that agent is unchecked) reviews the repeated work, suggests 1 to 3 things worth keeping as skills (`SKILL.md`), and asks which to add. Answer in the box below and it creates the skill for you.


## What you can do

- **A card starts working as soon as you create it**: a branch `agent/<name>-<id>` and a worktree (`<repository>.worktrees/<id>`) are created automatically, and the agent's CLI (`claude -p` / `codex exec` / `agy` / `gemini` / `cursor-agent -p`) starts inside it
  - If you write a rule in plain language under "Branch naming rule" in Settings, such as "use `feature/<Issue number>-<short English description>`", the task's agent comes up with the branch name following that rule when the task starts (if the name already exists, `-2` or the like is added; if it cannot decide, the usual name is used)
  - The message of commits the app makes can be set with "Commit message template" in Settings (for example `feat: {title} ({issue})`). If "Commit message rules" in Settings, or the repository's `CONTRIBUTING.md`, `CLAUDE.md`, `AGENTS.md` or commitlint config, has rules for commit messages, the task's agent writes each commit message following them and the style of recent commits (if it cannot, the template is used)
- **Choose a model per task or conversation**: in the "Model" field of the screens that start "+ New task" (including from an Issue) and "💬 Conversation", choose the model for just that task or conversation (for example `opus` / `sonnet` / `haiku` on Claude Code). The field suggests models often used with the chosen agent. If empty, the default model for that agent in Settings is used. Pipeline and competition run several agents, so they use the models in Settings. The model in use can be seen on the "Info" tab in the detail panel
- **Create tasks from GitHub Issues**: choose the "Create from a GitHub Issue" tab under "+ New task" and just enter a number. The agent's instruction is built from the Issue's title, body, labels, and comments. Enter several, like `12, 15, 18`, and each Issue becomes one card, running in parallel
  - The branch is `agent/issue-12-…`, and commit messages get `(#12)`. Press `#12` on the card to open the Issue page
  - The same screen also lets you choose a conversation (session) and additional instructions
  - Issues are read with **gh (GitHub CLI)**. If gh is not installed, you can install it with "Install gh" on the same screen (Homebrew on Mac, winget on Windows). If you are not signed in, press "Sign in to GitHub"; a browser opens and shows a verification code, which is all you need to enter
  - Public repositories can be read without gh
  - Issues in GitLab, Linear, and Jira work the same way. Choose the service under "Issue sync". They are read with the token you entered under "Integrations", not with `gh` ([integrations.md](integrations.md))
- **Answer questions from the agent**:
  - When a multiple-choice question arrives (AskUserQuestion on Claude Code), the card turns purple with "Question" and an answer form appears. Single-choice questions use radio buttons and multiple-choice ones use checkboxes, and both have a free-text "Other". A single question can be answered by pressing a button on the board's card. "Continue without answering" lets Claude proceed in a reasonable way
  - When Claude ends its reply with a question in text, the card becomes "Waiting for an answer" and the question appears in the detail panel. Write your answer in the box below and it continues the same conversation
  - Both show desktop notifications. The top right of the screen shows how many items are waiting for you
- **Choose a skill**: when creating a task (by hand or from an Issue) and when sending a follow-up instruction in the detail panel, you can choose one Claude Code skill. Skills are chosen from a list of cards, and the chosen skill appears as a label above the input box (remove it with ×)
  - The chosen skill is passed to Claude as `/skill-name` at the start of the instruction
  - The list shows skills from this repository's `.claude/skills/`, your own `~/.claude/skills/`, and installed plugins
  - You can preset "Skill selected by default on a new task" under "Task defaults" in Settings
- **Choose a conversation (session)**: when creating a task, choose a past Claude Code conversation (one from the terminal, for example) to start the task as its continuation. The original conversation stays as it is (`--fork-session`)
  - Under "Conversation" in the detail panel, you can switch the next follow-up instruction between continuing the current conversation, a new conversation, this card's previous conversation, or another existing conversation
- **Delete conversations (sessions)**: from "Sessions" at the top, list Claude Code's conversation records, choose some, and delete them (independently of tasks; only conversations from this repository and its task worktrees appear)
  - Conversations used by running or queued tasks cannot be deleted. If you delete a conversation used by another task, that task starts a new conversation from then on
  - When a task is merged and done, the conversations it used for work are deleted automatically (the original conversation it continued from, and conversations after it was done, are kept). You can turn this off with "When a merge completes the task, delete the Claude Code conversations (sessions) it used for work" under "General" in Settings
- **Spot flaky tests**: checks (jobs) that fail during the PR CI auto-fix and tests (setup and run scripts) that fail in the merge queue are recorded, and those that fail or pass regardless of the task are marked "flaky": within the last 30 days, a check that failed and then passed on the same commit, or that failed in 2 or more tasks and somewhere passed without code changes (without an agent fixing it)
  - When only flaky tests fail, they are re-run once automatically on that commit before an agent is asked to fix them (GitHub Actions re-runs only the failed jobs; GitLab CI retries the job or pipeline). If they pass, nothing else happens; if they fail again, an agent fixes them. This saves needless fix work and cost
  - When non-flaky checks fail too, nothing is re-run and an agent fixes them. The log, the notification and the agent's instructions still say which checks are flaky
  - Settings → "Task" → "Flaky tests" lists them for this repository. "Remove from list" removes one and ignores its records so far (it shows again if it keeps flipping)
  - When CI auto-fix for PRs is off, CI is not re-run either
  - In the merge queue, when a failed test is flaky, the same script is run once more before the card is removed from the queue. If it passes, the merge goes ahead
- **Clean up worktrees**: from "…" → "Clean up worktrees" at the top right, list the worktrees of open repositories and tasks with their size (including node_modules), choose some, and delete them in bulk. Use it when running many tasks in parallel fills up the disk
- **Gallery tab**: the "Gallery" tab in a task's detail lists only that task's images, GIFs, videos and screenshots, newest first, with the same filters (period, type, file name), large view and "Show in folder" as the Output gallery.
- **Output gallery**: from the "Output gallery" button at the top (next to Search), see the images, GIFs and videos produced across tasks, plus screenshots taken by agents (log screenshots and screen comparisons), newest first. Filter by period (today, last 7 days, last 30 days), task, type and file name; click one to view it large (videos play in place), and "Show in folder" opens its location. For git tasks it shows files added or changed since the base (uncommitted ones too; still viewable from the branch after the worktree is deleted); for tasks in folders without git, files created or changed while the task was running
  - Kinds are "Done" (a finished task still has its worktree), "Idle" (left in review or error with no activity for longer than the chosen number of days, 7 by default), "No task" (worktrees left after a task was deleted, or temporary folders from an interrupted merge), "Outside the app" (worktrees you made yourself, etc.) and "Working" (can't be deleted). "Select finished, idle and taskless" selects them all at once
  - Deleting commits any uncommitted changes to the branch first, then removes the worktree and keeps the branch (committed work is not lost; files that aren't committed, such as node_modules, are deleted). Idle tasks are marked done. Worktrees in the middle of a merge or similar are not deleted
- **btw (send a message while running)**: from the "btw" tab of the detail panel, send a message without stopping the agent's work (for example "write tests too" or "don't use that API"). Claude reads it partway through its work and applies it, and it shows "Delivered" once received. A message sent to a queued task is added to the instruction used when it starts
- **Columns move automatically**: Todo → Running (including Queued) → Review (including errors) → Done
- **Approve on the card**: actions that need permission appear on the card as "Waiting for approval". Choose **Allow / Deny / Always allow for this task** right there. Desktop notifications also appear
- **Detail panel**: opens when you click a card. Drag its left edge to change the width (the width is remembered; double-click to restore it). Click an empty part of the board on the left to close it. Its contents are as follows
  - Open in a separate window: the "Open in a separate window" button to the right of the title opens a window that shows only that task's details. With two screens, it opens filling the screen that does not have the main window, so you can read the diff, browser, and chat large on the second screen while watching the board on the first. The card on the board gets a mark; clicking it brings that window to the front. The task stays in its window when you switch repository tabs. "Move back to the main window" closes the window and opens the task in the main window's detail panel. Discarding the task closes its window too
  - The top two rows: the first is the title (shortened with "…" if it does not fit on one line; hover for the full text), and the second has buttons (start, stop, merge, discard, and so on). The height is fixed. The Pipeline, overall progress, and competition candidates are on the "Progress" tab, the list of subtasks is on the "Subtasks" tab, and interruptions, errors, conflicts, and subtask proposals appear at the end of the "Chat" tab
  - Chat: your instructions and the agent's replies. For screenshots and other images the agent captured while checking its work, the last one of each exchange (what it finally looked like) appears after the reply (earlier ones are under "Earlier images")
  - Log: the agent's remarks and tool calls and results stream in real time
  - Images: click an image in Chat or Log to enlarge it, and use the button at its top right ("Download" when enlarged) to save it to a file
  - worktree: the state of the worktree. It shows the flow from base → commits → uncommitted (in progress), a list of touched files (most recently edited first, with change bars), how many commits the base branch has moved since, and the list of worktrees running in parallel in the same repository (updated automatically while running)
  - Diff: changes from the base branch, shown GitHub-style as a file tree (folders) plus per-file diffs with line numbers. Like a PR, the diff starts at the merge-base with the base branch, so changes brought in by merging or rebasing onto the base branch partway through do not show up. Hover over a line and press "+" to write a comment. Comments collect as drafts (you can edit and delete them), and "Send to agent" at the top sends them together as a follow-up instruction, with the file name, line number, and line attached. While the agent is working you can only write them; you can send when follow-up instructions can be sent. Drafts disappear when the app closes. Switch the box to "Ask" to ask "why was this done this way?" without changing any code (this works while the agent is working, too). The answer appears under the line; if it doesn't convince you, "Fix it" turns the question into a fix comment that carries the question and answer along
  - Guided tour (Diff tab): "Create guided tour" asks the agent to reorder the diff into the order it is best read in (what the change is for, then how it is used, then UI, settings, tests and docs) and to add a one- or two-line explanation to each file. While the tour is on, the left side lists the files as numbered steps with their explanations, the files are shown in that order with the explanation under each header, and "← Previous" / "Next →" step through them one file at a time. "Guided tour" switches between the tour order and the usual folder tree. If the diff changes after the tour was made, the tour says so and "Recreate" makes a new one. The tour is kept on the card
  - Risk markers: in a diff waiting for review, places to look at carefully are found from file paths and changed lines (high: authentication, payments, data deletion, DB migrations, secrets; medium: config files, public API shape changes such as removed or rewritten exports and routes, and large diffs of 800+ lines). The card shows e.g. "Risk: High (DB migration)" (hover for reasons and files), and the Diff tab lists the files per reason at the top (click to jump to the diff) and marks them in the file tree and file headers. Tests and docs are not judged by their contents, and lock files are skipped. The rules are fixed patterns, so some risky changes may not be caught
  - Instruction: the first instruction (editable before starting)
  - Follow-up instruction: runs as a continuation of the same session (`--resume`)
  - Switch the agent or model in a follow-up: the "Agent" and "Model" fields above the input box change who works on the task from that follow-up on (tasks and conversations; leave them as they are to keep the current one). Changing only the model or the custom agent on the same CLI continues the same conversation. When the CLI changes (for example Claude Code → Codex), the old conversation cannot be reused, so a new conversation starts with a short handoff: the task's instructions, the latest part of the conversation up to 6,000 characters, the previous agent's TODOs, and `git log` / `git diff` commands to check the changes (the full diff is not pasted; the new agent reads only what it needs). The new agent stays for later follow-ups. You cannot switch in the middle of a Pipeline, on a finished task, while answering a question, or while waiting on background work
  - An instruction that starts with `!` (for example `! aws login --profile console`) is not sent to the agent. It runs as is in your login shell in the task's folder (the worktree, or the repository for a conversation), like `!` in Claude Code. The output appears in the chat as it comes, and "Stop" stops it while it runs (it stops by itself after 10 minutes). The command and its result are passed to the agent with your next instruction. Commands that wait for input (such as a password prompt) cannot be used; run those in the in-app terminal
- **Merge / Discard**: merge into any branch you like (`--no-ff`), or delete the worktree and branch together
  - Choose the merge target from the list or create a new branch on the spot (the default is the base branch)
  - If the merge target is not checked out anywhere, the merge happens in a temporary worktree, so your local working folder does not change
  - "Keep working on the task after the merge" leaves the worktree and branch in place. For example, you can merge into `develop` to check, then merge into `main` later
  - "After merging, push to origin" pulls in the latest origin, merges, and pushes to `origin/<target>` (so it also shows up on GitHub). If local and origin have diverged, it stops and tells you rather than breaking anything. Push authentication uses your usual git setup (keychain, SSH, and so on)
  - Done tasks cannot be deleted (they stay on the board as a record)
- **Conflict resolution**: when a merge conflicts, the card becomes "Conflict" and the conflicting files are shown
  - "Ask ○○ to resolve it": brings the merge target branch into the task's branch, and the task's agent resolves it while preserving the intent of both changes
  - "Resolve it myself": opens the worktree in its conflicted state. Fix it in an editor and press "Resolved". You can also abort the merge
  - It does not count as finished while markers such as `<<<<<<<` remain. Once it is resolved, just press "Merge again"
  - **PR conflicts**: if GitHub reports a conflict between a PR being watched and its merge target, the card becomes "Conflict" and notifies you. As above, choose "Ask ○○ to resolve it" or "Resolve it myself" to bring `origin/<target>` into the task's branch and resolve it. Then press "Update PR (push)" and the PR's conflict goes away. If you close the notice, you can start again from "Resolve" on the PR row in the detail panel (for a task whose worktree was cleaned up after creating a PR, resolve it on GitHub)
- **Concurrency limit**: cards over the limit become queued and start in order as slots free up

## Notes

- If the merge target branch is checked out somewhere, keep that folder free of uncommitted changes. If there is a conflict, the merge is aborted and you are told
- If you try to quit the app with running or queued tasks, a confirmation dialog appears. "Stop and quit" stops the agents, commits the changes so far to the task branches, and quits
- At the next launch, interrupted tasks get an "Interrupted" badge, and "▶ Resume all" appears above the board. "▶ Resume" on each task also continues work from the same conversation (a task that was queued has its instruction passed again as is). To continue with different instructions, send a follow-up instruction. You can resume the same way after an app crash

---

[← Back to README](../README.md)
