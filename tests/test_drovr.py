"""The few rules in bin/drovr that have broken more than once, each checked once. Run: python3 -m unittest discover tests

Nothing real is touched: `hc` and `gh` are stand-ins on PATH that answer from a file and write down what they were
asked, drovr's state is a temporary folder, and the one git case builds its own repos there.
A test belongs here if the rule it guards cost someone a message, a merge or their work when it broke. Not for a
fix that the code's shape now makes impossible to undo, and not a second test of something already covered."""
import json, os, subprocess, tempfile, unittest, unittest.mock
from pathlib import Path

DROVR = str(Path(__file__).resolve().parent.parent / "bin" / "drovr")
QUESTION = "Do it?\n Enter to confirm"  # a question Claude Code shows in its terminal
# Claude Code's model picker in a terminal too short for its heading and the line naming its keys.
PICKER = ("  Select model\n    ↑ 2 more\n  ❯ 3.  Fable 5.2 ✔           For your\n                              toughest\n"
          "    ↓ 3 more\n\n\n  ◐ Medium effort (default) ←/→ to adjust      ↓\n")
STAND_IN = '''#!/usr/bin/env python3
import json, os, sys, time
w, a = json.load(open(os.environ["WORLD"])), sys.argv[1:]
def note(*what): open(os.environ["ASKED"], "a").write(json.dumps([os.path.basename(sys.argv[0]), *what]) + "\\n")
note(*a)
def say(x): print(x if isinstance(x, str) else json.dumps(x))
if w.get("limited") and "rate_limit" in a: say({"resources": {"graphql": {"remaining": 0, "reset": w["limited"]}, "core": {"remaining": 9, "reset": 0}}})
elif w.get("limited") and a[:2] == ["pr", "view"]: sys.exit("GraphQL: API rate limit already exceeded for user ID 1.")
elif a[0] == "read": say({"text": w["screen"]})
elif a[0] == "get": say({"status": {"state": w["state"]}})
elif a[0] == "ls": say({"terminals": w.get("terminals", [])})
elif a[:2] == ["pr", "view"]:
    if "-q" not in a and "baseRefName,title" not in a: time.sleep(0.3); note("answered", "view")  # the whole pull request: slow, and says when it has answered
    say(w["head"] if ".headRefOid" in a else {"baseRefName": w["base"], "title": " A title ", "state": "OPEN", "headRefOid": w["head"]})
elif a[:2] == ["pr", "diff"]: say("diff --git a/f b/f")
elif ".default_branch" in a: say("main")
'''
OID = "a" * 40


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (self.tmp / "bin").mkdir()
        for name in ("hc", "gh"):
            (self.tmp / "bin" / name).write_text(STAND_IN)
            (self.tmp / "bin" / name).chmod(0o755)
        (self.tmp / "state" / "tasks").mkdir(parents=True)
        self.env = {**os.environ, "PATH": f"{self.tmp / 'bin'}:{os.environ['PATH']}", "DROVR_STATE": str(self.tmp / "state"), "DROVR_CONFIG": str(self.tmp / "config"),
                    "WORLD": str(self.tmp / "world.json"), "ASKED": str(self.tmp / "asked.jsonl")}
        self.world()

    def world(self, **k):
        (self.tmp / "world.json").write_text(json.dumps({"screen": "ready", "state": "idle", "head": OID, "base": "main", **k}))

    def task(self, **more):
        (self.tmp / "state" / "tasks" / "a.json").write_text(json.dumps({"id": "a", "name": "a", "agents": [
            {"role": "author", "terminal": "t1", "kind": "claude"}, {"role": "reviewer", "terminal": "t2", "kind": "codex"}], **more}))

    def drovr(self, *args):
        r = subprocess.run([DROVR, *args], env=self.env, capture_output=True, text=True)
        return r.returncode, r.stdout.strip(), r.stderr.strip()

    def asked(self, of, *start):
        """What the stand-in was asked that begins so, each as its list of words."""
        f = self.tmp / "asked.jsonl"
        return [a[1:] for a in map(json.loads, f.read_text().splitlines() if f.exists() else []) if a[0] == of and a[1:1 + len(start)] == list(start)]


class Models(Case):
    def test_claude_refresh_after_upgrade(self):
        self.env = {k: v for k, v in self.env.items() if not k.startswith("CLAUDE_CODE_USE_")}
        self.env["HOME"] = str(self.tmp)
        self.env.pop("CLAUDE_CONFIG_DIR", None)
        folder = self.tmp / ".claude/cache/model-catalog"
        folder.mkdir(parents=True)
        account = folder / "account-cc.json"
        old = {"fetchedAt": 10, "staleAt": 20, "catalog": {"config": {"models": [{"id": "old"}]}}}
        account.write_text(json.dumps(old))

        def choices():
            code, out, err = self.drovr("models", "--json")
            self.assertEqual(code, 0, err)
            return [m["id"] for m in json.loads(out)["claude"]]

        self.assertEqual(choices(), ["old"])
        config = {"id": "cc", "models": [{"id": "new", "offered_on": ["first_party"]},
                                         {"id": "invoke", "offered_on": ["bedrock"]},
                                         {"id": "mantle", "offered_on": ["mantle"]},
                                         {"id": "shared", "offered_on": ["bedrock", "mantle"]}]}
        published = {"fetchedAt": 30, "document": {"surfaces": {"cc": {"model_selector_config": [config]}}}}
        (folder / "published-source.json").write_text(json.dumps(published))
        self.assertEqual(choices(), ["new"])
        account.write_text(json.dumps({**old, "staleAt": 4102444800000}))
        self.assertEqual(choices(), ["old"])
        account.unlink()
        self.assertEqual(choices(), ["new"])
        settings = self.tmp / ".claude/settings.json"
        settings.write_text(json.dumps({"env": {"CLAUDE_CODE_USE_BEDROCK": "1"}}))
        self.assertEqual(choices(), ["invoke", "shared"])
        self.env["CLAUDE_CODE_USE_MANTLE"] = "1"
        self.assertEqual(choices(), ["invoke", "mantle", "shared"])
        settings.write_text(json.dumps({"env": {"CLAUDE_CODE_USE_MANTLE": ""}}))
        self.assertEqual(choices(), ["new"])


class Type(Case):
    """drovr type: the one way a person's message reaches an agent's terminal."""

    def setUp(self):
        super().setUp()
        self.task()

    def test_typed_as_written(self):
        text = '-n two\nlines "quoted" $HOME'
        self.assertEqual(self.drovr("type", "t1", "--", text)[0], 0)
        self.assertEqual(self.asked("hc", "send"), [["send", "t1", "--", text]])

    def test_a_claude_question_refuses_and_types_nothing(self):
        self.world(screen=QUESTION)
        code, _, err = self.drovr("type", "t1", "--", "hello")
        self.assertEqual((code, self.asked("hc", "send")), (2, []), err)

    def test_the_same_words_on_a_codex_screen_are_not_a_question(self):
        self.world(screen=QUESTION)
        self.assertEqual(self.drovr("type", "t2", "--", "hello")[0], 0)
        self.assertEqual(len(self.asked("hc", "send")), 1)

    def test_a_terminal_drovr_does_not_know_is_checked_as_claude(self):
        self.world(screen=QUESTION)
        self.assertEqual((self.drovr("type", "t9", "--", "hello")[0], self.asked("hc", "send")), (2, []))

    def test_a_model_picker_in_a_short_terminal_refuses(self):
        self.world(screen=PICKER)
        self.assertEqual((self.drovr("type", "t1", "--", "hello")[0], self.asked("hc", "send")), (2, []))

    def test_an_agent_asking_permission_refuses_in_plain_words(self):
        self.world(state="blocked")
        code, _, err = self.drovr("type", "t2", "--", "hello")
        self.assertEqual((code, err, self.asked("hc", "send")), (2, "drovr: it is asking something; answer that first", []))


class PullRequest(Case):
    """drovr pr: what a person does to a pull request from the panel or the phone page."""
    URL = "https://example.test/o/r/pull/7"

    def test_approve_is_of_the_commit_shown_and_refused_once_it_has_moved(self):
        self.assertEqual(self.drovr("pr", self.URL, "approve", "--oid", OID)[0], 0)
        self.assertIn(f"commit_id={OID}", self.asked("gh", "api")[-1])
        self.world(head="b" * 40)
        before = len(self.asked("gh", "api"))
        self.assertEqual(self.drovr("pr", self.URL, "approve", "--oid", OID)[0], 1)
        self.assertEqual(len(self.asked("gh", "api")), before)

    def test_update_branch_needs_the_commit_shown(self):
        self.assertEqual((self.drovr("pr", self.URL, "update")[0], self.asked("gh", "api")), (1, []))
        self.assertEqual(self.drovr("pr", self.URL, "update", "--oid", OID)[0], 0)
        self.assertIn(f"expected_head_sha={OID}", self.asked("gh", "api")[-1])

    def test_merge_is_a_squash_with_the_title_and_no_body_and_bypasses_only_when_told(self):
        self.assertEqual(self.drovr("pr", self.URL, "merge")[0], 0)
        self.assertEqual(self.asked("gh", "pr", "merge")[-1], ["pr", "merge", self.URL, "--squash", "--subject", "A title", "--body", ""])
        self.drovr("pr", self.URL, "merge", "--admin")
        self.assertEqual(self.asked("gh", "pr", "merge")[-1][-1], "--admin")
        self.drovr("pr", self.URL, "auto", "--admin")
        self.assertEqual(self.asked("gh", "pr", "merge")[-1][-1], "--auto")

    def test_a_stacked_pull_request_is_not_merged(self):
        self.world(base="feature")
        self.assertEqual((self.drovr("pr", self.URL, "merge")[0], self.asked("gh", "pr", "merge")), (1, []))

    def test_the_diff_is_fetched_only_after_the_commit_it_is_at_is_known(self):
        self.assertEqual(self.drovr("pr", self.URL)[0], 0)
        # The stand-in answers the pull request slowly: a diff asked for beside it would be asked for before that answer.
        order = [a[:2] for a in self.asked("gh")]
        self.assertLess(order.index(["answered", "view"]), order.index(["pr", "diff"]))


class Close(Case):
    """drovr close --check: what closing a task would lose, in a real worktree with a submodule."""

    def git(self, *args, cwd):
        subprocess.run(["git", *args], cwd=cwd, env=self.env, check=True, capture_output=True)

    def setUp(self):
        super().setUp()
        t = self.tmp
        (t / "gitconfig").write_text('[protocol "file"]\n\tallow = always\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n'
                                     "[user]\n\tname = t\n\temail = t@example.test\n[advice]\n\tdetachedHead = false\n")
        self.env["GIT_CONFIG_GLOBAL"] = str(t / "gitconfig")
        # A submodule's repo with a commit on a side branch, which the main repo pins: on none of the branches a
        # shallow clone of it fetches.
        self.git("init", "--bare", "sub.git", cwd=t)
        self.git("clone", "sub.git", "subsrc", cwd=t)
        for n in "12":
            (t / "subsrc" / "f").write_text(n)
            self.git("add", "f", cwd=t / "subsrc"); self.git("commit", "-m", n, cwd=t / "subsrc")
        self.git("push", "origin", "HEAD:main", cwd=t / "subsrc")
        (t / "subsrc" / "g").write_text("side")
        self.git("add", "g", cwd=t / "subsrc"); self.git("commit", "-m", "side", cwd=t / "subsrc")
        self.git("push", "origin", "HEAD:side", cwd=t / "subsrc")
        self.git("init", "--bare", "top.git", cwd=t)
        self.git("clone", "top.git", "topsrc", cwd=t)
        self.git("submodule", "add", "-b", "side", f"file://{t}/sub.git", "sub", cwd=t / "topsrc")
        self.git("commit", "-m", "top", cwd=t / "topsrc"); self.git("push", "origin", "HEAD:main", cwd=t / "topsrc")
        self.git("clone", "top.git", "repo", cwd=t)
        self.git("worktree", "add", "../wt", "-b", "task", cwd=t / "repo")
        self.git("submodule", "update", "--init", "--depth", "1", cwd=t / "wt")
        self.task(repo=str(t / "repo"), worktree=str(t / "wt"))
        self.sub = t / "wt" / "sub"

    def lost(self):
        return self.drovr("close", "a", "--check")[1]

    def test_what_would_be_lost(self):
        on_a_branch = subprocess.run(["git", "branch", "-r", "--contains", "HEAD"], cwd=self.sub, capture_output=True, text=True).stdout.strip()
        self.assertEqual(on_a_branch, "", "the fixture: the pinned commit should be on no branch the clone fetched")
        self.assertEqual(self.lost(), "", "an untouched submodule holds nothing of its own")
        (self.sub / "h").write_text("new")
        self.git("add", "h", cwd=self.sub); self.git("commit", "-m", "local", cwd=self.sub)
        self.assertEqual(self.lost(), "commits not pushed in sub")
        (self.sub / "f").write_text("edited")
        (self.tmp / "wt" / "new-file").write_text("x")
        self.assertEqual(self.lost().split("\n"), ["commits not pushed in sub", "uncommitted changes", "uncommitted changes in sub"])


class NoTask(Case):
    """A name no task has: the error carries the way on, for an agent holding a name from earlier."""

    def test_the_error_lists_the_tasks_and_says_when_the_name_was_closed(self):
        self.task()
        code, _, err = self.drovr("show", "gone")
        self.assertEqual((code, err), (1, "drovr: no task 'gone'\nThe tasks here: a"))
        self.task(adopted=True, agents=[])
        self.assertEqual(self.drovr("close", "a")[0], 0)
        self.assertRegex(self.drovr("flag", "a", "x")[2], r"^drovr: no task 'a' \(closed 20\S+Z\)\nThe tasks here: none$")
        (self.tmp / "state" / "closed.json").write_text("[1]")  # damaged: still an answer, and closing still works
        self.assertEqual(self.drovr("show", "a")[2], "drovr: no task 'a'\nThe tasks here: none")
        self.task(adopted=True, agents=[])
        self.assertEqual(self.drovr("close", "a")[0], 0)


class Held(Case):
    """A question held for the person: show says so, and continue refuses what carrying on does not answer."""

    def test_show_says_a_task_is_held_and_continue_refuses_ended_agents(self):
        self.task(status={"ask": "Subtle or bold?", "next": "you", "summary": "s", "updated": "t", "flagged": True})
        self.assertIn("drovr continue a", self.drovr("show", "a")[1])
        self.task(status={"ask": "The reviewer ended; decide what next", "next": "you", "summary": "s", "updated": "t", "flagged": True})
        self.assertNotIn("drovr continue", self.drovr("show", "a")[1])
        code, _, err = self.drovr("continue", "a")
        self.assertEqual((code, err), (1, "drovr: nothing to let go of on 'a': its agents ended: resume it, or close it"))
        self.task(status={"ask": "Send it to review", "next": "orchestrator", "summary": "s", "updated": "t"})
        self.assertNotIn("held for the person", self.drovr("show", "a")[1])
        self.assertEqual(self.drovr("continue", "a")[0], 1)


class Behind(Case):
    """A status older than the work under way is marked so, and a viewer then says who is working, not the old ask."""

    def behind(self):
        return json.loads(self.drovr("ls", "--json")[1])[0]["behind"]

    def test_an_agent_put_to_work_after_the_status_makes_it_behind_and_a_fresh_flag_does_not(self):
        self.world(state="working", terminals=[{"address": "t1", "agent": "codex", "status": "working", "turn": 3}])
        self.task(repo="/r", status={"ask": "Close it?", "next": "you", "summary": "s", "updated": "t", "states": "author: done; reviewer: done"})
        self.assertTrue(self.behind())
        # Written while that agent was already at work (another's turn ended): the status knew.
        self.task(repo="/r", status={"ask": "Subtle or bold?", "next": "you", "summary": "s", "updated": "t", "states": "author: working; reviewer: done"})
        self.assertFalse(self.behind())
        # A question flagged now is of now, whatever the status before it knew.
        self.task(repo="/r", status={"ask": "Close it?", "next": "you", "summary": "s", "updated": "t", "states": "author: done; reviewer: done"})
        self.assertEqual(self.drovr("flag", "a", "Subtle or bold?")[0], 0)
        self.assertFalse(self.behind())
        # Nor is an agent the status says nothing of, or a status that says another agent ended.
        self.task(repo="/r", status={"ask": "Close it?", "next": "you", "summary": "s", "updated": "t"})
        self.assertFalse(self.behind())
        self.task(repo="/r", status={"ask": "The reviewer ended; decide what next", "next": "you", "summary": "s", "updated": "t", "states": "author: done; reviewer: ended"})
        self.assertFalse(self.behind())


class Stage(Case):
    """Done is what leaves nothing for the person: merged work, not a result nobody has read."""

    def stage(self, **task):
        self.task(repo="/r", **task)
        return json.loads(self.drovr("ls", "--json")[1])[0]["stage"]

    def test_merged_work_is_done_and_a_result_to_read_needs_you(self):
        pr = lambda state: [{"number": 1, "url": "https://github.com/o/r/pull/1", "state": state, "wait": ""}]
        close = {"ask": "Its pull requests are all merged or closed; close it?", "next": "you", "flagged": True}
        self.assertEqual(self.stage(status=close, prs=pr("merged")), "done")
        self.assertEqual(self.stage(status={"ask": "finished", "next": "nobody"}, prs=pr("merged")), "done")
        self.assertEqual(self.stage(status={"ask": "Finished.", "next": "nobody"}), "done")  # nothing to read, and no pull request known
        # A question answered after the merge, on the same task, is still something to read.
        self.assertEqual(self.stage(status={"ask": "Read the slow start findings", "next": "nobody"}, prs=pr("merged")), "you")
        self.stage(status=close, prs=pr("merged"))
        self.assertNotIn("need you", self.drovr("ls")[1])  # the text list counts as the viewers group
        self.stage(status={"ask": "Read the findings", "next": "nobody"})
        self.assertIn("(1 need you)\n  ● a", self.drovr("ls")[1])
        self.assertEqual(self.stage(status={"ask": "Read the findings", "next": "nobody"}), "you")  # an investigation
        self.assertEqual(self.stage(status={"ask": "Read the review", "next": "nobody"}, prs=pr("open")), "you")  # someone's PR, reviewed
        self.assertEqual(self.stage(status={"ask": "Resumed; nothing asked of it yet", "next": "nobody"}), "done")


class RateLimit(Case):
    """Once GitHub says the limit is used up, it is not asked again until the time it gives."""
    URL = "https://github.com/o/r/pull/7"

    def test_waits_for_the_reset(self):
        import time
        go = lambda: self.drovr("pr", self.URL, "approve", "--oid", OID)
        self.world(limited=int(time.time()) - 62)  # so the minute it waits at least is nearly over
        self.assertIn("rate limit", go()[2])
        asked = len(self.asked("gh"))
        self.world()  # GitHub would answer now, but the time it gave has not come
        code, _, err = go()
        self.assertEqual((code, len(self.asked("gh"))), (1, asked))
        self.assertIn("not asking again until", err)
        f = self.tmp / "state" / "gh-limits.json"
        f.write_text(json.dumps({k: 0 for k in json.loads(f.read_text())}))  # the time it gave has come
        self.assertEqual(go()[0], 0)

class Refs(unittest.TestCase):
    """A bare #N goes where the chat's links put that number."""

    def test_a_number_goes_to_the_repo_its_links_name_and_nowhere_when_they_disagree(self):
        import importlib.machinery, importlib.util
        with tempfile.TemporaryDirectory() as tmp, unittest.mock.patch.dict(os.environ, DROVR_STATE=tmp, DROVR_CONFIG=tmp):
            spec = importlib.util.spec_from_loader("drovr_refs", importlib.machinery.SourceFileLoader("drovr_refs", DROVR))
            d = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(d)
        turn = lambda *texts: {"msgs": [{"kind": "to", "text": t} for t in texts]}
        refs = d.chat_refs([turn("see http://github.com/o/parts/issues/7, and https://github.com/o/parts/pull/9.", "#12 is ours",
                                 "https://tracker.example/organizations/o/issues/4521")], {"github.com"})
        self.assertEqual(refs, {"7": "https://github.com/o/parts/issues/7", "9": "https://github.com/o/parts/issues/9"})
        # Kept as later turns add to it; the same number in a second repo no longer says which.
        refs = d.chat_refs([turn("https://github.com/o/home/issues/7 https://github.com/o/parts/issues/8")], {"github.com"}, refs)
        self.assertEqual((refs["7"], refs["8"], refs["9"]), ("", "https://github.com/o/parts/issues/8", "https://github.com/o/parts/issues/9"))


if __name__ == "__main__":
    unittest.main()
