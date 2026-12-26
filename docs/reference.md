# drovr reference

How each part works. For what drovr is and how to start, see the [README](../README.md). `drovr --help` lists every command, and `drovr <command> --help` its options.

- [Commands](#commands)
- [The Herdr panel](#the-herdr-panel)
- [Pull requests](#pull-requests)
- [After a reboot](#after-a-reboot)
- [Guidance, review and merging](#guidance-review-and-merging)
- [Settings](#settings)
- [Trusted repositories](#trusted-repositories)
- [Adding a session you started yourself](#adding-a-session-you-started-yourself)
- [Records](#records)

## Commands

You can ask the orchestrator for any of this in plain words, for example "park the parser task" or "allow merging on the docs task"; it changes these only when you ask it directly. The commands are what it runs, and you can run them yourself.

A task is a worktree plus its agents (an author, often a reviewer).

```
drovr new "Add hold button" "prompt for the author" --repo ~/code/app
drovr add add-hold-button reviewer "prompt for the reviewer"
drovr orchestrator   # brings drovr up: the watcher that refreshes status, and an agent that takes the steps your guidance allows
drovr ls             # tasks by repo, with what each needs
drovr show <task>    # the summary
drovr chat <task>    # what its agents and the messages to them said
drovr send <task> author "..."  # write to one of its agents
drovr catchup <task> # longer reminder after time away
drovr pin <task>     # keeps it at the head of the list, here and on the phone (--off lets it go)
drovr park <task>    # agents end; worktree, record, chats and pull requests stay. On the phone page a message to one of its agents wakes it, and the task stays parked
drovr resume <task>  # its agents back in their sessions, also after a reboot
drovr close <task>   # agents, worktree, record; refuses if work would be lost
```

## The Herdr panel

`./install` links `drovr` into `~/.local/bin`, which has to be on your PATH, and, if the [Herdr app](https://herdr.dev) has been opened once, adds a layout named `drovr`. Run it again after updating drovr, and on each computer you open the app on.

- **The sidebar** is the task list: by status (needs you, ready to merge, in progress, done; a task with news you haven't opened is bold) or by repo, with a switch at the top. Parked tasks are folded below. Click a task to open its tab on its chat, and again (or Orchestrator) for the orchestrator's. Each repo is a space and each task a tab.
- **The chat** shows the agents' turns as messages, with one box that sends a whole message to the agent you pick.
- **The bar along the bottom** names the task's agents, each with a spinner while it works and a ? while it asks you something. Click one to write to it.
- **Chat | Terminal** puts that agent's real terminal in place of the chat, box and all, with the bar still under it to switch back or to another agent. The orchestrator's, not being in the tab, opens over it. `>_` beside an agent in the sidebar opens its terminal too.

## Pull requests

drovr finds a task's pull requests through `gh`: by the branches its worktree has been on, by what its agents open with `gh pr create`, and by the ones the status summary says the task is working on (opened, reviewing, testing or carrying on). `drovr attach <task> <pr>` adds one it reviews or took over, and `--drop` takes off one found by mistake. Both outlast later lookups.

Each shows as its number: marked when it can be merged now, otherwise with what it waits for (draft, checks, conflicts, not reviewed, changes requested, or the one below it in a stack). A ✓ means the task's reviewer agent has passed it, as read from the chat by the status job.

## After a reboot

`drovr orchestrator` brings the orchestrator back up in its last session (`--fresh` for a new one), and `drovr resume --all` reopens every ended agent of every task that is not parked, each in its earlier session.

If you would rather it came back by itself, `./install service` runs the watcher and orchestrator as a user service (Linux): after a reboot it reopens the orchestrator and every agent that was still running, each in its own session.

## Guidance, review and merging

By default every finished piece of work comes to you. Per task you can switch on the review loop (`drovr allow <task> review`) and merging (`drovr allow <task> merge`); `--off` switches back. The panel has the same two switches.

When the orchestrator may merge, it does so through `drovr merge`. That refuses a pull request with review findings open, one with no passed review while the review loop is on, one that isn't based on the default branch, and one whose checks haven't passed. Your own merge button, in the panel and on the phone page, doesn't look at the review. By squash or merge commit the message is the pull request's title and nothing else; a rebase keeps each commit's own message.

How you work is plain text in `~/.config/drovr/guidance.md`, in three sections (start from [`prompts/guidance.md`](../prompts/guidance.md)), also editable in the panel's settings. drovr adds its own part: when you're involved, from each task's review and merge switches, and how the work is done. Add something for one task with `drovr guide <task> "..."`.

Guidance is read by a model, so it steers but does not guarantee. Protect anything that must not happen (such as merging) where it is enforced, for example with branch protection.

## Settings

`drovr set` shows your settings and `drovr set <key> <value>` changes one. They are kept in `~/.config/drovr/settings.json`, and the panel's settings have the switches.

| Key | Default | What it sets |
| --- | --- | --- |
| `review`, `merge` | `off` | What new tasks start with |
| `method` | `squash` | How the orchestrator merges: `squash`, `merge` or `rebase` |
| `cycles` | `4` | Review rounds in a row without you before you are flagged anyway |
| `prefix` | none | Put before a new task's branch name, for example `yourname/` |
| `agent` | `codex` | What a new agent runs unless told otherwise: `codex` or `claude`. `drovr new` and `drovr add` take `--agent`, so one task can mix them |
| `orchestrator` | `codex` | What runs the orchestrator, from its next start |
| `summary` | `codex` | What writes the status summaries and catch-ups |
| `agent_model`, `agent_effort`, and the same for `orchestrator` and `summary` | the tool's own; drovr picks for `summary` | The model and effort each starts on. `drovr models` lists the choices |

## Trusted repositories

Codex and Claude Code each ask once per repository whether to trust it. Asking drovr to work in a repository counts as your yes, so drovr answers for its agents, and the answer stays in that tool's own settings (`~/.codex/config.toml`, `~/.claude.json`), covering your own sessions there too. Trust lets a repository's own settings run commands, so start tasks only in repositories you would trust yourself.

## Adding a session you started yourself

`drovr adopt <terminal> <name>` makes an agent session you started yourself (Codex or Claude Code) a task like any other: it gets a tab, comes back after a reboot, and steps, parking and the review and merge switches work on it. It keeps working in the folder it is in, and closing the task ends the session but leaves that folder.

A Codex session not started with `codex resume <id>` also needs `--session <id>` (Codex shows it on `/status`), since which session a Codex process has open can't be seen. Ask the orchestrator to do it.

## Records

Each task has one small record file in `~/.local/state/drovr/tasks/`. Anything can read them: a Herdr mod, an orchestrator, a script.
