# drovr

**Run several coding agents at once, and always know which one needs you and what for.**

Past two or three Codex or Claude Code sessions, your job turns into checking on them: open a terminal, scroll back, work out whether it's done, stuck or waiting for you. drovr does that reading. Whenever an agent stops, you get one line, such as *Choose page numbers or a cursor.* Answer it and move on.

![Three tasks in drovr's sidebar. One moves to "Needs you" with the line "Choose page numbers or a cursor" while the other two are still working. Opening it shows the agent's question; the reply "Cursor. 50 users a page." sends it back to work, and it returns as "Review the completed cursor pagination."](docs/demo.gif)

<sub>Real agents in two small repos, with the waiting cut out.</sub>

- **Every task gets its own git worktree**, so agents don't trip over each other or your checkout.
- **Your agents work as they always do.** drovr reads their chats from outside. There is nothing to add to your repos or prompts.
- **You decide how much happens without you.** Finished work comes to you by default. Per task, you can have a reviewer agent and the author go back and forth first, or allow merging too.

## Your first task

You need Linux, Python 3.10 or later, git, the [Herdr app](https://herdr.dev/download/) (it runs the agents' terminals and shows the task list) and [Codex](https://github.com/openai/codex) or [Claude Code](https://code.claude.com/docs), signed in. With [`gh`](https://cli.github.com) signed in too, drovr also tracks each task's pull requests.

**1. Install.** Open the Herdr app once, then:

```sh
git clone https://github.com/QuentinTorg/drovr.git
cd drovr
./install
herdr-app do layout.switch --name drovr
```

This links `drovr` into `~/.local/bin`, which must be on your PATH, and shows its task list in the app.

**2. Only if you don't use Codex,** switch everything to Claude Code:

```sh
drovr set agent claude
drovr set orchestrator claude
drovr set summary claude
```

**3. Start drovr, then a task** in a repository you trust:

```sh
drovr orchestrator
cd ~/code/your-repo && drovr new "First look" \
  "Suggest one small improvement to this repo. Ask me before changing anything."
```

**4. Answer it.** The task soon moves to **Needs you**, with its question in one line. Click it, read the proposal, and reply "Go ahead" or say what you'd rather have. You can do the same from a terminal:

```sh
drovr ls
drovr chat first-look
drovr send first-look author "Go ahead"
```

That's the whole loop. Start two or three real tasks and it begins to pay off. When you're finished with one, `drovr close first-look` ends its agents and removes its worktree (the branch stays), and refuses if that would lose work.

## Make it yours

Open a coding agent in the drovr folder and say **"set drovr up"**. It asks how you like to work, one question at a time, and covers:

- the review loop, and whether drovr may merge
- which agents and models to use for what
- an optional page for your phone, private to you over Tailscale
- the approval rule a Codex orchestrator needs before it can take steps for you

It follows [SETUP.md](SETUP.md). The [reference](docs/reference.md) covers every part in detail.

## Good to know

- **It's early.** Expect rough edges and changes. It runs on Linux; parts of it, such as resuming agents, don't work on macOS yet.
- **Summaries use your own Codex or Claude account.** Each time an agent finishes a turn, a model reads that task's recent chat and writes the line you see.
- **Starting a task in a repository marks it as trusted** in Codex or Claude Code, which lets that repository's own settings run commands. [More on this](docs/reference.md#trusted-repositories).
- **Permission to merge is an instruction, not a lock.** Use branch protection for anything that must not happen.
