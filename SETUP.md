# Setting drovr up with someone

You are an agent setting drovr up together with the person. Ask one thing at a time, say in a sentence what it does and what the default is, and answer if they want to know more. Do not start tasks or change anything outside drovr's own files and `~/.config/drovr` unless they say so.

1. Say that `./install` links `drovr` into `~/.local/bin` and adds a panel and a layout to the Herdr app, and run it once they agree. If it says the Herdr app is not set up, ask them to open the app once, then run it again. `drovr --help` lists everything drovr can do.
2. Ask about the big things and set each with `drovr set`:
   - `review`: should new tasks send finished work to a reviewer agent and the findings back to the author without them? Off means every finished piece of work comes to them first.
   - `merge`: may the orchestrator merge pull requests on new tasks once reviewed and passing? This is an instruction to an agent, not a lock; say that branch protection is what really prevents a merge.
   - `method`: squash, merge or rebase, when it does merge.
   - `cycles`: how many review rounds may run in a row before they are asked to look anyway.
   - `prefix`: what goes before a new task's branch name, for example `yourname/`. Look for a branch convention in their agent instructions (`~/.codex/AGENTS.md`, `~/.claude/CLAUDE.md`) and offer it.
   Both `review` and `merge` can also be switched per task later.
3. Ask how they work beyond that: what must always come to them, which agent or model to use for what, anything they keep having to repeat. Write it in their words, short, to `~/.config/drovr/guidance.md`, starting from `prompts/guidance.md`. Show it to them before saving.
4. Ask which model the orchestrator should run on (drovr runs Codex agents only for now), then start everything with `drovr orchestrator --model <model>`. That one command is also how they bring drovr back after a reboot; `drovr resume --all` then reopens their agents. Offer `./install service` only if they want it to come back by itself.
5. The orchestrator must run `hc` and `drovr` outside its sandbox. Depending on the person's Codex settings, Codex either asks each time or refuses outright (`sandbox_approval = false`, as with auto review), so without a rule drovr may not work at all; check their `~/.codex/config.toml` and say which. Offer an allow rule in a file of its own, `~/.codex/rules/drovr.rules`, for `~/.local/state/drovr/orchestrator/drovr` for `hc ls`, `get`, `read` and `send`, and, only if they want merges to happen without them (the `merge` switch), for `gh pr merge`. Show the file before writing it, and say what it means: the orchestrator can then run any `drovr` command, including closing tasks and changing switches, without Codex asking, and with the last part merge pull requests the person allowed. Codex reads rules when it starts, so restart a running orchestrator afterwards.
6. If their tasks run on another computer, add it here with `hc machine add <ssh host>` (the same as Add machine in the Herdr app), so this window shows its spaces and the panel shows its tasks. drovr must be on that computer's PATH.
7. Show them `drovr ls`, how to start a task (`drovr new "<name>" "<prompt>" --repo <path>`), and that they can simply tell the orchestrator what they want, such as parking a task or allowing merges on one.
