# drovr

**Say what you want done. One agent runs all the others, and gets you when it matters.**

Run more than a couple of coding agents and you become their manager: starting sessions, checking who's stuck, carrying review comments back and forth. drovr hands that job to an orchestrator. You talk to it in plain words. It starts Claude Code and Codex agents on your tasks, can have their work reviewed and fixed, and notifies you when something needs an answer or is ready to merge.

![Someone asks the orchestrator to fix a rounding bug in one repo and add a user count to another, and an agent starts on each. They tick "may merge" on the user count. On the rounding fix, a reviewer finds problems and the author fixes them. Its pull request opens beside the chat, already reviewed, and they merge it. The agents have merged the other one themselves.](docs/demo.gif)

<sub>Real agents at work in two demo repos, with the waiting cut out. The pointer, zoom, labels and dimming are added, and GitHub's side is simulated.</sub>

## Why you'll want it

- **One conversation runs everything.** "Fix the rounding bug in shop. Add a user count to api." becomes two agents working side by side, each in its own git worktree.
- **Reviews can happen without you.** Turn on the review loop and a second agent reviews finished work, then the author fixes what it finds. If they are still going after four rounds, drovr checks in with you; you can change that number.
- **You decide who merges.** Merge each pull request yourself, or tick **may merge** on a task and the agents merge it once it's reviewed and its checks pass.
- **Claude Code and Codex, one chat.** The same clean window for both: what was said, without the wall of tool output. Mix them on one task, switch models mid-conversation, or open the real terminal with a click. Support for more agents is planned.
- **You only hear what matters.** Each task shows one line saying what it needs. You get a notification when it needs you or is done, not every time an agent stops.

## Pull requests, without the browser tab

![A pull request open beside the chat with the agent that wrote it: checks passed, the reviewer agent passed it, a merge button, and the diff below.](docs/pull-request.png)

Click a task's pull request and it opens next to the agent that wrote it. See the checks and what the reviewer agent decided, read the diff, ask for a change in the chat, then approve or merge.

## Your whole setup, from your phone

![Three phone screens: an agent's question with answers to tap, a pull request with a merge button, and its diff.](docs/phone.png)

Walk away from your desk and keep going. drovr has a page for your phone with the same tasks and chats as the desktop. Talk to the orchestrator, tap an answer, send a photo, review and merge a pull request, or watch a live terminal.

It comes straight from your computer over [Tailscale](https://tailscale.com), and answers only your own Tailscale account. There is no drovr account and no drovr server in between.

## All your machines, one window

Connect your other computers over SSH, with drovr on each, and their tasks join the same list. Every machine has its own orchestrator, so your workstation, laptop and build server can all be busy at once while you run them from one place.

## Get started

You need Linux, Python 3.10 or later, git, and:

- the [Herdr app](https://herdr.dev/download/), the desktop app drovr is built on. It keeps your agents running in the background when you close the window. Install it and open it once.
- [Claude Code](https://code.claude.com/docs) or [Codex](https://github.com/openai/codex), signed in. Either is enough; both is better.
- [`gh`](https://cli.github.com), signed in, for pull requests.

**1. Let an agent set it up.** Paste this into Claude Code or Codex:

> Clone https://github.com/QuentinTorg/drovr into ~/drovr, then follow its SETUP.md to set drovr up with me.

Stay nearby: it asks how you like to work, one question at a time. Which agents and models should do what? Should work be reviewed automatically (say yes to get what the demo shows)? May drovr merge? Do you want the phone page? You can change any of it later in **drovr settings**.

**2. Ask for something.** In the Herdr app, click **Orchestrator** and tell it what you want, in a repository you trust:

> In ~/code/your-repo, add a short README section on how to set the project up and run its tests.

**3. Carry on with your day.** The task appears in the list and works its way to a pull request. A notification tells you when it needs you or is ready.

Then ask for three things at once. That's when it gets good.

## Good to know

- **It's early.** Expect rough edges and changes. It runs on Linux; parts of it, such as resuming agents, don't work on macOS yet.
- **Everything runs on your own Codex or Claude account,** including the orchestrator, reviewers and the short status lines, which a model writes each time an agent finishes a turn.
- **Starting a task in a repository marks it as trusted** in Codex or Claude Code, which lets that repository's own settings run commands. [More on this](docs/reference.md#trusted-repositories).
- **Permission to merge is checked, but it is not a lock.** `drovr merge`, which agents are told to use, wants your permission, passing checks and, with reviews on, a passed review. An agent could still run `gh` itself, so use branch protection for anything that must not happen.

Every part in detail, and the commands behind it all: [reference](docs/reference.md).

## License

[Apache License 2.0](LICENSE).
