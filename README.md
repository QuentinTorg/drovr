# drovr

Keeps track of coding-agent tasks running under [hc](https://herdr.dev) so you can see what each one needs without asking it.

A task is a worktree plus its agents (an author, often a reviewer). Each task has one small record file. When an agent finishes a turn, a small model reads the task's chat from outside and writes a one-line ask and a short summary into the record. The agents are never told any of this exists.

To set it up, open a coding agent in this folder and say "set drovr up". It installs drovr, asks how you want to work and explains each choice (see `SETUP.md`).

```
drovr new "Add hold button" "prompt for the author" --repo ~/code/app
drovr add add-hold-button reviewer "prompt for the reviewer"
drovr orchestrator   # brings drovr up: the watcher that refreshes status, and an agent that takes the steps your guidance allows
drovr ls             # tasks by repo, with what each needs
drovr show <task>    # the summary
drovr catchup <task> # longer reminder after time away
drovr pin <task>     # keeps it at the head of the list, here and on the phone (--off lets it go)
drovr park <task>    # agents end; worktree, record, chats and pull requests stay. On the phone page a message to one of its agents wakes it, and the task stays parked
drovr resume <task>  # its agents back in their sessions, also after a reboot
drovr close <task>   # agents, worktree, record; refuses if work would be lost
```

`./install` puts `drovr` on your PATH and, if the [Herdr app](https://herdr.dev) has been opened once, adds a layout named `drovr` whose sidebar is the task list: by status (needs you, ready to merge, in progress, done; a task with news you haven't opened is bold) or by repo, with a switch at the top, parked ones folded below; click one to open its tab on its chat, and again (or Orchestrator) for the orchestrator's. Each repo is a space and each task a tab. A tab opens on a chat pane: the agents' turns as messages, and one box that sends a whole message to the agent you pick. A bar along the bottom of the tab names its agents (each with a spinner while it works, ? while it asks you something): click one to write to it. Its Chat | Live switch puts that agent's real terminal in place of the chat, box and all, with the bar still under it to switch back or to another agent; the orchestrator's, not being in the tab, opens over it. `>_` beside an agent in the sidebar opens its live terminal. Run it again after updating drovr, and on each computer you open the app on.

A task's pull requests are found through `gh` by the branches its worktree has been on, by what its agents open with `gh pr create`, and by the ones the status summary says the task is working on (opened, reviewing, testing or carrying on); `drovr attach <task> <pr>` adds one it reviews or took over, and `--drop` takes off one found by mistake (both outlast later lookups). Each shows as its number: marked when it can be merged now, otherwise with what it waits for (draft, checks, conflicts, not reviewed, changes requested, or the one below it in a stack). A ✓ means the task's reviewer agent has passed it, as read from the chat by the status job.

After a reboot, `drovr orchestrator` brings it back up in its last session (`--fresh` for a new one) and `drovr resume --all` reopens every ended agent of every task that is not parked, each in its earlier session. If you would rather it came back by itself, `./install service` runs the watcher and orchestrator as a user service (Linux): after a reboot it reopens the orchestrator and every agent that was still running, each in its own session.

Records live in `~/.local/state/drovr/tasks/`. Anything can read them: a Herdr mod, an orchestrator, a script.

How you work is plain text in `~/.config/drovr/guidance.md`, in three sections (start from `prompts/guidance.md`), also editable in the panel's settings. drovr adds its own part: when you're involved, from each task's review and merge switches, and how the work is done. Add something for one task with `drovr guide <task> "..."`.

By default every finished piece of work comes to you. Per task you can switch on the review loop (`drovr allow <task> review`) and merging (`drovr allow <task> merge`); `--off` switches back. The app panel has the same two checkboxes.

`drovr adopt <terminal> <name>` makes an agent session you started yourself (Codex or Claude Code) a task like any other: it gets a tab, comes back after a reboot, and steps, parking and the review and merge switches work on it. It keeps working in the folder it is in, and closing the task ends the session but leaves that folder. A Codex session not started with `codex resume <id>` also needs `--session <id>` (Codex shows it on `/status`), since which session a Codex process has open can't be seen. Ask the orchestrator to do it.

`drovr set` shows your settings and `drovr set <key> <value>` changes one: `review` and `merge` (on/off: what new tasks start with), `method` (squash, merge or rebase; squash by default) `cycles` (review rounds in a row without you before you are flagged anyway; 4 by default), `prefix` (put before a new task's branch name, for example `yourname/`) `agent` (what a new agent runs unless told otherwise: `codex`, the default, or `claude`; `drovr new` and `drovr add` take `--agent`, so one task can mix them), `orchestrator` and `summary` (what runs the orchestrator, from its next start, and drovr's status summaries; both `codex` by default). When the orchestrator may merge, it does so through `drovr merge`; by squash or merge commit the message is the pull request's title and nothing else (a rebase keeps each commit's own message). They are kept in `~/.config/drovr/settings.json`, and the panel's Settings section has the switches. Codex and Claude Code each ask once per repository whether to trust it. Asking drovr to work in a repository counts as your yes, so drovr answers for its agents, and the answer stays in that tool's own settings (`~/.codex/config.toml`, `~/.claude.json`), covering your own sessions there too. Trust lets a repository's own settings run commands, so start tasks only in repositories you would trust yourself. You can also just tell the orchestrator, for example "park the parser task" or "allow merging on the docs task"; it changes these only when you ask it directly.

Guidance is read by a model, so it steers but does not guarantee. Protect anything that must not happen (such as merging) where it is enforced, for example with branch protection.

Status: early. Codex agents only.
