# drovr

Keeps track of coding-agent tasks running under [hc](https://herdr.dev) so you can see what each one needs without asking it.

A task is a worktree plus its agents (an author, often a reviewer). Each task has one small record file. When an agent finishes a turn, a small model reads the task's chat from outside and writes a one-line ask and a short summary into the record. The agents are never told any of this exists.

```
drovr new "Add hold button" "prompt for the author" --repo ~/code/app
drovr add add-hold-button reviewer "prompt for the reviewer"
drovr watch          # leave running: refreshes status at each turn end
drovr ls             # tasks by repo, with what each needs
drovr show <task>    # the summary
drovr catchup <task> # longer reminder after time away
drovr close <task>   # agents, worktree, record; refuses if work would be lost
```

Records live in `~/.local/state/drovr/tasks/`. Anything can read them: a Herdr mod, an orchestrator, a script.

Status: early. Codex agents only.
