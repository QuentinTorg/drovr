#!/usr/bin/env python3
"""drovr's web page: the task list and chats, for a phone or any browser on your tailnet.

It listens on a Unix socket only you can open, never on a network port. Tailscale Serve puts it on your
tailnet over HTTPS and tells it who is asking (the Tailscale-User-Login header, which tailscaled sets and a client cannot); it answers only the
Tailscale account this computer is logged in as, or DROVR_WEB_OWNER. Everything it does goes through the
same `drovr` and `hc` commands the Herdr panel uses.
"""
import base64
import json
import os
import secrets
import re
import select
import socket
import struct
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler
from socketserver import ThreadingUnixStreamServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

HERE = Path(__file__).resolve().parent
DROVR = str(HERE.parent / "bin" / "drovr")
STATE = Path(os.environ.get("DROVR_STATE", Path.home() / ".local/state/drovr"))
SOCKET = STATE / "web.sock"  # `drovr web on` points Tailscale Serve here
ORCH = "drovr-orchestrator"
# Keys the page may press: named ones, any single printable character, and either with ctrl, alt or shift.
NAMED = {"esc", "tab", "shift+tab", "enter", "backspace", "delete", "space", "up", "down", "left", "right",
         "home", "end", "pageup", "pagedown", *(f"f{i}" for i in range(1, 13))}


def a_key(k):
    k = str(k)
    base = re.sub(r"^(ctrl|alt|shift)\+", "", k)
    return base in NAMED or (len(base) == 1 and base.isprintable())
VERBS = {"park", "resume", "continue", "close", "allow", "attach", "pin"}


def hc_read(to, *more):
    """A terminal's screen, as text alone. Read as JSON: plain `hc read` ends with a note of its own when it couldn't
    read everything ("[hc] incomplete: older output may be missing"), which would show as the terminal's last line."""
    code, out, err = run("hc", "read", to, *more, "--json", timeout=15)
    if code:
        return code, "", err
    try:
        return 0, json.loads(out)["text"], err
    except (ValueError, KeyError, TypeError):
        return 1, "", "hc read gave no text"


def run(*cmd, timeout=60):
    try:
        r = subprocess.run(cmd, text=True, capture_output=True, timeout=timeout, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return 1, "", f"{cmd[0]} took too long"
    except OSError as e:
        return 1, "", f"cannot run {cmd[0]}: {e.strerror}"
    return r.returncode, r.stdout, r.stderr.strip().removeprefix("drovr: ")


def owner():
    """The Tailscale login allowed in: DROVR_WEB_OWNER, else the account this computer is logged in as."""
    if os.environ.get("DROVR_WEB_OWNER"):
        return os.environ["DROVR_WEB_OWNER"]
    code, out, _ = run("tailscale", "status", "--json", timeout=15)
    try:
        d = json.loads(out)
        return d["User"][str(d["Self"]["UserID"])]["LoginName"]
    except (ValueError, KeyError, TypeError):
        return None


# As drovr reads it: a Claude agent whose turn has ended says "working" while a background shell it started is alive,
# with "1 shell still running" as the message. It is waiting at its prompt, so it is idle.
SHELLS_ONLY = re.compile(r"\d+ shells? still running")


def hc_ls(*args):
    code, out, _ = run("hc", "ls", "--json", *args, timeout=15)
    try:
        return json.loads(out).get("terminals", []) if code == 0 else []
    except (ValueError, AttributeError):
        return []


def hc_get(addr):
    """What hc says of one terminal, or None when it can't say right now."""
    code, out, _ = run("hc", "get", "--json", addr, timeout=15)
    try:
        t = json.loads(out) if code == 0 else None
    except ValueError:
        t = None
    return t if isinstance(t, dict) else None


def terminals():
    """hc's live terminals: address and name -> status."""
    states = {}
    for t in hc_ls():
        if "/" in str(t.get("address", "")):  # another machine's ("desk/t74"): its names are this one's too
            continue
        state = t.get("status")
        if state == "working" and t.get("agent") == "claude-code":  # ls leaves out the message
            st = (hc_get(t["address"]) or {}).get("status")
            st = st if isinstance(st, dict) else {}
            if SHELLS_ONLY.fullmatch(st.get("msg") or "") and st.get("state") == "working":
                state = "idle"
        states[t["address"]] = state
        if t.get("name"):
            states[t["name"]] = state
    return states


# Plain shells, no task's: the terminals in this computer's "Shells" space, as the desktop panel's Shells button opens
# them. A space is a Shells space once Herdr has placed one of its shells there ("where": "Shells / 2"; a terminal
# with a name is drovr's, never a plain shell) or drovr made it (drovr's own id, until the panel names it). Its id is
# then remembered, and its shells are listed by that label too, since a shell just opened has no "where" until
# Herdr places it, and none at all while no Herdr window is open.
SHELLS_WHERE = re.compile(r"Shells(?: · ([^/]+))? / (.*)")  # "Shells / 2", or with its machine: "Shells · desk / 2"
SHELLS_ID = "drovr-shells"
shell_space = None  # this computer's Shells space id, once learned
host = lambda: socket.gethostname().split(".")[0]


def shell_tab(where):
    """The tab's name when `where` is in this computer's Shells space, else None. Only under its own name: these are
    the terminals the phone may type into, and a space someone named "Shells · notes" isn't one."""
    m = SHELLS_WHERE.fullmatch(str(where or ""))
    return m[2] if m and m[1] in (None, host()) else None


def machine_of(addr):
    return addr.split("/")[0] if "/" in addr else None


def shells():
    """This computer's shells: [{on: None, name, shells: [{terminal, tab, state}]}]. Only its own: the page is one
    computer's, its tasks and its shells, and another machine hc reaches is opened at its own page. hc lists those
    machines' terminals too (as "desk/t74"); they are left out here, so a shell can't be opened on them either."""
    global shell_space
    mine = lambda t: machine_of(t["address"]) is None and not t.get("name")  # one with a name is drovr's
    found = {t["address"]: t for t in hc_ls() if mine(t) and shell_tab(t.get("where")) is not None}
    for addr in found:  # the Shells space's id, read once from one of its shells
        if shell_space:
            break
        shell_space = ((hc_get(addr) or {}).get("labels") or {}).get("herdr.space") or None
    for sid in {SHELLS_ID, shell_space} - {None}:
        found.update({t["address"]: t for t in hc_ls("--label", f"herdr.space={sid}") if mine(t) and t["address"] not in found})
    live = [{"terminal": addr, "tab": shell_tab(t.get("where")) or "new", "state": t.get("status")}
            for addr, t in found.items() if t.get("state") in (None, "live")]
    live.sort(key=lambda x: int(re.sub(r"\D", "", x["terminal"]) or 0))  # opened order
    # This computer's name too, so the page can say whose shells these are ("this computer" is the server, not the phone).
    return [{"on": None, "name": host(), "shells": live}]


def is_shell(addr):
    """Whether this one terminal is a live shell in this computer's Shells space: one hc call, for each key typed into
    it. None when hc can't say right now. Never another machine's (see shells), whatever the page asks for: one left
    open in a browser from before, or an address written by hand."""
    if machine_of(addr) is not None:
        return False
    t = hc_get(addr)
    if t is None:
        return None
    lb = t.get("labels") or {}
    if t.get("state") != "live" or t.get("name"):
        return False
    sid = lb.get("herdr.space")
    return shell_tab(lb.get("where")) is not None or sid == SHELLS_ID or (sid is not None and shell_space == sid)


def new_shell(on):
    """A shell in this computer's Shells space, in a tab of its own, starting in the home folder. Its address."""
    if on:
        raise ValueError("not a machine this computer reaches")
    mine = shells()[0]["shells"]  # also learns the space's id
    space = shell_space
    if not space:
        # With shells there whose space couldn't be read, a new space would be a second "Shells": refused instead.
        if any(sh["tab"] != "new" for sh in mine):
            raise RuntimeError("couldn't tell which space the shells are in; try again")
        space = SHELLS_ID
    # In the home folder: left to itself it would start where drovr-web runs.
    code, out, err = run("hc", "run", "--bg", "--json", "--no-parent", "--no-notify", "--keep", "--label", f"herdr.space={space}",
                         "--label", f"herdr.tab=drovr-shell-{secrets.token_hex(4)}", "--cwd", str(Path.home()), timeout=30)
    try:
        if code == 0:
            return json.loads(out)["address"]
    except (ValueError, KeyError, TypeError):
        pass
    raise RuntimeError(err or "hc could not start a shell")


def tasks():
    code, out, err = run(DROVR, "ls", "--json", timeout=30)
    if code:
        raise RuntimeError(err or "drovr ls failed")
    return json.loads(out)


def task(tid):
    return next((t for t in tasks() if t["id"] == tid), None)


# Messages written while their agent works wait here until it is idle, so they do not land mid-turn.
# Per terminal, each as {"text", "tried"}. Tried: it was typed and hc then said it failed, so it may have gone in (hc
# can give up after the text is in). Such a message is not sent again by itself; it waits, marked, for the person to
# send or drop it. The mark is the message's own: others for the same terminal still go when their turn comes.
held, held_lock = {}, threading.Lock()
woke = {}  # messages taken for an agent being woken, by the id their page gave them, to when (see /api/wake)


def send(to, text):
    """Types the message, through drovr: it says whether the terminal can take one now (see cmd_type in bin/drovr).
    Returns the error or None, and whether anything was typed: not when drovr said no (exit 2, a question on its
    screen); otherwise it went in, or may have before hc gave up."""
    code, _, err = run(DROVR, "type", to, "--", text, timeout=120)
    return (None if code == 0 else err or "hc send failed"), code != 2


# A pull request as the page draws it, fetched by this computer (which can reach GitHub) and kept a minute. drovr
# fetches it, and does what you do to one, for this page and the desktop panel alike.
pr_cache = {}


def pull_request(url):
    hit = pr_cache.get(url)
    if hit and time.time() - hit[0] < 60:
        return hit[1]
    code, out, err = run(DROVR, "pr", url, timeout=120)
    if code:
        raise RuntimeError(err or "could not read it")
    pr = json.loads(out)
    # Not kept if the diff could not be fetched, so the next look tries again (unless GitHub refuses it for its size);
    # nor while GitHub is still working out whether it can merge (it starts when asked): the next look has it.
    if (not pr["diff_error"] or pr["diff_final"]) and (pr["gate"] or {}).get("state") != "UNKNOWN":
        pr_cache[url] = (time.time(), pr)
    return pr


def repo_of(url):
    """A pull request's repo as host/owner/name: gh takes a bare owner/name as github.com's, and an enterprise
    server's repo is not found there."""
    return "/".join(url.split("/")[2:5])


def gh_api(url, endpoint, *args):
    """gh api on the issue's own server and repo: an enterprise server's repo is not on github.com."""
    host, owner, name = url.split("/")[2:5]
    return run("gh", "api", "--hostname", host, *args, f"repos/{owner}/{name}/{endpoint}", timeout=60)


# An issue as the page draws it, with its comments, fetched like a pull request and kept a minute. Only in a repo a
# task works in (its checkout's origin, or one of its pull requests'), so this page is not a way to read any URL.
issue_cache, origins = {}, {}
# Owner and name as GitHub allows them, and no more: they go into the API's path, on any repo of the server.
ISSUE_URL = re.compile(r"^https?://([^/]+)/(?!\.{1,2}/)([\w.-]+)/(?!\.{1,2}/)([\w.-]+)/issues/(\d+)/?$")


def origin_repo(path):
    """A checkout's origin as host/owner/name (from https, ssh:// or git@host: remotes), or None."""
    if path not in origins:
        code, out, _ = run("git", "-C", path, "remote", "get-url", "origin", timeout=15)
        if code:
            return None  # not kept: the checkout may be on another computer, or not there yet
        m = re.match(r"^(?:[a-z+]+://)?(?:[^@/]+@)?([^/:]+)(?::\d+/|[:/])([^/]+)/([^/]+?)(?:\.git)?/?$", out.strip())
        origins[path] = "/".join(m.groups()) if m else None
    return origins[path]


# An image in a pull request's or issue's text that is a file in one of the task's repos (a "blob/<ref>/<path>" or
# "raw/<ref>/<path>" link): a private repo's needs a login the phone doesn't have, so it is fetched with gh's.
REPO_IMAGE = re.compile(r"https://([^/]+)/([^/]+)/([^/]+)/(?:blob|raw)/([^?#]+)(?:\?raw=(?:true|1))?$")
# By URL, for ten minutes (a branch's file can change) and within a byte budget: a pull request is looked at again
# and again.
repo_images, repo_images_lock, REPO_IMAGES_BYTES = {}, threading.Lock(), 150_000_000


def repo_image(tid, url):
    m = REPO_IMAGE.match(url)
    if not m:
        raise ValueError("not an image in a repo")
    host, owner_, name, rest = m.groups()
    segs = [unquote(x) for x in rest.split("/")]
    kind = IMAGES.get(Path(segs[-1]).suffix.lower())
    # Each segment as it is after decoding, so "..%2F" can't step out of the repo (GitHub resolves the "..").
    if not kind or len(segs) < 2 or any(x in ("", ".", "..") or "/" in x or "\\" in x for x in segs):
        raise ValueError("not an image in a repo")
    # On a server the task has a repo on, as the issues it may open (see /api/issue): their screenshots with them.
    if host.lower() not in [r.split("/")[0].lower() for r in task_repos(tid)] or not all(re.fullmatch(r"(?!\.{1,2}$)[\w.-]+", x) for x in (owner_, name)):
        raise ValueError("not an image on this task's GitHub server")
    with repo_images_lock:
        hit = repo_images.get(url)
        if hit and time.time() - hit[0] < 600:
            if hit[1] is None:  # failed lately: each try is several calls to GitHub, so not again for a while
                raise RuntimeError("could not fetch the image")
            return hit[1], hit[2]
    # A branch's name may have slashes in it (yourname/x), so where it ends and the file's path starts is tried
    # from the shortest name on, as GitHub does.
    for cut in range(1, min(len(segs), 6)):
        ref, path = "/".join(segs[:cut]), "/".join(quote(x, safe="") for x in segs[cut:])
        try:
            r = subprocess.run(["gh", "api", "--hostname", host, "-H", "Accept: application/vnd.github.raw",
                                f"repos/{owner_}/{name}/contents/{path}?ref={quote(ref, safe='')}"],
                               capture_output=True, timeout=60, stdin=subprocess.DEVNULL)
        except (subprocess.TimeoutExpired, OSError):
            raise RuntimeError("could not fetch the image")
        if r.returncode == 0 and r.stdout:
            break
        if "404" not in r.stderr.decode(errors="replace"):  # not a wrong split: another won't do better
            r = None
            break
    else:
        r = None
    if r is None:
        with repo_images_lock:
            repo_images[url] = (time.time(), None, None)
        raise RuntimeError("could not fetch the image")
    if len(r.stdout) > IMAGE_LIMIT:
        raise RuntimeError("image too large")
    with repo_images_lock:
        repo_images[url] = (time.time(), r.stdout, kind)
        while sum(len(v[1] or b"") for v in repo_images.values()) > REPO_IMAGES_BYTES:
            repo_images.pop(next(iter(repo_images)))
    return r.stdout, kind


def task_repos(tid):
    """The repos whose issues a chat may open, home repo first: the task's own, or every task's for the orchestrator."""
    ts = tasks() if tid == "orchestrator" else [t for t in [task(tid)] if t]
    repos = [r for t in ts for r in [origin_repo(t["repo"])] if r]
    repos += [repo_of(p["url"]) for t in ts for p in t.get("prs") or []]
    return list(dict.fromkeys(repos))


def issue(repo, n):
    key = f"{repo}#{n}"
    hit = issue_cache.get(key)
    if hit and time.time() - hit[0] < 60:
        return hit[1]
    url = f"https://{repo}"
    code, out, err = gh_api(url, f"issues/{n}")
    if code:
        raise RuntimeError(err.splitlines()[0] if err else "gh api failed")
    i = json.loads(out)
    code, out, _ = gh_api(url, f"issues/{n}/comments?per_page=100") if i.get("comments") else (0, "[]", "")
    comments = json.loads(out) if code == 0 else []
    # Only what the page draws: the raw issue carries every user's avatar and API links.
    who = lambda u: (u or {}).get("login") or "someone"
    got = {"repo": repo, "number": i["number"], "title": i.get("title") or "", "state": i.get("state"),
           "reason": i.get("state_reason"), "author": who(i.get("user")), "created": i.get("created_at"),
           "closed": i.get("closed_at"), "body": i.get("body") or "", "url": i.get("html_url"),
           "pull": bool(i.get("pull_request")), "labels": [{"name": l.get("name"), "color": l.get("color")} for l in i.get("labels") or []],
           "assignees": [who(a) for a in i.get("assignees") or []], "milestone": (i.get("milestone") or {}).get("title"),
           "count": i.get("comments", 0),
           "comments": [{"author": who(c.get("user")), "at": c.get("created_at"), "body": c.get("body") or ""} for c in comments]}
    issue_cache[key] = (time.time(), got)
    return got


# Files the page may show: anything in the task's worktree, and outside it only images its chat names
# (an agent's screenshot in /tmp, say). Never a path nobody mentioned.
IMAGES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml"}
TEXT_LIMIT, IMAGE_LIMIT = 400_000, 15_000_000
# Images you attach from the page land here, where every agent can read them by path.
UPLOADS = STATE / "uploads"
# What an upload must start with to be the image it says it is.
MAGIC = {"image/png": (b"\x89PNG", ".png"), "image/jpeg": (b"\xff\xd8\xff", ".jpg"), "image/gif": (b"GIF8", ".gif"), "image/webp": (b"RIFF", ".webp")}


def upload_file(path):
    """The real path if it is one of your uploads, else None."""
    real = Path(path).expanduser().resolve()
    return real if real.is_file() and real.is_relative_to(UPLOADS.resolve()) else None


def task_file(t, path):
    """The real path of a file the page may show for this task, or an error saying why not."""
    wt = Path(t["worktree"]).resolve()
    want = Path(path).expanduser()
    real = (want if want.is_absolute() else wt / want).resolve()
    if not real.is_file():
        raise ValueError("no such file")
    if real.is_relative_to(wt):
        # Dotfiles and dot-folders hold the secrets (.env, .ssh, .aws, .git): not even from the worktree, which for an
        # adopted session can be a home folder. (drovr's own worktrees sit under ~/.drovr, so only the part inside counts.)
        if any(part.startswith(".") for part in real.relative_to(wt).parts):
            raise ValueError("not a hidden file or folder")
        return real
    if real.suffix.lower() in IMAGES:
        code, out, _ = run(DROVR, "chat", t["id"], "--json", timeout=30)
        if code == 0 and any(x in out for x in (path, str(want), str(real))):  # as written, "~" expanded, or resolved
            return real
    raise ValueError("only files in the task's worktree, or images its chat mentions")


def send_held(to, msgs):
    """Sends messages taken off the held list as one. Puts them back if they did not go: as they were if nothing was
    typed (a question on its screen), marked as tried if it failed after typing. Returns the error, or None."""
    err, went = send(to, "\n\n".join(m["text"] for m in msgs))
    if err:
        with held_lock:
            if went:
                for m in msgs:
                    m["tried"] = True
            held[to] = msgs + held.get(to, [])
    return err


def release_once():
    with held_lock:
        waiting = [to for to, msgs in held.items() if any(not m["tried"] for m in msgs)]
    if not waiting:
        return
    states = terminals()
    for to in waiting:
        if states.get(to) in ("idle", "done"):
            with held_lock:
                mine = held.pop(to, [])
                go = [m for m in mine if not m["tried"]]
                if len(go) < len(mine):
                    held[to] = [m for m in mine if m["tried"]]
            if go:
                send_held(to, go)


def release_held():
    while True:
        time.sleep(3)
        release_once()


class Handler(BaseHTTPRequestHandler):
    server_version = "drovr-web"

    def log_message(self, fmt, *args):  # quiet: the journal gets errors only
        pass

    def allowed(self):
        who = self.headers.get("Tailscale-User-Login")
        if not who or who != self.server.owner:
            self.reply(403, {"error": "not yours"})
            return False
        return True

    # blob: for the previews of images picked or pasted before they are sent.
    PAGE_CSP = "default-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'"
    # A file from a worktree, opened on its own (tap an image): an SVG is a document that can carry script, and on
    # this origin it could do anything the page can. Sandboxed, it is only a picture.
    RAW_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'"

    def reply(self, code, body, kind="application/json", csp=PAGE_CSP, tag=None):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        # tag: what names this version of a file (see /api/raw). The browser keeps its copy and asks only whether it
        # still holds, so a chat drawn again does not fetch its pictures again; one an agent has rewritten is new.
        same = bool(tag) and self.headers.get("If-None-Match") == tag
        self.send_response(304 if same else code)
        if not same:
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "private, no-cache" if tag else "no-store")
        if tag:
            self.send_header("ETag", tag)
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", csp)
        self.end_headers()
        if not same:
            self.wfile.write(data)

    def do_GET(self):
        if not self.allowed():
            return
        url = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        try:
            if url.path in ("/", "/index.html"):
                return self.reply(200, (HERE / "index.html").read_bytes().replace(b"{{XTERM}}", XTERM_VERSION.encode()).replace(b"{{MERMAID}}", MERMAID_VERSION.encode()), "text/html; charset=utf-8")
            if url.path.startswith("/vendor/") and url.path[8:] in VENDOR:
                # Kept a year: the page's links carry the version, so a new one is a new address.
                data = (HERE / "vendor" / url.path[8:]).read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", VENDOR[url.path[8:]])
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "public, max-age=31536000, immutable")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                self.wfile.write(data)
                return
            if url.path == "/api/term/live":
                # The phone's own size, asked for (see stream_live).
                size = (max(20, min(int(q["cols"]), 300)), max(5, min(int(q["rows"]), 200))) if q.get("cols") and q.get("rows") else None
                return self.stream_live(q.get("task"), self.target(q.get("task"), q.get("to")), size, str(q.get("sid") or ""))
            if url.path == "/api/tasks":
                states = terminals()
                with held_lock:
                    hold = {k: [m["text"] for m in v] for k, v in held.items() if v}  # shown in the chat until they go
                    stuck = {k: [m["tried"] for m in v] for k, v in held.items() if any(m["tried"] for m in v)}
                return self.reply(200, {"tasks": tasks(), "orchestrator": {"state": states.get(ORCH), "live": ORCH in states}, "held": hold, "unsent": stuck})
            if url.path == "/api/shells":
                return self.reply(200, {"machines": shells()})
            if url.path == "/api/chat":
                args = ["--orchestrator"] if q.get("task") == "orchestrator" else [q.get("task", "")]
                code, out, err = run(DROVR, "chat", *args, "--json", "--last", "40", timeout=30)
                return self.reply(200, json.loads(out)) if code == 0 else self.reply(400, {"error": err})
            if url.path == "/api/screen/stream":
                return self.stream_screen(q.get("task"), self.target(q.get("task"), q.get("to")))
            if url.path == "/api/screen":
                to = self.target(q.get("task"), q.get("to"))
                lines = max(10, min(int(q.get("lines") or 40), 400))
                code, out, err = hc_read(to, "--lines", str(lines))
                return self.reply(200, {"screen": out if code == 0 else ""})
            if url.path == "/api/pr":
                # Only the named task's own pull requests: this page is not a way to read any URL.
                t = task(q.get("task", ""))
                # Named by repo and number (repo:N), as a task can have the same number in two repos.
                known = next((p for p in (t or {}).get("prs") or [] if f"{p['url'].split('/')[4]}:{p['number']}" == q.get("n")), None)
                if not known:
                    return self.reply(404, {"error": "not one of this task's pull requests"})
                try:
                    return self.reply(200, {"pr": pull_request(known["url"]), "known": known})
                except (RuntimeError, ValueError) as e:  # GitHub out of reach: what drovr last saw still helps
                    return self.reply(200, {"pr": None, "known": known, "error": str(e)})
            if url.path == "/api/prfile":
                # A file as the pull request has it, for the lines around its changes: only from the task's own pull
                # requests (as /api/pr), at the commit the page asks for: the head it showed, so the lines match the
                # diff's numbers. (Any commit of that repo could be named; the page is yours alone, behind its login.)
                t = task(q.get("task", ""))
                known = next((p for p in (t or {}).get("prs") or [] if f"{p['url'].split('/')[4]}:{p['number']}" == q.get("n")), None)
                oid, path = q.get("oid", ""), q.get("path", "")
                if not known or not re.fullmatch(r"[0-9a-f]{40}", oid) or not path or path.startswith("/") or ".." in path.split("/"):
                    return self.reply(404, {"error": "not a file of this task's pull requests"})
                host, owner, name = known["url"].split("/")[2:5]
                # As bytes, split on \n alone: a file that isn't UTF-8 still shows (its odd letters replaced), and a
                # stray \r doesn't count as a line, which would put every line after it one off the diff's numbers.
                try:
                    r = subprocess.run(["gh", "api", "--hostname", host, "-H", "Accept: application/vnd.github.raw",
                                        f"repos/{owner}/{name}/contents/{quote(path)}?ref={oid}"], capture_output=True, timeout=60, stdin=subprocess.DEVNULL)
                except (subprocess.TimeoutExpired, OSError):
                    return self.reply(502, {"error": "GitHub could not be reached"})
                if r.returncode:
                    err = r.stderr.decode(errors="replace").strip()
                    return self.reply(502, {"error": err.splitlines()[0] if err else "GitHub could not be reached"})
                lines = r.stdout.split(b"\n")
                if lines and lines[-1] == b"":
                    lines.pop()
                return self.reply(200, {"lines": [l.decode(errors="replace") for l in lines]})
            if url.path == "/api/issue":
                # ref: a number, in the task's home repo, or an issue's full address on a GitHub server the task has a
                # repo on. Any repo there, not only the task's own: a task may be about another repo's issues (a
                # backlog to sort) and have no pull request in it, and this is the person's own login reading what
                # they could open in a browser. Other servers stay shut: gh would send a login there.
                ref, repos = q.get("ref", ""), task_repos(q.get("task", ""))
                m = ISSUE_URL.match(ref)
                repo, n = ("/".join(m.groups()[:3]), m[4]) if m else (repos[0] if repos else None, ref)
                if not n.isdigit() or not repo or repo.split("/")[0].lower() not in [r.split("/")[0].lower() for r in repos]:
                    return self.reply(404, {"error": "not an issue on this task's GitHub server"})
                try:
                    return self.reply(200, {"issue": issue(repo, n)})
                except (RuntimeError, ValueError) as e:
                    return self.reply(200, {"issue": None, "repo": repo, "number": int(n), "error": str(e)})
            if url.path in ("/api/file", "/api/raw"):
                real = upload_file(q.get("path", ""))  # your own uploads show in any chat, the orchestrator's too
                if not real:
                    t = task(q.get("task", ""))
                    if not t:
                        return self.reply(404, {"error": "no such task"})
                    real = task_file(t, q.get("path", ""))
                kind = IMAGES.get(real.suffix.lower())
                if url.path == "/api/raw":  # the image itself, for <img>
                    if not kind or real.stat().st_size > IMAGE_LIMIT:
                        return self.reply(400, {"error": "not an image this page shows"})
                    at = real.stat()
                    tag = f'"{at.st_mtime_ns:x}-{at.st_size:x}"'
                    same = self.headers.get("If-None-Match") == tag  # unchanged: not read again either
                    return self.reply(200, b"" if same else real.read_bytes(), kind, csp=self.RAW_CSP, tag=tag)
                if kind:
                    return self.reply(200, {"kind": "image", "path": str(real), "size": real.stat().st_size})
                data = real.read_bytes()[:TEXT_LIMIT]
                if b"\0" in data[:8000]:
                    return self.reply(200, {"kind": "binary", "path": str(real), "size": real.stat().st_size})
                return self.reply(200, {"kind": "text", "path": str(real), "text": data.decode(errors="replace"),
                                        "cut": real.stat().st_size > TEXT_LIMIT})
            if url.path == "/api/repoimg":  # an image in a pull request's text, from its private repo
                data, kind = repo_image(q.get("task", ""), q.get("url", ""))
                return self.reply(200, data, kind, csp=self.RAW_CSP)
            if url.path == "/api/model":  # what an agent runs, and what its tool offers now
                code, out, err = run(DROVR, "model", "--json", *model_who(q.get("task"), q.get("role")), timeout=30)
                return self.reply(200, json.loads(out)) if code == 0 else self.reply(400, {"error": err})
            if url.path == "/api/settings":
                code, out, err = run(DROVR, "set", "--json", timeout=15)
                return self.reply(200, json.loads(out)) if code == 0 else self.reply(400, {"error": err})
            self.reply(404, {"error": "no such page"})
        except (ValueError, RuntimeError) as e:
            self.reply(400, {"error": str(e)})

    def do_POST(self):
        if not self.allowed():
            return
        # A page on another site cannot set this header without the browser asking first, and nothing here says yes.
        if self.headers.get("X-Drovr") != "1":
            return self.reply(403, {"error": "missing X-Drovr header"})
        try:
            path = urlparse(self.path).path
            if path == "/api/upload":  # an image's bytes; the reply is where it was saved, for the message to name
                kind = self.headers.get("Content-Type", "").split(";")[0].strip()
                size = int(self.headers.get("Content-Length") or 0)
                if kind not in MAGIC or not 0 < size <= IMAGE_LIMIT:
                    return self.reply(400, {"error": "PNG, JPEG, GIF or WebP, up to 15 MB"})
                data = self.rfile.read(size)
                magic, ext = MAGIC[kind]
                if len(data) != size or not data.startswith(magic):
                    return self.reply(400, {"error": "that is not the image it says it is"})
                UPLOADS.mkdir(parents=True, exist_ok=True)
                UPLOADS.chmod(0o700)  # the server's umask keeps files private, but would leave the folder unenterable
                dest = UPLOADS / f"{time.strftime('%Y%m%d-%H%M%S')}-{os.urandom(3).hex()}{ext}"
                dest.write_bytes(data)
                return self.reply(200, {"path": str(dest)})
            body = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 200_000)) or b"{}")
            if path == "/api/term/alive":  # a page holding a terminal at its size is still there (see stream_live)
                sid = str(body.get("sid") or "")
                if sid in ALIVE:
                    ALIVE[sid] = time.time()
                return self.reply(200, {"ok": sid in ALIVE})
            if path == "/api/model":  # switch it, keeping its conversation; drovr checks the choice
                if not body.get("model"):
                    raise ValueError("pick a model")
                pick = [f"--to={body['model']}"] + ([f"--effort={body['effort']}"] if body.get("effort") else [])
                # Both tools switch in place, in the same terminal: messages held for it stay where they are.
                code, out, err = run(DROVR, "model", *pick, *model_who(body.get("task"), body.get("role")), timeout=120)
                return self.reply(200, {"ok": out.strip()}) if code == 0 else self.reply(400, {"error": err})
            if path == "/api/send":
                to = self.target(body.get("task"), body.get("to"))
                text = str(body.get("text") or "").strip()
                if not text:
                    return self.reply(400, {"error": "nothing to send"})
                if body.get("task") and to == ORCH:  # say which task, as the panel does
                    t = task(body["task"])
                    text = f"About task {t['id']} ({t['name']}): {text}"
                if body.get("hold") and terminals().get(to) == "working":
                    with held_lock:
                        held.setdefault(to, []).append({"text": text, "tried": False})
                    return self.reply(200, {"held": True})
                err, _ = send(to, text)
                return self.reply(200, {"ok": True}) if not err else self.reply(400, {"error": err})
            if path == "/api/wake":
                # A message to an agent that has ended (its task parked, say): it is brought back in its session, and
                # gets the message once it is up, as one written while it worked would. The task stays parked.
                t, role, text = task(str(body.get("task"))), str(body.get("role") or ""), str(body.get("text") or "").strip()
                if not t or not text or not any(a["role"] == role for a in t["agents"]):
                    return self.reply(400, {"error": "no such agent, or nothing to send"})
                with held_lock:  # asked again for one that was taken (the page lost the answer): it is on its way
                    if body.get("id") and str(body["id"]) in woke:
                        return self.reply(200, {"held": True})
                    if body.get("id"):
                        woke[str(body["id"])] = time.time()
                    for k in [k for k, at in woke.items() if at < time.time() - 86400]:
                        del woke[k]
                up = lambda t: next((a["terminal"] for a in (t or {}).get("agents", []) if a["role"] == role and not a.get("ended")), None)
                to, err = up(t), ""
                if not to:  # not if it is back already (a second message, or another page woke it)
                    _, _, err = run(DROVR, "resume", "--role", role, "--keep-parked", "--", t["id"], timeout=180)
                    to = up(task(t["id"]))
                if not to:
                    with held_lock:
                        woke.pop(str(body.get("id")), None)  # not taken: sending it again is a new try
                    return self.reply(400, {"error": err or f"its {role} did not come back"})
                with held_lock:
                    held.setdefault(to, []).append({"text": text, "tried": False})
                return self.reply(200, {"held": True})
            if path == "/api/held":  # send now, or drop
                to = self.target(body.get("task"), body.get("to"))
                with held_lock:
                    if isinstance(body.get("n"), int):  # one of them: send it now, drop it, or take it back to change
                        # The phone names it by its place in a list up to a poll old, and says what it was: if that
                        # place holds something else now (it was sent, others moved up), look for the text instead.
                        mine, n = held.get(to, []), body["n"]
                        if "text" in body and not (0 <= n < len(mine) and mine[n]["text"] == body["text"]):
                            n = next((i for i, m in enumerate(mine) if m["text"] == body["text"]), -1)
                        msgs = [mine.pop(n)] if 0 <= n < len(mine) else []
                        if not mine:
                            held.pop(to, None)
                    else:
                        msgs = held.pop(to, [])
                texts = [m["text"] for m in msgs]
                # Not sent: they are put back rather than lost, marked if they may have gone in (see send_held).
                err = send_held(to, msgs) if msgs and body.get("send") else None
                # What was taken, so the phone puts back into the box only a message that had not gone yet.
                return self.reply(200, {"ok": True, "taken": texts}) if not err else self.reply(400, {"error": err})
            if path == "/api/shells/new":
                return self.reply(200, {"terminal": new_shell(body.get("on"))})
            if path == "/api/keys":
                to = self.target(body.get("task"), body.get("to"))
                # One key, or a run of keys typed while the last request was out, pressed in order.
                keys = body["keys"] if isinstance(body.get("keys"), list) else [body.get("key")]
                if not 0 < len(keys) <= 64 or not all(a_key(k) for k in keys):
                    return self.reply(400, {"error": "not a key this page sends"})
                code, _, err = run("hc", "keys", to, *map(str, keys), timeout=15)
                return self.reply(200, {"ok": True}) if code == 0 else self.reply(400, {"error": err})
            if path == "/api/stop":  # its turn, as its own stop key would (Esc, for both tools); hc knows which
                to = self.target(body.get("task"), body.get("to"))
                # Only while it works: the button was drawn from a look a few seconds old, and Esc at an idle prompt
                # does other things (a second one opens Claude's rewind, or Codex's edit of the last message).
                if terminals().get(to) != "working":
                    return self.reply(409, {"error": "it has already stopped"})
                code, out, err = run("hc", "interrupt", "--json", to, timeout=20)
                try:
                    outcome = json.loads(out).get("outcome")
                except (ValueError, AttributeError):
                    outcome = None
                if code != 0:
                    return self.reply(400, {"error": err or "could not stop it"})
                # Claude takes Esc with a message queued as "send that now" and carries on; a second Stop ends it.
                if outcome == "still_working":
                    return self.reply(409, {"error": "still working: it took in a message you queued instead; stop again to end it"})
                return self.reply(200, {"ok": True})
            # ===== BEGIN SEND RECORDER (temporary, issue #200): goes with the block marked the same way in web/index.html =====
            # What the phone page saw around a Send that looked wrong (touch places and sizes, never text), kept in a
            # file here that stops growing at 2 MB.
            if path == "/api/taplog":
                log = STATE / "web-taps.log"
                if not log.exists() or log.stat().st_size < 2_000_000:
                    with log.open("a") as f:
                        f.write(json.dumps({"at": time.strftime("%Y-%m-%d %H:%M:%S"), **body})[:200_000] + "\n")
                return self.reply(200, {"ok": True})
            # ===== END SEND RECORDER (temporary, issue #200) =====
            if path == "/api/run":  # the terminal view: the whole line pasted at once, then Enter
                to = self.target(body.get("task"), body.get("to"))
                text = str(body.get("text") or "")
                if not text.strip() or len(text) > 20000:
                    return self.reply(400, {"error": "nothing to send, or too long"})
                # --force: here the person is driving the terminal on purpose, even if a dialog is up.
                code, _, err = run("hc", "send", "--force", to, "--", text, timeout=60)
                return self.reply(200, {"ok": True}) if code == 0 else self.reply(400, {"error": err})
            if path == "/api/act":
                verb, t = body.get("verb"), task(str(body.get("task")))
                if verb not in VERBS or not t:
                    return self.reply(400, {"error": "unknown action or task"})
                extra = []
                if verb == "allow":
                    if body.get("what") not in ("review", "merge"):
                        return self.reply(400, {"error": "allow review or merge"})
                    extra = [body["what"]] + (["--off"] if body.get("off") else [])
                if verb == "pin" and body.get("off"):
                    extra = ["--off"]
                if verb == "close" and body.get("check"):  # asked before the question, so the question says it
                    code, out, err = run(DROVR, "close", t["id"], "--check", timeout=120)
                    return self.reply(200, {"lost": out.split("\n") if out.strip() else []}) if code == 0 else self.reply(400, {"error": err})
                if verb == "close" and body.get("force"):
                    extra = ["--force"]
                if verb == "attach":  # from the page only taking one off: one of the task's own, by its URL
                    if not body.get("drop") or str(body.get("pr")) not in {p["url"] for p in t.get("prs") or []}:
                        return self.reply(400, {"error": "not one of this task's pull requests"})
                    extra = [str(body["pr"]), "--drop"]
                code, out, err = run(DROVR, verb, t["id"], *extra, timeout=120)
                return self.reply(200, {"ok": True}) if code == 0 else self.reply(400, {"error": err})
            if path in ("/api/merge", "/api/ready", "/api/update", "/api/automerge", "/api/approve"):
                # You acting on a pull request from your own page, the override only when you tick it.
                t = task(str(body.get("task")))
                known = next((p for p in (t or {}).get("prs") or [] if f"{p['url'].split('/')[4]}:{p['number']}" == str(body.get("n"))), None)
                if not known:
                    return self.reply(404, {"error": "not one of this task's pull requests"})
                url = known["url"]
                do = {"/api/merge": "merge", "/api/ready": "ready", "/api/update": "update", "/api/approve": "approve",
                      "/api/automerge": "auto" if body.get("on") else "auto-off"}[path]
                more = ["--oid", str(body.get("oid") or "")] if do in ("approve", "update") else ["--admin"] if do == "merge" and body.get("admin") else []
                code, out, err = run(DROVR, "pr", url, do, *more, timeout=240)
                pr_cache.pop(url, None)
                threading.Thread(target=run, args=(DROVR, "prs"), kwargs={"timeout": 300}, daemon=True).start()  # the list catches up
                return self.reply(200, {"ok": True}) if code == 0 else self.reply(400, {"error": err or out or "gh failed"})
            self.reply(404, {"error": "no such action"})
        except (ValueError, RuntimeError, TypeError) as e:
            self.reply(400, {"error": str(e)})

    def stream_live(self, tid, to, size, sid):
        """The terminal itself, as server-sent events, for the page's xterm.js: its size ("size" events, before the
        paint at that size and whenever it changes) and its output as it is drawn (base64, in order: a first paint of
        the whole screen, then what changes). Herdr's watch-only attach: this can never type into the terminal or
        resize it, and it is drawn at the terminal's own size, colors and all, so a full-screen program (a TUI) shows
        as it is. With a `size` (cols, rows), the one exception: it sizes the terminal to the phone while it lasts.
        It still never types. Ends after a while, or when the agent or the shell has gone; the page reconnects."""
        proc, started = None, False
        try:
            # Unbuffered: select() then sees every byte that has come, none held in Python's buffer.
            proc = subprocess.Popen(["hc", "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)
            core = CoreFrames(proc)
            info = core.call("terminal.get", {"terminal": to})
            if not isinstance(info.get("cols"), int) or not isinstance(info.get("rows"), int):
                raise CoreError("Herdr gave no size for it")
            # With history: the last lines that scrolled by come first, as the text view had them. With a size (the
            # phone's "phone size"), as a viewer that sizes the terminal: it takes that size, for every viewer, while
            # this stream lasts, and Herdr puts the size it had back once it ends, however it ends. Otherwise watch-only.
            cols, rows = size or (info["cols"], info["rows"])
            att = core.call("terminal.attach", {"terminal": to, "cols": cols, "rows": rows, "observe": size is None,
                                                "resize_notifications": True, "history": STREAM_LINES})
            channel = att["channel"]
            # A phone that stops reading without going away: the write gives up rather than holding this thread.
            self.connection.settimeout(60)
            started = True
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            # The size first: a resize frame comes before the first paint too, but a core that sends none still has one.
            # The size it is drawn at: its own, or the one asked for (a viewer that sizes the terminal is told of no resize).
            self.wfile.write(f"event: size\ndata: {json.dumps({'cols': cols, 'rows': rows})}\n\n".encode())
            self.wfile.flush()
            quiet, checked, end = time.time(), time.time(), time.time() + 1800
            shown = (cols, rows)
            if size:
                # Kept past this stream's end: the page's own reconnect comes back with the same id. Old ones go here.
                for k in [k for k, at in ALIVE.items() if time.time() - at > 300]:
                    ALIVE.pop(k, None)
                ALIVE[sid] = time.time()
            while time.time() < end:
                got = core.frames(1.0)
                if got is None:
                    break  # the connection to Herdr ended
                for ch, kind, payload in got:
                    if ch != channel:
                        continue
                    if kind == FRAME_DATA:
                        self.wfile.write(f"data: {base64.b64encode(payload).decode()}\n\n".encode())
                        core.credit(channel, len(payload))  # Herdr sends more only as it is credited
                    elif kind == FRAME_RESIZE and len(payload) >= 4:
                        cols, rows = struct.unpack("<HH", payload[:4])
                        self.wfile.write(f"event: size\ndata: {json.dumps({'cols': cols, 'rows': rows})}\n\n".encode())
                    elif kind == FRAME_CLOSE:
                        end = 0
                if got:
                    quiet = time.time()
                elif time.time() - quiet > 15:
                    self.wfile.write(b": still here\n\n")  # keeps proxies from closing a quiet stream
                    quiet = time.time()
                self.wfile.flush()
                if gone(self.connection):
                    break  # the page went away: noticed now, not at the next write
                if size:
                    # Holding the terminal's size: only while the page says it is still there (see /api/term/alive). A
                    # phone that vanished without closing (out of range, off the wifi) leaves a connection that looks
                    # open for many minutes, and the desktop would be held at the phone's size all that time.
                    if time.time() - ALIVE.get(sid, 0) > 45:
                        break
                    # And told of a size something else set: Herdr sends no resize to a viewer that sizes the terminal.
                    if time.time() - checked > 2:
                        now = core.call("terminal.get", {"terminal": to})
                        if (now.get("cols"), now.get("rows")) != shown and isinstance(now.get("cols"), int):
                            shown = (now["cols"], now["rows"])
                            self.wfile.write(f"event: size\ndata: {json.dumps({'cols': shown[0], 'rows': shown[1]})}\n\n".encode())
                            self.wfile.flush()
                if time.time() - checked > 5 or (size and time.time() - checked > 2):
                    checked = time.time()
                    try:
                        self.target(tid, to)  # raises ValueError once it is no longer one the page may see
                    except RuntimeError:
                        pass  # couldn't say just now: asked again next time, the stream kept
            self.wfile.write(b"event: end\ndata: {}\n\n")
            self.wfile.flush()
        except (CoreError, OSError) as e:
            # Before anything was sent (hc missing, Herdr refused): the page falls back to the text view for this
            # terminal. After, the stream just ends, and the page reconnects.
            if not started:
                try:
                    self.reply(502, {"error": str(e) or "Herdr's API could not be reached"})
                except OSError:
                    pass
        except (ValueError, RuntimeError):
            pass  # the terminal went away, or drovr couldn't say: the page reconnects and is told then
        finally:
            if proc:
                proc.kill()
                proc.wait()

    def stream_screen(self, tid, to):
        """The terminal as it changes, as server-sent events: only what changed, each as a patch (see screen_patch).
        Read here a few times a second rather than fetched whole by the page, which rewrote all its lines each time
        and made scrolling on a phone stutter. Ends after a while, or when the agent has gone; the page reconnects."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        old, quiet, checked, end = [], time.time(), time.time(), time.time() + 600
        try:
            while time.time() < end:
                code, out, _ = hc_read(to, "--lines", str(STREAM_LINES))
                if time.time() - checked > 5:
                    checked = time.time()
                    try:
                        self.target(tid, to)  # raises once it is no longer one of the task's running agents or a shell
                    except RuntimeError:
                        pass  # couldn't say just now (hc slow): asked again next time, the stream kept
                if code != 0:
                    break
                new = out.rstrip().split("\n")
                patch = screen_patch(old, new)
                if patch:
                    self.wfile.write(f"data: {json.dumps(patch)}\n\n".encode())
                    old, quiet = new, time.time()
                elif time.time() - quiet > 15:
                    self.wfile.write(b": still here\n\n")  # keeps proxies from closing a quiet stream
                    quiet = time.time()
                self.wfile.flush()
                time.sleep(0.35)
            self.wfile.write(b"event: end\ndata: {}\n\n")
            self.wfile.flush()
        except (ValueError, RuntimeError, OSError):
            pass  # the page went away, or the agent did, or drovr couldn't say: the page reconnects and is told then

    def target(self, tid, to):
        """Only the orchestrator, a running agent of the named task, or (task ":shells") a shell in a Shells space."""
        if to == ORCH:
            return ORCH
        if tid == ":shells":
            ok = is_shell(str(to))
            if ok is None:
                raise RuntimeError("couldn't check that shell just now")
            if not ok:
                raise ValueError("not one of the shells")
            return to
        t = task(str(tid)) if tid else None
        if not t or not any(a["terminal"] == to and not a.get("ended") for a in t["agents"]):
            raise ValueError("not one of this task's running agents")
        return to


STREAM_LINES = 400


# Herdr's API (hc connect), framed: each frame a 9-byte header (channel and length as little-endian 32-bit numbers, a
# kind byte between them) and its payload. Channel 0 carries JSON-RPC; an attach gets its own channel.
FRAME_DATA, FRAME_CREDIT, FRAME_CLOSE, FRAME_RESIZE = 0, 1, 2, 3
XTERM_VERSION = "6.0.0"
ALIVE = {}  # a sized live stream's id: when its page last said it is still there
VENDOR = {"xterm.js": "text/javascript; charset=utf-8", "xterm.css": "text/css; charset=utf-8", "addon-unicode11.js": "text/javascript; charset=utf-8",
          "mermaid.min.js": "text/javascript; charset=utf-8"}
MERMAID_VERSION = "11.17.2"  # web/vendor/mermaid.min.js's: the page's link carries it, so a phone fetches a new one


def gone(conn):
    """Whether the other end of a connection has closed it (a read would give nothing)."""
    try:
        ready, _, _ = select.select([conn], [], [], 0)
        return bool(ready) and conn.recv(1, socket.MSG_PEEK) == b""
    except (OSError, ValueError):
        return True


class CoreError(Exception):
    pass


class CoreFrames:
    """One `hc connect`, switched to frames, for one terminal's attach. Only what stream_live needs."""

    def __init__(self, proc):
        self.proc, self.buf, self.next = proc, b"", 1
        self.early = []  # the attach's frames that came while a call was waiting for its answer
        hello = self.send_plain({"jsonrpc": "2.0", "id": 0, "method": "hello", "params": {"generation": 1, "framed": True}})
        if not (hello.get("result") or {}).get("framed"):
            raise CoreError((hello.get("error") or {}).get("message") or "Herdr's API did not switch to frames")

    def send_plain(self, msg):
        self.proc.stdin.write(json.dumps(msg).encode() + b"\n")
        self.proc.stdin.flush()
        ready, _, _ = select.select([self.proc.stdout], [], [], 10)
        line = self.proc.stdout.readline() if ready else b""
        if not line:
            raise CoreError("Herdr's API did not answer")
        return json.loads(line)

    def write(self, ch, kind, payload):
        self.proc.stdin.write(struct.pack("<IBI", ch, kind, len(payload)) + payload)
        self.proc.stdin.flush()

    def credit(self, ch, n):
        self.write(ch, FRAME_CREDIT, struct.pack("<I", n))

    def call(self, method, params):
        i = self.next = self.next + 1
        self.write(0, FRAME_DATA, json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params}).encode())
        end = time.time() + 15
        while time.time() < end:
            got = self.read(max(0.1, end - time.time()))
            if got is None:
                break
            for k, (ch, kind, payload) in enumerate(got):
                if ch == 0:
                    msg = json.loads(payload)
                    if msg.get("id") == i:
                        self.early += [f for f in got[k + 1:] if f[0] != 0]  # its first paint can come in the same read
                        if msg.get("error"):
                            raise CoreError(msg["error"].get("message") or "Herdr refused")
                        return msg["result"]
                else:
                    self.early.append((ch, kind, payload))
        raise CoreError(f"Herdr's {method} did not answer")

    def frames(self, timeout):
        """The frames that came within `timeout` seconds (none, if none did), or None once the connection has ended."""
        if self.early:
            early, self.early = self.early, []
            return early
        return self.read(timeout)

    def read(self, timeout):
        ready, _, _ = select.select([self.proc.stdout], [], [], timeout)
        if not ready:
            return []
        chunk = os.read(self.proc.stdout.fileno(), 1 << 16)
        if not chunk:
            return None
        self.buf += chunk
        out = []
        while len(self.buf) >= 9:
            ch, kind, n = struct.unpack("<IBI", self.buf[:9])
            if n > 16 << 20:
                raise CoreError("an oversized frame from Herdr")
            if len(self.buf) < 9 + n:
                break
            out.append((ch, kind, self.buf[9:9 + n]))
            self.buf = self.buf[9 + n:]
        return out


def screen_patch(old, new):
    """How to turn the lines last sent into these: drop the first `drop`, keep the next `keep`, add `add`. Exact
    whatever `drop` is; finding where the new first line sits in the old (output scrolled the rest up) only keeps
    the patch small. None when nothing changed."""
    if old == new:
        return None
    def kept(s):
        n = 0
        while n < min(len(old) - s, len(new)) and old[s + n] == new[n]:
            n += 1
        return n
    # The shift that keeps the most lines; only where the new first line is, so it stays cheap.
    drop, keep = len(old), 0
    for s in (i for i, line in enumerate(old) if new and line == new[0]):
        n = kept(s)
        if n > keep:
            drop, keep = s, n
    return {"drop": drop, "keep": keep, "add": new[keep:]}





def model_who(tid, role):
    """drovr model's agent arguments: the orchestrator, or a task's role. After --, so a name is never an option."""
    if role == "orchestrator" or tid == "orchestrator":
        return ["--orchestrator"]
    if not tid or not role:
        raise ValueError("name a task and role")
    return ["--", str(tid), str(role)]


def main():
    who = owner()
    if not who:
        sys.exit("drovr web: cannot tell whose Tailscale account this is; set DROVR_WEB_OWNER")
    SOCKET.parent.mkdir(parents=True, exist_ok=True)
    SOCKET.unlink(missing_ok=True)
    # The socket is yours alone; Tailscale reaches it as root. Only for the bind: everything the page starts later
    # (drovr, git, gh, hc) must not inherit a umask that makes its new folders unenterable.
    old = os.umask(0o177)
    try:
        srv = ThreadingUnixStreamServer(str(SOCKET), Handler)
    finally:
        os.umask(old)
    srv.owner = who
    threading.Thread(target=release_held, daemon=True).start()
    print(f"drovr web on {SOCKET}, for {who} only", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
