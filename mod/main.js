// drovr's task list: tasks by repo, each with one short ask and its pull requests. What
// needs you is on top and marked; parked tasks are folded at the bottom. Click a task to
// open it: its tab shows its chat, and the row unfolds its summary. Each chat is a pane filling its tab, with one box
// to write and a chat | terminal switch.
// The orchestrator shows only when you click it, in a window of its own over everything, named with its machine.
// The data is `drovr ls --json`, asked of this computer and every connected machine.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, TextView, ScrollHandle, Popover } from "gpui-base";
import { exec, spaces, machines, focused, run as herdrRun, theme, window, checking, props, panes as herdrPanes, terminals as herdrTerminals, shared, setShared, settings, layout, openOverlay, closeOverlay, home, appHome, notify } from "herdr";

// Herdr's panes and terminals, asked at most ten times a second for all of drovr's views here together: each answer
// lists every one there is, made on the thread that takes the keys, and the chats' and the task list's timers and
// drawing ask many times a second. Asked afresh after a command, which may change them, and once for each drawing: Herdr
// draws a view again when they change, and an older answer would show the old state.
let asked = {};
const recent = (name, ask) => () => {
  const now = Date.now(), was = asked[name];
  return was && now >= was.at && now - was.at <= 100 ? was.is : (asked[name] = { at: now, is: ask() }).is;
};
const panes = recent("panes", herdrPanes), terminals = recent("terminals", herdrTerminals);
const run = (...args) => { try { return herdrRun(...args); } finally { asked = {}; } };

// The tab on screen (null if Herdr doesn't say), asked at most ten times a second for all the chat panes together:
// each has its own timers, and Herdr answers on the thread that takes the keys.
let tabSeen = null, tabAt = 0;
const tabOnScreen = () => {
  const now = Date.now();
  if (now - tabAt > 100 || now < tabAt) { tabAt = now; tabSeen = focused()?.tab ?? null; }
  return tabSeen;
};
const tabHidden = (tab) => !!tab && !!tabOnScreen() && tabOnScreen() !== tab;

const SETTLE = 400; // ms a chat message is drawn before its measured height is trusted (see heightsNow)
const PICTURES = new Map(); // by file name under drovr-pictures: "asked", "here" or "none" (see pictures); for as long as the app runs
const DOING = { resume: "Resuming…", continue: "Continuing…", park: "parking…", close: "closing…" }; // a button under way
const EVERY = 4000; // ms between looks; reading the records costs no model call
// The first sentence: what a glance shows. The whole ask is on hover and in `drovr show`.
const brief = (text) => (text ?? "").match(/^(.+?[.?!])(\s|$)/s)?.[1] ?? (text ?? "");
const ORDER = { error: 0, you: 1, waiting: 2, "": 3 };
// ● needs you · ? an agent is asking (approval or question) · spinner: an agent is working
// ○ a step waiting for the orchestrator · ! status failed · z parked · ✓ finished
const MARK = { error: "!", you: "●", waiting: "○", parked: "z", "": "·" };
// The same spinner as the bar under the chat (./header), so a working agent looks the same everywhere. Turned by Herdr
// itself (.spin), never by a timer: every redraw of a mod redraws the whole window, on the thread that also takes the
// keys, so a timer turning it twice a second slowed typing everywhere while any agent worked.
const spinner = (size) => svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(theme().working).spin(900);
const working = (t) => /( working| finished)$/.test(t.doing ?? ""); // finished: a turn ended and the status is being read
// Only a working agent spins; one that has just finished waits a few seconds for its summary, and spinning on through
// that looked as if it was still at work.
const spinning = (t) => (t.doing ?? "").endsWith(" working");
// The orchestrators, one per machine, with what each is doing as Herdr sees it (working, blocked, idle, done).
const orchestrators = () => terminals().filter((x) => x.name === "drovr-orchestrator").map((x) => {
  const addr = String(x.address ?? ""), on = addr.includes("/") ? addr.split("/")[0] : null, state = x.status ?? x.state ?? null;
  return { on, state: state === "working" && ORCH_SHELLS[on ?? ""] ? "idle" : state };
}).sort((a, b) => (a.on ?? "").localeCompare(b.on ?? ""));
// A Claude agent goes on saying "working" after the turn that started a background shell has ended, for as long as the
// shell is alive (a preview server, say), with "1 shell still running" as the message. It is waiting at its prompt.
// Herdr's list leaves the message out, so hc is asked, when the list says working (settled() in bin/drovr).
const SHELLS_ONLY = /^\d+ shells? still running$/;
async function shellsOnly(on, to) {
  try {
    const r = await exec("hc", ["get", "--json", to], { on, timeout: 5000 });
    const st = r.code === 0 ? JSON.parse(r.stdout)?.status : null;
    return st?.state === "working" && st?.app === "claude-code" && SHELLS_ONLY.test(st?.msg ?? "");
  } catch {
    return false;
  }
}
const ORCH_SHELLS = {}; // machine -> its orchestrator reads working only because of shellsOnly; kept by releaseOrchHeld
const blocked = (t) => (t.doing ?? "").endsWith(" blocked");
// Where a task stands, for sorting by status, as drovr ls gives it: "you" (it needs you), "merge" (all that's left is
// your merge, which is quicker than the questions and tests that need you), "busy" (under way) or "done".
const stage = (t) => t.stage;

// Seen: when you last looked at a task's chat, kept across reloads. A task with news since is drawn bold.
const latest = (t) => Math.max(0, ...Object.values(t.status?.upto ?? {}).map((x) => Date.parse(x) || 0));
const seenKey = (on, id) => `${on ?? ""}:${id}`;
function markSeen(on, id) {
  const all = shared("drovr-seen") ?? {};
  all[seenKey(on, id)] = Date.now();
  setShared("drovr-seen", all);
}
const OPEN = (p) => p.state === "open" || p.state === "draft";
const opener = () => (window()?.platform === "macos" ? "open" : "xdg-open");
// A tab's chat pane, made the first time it is wanted: beside its first terminal, named so it can be told
// from a pane someone opened this mod in. Returns the pane, or null when the tab has no terminal to sit by.
const CHAT = "chat";
function chatPane(tab, view) {
  const find = () => panes().find((p) => p.tab === tab && p.mod === "drovr");
  chatPane.why = null;
  let me = find();
  if (!me) {
    const by = panes().find((p) => p.tab === tab && p.terminal);
    if (!by) return null;
    try { run("pane.split", { pane: by.pane, direction: "right", mod: "drovr", props: { view: { ...view, tab } } }); }
    catch (e) { chatPane.why = String(e?.message ?? e); return null; }
    // The new pane may not be listed yet: split returns nothing, and the pane appears a moment later. Then the
    // pane, once it starts, fills its tab itself (see drovr-fill).
    me = find();
    if (!me) return { pending: true };
    try { run("pane.rename", { pane: me.pane, name: CHAT }); } catch {}
  }
  return me;
}

// The chat pane fills its tab, over the agents' terminals behind it: show only this pane of its tab, un-zooming
// whichever other pane filled it.
// Null, or which step went wrong and why.
function fill(tab, pane) {
  setShared(`drovr-toggled:${tab}`, Date.now());
  const step = (what, name, args) => { try { run(name, args); return null; } catch (e) { return `${what}: ${e?.message ?? e}`; } };
  for (const p of panes()) if (p.tab === tab && p.zoomed && p.pane !== pane) {
    const bad = step("un-zoom the other pane", "pane.zoom", { pane: p.pane });
    if (bad) return bad;
  }
  if (!panes().find((p) => p.pane === pane)?.zoomed) {
    const bad = step("zoom", "pane.zoom", { pane });
    if (bad) return bad;
  }
  return step("focus", "pane.focus", { pane });
}

// Whether the shown layout draws drovr's pane header (./header): the bar under the panes, with Chat | Terminal.
function headerSwitch() {
  const walk = (n) => !n || n.hidden ? false : n.content?.pane?.header?.content?.mod === "drovr-pane" || (n.children ?? []).some(walk);
  try { return walk(layout()); } catch { return false; }
}

// The Terminal view's place in the layout (see ./install): a block above the tab's own block. A mod can't hold a real
// terminal, so Terminal shows that block, with the picked agent's terminal in it, and the tab's block under it is
// only as tall as the chat's box.
const TERM_BLOCK = "drovr-term", TAB_BLOCK = "main";
function layoutNode(id, tree) {
  const walk = (n) => (!n ? null : n.id === id ? n : (n.children ?? []).reduce((hit, k) => hit ?? walk(k), null));
  try { return walk(tree ?? layout()); } catch { return null; }
}
// px and a terminal: that terminal over the tab's block, which is px tall. Neither: no terminal, and the tab's block
// has the whole height. Asked of Herdr only when the layout isn't that way already.
// The block names its terminal (written into the layout when another is to show) rather than being Herdr's block for
// "the focused agent": that one, on screen while you go to another tab, brings you back to its agent's own pane.
function layTerminal(px, terminal) {
  const term = layoutNode(TERM_BLOCK), tab = layoutNode(TAB_BLOCK);
  if (!term || !tab) return;
  try {
    if (px == null) { if (!term.hidden) { run("layout.hide", { id: TERM_BLOCK }); run("layout.resize", { id: TAB_BLOCK, weight: 1 }); } return; }
    if (term.content?.terminal !== terminal) { const all = layout(); layoutNode(TERM_BLOCK, all).content = { terminal }; run("layout.set", { layout: all }); }
    if (tab.size?.px !== px) run("layout.resize", { id: TAB_BLOCK, px });
    if (term.hidden) run("layout.show", { id: TERM_BLOCK });
  } catch {}
}

// Show a tab and its chat filling it. True, or what went wrong.
function openChat(space, tab, view) {
  try {
    run("space.select", { id: space });
    run("tab.select", { id: tab });
  } catch (e) { return `can't show its tab: ${e?.message ?? e}`; }
  const me = chatPane(tab, view);
  if (!me) return `can't add its chat beside the terminal: ${chatPane.why ?? "no terminal in its tab"}`;
  if (me.pending) setShared(`drovr-fill:${tab}`, Date.now());
  else fill(tab, me.pane);
  setShared(`drovr-focus:${tab}`, Date.now()); // the chat puts the cursor in its box, so you can type at once
  return true;
}

// The page shown when no task is open: a tab of its own holding nothing but a blank drovr pane, so no task's chat
// looks picked. Made in a space of this computer the first time it's wanted, then found again by its name.
const HOME = "drovr";
function showHome() {
  const all = spaces();
  for (const s of all) for (const x of s.tabs) {
    // Never the orchestrator's tab (id drovr, on any machine), which may hold an old chat of its own; and only
    // drovr's panes in it.
    const its = panes().filter((p) => p.tab === x.id);
    if (x.named && x.name === HOME && x.id.split("/").pop() !== "drovr" && its.length && its.every((p) => p.mod === "drovr" && !p.terminal)) {
      try { run("space.select", { id: s.id }); run("tab.select", { id: x.id }); } catch {}
      return;
    }
  }
  // Here rather than in another machine's space: a tab made there would show on that machine's screen too. With no
  // space of this computer's (a window onto others only), no blank page: the task just folds.
  const space = all.find((s) => !s.machine);
  if (space) try { run("tab.new", { name: HOME, space: space.id, mod: "drovr", props: { home: true } }); } catch {}
}

// A plain shell, no task's or project's: a tab in its machine's "Shells" space, made the first time, so a VPN
// shell, say, never sits in a task's space and leaves someone wondering whose it is. Each starts in that machine's
// home folder: a new tab would otherwise start in the focused terminal's folder, a task's worktree as often as not.
const SHELLS = "Shells";
// Named with its machine ("Shells · desk"), this computer's too: every machine's space is otherwise just "Shells", and
// inside one nothing says whose terminal it is. Plain "Shells" only until this computer's name is known.
const shellsName = (on) => (on || LOCAL.name ? `${SHELLS} · ${on || LOCAL.name}` : SHELLS);
const isShellsName = (n) => n === SHELLS || n?.startsWith(`${SHELLS} · `);

// The guidance sections the person writes (drovr guidance --section), each next to the settings it goes with: what it's
// for, in a line, and an example. drovr writes the rest (when the person comes in, from the switches; how work is done).
const GUIDE = {
  involve: { hint: "Read after the rules above. Anything else that must come to you.", example: "e.g. Ask me before changing a database schema." },
  models: { hint: "When to use another model or thinking level than the ones set above.", example: "e.g. Use the strongest model for architecture, or after two failed tries." },
  prefs: { hint: "Anything else about how you like work done.", example: "e.g. Repos live under ~/dev. Builds run on the desktop." },
};
// Named so, not one called after where its first terminal is (a folder ~/Shells, say). `on`: null for this computer.
const shellsOf = (on) => spaces().find((s) => (s.machine ?? null) === (on ?? null) && s.named && isShellsName(s.name));
// Other machines' home folders, asked of each once (exec starts there); a failed ask is tried again after a minute,
// not at every redraw.
const HOMES = {};
function askHome(on) {
  const h = HOMES[on];
  if (h?.dir) return Promise.resolve(h.dir);
  if (h?.asking) return h.asking;
  if (h && Date.now() < h.retry) return Promise.resolve(null);
  const asking = exec("pwd", [], { on, timeout: 10000 }).then((r) => r.code === 0 ? r.stdout.trim() || null : null, () => null)
    .then((dir) => { HOMES[on] = dir ? { dir } : { retry: Date.now() + 60000 }; return dir; });
  HOMES[on] = { asking };
  return asking;
}
// Async for another machine whose home isn't known yet: a tab made without a folder would start in the focused
// terminal's, a task's worktree as often as not, and maybe not even a folder on that machine.
async function newShell(on) {
  const folder = on ? HOMES[on]?.dir ?? await askHome(on) : home();
  if (!folder) throw new Error(`couldn't find the home folder on ${on}`);
  const space = shellsOf(on); // asked after the wait, so a space made meanwhile is used
  if (space) run("tab.new", { space: space.id, folder });
  else run("space.new", { name: shellsName(on), machine: on ?? "", folder });
}
// To the shells already open there; with none yet, the first one.
function goShells(on) {
  const space = shellsOf(on);
  if (space?.tabs?.length) { run("space.select", { id: space.id }); return Promise.resolve(); }
  return newShell(on);
}

// This computer's name, for the orchestrator's window: asked once, by the task list.
const LOCAL = { name: null };

// A machine's orchestrator terminal (null: this computer's), as Herdr lists it.
const orchOf = (on) => terminals().find((x) => x.name === "drovr-orchestrator"
  && (on ? String(x.address ?? "").startsWith(`${on}/`) : !String(x.address ?? "").includes("/")));

// The orchestrator in a dialog over everything, not a tab like a task's: a title bar naming it and its machine, with
// the Chat | Terminal switch, above its chat or its terminal. A dialog dims the window behind it, so it plainly sits
// in front, and a click outside it closes it. Only one at a time: opening one (another machine's, or the other
// mode of this one) closes the one open before. Its id is kept in shared state, since the task list and every chat
// pane open these. Null, or what went wrong.
function popOrchestrator(on, mode = "chat") {
  const t = orchOf(on);
  if (!t) return `no orchestrator is running${on ? ` on ${on}` : ""}`;
  const machine = on ?? LOCAL.name ?? "this computer";
  const bar = { type: "block", size: { px: 34 }, content: { mod: "drovr", props: { orchBar: { on, mode, machine } } } };
  const body = mode === "terminal" ? { type: "block", content: { terminal: String(t.address) } }
    : { type: "block", content: { mod: "drovr", props: { view: { kind: "orchestrator", id: "orchestrator", on, name: "Orchestrator", popout: true } } } };
  try {
    const before = shared("drovr-orch-dialog");
    if (before) try { closeOverlay(before); } catch {} // already closed (a click outside it): nothing to do
    setShared("drovr-orch-dialog", openOverlay({ kind: "dialog", width: 0.6, height: 0.75, layout: { type: "column", children: [bar, body] } }));
  } catch (e) { return `can't open the orchestrator's window: ${e?.message ?? e}`; }
  return null;
}

// Messages held for an orchestrator whose window may be closed: kept by machine, sent by the task list once it's idle.
const orchHeld = (on) => `drovr-held:orch:${on ?? ""}`;
// A held message being sent now carries when that began, so no other look or pane sends it too. The note lapses by
// itself, after longer than a send can take (it gives up at 40 s), so one whose pane went away mid-send is not
// left waiting for good.
const trying = (h) => h.trying > Date.now() - 90000;
const sameHeld = (a, b) => a.to === b.to && a.text === b.text && !a.failed === !b.failed;

// Send what waits under `key` for one terminal, as one message. `send` answers true (it went), null (refused, nothing
// typed: it waits on, and is tried again at the next look) or false (it may have gone in before the send failed:
// marked, and not sent again unasked). The messages stay in the list while they are tried, so their cards stay on
// screen with × and the rest working: taken out and put back, a card came and went at every try, and the end of
// the chat with it. Call it when the send can begin at once: what goes is what waits then, and the note is no older
// than the send.
async function sendHeld(key, to, send) {
  const due = (h) => h.to === to && !h.failed && !trying(h), list = shared(key) ?? [], at = Date.now();
  if (!list.some(due)) return;
  const text = list.filter(due).map((h) => h.text).join("\n\n");
  setShared(key, list.map((h) => (due(h) ? { ...h, trying: at } : h)));
  const ok = await send(text);
  // Only those still there: one dropped, or taken back into the box, while it was tried stays gone.
  const mine = (h) => h.to === to && h.trying === at, now = shared(key) ?? [];
  setShared(key, ok ? now.filter((h) => !mine(h)) : now.map((h) => (mine(h) ? { to: h.to, text: h.text, failed: ok === false } : h)));
}

// Type a message into an agent's terminal and press Enter, through drovr on its machine: it decides whether the
// terminal can take one now (a question or Claude's model picker on its screen), for the phone page too. Throws what
// went wrong, with typed: false when drovr refused it (exit 2), so nothing went in; any other failure may have come
// after the text did.
async function deliverText(on, to, text) {
  const r = await exec("drovr", ["type", to, "--", text], { on, timeout: 40000 });
  if (r.code !== 0) throw Object.assign(new Error(r.stderr.trim().replace(/^drovr: /, "") || "hc send failed"), { typed: r.code !== 2 });
}

// Show a tab with one agent's terminal filling it: the live view, the chat pane's bar still under it (./header).
function openTerminal(space, tab, address) {
  const pane = panes().find((p) => p.tab === tab && p.terminal === address);
  if (!pane) return false;
  try {
    run("space.select", { id: space });
    run("tab.select", { id: tab });
  } catch { return false; }
  fill(tab, pane.pane);
  return true;
}

// Where a task's agents show: the space and tab drovr made for it, or for an adopted session (started
// wherever you started it, in a tab drovr never made) the tab its agent's terminal is in. Null if neither is open.
function place(t) {
  const pre = t.on ? `${t.on}/` : "";
  const all = spaces();
  const space = all.find((s) => s.id === pre + t.space);
  if (space?.tabs.some((x) => x.id === pre + t.tab)) return { space: space.id, tab: pre + t.tab };
  const mine = new Set((t.agents ?? []).filter((a) => !a.ended).map((a) => pre + a.terminal));
  const pane = panes().find((p) => mine.has(p.terminal));
  const home = pane && all.find((s) => s.tabs.some((x) => x.id === pane.tab));
  return home ? { space: home.id, tab: pane.tab } : null;
}

// Web links only: agent text could otherwise hide a local file or another scheme behind a link.
// Through Herdr when there's a context: it asks the desktop properly, so the browser comes to the front. A browser
// started by xdg-open as a program of its own is kept behind the window you are in (GNOME's focus guard).
const openUrl = (url, cx) => /^https?:\/\//i.test(url) && (cx?.open_url ? cx.open_url(url) : exec(opener(), [url]).catch(() => {}));
const withCtrl = (e) => !!(e?.modifiers?.control || e?.modifiers?.platform); // Cmd on a Mac
// A pull request's link opens drovr's own view of it (see popPR), fetched on `on`, the machine whose gh knows that
// server; anything else, and a pull request that can't be shown, the browser.
const PR_LINK = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/\d+\/?$/i;
// An issue's link the same way: shown in the same view (renderIssue), as the phone page does.
const ISSUE_LINK = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/issues\/\d+\/?$/i;
const SHOWN_LINK = (url) => PR_LINK.test(url) || ISSUE_LINK.test(url);
const openLink = (url, cx, on = null, prs = []) => (SHOWN_LINK(url) && !popPR(url.replace(/\/$/, ""), on, prs) ? true : openUrl(url, cx));

// A pull request beside its task's chat: the chat pane (a view of its own) takes it from shared state, as it takes a
// pick of agent. Then the task's chat is opened, which also makes that pane if it isn't there yet.
const askPR = (t, url) => setShared(`drovr-showpr:${t.on ?? ""}:${t.id}`, { url: url.replace(/\/$/, ""), at: Date.now() });

// A pull request in a dialog over everything, drawn as the phone page draws it: title and state, description, checks,
// review and conflicts, files, and the diff. One at a time, like the orchestrator's window. Null, or what went wrong.
// link.js opens the same window for a Ctrl-click in a terminal: a change here goes there too.
function popPR(url, on, prs = []) {
  try {
    const before = shared("drovr-pr-dialog");
    if (before) try { closeOverlay(before); } catch {} // already closed (a click outside it)
    setShared("drovr-pr-dialog", openOverlay({ kind: "dialog", width: 0.7, height: 0.85,
      layout: { type: "column", children: [{ type: "block", content: { mod: "drovr", props: { prView: { url, on, prs } } } }] } }));
  } catch (e) { return `can't open it: ${e?.message ?? e}`; }
  return null;
}
// A pull request's repo on its own host (github.com, or a company's GitHub), for gh api.
const prRepo = (url) => { const u = new URL(url), [, owner, repo] = u.pathname.split("/"); return { host: u.host, path: `repos/${owner}/${repo}` }; };
// drovr's own pull request command, on the machine that named it: the pull request as JSON, or (with an action) what
// this person does to it. The phone page asks the same command, so the two cannot differ.
const drovrPR = async (url, on, more = [], timeout = 120000) => {
  const r = await exec("drovr", ["pr", url, ...more], { on, timeout });
  if (r.code !== 0) throw new Error(r.stderr.trim().replace(/^drovr: /, "").split("\n")[0] || "drovr pr failed");
  return r.stdout;
};
// A PR's diff (its lines) as rows to draw: a header per file with its counts, its hunks, and each line with its old and
// new line numbers, as the phone page numbers them. A cut diff ends with a note.
// The lines a diff leaves out, before each hunk and after a file's last one, as rows that show them (kind "gap"):
// new-side lines from to to (null: to the file's end, not known until it is fetched), the old side's number being the
// new one plus delta. Not for a deleted file (the pull request no longer has it), nor after a new file's end or the
// last file of a cut diff (its counts stopped partway).
function diffRows(lines, cut) {
  const rows = [];
  let file = null, o = 0, n = 0, tail = 0;
  // A hunk shows 3 unchanged lines after its last change unless the file ends first: with fewer, or git's "\ No
  // newline" note, it already reaches the end. A link or submodule (mode 120000 or 160000) isn't text to read on.
  const end = (last) => {
    if (file?.hunks && file.status !== "added" && file.status !== "deleted" && !file.link && tail >= 3 && !(cut && last))
      rows.push({ kind: "gap", from: n, to: null, delta: o - n });
  };
  for (const l of lines) {
    if (l.startsWith("diff --git ")) {
      end(false);
      // Git quotes a path with unusual characters ("b/docs/caf\303\251.md"); the files list (from GitHub) has it plain.
      const b = l.match(/ "?b\/(.*?)"?$/)?.[1] ?? "file";
      const path = /\\[0-7]{3}/.test(b) ? new TextDecoder().decode(Uint8Array.from(b.replace(/\\([0-7]{3})|./gs, (m, oct) => String.fromCharCode(oct ? parseInt(oct, 8) : m.charCodeAt(0))), (ch) => ch.charCodeAt(0) & 255)) : b.replace(/\\(["\\])/g, "$1");
      file = { kind: "file", path, add: 0, del: 0, hunks: false }; rows.push(file); continue;
    }
    if (!file) continue;
    const h = l.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (h) {
      const from = file.hunks ? n : 1;
      if (file.status !== "deleted" && +h[2] > from) rows.push({ kind: "gap", from, to: +h[2] - 1, delta: +h[1] - +h[2] });
      o = +h[1]; n = +h[2]; tail = 0; file.hunks = true; rows.push({ kind: "@", text: l }); continue;
    }
    // The file's own header lines come before its first hunk; inside one, "---" is a removed "--" line.
    if (!file.hunks) {
      if (/^Binary files /.test(l)) rows.push({ kind: "note", text: "Binary file" });
      else if (l.startsWith("new file mode")) file.status = "added";
      else if (l.startsWith("deleted file mode")) file.status = "deleted";
      else if (l.startsWith("rename from ")) { file.status = "renamed"; file.from = l.slice(12); }
      else if (/^(index \S+|new mode) 1[26]0000$/.test(l)) file.link = true;
      continue;
    }
    if (l.startsWith("\\")) { rows.push({ kind: "note", text: l }); tail = 0; continue; }
    if (l === "") continue; // a diff's own lines all start with a mark: this is the end
    const kind = l[0] === "+" ? "+" : l[0] === "-" ? "-" : " ";
    rows.push({ kind, o: kind === "+" ? "" : o, n: kind === "-" ? "" : n, text: l.slice(1).replace(/\t/g, "    ") });
    tail = kind === " " ? tail + 1 : 0;
    if (kind !== "+") o++;
    if (kind !== "-") n++;
    if (kind === "+") file.add++;
    if (kind === "-") file.del++;
  }
  end(true);
  markWords(rows);
  return rows;
}
// GitHub's word highlight: where a run of removed lines is followed by as many added ones, each pair's differing
// middle (after the common start and end) is marked, so a one-word change shows as that word.
function markWords(rows) {
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind !== "-") { i++; continue; }
    let j = i; while (rows[j]?.kind === "-") j++;
    let k = j; while (rows[k]?.kind === "+") k++;
    if (k - j === j - i && j - i <= 20) for (let x = 0; x < j - i; x++) {
      const a = rows[i + x], b = rows[j + x], at = a.text, bt = b.text;
      let p = 0; while (p < at.length && p < bt.length && at[p] === bt[p]) p++;
      let q = 0; while (q < at.length - p && q < bt.length - p && at[at.length - 1 - q] === bt[bt.length - 1 - q]) q++;
      // Only a part of the line: a line changed through and through is left as it is.
      if (p + q > 0 && (at.length - p - q) + (bt.length - p - q) > 0) { a.mark = [p, at.length - q]; b.mark = [p, bt.length - q]; }
    }
    i = k > j ? k : j;
  }
}
// The same rows side by side, as GitHub's split view: an unchanged line on both sides; a run of removed lines beside the
// run of added lines after it, paired in order, the longer run's extra lines beside nothing; a hunk's header or a note
// across both. A note inside a run ("\ No newline at end of file", after a changed last line) doesn't split the pair:
// it goes after it.
function splitRows(rows) {
  const out = [];
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind === "-" || rows[i].kind === "+") {
      const dels = [], adds = [], notes = [];
      const take = (k, into) => { for (; rows[i]?.kind === k || (rows[i]?.kind === "note" && rows[i + 1]?.kind === k); i++) (rows[i].kind === "note" ? notes : into).push(rows[i]); };
      take("-", dels);
      if (rows[i]?.kind === "note" && rows[i + 1]?.kind === "+") notes.push(rows[i++]);
      take("+", adds);
      if (rows[i]?.kind === "note" && (dels.length || adds.length)) notes.push(rows[i++]); // after the run's last line
      for (let x = 0; x < Math.max(dels.length, adds.length); x++) out.push({ kind: "pair", l: dels[x] ?? null, r: adds[x] ?? null });
      out.push(...notes);
      continue;
    }
    out.push(rows[i].kind === " " ? { kind: "pair", l: rows[i], r: rows[i] } : rows[i]);
    i++;
  }
  return out;
}
const GAP = 20; // lines a ↑ or ↓ shows around a change
const ALL = 400; // the longest run of them shown at once
// A file in the pull request view: the space above its card, and the height of its header.
const FILE_GAP = 16, FILE_HEAD = 40;
const NEAR = 40, SCREEN = 2400; // a diff's rows are drawn NEAR at a time, for a view up to SCREEN tall (see rowsNear)
const PR_STEP = 400; // a file's lines drawn at a time: a huge one (a lockfile) opened whole would stall the view
// A check's result as the phone page reads it: ok, bad, or still waiting.
const checkResult = (k) => k.__typename === "StatusContext" ? (k.state === "SUCCESS" ? "ok" : k.state === "FAILURE" || k.state === "ERROR" ? "bad" : "wait")
  : k.status !== "COMPLETED" ? "wait" : ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(k.conclusion) ? "ok" : "bad";

// "#599" -> its link, for numbers only one of the task's pull requests has: a task with pull requests in several
// repos can have two #30s, and a bare number can't say which.
function prUrls(prs) {
  const n = {};
  for (const p of prs) n[p.number] = (n[p.number] ?? 0) + 1;
  return Object.fromEntries(prs.filter((p) => n[p.number] === 1).map((p) => [String(p.number), p.url]));
}

// The task's pull request that "#599" or "repo#599" names: the only one with that number (in that repo). Null when there
// is none, or no telling which.
function namedPR(prs, repo, n) {
  const ps = (prs ?? []).filter((p) => p.number === Number(n) && (!repo || repo === p.url.split("/pull/")[0].split("/").pop()));
  return ps.length === 1 ? ps[0] : null;
}

// Plain text as Markdown with its links live: web addresses, and "#599" for the task's own pull requests.
// refs: where the task's chat has linked a number (its status.refs): a bare #N that is no pull request of the task's
// goes there, so an issue in another repo opens as the phone page opens it.
function linked(text, prs = [], refs = null) {
  const plain = (s) => s.replace(/[\\`*_[\]<>]/g, "\\$&");
  return (text ?? "").split(/(https?:\/\/[^\s)<>]*[^\s)<>.,;:!?'"])/).map((part, i) => i % 2 ? `<${part}>`
    // "[Image #2]" is how an agent's log names a picture the person attached: its number is no pull request's.
    : part.split(/(\[Image #\d+\]|(?:[\w.-]+)?#\d+\b)/).map((x, j) => {
      const [, repo, n] = (j % 2 && x.match(/^(.*)#(\d+)$/)) || [], p = n && namedPR(prs, repo, n);
      const to = p?.url ?? (n && !repo && refs?.[n]); // not a pull request of the task's: where its chat linked that number
      return to ? `[${plain(x)}](${to})` : plain(x);
    }).join("")).join("");
}

// An agent's own Markdown, kept as it wrote it, with "#599" linked for the task's own pull requests.
const mdLinked = (text, prs = [], refs = null) => {
  const url = prUrls(prs);
  // Links, addresses and code the agent wrote stay as they are: a number inside a link's text made a link in a link.
  return (text ?? "").split(/(\[[^\]\n]*\]\([^)\s]*\)|\[Image #\d+\]|`[^`\n]*`|https?:\/\/\S+)/).map((part, i) => i % 2 ? part
    : part.replace(/(^|[\s(])#(\d+)\b/g, (m, pre, n) => (url[n] || refs?.[n] ? `${pre}[#${n}](${url[n] || refs[n]})` : m))).join("");
};

// Codex shows its model in the status line at the bottom, e.g. "GPT-6.2-Sol medium · Context 3% used".
const modelOf = (screen) => screen.split("\n").filter((l) => l.trim()).slice(-4).join(" ")
  .match(/\b((?:gpt|claude|o\d)[\w.-]*(?:\s+(?:minimal|low|medium|high|xhigh|max))?)\s+·/i)?.[1];

// The question an agent is stuck on, read from the end of its terminal: what it asks, its numbered options (the one
// its marker is on is current) and the footer under them. Claude and Codex both take an option by its number. Null when
// no options are found, and the screen is shown as it is. The same reading is in the web page (web/index.html).
function parseAsk(screen) {
  const rule = /^[\s╭╮╰╯─━┌┐└┘│┃]*$/; // nothing but the box around a question: a blank line in it
  const lines = String(screen ?? "").split("\n").map((l) => l.replace(/^\s*[│┃]/, "").replace(/[│┃]\s*$/, "").trimEnd());
  const opt = /^\s*(?:([❯›>●])\s*)?(\d{1,2})[.)]\s+(\S.*)$/;
  let block = null, cur = null;
  lines.forEach((l, i) => {
    const m = l.match(opt);
    // The last list counting up from 1 is the question's: an earlier numbered list is the agent's own writing.
    if (m && m[2] === "1") block = { start: i, end: i, opts: [] };
    else if (!(m && block && +m[2] === block.opts.length + 1 && i - block.end <= 2)) {
      // A long label wraps onto the next line, indented under itself.
      if (block && cur && i === block.end + 1 && !rule.test(l) && l.search(/\S/) >= cur.col) { cur.label += ` ${l.trim()}`; block.end = i; }
      return;
    }
    cur = { n: +m[2], label: m[3].trim(), current: !!m[1], col: l.length - m[3].length };
    block.opts.push(cur); block.end = i;
  });
  // A list with more than its footer under it is not the question at the bottom of the screen.
  const after = block ? lines.slice(block.end + 1).filter((l) => !rule.test(l)) : [];
  if (!block || block.opts.length < 2 || after.length > 4) return null;
  const q = [];
  for (let i = block.start - 1; i >= 0 && q.length < 14; i--) {
    if (/[─━╭]/.test(lines[i]) && rule.test(lines[i])) break; // the top of its box, or the rule over it
    if (/^\s*[⏺•]/.test(lines[i]) || opt.test(lines[i])) break; // the agent's last message (or its list) above it
    q.unshift(rule.test(lines[i]) ? "" : lines[i]);
  }
  while (q.length && !q[0].trim()) q.shift();
  while (q.length && !q[q.length - 1].trim()) q.pop();
  const indent = Math.min(...q.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return { question: q.map((l) => l.slice(indent)).join("\n").replace(/\n{3,}/g, "\n\n"),
    options: block.opts.map(({ n, label, current }) => ({ n, label, current })), hint: after[0]?.trim() ?? "" }; // the footer's first line: below it can be the agent's status line
}

// What the task list last heard, by machine, for the chat panes: the list and the panes run in one script, so a pane
// needn't ask the task's machine again. Each look at another machine crosses the same link your typing to its
// terminals does.
const HEARD = { at: 0, byMachine: {} };

export default class Tasks extends View {
  init(_props, cx) {
    this.view = props()?.view ?? null; // a chat pane in a task's (or the orchestrator's) tab
    if (props()?.view || props()?.prView) this.prOverScroll = ScrollHandle.new(); // the PR view's place, to bring a file's diff into view (made only here)
    if (this.view) return this.initView(cx);
    this.home = !!props()?.home; // the blank page shown while no task is open
    if (this.home) return;
    this.bar = props()?.orchBar ?? null; // the title bar of the orchestrator's window
    if (this.bar) return;
    this.pr = props()?.prView ?? null; // a pull request's window (see popPR)
    if (this.pr) { if (!checking()) cx.spawn(async (cx) => this.loadPR(cx)); return; }
    // drovr's row at the foot of the sidebar, beside Herdr's own Settings (see ./install), and the window it opens:
    // the settings were a fold at the end of the task list, easy to lose under a long list.
    this.footer = !!props()?.footer;
    if (this.footer) return;
    this.settingsWindow = !!props()?.settingsWindow;
    this.tasks = [];
    this.byMachine = {}; // machine -> its tasks as last heard
    this.problem = null;
    this.open = null; // the task whose summary is shown
    this.parked = false; // whether the parked tasks are unfolded
    this.older = false; // whether tasks done for over a day are unfolded
    this.sort = shared("drovr-sort") ?? "status"; // "status": needs you, in progress, done; "repo": by repo
    this.settings = this.settingsWindow ? {} : null; // machine -> its drovr settings, read while the settings window is open
    // The guidance sections' boxes, one each for every machine (Herdr makes text boxes only here or in a handler).
    if (this.settingsWindow) this.gboxes = Object.fromEntries(Object.keys(GUIDE).map((sec) => {
      const st = TextareaState.new({ placeholder: GUIDE[sec].example, rows: 2 });
      st.set_auto_grow(2, 12);
      const b = { st, sec, ms: [], shown: undefined, saving: false };
      st.on("change", (_e, cx) => cx.notify()); // so Save shows once it differs
      st.on("blur", (_e, cx) => this.saveSection(b, cx));
      return [sec, b];
    }));
    this.said = null; // what the last park or resume answered, if it failed
    this.doing = {}; // by task key: the command under way on it (see act)
    if (checking()) return;
    // The settings window only reads each machine's settings: not the list's looks, naming, closing of tabs or
    // delivery of held messages, which the list already does and which done twice could send a message twice.
    if (this.settingsWindow) {
      cx.timer.every(EVERY, (cx) => this.lookSettings(cx));
      this.lookSettings(cx);
      return;
    }
    if (!LOCAL.name) exec("hostname", []).then((r) => { if (r.code === 0) LOCAL.name = r.stdout.trim().split(".")[0] || null; }).catch(() => {});
    this.ticks = 0;
    if (!this.settingsWindow) cx.timer.every(250, () => {
      // A notification about an agent or an orchestrator, clicked (see toast/): its chat, if this window can show it;
      // said done only then, so another window's list, or Herdr's own action, can take it otherwise.
      const note = shared("drovr-opennote");
      if (note?.at && Date.now() - note.at < 3000 && shared("drovr-opennote-done") !== note.at) {
        const term = note.terminal, on = term.includes("/") ? term.split("/")[0] : null, id = term.split("/").pop();
        const t = this.tasks.find((x) => (x.on ?? null) === on && (x.agents ?? []).some((a) => a.terminal === id));
        const orch = !t && terminals().some((x) => x.name === "drovr-orchestrator" && String(x.address) === term);
        if (t ? place(t) : orch) {
          setShared("drovr-opennote-done", note.at);
          if (t) { this.open = t.key; this.openTask(t); } else this.said = popOrchestrator(on);
        }
      }
      const req = shared("drovr-opentask");
      if (!req?.at || Date.now() - req.at > 10000 || shared("drovr-opentask-done") === req.at) return;
      const t = this.tasks.find((x) => x.id === req.id && (x.on ?? null) === (req.on ?? null));
      if (!t) return; // a task this list doesn't know: left to link.js, which opens the PR's own window
      setShared("drovr-opentask-done", req.at);
      // Not open in this window, or its chat couldn't be opened: the PR's own window instead.
      if (place(t)) this.openTask(t);
      if ((!place(t) || this.said) && req.url) { setShared(`drovr-showpr-done:${t.on ?? ""}:${t.id}`, req.at); popPR(req.url, t.on ?? null, t.prs); }
    });
    cx.timer.every(EVERY, (cx) => {
      // Less often while the window is in the background, but still fresh when you come back.
      if (window()?.active !== false || ++this.ticks % 5 === 0) this.refresh(cx);
    });
    // Herdr's notice about one of drovr's agents was dropped (toast/): a look now, so drovr's own isn't late.
    cx.timer.every(500, (cx) => {
      const at = shared("drovr-look-now");
      if (at && at !== this.lookedNow) { this.lookedNow = at; this.refresh(cx); }
      // No chat in its Terminal view fills the tab on screen (another tab, Chat, direct): the tab's block has the whole
      // height again. Here, since a tab without a chat has nobody else to do it.
      const tab = focused()?.tab;
      if (!(tab && shared(`drovr-term:${tab}`) && panes().some((p) => p.tab === tab && p.mod === "drovr" && p.zoomed))) layTerminal(null);
    });
    this.refresh(cx);
  }

  refresh(cx, sure = false) {
    if (this.busy) { this.lookAgain ||= sure; return; } // one look at a time, however slow a machine is
    this.busy = true;
    // What was done before this look began: its button stops saying it's under way once its machine has answered.
    const over = Object.keys(this.doing).filter((k) => this.doing[k].done);
    cx.spawn(async (cx) => {
      const ms = machines().map((m) => m.name);
      const heard = {};
      const failed = [];
      const said = new Set(); // the machines that answered this time, by key
      await Promise.all((ms.length ? ms : [null]).map(async (on) => {
        const key = on ?? "";
        try {
          const r = await exec("drovr", ["ls", "--json"], { on, timeout: 10000 });
          if (r.code !== 0) throw new Error(r.stderr.trim() || `drovr exited ${r.code}`);
          heard[key] = JSON.parse(r.stdout).map((t) => ({ ...t, on }));
          said.add(key);
        } catch (e) {
          // A machine that did not answer keeps what it last said; one without drovr is not a problem.
          if (this.byMachine[key]) heard[key] = this.byMachine[key];
          failed.push(String(e?.message ?? e));
        }
      }));
      this.byMachine = heard;
      Object.assign(HEARD, { at: Date.now(), byMachine: heard });
      this.tasks = Object.values(heard).flat();
      // Which task each agent's terminal is (and which are orchestrators), by its address as Herdr names it, for
      // drovr's notifications (toast/): a click on one about an agent opens its chat, not its terminal. Written only
      // when it changes: every shared write redraws every drovr pane.
      const terms = {};
      for (const t of this.tasks) for (const a of t.agents ?? []) if (a.terminal) terms[t.on ? `${t.on}/${a.terminal}` : a.terminal] = { id: t.id, on: t.on ?? null };
      for (const o of terminals().filter((x) => x.name === "drovr-orchestrator")) {
        const addr = String(o.address ?? ""); terms[addr] = { orch: true, on: addr.includes("/") ? addr.split("/")[0] : null };
      }
      const termsNow = JSON.stringify(terms);
      if (termsNow !== this.termsSeen) { this.termsSeen = termsNow; setShared("drovr-term-tasks", terms); }
      this.noteStages();
      // A computer that is only a window onto others needs no drovr of its own: complain only if no machine answered,
      // even while an old list is still shown (drovr broken by an update, say, would otherwise go unnoticed).
      this.problem = said.size === 0 && failed.length ? failed[0] : null;
      this.busy = false;
      // Redraw only when something changed (see spinner for why that matters).
      // A task first heard of now starts as seen: only what comes in after this makes it bold.
      const looked = shared("drovr-seen") ?? {};
      const fresh = this.tasks.filter((t) => !(seenKey(t.on, t.id) in looked));
      if (fresh.length) { for (const t of fresh) looked[seenKey(t.on, t.id)] = Date.now(); setShared("drovr-seen", looked); }
      const seen = JSON.stringify([this.tasks, this.problem, looked, orchestrators()]); // its spinner starts and stops
      const shown = over.filter((k) => said.has(this.doing[k]?.on));
      for (const k of shown) delete this.doing[k];
      if (seen !== this.seen || shown.length) { this.seen = seen; cx.notify(); }
      if (this.lookAgain) { this.lookAgain = false; this.refresh(cx); }
      this.name(this.tasks);
      await this.releaseOrchHeld(cx);
    });
  }

  // Each machine's drovr settings, phone page and start-up, for the settings window. A look begun before a change
  // made here is dropped, so it can't put back what the change just replaced.
  lookSettings(cx) {
    if (this.lookingSettings) return;
    this.lookingSettings = true;
    const asked = Date.now();
    const ms = machines().map((m) => m.name);
    cx.spawn(async (cx) => {
      const fresh = (key) => (this.changed?.[key] ?? 0) < asked;
      await Promise.all((ms.length ? ms : [null]).map(async (on) => {
        const key = on ?? "";
        const get = async (args, timeout) => {
          try {
            const r = await exec("drovr", [...args, "--json"], { on, timeout });
            if (r.code === 0) return JSON.parse(r.stdout);
            // An older drovr there has no such command (argparse says so): said so, rather than "…" for good.
            return /invalid choice/.test(r.stderr) ? { unavailable: true } : null;
          } catch { return null; }
        };
        // The tools' model lists change rarely: once, then each minute.
        const listAt = this.modelsAt?.[key] ?? 0, wantList = Date.now() - listAt > 60000;
        const [set, web, st, models, guide] = await Promise.all([get(["set"], 10000), get(["web", "status"], 15000), get(["startup"], 10000),
          wantList ? get(["models"], 15000) : null, get(["guidance"], 10000)]);
        if (models && !models.unavailable) { (this.modelLists ??= {})[key] = models; (this.modelsAt ??= {})[key] = Date.now(); }
        // Not a look begun before a save of the guidance finished: it may hold the text from before.
        if (guide && !Object.values(this.gboxes ?? {}).some((b) => b.saving) && (this.guideSavedAt ?? 0) < asked) (this.guides ??= {})[key] = guide;
        if (!fresh(key)) return;
        // A look that failed (the machine slow or away) keeps what was last seen.
        if (set && !set.unavailable) this.settings[key] = set;
        if (web && !web.unavailable) (this.web ??= {})[key] = web;
        if (st) (this.startup ??= {})[key] = st;
      }));
      this.lookingSettings = false;
      this.fillGuide();
      const seen = JSON.stringify([this.settings, this.web, this.startup, this.modelLists, this.guides]);
      if (seen !== this.seen) { this.seen = seen; cx.notify(); }
    });
  }

  // drovr's own notifications, in place of Herdr's for its agents (dropped by toast/: mostly one agent handing work to
  // the next): when a task comes to need you (or a merge), or is done, unless you're looking at it. Only a change: what
  // each task was is kept in shared state, so a second window says nothing more and a restart nothing again; the very
  // first look only notes them.
  noteStages() {
    if (checking()) return;
    // One list says them, whichever window's: two would race (one's older look undoing the other's) and say each twice.
    // It keeps the role while it looks; another takes it over once it hasn't for a minute (its window closed).
    const me = (this.noterId ??= Math.random().toString(36).slice(2)), who = shared("drovr-noter");
    if (who && who.id !== me && Date.now() - who.at < 60000) return;
    if (!who || who.id !== me || Date.now() - who.at > 20000) setShared("drovr-noter", { id: me, at: Date.now() });
    // A status error isn't a task needing you (the panel shows it); merge and you are both "you"; a task this list
    // doesn't see now (its machine not answering) keeps what it was.
    const was = shared("drovr-stages"), now = { ...(was ?? {}) }, f = focused(), awake = window()?.active !== false;
    const group = (t, st = stage(t)) => (t.mark === "error" ? "error" : st);
    const you = (g) => g === "you" || g === "merge";
    for (const t of this.tasks) {
      const k = seenKey(t.on, t.id), g = group(t), before = was?.[k];
      now[k] = g;
      if (!was || before === undefined || before === g || (you(before) && you(g))) continue;
      if (!you(g) && g !== "done") continue;
      if (g === "done" && before === "merge") continue; // just merged: by you, or as you allowed
      const at = place(t);
      if (awake && at && f?.tab === at.tab) continue; // its chat is in front of you
      // The click goes to the agent asking, if one is; else the task's newest agent still running.
      const asking = blocked(t) ? (t.doing ?? "").split(" ")[0] : null, live = (t.agents ?? []).filter((x) => x.terminal && !x.ended);
      const a = live.find((x) => x.role === asking) ?? live.at(-1) ?? (t.agents ?? []).find((x) => x.terminal), s = t.status ?? {};
      try {
        notify({ title: t.name ?? t.id, body: g === "done" ? "Done" : brief(blocked(t) ? "An agent is asking something." : s.ask) || "Needs you",
          level: g === "done" ? "success" : "warning",
          action: a ? { name: "agent.focus", args: { terminal: t.on ? `${t.on}/${a.terminal}` : a.terminal, via: "drovr" } } : undefined });
      } catch {} // a notice not shown is no reason to stop the list
    }
    if (JSON.stringify(now) !== JSON.stringify(was)) setShared("drovr-stages", now);
  }

  // What waits for an orchestrator to finish goes out once it's idle, here rather than in its window, which may be shut.
  async releaseOrchHeld(cx) {
    for (const t of terminals().filter((x) => x.name === "drovr-orchestrator")) {
      const addr = String(t.address ?? ""), on = addr.includes("/") ? addr.split("/")[0] : null;
      let state = t.status ?? t.state;
      // Asked on every look while it says working, as the task list's spinner goes by it too.
      ORCH_SHELLS[on ?? ""] = state === "working" && await shellsOnly(on, "drovr-orchestrator");
      if (state === "working" && ORCH_SHELLS[on ?? ""]) state = "idle";
      if (state !== "idle" && state !== "done") continue;
      await sendHeld(orchHeld(on), "drovr-orchestrator", async (text) => {
        // Said at once, and gone once a later one goes through: it stood until something else replaced it.
        try {
          await deliverText(on, "drovr-orchestrator", text);
          if (this.said?.startsWith("orchestrator: ")) { this.said = null; cx.notify(); }
          return true;
        } catch (e) { this.said = `orchestrator: ${e?.message ?? e}`; cx.notify(); return e?.typed === false ? null : false; }
      });
    }
  }

  // drovr's terminals arrive in spaces and tabs nobody has named yet: name them after the repo and the task.
  // A tab left with nothing but its chat pane (its agents ended) is closed: there is nothing in it to chat with.
  // Not the last tab of its space: closing that asks "Close space?", and this runs on every refresh, so a no came
  // straight back. Whether the space goes is the person's call. And each tab once it has been asked to close: one
  // asked and declined isn't asked again. A close that failed outright (a machine still connecting) is tried again.
  name(tasks) {
    const all = spaces();
    const byTab = {};
    for (const p of panes()) (byTab[p.tab] ??= []).push(p);
    this.tried ??= new Set();
    // Gone: a task resumed later gets a tab with the same id, to be closed in its turn.
    for (const id of this.tried) if (!all.some((s) => s.tabs.some((x) => x.id === id))) this.tried.delete(id);
    // A chat names its own pane, but one not shown since Herdr or the panel started isn't running, and can't. In a tab
    // drovr made for a task (by its id; on another machine, after that machine's name) it is told by that instead.
    const ours = (tab) => /^([^/]+\/)?drovr-/.test(tab);
    const left = new Map(all.map((s) => [s.id, s.tabs.length])); // counted down as tabs close: two ended in one space leave one
    for (const [tab, ps] of Object.entries(byTab)) {
      if (this.tried.has(tab) || !ps.every((p) => p.mod === "drovr" && (p.name === CHAT || !p.name && ours(tab)))) continue;
      const space = all.find((s) => s.tabs.some((x) => x.id === tab))?.id;
      if (all.some((s) => s.tabs.some((x) => x.id === tab && x.name === HOME))) continue; // the blank page, see showHome
      if (!space || left.get(space) <= 1) continue;
      try { run("tab.close", { id: tab }); } catch { continue; } // not ready yet (a machine still connecting): next time
      this.tried.add(tab);
      left.set(space, left.get(space) - 1);
    }
    // A Shells space the phone page opened (drovr's id for it, on any machine), named as the panel's own are.
    // Those named before they carried their machine's name get it too.
    for (const sp of all) {
      const want = shellsName(sp.machine ?? null);
      if (sp.named ? sp.name === SHELLS && want !== SHELLS : sp.id === "drovr-shells" || sp.id.endsWith("/drovr-shells"))
        try { run("space.rename", { id: sp.id, name: want }); } catch {}
    }
    for (const t of tasks) {
      const pre = t.on ? `${t.on}/` : "";
      const space = all.find((s) => s.id === pre + t.space);
      if (!space) continue;
      const tab = space.tabs.find((x) => x.id === pre + t.tab);
      try {
        if (!space.named) run("space.rename", { id: space.id, name: t.repo_name });
        if (tab && !tab.named) run("tab.rename", { id: tab.id, name: t.name });
      } catch {} // that machine's layout is not ready; the next look tries again
    }
  }

  // Click a task: its row unfolds and its tab shows its chat, whatever was shown before and however often it's
  // clicked. (A second click once folded it to a blank page, so what a click showed depended on what showed before.)
  show(t) {
    this.confirming = this.lost = null; // a close question belongs to the moment it was asked
    this.open = t.key;
    this.openTask(t);
  }

  openTask(t) {
    markSeen(t.on, t.id);
    const at = place(t);
    // Its agents have all ended (a restart, say), and its tab went with them: nothing to open and nothing wrong. The
    // row unfolds and has Resume.
    if (!at && (t.agents ?? []).every((x) => x.ended)) { this.said = null; return; }
    const ok = at ? openChat(at.space, at.tab, { kind: "task", id: t.id, on: t.on ?? null, name: t.name }) : null;
    this.said = ok === true ? null : `${t.name}: ${ok ?? `its terminal (${t.on ? `${t.on}/` : ""}${(t.agents ?? []).map((a) => a.terminal).join(", ")}) isn't open in this window`}`;
  }

  // An agent's name in a task: its chat, with the box writing to that agent.
  showAgent(t, a) {
    setShared(`drovr-pick:${t.on ?? ""}:${t.id}`, { to: a.terminal, at: Date.now() });
    this.openTask(t);
  }

  // An agent's >_ in a task: its live terminal, filling the tab.
  showAgentTerminal(t, a) {
    const at = place(t), pre = t.on ? `${t.on}/` : "";
    setShared(`drovr-pick:${t.on ?? ""}:${t.id}`, { to: a.terminal, at: Date.now() });
    this.said = at && openTerminal(at.space, at.tab, pre + a.terminal) ? null : `${t.name}: its terminal isn't open in this window`;
  }

  // Run a drovr command on a task (park, resume, allow), on the machine the task lives on.
  // Close, asked: first what closing would lose (drovr looks, closing nothing), so the one question already says it.
  askClose(t, cx) {
    this.confirming = t.key; this.lost = null; this.said = null; cx.notify();
    cx.spawn(async (cx) => {
      let lost = null, err = null;
      try {
        const r = await exec("drovr", ["close", t.id, "--check"], { on: t.on, timeout: 60000 });
        if (r.code === 0) lost = r.stdout.trim() ? r.stdout.trim().split("\n") : [];
        else err = r.stderr.trim().replace(/^drovr: /, "") || "could not check it";
      } catch (e) { err = String(e?.message ?? e); }
      if (this.confirming !== t.key) return; // cancelled, or another task's asked meanwhile
      if (lost) this.lost = lost; else { this.confirming = null; this.said = err; }
      cx.notify();
    });
  }

  act(t, verb, cx, ...more) {
    if (this.doing[t.key]) return; // one at a time for a task: a second click must not start a second agent
    const mine = this.doing[t.key] = { verb, on: t.on ?? "" }; // its button says so until a look shows the result
    this.said = null;
    cx.notify();
    // Closing the task you're looking at leaves the blank page, not whichever tab Herdr picks next.
    const at = verb === "close" && place(t);
    const looking = !!at && focused()?.tab === at.tab;
    const ended = verb === "resume" && (t.agents ?? []).every((x) => x.ended), was = tabOnScreen();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("drovr", [verb, t.id, ...more], { on: t.on, timeout: 60000 });
        mine.done = r.code === 0 && verb !== "allow"; // a switch already shows its new place
        if (r.code !== 0) this.said = (r.stderr.trim() || `${verb} failed`).replace(/^drovr: /, "").replace(/ Use --force to discard\.$/, "");
        if (verb === "close") {
          // You may have gone on to another task while it closed: leave that one's question as it is. Refused after
          // all (something new to lose since the question): said above the list, to be asked again.
          if (this.confirming === t.key) this.confirming = this.lost = null;
          if (r.code === 0) { if (this.open === t.key) this.open = null; if (looking) showHome(); }
        }
      } catch (e) {
        this.said = String(e?.message ?? e);
      }
      if (!mine.done) delete this.doing[t.key];
      this.refresh(cx, true);
      cx.notify();
      if (ended && mine.done) await this.openResumed(t, was, cx);
    });
  }

  // A task whose agents had all ended is back: show its chat once its tab is here, a moment after they start. Without
  // that its row only moved to another group (Done, when its pull requests are merged), as if it had been put away.
  // Not if you have gone to another task or tab meanwhile.
  async openResumed(t, was, cx) {
    for (let i = 0; i < 60 && this.open === t.key && tabOnScreen() === was; i++) {
      const now = this.tasks.find((x) => x.id === t.id && (x.on ?? null) === (t.on ?? null)), pre = t.on ? `${t.on}/` : "";
      const up = new Set((now?.agents ?? []).filter((a) => !a.ended).map((a) => pre + a.terminal));
      if (up.size && place(now) && panes().some((p) => up.has(p.terminal))) { this.openTask({ ...now, key: t.key }); cx.notify(); return; }
      await cx.sleep(250);
    }
  }

  // Put the phone page on this machine's tailnet, or take it off.
  webSwitch(on, action, cx) {
    if (this.webBusy?.[on]) return;
    (this.webBusy ??= {})[on] = true; // by machine: with all of them set at once, each goes ahead
    this.said = null;
    cx.spawn(async (cx) => {
      try {
        this.changed ??= {};
        const r = await exec("drovr", ["web", action, "--json"], { on: on || null, timeout: 60000 });
        this.changed[on] = Date.now(); // a look begun before now may have read the old value: see lookSettings
        if (r.code !== 0) this.tell(on, r.stderr.trim().replace(/^drovr: /, "") || `could not turn it ${action}`);
        else (this.web ??= {})[on] = JSON.parse(r.stdout);
      } catch (e) {
        this.tell(on, String(e?.message ?? e));
      }
      this.webBusy[on] = false;
      cx.notify();
    });
  }

  // The person's guidance, by section (see GUIDE): a box for each, shown by the settings it goes with, for every
  // machine, one text on all of them as the guidance always was. A box shows what those machines have, unless you're writing in it: then it's
  // yours until it loses the keyboard, when that section is saved to them (see saveSection). Never over what you
  // wrote and haven't saved (the box no longer what it was last shown), nor while a save is going.
  guideBox(sec, ms) {
    const b = this.gboxes[sec];
    b.ms = ms;
    this.fillBox(b);
    return b;
  }
  fillBox(b) {
    if (b.saving || (b.shown !== undefined && b.st.value() !== b.shown)) return;
    const text = this.guides?.[b.ms[0]]?.sections?.[b.sec] ?? "";
    if (b.st.value() !== text) b.st.set_value(text);
    b.shown = text;
  }
  fillGuide() { for (const b of Object.values(this.gboxes ?? {})) this.fillBox(b); }

  // The machines whose drovr keeps its guidance by section, as last heard from.
  guideMachines() { return Object.keys(this.settings ?? {}).filter((m) => this.guides?.[m]?.sections); }

  saveSection(b, cx) {
    // Only what you changed: the box as it was shown is no change, even where the machines' texts differ.
    const text = b.st.value(), ms = b.ms.filter((m) => this.guides?.[m]?.sections);
    if (b.saving || text === b.shown) return;
    this.said = null;
    b.saving = true;
    let failed = false;
    cx.notify();
    cx.spawn(async (cx) => {
      await Promise.all(ms.map(async (m) => {
        try {
          // exec has no stdin: the text goes in as an argument to a pipe.
          const r = await exec("sh", ["-c", 'printf %s "$1" | drovr guidance --section "$2" --set - --json', "sh", text, b.sec], { on: m || null, timeout: 15000 });
          if (r.code !== 0) { failed = true; this.tell(m, r.stderr.trim().replace(/^drovr: /, "") || "could not save the guidance"); }
          else this.guides[m] = JSON.parse(r.stdout);
        } catch (e) { failed = true; this.tell(m, String(e?.message ?? e)); }
      }));
      // Saved everywhere: that is what's shown now. Not saved somewhere: the box keeps your text, to try again.
      this.guideSavedAt = Date.now();
      if (!failed) b.shown = text;
      b.saving = false;
      this.fillGuide();
      cx.notify();
    });
  }

  // A failed change, said under the title: named by its machine when the window shows more than one, and added to
  // the others when several machines are changed at once, so one machine's "run this with sudo" isn't lost to another's.
  whose(on) { return Object.keys(this.settings ?? {}).length > 1 ? `${on || "this computer"}: ` : ""; }
  tell(on, msg) { this.said = [this.said, this.whose(on) + msg].filter(Boolean).join("\n"); }

  // Change one setting on one machine.
  set(on, key, value, cx) {
    this.said = null;
    cx.spawn(async (cx) => {
      try {
        this.changed ??= {};
        const r = await exec("drovr", ["set", key, String(value), "--json"], { on: on || null, timeout: 10000 });
        this.changed[on] = Date.now(); // a look begun before now may have read the old value: see lookSettings
        if (r.code !== 0) this.tell(on, r.stderr.trim().replace(/^drovr: /, "") || `could not change ${key}`);
        else if (this.settings) this.settings[on] = JSON.parse(r.stdout);
      } catch (e) {
        this.tell(on, String(e?.message ?? e));
      }
      cx.notify();
    });
  }

  // Shows a gap's lines (see diffRows) from the file as the pull request has it, at the commit the diff is of: fetched
  // once per file and commit. Lines after the change above go before the gap, ones before the change below after it;
  // once all are shown, the change's @@ line under it goes too, as on GitHub.
  expandGap(f, g, dir, cx) {
    const d = this.prData, { url, on } = this.pr ?? {};
    if (g.busy || !d?.headRefOid || !url) return;
    const key = `${url}@${d.headRefOid}:${f.path}`;
    g.busy = true; g.err = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (this.prLinesOf !== `${url}@${d.headRefOid}`) { this.prLinesOf = `${url}@${d.headRefOid}`; this.prLines = {}; } // only this commit's
        this.prLines[key] ??= exec("gh", ["api", "--hostname", prRepo(url).host, "-H", "Accept: application/vnd.github.raw",
          `${prRepo(url).path}/contents/${f.path.split("/").map(encodeURIComponent).join("/")}?ref=${d.headRefOid}`], { on, timeout: 60000 })
          .then((r) => { if (r.code !== 0) throw new Error(r.stderr.trim().split("\n")[0] || "GitHub could not be reached"); const l = r.stdout.split("\n"); if (l.at(-1) === "") l.pop(); return l; });
        var asked = this.prLines[key];
        const lines = await asked;
        const to = g.to ?? lines.length;
        const a = dir === "up" ? Math.max(g.from, to - GAP + 1) : g.from, b = dir === "down" ? Math.min(to, g.from + GAP - 1) : to;
        const add = lines.slice(a - 1, b).map((t, i) => ({ kind: " ", o: a + i + g.delta, n: a + i, text: t.replace(/\t/g, "    "), file: f }));
        const at = f.rows.indexOf(g);
        if (at >= 0) {
          f.rows.splice(dir === "up" ? at + 1 : at, 0, ...add);
          if (dir === "up") g.to = a - 1; else { g.from = b + 1; g.to = to; }
          if (g.from > g.to) {
            const gi = f.rows.indexOf(g), hi = f.rows.findIndex((r, i) => i > gi && (r.kind === "@" || r.kind === "gap"));
            if (hi > gi && f.rows[hi].kind === "@") f.rows.splice(hi, 1);
            f.rows.splice(gi, 1);
          }
          f.split = null; // its side-by-side rows, made again
          // What was drawn stays drawn, the change below the new lines too (the view draws a file's first lines only).
          const upto = this.prShown[f.path] ?? PR_STEP;
          if (at < upto) this.prShown[f.path] = upto + add.length;
        }
      } catch (e) {
        if (this.prLines?.[key] === asked) delete this.prLines[key]; // asked again next time, not a newer try dropped
        g.err = String(e?.message ?? e);
      }
      g.busy = false;
      cx.notify();
    });
  }

  // Fetched on the machine that named it, once; "↻" fetches again.
  // A fetched pull request's diff made into the rows to draw, by file (prFiles). Here, when it arrives, and not while
  // drawing: Herdr stops a drawing that takes too long (about 50 ms), and a large diff parsed there was stopped every
  // time, which left the view on "Fetching it…" or on its last picture, unable even to close.
  rowsFor(d, url) {
    // Fetched again with the same diff (as on every look): kept as they are, with the lines you showed around changes.
    const same = (a, b) => a && b && a.length === b.length && a.every((l, i) => l === b[i]);
    if (this.prRowsOf !== d && this.prRowsOf && this.prFoldsFor === url && this.prRowsOf.headRefOid === d.headRefOid
      && !!this.prRowsOf.diff_cut === !!d.diff_cut && same(this.prRowsOf.diff, d.diff)) this.prRowsOf = d;
    if (this.prRowsOf !== d) {
      if (this.prRowsOf && this.prFoldsFor === url) this.prShown = {}; // a changed diff: its files paged afresh
      this.prRowsOf = d;
      const rows = diffRows(d.diff ?? [], d.diff_cut);
      this.prFiles = [];
      for (const r of rows) if (r.kind === "file") this.prFiles.push({ ...r, rows: [] }); else if (this.prFiles.length) { r.file = this.prFiles.at(-1); r.file.rows.push(r); }
      // Fetched again (↻, or after a merge or update): what you folded or opened stays so; a new PR starts afresh.
      if (this.prFoldsFor !== url) {
        this.prFoldsFor = url;
        this.prFolded = new Set();
        this.prShown = {};
        let open = 0;
        for (const f of this.prFiles) { if (f.rows.length >= 300 || open + f.rows.length > 1000) this.prFolded.add(f.path); else open += f.rows.length; }
      }
    }
  }

  async loadPR(cx) {
    if (!this.pr) return;
    if (ISSUE_LINK.test(this.pr.url)) return this.loadIssue(cx);
    const { url, on } = this.pr, gen = this.prGen = (this.prGen ?? 0) + 1; // a later load wins; an older one is dropped
    this.prBusy = true; cx.notify();
    let pr = null, err = null;
    try {
      pr = JSON.parse(await drovrPR(url, on));
      pr.diff = pr.diff ? pr.diff.replace(/\n$/, "").split("\n") : [];
    } catch (e) { err = String(e?.message ?? e); }
    if (gen !== this.prGen) return;
    if (pr) { this.rowsFor(pr, url); this.prData = pr; }
    this.prErr = pr ? null : err;
    this.prBusy = false; cx.notify();
    // GitHub starts working out whether it can merge when asked: look once more shortly (only the gate), unless a
    // newer load has started meanwhile.
    if (pr?.gate?.state === "UNKNOWN" && !this.prUnknownRetried) {
      this.prUnknownRetried = true;
      await cx.sleep(4000);
      if (gen !== this.prGen || !this.pr) return; // another load, or put away
      let gate = null;
      try { gate = JSON.parse(await drovrPR(this.pr.url, this.pr.on, ["gate"], 30000)); } catch {}
      if (gen === this.prGen && gate && this.prData === pr) { pr.gate = gate; cx.notify(); }
    } else if (pr?.gate?.state !== "UNKNOWN") this.prUnknownRetried = false;
  }

  // What this person does to the pull request, by drovr's own command (as from the phone page). Then it is fetched
  // again, and drovr's list told to catch up. Approve and Update branch are pinned to the head shown.
  prAct(what, cx) {
    const me = this.pr, { url, on } = me, d = this.prData, admin = this.prAdmin; // as asked: another PR may open meanwhile
    if (this.prActing || this.prBusy) return;
    this.prActing = what; this.prActErr = null; this.prErrOf = what; cx.notify();
    cx.spawn(async (cx) => {
      try {
        // "auto": GitHub merges it once its rules are met; the bypass goes only with a plain merge, when ticked.
        await drovrPR(url, on, [what, ...(what === "approve" || what === "update" ? ["--oid", d.headRefOid] : what === "merge" && admin ? ["--admin"] : [])], 240000);
        if (what === "update") await cx.sleep(3000); // GitHub does it a moment later: fetched straight away, it would still look behind
        exec("drovr", ["prs"], { on, timeout: 300000 }).catch(() => {}); // the task list catches up
      } catch (e) { if (this.pr === me) this.prActErr = String(e?.message ?? e); }
      // Only on the PR it was for: put away or replaced meanwhile (beside a chat), what it did isn't this one's.
      if (this.pr !== me) return;
      this.prConfirm = false; this.prApprove = false;
      try { await this.loadPR(cx); } // still acting until it shows what happened: nothing to click on the old state meanwhile
      finally { if (this.pr === me) { this.prActing = null; cx.notify(); } }
    });
  }

  // An issue, fetched on the machine whose gh knows its server, as the phone page's (web/serve.py issue()): only what
  // is drawn, with its comments (the first hundred).
  async loadIssue(cx) {
    const { url, on } = this.pr, gen = this.prGen = (this.prGen ?? 0) + 1;
    this.prBusy = true; cx.notify();
    const n = url.match(/\/issues\/(\d+)/i)[1], { host, path } = prRepo(url);
    const api = async (what) => {
      const r = await exec("gh", ["api", "--hostname", host, `${path}/${what}`], { on, timeout: 30000 });
      if (r.code !== 0) throw new Error(r.stderr.trim().split("\n")[0] || "gh api failed");
      return JSON.parse(r.stdout);
    };
    let got = null, err = null;
    try {
      const i = await api(`issues/${n}`);
      // A pull request reached by its /issues/ link (GitHub answers for both): shown as the pull request it is.
      if (i.pull_request && gen === this.prGen) {
        this.pr = { ...this.pr, url: url.replace(/\/issues\/(\d+)$/i, "/pull/$1") };
        return this.loadPR(cx);
      }
      let lost = null;
      const comments = i.comments ? await api(`issues/${n}/comments?per_page=100`).catch((e) => { lost = String(e?.message ?? e); return []; }) : [];
      const who = (u) => u?.login ?? "someone";
      got = { issue: true, number: i.number, title: i.title ?? "", state: i.state, reason: i.state_reason, author: who(i.user),
        created: i.created_at, body: i.body ?? "", pull: !!i.pull_request, labels: (i.labels ?? []).map((l) => ({ name: l.name, color: l.color })),
        assignees: (i.assignees ?? []).map(who), milestone: i.milestone?.title ?? null, count: i.comments ?? 0,
        comments: comments.map((k) => ({ author: who(k.user), at: k.created_at, body: k.body ?? "" })), repo: path.replace(/^repos\//, ""), lost };
    } catch (e) { err = String(e?.message ?? e); }
    if (gen !== this.prGen) return; // another one asked for since
    if (got) this.prData = got;
    this.prErr = got ? null : err;
    this.prBusy = false;
    cx.notify();
  }

  // An issue beside the chat (or in its own window), drawn as the phone page draws it: its state as GitHub colours it,
  // labels, who it's assigned to, the description and the comments.
  renderIssue() {
    const c = theme(), d = this.prData?.issue ? this.prData : null, { url, on, prs } = this.pr;
    const close = (cx) => { if (this.view) { this.pr = null; this.prWide = false; cx.notify(); return; } const id = props()?.overlay; if (id) closeOverlay(id); };
    const btn = (id, label, fn, tip) => div().id(id).flex_none().px(6).rounded(4).cursor_pointer().text_color(c.dim)
      .hover((el) => el.bg(c.hover).text_color(c.foreground)).when(!!tip, (el) => el.tooltip(tip)).on_click((_e, cx) => fn(cx)).child(label);
    const GH = { open: "#238636", done: "#8957e5", not: "#6e7681" };
    // Closed as not planned or as a duplicate: grey with ⊘, as GitHub draws them; closed as done: purple.
    const unplanned = d && (d.reason === "not_planned" || d.reason === "duplicate");
    const [label, color] = !d ? ["", c.dim] : d.state === "open" ? ["Open", GH.open] : unplanned ? ["Closed", GH.not] : ["Closed", GH.done];
    const bar = h_flex().flex_none().h(36).px(12).gap(8).items_center().bg(c.chrome).border_b_1().border_color(c.border).text_size(12)
      .child(div().flex_none().font_semibold().text_color(c.foreground).child(d ? `#${d.number}` : "Issue"))
      .when(!!d, (el) => el.child(div().flex_none().px(6).rounded(4).border_1().border_color(color).text_color(color).text_size(11).child(label)))
      .child(div().flex_1().min_w(0).truncate().text_color(c.muted).child(d ? d.repo : url))
      .child(btn("pr-reload", this.prBusy ? "…" : "↻", (cx) => { if (!this.prBusy) cx.spawn(async (cx) => this.loadPR(cx)); }, "fetch again"))
      .when(!!this.view, (el) => el.child(btn("pr-wide", this.prWide ? "⤡" : "⤢", (cx) => { this.prWide = !this.prWide; cx.notify(); }, this.prWide ? "the chat beside it again" : "the whole pane")))
      .when(!d, (el) => el.child(this.copyLink(url))) // once fetched, it is beside the address under the title
      .child(btn("pr-browser", "↗", (cx) => openUrl(url, cx), "open in the browser"))
      .child(div().id("pr-close").flex_none().ml(4).px(8).py(2).rounded(5).border_1().border_color(c.border).cursor_pointer()
        .text_color(c.muted).hover((el) => el.bg(c.hover).text_color(c.foreground)).on_click((_e, cx) => close(cx)).child("Close"));
    const note = (text, col = c.dim) => div().px(16).py(12).text_size(13).text_color(col).child(text);
    if (!d) return v_flex().size_full().bg(c.background).child(bar).child(note(this.prErr ? `GitHub could not be reached: ${this.prErr}` : "Fetching it…", this.prErr ? c.blocked : c.dim));
    const ago = (ts) => {
      const s = Math.max(0, (Date.now() - new Date(ts ?? "")) / 1000);
      return isNaN(s) ? "" : s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
    };
    const comment = (id, who, at, body) => v_flex().id(id).mx(16).mt(12).rounded(10).border_1().border_color(c.border).overflow_hidden().text_size(13)
      .child(h_flex().px(12).py(7).gap(8).items_center().bg(c.chrome).border_b_1().border_color(c.border).text_size(12.5).text_color(c.muted)
        .child(div().font_semibold().text_color(c.foreground).child(who)).child(div().child(ago(at))))
      .child(div().px(14).py(10).child(body.trim()
        ? this.ctrlLinks(`${id}-md`, TextView.markdown(`${id}-md`, mdLinked(body, ownPrs)).selectable(true), (u, cx) => openLink(u, cx, on, prs))
        : div().text_color(c.dim).child("No description")));
    // A label filled with its own colour, its text dark or light by how bright that is (as the phone page's labelChip),
    // so a white or a black label still reads on any theme.
    const chip = (l, i) => {
      const hex = /^[0-9a-f]{6}$/i.test(l.color ?? "") ? l.color : "6e7681";
      const lum = (0.299 * parseInt(hex.slice(0, 2), 16) + 0.587 * parseInt(hex.slice(2, 4), 16) + 0.114 * parseInt(hex.slice(4, 6), 16)) / 255;
      return div().id(`issue-label-${i}`).flex_none().px(8).py(1).rounded_full().text_size(11.5).font_semibold()
        .bg(`#${hex}`).text_color(lum > 0.6 ? "#111111" : "#ffffff").child(l.name ?? "");
    };
    // A bare #N in it links to one of the task's pull requests only in the issue's own repo: elsewhere #N is another item.
    const ownPrs = (prs ?? []).filter((p) => String(p.url ?? "").toLowerCase().includes(`/${d.repo.toLowerCase()}/pull/`));
    const meta = [d.assignees.length ? `→ ${d.assignees.join(", ")}` : null, d.milestone ? `◷ ${d.milestone}` : null].filter(Boolean);
    return v_flex().size_full().bg(c.background).child(bar)
      .child(v_flex().id("pr-overview").flex_1().min_h(0).overflow_y_scrollbar().pb(16).when(!!this.prOverScroll, (x) => x.track_scroll(this.prOverScroll))
        .child(div().px(16).pt(16).text_size(18).font_semibold().text_color(c.foreground).child(d.title))
        .child(h_flex().px(16).pt(8).gap(6).items_center().flex_wrap().text_size(12)
          .child(div().flex_none().px(8).py(2).rounded_full().text_color("#ffffff").bg(color).font_semibold().child(`${d.state === "open" ? "◉" : unplanned ? "⊘" : "✓"} ${label}`))
          .when(d.pull, (x) => x.child(div().flex_none().text_color(c.dim).child("⇅ a pull request")))
          .children(d.labels.map(chip)))
        .when(meta.length > 0, (x) => x.child(div().px(16).pt(6).text_size(12.5).text_color(c.dim).child(meta.join(" · "))))
        .child(div().px(16).pt(8).child(this.address(url)))
        .child(comment("issue-body", d.author, d.created, d.body))
        .children(d.comments.map((k, i) => comment(`issue-c-${i}`, k.author, k.at, k.body)))
        .when(!!d.lost, (x) => x.child(note(`Its comments could not be fetched: ${d.lost}`, c.blocked)))
        .when(!d.lost && d.count > d.comments.length, (x) => x.child(note(`${d.count - d.comments.length} more on GitHub`))));
  }

  // The address of the pull request or issue shown, as a real link (GitHub in the browser), with its copy button.
  address(url) {
    return h_flex().gap(6).items_center()
      .child(div().id("pr-url").min_w(0).text_size(12).text_color(theme().accent).cursor_pointer().truncate().hover((x) => x.underline())
        .on_click((_e, cx) => openUrl(url, cx)).child(`${url.replace(/^https?:\/\//, "")} ↗`))
      .child(this.copyLink(url));
  }

  // Puts the address of the pull request or issue shown on the clipboard, and says so for a moment.
  copyLink(url) {
    const c = theme(), done = this.copied === url;
    return div().id("pr-copy").flex_none().px(6).rounded(4).cursor_pointer().text_size(11).text_color(done ? c.done : c.dim)
      .hover((el) => el.bg(c.hover).text_color(c.foreground)).tooltip("copy its link")
      .on_click((_e, cx) => {
        cx.write_to_clipboard(url);
        this.copied = url;
        const n = this.copies = (this.copies ?? 0) + 1;
        cx.timer.after(1500, (cx) => { if (n === this.copies) { this.copied = null; cx.notify(); } });
        cx.notify();
      }).child(done ? "copied" : "copy");
  }

  // Which file's diff the top of the pull request view is inside, by its place in the list: its name is drawn over the
  // view's top, where the file's own header has scrolled off (see overview). None once less of the file is left than the
  // name would cover. From the last layout: the height of the part above the diffs, and of each file's card.
  pinnedFile() {
    const y = this.prOverScroll?.offset().y ?? 0, hs = this.prCardH;
    if (!(y > 0) || !this.prAboveH || !hs) return null;
    let top = this.prAboveH;
    for (let i = 0; i < (this.prFiles ?? []).length; i++) {
      const h = hs.get(i);
      if (h == null) return null; // not laid out yet
      top += FILE_GAP;
      if (y <= top) return null;
      if (y < top + h - FILE_HEAD) return this.prFolded.has(this.prFiles[i].path) ? null : i;
      top += h;
    }
    return null;
  }

  // Scrolling doesn't draw this view again by itself, and a whole redraw each time would make it slow: only when the
  // name to show has changed.
  lookPinned(cx) { if (this.pinnedFile() !== this.prPinned || JSON.stringify(this.rowsNear()) !== this.prNear) cx.notify(); }

  // Which rows of each file's diff are in or near the view, as [first, one past the last] by the file's place in the
  // list. Only those are drawn, with empty space of the same height for the rest: every row of a large pull request,
  // built anew on each redraw, took longer than Herdr allows a view, which then stopped redrawing (and could not be
  // closed). In steps of NEAR rows, so a redraw is asked for only when a step is crossed. From the last layout, like
  // pinnedFile; a file not laid out yet draws none until it is, a moment later.
  rowsNear() {
    const y = this.prOverScroll?.offset().y ?? 0, hs = this.prCardH, lh = this.prLH || 24, out = [];
    let top = this.prAboveH || null;
    for (let i = 0; i < (this.prFiles ?? []).length; i++) {
      if (top != null) top += FILE_GAP;
      const at = top == null ? null : Math.floor((y - top - FILE_HEAD) / lh / NEAR);
      out.push(at == null ? [0, 0] : [Math.max(0, (at - 1) * NEAR), Math.max(0, at * NEAR + Math.ceil(SCREEN / lh / NEAR + 2) * NEAR)]);
      const h = hs?.get(i);
      top = top == null || h == null ? null : top + h;
    }
    return out;
  }

  renderPR() {
    if (ISSUE_LINK.test(this.pr.url)) return this.renderIssue();
    const c = theme(), d = this.prData, { url, on, prs } = this.pr;
    // Beside a chat: Close puts it away. In its own window: closes the window.
    const close = (cx) => { if (this.view) { this.pr = null; this.prWide = false; cx.notify(); return; } const id = props()?.overlay; if (id) closeOverlay(id); };
    const btn = (id, label, fn, tip) => div().id(id).flex_none().px(6).rounded(4).cursor_pointer().text_color(c.dim)
      .hover((el) => el.bg(c.hover).text_color(c.foreground)).when(!!tip, (el) => el.tooltip(tip)).on_click((_e, cx) => fn(cx)).child(label);
    const [label, color] = !d ? ["", c.dim] : d.state === "MERGED" ? ["Merged", c.accent] : d.state === "CLOSED" ? ["Closed", c.blocked]
      : d.isDraft ? ["Draft", c.dim] : ["Open", c.done];
    const bar = h_flex().flex_none().h(36).px(12).gap(8).items_center().bg(c.chrome).border_b_1().border_color(c.border).text_size(12)
      .child(div().flex_none().font_semibold().text_color(c.foreground).child(d ? `#${d.number}` : "Pull request"))
      .when(!!d, (el) => el.child(div().flex_none().px(6).rounded(4).border_1().border_color(color).text_color(color).text_size(11).child(label)))
      .child(div().flex_1().min_w(0).truncate().text_color(c.muted).child(d ? `${d.baseRefName} ← ${d.headRefName}` : url))
      .child(btn("pr-reload", this.prBusy ? "…" : "↻", (cx) => { if (!this.prBusy && !this.prActing) { this.prActErr = null; cx.spawn(async (cx) => this.loadPR(cx)); } }, "fetch again"))
      .when(!!this.view, (el) => el.child(btn("pr-wide", this.prWide ? "⤡" : "⤢", (cx) => { this.prWide = !this.prWide; cx.notify(); }, this.prWide ? "the chat beside it again" : "the whole pane")))
      .child(btn("pr-browser", "↗", (cx) => openUrl(url, cx), "open in the browser"))
      // Said in a word and drawn as a button, not a ×: right under the window's own ×, a second one read as closing
      // the window, or as a twin of it.
      .child(div().id("pr-close").flex_none().ml(4).px(8).py(2).rounded(5).border_1().border_color(c.border).cursor_pointer()
        .text_color(c.muted).hover((el) => el.bg(c.hover).text_color(c.foreground)).on_click((_e, cx) => close(cx)).child("Close"));
    const note = (text, col = c.dim) => div().px(16).py(12).text_size(13).text_color(col).child(text);
    if (!d) return v_flex().size_full().bg(c.background).child(bar).child(note(this.prErr ? `GitHub could not be reached: ${this.prErr}` : "Fetching it…", this.prErr ? c.blocked : c.dim));
    // Drawn as the phone page draws it (web/index.html): GitHub's colours for its states, cards with a header strip,
    // round status icons.
    const GH = { ok: "#238636", bad: "#da3633", wait: "#9e6a03", merged: "#8957e5", draft: "#6e7681" };
    const card = (id, el, head = null) => v_flex().id(id).mx(16).mt(12).rounded(10).border_1().border_color(c.border).overflow_hidden().text_size(13)
      .when(!!head, (x) => x.child(h_flex().px(12).py(7).gap(8).items_center().bg(c.chrome).border_b_1().border_color(c.border).text_size(12.5).text_color(c.muted).child(head)))
      .child(el);
    const icon = (k, sym) => div().flex_none().size(24).rounded_full().flex().items_center().justify_center().text_size(11.5).font_semibold()
      .bg(k === "none" ? c.raised : GH[k]).text_color(k === "none" ? c.muted : "#ffffff").child(sym);
    const SYM = { ok: "✓", bad: "✕", wait: "●", none: "–" };
    const status = ([k, title, sub], extra = null, sym = SYM[k], right = null) => h_flex().px(14).py(10).gap(12).items_start().border_b_1().border_color(c.border)
      .child(icon(k, sym))
      .child(v_flex().flex_1().min_w(0).gap(2).child(div().font_semibold().text_color(c.foreground).child(title))
        .when(!!sub, (el) => el.child(div().text_size(12).text_color(c.dim).child(sub))).when(!!extra, (el) => el.child(extra)))
      .when(!!right, (el) => el.child(div().flex_none().child(right)));
    // GitHub's five squares: how much of a file's change is added, how much removed.
    const blocks = (add, del) => {
      const n = add + del, a = n ? Math.round((add / n) * 5) : 0, dl = n ? 5 - a : 0;
      return h_flex().flex_none().gap(1).children([...Array(5)].map((_, i) => div().size(8).rounded(1).bg(i < a ? GH.ok : i < a + dl ? GH.bad : c.raised)));
    };
    const checks = (d.statusCheckRollup ?? []).map(checkResult);
    const failed = checks.filter((x) => x === "bad").length, running = checks.filter((x) => x === "wait").length;
    const known = (prs ?? []).find((p) => p.url === d.url || p.url === url);
    // Its merge controls, as on the phone page: Ready for review on a draft; a stacked one waits for the one below;
    // conflicts, none; an unknown base, none; else the merge, asked twice, red with the rules bypassed. (Update branch is in
    // the conflicts row below.)
    const controls = () => {
      const acting = this.prActing, verb = { squash: "Squash and merge", merge: "Create a merge commit", rebase: "Rebase and merge" }[d.method] ?? "Merge";
      const stacked = d.defaultBranch && d.baseRefName !== d.defaultBranch;
      // As the phone page: grey while something holds it back (checks, a review, branch protection); still clickable.
      const held = failed || running || d.reviewDecision === "CHANGES_REQUESTED" || d.reviewDecision === "REVIEW_REQUIRED" || ["BLOCKED", "BEHIND"].includes(d.mergeStateStatus);
      const below = stacked && (prs ?? []).find((p) => p.head === d.baseRefName);
      // Still being worked out by GitHub (it starts when asked): the old way meanwhile; loadPR looks again shortly.
      const g = d.gate?.state === "UNKNOWN" ? (d.gate.auto ? { ...d.gate, state: "BLOCKED" } : null) : d.gate;
      const ready = g && ["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(g.state); // ready: GitHub would merge it now
      if (this.prReady !== undefined && this.prReady !== ready) this.prConfirm = false; // a confirm asked under other rules goes
      this.prReady = ready;
      if (g && (ready || !g.admin)) this.prAdmin = false; // nothing to bypass, or not allowed: a box ticked before doesn't carry over
      const ask = (kind) => (cx) => { this.prConfirm = kind; this.prActErr = null; cx.notify(); };
      const adminBox = () => h_flex().id("pr-admin").gap(5).items_center().cursor_pointer().text_size(12).text_color(this.prAdmin ? c.blocked : c.dim)
        .on_click((_e, cx) => { this.prAdmin = !this.prAdmin; this.prConfirm = false; cx.notify(); })
        .child(div().size(12).rounded(3).border_1().border_color(this.prAdmin ? c.blocked : c.border).when(this.prAdmin, (x) => x.bg(c.blocked)))
        .child("bypass rules");
      const pill = (id, text, fn, look = "go") => div().id(id).flex_none().px(10).h(26).flex().items_center().rounded(5).text_size(12)
        .when(look === "off", (x) => x.bg(c.hover).text_color(c.dim))
        .when(look !== "off", (x) => x.cursor_pointer().hover((y) => y.opacity(0.85)).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); })
          .bg(look === "danger" ? c.blocked : look === "plain" ? c.hover : c.accent).text_color(look === "plain" ? c.foreground : "#ffffff"))
        .child(text);
      const row = h_flex().gap(8).items_center().flex_wrap().pt(4);
      const main = g?.auto ? [div().text_size(12).text_color(c.done).child(`● Auto-merge on · ${g.auto.toLowerCase()}`),
          ...(g.auto_off ? [pill("pr-auto-off", acting === "auto-off" ? "Turning off…" : "Disable auto-merge", (cx) => this.prAct("auto-off", cx), acting ? "off" : "plain")] : [])]
        : d.isDraft ? [pill("pr-ready", acting === "ready" ? "…" : "Ready for review", (cx) => this.prAct("ready", cx), acting ? "off" : "plain")]
        : !d.defaultBranch ? [pill("pr-merge", this.prBusy ? verb : `${verb} · base unknown, ↻`, null, "off")]
        : stacked ? [pill("pr-merge", below ? `Merge #${below.number} first` : `${verb} → ${d.baseRefName}`, null, "off")]
        : d.mergeable === "CONFLICTING" ? [pill("pr-merge", verb, null, "off")]
        // The button that was clicked stays where it was, greyed, and Confirm comes beside it: Confirm works at once,
        // and a double-click's second click lands on nothing.
        : this.prConfirm === "auto" ? [pill("pr-auto", "Enable auto-merge", null, "off"),
          pill("pr-auto-go", acting === "auto" ? "Turning on…" : "Confirm auto-merge", (cx) => this.prAct("auto", cx), acting ? "off" : "go"),
          pill("pr-merge-cancel", "Cancel", (cx) => { this.prConfirm = false; cx.notify(); }, "plain")]
        : this.prConfirm ? [pill("pr-merge", g && !ready ? "Bypass rules and merge" : verb, null, "off"),
          pill("pr-merge-go", acting === "merge" ? "Merging…" : `Confirm ${this.prAdmin ? "bypass" : verb.toLowerCase()}`,
            (cx) => this.prAct("merge", cx), acting ? "off" : this.prAdmin ? "danger" : "go"),
          pill("pr-merge-cancel", "Cancel", (cx) => { this.prConfirm = false; cx.notify(); }, "plain")]
        // GitHub would merge it now: the merge alone, nothing to bypass.
        : g && ready ? [pill("pr-merge", verb, ask(true), "go")]
        // Blocked or behind, as GitHub shows it: no merge; auto-merge if it can be turned on; the bypass only for someone
        // allowed it, and then the button says what it does.
        : g ? [this.prAdmin ? pill("pr-merge", "Bypass rules and merge", ask(true), "danger")
            : g.auto_on ? pill("pr-auto", "Enable auto-merge", ask("auto"), "go") : pill("pr-merge", verb, null, "off"),
          ...(g.admin ? [adminBox()] : [])]
        // GitHub couldn't say: as before, grey while held back, the bypass beside it.
        : [pill("pr-merge", verb, ask(true), this.prAdmin ? "danger" : held ? "plain" : "go"), adminBox()];
      return v_flex().gap(4)
        .child(row.children(main))
        .when(!!this.prActErr && !["update", "approve"].includes(this.prErrOf), (x) => x.child(div().text_size(12).text_color(c.blocked).child(this.prActErr)));
    };
    const runs = (d.statusCheckRollup ?? []).map((k) => ({ name: k.name ?? k.context ?? "check", flow: k.workflowName, res: checkResult(k) }))
      .sort((a, b) => ({ bad: 0, wait: 1, ok: 2 }[a.res] - { bad: 0, wait: 1, ok: 2 }[b.res]));
    const sub = (k, text, sym = SYM[k]) => h_flex().gap(6).text_size(12).child(div().flex_none().w(12).text_color(k === "ok" ? c.done : k === "bad" ? c.blocked : c.dim).child(sym))
      .child(div().flex_1().min_w(0).truncate().text_color(c.muted).child(text));
    const checkList = runs.length ? v_flex().pt(4).gap(2)
      .child(div().id("pr-checks-fold").text_size(12).text_color(c.accent).cursor_pointer().hover((x) => x.underline())
        .on_click((_e, cx) => { this.prChecksOpen = !this.prChecksOpen; cx.notify(); })
        .child(`${runs.length} check${runs.length > 1 ? "s" : ""} ${this.prChecksOpen ? "▴" : "▾"}`))
      .when(!!this.prChecksOpen, (x) => x.children(runs.map((r) => sub(r.res, r.flow && r.flow !== r.name ? `${r.name} · ${r.flow}` : r.name)))) : null;
    const reviews = d.latestReviews ?? [];
    const reviewList = reviews.length || known?.review === "passed" ? v_flex().pt(4).gap(2)
      .children(reviews.map((v) => sub(v.state === "APPROVED" ? "ok" : v.state === "CHANGES_REQUESTED" ? "bad" : "none", v.author?.login ?? "someone", v.state === "APPROVED" || v.state === "CHANGES_REQUESTED" ? undefined : "💬")))
      .when(known?.review === "passed", (x) => x.child(sub("ok", "reviewer agent"))) : null;
    // Your approving review, where GitHub would take one (not your own pull request, not approved by you already), at
    // the review row's end. Asked twice, as the merge is: Approve stays where it was, greyed, with Confirm beside
    // it, so Confirm works at once and a double-click's second click lands on nothing.
    const lite = (id, text, fn, go) => div().id(id).flex_none().px(10).h(26).flex().items_center().rounded(5).text_size(12)
      .when(!fn, (x) => x.bg(c.hover).text_color(c.dim))
      .when(!!fn, (x) => x.cursor_pointer().hover((y) => y.opacity(0.85)).bg(go ? c.accent : c.hover).text_color(go ? "#ffffff" : c.foreground)
        .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }))
      .child(text);
    const approve = !d.gate?.approve ? null
      : this.prActing === "approve" ? lite("pr-approve", "Approving…")
      : this.prApprove && !this.prActing ? h_flex().gap(6)
        .child(lite("pr-approve-go", "Confirm approve", (cx) => this.prAct("approve", cx), true))
        .child(lite("pr-approve-cancel", "Cancel", (cx) => { this.prApprove = false; cx.notify(); }))
        .child(lite("pr-approve", "Approve"))
      : lite("pr-approve", "Approve", this.prActing ? null : (cx) => { this.prApprove = true; this.prActErr = null; cx.notify(); });
    const approveErr = this.prActErr && this.prErrOf === "approve" ? div().text_size(12).text_color(c.blocked).child(this.prActErr) : null;
    const files = d.files ?? [];
    // Each file's changes under the Files list, as on the phone page: one card per file, a header that folds it (a big
    // one, or any past the first thousand lines, starts folded so the view stays quick), then its lines with
    // old and new numbers, added and removed lines tinted and the words that changed marked.
    const folded = this.prFolded, dfiles = this.prFiles, shown = this.prShown;
    // GitHub's diff colours (its dark theme's, as see-through tints so a light theme works too), in the terminal's font.
    const GD = { add: "#2ea04326", addNum: "#3fb9504d", addWord: "#2ea04380", addMark: "#3fb950",
      del: "#f8514926", delNum: "#f851494d", delWord: "#f8514980", delMark: "#f85149", hunk: "#388bfd1a", hunkNum: "#388bfd33", none: "#6e768114" };
    // Split or unified, as last picked (in shared state, so every PR view keeps it).
    const split = shared("drovr-diff-split") === true;
    const mono = String(settings()?.font_family || "JetBrains Mono"), fs = Math.round((Number(settings()?.font_size) || 14) * 0.86 * 10) / 10;
    const LH = Math.round(fs * 1.7);
    const num = (n, bg) => div().w(48).flex_none().h_full().flex().items_center().justify_end().pr(10).text_color(c.dim).when(!!bg, (x) => x.bg(bg))
      .child(n === "" || n == null ? "" : String(n));
    const STATUS = { added: ["Added", GH.ok], deleted: ["Deleted", GH.bad], renamed: ["Renamed", GH.draft] };
    const lineText = (r) => {
      if (!r.mark) return div().pr(16).child(r.text || " ");
      const [a, b] = r.mark;
      return h_flex().pr(16).child(div().child(r.text.slice(0, a)))
        .child(div().rounded(3).bg(r.kind === "+" ? GD.addWord : GD.delWord).child(r.text.slice(a, b))).child(div().child(r.text.slice(b)));
    };
    // A run of lines left out, as GitHub offers it: ↓ 20 more after the change above, ↑ 20 more before the one below,
    // or all of them (a short run, only that).
    const gapLine = (r) => {
      const f = r.file, fi = dfiles.indexOf(f), n = r.to == null ? null : r.to - r.from + 1;
      const pick = (dir, label) => div().id(`pr-gap-${fi}-${r.from}-${dir}`).cursor_pointer().hover((x) => x.text_color(c.foreground).underline())
        .on_click((_e, cx) => this.expandGap(f, r, dir, cx)).child(label);
      return h_flex().h(LH).items_center().bg(GD.hunk).text_color(c.accent).child(num("", GD.hunkNum)).child(num("", GD.hunkNum)).child(div().w(22).flex_none())
        .child(r.busy ? div().text_color(c.dim).child("…") : h_flex().gap(16)
          .children(n === null ? [pick("down", "↓ More")] : n <= GAP ? [pick("all", `↕ ${n} line${n > 1 ? "s" : ""}`)]
            // All of a long run at once (a lockfile's thousands) would stall the view: 20 at a time, then.
            : [r.from > 1 ? pick("down", "↓") : null, n <= ALL ? pick("all", `↕ ${n} lines`) : div().text_color(c.dim).child(`${n} lines`), pick("up", "↑")].filter(Boolean)))
        .when(!!r.err, (x) => x.child(div().pl(12).text_color(c.blocked).truncate().child(r.err)));
    };
    const line = (r) => {
      if (r.kind === "gap") return gapLine(r);
      const add = r.kind === "+", del = r.kind === "-", hunk = r.kind === "@", quiet = hunk || r.kind === "note";
      const side = add ? GD.addNum : del ? GD.delNum : hunk ? GD.hunkNum : null;
      return h_flex().h(LH).items_center().text_color(quiet ? c.dim : c.foreground)
        .when(add, (x) => x.bg(GD.add)).when(del, (x) => x.bg(GD.del)).when(hunk, (x) => x.bg(GD.hunk))
        .child(num(quiet ? "" : r.o, side)).child(num(quiet ? "" : r.n, side))
        // The + or − in a column of its own, in its colour, as GitHub sets it.
        .child(div().w(22).flex_none().text_center().text_color(add ? GD.addMark : del ? GD.delMark : c.dim).child(add ? "+" : del ? "−" : ""))
        .child(quiet ? div().pr(16).child(r.text) : lineText(r));
    };
    // Split: one side of a pair, the old line's number on the left, the new one's on the right; nothing there, a grey.
    // (each side's width set, wide enough for the longest line: see fileDiff)
    const half = (r, left, w) => {
      if (!r) return div().w(w).flex_none().h_full().bg(GD.none);
      const add = r.kind === "+", del = r.kind === "-", side = add ? GD.addNum : del ? GD.delNum : null;
      return h_flex().w(w).flex_none().h_full().items_center().overflow_hidden().when(add, (x) => x.bg(GD.add)).when(del, (x) => x.bg(GD.del))
        .child(num(left ? r.o : r.n, side))
        .child(div().w(22).flex_none().text_center().text_color(add ? GD.addMark : del ? GD.delMark : c.dim).child(add ? "+" : del ? "−" : ""))
        .child(lineText(r));
    };
    const pairLine = (w) => (p) => (p.kind !== "pair" ? line(p) : h_flex().h(LH).items_center().text_color(c.foreground)
      .child(half(p.l, true, w)).child(div().w(1).h_full().flex_none().bg(c.border)).child(half(p.r, false, w)));
    // A line's width in columns: CJK, emoji and the like take two in a terminal font.
    const cols = (t) => { let n = 0; for (const ch of t ?? "") n += ch.codePointAt(0) >= 0x1100 ? 2 : 1; return n; };
    // A file's header: its name, and what it adds and removes; a click folds the file. pinned: the one at the view's top.
    const fileHead = (f, i, shut, pinned = false) => {
      const parts = (f.status === "renamed" && f.from ? `${f.from} → ${f.path}` : f.path).split("/"), name = parts.pop();
      return h_flex().id(`pr-fh-${i}${pinned ? "-top" : ""}`).h(FILE_HEAD).px(12).gap(10).items_center().bg(c.chrome).cursor_pointer().hover((x) => x.bg(c.hover))
        .when(!shut, (x) => x.border_b_1().border_color(c.border))
        .on_click((_e, cx) => {
          if (shut) folded.delete(f.path); else folded.add(f.path);
          cx.notify();
          // Folded from the name at the top: to the file's card, now far above, not to whatever came up from below.
          if (pinned) cx.spawn(async (cx) => { await cx.sleep(30); this.prOverScroll?.scroll_to_item(1 + i); cx.notify(); });
        })
        .child(div().flex_none().w(12).text_size(11).text_color(c.dim).child(shut ? "▶" : "▼"))
        .child(h_flex().flex_1().min_w(0).font_family(mono).text_size(fs)
          .child(div().min_w(0).truncate().text_color(c.dim).child(parts.length ? `${parts.join("/")}/` : ""))
          .child(div().flex_none().font_semibold().text_color(c.foreground).child(name)))
        .when(!!STATUS[f.status], (x) => x.child(div().flex_none().px(7).py(1).rounded_full().text_size(11).font_semibold().text_color("#ffffff").bg(STATUS[f.status][1]).child(STATUS[f.status][0])))
        .child(h_flex().flex_none().gap(6).items_center().text_size(12).font_semibold()
          .child(div().text_color(GD.addMark).child(`+${f.add}`)).child(div().text_color(GD.delMark).child(`−${f.del}`)).child(blocks(f.add, f.del)));
    };
    const fileDiff = (f, i, near) => {
      // (a file's split rows are made once per fetch, prFiles being made anew, and only once it is open: every file's
      // at once, on the click on Split, was more than one drawing has time for)
      const shut = folded.has(f.path), all = shut ? [] : split ? (f.split ??= splitRows(f.rows)) : f.rows;
      const upto = shown[f.path] ?? PR_STEP, part = all.slice(0, upto);
      // (kept until the rows or how many show change: measuring every line on every redraw was part of the cost)
      const lk = `${split}:${f.rows.length}:${part.length}`;
      if (!shut && f.longestFor !== lk) [f.longestFor, f.longest] = [lk, (split ? f.rows : part).reduce((m, r) => Math.max(m, split ? cols(r.text) : (r.text ?? "").length), 0)];
      const longest = shut ? 0 : f.longest; // (a folded file draws no lines: not measured until it is opened)
      const [from, to] = (near[i] ?? [0, 0]).map((n) => Math.min(n, part.length));
      const space = (n) => div().flex_none().h(n * LH);
      // Split: each side as wide as the longest line and a margin (a side clips what passes its edge), so both scroll
      // together and pairs stay side by side.
      const sideW = Math.round(Math.max(300, longest * fs * 0.62 * 1.15 + 110));
      const wide = split ? 2 * sideW + 1 : Math.max(300, longest * fs * 0.62 + 140);
      return v_flex().id(`pr-fd-${i}`).mx(16).mt(FILE_GAP).rounded(8).border_1().border_color(c.border).overflow_hidden().bg(c.background)
        .on_size_change(({ height }, cx) => { (this.prCardH ??= new Map()).set(i, height / (Number(settings()?.zoom) || 1)); this.lookPinned(cx); })
        .child(fileHead(f, i, shut))
        .when(!shut, (x) => x.child(div().id(`pr-fx-${i}`).w_full().overflow_x_scrollbar()
            .child(v_flex().min_w(wide).py(4).font_family(mono).text_size(fs).whitespace_nowrap()
              .children(f.rows.length ? [space(from), ...part.slice(from, to).map(split ? pairLine(sideW) : line), space(part.length - to)]
                : [line({ kind: "note", text: "No text changes" })])))
          .when(all.length > upto, (x) => x.child(div().id(`pr-fm-${i}`).h(36).flex().items_center().justify_center().border_t_1().border_color(c.border)
            .bg(GD.hunk).text_size(12).text_color(c.accent).cursor_pointer().hover((y) => y.bg(GD.hunkNum))
            .on_click((_e, cx) => { shown[f.path] = upto + PR_STEP; cx.notify(); })
            .child(`Show ${Math.min(PR_STEP, all.length - upto)} more of ${all.length - upto} lines`))));
    };
    const fileDiffs = () => {
      this.prLH = LH;
      const near = this.rowsNear();
      this.prNear = JSON.stringify(near);
      const out = dfiles.map((f, i) => fileDiff(f, i, near));
      if (d.diff_cut) out.push(div().px(16).pt(10).text_size(12).text_color(c.dim).child("… the rest is cut: ↗ opens all of it on GitHub"));
      if (d.diff_error) out.push(div().px(16).pt(10).text_size(12).text_color(c.blocked).child(`The diff could not be fetched: ${d.diff_error}`));
      return out;
    };
    // A file picked in the Files list opens and its card's top comes into view. The scroll can only reveal a child with
    // the least movement, which for a card taller than the screen below it shows the card's end; from the bottom, though,
    // revealing it scrolls up to its top. So: to the last card, then to this one. (Each card is a direct child of the
    // overview's scroll, after the one box above them.) One past the diff's cut: on GitHub.
    const goFile = (path, cx) => {
      const at = dfiles.findIndex((f) => f.path === path);
      if (at < 0) { openUrl(`${d.url ?? url}/files`, cx); return; }
      folded.delete(path);
      const above = 1; // the box of everything above the diffs
      cx.notify();
      cx.spawn(async (cx) => {
        await cx.sleep(30); this.prOverScroll?.scroll_to_item(above + dfiles.length - 1); cx.notify();
        await cx.sleep(60); this.prOverScroll?.scroll_to_item(above + at); cx.notify();
      });
    };
    // The part above the diffs, in one box so that its height is known (see pinnedFile).
    const above = () => v_flex().id("pr-above").flex_none()
      .on_size_change(({ height }, cx) => { this.prAboveH = height / (Number(settings()?.zoom) || 1); this.lookPinned(cx); })
      .child(v_flex().px(16).pt(14).gap(8)
        .child(div().text_size(19).font_semibold().text_color(c.foreground).child(`${d.title}  `).child(div().text_color(c.dim).child(`#${d.number}`)))
        .child(h_flex().gap(6).flex_wrap().items_center().text_size(12.5).text_color(c.muted)
          .child(h_flex().flex_none().px(10).py(3).gap(5).rounded_full().bg(d.state === "MERGED" ? GH.merged : d.state === "CLOSED" ? GH.bad : d.isDraft ? GH.draft : GH.ok)
            .text_color("#ffffff").font_semibold().child(`${d.state === "MERGED" ? "⮌ Merged" : d.state === "CLOSED" ? "✕ Closed" : d.isDraft ? "◌ Draft" : "⬤ Open"}`))
          .child(div().flex_none().px(6).py(1).rounded(6).bg(c.raised).font_family("monospace").text_size(12).text_color(c.accent).child(d.baseRefName))
          .child("←")
          .child(div().flex_none().px(6).py(1).rounded(6).bg(c.raised).font_family("monospace").text_size(12).text_color(c.accent).child(d.headRefName)))
        .child(this.address(d.url ?? url)))
      .when(!!d.body, (el) => el.child(card("pr-desc", div().px(14).py(10)
        .child(this.ctrlLinks("pr-desc-md", TextView.markdown("pr-desc-md", mdLinked(d.body, prs ?? [])).selectable(true), (u, cx) => openLink(u, cx, on, prs))),
        div().font_semibold().text_color(c.foreground).child(d.author?.login ?? ""))))
      .when(d.state === "OPEN", (el) => el.child(card("pr-status", v_flex()
        .child(status(!checks.length ? ["none", "No checks"] : failed ? ["bad", "Checks failing", `${failed} failing${running ? `, ${running} running` : ""}`]
          : running ? ["wait", "Checks running", `${running} of ${checks.length}`] : ["ok", "Checks passed"], checkList))
        .child(status(d.reviewDecision === "APPROVED" ? ["ok", "Approved"] : d.reviewDecision === "CHANGES_REQUESTED" ? ["bad", "Changes requested"]
          : known?.review === "passed" ? ["ok", "Reviewer agent passed it"] : d.reviewDecision === "REVIEW_REQUIRED" ? ["wait", "Review required"] : ["none", "No review required"],
          approveErr ? v_flex().gap(2).children([reviewList, approveErr].filter(Boolean)) : reviewList, undefined, approve))
        // Behind its base: said here, with GitHub's Update branch at the row's end, as GitHub sets it; not with
        // conflicts, which an agent has to rebase away.
        .child(status([...(d.mergeable === "CONFLICTING" ? ["bad", "Conflicts"] : d.mergeable === "MERGEABLE" ? ["ok", "No conflicts"] : ["none", "Checking for conflicts"]),
          d.behind ? `${d.behind} commit${d.behind > 1 ? "s" : ""} behind ${d.baseRefName}` : undefined],
          // An update's failure under it, here, not by the merge buttons where it would read as the merge's.
          this.prActErr && this.prErrOf === "update" ? div().text_size(12).text_color(c.blocked).child(this.prActErr) : null,
          d.mergeable === "MERGEABLE" || d.mergeable === "CONFLICTING" ? undefined : "?",
          d.behind && d.mergeable !== "CONFLICTING" ? ((busy) => div().id("pr-update").px(10).h(26).flex().items_center().rounded(5).text_size(12)
            .when(!!busy, (x) => x.bg(c.hover).text_color(c.dim))
            .when(!busy, (x) => x.cursor_pointer().hover((y) => y.opacity(0.85)).bg(c.hover).text_color(c.foreground)
              .on_click((_e, cx) => { cx.stop_propagation(); this.prAct("update", cx); }))
            .child(this.prActing === "update" ? "Updating…" : "Update branch"))(this.prActing) : null))
        .child(div().px(14).py(10).child(controls())))))
      .child(h_flex().px(16).pt(20).gap(8).items_center().text_size(14).font_semibold().text_color(c.foreground)
        .child("Files").child(div().text_color(c.dim).font_normal().child(String(files.length)))
        .child(div().text_size(12.5).text_color(c.done).child(`+${d.additions}`)).child(div().text_size(12.5).text_color(c.blocked).child(`−${d.deletions}`))
        .when(dfiles.length > 0, (x) => x.child(div().flex_1()).child(h_flex().flex_none().p(2).gap(2).rounded(6).border_1().border_color(c.border).text_size(12).font_normal()
          .children([["pr-diff-unified", "Unified", false], ["pr-diff-split", "Split", true]].map(([id, label, v]) => div().id(id).px(8).py(1).rounded(4)
            .when(split === v, (y) => y.bg(c.hover).text_color(c.foreground)).when(split !== v, (y) => y.text_color(c.dim).cursor_pointer().hover((z) => z.text_color(c.foreground))
              .on_click((_e, cx) => { setShared("drovr-diff-split", v); cx.notify(); }))
            .child(label))))))
      .child(card("pr-files", v_flex().py(2).children(files.map((f, i) => {
        const parts = f.path.split("/"), name = parts.pop();
        // A click goes to the file in the diff.
        return h_flex().id(`pr-file-${i}`).px(12).py(5).gap(8).items_center().text_size(12.5).cursor_pointer().hover((x) => x.bg(c.hover))
          .when(i < files.length - 1, (x) => x.border_b_1().border_color(c.border))
          .on_click((_e, cx) => goFile(f.path, cx))
          .child(h_flex().flex_1().min_w(0).child(div().min_w(0).truncate().text_color(c.dim).child(parts.length ? `${parts.join("/")}/` : "")).child(div().flex_none().text_color(c.foreground).child(name)))
          .child(div().flex_none().text_color(c.done).child(`+${f.additions}`)).child(div().flex_none().text_color(c.blocked).child(`−${f.deletions}`))
          .child(blocks(f.additions, f.deletions));
      })).when(!files.length, (x) => x.child(div().px(12).py(6).text_color(c.dim).child("none")))));
    const overview = () => {
      const at = this.prPinned = this.pinnedFile();
      const look = (cx) => cx.timer.after(20, (cx) => this.lookPinned(cx)); // after the scroll has been laid out
      return v_flex().relative().flex_1().min_h(0)
        .on_scroll_wheel((_e, cx) => look(cx)).on_window_mouse_move((_e, cx) => this.lookPinned(cx)) // (the second: the scrollbar dragged)
        .child(v_flex().id("pr-overview").flex_1().min_h(0).overflow_y_scrollbar().pb(16).when(!!this.prOverScroll, (x) => x.track_scroll(this.prOverScroll))
          .child(above()).children(fileDiffs()))
        .when(at !== null, (x) => x.child(div().absolute().top(0).left(16).right(16).border_x(1).border_color(c.border).child(fileHead(dfiles[at], at, false, true))));
    };
    return v_flex().size_full().bg(c.background).child(bar).child(overview());
  }

  // The orchestrator dialog's title bar: what it is and whose, the Chat | Terminal switch, and ×.
  renderBar() {
    const c = theme(), { on, mode, machine } = this.bar;
    const control = (id) => div().id(id).flex_none().cursor_pointer().on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    const seg = (m, label) => control(`orch-${m}`).px(8).h(20).flex().items_center().rounded(5)
      .text_color(m === mode ? c.foreground : c.dim).when(m === mode, (el) => el.bg(c.selected)).hover((el) => el.bg(c.hover))
      .on_click(() => { if (m !== mode) popOrchestrator(on, m); }).child(label);
    return h_flex().id("drovr-orch-bar").size_full().px(10).gap(8).items_center().bg(c.chrome)
      .border_b_1().border_color(c.border).text_size(12)
      .child(div().flex_none().text_color(c.accent).child("✦"))
      .child(div().flex_none().font_semibold().text_color(c.foreground).child("Orchestrator"))
      .child(div().flex_none().text_color(c.muted).child(machine))
      .child(h_flex().pl(8).gap(2).child(seg("chat", "Chat")).child(seg("terminal", "Terminal")))
      .child(div().flex_1())
      .child(control("orch-close").px(6).rounded(4).text_color(c.dim).hover((el) => el.bg(c.hover).text_color(c.foreground))
        .on_click(() => { const id = props()?.overlay; if (id) closeOverlay(id); }).child("×"));
  }

  // A Shells or + click: on another machine it may wait for its home folder, so the outcome is shown from a spawn.
  shellClick(fn, on, cx) {
    cx.spawn(async (cx) => {
      try { await fn(on); this.said = null; } catch (e) { this.said = `shells: ${e?.message ?? e}`; }
      cx.notify();
    });
  }

  render(cx) {
    this.selDrawn = false; // set by the text that holds the selection, if it is drawn this time (see picks)
    asked = {};
    if (this.view) return this.renderView(cx);
    if (this.footer) return this.renderFooter();
    if (this.home) return div().size_full().bg(theme().background);
    if (this.bar) return this.renderBar();
    if (this.pr) return this.renderPR();
    const c = theme();
    const here = focused()?.tab; // the open task's row is lit while its tab is the shown one
    const orchs = orchestrators();
    const all = this.tasks.map((t) => ({ ...t, key: `${t.on ?? ""}:${t.id}` }));
    // Which machines' tasks show, and whether each has a section of its own: your choice, kept across restarts.
    // "" is this computer, listed first.
    const mkey = (on) => on ?? "";
    const machineList = [...new Set([...all.map((t) => mkey(t.on)), ...orchs.map((o) => mkey(o.on))])]
      .sort((a, b) => (a !== "") - (b !== "") || a.localeCompare(b));
    // Every machine there is hidden (the one left shown went offline): show them all rather than nothing.
    const hid = shared("drovr-hide-machines") ?? [];
    const hidden = new Set(machineList.every((m) => hid.includes(m)) ? [] : hid);
    const byMachine = !!shared("drovr-by-machine") && machineList.length > 1;
    const shownAll = all.filter((t) => !hidden.has(mkey(t.on)));
    const machineName = (m) => m || LOCAL.name || "this computer";
    // Machines to open shells on: this computer always, and every other machine Herdr reaches and has the layout of
    // (while it loads, its Shells space isn't known yet, and a click would make a second one). Not hidden with its
    // tasks, and nor is its orchestrator: hiding a machine's tasks isn't hiding its shells or its orchestrator (which
    // then looked lost), and a hidden machine may have no chip left to unhide it.
    const layouts = machines();
    const launchMachines = [...new Set(["", ...layouts.filter((m) => m.layout === "ready").map((m) => mkey(m.name)), ...orchs.map((o) => mkey(o.on))])]
      .sort((a, b) => (a !== "") - (b !== "") || a.localeCompare(b));
    const shellsReady = (m) => { const l = layouts.find((x) => mkey(x.name) === m); return l ? l.layout === "ready" : m === ""; };
    if (!checking()) launchMachines.forEach((m) => m && shellsReady(m) && askHome(m)); // ahead, so the first + needn't wait
    const btn = (el) => el.flex_none().px(8).py(4).rounded(6).border_1().border_color(c.border).bg(c.background)
      .text_size(12).text_color(c.foreground).cursor_pointer().hover((x) => x.bg(c.hover));
    const tasks = shownAll.filter((t) => t.mark !== "parked");
    // Done for over a day (nothing new from it since): folded away, still there to unfold.
    const stale = (t) => t.stale;

    // A pull request in one of three colours. Green: nothing but your merge stands before it. Red: something to fix
    // (conflicts, failing checks, changes asked for), approved or not. Dim: waiting on something else (checks
    // running, a review, the one below it). Conflicts alone don't make it red: they are the branch behind main, which
    // you sort out when you merge. ✓: the task's reviewer passed it. Struck through: merged or closed.
    // Folded, a task shows just a dot per open one; open, their numbers (and repos, when in several).
    const prColor = (p) => (!OPEN(p) ? c.dim : p.checks === "fail" || p.review === "changes" ? c.blocked
      : !p.wait || p.wait === "draft" || p.wait === "conflicts" ? c.done : c.dim);
    const repoOf = (p) => p.url.split("/pull/")[0].split("/").pop();
    const dots = (ps) => h_flex().gap(3).items_center().children(ps.slice(0, 12).map((p) => div().w(6).h(6).rounded(3).bg(prColor(p))))
      .when(ps.length > 12, (x) => x.child(div().text_size(10).text_color(c.dim).child(`+${ps.length - 12}`)));
    // Whether the numbers fit on one line of the row: about 7 px a character at this size, 10 between, 16 indent.
    const label = (t, p) => `${new Set((t.prs ?? []).map(repoOf)).size > 1 ? repoOf(p) : ""}#${p.number}${OPEN(p) && p.review === "passed" ? "✓" : ""}`;
    const oneLine = (t, ps) => ps.reduce((w, p) => w + label(t, p).length * 7 + 10, 0) <= (this.width ?? 280) - 16 - 20;
    // A pull request or issue, from its number or from a link in the summary: beside the task's chat when the task is
    // open in this window; otherwise its own window. Any other link: the browser.
    const beside = (t, url, cx) => {
      if (!SHOWN_LINK(url) || !place(t)) { openLink(url, cx, t.on ?? null, t.prs); return; }
      askPR(t, url);
      this.openTask(t);
      if (this.said) { setShared(`drovr-showpr-done:${t.on ?? ""}:${t.id}`, shared(`drovr-showpr:${t.on ?? ""}:${t.id}`)?.at); popPR(url.replace(/\/$/, ""), t.on ?? null, t.prs); }
    };
    // A click on one of those: there, or to the browser when Ctrl was held or it was a middle click, which leaves the
    // row as it is (see the row's own click).
    const follow = (t, url, cx, browser = false) => {
      this.linked = Date.now(); cx.stop_propagation();
      if (browser) { this.awayAt = Date.now(); openUrl(url, cx); } else beside(t, url, cx);
    };
    const links = (t, id, text) => this.ctrlLinks(id, TextView.markdown(id, text), (url, cx) => follow(t, url, cx), (url, cx) => follow(t, url, cx, true));
    const pr = (t, p) => div().id(`pr-${t.key}-${p.url}`).flex_none().cursor_pointer().text_size(12)
      .text_color(prColor(p))
      .when(!OPEN(p), (el) => el.line_through())
      .hover((el) => el.underline())
      .tooltip([p.state, OPEN(p) && p.review === "passed" && "review passed", p.wait !== p.state && p.wait].filter(Boolean).join(", "))
      .on_click((e, cx) => follow(t, p.url, cx, withCtrl(e)))
      .on_mouse_up("middle", (_e, cx) => follow(t, p.url, cx, true))
      .child(label(t, p));
    // A small, plain button for what is rarely done.
    const quiet = (id, text, color, fn) => div().id(id).flex_none().px(7).py(1).rounded(4).bg(c.hover).cursor_pointer().text_size(11).text_color(color)
      .hover((el) => el.bg(c.selected)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.linked = Date.now(); cx.stop_propagation(); fn(cx); }).child(text);
    // The whole word is the target, not just its text: padding all round, and the press is kept from the row.
    const word = (id, text, fn) => div().id(id).flex_none().px(6).py(2).rounded(4).cursor_pointer().text_size(11).text_color(c.accent)
      .hover((el) => el.bg(c.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.linked = Date.now(); cx.stop_propagation(); fn(cx); }).child(text);
    const need = tasks.filter((t) => stage(t) === "you");
    const seen = shared("drovr-seen") ?? {};
    // News since you last looked (tasks start as seen when drovr first hears of them, so nothing starts bold).
    const unseen = (t) => latest(t) > (seen[t.key] ?? Infinity);
    // Repos with something that needs you come first.
    // A repo on two machines is two groups, each named with its machine once more than one machine has tasks.
    const where = (t) => `${t.repo_name}\n${t.on ?? ""}`;
    // In a machine's own section, or with one machine shown, the tag would only repeat it.
    const machinesShown = !byMachine && new Set(shownAll.map((t) => mkey(t.on))).size > 1;
    const needs = (repo) => need.some((t) => where(t) === repo);

    // Tasks on another machine carry its name in a small tag; this computer's go untagged.
    const onMachine = (on) => div().flex_none().px(5).rounded(4).bg(c.hover).text_size(10).text_color(c.muted).child(on);
    const row = (t) => {
      const st = stage(t);
      const mine = st === "you" || st === "merge";
      const fresh = unseen(t);
      const shown = here === place(t)?.tab;
      const open = this.open === t.key;
      const s = t.status ?? {};
      const line = t.error ? `status failed: ${t.error}`
        // While an agent works, what it does now says more than the ask it is answering.
        : blocked(t) ? `${t.doing.split(" ")[0]} is asking something — open it to answer`
        : working(t) && (t.mark === "" || t.mark === "waiting" || t.behind) ? `${t.doing}${t.doing.endsWith(" finished") ? " — reading…" : "…"}`
        : brief(s.ask) || "no status yet";
      // Only what shows of the line counts: folded, it is cut at the row's width (about 6.7 px a character at this
      // size), and a number past the cut names nothing. One named with its repo only stands for that repo's.
      const seen = open ? "" : line.slice(0, Math.max(0, Math.floor(((this.width ?? 280) - 16 - 20) / 6.7) - 1));
      const said = [...seen.matchAll(/([\w.-]+)?#(\d+)/g)].map((m) => ({ repo: m[1], n: Number(m[2]) }));
      const named = (p) => said.some((x) => x.n === p.number && (!x.repo || x.repo === repoOf(p)));
      // The line with the numbers in it as links, like the summary's. Folded it is cut at the row's width, which Markdown
      // can't be: there it is laid out in pieces, linking only the numbers that show; what follows the last is cut.
      // A number two of its repos share is left as text, as there is no telling which is meant.
      const lineOf = () => {
        if (open) return links(t, `line-${t.key}`, linked(line, t.prs, t.status?.refs));
        // Nearer to what really fits (5.8 px a character) than `seen`, which errs short so that no number goes missing.
        const fits = line.slice(0, Math.max(0, Math.floor(((this.width ?? 280) - 16 - 20) / 5.8)));
        const parts = [];
        let at = 0;
        for (const m of fits.matchAll(/([\w.-]+)?#(\d+)\b/g)) {
          const p = namedPR(t.prs, m[1], m[2]);
          if (!p || /\d/.test(line[m.index + m[0].length] ?? "")) continue; // or the cut is inside the number
          if (m.index > at) parts.push(line.slice(at, m.index));
          parts.push({ text: m[0], p, i: parts.length });
          at = m.index + m[0].length;
        }
        if (!parts.length) return line;
        const keep = (text) => text.replace(/^ | $/g, "\u00a0"); // a piece's own outer space would be dropped
        return h_flex().w_full().overflow_hidden().whitespace_nowrap()
          .children(parts.map((x) => (typeof x === "string" ? div().flex_none().child(keep(x))
            : div().id(`line-${t.key}-${x.i}`).flex_none().cursor_pointer().text_color(c.accent).hover((el) => el.underline())
              .on_click((e, cx) => follow(t, x.p.url, cx, withCtrl(e)))
              .on_mouse_up("middle", (_e, cx) => follow(t, x.p.url, cx, true)).child(x.text))))
          .when(at < line.length, (el) => el.child(div().flex_1().min_w(0).truncate().child(keep(line.slice(at)))));
      };
      // Open: its open PRs, and the merged and closed ones folded into one count (a long task had a hundred, struck
      // through) that opens them. Shut: only the open ones the line doesn't already name, or that are in trouble.
      const done = open ? (t.prs ?? []).filter((p) => !OPEN(p)) : [];
      const showDone = open && !!this.doneShown?.has(t.key);
      const prs = (t.prs ?? []).filter((p) => (open ? OPEN(p) || showDone : OPEN(p) && (!named(p) || prColor(p) === c.blocked)));
      const merged = done.filter((p) => p.state === "merged").length, closed = done.length - merged;
      const doneWord = done.length ? word(`done-${t.key}`, showDone ? "hide finished ▴"
        : `${[merged && `${merged} merged`, closed && `${closed} closed`].filter(Boolean).join(" · ")} ▸`, (cx) => {
          this.doneShown ??= new Set();
          if (this.doneShown.has(t.key)) this.doneShown.delete(t.key); else this.doneShown.add(t.key);
          cx.notify();
        }) : null;
      return v_flex()
        .id(`task-${t.key}`)
        .px(10).py(6).mb(3).gap(2).rounded(6).cursor_pointer()
        .when(shown, (el) => el.bg(c.selected))
        .hover((el) => el.bg(c.hover))
        // A click on a link inside the row also reaches the row. Decide a moment later, once the link has
        // said so: a link or button in the open task's row leaves the tab as it is (its terminal, say).
        .on_click((_e, cx) => cx.timer.after(40, (cx) => {
          if (Date.now() - (this.awayAt ?? 0) < 400) return; // its link went to the browser
          const link = Date.now() - (this.linked ?? 0) < 400;
          if (!link || this.open !== t.key) this.show(t);
          cx.notify();
        }))
        .child(
          h_flex().gap(6).items_center()
            // Filled while it has news you haven't opened, hollow once you have; green when only a merge is left.
            .child(((spin) => div().flex_none().w(10).text_color(t.mark === "error" ? c.blocked : st === "merge" || st === "done" ? c.done : mine || blocked(t) ? c.accent : c.dim)
              // The spinner turns natively (see spinner): a timer redrawing the list for it redrew the whole window.
              .when(spin, (el) => el.flex().items_center().child(spinner(10)))
              .when(!spin, (el) => el.child(t.mark === "error" || t.mark === "parked" ? MARK[t.mark]
                : blocked(t) ? "?" : working(t) ? "…"
                : st === "done" ? "✓" : mine ? (fresh ? "●" : "○") : MARK[t.mark] ?? "·")))(
              !(t.mark === "error" || t.mark === "parked") && !blocked(t) && spinning(t)))
            .child(div().flex_1().min_w(0).truncate().text_color(fresh ? c.foreground : c.muted).when(fresh, (el) => el.font_semibold()).child(t.name))
            // In the status view the repo (and machine, when there are several) is on the row, since groups no longer say it.
            .when(this.sort !== "repo", (el) => el.child(div().flex_none().max_w("35%").truncate().text_size(11).text_color(c.dim).child(t.repo_name)))
            .when(!!t.on && machinesShown, (el) => el.child(onMachine(t.on))))
        .child(div().id(`ask-${t.key}`).pl(16).text_size(11.5).text_color(c.dim).when(!open, (el) => el.truncate())
          .when(!t.error && !!s.ask && brief(s.ask) !== s.ask, (el) => el.tooltip(String(s.ask)))
          .child(lineOf()))
        .when(!open && prs.length > 0 && !oneLine(t, prs), (el) => el.child(h_flex().pl(16).pt(2).child(dots(prs))))
        .when((prs.length > 0 && (open || oneLine(t, prs))) || !!doneWord, (el) => el.child(h_flex().pl(16).gap_x(10).gap_y(2).flex_wrap().items_center()
          .children(prs.map((p) => pr(t, p))).when(!!doneWord, (x) => x.child(doneWord))))
        // Behind (see drovr ls): the ask the row no longer shows, and the summary, both as what was before this work.
        .when(open && (!!s.summary || !!t.behind), (el) => el.child(div().pl(16).pt(3).text_size(12).text_color(t.behind ? c.dim : c.muted)
          .when(!!t.behind, (x) => x.child(div().child(`Before this: ${s.ask ?? ""}`)))
          .when(!!s.summary, (x) => x.child(links(t, `summary-${t.key}`, linked(s.summary, t.prs, s.refs))))))
        // Its agents by role; a click on a running one goes to its terminal.
        .when(open, (el) => el.child(h_flex().pl(16).pt(3).gap(8).flex_wrap().text_size(11).text_color(c.dim)
          .when(!(t.agents ?? []).length, (x) => x.child("no agents"))
          .children((t.agents ?? []).map((a) => a.ended ? div().child(`${a.role} (ended)`)
            : div().id(`go-${t.key}-${a.role}`).cursor_pointer().text_color(c.muted).hover((x) => x.text_color(c.foreground).underline())
              .tooltip(`write to the ${a.role}`)
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { this.linked = Date.now(); cx.stop_propagation(); this.showAgent(t, a); })
              .child(a.role)))
          // ...and its >_ to its terminal.
          .children((t.agents ?? []).filter((a) => !a.ended).map((a) => div().id(`term-${t.key}-${a.role}`).cursor_pointer()
            .font_family("monospace").text_color(c.dim).hover((x) => x.text_color(c.foreground))
            .tooltip(`the ${a.role}'s terminal`)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { this.linked = Date.now(); cx.stop_propagation(); this.showAgentTerminal(t, a); })
            .child(`${(t.agents ?? []).filter((x) => !x.ended).length > 1 ? `${a.role} ` : ""}>_`)))))
        // Three tiers, as on the phone page. Clicking the task already opens its chat, so the next step shows only
        // when it is something else (carry on after a check-in, or bring ended agents back); then what the task may
        // do on its own, as switches; then the rare and final, as small words at the end.
        .when(open, (el) => {
          const live = (t.agents ?? []).some((a) => !a.ended);
          // Ended by parking or a reboot and not back, though others are: a resume that was cut short, or one it failed for.
          const away = live && t.mark !== "parked" ? t.agents.filter((a) => a.away) : [];
          const checkin = !!s.flagged && / steps without you; continue\?/.test(s.ask ?? "");
          const doing = this.doing[t.key]?.verb;
          const step = checkin ? ["continue", "Continue"] : !live || t.mark === "parked" ? ["resume", "Resume"] : null;
          const toggle = (k, label) => {
            const on = (t.allow ?? []).includes(k);
            return h_flex().id(`allow-${k}-${t.key}`).gap(4).items_center().cursor_pointer().text_size(11)
              .text_color(on ? c.foreground : c.dim).hover((x) => x.text_color(c.foreground))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                this.linked = Date.now(); cx.stop_propagation();
                if (doing) return;
                // Shown at once; the next look confirms it, or puts it back if drovr refused.
                const mine = this.tasks.find((x) => x.id === t.id && (x.on ?? null) === (t.on ?? null));
                if (mine) mine.allow = on ? (mine.allow ?? []).filter((x) => x !== k) : [...(mine.allow ?? []), k];
                cx.notify();
                this.act(t, "allow", cx, k, ...(on ? ["--off"] : []));
              })
              .child(h_flex().w(20).h(11).rounded(6).p(2).bg(on ? c.accent : c.input).when(on, (x) => x.justify_end())
                .child(div().w(7).h(7).rounded(4).bg(on ? c.chrome : c.dim)))
              .child(label);
          };
          return el
            .when(!!step, (x) => x.child(h_flex().pl(16).pt(4)
              .child(h_flex().id(`${step[0]}-${t.key}`).px(10).py(3).gap(6).items_center().rounded(5).bg(c.accent).text_color(c.chrome).text_size(11)
                .when(!doing, (x) => x.cursor_pointer()).when(!!doing, (x) => x.opacity(0.6))
                .when(doing === step[0], (x) => x.child(svg("mods/workspace-chrome/spinner.svg").size(10).flex_none().text_color(c.chrome).spin(900)))
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => { this.linked = Date.now(); cx.stop_propagation(); this.act(t, step[0], cx); })
                .child(doing === step[0] ? DOING[doing] : step[1]))))
            // In a narrow sidebar the words go to a line of their own, not off its edge.
            .child(h_flex().pl(16).pr(4).pt(4).gap_x(10).gap_y(4).flex_wrap().items_center()
              .child(h_flex().flex_none().gap(10).items_center().child(toggle("review", "auto review")).child(toggle("merge", "may merge")))
              .child(h_flex().flex_none().ml_auto().gap(10).items_center()
                .when(away.length > 0, (x) => x.child(quiet(`back-${t.key}`, doing === "resume" ? DOING.resume : `resume ${away.length > 1 ? `${away.length} agents` : away[0].role}`, c.accent, (cx) => this.act(t, "resume", cx))))
                .child(quiet(`pin-${t.key}`, t.pinned ? "unpin" : "pin", c.dim, (cx) => this.act(t, "pin", cx, ...(t.pinned ? ["--off"] : []))))
                // Also a parked task's agents that a message woke: parking ends them again.
                .when(live, (x) => x.child(quiet(`park-${t.key}`, doing === "park" ? DOING.park : "park", c.dim, (cx) => this.act(t, "park", cx))))
                // Asking takes its place: "checking…" while drovr looks at what closing would lose, then the question below.
                .when(this.confirming !== t.key, (x) => x.child(quiet(`close-${t.key}`, "close…", c.blocked, (cx) => this.askClose(t, cx))))
                .when(this.confirming === t.key && !this.lost, (x) => x.child(div().flex_none().px(7).py(1).text_size(11).text_color(c.dim).child("checking…")))))
            // One question, which already says what would be lost; its answers at the end of the line, under where close… was.
            .when(this.confirming === t.key && !!this.lost, (x) => x.child(v_flex().ml(16).mt(4).p(6).gap(4).rounded(6).bg(c.hover)
              .child(div().text_size(11).text_color(c.foreground)
                .child(this.lost.length ? `${this.lost.join(", ").replace(/^./, (ch) => ch.toUpperCase())}. Discard it and close?`
                  : `Close? Ends its agents${t.adopted ? "; its folder stays" : " and removes its worktree"}.`))
              .child(h_flex().gap(4).flex_wrap().justify_end()
                .child(word(`close-no-${t.key}`, "cancel", (cx) => { this.confirming = this.lost = null; this.said = null; cx.notify(); }))
                .child(word(`close-yes-${t.key}`, doing === "close" ? DOING.close : this.lost.length ? "discard and close" : "close", (cx) =>
                  this.act(t, "close", cx, ...(this.lost.length ? ["--force"] : [])))))));
        });
    };

    const group = (repo) => {
      const ts = tasks.filter((t) => where(t) === repo && !stale(t) && !t.pinned)
        .sort((a, b) => (ORDER[a.mark] ?? 3) - (ORDER[b.mark] ?? 3) || a.name.localeCompare(b.name));
      const n = ts.filter((t) => stage(t) === "you").length; // as the count at the top
      return v_flex().gap(1)
        .child(h_flex().px(10).pt(8).pb(2).gap(6).text_size(11).text_color(c.dim)
          .child(div().flex_1().min_w(0).truncate().child(repo.replace(/\n.*$/, "")))
          .when(machinesShown && !!repo.split("\n")[1], (el) => el.child(onMachine(repo.split("\n")[1])))
          .when(n > 0, (el) => el.child(div().flex_none().text_color(c.accent).child(`${n}`))))
        .children(ts.map(row));
    };

    // By status: one group per stage, each with its colour; the repo is on each row instead.
    const STAGES = [["you", "Needs you", c.accent], ["merge", "Ready to merge", c.done], ["busy", "In progress", c.muted], ["done", "Done", c.done]];
    const stageGroup = ([key, label, color], pool, sfx) => {
      const ts = pool.filter((t) => stage(t) === key).sort((a, b) => (ORDER[a.mark] ?? 3) - (ORDER[b.mark] ?? 3) || a.name.localeCompare(b.name));
      const old = ts.filter(stale);
      return !ts.length ? null : v_flex().gap(1)
        .child(h_flex().px(10).pt(8).pb(2).gap(6).text_size(11).text_color(color)
          .child(div().flex_1().font_semibold().child(label)).child(div().flex_none().child(`${ts.length}`)))
        .children(ts.filter((t) => !stale(t)).map(row))
        .when(old.length > 0, (el) => el.child(olderFold(`${old.length} older`, sfx)).when(this.older, (x) => x.children(old.map(row))));
    };
    const olderFold = (text, sfx) => h_flex().id(`drovr-older${sfx}`).px(10).pt(4).pb(2).gap(6).cursor_pointer().text_size(11).text_color(c.dim)
      .hover((x) => x.text_color(c.muted))
      .on_click((_e, cx) => { this.older = !this.older; cx.notify(); })
      .child(`${this.older ? "▾" : "▸"} ${text}`);
    const sortBy = (key, label) => div().id(`sort-${key}`).flex_none().px(6).py(1).rounded(4).cursor_pointer().text_size(11)
      .text_color(this.sort === key ? c.foreground : c.dim).when(this.sort === key, (el) => el.bg(c.selected)).hover((el) => el.bg(c.hover))
      .on_click((_e, cx) => { this.sort = key; setShared("drovr-sort", key); cx.notify(); }).child(label);

    // The list itself, of the tasks given: all shown, or one machine's in its own section.
    const listOf = (sub, sfx) => {
      // Pinned ones first, by name, whatever their state: so they are where you left them. Each is in no other group.
      const pins = sub.filter((t) => t.pinned).sort((a, b) => a.name.localeCompare(b.name)), rest = sub.filter((t) => !t.pinned);
      const ts = rest.filter((t) => t.mark !== "parked"), pk = rest.filter((t) => t.mark === "parked"), old = ts.filter(stale);
      const rs = [...new Set(ts.filter((t) => !stale(t)).map(where))].sort((a, b) => needs(b) - needs(a) || a.localeCompare(b));
      return v_flex()
        .when(pins.length > 0, (el) => el.child(v_flex().gap(1)
          .child(h_flex().px(10).pt(8).pb(2).gap(6).text_size(11).text_color(c.dim)
            .child(div().flex_1().font_semibold().child("Pinned")).child(div().flex_none().child(`${pins.length}`)))
          .children(pins.map(row))))
        .children(this.sort === "repo" ? rs.map(group) : STAGES.map((g) => stageGroup(g, ts, sfx)).filter(Boolean))
      // By repo, the ones done for over a day fold together at the end, as the parked ones do.
        .when(this.sort === "repo" && old.length > 0, (el) => el
          .child(h_flex().id(`drovr-older${sfx}`).px(10).pt(12).pb(2).gap(6).cursor_pointer().text_size(11).text_color(c.dim)
            .hover((x) => x.text_color(c.muted))
            .on_click((_e, cx) => { this.older = !this.older; cx.notify(); })
            .child(`${this.older ? "▾" : "▸"} Done`).child(div().child(`${old.length}`)))
          .when(this.older, (x) => x.children(old.sort((a, b) => a.name.localeCompare(b.name)).map(row))))
        .when(pk.length > 0, (el) => el
          .child(h_flex().id(`drovr-parked${sfx}`).px(10).pt(12).pb(2).gap(6).cursor_pointer().text_size(11).text_color(c.dim)
            .hover((x) => x.text_color(c.muted))
            .on_click((_e, cx) => { this.parked = !this.parked; cx.notify(); })
            .child(`${this.parked ? "▾" : "▸"} Parked`).child(div().child(`${pk.length}`)))
          .when(this.parked, (x) => x.children(pk.sort((a, b) => a.name.localeCompare(b.name)).map(row))));
    };
    // A machine to show or hide (never the last one shown), and a switch for the view.
    const viewChip = (id, label, on, fn) => div().id(id).flex_none().px(6).py(1).rounded(4).cursor_pointer().text_size(11)
      .text_color(on ? c.foreground : c.dim).when(on, (el) => el.bg(c.selected)).hover((el) => el.bg(c.hover))
      .on_click((_e, cx) => { fn(); cx.notify(); }).child(label);
    const machineChip = (m) => viewChip(`drovr-machine-${m || "here"}`, machineName(m), !hidden.has(m), () => {
      const next = hidden.has(m) ? [...hidden].filter((x) => x !== m) : [...hidden, m];
      if (machineList.every((x) => next.includes(x))) return;
      setShared("drovr-hide-machines", next);
    });
    // The one after the open task, so clicking again walks through all that need you.
    const next = need[(need.findIndex((t) => t.key === this.open) + 1) % (need.length || 1)];
    // The settings window: one card for every machine, each setting set on all of them at once, unless the person
    // asks for them separately, then a card per machine. Its settings in groups, each a label with its control on the right.
    const settingsRows = () => {
      const all = Object.keys(this.settings ?? {});
      const separate = all.length > 1 && !!shared("drovr-settings-separate");
      const cards = (separate ? all.map((m) => [m]) : all.length ? [all] : []).map((ms) => settingsCard(ms, all.length > 1, !separate && this.guideMachines().length > 0));
      // The person's own preferences, last, for every machine: anything that isn't when they come in or which model.
      // With a card per machine, the other sections here too.
      const gm = this.guideMachines();
      // A machine whose drovr keeps one undivided text can't take these sections: said, rather than left out unseen.
      const older = all.filter((m) => this.guides?.[m] && !this.guides[m].sections && !this.guides[m].unavailable);
      if (older.length) cards.push(div().mx(14).mt(12).text_size(11.5).text_color(c.blocked)
        .child(`Guidance not on ${older.map((m) => m || "this computer").join(", ")}: needs a newer drovr there.`));
      if (gm.length) cards.push(v_flex().mx(14).mt(12).py(12).gap(8).rounded(10).border_1().border_color(c.border).bg(c.chrome)
        .child(h_flex().px(14).gap(8).items_center().child(div().flex_1().font_semibold().text_size(14).child(separate ? "Guidance" : "Preferences")))
        .when(separate, (x) => x.children([...involveFolds(), modelFold()]).child(div().px(14).pt(6).text_size(13).child("Preferences")))
        .child(div().px(14).child(guideEditor("prefs", gm, true))));
      return all.length > 1
        ? [h_flex().mx(14).mt(12).px(14).py(8).gap(12).items_center().rounded(10).border_1().border_color(c.border)
          .child(v_flex().flex_1().min_w(0).gap(1).child(div().text_size(13).child("Set each machine separately"))
            .child(div().text_size(11.5).text_color(c.dim).child(separate ? "each card is one machine" : `one set for ${all.map((m) => m || "this computer").join(", ")}`)))
          .child(sw("set-separate", separate, () => setShared("drovr-settings-separate", !separate))), ...cards]
        : cards;
    };
    const sw = (id, isOn, fn, mixed = false) => h_flex().id(id).flex_none().w(32).h(18).p(2).rounded(9).cursor_pointer()
      .bg(isOn ? c.accent : c.border).when(isOn, (x) => x.justify_end()).when(mixed, (x) => x.justify_center()).hover((x) => x.opacity(0.85))
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); })
      .child(div().size(14).rounded(7).bg("#ffffff"));
    // The guidance sections, folded until opened: next to the settings they go with, or, with a card per machine, together
    // in the last card (the guidance is one text for every machine).
    const gms = this.guideMachines();
    const setNote = (sec) => gms.some((m) => this.guides[m].sections[sec]) ? "yours added" : null;
    const told = () => {
      const d = this.guides[gms[0]].drovr, differs = gms.some((m) => this.guides[m].drovr.involve !== d.involve);
      // As a new task gets it: each task's own switches set its own.
      return v_flex().px(14).pb(10).gap(4).text_size(11.5).text_color(c.dim)
        .child(div().text_color(differs ? c.blocked : c.muted).child(differs ? `Differs between machines, as their switches do; this is ${gms[0] || "this computer"}'s.`
          : "As a new task gets it; a task's own switches change it for that task."))
        .children([d.involve, d.how].join("\n").split("\n").map((l) => div().child(l)));
    };
    // Folding a box away saves what's in it: out of sight, it would sit unsaved behind "yours added" of the saved text.
    const fold = (fid, label, note, body, sec) => {
      const open = !!this.folds?.[fid], b = sec && this.gboxes[sec];
      const unsaved = b && b.shown !== undefined && b.st.value() !== b.shown;
      return v_flex().border_t_1().border_color(c.border)
        .child(h_flex().id(`fold-${fid}`).px(14).py(8).gap(6).items_center().cursor_pointer().hover((x) => x.bg(c.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); if (open && unsaved) this.saveSection(b, cx); (this.folds ??= {})[fid] = !open; cx.notify(); })
          .child(div().w(10).text_size(10).text_color(c.dim).child(open ? "▾" : "▸")).child(div().flex_1().text_size(13).child(label))
          .when(!!(unsaved ? "unsaved" : note), (x) => x.child(div().text_size(11.5).text_color(unsaved ? c.blocked : c.accent).child(unsaved ? "unsaved" : note))))
        .when(open, (x) => x.child(body));
    };
    const involveFolds = () => [fold("told", "What agents are told", null, told()), fold("involve", "Your own instructions", setNote("involve"), guideEditor("involve", gms), "involve")];
    const modelFold = () => fold("models", "Model guidance", setNote("models"), guideEditor("models", gms), "models");
    // A guidance section's box: a line on what it's for, a note where machines differ, the box, and Save while it differs.
    const guideEditor = (sec, ms, top = false) => {
      const b = this.guideBox(sec, ms), texts = ms.map((m) => this.guides[m].sections[sec] ?? "");
      const differs = texts.some((t) => t !== texts[0]);
      return v_flex().gap(6).when(!top, (x) => x.px(14).pb(10))
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().text_size(11.5).text_color(differs ? c.blocked : c.dim)
            .child(differs ? `differs between machines; this is ${ms[0] || "this computer"}'s. Saving puts it on all` : GUIDE[sec].hint))
          .child(b.saving ? div().text_size(11.5).text_color(c.dim).child("saving…")
            : b.st.value() !== (b.shown ?? b.st.value())
              ? div().id(`guide-save-${sec}-${ms.join("+")}`).px(10).h(22).flex().items_center().rounded(5).cursor_pointer().bg(c.accent).text_color("#ffffff").text_size(12)
                .hover((x) => x.opacity(0.85)).on_click((_e, cx) => { cx.stop_propagation(); this.saveSection(b, cx); }).child("Save")
              : div()))
        .child(Textarea.new(b.st).w_full().bg(c.background).text_size(13).text_color(c.foreground));
    };
    // The settings of the machines given (one, or all), each control showing their shared value; where they differ,
    // nothing picked and "differs" under the label, and a change sets it on all of them.
    const settingsCard = (ms, several, inCard) => {
        const methods = ["squash", "merge", "rebase"];
        const named = (m) => m || "this computer";
        const same = (vals) => vals.length && vals.every((x) => x === vals[0]) ? vals[0] : undefined;
        const val = (k, from = ms) => same(from.map((m) => this.settings[m]?.[k]));
        const differs = (k, from = ms) => from.length > 1 && val(k, from) === undefined;
        const setAll = (k, value, cx, to = ms) => to.forEach((m) => this.set(m, k, value, cx));
        const seg = (id, opts, cur, fn) => h_flex().flex_none().p(2).gap(2).rounded(6).bg(c.hover)
          .children(opts.map((o) => div().id(`${id}-${o}`).px(9).h(20).flex().items_center().rounded(4).cursor_pointer().text_size(12)
            .text_color(o === cur ? c.foreground : c.muted).when(o === cur, (x) => x.bg(c.selected).font_semibold())
            .when(o !== cur, (x) => x.hover((y) => y.text_color(c.foreground)))
            .on_click((_e, cx) => { cx.stop_propagation(); if (o !== cur) fn(o, cx); }).child(o)));
        // Where machines differ (n undefined), − and + go from the lowest and highest of them.
        const step = (id, n, lo, hi, fn, low = n, high = n) => h_flex().flex_none().items_center().rounded(6).border_1().border_color(c.border)
          .child(div().id(`${id}-less`).w(24).h(20).flex().items_center().justify_center().cursor_pointer().text_color(low > lo ? c.foreground : c.dim)
            .hover((x) => x.bg(c.hover)).on_click((_e, cx) => { cx.stop_propagation(); if (low > lo) fn(low - 1, cx); }).child("−"))
          .child(div().w(26).flex().justify_center().text_size(12).font_semibold().child(n === undefined ? "–" : `${n}`))
          .child(div().id(`${id}-more`).w(24).h(20).flex().items_center().justify_center().cursor_pointer().text_color(high < hi ? c.foreground : c.dim)
            .hover((x) => x.bg(c.hover)).on_click((_e, cx) => { cx.stop_propagation(); if (high < hi) fn(high + 1, cx); }).child("+"));
        const row = (label, hint, control) => h_flex().px(14).py(8).gap(12).items_center().border_t_1().border_color(c.border)
          .child(v_flex().flex_1().min_w(0).gap(1).child(div().text_size(13).child(label))
            .when(!!hint, (x) => x.child(div().text_size(11.5).text_color(hint === "differs" ? c.blocked : c.dim).child(hint))))
          .child(control);
        const group = (title, ...rows) => v_flex().mt(10)
          .child(div().px(14).pb(6).text_size(11).font_semibold().text_color(c.dim).child(title.toUpperCase()))
          .children(rows.filter(Boolean));
        const dim = (text) => div().flex_none().text_size(12).text_color(c.dim).child(text);
        const id = ms.join("+");
        const flip = (k, hint) => row(...hint, sw(`set-${k}-${id}`, val(k) === true, (cx) => setAll(k, val(k) === true ? "off" : "on", cx), differs(k)));
        // What runs each job, on the machines whose drovr has such settings.
        const runs = ms.filter((m) => this.settings[m]?.agent);
        const pick = (k) => seg(`set-${k}-${id}`, ["codex", "claude"], val(k, runs), (o, cx) => { this.modelMenu = null; setAll(k, o, cx, runs); });
        // A job's tool, and under it its model and thinking level: the model a button opening the tool's list.
        const runsRow = (k, label) => {
          const tool = val(k, runs), withModels = runs.filter((m) => "agent_model" in this.settings[m]);
          // Only what every machine's tool lists, each model with the levels all of them take.
          const lists = tool ? withModels.map((m) => this.modelLists?.[m]?.[tool]).filter((l) => l?.length) : [];
          const list = lists.length ? lists[0].filter((x) => lists.every((l) => l.some((y) => y.id === x.id)))
            .map((x) => ({ ...x, efforts: (x.efforts ?? []).filter((e) => lists.every((l) => l.find((y) => y.id === x.id).efforts?.includes(e))) })) : null;
          const model = val(`${k}_model`, withModels), effort = val(`${k}_effort`, withModels);
          if (!tool || !withModels.length || !list?.length) return [row(label, differs(k, runs) ? "differs" : model ? `model ${model}` : null, pick(k))];
          const mixedModel = differs(`${k}_model`, withModels), mixedEffort = differs(`${k}_effort`, withModels);
          const cur = list.find((x) => x.id === model);
          const menu = `${k}-${tool}-${id}`, open = this.modelMenu === menu;
          const chip = (cid, text, on, fn) => div().id(cid).flex_none().px(9).h(22).flex().items_center().rounded(5).cursor_pointer().text_size(12)
            .border_1().border_color(on ? c.accent : c.border).bg(on ? c.selected : c.background).text_color(on ? c.foreground : c.muted)
            .hover((x) => x.text_color(c.foreground)).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }).child(text);
          const choose = (x, cx) => { this.modelMenu = null; setAll(`${k}_model`, x, cx, withModels); };
          return [
            row(label, differs(k, runs) ? "differs" : null, pick(k)),
            h_flex().px(14).pb(8).gap(6).items_center().flex_wrap()
              .child(chip(`model-${menu}`, `${mixedModel ? "differs" : cur ? cur.name : model ? model : "its default model"} ${open ? "▴" : "▾"}`, open,
                (cx) => { this.modelMenu = open ? null : menu; cx.notify(); }))
              // Its thinking levels, once a model is picked (a level belongs to a model).
              // Where machines differ in it, none picked, so any is a change for all.
              .when(!!cur?.efforts?.length, (x) => x.child(seg(`effort-${menu}`, ["default", ...cur.efforts], mixedEffort ? null : effort || "default",
                (o, cx) => setAll(`${k}_effort`, o === "default" ? "" : o, cx, withModels)))),
            open && h_flex().px(14).pb(10).gap(6).flex_wrap()
              .child(chip(`pick-${menu}-default`, "its default", !model, (cx) => choose("", cx)))
              .children(list.map((x) => chip(`pick-${menu}-${x.id}`, x.name, x.id === model, (cx) => choose(x.id, cx)))),
          ];
        };
        // How it starts, on the machines whose drovr can say.
        const known = ms.filter((m) => this.startup?.[m] && !this.startup[m].unavailable);
        const old = ms.filter((m) => this.startup?.[m]?.unavailable);
        const unknown = ms.filter((m) => !this.startup?.[m]); // not heard from yet: the switch leaves them be
        const start = (k) => { const vals = known.map((m) => this.startup[m][k]); return { on: vals.length > 0 && vals.every(Boolean), mixed: vals.some(Boolean) && !vals.every(Boolean) }; };
        const startRow = (k, label, hint) => { const s = start(k); return row(label, s.mixed && known.length > 1 ? "differs" : hint,
          sw(`start-${k}-${id}`, s.on, (cx) => known.forEach((m) => this.startupSet(m, k, s.on ? "off" : "on", cx)), s.mixed && known.length > 1)); };
        // The phone page, on the machines with Tailscale.
        const loaded = ms.filter((m) => this.web?.[m]); // not heard from yet: judged without them, and left be
        const webs = loaded.filter((m) => this.web[m].tailscale);
        const lives = webs.filter((m) => this.web[m].running && this.web[m].serving);
        const busy = ms.some((m) => this.webBusy?.[m]);
        return v_flex().mx(14).mt(12).pb(4).rounded(10).border_1().border_color(c.border).bg(c.chrome)
          .child(h_flex().px(14).pt(12).gap(8).items_center()
            .child(svg("mods/workspace-chrome/settings.svg").size(14).text_color(c.muted))
            .child(div().font_semibold().text_size(14).child(ms.length > 1 ? "All machines" : several ? named(ms[0]) : "Settings")))
          .child(group("New tasks",
            flip("review", ["Review on its own", differs("review") ? "differs" : "a reviewer looks at each change before it comes to you"]),
            flip("merge", ["May merge", differs("merge") ? "differs" : "once its review passes and checks are green"]),
            row("Merge by", differs("method") ? "differs" : null, seg(`set-method-${id}`, methods, val("method"), (o, cx) => setAll("method", o, cx))),
            row("Review rounds without you", differs("cycles") ? "differs" : "before it asks you",
              ((cs) => step(`set-cycles-${id}`, val("cycles"), 1, 20, (n, cx) => setAll("cycles", n, cx), cs.length ? Math.min(...cs) : undefined, cs.length ? Math.max(...cs) : undefined))(
                ms.map((m) => this.settings[m]?.cycles).filter((x) => typeof x === "number"))),
            // What agents are told from these switches, and the person's own additions to it.
            ...(inCard ? involveFolds() : [])))
          // A new agent's default only; one agent can still be the other.
          // Each with its default model and thinking level, from what the tool lists now (drovr models). Defaults
          // only: the orchestrator can still pick another per task, as the guidance says.
          .when(runs.length > 0, (el) => el.child(group("Runs on",
            ...[["agent", "New agents"], ["orchestrator", "Orchestrator"], ["summary", "Summaries"]]
              .filter(([k]) => runs.some((m) => this.settings[m][k]))
              .flatMap(([k, label]) => runsRow(k, label)),
            inCard && modelFold())))
          // When drovr starts: at login (its services), and at boot before anyone logs in, which is also what brings
          // its agents back after a reboot with no one there.
          .child(group("Starts",
            ...(known.length === 0 ? [row("Starting on its own", null, dim(old.length ? "needs a newer drovr" : "…"))]
              : [startRow("login", "At login", null), startRow("boot", "At boot, before login", "also brings its agents back after a reboot")]),
            old.length > 0 && known.length > 0 && div().px(14).pb(6).text_size(11.5).text_color(c.dim).child(`not on ${old.map(named).join(", ")}: needs a newer drovr there`),
            unknown.length > 0 && known.length > 0 && div().px(14).pb(6).text_size(11.5).text_color(c.dim).child(`not yet known on ${unknown.map(named).join(", ")}, so left as it is there`)))
          // The phone page: on each machine's tailnet address, for its Tailscale account only.
          .child(group("Phone page",
            row("Phone page", loaded.length === 0 ? null : webs.length === 0 ? "needs Tailscale"
              : lives.length > 0 && lives.length < webs.length ? "differs" : lives.length ? null : "for your phone, over Tailscale",
              loaded.length === 0 || busy ? dim("…") : webs.length === 0 ? dim("off")
                : sw(`web-${id}`, lives.length === webs.length, (cx) => webs.forEach((m) => this.webSwitch(m, lives.length === webs.length ? "off" : "on", cx)),
                  lives.length > 0 && lives.length < webs.length)),
            lives.length > 0 && h_flex().px(14).pb(8).gap(12).flex_wrap().children(lives.map((m) => div().id(`web-open-${m}`).text_size(12).text_color(c.accent).cursor_pointer()
              .hover((x) => x.underline()).on_click((_e, cx) => { cx.stop_propagation(); openUrl(this.web[m].url); })
              .child(`${ms.length > 1 ? `${named(m)}: ` : ""}${this.web[m].url.replace(/^https:\/\/|\/$/g, "")} ↗`)))));
      };
    if (this.settingsWindow) return this.renderSettings(c, settingsRows());
    return v_flex().id("drovr-root").size_full()
      .on_size_change(({ width }, cx) => { if (Math.abs(width - (this.width ?? 0)) > 4) { this.width = width; cx.notify(); } }).bg(c.chrome).text_size(13).overflow_y_scrollbar()
      .child(h_flex().px(10).pt(10).pb(4).gap(6).items_center()
        .child(div().flex_1().font_semibold().text_color(c.foreground).child("Tasks"))
        .when(!!next, (el) => el.child(div().id("drovr-next").flex_none().px(6).rounded(6).cursor_pointer()
          .text_size(12).text_color(c.accent).hover((x) => x.bg(c.hover))
          .on_click((_e, cx) => { this.show({ ...next }); cx.notify(); })
          .child(`${need.length} need you →`))))
      // Buttons, one line per machine, hidden tasks or not: its orchestrator (where one runs) and its shells, named with the machine
      // when there are several. Shells goes to that machine's open shells; + opens another there.
      .children(launchMachines.map((m) => {
        const on = m || null, o = orchs.find((x) => mkey(x.on) === m);
        return v_flex().px(10).pt(4).gap(3)
          .when(launchMachines.length > 1, (el) => el.child(div().text_size(11).text_color(c.dim).child(machineName(m))))
          .child(h_flex().gap(6).flex_wrap()
            .when(!!o, (el) => el.child(btn(h_flex().id(`drovr-orchestrator-${on ?? "here"}`).gap(6))
              .on_click((_e, cx) => { this.said = popOrchestrator(on); cx.notify(); })
              .child(div().text_color(c.accent).child("✦")).child(div().child("Orchestrator"))
              // As a task's row: the spinner while it works, ? while it asks something.
              .when(o?.state === "working" || o?.state === "blocked", (el) => el.child(div().flex_none().w(10)
                .text_color(o.state === "blocked" ? c.blocked : c.muted).when(o.state === "blocked", (x) => x.child("?")).when(o.state !== "blocked", (x) => x.flex().items_center().child(spinner(10)))))))
            .when(shellsReady(m), (el) => el.child(h_flex().flex_none().overflow_hidden().rounded(6).border_1().border_color(c.border).bg(c.background).text_size(12).text_color(c.foreground)
              .child(h_flex().id(`drovr-shells-${on ?? "here"}`).px(8).py(4).gap(6).cursor_pointer().hover((x) => x.bg(c.hover))
                .on_click((_e, cx) => this.shellClick(goShells, on, cx))
                .child(div().font_family("monospace").text_color(c.accent).child(">_")).child(div().child("Shells")))
              .child(div().id(`drovr-new-shell-${on ?? "here"}`).px(8).py(4).border_l_1().border_color(c.border).cursor_pointer().hover((x) => x.bg(c.hover))
                .on_click((_e, cx) => this.shellClick(newShell, on, cx))
                .child("+")))));
      }))
      .when(!!this.said, (el) => el.child(div().px(10).py(4).text_size(12).text_color(c.blocked).child(this.said)))
      .when(all.some((t) => t.watched === false), (el) => el.child(div().px(10).py(4).text_size(12).text_color(c.blocked)
        .child(`Nothing is watching${all.some((t) => t.on) ? ` on ${[...new Set(all.filter((t) => t.watched === false).map((t) => t.on ?? "this computer"))].join(", ")}` : ""}, so this list is not kept up to date.`))
        .child(h_flex().px(6).pb(4).gap(4).children([...new Set(all.filter((t) => t.watched === false).map((t) => t.on ?? null))].map((on) =>
          word(`start-${on ?? "here"}`, `start it${on ? ` on ${on}` : ""}`, (cx) => {
            if (this.starting) return;
            this.starting = true;
            exec("drovr", ["orchestrator"], { on, timeout: 120000 })
              .then((r) => { this.said = r.code === 0 ? null : r.stderr.trim() || "could not start it"; })
              .catch((e) => { this.said = String(e?.message ?? e); })
              .finally(() => { this.starting = false; this.refresh(cx); cx.notify(); });
          })))))
      .when(!!this.problem, (el) => el.child(div().px(10).py(4).text_size(12).text_color(c.blocked).child(this.problem)))
      .when(!this.problem && all.length === 0, (el) => el.child(div().px(10).py(4).text_size(12).text_color(c.dim)
        .child("No tasks yet. Ask the orchestrator to start one.")))
      .child(h_flex().px(8).pt(6).gap(2).items_center().child(div().pl(2).pr(4).text_size(11).text_color(c.dim).child("sort"))
        .child(sortBy("status", "status")).child(sortBy("repo", "repo")))
      .when(machineList.length > 1, (el) => el.child(h_flex().px(8).pt(2).gap(2).flex_wrap().items_center()
        .child(div().pl(2).pr(4).text_size(11).text_color(c.dim).child("show"))
        .children(machineList.map(machineChip))
        .child(div().w(6))
        .child(viewChip("drovr-group-machines", "by machine", byMachine, () => setShared("drovr-by-machine", !byMachine)))))
      .children(byMachine
        ? machineList.filter((m) => !hidden.has(m)).map((m) => {
          const sub = shownAll.filter((t) => mkey(t.on) === m);
          return v_flex().mt(10).border_t_1().border_color(c.border)
            .child(h_flex().px(10).pt(8).gap(6).items_center().text_size(12).font_semibold().text_color(c.foreground)
              .child(div().flex_1().child(machineName(m))).child(div().flex_none().text_size(11).text_color(c.dim).child(`${sub.length}`)))
            .child(sub.length ? listOf(sub, `-${m || "here"}`) : div().px(10).py(4).text_size(12).text_color(c.dim).child("no tasks"));
        })
        : [listOf(shownAll, "")]);
  }

  // drovr's row under the task list, styled as Herdr's own Settings row just below it.
  renderFooter() {
    const c = theme();
    return v_flex().size_full().bg(c.chrome).border_t_1().border_color(c.border).px(8).pt(4).text_size(13)
      .child(h_flex().id("drovr-settings-row").h(28).px(8).gap(9).items_center().rounded(8).text_color(c.muted)
        .hover((x) => x.bg(c.hover).text_color(c.foreground)).cursor_pointer()
        .on_click(() => {
          // The one this row opened, kept here and not in shared state: that is saved across restarts, and an id
          // from before one could name an unrelated window now.
          if (this.opened) try { closeOverlay(this.opened); } catch {} // already closed: nothing to do
          this.opened = openOverlay({ kind: "dialog", width: 520, height: 0.6, mod: "drovr", props: { settingsWindow: true } });
        })
        .child(svg("mods/workspace-chrome/settings.svg").size(14))
        .child("drovr settings"));
  }

  // The window that row opens: each machine's drovr settings, as the fold at the end of the task list had them.
  renderSettings(c, rows) {
    return v_flex().id("drovr-settings-window").size_full().bg(c.background).text_color(c.foreground).text_size(13).overflow_y_scrollbar()
      .child(h_flex().px(16).pt(14).pb(10).items_center().border_b_1().border_color(c.border)
        .child(div().flex_1().font_semibold().text_size(15).child("drovr settings"))
        .child(div().id("drovr-settings-close").px(6).rounded(4).cursor_pointer().text_color(c.dim).hover((x) => x.bg(c.hover).text_color(c.foreground))
          .on_click(() => { const id = props()?.overlay; if (id) closeOverlay(id); }).child("×")))
      .when(!!this.said, (el) => el.child(div().mx(14).mt(10).px(10).py(6).rounded(6).bg(c.blocked + "1f").text_size(12).text_color(c.blocked).children(this.said.split("\n").filter((l) => l.trim()).map((l) => div().child(l)))))
      .child(v_flex().pb(14).children(rows.length ? rows : [div().px(16).py(10).text_size(12).text_color(c.dim).child("…")]));
  }

  // Start at login, or at boot before login, on one machine. A computer that keeps the second for root says the
  // command to run (in this.said), which the person runs once.
  startupSet(on, what, value, cx) {
    this.said = null;
    cx.spawn(async (cx) => {
      try {
        this.changed ??= {};
        const r = await exec("drovr", ["startup", what, value, "--json"], { on: on || null, timeout: 15000 });
        this.changed[on] = Date.now(); // a look begun before now may have read the old value: see lookSettings
        if (r.code !== 0) this.tell(on, r.stderr.trim().replace(/^drovr: /, "") || `could not change it`);
        else (this.startup ??= {})[on] = JSON.parse(r.stdout);
      } catch (e) {
        this.tell(on, String(e?.message ?? e));
      }
      cx.notify();
    });
  }

  // ---------- the chat pane: in a task's tab (or the orchestrator's), its chat as bubbles and one box to write ----------
  // It fills the tab; the picked agent's live terminal fills it instead while you look at that (see ./header).

  initView(cx) {
    this.turns = [];
    this.outbox = []; this.sent = []; // messages on their way, and gone but not yet in the agent's log (see send)
    this.agents = [];
    this.to = this.view.kind === "orchestrator" ? "drovr-orchestrator" : null; // the terminal the box writes to
    this.picked = null; // the last pick the task list made for this view, so a new one is taken once
    this.screen = ""; // the end of the picked agent's terminal: its model, and any question it is stuck on
    this.notes = false; // the agents' working notes, hidden unless asked for
    this.scroll = ScrollHandle.new();
    this.models = {}; this.pickOpen = false; // by terminal: what it runs and what its tool offers (see loadModels)
    // A box that grows with what you write and wraps it. Enter sends; Shift+Enter is a new line.
    this.input = TextareaState.new({ placeholder: "Message", rows: 1 });
    this.input.set_auto_grow(1, 8);
    this.input.set_soft_wrap(true);
    this.input.on("submit", (e, cx) => { if (!e?.shift) this.send(cx); });
    this.images = []; // pasted images, already beside the agent, named by path when the message goes
    this.marks = {}; // by that path: its "[image N]" in the box, where the path goes when the message does
    this.uploading = 0; // pastes still on their way to the agent; their markers are in the box already
    this.pending = []; // and those markers, so a paste meanwhile never takes one of their numbers
    this.previews = {}; // by that path: a copy here, under Herdr's folder, the only place a mod can show an image from
    this.input.on("paste_other", (_e, cx) => this.pasteImage(cx)); // a paste with no text: maybe an image
    this.input.on("focus", () => { this.typing = true; });
    this.input.on("blur", () => { this.typing = false; });
    this.askFocus = cx.focus_handle(); // the question's card, which takes the arrows, Enter, Esc and digits for the agent
    // What's in the box outlives the panel: an update reinstalls it, which starts every pane again, and a half-written
    // message lost that way had to be typed again. Kept in shared state by pane, put back when it starts empty.
    // Without its images, though: they aren't kept with it, so their markers would go out as the words "[image N]".
    const draft = shared(this.draftKey())?.replace(/ ?\[image \d+\]/g, "");
    if (draft) { this.input.set_value(draft); this.drafted = draft; }
    if (checking()) return;
    if (this.view.popout) this.focusUntil = Date.now() + 1500; // the window doesn't take the keyboard by itself
    this.ticks = 0;
    // Opened from the task list: take the keyboard and show the newest messages. Checked often, so a chat in a tab
    // that isn't on screen only reads a few shared values and stops: with many tasks open, asking Herdr for its panes
    // and terminals from each of them several times a second made typing lag everywhere.
    // The scroll is asked again on the next two checks, since long messages finish their layout after the first one and
    // would leave the chat short of its end.
    cx.timer.every(250, (cx) => {
      // A chat pane just split off for openChat names and fills its tab itself, since openChat couldn't see it yet.
      const fillAt = shared(`drovr-fill:${this.view.tab}`);
      if (fillAt && fillAt !== this.fillAt && Date.now() - fillAt < 10000) {
        const me = this.mine();
        if (me) {
          this.fillAt = fillAt;
          try { run("pane.rename", { pane: me.pane, name: CHAT }); } catch {}
          fill(this.view.tab, me.pane);
        }
      }
      // Back in this tab after being elsewhere: the box writes to the author again, whoever it was set to before. A
      // pick from the task list (an agent's name) brings you here too, and that pick stands.
      const here = tabOnScreen() === this.view.tab;
      if (here && this.here === false) this.toDefault(cx);
      this.here = here;
      if (!here && !this.view.popout) this.wasAway = true; // Herdr may not draw a tab that isn't shown at all: see renderView
      const at = shared(`drovr-focus:${this.view.tab}`);
      if (at && at !== this.focusAt) { this.focusAt = at; this.focusUntil = Date.now() + 2000; this.toEnd(3); }
      // A pull request asked to show beside this chat (a click on one in the task list, or a Ctrl-click in a terminal):
      // taken once, and only a fresh ask (one made before this pane started was for an earlier one).
      // Taken is kept in shared state, so a pane started again soon after doesn't bring back a PR you put away.
      const key = `${this.view.on ?? ""}:${this.view.id}`;
      const sp = this.view.kind === "task" && shared(`drovr-showpr:${key}`);
      if (sp?.at && Date.now() - sp.at < 15000 && shared(`drovr-showpr-done:${key}`) !== sp.at) {
        setShared(`drovr-showpr-done:${key}`, sp.at);
        if (this.pr?.url !== sp.url) { this.prWide = false; this.showPR(sp.url, cx); } // the one shown already: left as it is
      }
      // The rest is for a chat you can see. A pick made in the bar before you left is over: coming back sets the box to
      // the author (above), so it mustn't be taken again then.
      if (!this.view.popout && tabHidden(this.view.tab)) { this.wantAt = shared(`drovr-to:${this.view.tab}`)?.at ?? this.wantAt; return; }
      // The bar along the bottom of each pane in this tab (./header) shows who the box writes to and what each agent
      // is doing, and picks another: told here, and its pick taken back here, through shared state by tab.
      if (!this.view.popout && this.view.tab) {
        const pre = this.view.on ? `${this.view.on}/` : "";
        const barNow = JSON.stringify({ to: this.to, agents: this.agents.map((a) => ({ role: a.role, terminal: a.terminal, state: this.state(a.terminal),
          address: a.terminal === "drovr-orchestrator" ? (this.orchTerminal() ? pre + this.orchTerminal() : null) : pre + a.terminal })) });
        if (barNow !== this.barSent) { this.barSent = barNow; setShared(`drovr-bar:${this.view.tab}`, JSON.parse(barNow)); }
        const want = shared(`drovr-to:${this.view.tab}`);
        if (want && want.at !== this.wantAt) {
          this.wantAt = want.at;
          if (want.to !== this.to && this.agents.some((a) => a.terminal === want.to)) { this.to = want.to; this.screen = ""; this.loadView(cx); cx.notify(); }
          // Picked in the bar, a view of its own that a click may give the keyboard to: back to the box, while the chat
          // fills the tab, so you can type to the one you just picked.
          if (this.inSight() && this.mine()?.zoomed) this.input.focus();
        }
      }
      // Opening a task takes the keyboard into the box, and holds it for a moment: Herdr finishes switching tabs on its
      // own time and may then give the keyboard to the pane that last had it there (often the hidden terminal).
      if (Date.now() < (this.focusUntil ?? 0) && this.view.popout) {
        if (!this.typing) this.input.focus();
        else this.focusUntil = 0;
      } else if (Date.now() < (this.focusUntil ?? 0)) {
        const me = this.mine();
        if (me && focused()?.tab === me.tab) {
          if (!me.focused) try { run("pane.focus", { pane: me.pane }); } catch {}
          if (!this.typing || !me.focused) this.input.focus();
          else this.focusUntil = 0; // the box has it
        }
      }
      if (this.settle > 0) { this.settle--; this.atEnd = false; cx.notify(); }
      // What is drawn of the chat follows the scroll, and what has been measured since the last drawing (see heightsNow).
      if (this.inSight() && (this.bandNow() !== this.band || this.inTopPad() || (this.settleAt && Date.now() >= this.settleAt))) {
        if (Date.now() >= this.settleAt) this.settleAt = 0; // not if only the scroll moved: the settling is still to come
        cx.notify();
      }
      // The card never takes the keyboard by itself: whatever had it (this box, the orchestrator's window over the tab,
      // another pane) can't be told apart reliably, and a key meant for it would answer a question you may not see.
      // Click the card to answer by keys. Answered, the keyboard goes back to the box if the card had it.
      const asking = !!this.to && this.state(this.to) === "blocked";
      if (!asking && this.asking && this.askFocus.is_focused()) this.input.focus();
      this.asking = asking;
      // The bar's Terminal view: the picked agent's real terminal over the box (see layTerminal), and back when it is
      // Chat again. Only while this chat fills its tab on screen: the task list puts the layout back for any other tab.
      // Last in the tick, and never let it throw: the focus and pick handling above must run whatever Herdr answers.
      if (this.inSight() && this.mine()?.zoomed) try {
        if (!this.termView()) layTerminal(null);
        else if (this.boxH) {
          const term = this.to === "drovr-orchestrator" ? this.orchTerminal() : this.to, at = term && (this.view.on ? `${this.view.on}/` : "") + term;
          const bar = layoutNode(TAB_BLOCK)?.content?.pane?.header?.height ?? 0; // the bar under the box is the pane's, in that block
          if (at) layTerminal(Math.ceil(this.boxH / (Number(settings()?.zoom) || 1)) + bar, at);
          // A terminal newly shown may take the keyboard: back to the box, once, as picking an agent in Chat does.
          if (at && at !== this.termShown) { this.termShown = at; this.input.focus(); }
        }
      } catch {}
    });
    // Often while it is in sight; now and then otherwise, so held messages still go out.
    // While something else fills the tab, the chat is out of sight: only the slow look, for held messages.
    cx.timer.every(EVERY, (cx) => { if (this.inSight() || ++this.ticks % 5 === 0) this.loadView(cx); });
    // Saved once the typing pauses, not on each key nor while it goes on: every shared write redraws every drovr pane,
    // and so the whole window, on the thread that takes the keys. Dictation types for many seconds on end, and a save
    // each second slowed it. close() keeps it whatever, before a reinstall.
    cx.timer.every(1000, () => {
      this.nameSelf();
      const now = this.input.value();
      if (now !== this.lastSeen) { this.lastSeen = now; this.quietSince = Date.now(); return; }
      if (Date.now() - (this.quietSince ?? 0) >= 1500) this.keepDraft();
    });
    // Chat and terminal are one view switched between, but Herdr's zoom can come undone (a reconnect to the agent's
    // machine, a restart), leaving them side by side. Put the chat back over the tab then, unless someone just switched.
    // Only in the tab you're looking at, and only zoom: focusing a pane switches the window to its tab, and a chat in
    // another tab doing that pulled you away from where you clicked.
    cx.timer.every(1000, () => {
      if (tabHidden(this.view.tab)) return; // before asking for the panes: most chats are in other tabs
      const me = this.mine();
      if (!me || focused()?.tab !== me.tab) return;
      if (panes().some((p) => p.tab === me.tab && p.zoomed) || !panes().some((p) => p.tab === me.tab && p.terminal)) return;
      if (Date.now() - (shared(`drovr-toggled:${me.tab}`) ?? 0) < 3000) return;
      try { run("pane.zoom", { pane: me.pane }); } catch {}
    });
    this.loadView(cx);
  }

  // The box's usual recipient: the task's author, else its first agent (the orchestrator, in its own chat).
  toDefault(cx) {
    const pick = shared(`drovr-pick:${this.view.on ?? ""}:${this.view.id}`);
    if (pick && Date.now() - pick.at < 3000) return;
    const to = (this.agents.find((a) => a.role === "author") ?? this.agents[0])?.terminal ?? this.to;
    if (to !== this.to) { this.to = to; this.screen = ""; this.loadView(cx); cx.notify(); }
  }

  // The turns of one of the two chats here, the agents' or the orchestrator's, as last loaded. Both are kept, so
  // switching between them shows the other at once, not an empty chat until it loads again.
  turnsFor(orch) { return (!!this.turnsOrch === orch ? this.turns : this.otherTurns) ?? []; }

  // Its tab is the focused one and nothing else fills it.
  inSight() {
    if (this.view.popout) return true; // a window over everything
    if (focused()?.tab !== this.view.tab) return false;
    const me = this.mine();
    return !!me && (me.zoomed || !panes().some((p) => p.tab === this.view.tab && p.zoomed));
  }

  // Scroll to the newest message now and on the next few checks.
  toEnd(times) { this.atEnd = false; this.settle = times; }

  // Which of the chat's messages are drawn in full; the others are empty boxes of the height they had when last drawn.
  // Herdr lays the whole window out again for each key, so everything in the chat costs on every character typed, seen
  // or not: 30 long turns made a key cost about twice what it does in a short chat. So only what is near the window is
  // drawn: three screens either side of it, and the end, where the chat goes when a message comes or is sent. A message
  // whose height isn't known is drawn, which is how it gets measured (see heightsNow). The scroll's length stays the
  // same throughout, so nothing moves under you and the whole chat can be scrolled through.
  drawnNow(heights) {
    const p = this.scroll, y = p.offset().y, vh = p.viewport_size().height, pad = 3 * Math.max(vh, 300);
    this.band = this.bandNow();
    const total = heights.reduce((a, h) => a + (h ?? 0), this.topPad ?? 0); // with the space kept above (see keysWas)
    let at = this.topPad ?? 0;
    return heights.map((h) => {
      const top = at;
      at += h ?? 0;
      return h == null || (at >= y - pad && top <= y + vh + pad) || at >= total - pad;
    });
  }

  // Each message's height, where it is known: measured at the chat's width and text size as they are now (wrapChanged
  // forgets them all, for every chat kept here, not only the one shown), and drawn for a moment first, since a long
  // message is laid out a few frames after it is first drawn and is next to nothing until then.
  heightsNow(keys) {
    const seen = (this.itemSeen ??= new Map()), wrap = this.wrap ?? 0, now = Date.now();
    if (seen.size > 2 * keys.length + 50) { const here = new Set(keys); for (const k of seen.keys()) if (!here.has(k)) seen.delete(k); } // gone from the chat
    return keys.map((k) => {
      const s = seen.get(k);
      if (s?.wrap !== wrap) { seen.set(k, { wrap, at: now }); this.settleAt = now + SETTLE; return undefined; }
      return now - s.at >= SETTLE ? this.itemH.get(k) : undefined;
    });
  }

  // The chat's width or text size changed: every message may wrap differently, so no height is known.
  wrapChanged() { this.wrap = (this.wrap ?? 0) + 1; this.backAt?.clear(); }

  // Where the window is in the chat, in steps of a screen: what is drawn follows it (see the check in init).
  bandNow() { const p = this.scroll; return Math.floor(p.offset().y / Math.max(p.viewport_size().height, 300)); }
  // Scrolled up into the space kept above the first message: it is drawn again without that part (see keysWas).
  inTopPad() { return this.scroll.offset().y < (this.topPad ?? 0); }

  // The bar's Terminal view (./header), as against Chat: the agent's real terminal, and under it the same box, so a
  // message still goes in whole, images and all. Typing straight into the terminal is the bar's "direct" instead.
  // Only where the bar is drawn and the layout has the terminal's block: elsewhere the chat shows.
  termView() { return !this.view.popout && !!this.view.tab && !!shared(`drovr-term:${this.view.tab}`) && headerSwitch() && !!layoutNode(TERM_BLOCK); }

  atBottom() {
    const p = this.scroll;
    return p.offset().y + p.viewport_size().height >= p.content_size().height - 40;
  }

  draftKey() { return this.view.popout ? `drovr-draft:orch:${this.view.on ?? ""}` : `drovr-draft:${this.view.tab}`; }
  keepDraft() {
    if (!this.view || !this.input || checking()) return; // the task list has no box
    const now = this.input.value();
    if (now !== (this.drafted ?? "")) { this.drafted = now; setShared(this.draftKey(), now || null); }
  }
  // The last moment before a reinstall or a closed window: keep what's in the box.
  async close() { this.keepDraft(); }

  // Messages held until their agent finishes, each with the terminal it is for. Kept in Herdr's shared state, not
  // on the view, so a reload of the panel (an update, say) doesn't lose them.
  // The orchestrator's window keeps them by machine, where the task list sends them (see releaseOrchHeld).
  heldKey() { return this.view.popout ? orchHeld(this.view.on) : `drovr-held:${this.view.tab}`; }
  // Why your last send, stop or image didn't go: kept by the agent it was for, so it shows above the box only while
  // the box writes to that agent, and apart from what a look said (lookSaid): a look follows every send, and wiped it
  // within a second of it showing. What takes a while (a send, a stop, an image on its way) names its agent with say:
  // you may be writing to another by the time it is over. (The task list is this class too, and writes to no one: it
  // has the one.)
  get said() { return this.saidTo?.[this.to] ?? null; }
  set said(text) { this.say(this.to, text); }
  say(to, text) { (this.saidTo ??= {})[to] = text; }
  get held() { return shared(this.heldKey()) ?? []; }
  set held(list) { setShared(this.heldKey(), list); }

  // This chat's own pane (none for the orchestrator's window): named so (see openChat), not merely the tab's first drovr pane, which might be another.
  mine() {
    if (this.view.popout) return null;
    const ours = panes().filter((p) => p.tab === this.view.tab && p.mod === "drovr");
    return ours.find((p) => p.name === CHAT) ?? ours[0];
  }

  // A chat pane with no name gets its name: one made before panes were named, or whose naming failed. Without it, its
  // tab was never closed once the task's agents ended (see name()), and a closed task's tab stayed for good.
  // Until it takes: its machine's layout may not be ready yet, which throws; one that is accepted yet doesn't show is
  // given up after a few. A name someone gave it stays.
  nameSelf() {
    if (this.nameTries > 10) return;
    const me = this.mine();
    if (!me) return;
    if (me.name) { this.nameTries = Infinity; return; }
    try { run("pane.rename", { pane: me.pane, name: CHAT }); this.nameTries = (this.nameTries ?? 0) + 1; } catch {}
  }

  // Outside the drovr layout there is no bar under the panes: the chat's own header switches instead (see render).
  showChat() {
    const me = this.mine();
    if (!me) return;
    const bad = fill(me.tab, me.pane);
    this.paneSaid = bad ? `can't show the chat: ${bad}` : null;
    this.input.focus();
  }

  // The picked agent's terminal fills the tab; the task in the sidebar brings the chat back. The orchestrator's
  // terminal isn't in this tab: it opens in the orchestrator's window.
  showTerminal() {
    if (this.to === "drovr-orchestrator") { this.paneSaid = popOrchestrator(this.view.on ?? null, "terminal"); return; }
    const me = this.mine();
    if (!me || !this.to) return;
    const pre = this.view.on ? `${this.view.on}/` : "";
    const pane = panes().find((p) => p.tab === me.tab && p.terminal === pre + this.to);
    const bad = pane ? fill(me.tab, pane.pane) : `its terminal (${pre + this.to}) isn't open`;
    this.paneSaid = bad ? `can't show the terminal: ${bad}` : null;
  }

  // The clipboard's image, read on this computer and sent beside the agent (on its machine) with hc put.
  pasteImage(cx) {
    const who = this.to, to = who === "drovr-orchestrator" ? this.orchTerminal() : who;
    if (!to) return;
    // Its marker where the cursor is, at once, so the image goes out at the place you pasted it (see send), not wherever
    // the cursor has got to by the time it reaches the agent's machine. Taken out again if no image arrives there.
    // Numbered past every marker in the box and every image still pasted (its marker may have been deleted), so two
    // images never share one.
    const v = this.input.value(), sel = this.input.selected_range();
    const used = [...[...v.matchAll(/\[image (\d+)\]/g)].map((x) => x[1]), ...this.images.map((p) => this.marks[p]?.match(/\d+/)?.[0]), ...(this.pending ?? []).map((m) => m.match(/\d+/)[0])];
    const mark = `[image ${Math.max(0, ...used.map(Number).filter((n) => n > 0)) + 1}]`;
    const at = Math.min(sel.start, v.length), end = Math.min(Math.max(sel.end, at), v.length);
    const text = `${at && !/\s$/.test(v.slice(0, at)) ? " " : ""}${mark}${!/^\s/.test(v.slice(end)) ? " " : ""}`;
    this.input.set_value(v.slice(0, at) + text + v.slice(end));
    this.input.set_selected_range({ start: at + text.length, end: at + text.length });
    this.uploading++;
    (this.pending ??= []).push(mark); // its number taken while on its way, even if its marker is deleted meanwhile
    cx.spawn(async (cx) => {
      let local = "";
      try {
        // A fresh folder (mktemp -d works the same on macOS, where X's before a suffix aren't replaced) and a name
        // of its own, since hc put keeps the name and two pastes must not land on one file over there.
        // Also copied for its preview under Herdr's folder, where earlier previews over a day old are cleared out.
        const r = await exec("sh", ["-c", 'd=$(mktemp -d "${TMPDIR:-/tmp}/drovr-paste.XXXXXX") && f="$d/paste-$(date +%s)-$$.png" && '
          + '{ wl-paste --type image/png 2>/dev/null || xclip -selection clipboard -t image/png -o 2>/dev/null || pngpaste - 2>/dev/null; } > "$f" '
          + '&& [ -s "$f" ] || { rm -rf "$d"; exit 1; }; '
          + 'p="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/data/drovr-paste"; mkdir -p "$p" && find "$p" -type f -mmin +1440 -delete 2>/dev/null; '
          + 'cp "$f" "$p/" 2>/dev/null && echo "data/drovr-paste/${f##*/}"; echo "$f"'], { timeout: 10000 });
        const out = r.stdout.trim().split("\n");
        local = out.pop() ?? "";
        if (r.code !== 0 || !local) throw new Error("no image on the clipboard");
        const put = await exec("hc", ["put", (this.view.on ? `${this.view.on}/` : "") + to, local], { timeout: 60000 });
        if (put.code !== 0) throw new Error(put.stderr.trim() || "could not send the image");
        const there = JSON.parse(put.stdout).path;
        this.images.push(there);
        this.marks[there] = mark;
        if (out[0]) this.previews[there] = out[0];
        this.say(who, null);
      } catch (e) {
        this.say(who, String(e?.message ?? e));
        this.input.set_value(this.input.value().replace(new RegExp(` ?${mark.replace(/[[\]]/g, "\\$&")}`), "")); // no image: no marker
      } finally {
        this.uploading--;
        this.pending = (this.pending ?? []).filter((m) => m !== mark);
        if (local) exec("rm", ["-rf", local.replace(/\/[^/]*$/, "")]).catch(() => {});
      }
      cx.notify();
    });
  }

  orchTerminal() {
    const on = this.view.on ?? null;
    const t = terminals().find((x) => x.name === "drovr-orchestrator" && (on ? String(x.address ?? "").startsWith(`${on}/`) : !String(x.address ?? "").includes("/")));
    return t ? String(t.address).split("/").pop() : null;
  }

  // ---------- the agent's model and effort, switched in the same conversation ----------
  // The choices are what the agent's own tool lists now, read by drovr on the agent's computer, so a new model shows
  // up without this changing. drovr switches both in place, for this session only, mid-turn too.
  modelWho(to = this.to) {
    if (to === "drovr-orchestrator") return ["--orchestrator"];
    const a = this.agents.find((x) => x.terminal === to);
    return a && this.view.kind === "task" ? ["--", this.view.id, a.role] : null; // after --, a name is never an option
  }

  async loadModels(cx, force = false) {
    const to = this.to, who = to && this.modelWho(to), had = this.models[to];
    if (!who || (!force && had && (had.busy || Date.now() - had.at < 30000))) return;
    this.models[to] = { ...had, at: Date.now() };
    try {
      const r = await exec("drovr", ["model", "--json", ...who], { on: this.view.on, timeout: 20000 });
      if (r.code === 0) this.models[to] = { ...this.models[to], data: JSON.parse(r.stdout) };
    } catch {} // the screen's model still shows
    // Redrawn only for something new: a redraw is of the whole window, on the thread that takes the keys.
    if (force || JSON.stringify(this.models[to]?.data) !== JSON.stringify(had?.data)) cx.notify();
  }

  async switchModel(model, effort, cx) {
    const to = this.to, who = this.modelWho(to), m = this.models[to];
    let said = null;
    if (!who || m?.busy) return;
    this.pickOpen = false; this.models[to] = { ...m, busy: true, said: null }; cx.notify();
    try {
      const r = await exec("drovr", ["model", `--to=${model}`, ...(effort ? [`--effort=${effort}`] : []), ...who], { on: this.view.on, timeout: 120000 });
      // Its own line, by agent: the chat's refresh clears the one sends use.
      if (r.code !== 0) said = (r.stderr || r.stdout || "").trim().replace(/^drovr: /, "") || "could not switch";
    } catch (e) { said = String(e?.message ?? e); }
    if (this.models[to]) this.models[to] = { ...this.models[to], busy: false, said };
    this.screen = ""; // its status line shows the new model once read again
    await this.loadModels(cx, true);
    this.loadView(cx);
  }

  loadView(cx) {
    // A pick made in the task list (an agent's name) wins once.
    const pick = shared(`drovr-pick:${this.view.on ?? ""}:${this.view.id}`);
    if (pick && pick.at !== this.picked) {
      this.picked = pick.at;
      if (pick.to) { this.to = pick.to; this.screen = ""; }
      cx.notify();
    }
    if (this.view.popout || !tabHidden(this.view.tab)) this.loadModels(cx); // only drawn, so not for a chat out of sight
    if (this.loading) { this.again = true; return; } // once this one is done: it may have started before a send or a switch
    this.loading = true;
    const { id, on, kind } = this.view;
    const orch = kind === "orchestrator";
    // Writing to the orchestrator from a task shows the orchestrator's own chat, as the web page does: what you
    // told it, about this task and others, and its answers. The box keeps "▸ task" for what this one is about.
    const orchChat = orch || this.to === "drovr-orchestrator";
    cx.spawn(async (cx) => {
      try {
        // The task as the list last heard it, if that's fresh; else asked of its machine.
        const fresh = Date.now() - HEARD.at < 3 * EVERY ? HEARD.byMachine[on ?? ""] : null;
        // The agent's screen only says two things here: the question it is stuck on, and its model. So read it
        // while it asks something, and otherwise once a minute.
        // Also whenever the agent shown changed (picked, auto-switched, a held message sent): the screen is per agent.
        const readScreen = this.to && (this.state(this.to) === "blocked" || !this.screen || this.screenFor !== this.to || Date.now() - (this.screenAt ?? 0) > 60000);
        const readFor = this.to;
        const [chat, ls, screen] = await Promise.all([
          exec("drovr", ["chat", ...(orchChat ? ["--orchestrator"] : [id]), "--json", "--last", "40"], { on, timeout: 15000 }),
          orch || fresh ? null : exec("drovr", ["ls", "--json"], { on, timeout: 10000 }),
          readScreen ? exec("hc", ["read", readFor, "--lines", "40"], { on, timeout: 10000 }) : null]);
        if (screen?.code === 0) { this.screen = screen.stdout; this.screenAt = Date.now(); this.screenFor = readFor; }
        // Not if you switched while it loaded: it is the other chat.
        if (chat.code === 0 && orchChat === (orch || this.to === "drovr-orchestrator")) {
          const turns = JSON.parse(chat.stdout);
          // A message that has gone shows until the agent's log has it: a working agent takes it in at its next step,
          // which can be minutes. Matched against what was asked after the newest ask the chat showed when it was sent
          // (both by the agent's machine's clock, so a clock elsewhere doesn't matter; and a short "yes" doesn't match an
          // older one), on the typed words (an image shows in a log as a placeholder, not its path); ten minutes at most.
          const flat = (x) => String(x ?? "").replace(/\s+/g, " ").trim();
          const asked = turns.flatMap((t) => t.msgs).filter((m) => m.kind === "to");
          const left = this.sent.filter((x) => !((x.to === "drovr-orchestrator") === orchChat
            && asked.some((m) => String(m.ts ?? "") > x.after && flat(m.text).includes(flat(x.typed).slice(0, 120))))
            && Date.now() - x.at < 600000);
          if (left.length !== this.sent.length) { this.sent = left; cx.notify(); }
          if (!!this.turnsOrch !== orchChat) { [this.turns, this.otherTurns] = [this.otherTurns ?? [], this.turns]; this.turnsOrch = orchChat; } // the other chat
          if (JSON.stringify(turns) !== JSON.stringify(this.turns)) {
            // Follow new messages only if you were at the end (or this is the first look); reading back stays put.
            // Over a few checks: a long reply is laid out after it is first drawn, and one scroll would stop at its start.
            if (!this.turns.length || this.atBottom()) this.toEnd(3);
            this.turns = turns;
          }
        }
        this.lookSaid = chat.code === 0 ? null : chat.stderr.trim();
        const t = (fresh ?? (ls?.code === 0 ? JSON.parse(ls.stdout) : [])).find((x) => x.id === id) ?? null;
        if (t) {
          this.task = t;
          // News that arrives while you're looking at the chat is seen.
          if (this.inSight() && latest(t) > ((shared("drovr-seen") ?? {})[seenKey(on, id)] ?? 0)) markSeen(on, id);
          // The orchestrator too, so you can tell it about this task (for example "carry on").
          this.agents = [...(t.agents ?? []).filter((a) => !a.ended), { role: "orchestrator", terminal: "drovr-orchestrator" }];
          // Gone: the same role in its new terminal (an agent started again), else the author.
          // Messages held for the old terminal go to the new one, which is the same agent.
          if (!this.agents.some((a) => a.terminal === this.to)) {
            const old = this.to, same = this.agents.find((a) => a.role === this.toRole);
            this.to = (same ?? this.agents.find((a) => a.role === "author") ?? this.agents[0])?.terminal ?? null;
            if (same && old && this.held.some((h) => h.to === old)) this.held = this.held.map((h) => (h.to === old ? { ...h, to: same.terminal } : h));
            if (same && old && this.models[old] && !this.models[same.terminal]) this.models[same.terminal] = this.models[old]; // still switching
          }
          this.toRole = this.agents.find((a) => a.terminal === this.to)?.role ?? this.toRole;
        }
        if (orch) this.agents = [{ role: "orchestrator", terminal: "drovr-orchestrator" }];
        // Read now, just before held messages go, so one is not let into a turn that has started since (see shellsOnly).
        const asked = (this.agents ?? []).filter((a) => this.herdrState(a.terminal) === "working");
        const only = await Promise.all(asked.map((a) => shellsOnly(on, a.terminal)));
        this.shellsIdle = Object.fromEntries(asked.map((a, i) => [a.terminal, only[i]]));
        // Held messages go to the agent they were written for, once it is idle; not into a question it is asking.
        // The orchestrator window's go out from the task list instead (see releaseOrchHeld).
        if (!this.view.popout) for (const to of [...new Set(this.held.map((h) => h.to))]) {
          const state = this.state(to);
          if (state === "idle" || state === "done") this.release(to, cx); // not awaited: it may wait its turn behind a send
        }
      } catch (e) {
        this.lookSaid = String(e?.message ?? e);
      }
      this.loading = false;
      // You switched between an agent and the orchestrator while it loaded (or it switched you back to the author):
      // what it loaded was the other chat, so load the one now shown at once rather than at the next look.
      if (this.again || orchChat !== (orch || this.to === "drovr-orchestrator")) { this.again = false; this.loadView(cx); }
      // Redraw only when what the pane shows changed. Mods draw on the window's own thread, so a redraw of a long
      // chat every few seconds delays typing in every terminal. The screen counts only for what is drawn from it:
      // the question an agent is stuck on, or its model; a working agent's spinner changes it constantly.
      const state = this.to ? this.state(this.to) : null;
      // While an agent works, its "Working for 3m…" line moves on once a minute (not every few seconds: see above).
      const ticking = (this.agents ?? []).some((a) => this.state(a.terminal) === "working") ? Math.floor(Date.now() / 60000) : 0;
      const seen = JSON.stringify([this.turns, this.said, this.lookSaid, this.task, this.agents, this.to, state, this.held.length, this.sent.length, this.outbox.length,
        state === "blocked" ? this.screen : modelOf(this.screen), ticking]);
      if (seen !== this.seen) { this.seen = seen; cx.notify(); }
    });
  }

  // What the agent behind a terminal (or a name, like the orchestrator's) is doing: as Herdr sees it now, except one
  // that only has background shells left (see shellsOnly), as read at the last look.
  state(to) {
    const state = this.herdrState(to);
    return state === "working" && this.shellsIdle?.[to] ? "idle" : state;
  }

  herdrState(to) {
    const on = this.view.on ?? null;
    const t = terminals().find((x) => {
      const addr = String(x.address ?? "");
      const here = on ? addr.startsWith(`${on}/`) : !addr.includes("/");
      return here && (addr.split("/").pop() === to || x.name === to);
    });
    return t?.status ?? t?.state ?? null;
  }

  // Enter's default: an agent gets it at once (a working one takes it in as it goes), the orchestrator once it
  // finishes, since it is usually mid-way through acting on something else. The other choice sits beside the box.
  holdsByDefault() { return this.to === "drovr-orchestrator"; }

  send(cx, now = !this.holdsByDefault()) {
    // Pasted images go as their paths on the agent's machine, one per line, which agents open as images.
    const images = [...this.images];
    // Each image at its marker, as its path on a line of its own (so the agent's tool still takes it as an image);
    // one whose marker was typed over goes at the end, as before.
    let typed = this.input.value().trim();
    const rest = [];
    for (const p of images) {
      const m = this.marks[p], at = m ? typed.indexOf(m) : -1;
      if (at < 0) { rest.push(p); continue; }
      // A line break each side only where the marker wasn't already at one, so the rest keeps its spacing.
      const before = typed.slice(0, at).replace(/[ \t]+$/, ""), after = typed.slice(at + m.length).replace(/^[ \t]+/, "");
      typed = `${before}${before && !before.endsWith("\n") ? "\n" : ""}${p}${after && !after.startsWith("\n") ? "\n" : ""}${after}`;
    }
    const message = [typed.trim(), ...rest].filter(Boolean).join("\n");
    if (!message || !this.to) return;
    // A marker whose image is still on its way would go as the words "[image N]".
    if (this.uploading > 0) { this.said = "an image is still on its way to the agent; send once it shows above the box"; cx.notify(); return; }
    if (!now && this.state(this.to) === "working") { // kept here, out of the agent's prompt, until it finishes
      this.held = [...this.held, { to: this.to, text: message }];
      this.input.set_value(""); this.keepDraft(); // sent: not to come back after a reload
      this.images = [];
      this.toEnd(3); // it shows at the end of the chat
      cx.notify();
      return;
    }
    // The box clears at once and the message shows as going, at the end of the chat: delivering it is a look at the
    // agent's screen and a paste, on its machine, which can take a moment (more while the agent's own box holds a
    // draft, which hc waits out), and a full box that didn't change read as Enter not taken.
    // Messages go out one at a time, in order: Enter again while one is still going adds the next behind it.
    const shown = this.turnsFor(this.to === "drovr-orchestrator" || this.view.kind === "orchestrator");
    const after = shown.flatMap((t) => t.msgs).filter((m) => m.kind === "to").map((m) => String(m.ts ?? "")).sort().pop() ?? "";
    // typed: what to find in the agent's log once it lands, which has the paths, not the markers, so the first stretch
    // of text between them; raw: the box as it was, to put back if it fails.
    const raw = this.input.value().trim();
    const typedPart = raw.split(/\[image \d+\]/).map((x) => x.trim()).find(Boolean) ?? "";
    this.outbox = [...this.outbox, { to: this.to, text: message, typed: typedPart, raw, images, after }];
    this.input.set_value(""); this.keepDraft(); this.images = []; this.toEnd(3); // sent: not to come back after a reload
    cx.notify();
    this.flush(cx);
  }

  flush(cx) {
    if (this.flushing) return;
    this.flushing = true;
    cx.spawn(async (cx) => {
      while (this.outbox.length) {
        const m = this.outbox[0];
        const ok = await this.deliver(m.text, cx, m.to);
        this.outbox = this.outbox.slice(1);
        cx.notify();
        // Claude's log leaves out what starts with / or ! (commands), and images alone have no words to find, so
        // those aren't kept waiting for it.
        if (ok && m.typed && !/^[/!]/.test(m.typed)) this.sent = [...this.sent, { to: m.to, text: m.text, typed: m.typed, after: m.after, at: Date.now() }];
        if (ok) { this.atEnd = false; continue; }
        // It failed: it and everything queued behind it for that agent stay together and in order. Marked failed
        // unless it was refused (nothing typed): those go by themselves once the agent can take them.
        const rest = this.outbox.filter((x) => x.to === m.to);
        this.outbox = this.outbox.filter((x) => x.to !== m.to);
        if (rest.length) this.held = [...this.held, ...[m, ...rest].map((x) => ({ to: x.to, text: x.text, failed: ok === false }))];
        else if (m.to === this.to && !this.input.value().trim() && !this.images.length) {
          this.input.set_value(m.raw ?? m.typed); this.images = m.images; // back in the box, to change and send again
        } else {
          // You have moved on (another agent, or a new message): it waits with the held ones, where "send now",
          // × and a click to change it all work, rather than in a box now meant for something else.
          this.held = [...this.held, { to: m.to, text: m.text, failed: ok === false }];
        }
        cx.notify();
      }
      this.flushing = false;
      this.loadView(cx);
    });
  }

  // Take one held message out of the list, found by what it is (its mark too: the same words may wait twice, once
  // marked), not where it was drawn: release() may have sent and removed others since. False if it is gone (sent
  // already).
  takeHeld(h) {
    const list = this.held, i = list.findIndex((x) => sameHeld(x, h));
    if (i < 0) return false;
    this.held = list.filter((_x, j) => j !== i);
    return true;
  }

  // A held message back into the box (after anything already there), to be changed and sent again.
  unhold(h, cx) {
    if (!this.takeHeld(h)) return;
    if (h.to !== this.to) { this.to = h.to; this.loadView(cx); } // its chat, at once
    const now = this.input.value().trim();
    this.input.set_value(now ? `${now}\n${h.text}` : h.text);
    this.input.focus();
    cx.notify();
  }

  // One held message, sent at once; kept if the send fails, with the mark it had unless this try may have typed it.
  async releaseOne(h, cx) {
    if (this.held.some((x) => sameHeld(x, h) && trying(x))) return; // it is being sent this moment
    if (!this.takeHeld(h)) return;
    const ok = await this.deliver(h.text, cx, h.to);
    if (!ok) { this.held = [{ to: h.to, text: h.text, failed: !!h.failed || ok === false }, ...this.held]; cx.notify(); } // drawn again: deliver's own drawing came before it was back
  }

  // Send what is held for one terminal (see sendHeld). Whether it can take them, and what goes, are settled when its
  // turn has come, not when the look asked: behind another delivery the agent may have begun a turn, or a message
  // been dropped or taken back.
  async release(to, cx) {
    await this.inTurn(async () => {
      let state = this.herdrState(to);
      if (state === "working" && await shellsOnly(this.view.on ?? null, to)) state = "idle"; // asked now: the look's answer may be old
      if (state === "idle" || state === "done") await sendHeld(this.heldKey(), to, (text) => this.typeNow(text, cx, to));
    });
    cx.notify();
  }

  // One delivery at a time from this pane (Enter, held ones released, "send now"): two pastes into one agent's
  // box at once could run together. What f does begins when its turn has come.
  async inTurn(f) {
    const before = this.lane ?? Promise.resolve();
    let done;
    this.lane = new Promise((r) => { done = r; });
    await before;
    try { return await f(); } finally { done(); }
  }

  deliver(message, cx, to = this.to) { return this.inTurn(() => this.typeNow(message, cx, to)); }

  // True if it went, null if drovr refused it (nothing was typed), false if the send failed (it may have gone in).
  async typeNow(message, cx, to) {
    try {
      const about = this.view.kind === "task" && to === "drovr-orchestrator";
      const text = about ? `About task ${this.view.id} (${this.view.name}): ${message}` : message;
      await deliverText(this.view.on, to, text);
      if (this.shellsIdle) delete this.shellsIdle[to]; // it has a turn to take now, so it is working until the next look
      this.say(to, null);
      return true;
    } catch (e) {
      this.say(to, String(e?.message ?? e));
      return e?.typed === false ? null : false;
    } finally {
      cx.notify();
    }
  }

  // One after another, in the order pressed: Down, Down, Enter sent side by side could arrive in any order.
  // The screen is read again from a task: the handler's cx is gone once the key has been sent.
  keys(key, cx) {
    const to = this.to;
    this.keyChain = (this.keyChain ?? Promise.resolve()).then(() => exec("hc", ["keys", to, key], { on: this.view.on, timeout: 10000 })).catch(() => {});
    const sent = this.keyChain;
    cx.spawn(async (cx) => { await sent; if (sent === this.keyChain) this.loadView(cx); }); // once, after the last key
  }

  // Its turn, as its own stop key would; hc knows which that is for each tool. Only while hc says it works, looked at
  // now: the bar is drawn from a look a few seconds old, and Esc at an idle prompt does other things (a second one opens
  // Claude's rewind, or Codex's edit of the last message). One at a time, for the same reason.
  // Shows "Stopping…" on its Working line meanwhile, and looks again after a moment: Claude writes that the turn was
  // interrupted into its log a second or two after it stops, and the line would say Working until then.
  stop(cx, to) {
    if (this.stopping || !to) return;
    const on = this.view.on;
    this.stopping = to;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("hc", ["get", "--json", to], { on, timeout: 5000 });
        // Working, and not only keeping a shell alive at its prompt (see shellsOnly).
        if (r.code === 0 && JSON.parse(r.stdout)?.status?.state === "working" && !(await shellsOnly(on, to))) {
          const out = await exec("hc", ["interrupt", "--json", to], { on, timeout: 20000 });
          // Claude takes Esc with a message queued as "send that now" and carries on; a second stop ends it.
          this.say(to, JSON.parse(out.stdout || "{}")?.outcome === "still_working" ? "still working: it took in a message you queued instead; stop again to end it" : null);
        }
      } catch {}
      this.loadView(cx);
      await cx.sleep(2000);
      this.loadView(cx);
      await cx.sleep(2000);
      this.stopping = null;
      this.loadView(cx);
      cx.notify();
    });
  }


  // The model under the box, as the agent's own status line shows it; click it for the others its tool offers, then
  // the efforts the one picked takes. Mid-turn too: the agent carries on with the new model. Not while it asks something.
  modelPicker(c, sz, shownModel, state, look) {
    const m = this.models[this.to] ?? {}, d = m.data;
    const cur = d?.models?.find((x) => x.id === d.model);
    const label = m.busy ? "switching…" : cur ? `${cur.name}${d.effort ? ` ${d.effort}` : ""}` : shownModel ?? d?.model ?? "";
    const can = !!d?.models?.length && !m.busy && ["idle", "done", "working", "error"].includes(state); // error: a turn that failed, often on the model's usage limit
    // A button while it can switch; plain text while it asks something or is switching, when a click would do nothing.
    const trigger = (can ? look(div().id("model-trigger")) : div().id("model-trigger").text_color(m.busy ? c.accent : c.muted))
      .child(label + (can ? " ▾" : ""));
    if (!can) { this.pickOpen = false; this.pickStep = null; return trigger; } // shut, so it does not open by itself once the turn ends
    // Two steps in one small menu, as Codex does it: the model, then (if it takes any) its thinking level, which makes
    // the switch and shuts the menu. Shut before the second step, nothing changes. ← goes back to the models.
    if (this.pickStep && this.pickStep.to !== this.to) this.pickStep = null; // another agent's, left with the menu open
    const step = this.pickStep ? d.models.find((x) => x.id === this.pickStep.model) : null;
    const row = (id, text, on, fn, extra) => h_flex().id(id).px(sz(8)).py(sz(3)).gap(sz(8)).rounded(4).cursor_pointer()
      .text_color(on ? c.accent : c.foreground).when(on, (el) => el.bg(c.selected)).hover((el) => el.bg(c.hover))
      .on_click((_e, cx) => fn(cx)).child(div().flex_1().child(text)).when(!!extra, (el) => el.child(div().text_color(c.dim).child(extra)));
    const done = (model, effort, cx) => {
      this.pickOpen = false; this.pickStep = null;
      if (model !== d.model || (effort && effort !== d.effort)) cx.spawn(async (cx) => this.switchModel(model, effort, cx)); // it awaits, so not this click's cx
      cx.notify();
    };
    const choose = (x, cx) => {
      if (x.efforts?.length) { this.pickStep = { to: this.to, model: x.id }; cx.notify(); } else done(x.id, undefined, cx);
    };
    const main = d.models.filter((x) => !x.more), more = d.models.filter((x) => x.more);
    const list = (xs) => xs.map((x) => row(`model-${x.id}`, x.name, x.id === d.model, (cx) => choose(x, cx), x.efforts?.length ? "›" : null));
    // The level it runs at is marked, on its own model; on another, the same level if it takes it.
    const level = step && (step.efforts.includes(d.effort) ? d.effort : null);
    const content = v_flex().p(sz(4)).gap(sz(1)).min_w(sz(180)).bg(c.background).border_1().border_color(c.border).rounded(6).shadow_md()
      .text_size(sz(12))
      .when(!!step, (el) => el
        .child(h_flex().id("model-back").px(sz(8)).py(sz(3)).gap(sz(6)).rounded(4).cursor_pointer().text_color(c.muted).hover((x) => x.bg(c.hover))
          .on_click((_e, cx) => { this.pickStep = null; cx.notify(); })
          .child("←").child(div().font_semibold().text_color(c.foreground).child(step.name)))
        .child(div().px(sz(8)).pt(sz(2)).text_size(sz(10.5)).text_color(c.dim).child("thinking"))
        .children(step.efforts.map((e) => row(`effort-${e}`, e, e === level, (cx) => done(step.id, e, cx)))))
      .when(!step, (el) => el.child(v_flex().id("model-list").max_h(sz(300)).overflow_y_scroll().gap(sz(1))
        .children(list(main))
        .when(more.length > 0, (x) => x.child(div().px(sz(8)).pt(sz(6)).pb(sz(2)).text_size(sz(10.5)).text_color(c.dim).child("more")).children(list(more)))));
    return Popover.new("model-pick").anchor("bottom_left").open(this.pickOpen)
      .on_open_change((open, cx) => {
        this.pickOpen = open;
        this.pickStep = null;
        if (open) this.loadModels(cx, true);
        cx.notify();
      })
      .trigger(trigger).content(content);
  }

  // A link in Markdown, opened by `open`; Ctrl-clicked (Cmd on a Mac) or middle-clicked, in the browser. A link reports
  // a click of any button, but not which, nor the keys held, so the press before it is read.
  // Named, by the text's own id: Herdr knows an element that takes presses and has no name by where it comes in the
  // drawing, and takes the text inside for a new one whenever that changes (a message before it drawn or no longer
  // drawn). A text of more than 4 KB is then laid out again a few frames late: its box shrank to a line and grew
  // back, moving everything under it, and at the end of a chat leaving the view that far above the end.
  ctrlLinks(id, view, open, browser = openUrl) {
    if (this.sel?.id === id) this.selDrawn = true; // see picks
    return div().id(`${id}-links`).on_mouse_down("left", (e) => { this.ctrlAt = withCtrl(e) ? Date.now() : 0; })
      .on_mouse_down("middle", () => { this.ctrlAt = Date.now(); })
      // What is selected in it, kept for copyPicked: Herdr reports a selection once it settles, and its clearing.
      .child(view.on_selection_change((s, cx) => {
        const was = !!this.picks();
        if (s?.text) this.sel = { id, text: s.text, to: this.to }; // of that agent's chat: gone with it
        // Cleared: kept a moment longer, as a press on the Copy button may be what cleared it.
        else if (this.sel?.id === id && !this.sel.goneAt) { this.sel.goneAt = Date.now(); cx.timer.after(600, (cx) => cx.notify()); }
        if (was !== !!this.picks()) cx.notify(); // the copy button comes and goes
      }).on_link_click((url, cx) => {
        if (Date.now() - (this.ctrlAt ?? 0) < 2000) { this.ctrlAt = 0; browser(url, cx); } else open(url, cx);
      }));
  }

  // The text selected in the chat, onto the clipboard. Done here and not left to the text's own Ctrl+C: selecting
  // doesn't reliably give the text the keyboard (the message box may keep it), and then that key copied nothing.
  // Only while its text is still drawn: one scrolled far off, or behind the Terminal view, is not what Copy would
  // be read as meaning.
  picks() {
    const s = this.sel;
    return s && s.to === this.to && this.selDrawn && !(s.goneAt && Date.now() - s.goneAt > 500) ? s.text : "";
  }
  copyPicked(cx) {
    if (!this.picks()) return false;
    cx.write_to_clipboard(this.picks());
    this.copiedAt = Date.now();
    cx.timer.after(1500, (cx) => cx.notify());
    cx.notify();
    return true;
  }

  // A pull request beside this chat (drawn by renderPR, as in its own window), replacing the one shown.
  showPR(url, cx) {
    if (this.pr?.url === url) return;
    this.pr = { url, on: this.view.on ?? null, prs: this.task?.prs ?? [] };
    Object.assign(this, { prData: null, prErr: null, prConfirm: false, prApprove: false, prAdmin: false, prActErr: null,
      prReady: undefined, prUnknownRetried: false, prChecksOpen: false, prActing: null, prBusy: false });
    this.prOverScroll?.scroll_to_item(0); // a PR starts at its top, not where the last one was left
    cx.spawn(async (cx) => this.loadPR(cx));
    cx.notify();
  }

  // The chat, and a pull request beside it when one is open: the chat keeps at least its narrow width; ⤢ gives the
  // pull request the whole pane.
  renderView(cx) {
    // Off screen (another task's tab, or behind a zoomed terminal): only the background. Herdr redraws every copy of
    // this mod whenever agents, terminals, focus or shared state change, and they share one engine: with a chat per
    // task, each drawing its whole history every time, a busy moment ran past what a render may take ("This view could
    // not be re-rendered"). A focus change is one of those redraws, so a chat is drawn in full the moment it shows.
    // Its state (the box, the scroll, a pull request beside it) lives on the view, not in what is drawn.
    const seen = this.inSight();
    // Back in view: every message is laid out afresh, a long one a few frames late. Each keeps its last height
    // meanwhile, as one drawn again after being an empty box does (see the list). And if messages came while away, or
    // the chat was at its end, it is settled at the end over the next few checks.
    if (seen && this.wasAway) {
      this.drawnWas = new Set();
      if (!this.atEnd || this.anchor?.pinned) this.toEnd(3);
    }
    this.wasAway = !seen;
    if (!seen) return div().size_full().bg(theme().background);
    // Measured so a change of its width keeps the bottom of the chat where it was (see keepBottom).
    const chat = div().id("chat-col").size_full().on_size_change(({ width, height }, cx) => { this.chatColH = height; this.keepBottom(width, cx); }).child(this.renderChatView(cx))
      // A picture clicked in the chat (see pictures): as large as fits, over the chat, which stays as it was underneath.
      // The column's size is in window px, the picture's in the script's.
      .when(!!this.bigPic, (el) => { const z = Number(settings()?.zoom) || 1; return el.child(div().id("pic-big").absolute().inset_0().flex().items_center().justify_center()
        .bg(theme().background).cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); this.bigPic = null; cx.notify(); })
        .child(image(`drovr-pictures/${this.bigPic}`).max_w(Math.max(100, (this.chatW ?? 800) / z - 24)).max_h(Math.max(100, (this.chatColH ?? 600) / z - 24)))); });
    // In the same place with or without a pull request beside it (the row, then its first column), so opening one
    // is a change of the chat's width, not a new chat.
    if (!this.pr) return h_flex().id("chat-pr").size_full().bg(theme().background).child(div().flex_1().min_w(0).h_full().child(chat)); // no 280 floor alone: a narrow split
    const c = theme();
    // The line between them drags to share the width (the chat keeps at least 280, the pull request 360: its bar with
    // Close fits). The share is kept for every chat and the next start, written once the drag ends: shared state
    // redraws every pane. In a row too narrow for both minimums the line doesn't drag, and the old split is kept.
    const W = this.rowW ?? 0, GRIP = 5;
    const sizable = W >= 280 + GRIP + 360;
    const share = this.dragShare ?? shared("drovr-pr-share") ?? 0.6;
    const clamp = (f) => Math.min(Math.max(f, 360 / W), 1 - (280 + GRIP) / W);
    const prW = sizable ? Math.floor(W * clamp(share)) : null;
    return h_flex().id("chat-pr").size_full().bg(c.background)
      .on_size_change(({ width }, cx) => { if (width !== this.rowW) { this.rowW = width; cx.notify(); } })
      .on_window_mouse_move((e, cx) => {
        if (!this.drag || !sizable) return;
        if (e.pressed_button !== "left") { this.endDrag(); cx.notify(); return; } // let go outside the window
        this.dragShare = clamp(this.drag.share - (e.position.x - this.drag.x) / (W || 1));
        cx.notify();
      })
      .on_window_mouse_up("left", (_e, cx) => { if (this.drag) { this.endDrag(); cx.notify(); } })
      .when(!this.prWide, (x) => x.child(div().flex_1().min_w(280).h_full().child(chat))
        .child(div().id("pr-split").w(GRIP).h_full().flex_none().flex().justify_center().when(sizable, (el) => el.cursor_col_resize())
          .when(sizable, (el) => el.hover((h) => h.bg(c.hover)).when(!!this.drag, (d) => d.bg(c.hover))
            .on_mouse_down("left", (e, cx) => { this.drag = { x: e.position.x, share: clamp(share) }; cx.stop_propagation(); }))
          .child(div().w(1).h_full().bg(c.border))))
      .child(div().h_full().when(this.prWide, (x) => x.flex_1()).when(!this.prWide, (x) => (prW ? x.w(prW).flex_none() : x.w_3_5())).min_w(0).child(this.safePR(c)));
  }

  // A Mermaid diagram as a picture: drawn once by `drovr diagram` on this machine (in a headless browser: the panel
  // can show an SVG but can't run Mermaid) into a file named by its text and the theme, in a folder of the app's own
  // (not the mod's: nothing there to reload), shown once it's there. One drawn at a time, so a chat full of them
  // doesn't start a browser for each at once. Until it's drawn, or if it can't be (no browser, a mistake in it), its text.
  diagram(id, src, cx) {
    const bg = /^#([0-9a-f]{6})/i.exec(theme().background ?? "")?.[1];
    const dark = !bg || (0.299 * parseInt(bg.slice(0, 2), 16) + 0.587 * parseInt(bg.slice(2, 4), 16) + 0.114 * parseInt(bg.slice(4, 6), 16)) / 255 < 0.5;
    const fnv = (s, h) => { for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 16777619) >>> 0; return h.toString(16).padStart(8, "0"); };
    const key = `${dark ? "d" : "l"}|${src}`, name = `${fnv(key, 2166136261)}${fnv(key, 3735928559)}`;
    const all = (this.diagrams ??= new Map()), d = all.get(name);
    if (!d && !checking()) {
      all.set(name, { busy: true }); // asked once; the answer comes back below
      (this.diagramQ ??= []).push({ name, src, dark });
      if (!this.diagramBusy) {
        this.diagramBusy = true;
        cx.spawn(async (cx) => {
          for (let q; (q = this.diagramQ.shift());) {
            const r = await exec("drovr", ["diagram", `${appHome()}/drovr-diagrams/${q.name}.svg`, q.src, "--theme", q.dark ? "dark" : "default"], { timeout: 70000 })
              .catch((e) => ({ code: 1, stderr: String(e) }));
            const [w, h] = r.code === 0 ? r.stdout.trim().split(/\s+/).map(Number) : [];
            all.set(q.name, w > 0 && h > 0 ? { w, h } : { failed: true });
            cx.notify();
          }
          this.diagramBusy = false;
        });
      }
    }
    if (!d?.w) return TextView.markdown(id, "```mermaid\n" + src + "\n```").selectable(true);
    // As wide as it was drawn, or narrower to fit the chat (whose width is in window px, these in the script's).
    const room = Math.max(120, (this.chatW ?? 800) / (Number(settings()?.zoom) || 1) - 60), k = Math.min(1, room / d.w);
    return div().id(id).py(4).child(image(`drovr-diagrams/${name}.svg`).w(d.w * k).h(d.h * k));
  }

  // The pictures a message names by path (one you attached, a screenshot an agent made), small, under its text, as the
  // page shows them. A mod can only show an image from under Herdr's folder, so each is copied there once from the
  // agent's machine (copies over a month old are cleared out); one that isn't there, or isn't a picture, shows nothing. A click
  // shows one as large as the pane allows, over the chat (see bigPic); a click there puts it away. Only plain paths, which also
  // makes them safe to hand to a shell: absolute ones anywhere, and ones under the task's worktree (where agents write
  // from) when written as a link's or image's address, in a code span, or from "./".
  pictures(id, text, sz, cx) {
    const on = this.view.on ?? "", fnv = (s, h) => { for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 16777619) >>> 0; return h.toString(16).padStart(8, "0"); };
    const wt = String(this.task?.worktree ?? "").replace(/\/+$/, "");
    const paths = [...new Set([...[...String(text ?? "").matchAll(/(?<![\w@%+=:,.\/~-])\/[\w@%+=:,.\/-]+\.(?:png|jpe?g|gif|webp)\b/gi)].map((m) => m[0]),
      ...(/^\/[\w@%+=:,.\/-]+$/.test(wt) && !this.turnsOrch // the orchestrator's chat, shown in a task's view, is not written from its worktree
        // Each part starts with something other than a dot, so a long run of "./" can be read one way only.
        ? [...String(text ?? "").matchAll(/(?:\]\(|`|(?<![\w@%+=:,.\/~-])(?=\.\/))((?:\.{1,2}\/)*[\w@%+=:,-][\w@%+=:,.-]*(?:\/[\w@%+=:,-][\w@%+=:,.-]*)*\.(?:png|jpe?g|gif|webp))(?=[)`\s,;:!?"'*]|\.(?:\s|$)|$)/gi)].map((m) => `${wt}/${m[1].replace(/^(?:\.\/)+/, "")}`) : [])])].slice(0, 6);
    const shown = paths.map((path) => {
      const key = `${on}|${path}`, name = `${fnv(key, 2166136261)}${fnv(key, 3735928559)}${path.slice(path.lastIndexOf(".")).toLowerCase()}`;
      const d = PICTURES.get(name);
      if (!d && !checking()) {
        PICTURES.set(name, "asked"); // once; the answer comes back below
        cx.spawn(async (cx) => {
          const r = await exec("sh", ["-c", 'mkdir -p "$1" && find "$1" -type f -mtime +30 -delete 2>/dev/null; f="$1/$2" && { [ -s "$f" ] || { hc exec ${3:+--on "$3"} "head -c 15000000 \'$4\'" > "$f.part" 2>/dev/null && [ -s "$f.part" ] && mv "$f.part" "$f" || { rm -f "$f.part"; exit 1; }; }; }',
            "sh", `${appHome()}/drovr-pictures`, name, on, path], { timeout: 60000 }).catch(() => ({ code: 1 }));
          PICTURES.set(name, r.code === 0 ? "here" : "none");
          if (r.code === 0) cx.notify();
        });
      }
      return d === "here" ? name : null;
    }).filter(Boolean);
    return shown.length ? h_flex().id(id).pt(sz(6)).gap(sz(6)).flex_wrap()
      .children(shown.map((name) => div().id(`${id}-${name}`).cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); this.bigPic = name; cx.notify(); })
        .child(image(`drovr-pictures/${name}`).h(sz(140)).max_w(sz(360)).rounded(3)))) : null;
  }

  // The chat's width changed: your place in it is kept. At the end, the end, exactly. Further up, by the messages that
  // were at the window's edges (the scroll can only reveal a message, not take an offset): see below.
  keepBottom(width, cx) {
    if (width === this.chatW) return;
    const narrower = width < this.chatW, first = this.chatW == null;
    this.chatW = width;
    const a = this.anchor;
    if (first || !a) return;
    this.resizedAt = Date.now();
    // At the end: the end. Further up, narrower: every message re-wraps taller and the one at the bottom sinks out of
    // view, so it is revealed at the bottom again. Wider: they get shorter and it rises; the scroll can only reveal a
    // message (with the least movement, so one above lands at the top), so the one that was at the top stays there.
    // One message filling the window (a long reply being read): left alone, as revealing it would jump to one of its
    // ends; the view stays inside it.
    this.wrapChanged();
    if (a.pinned) this.toEnd(3);
    else if (a.top !== a.bot) this.scroll.scroll_to_item(narrower ? a.bot : a.top);
    if (!this.drag) cx.notify(); // a drag redraws on every move already
  }

  endDrag() {
    if (this.dragShare != null) setShared("drovr-pr-share", Math.round(this.dragShare * 1000) / 1000);
    this.drag = null;
    this.dragShare = null;
  }

  // The pull request beside the chat; if drawing it fails, that is said in its place and the chat goes on working.
  safePR(c) {
    try { return this.renderPR(); } catch (e) {
      return v_flex().size_full().p(16).gap(8).text_size(13).child(div().text_color(c.blocked).child(`Couldn't draw this pull request: ${e?.message ?? e}`))
        .child(div().id("pr-close-broken").text_color(c.accent).cursor_pointer().on_click((_e, cx) => { this.pr = null; this.prWide = false; cx.notify(); }).child("Close it"));
    }
  }

  renderChatView(cx) {
    const c = theme();
    // Mods size their own text; the chat follows Herdr's text size (14 by default) so it reads like the terminals.
    const k = (Number(settings()?.font_size) || 14) / 14, sz = (n) => Math.round(n * k * 10) / 10;
    const role = (to) => this.agents.find((a) => a.terminal === to)?.role ?? "it";
    const state = this.to ? this.state(this.to) : null;
    const lines = this.screen.split("\n").filter((l) => l.trim());
    const model = modelOf(this.screen);
    const asking = state === "blocked";
    // Laid out like a coding agent's own terminal: what was asked as a shaded bar, then how long the turn took,
    // then the answer as plain text. Working notes only when asked for.
    // One agent's chat at a time: the one you write to, or, while writing to the orchestrator, the one you last
    // wrote to (the author at first). Mixing several agents' turns made you work out who said what before reading.
    const workers = this.agents.filter((a) => a.terminal !== "drovr-orchestrator");
    const picked = workers.find((a) => a.terminal === this.to);
    if (picked) this.shownRole = picked.role;
    // The orchestrator's chat, from a task: its turns are all its own (see loadView).
    const orchShown = this.view.kind === "task" && this.to === "drovr-orchestrator";
    const turns = this.turnsFor(orchShown || this.view.kind === "orchestrator");
    // Counted from the turns too, not only the live agents: an ended reviewer's turns would otherwise mix in unnamed.
    const roles = [...new Set([...workers.map((a) => a.role), ...turns.map((t) => t.role)])].filter((r) => r !== "orchestrator");
    const shown = orchShown ? null : roles.length > 1 ? [this.shownRole, "author", workers[0]?.role, roles[0]].find((r) => r && roles.includes(r)) : null;
    const which = orchShown ? "orchestrator" : shown; // another chat: from its end
    if (which !== this.lastShown) { if (this.lastShown !== undefined) this.toEnd(3); this.lastShown = which; }
    const items = [];
    for (const t of turns) {
      if (shown && t.role !== shown) continue;
      const asked = t.msgs.find((m) => m.kind === "to");
      // With notes hidden, a turn still running keeps its newest one (dim, as notes are): what it is up to now.
      // Once the turn is done, only the answer.
      const now = t.done ? null : t.msgs.findLast((m) => m.kind === "note");
      for (const m of t.msgs) {
        if (m.kind === "note" && !this.notes && m !== now) continue;
        if (m.kind === "reply") items.push({ kind: "worked", role: t.role, from: asked?.ts, ts: m.ts });
        items.push(m);
      }
      if (!t.done) items.push({ kind: "state", role: t.role, from: asked?.ts });
    }
    // Working with no unfinished turn in its log (woken by a background task, tools only so far, a slash command, or
    // no log yet) still gets its Working line, so the stop beside it is there whenever hc says it works.
    const chatRole = orchShown || this.view.kind === "orchestrator" ? "orchestrator" : shown ?? workers[0]?.role;
    const chatTerm = this.agents.find((a) => a.role === chatRole)?.terminal;
    if (chatTerm && this.state(chatTerm) === "working" && !items.some((m) => m.kind === "state" && m.role === chatRole))
      items.push({ kind: "state", role: chatRole });
    // Scroll to a marker after the last message: revealing a tall last message would stop at its top.
    // The message on its way, or gone but not yet read back (see send), in the chat it was for.
    const going = [...this.sent.map((g) => ({ ...g, gone: true })), ...this.outbox].filter((g) => g.to === this.to);
    if (!this.atEnd && items.length) { this.scroll.scroll_to_item(items.length + this.held.length + going.length); this.atEnd = true; }
    const clock = (ts) => { // local time, as the terminal shows it; with the day once that time has come round again
      const d = new Date(ts ?? "");
      if (isNaN(d)) return "";
      const h = d.getHours();
      const day = Date.now() - d >= 864e5 ? `${"Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[d.getMonth()]} ${d.getDate()}, ` : "";
      return `${day}${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
    };
    const took = (a, b) => {
      const s = Math.max(0, Math.round((new Date(b ?? Date.now()) - new Date(a ?? "")) / 1000));
      if (isNaN(s)) return "";
      return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`;
    };
    // A turn still running counts in whole minutes, as it is only redrawn once a minute.
    const running = (a) => { const t = took(a); return !t || t.endsWith("s") && !t.includes("m") ? "" : ` for ${t.replace(/ \d+s$/, "")}`; };
    const gutter = (mark, color) => div().flex_none().w(sz(16)).text_color(color).child(mark);
    // A pull request's or issue's link opens beside the chat; with Ctrl held or a middle click, any link goes to the browser.
    const mdOne = (id, text) => this.ctrlLinks(id, TextView.markdown(id, mdLinked(text, this.task?.prs, this.task?.status?.refs)).selectable(true),
      (url, cx) => (SHOWN_LINK(url) ? this.showPR(url.replace(/\/$/, ""), cx) : openLink(url, cx, this.view.on ?? null, this.task?.prs)));
    // A Mermaid diagram (a ```mermaid block) drawn as a picture between the text around it (see diagram). Code blocks
    // are found in order, as the page does, so one quoted inside another block stays text.
    const md = (i, text) => { const pics = this.pictures(`msg-${i}-pics`, text, sz, cx); return pics ? v_flex().child(mdText(i, text)).child(pics) : mdText(i, text); };
    const mdText = (i, text) => {
      const s = String(text ?? ""), parts = [];
      let at = 0;
      for (const f of s.matchAll(/^```([^\n`]*)\n([\s\S]*?)\n```[ \t]*$/gm)) {
        if (f[1].trim().toLowerCase() !== "mermaid") continue;
        parts.push(s.slice(at, f.index), f[2]);
        at = f.index + f[0].length;
      }
      if (!parts.length) return mdOne(`msg-${i}`, s);
      parts.push(s.slice(at));
      return v_flex().gap(6).children(parts.map((p, j) => (j % 2 ? this.diagram(`msg-${i}-d${j}`, p, cx) : p.trim() ? mdOne(`msg-${i}-${j}`, p) : null)).filter(Boolean));
    };
    const keys = {};
    const keyOf = (m) => { const k = `${m.ts}|${m.kind}|${m.from ?? m.role ?? ""}`; keys[k] = (keys[k] ?? 0) + 1; return `${k}|${keys[k]}`; };
    const itemKeys = items.map(keyOf); // once: keyOf counts repeats as it goes
    // The chat is its newest 40 turns: each new turn takes the oldest off the top, and what you read further up would
    // move up by that turn's height. Its height stays as empty space above the first message (see the list), so
    // nothing moves, until you are back at the end. Per chat; and gone with the heights it was measured in.
    const had = this.keysWas;
    this.keysWas = { which, wrap: this.wrap ?? 0, keys: itemKeys };
    if (had?.which !== which || had.wrap !== (this.wrap ?? 0) || this.atBottom()) this.topPad = 0;
    else {
      const now = new Set(itemKeys), first = had.keys.findIndex((k) => now.has(k));
      if (first < 0) this.topPad = 0; // nothing of it left: another chat's worth
      else for (const k of had.keys.slice(0, first)) this.topPad = (this.topPad ?? 0) + (this.itemH?.get(k) ?? 0);
    }
    // Never more of it than is above the window: once what you were reading has itself dropped off, or you scroll up
    // into the space, it would be all there is on screen. What reaches into the window goes, which brings the oldest
    // message left to the window's top.
    this.topPad = Math.min(this.topPad ?? 0, Math.max(0, this.scroll.offset().y));
    // Where the chat's window is, from the last layout, for keepBottom: whether it is at the end, and which messages are
    // at its top and bottom (from each message's measured height). Noted here, before a new width is laid out; not
    // while a resize goes on (a drag), when the layout read here may not have the last restore in it yet.
    if (!(Date.now() - (this.resizedAt ?? 0) < 400)) {
      const p = this.scroll, y = p.offset().y, vh = p.viewport_size().height, hs = this.itemH ??= new Map();
      let at = this.topPad ?? 0, top = 0, bot = 0;
      items.forEach((m, i) => { const h = hs.get(itemKeys[i]) ?? 0; if (at + h <= y) top = i + 1; if (at < y + vh) bot = i; at += h; });
      // The window got shorter or taller with the chat at its end (the box grew a line, a question's card came): the end again.
      if (this.chatH != null && vh !== this.chatH && this.anchor?.pinned) this.toEnd(3);
      this.chatH = vh;
      this.anchor = { pinned: this.atBottom() || this.settle > 0, top: Math.min(top, Math.max(0, items.length - 1)), bot };
      if (hs.size > 2 * items.length + 50) { const now = new Set(itemKeys); for (const k of hs.keys()) if (!now.has(k)) hs.delete(k); } // gone from the chat
    }
    const font = `${settings()?.font_size}|${settings()?.font_family}`; // another text size: other heights
    if (font !== this.fontWas) { if (this.fontWas) this.wrapChanged(); this.fontWas = font; }
    // Back from the terminal view, heights are measured afresh: a message drawn only a moment before the switch may
    // have reported a height its text hadn't settled into, and it aged as settled while nothing was laid out.
    const term = this.termView();
    if (this.termWas && !term) this.wrapChanged();
    this.termWas = term;
    this.itemH ??= new Map();
    // Not while the terminal view is up: no message is drawn then, so none would be measured.
    const known = this.termView() ? itemKeys.map(() => undefined) : this.heightsNow(itemKeys), drawn = this.drawnNow(known);
    // A message drawn again after being an empty box keeps that height at least, for a moment: its text is laid out
    // anew, a long one a few frames late, and the box would shrink to nothing and grow back, moving what you read.
    // Only a height known for this width: after a change of width the old one would be kept as if measured. What the
    // box reports meanwhile is kept: it is never under that height, and Herdr reports a size once, when it changes.
    const back = (this.backAt ??= new Map()), was = this.drawnWas ?? new Set(), nowAt = Date.now();
    for (const [k, at] of back) if (nowAt - at >= SETTLE) back.delete(k); // lifted
    itemKeys.forEach((k, i) => { if (!drawn[i]) back.delete(k); else if (this.drawnWas && !was.has(k) && known[i] != null) { back.set(k, nowAt); this.settleAt = Math.max(this.settleAt ?? 0, nowAt + SETTLE); } });
    if (!this.termView()) this.drawnWas = new Set(itemKeys.filter((_k, i) => drawn[i]));
    const floor = (k) => (nowAt - (back.get(k) ?? -Infinity) < SETTLE ? this.itemH.get(k) : null);
    const bubble = (m, i) => {
      // drovr's own note in a turn, such as "author's turn was interrupted": said as it is, not taken for a Working line.
      if (m.kind === "state" && m.text) return h_flex().pt(sz(12)).text_color(c.dim)
        .child(gutter("•", c.dim)).child(div().child(m.text));
      if (m.kind === "state") {
        // Stop beside what it stops: this agent's turn, while hc says it works.
        const term = this.agents.find((a) => a.role === m.role)?.terminal;
        const stopping = !!term && this.stopping === term;
        return h_flex().pt(sz(12)).gap(sz(8)).items_center().text_color(c.dim)
          .child(gutter("•", c.dim)).child(div().child(stopping ? "Stopping…" : `Working${running(m.from)}…`))
          .when(!!term && !stopping && this.state(term) === "working", (el) => el.child(btn(`stop-${term}`,
            h_flex().gap(sz(5)).items_center().text_size(sz(12)).child(div().flex_none().w(sz(8)).h(sz(8)).rounded(1).bg(c.blocked)).child("Stop"),
            (cx) => this.stop(cx, term))));
      }
      if (m.kind === "worked") return h_flex().pt(sz(12)).text_color(c.dim)
        .child(gutter("•", c.dim)).child(div().child(`Worked${m.from ? ` for ${took(m.from, m.ts)}` : ""} · ${clock(m.ts)}`));
      if (m.kind === "note") return h_flex().pt(sz(6)).items_start().text_color(c.dim).text_size(sz(12))
        .child(gutter("·", c.dim)).child(div().flex_1().min_w(0).child(md(i, m.text)));
      if (m.kind === "to") { // what was asked: by you, or by the orchestrator or another agent (named)
        const you = m.from === "person";
        // What the panel or page put in front of a message to the orchestrator shows as the ▸ task the box has.
        const about = m.to === "orchestrator" ? String(m.text ?? "").match(/^About task (\S+) \((.*?)\): ([\s\S]*)$/) : null;
        return h_flex().px(sz(8)).py(sz(8)).items_start().rounded(4).bg(c.hover) // its space above: on its measured box (see the list)
          .child(div().flex_none().pr(sz(8)).text_color(c.dim).child(`${you ? "" : `${m.from} `}›`))
          .child(v_flex().flex_1().min_w(0)
            .when(!!about, (el) => el.child(div().text_size(sz(11)).text_color(about[1] === this.view.id ? c.accent : c.muted).child(`▸ ${about?.[2] || about?.[1]}`)))
            .child(md(i, about ? about[3] : m.text)));
      }
      return h_flex().pt(sz(6)).items_start() // the answer
        .child(gutter("•", c.foreground)).child(div().flex_1().min_w(0).child(md(i, m.text)));
    };
    const small = (id, text, fn, on = false) => div().id(id).flex_none().px(6).py(1).rounded(4).cursor_pointer().text_size(sz(11))
      .text_color(on ? c.foreground : c.accent).when(on, (el) => el.bg(c.selected)).hover((el) => el.bg(c.hover))
      .on_click((_e, cx) => { fn(cx); cx.notify(); }).child(text);
    // A button that looks like one: a bordered chip, lit while it is on.
    const btnLook = (el, on = false) => el.flex_none().px(sz(8)).py(sz(2)).rounded(5).border_1()
      .border_color(on ? c.accent : c.border).bg(on ? c.selected : c.chrome).text_color(on ? c.foreground : c.muted)
      .cursor_pointer().hover((x) => x.bg(c.hover).text_color(c.foreground));
    const btn = (id, text, fn, on = false) => btnLook(div().id(id), on).on_click((_e, cx) => { fn(cx); cx.notify(); }).child(text);
    const bar = headerSwitch() && !this.view.popout; // the pane's bottom bar carries who, Chat | Terminal and direct
    // The terminal's font, so the chat reads like the panes beside it.
    return v_flex().id("drovr-view").size_full().bg(c.background).text_color(c.foreground).text_size(sz(13))
      // The box is where typing goes. A plain click anywhere in the chat puts the cursor back in it; a drag (selecting
      // text to copy) or a double-click (a word) leaves the selection alone.
      .on_mouse_down("left", (e) => { this.pressed = { ...e.position, n: e.click_count }; this.presses = (this.presses ?? 0) + 1; })
      .on_mouse_up("left", (e, cx) => {
        const p = this.pressed;
        this.pressed = null;
        if (!p || p.n !== 1 || Math.hypot(e.position.x - p.x, e.position.y - p.y) > 4) return;
        // Once the click has done its own job, and only if the chat is still what's shown (not after "Terminal").
        // A second press meanwhile (a double-click selecting a word) cancels it.
        const press = this.presses;
        cx.timer.after(150, () => { if (press === this.presses && !this.typing && this.inSight()) this.input.focus(); });
      })
      // A turn of the wheel shows what it brings into reach at once, not at the next check (see drawnNow). And one turned
      // upward is the reader leaving the end: the scrolls to the end still to come (see toEnd) would take them back.
      .on_scroll_wheel((e, cx) => {
        if (e.delta.y > 0) this.settle = 0;
        cx.timer.after(30, (cx) => { if (this.bandNow() !== this.band || this.inTopPad()) cx.notify(); });
      })
      // Typing while the keyboard is elsewhere in the chat (on selected text, say) goes into the box as well. Copy and
      // other shortcuts are left alone: only a key that types a character, without Ctrl, Alt or the system key.
      .on_key_down((e, cx) => {
        // Copy, by the usual key or a terminal's, takes the chat's selection unless text is selected in the box itself.
        if (["ctrl-c", "ctrl-shift-c", "ctrl-insert", "cmd-c"].includes(e.keystroke) && this.picks()) {
          const r = this.input.selected_range();
          if (!(this.typing && r.start !== r.end) && this.copyPicked(cx)) { cx.stop_propagation(); return; }
        }
        if (this.typing || !e.key_char || e.key_char.length !== 1 || e.key_char < " "
          || e.modifiers.control || e.modifiers.alt || e.modifiers.platform) return;
        const text = this.input.value() + e.key_char;
        this.input.set_value(text);
        this.input.focus();
        this.input.set_selected_range({ start: text.length, end: text.length });
        cx.stop_propagation();
      })
      .font_family(String(settings()?.font_family || "JetBrains Mono")) // Herdr's terminal font, so the chat matches it
      // Its name and Chat | Terminal, where no bar under the panes has them (outside the drovr layout). The
      // orchestrator's window has a title bar.
      .when(!headerSwitch() && !this.view.popout, (el) => el.child(h_flex().px(12).pt(8).pb(6).gap(6).items_center().border_b_1().border_color(c.input).bg(c.chrome)
        .child(div().flex_1().min_w(0).truncate().font_semibold().child(this.view.kind === "orchestrator" ? "Orchestrator" : this.view.name))
        .child(small("mode-chat", "Chat", () => this.showChat(), !this.mine() || this.mine().zoomed))
        .child(small("mode-terminal", "Terminal", () => this.showTerminal(), !(!this.mine() || this.mine().zoomed)))))
      // Terminal view: no messages, only the box and what goes with it, at the foot until the layout has made this
      // pane just that tall (see layTerminal).
      .when(this.termView(), (el) => el.child(div().flex_1().min_h(0)))
      .when(!this.termView(), (el) => el.child(div().id("view-body").flex_1().min_h(0).px(sz(12)).pt(this.topPad ?? 0).overflow_y_scrollbar().text_size(sz(13))
        .track_scroll(this.scroll)
        // Each message keyed by what it is, not where it sits: the chat is the last 40 turns, so a new turn shifts
        // every position, and position keys made every message lay out again, jumping the scroll up.
        // Each in a box that notes its height, for keepBottom and for the boxes of those not drawn (see drawnNow).
        // (an ask's space above is padding on that box, not a margin on the ask, so the box's height includes it).
        .children(items.map((m, i) => { const k = itemKeys[i]; return div().id(`mh-${k}`).when(m.kind === "to", (x) => x.pt(sz(14)))
          .on_size_change(({ height }) => { if (drawn[i]) this.itemH.set(k, height / (Number(settings()?.zoom) || 1)); })
          .when(!drawn[i], (x) => x.h(this.itemH.get(k))).when(drawn[i], (x) => x.when(floor(k) != null, (y) => y.min_h(floor(k))).child(bubble(m, k))); }))
        // Held messages where they will land, at the end: shaped like what was asked but hollow and muted, since they
        // have not gone yet. Over each, who it waits for and "send now"; click the text to take it back and change it.
        .children(this.held.map((h, n) => v_flex().id(`held-${n}`).mt(sz(14)).px(sz(8)).py(sz(6)).gap(sz(4)).rounded(4)
          .border_1().border_color(c.input).text_color(c.dim)
          .child(h_flex().gap(sz(6)).items_center().text_size(sz(11))
            .child(div().flex_1().when(!!h.failed, (x) => x.text_color(c.blocked)).child(h.failed ? `not sent to ${role(h.to)}` : `⏸ waiting for ${role(h.to)} to finish`))
            .child(small(`held-now-${n}`, "send now", (cx) => cx.spawn(async (cx) => this.releaseOne(h, cx))))
            .child(small(`held-drop-${n}`, "×", () => { this.takeHeld(h); })))
          .child(h_flex().items_start()
            .child(div().flex_none().pr(sz(8)).child("›"))
            .child(div().id(`held-edit-${n}`).flex_1().min_w(0).cursor_pointer().hover((x) => x.text_color(c.muted))
              .tooltip("change it").on_click((_e, cx) => this.unhold(h, cx)).child(h.text)))))
        // The message on its way (see send): shaped like what was asked, muted until it has gone.
        .children(going.map((g, n) => h_flex().id(`going-${n}`).mt(sz(14)).px(sz(8)).py(sz(8)).items_start().rounded(4)
          .bg(c.hover).text_color(g.gone ? c.foreground : c.dim)
          .child(div().flex_none().pr(sz(8)).text_color(c.dim).child("›"))
          .child(v_flex().flex_1().min_w(0).gap(sz(2))
            .when(!g.gone, (x) => x.child(div().text_size(sz(11)).child("sending…")))
            .when(g.to === "drovr-orchestrator" && this.view.kind === "task", (x) => x.child(div().text_size(sz(11)).text_color(c.accent).child(`▸ ${this.view.name}`)))
            .child(g.text))))
        // What scrolling to the end reveals. It is the space under the last message too: as padding, the scroll stopped
        // short of it, and the chat twitched by that much whenever it went to the end again.
        .child(div().id("view-end").h(sz(10)))
        ))
      // Everything under the messages in one piece, whose height is what the Terminal view leaves this pane.
      .child(v_flex().id("view-foot").flex_none().on_size_change(({ height }) => { this.boxH = height; })
      // The question an agent is stuck on, as a card: what it asks, and its options to click (by number, as the agent
      // takes them). Holding the keyboard, it sends the arrows, Enter, Esc and digits to the agent; other typing goes on
      // to the box (the view's handler). Options it couldn't read: the screen as it is, with keys to answer.
      .when(asking, (el) => el.child(((q) => v_flex().id("ask").mx(10).mt(6).p(sz(8)).gap(sz(4)).rounded(6).bg(c.chrome)
        .border_1().border_color(this.askFocus.is_focused() ? c.foreground : c.accent)
        .track_focus(this.askFocus)
        // Kept from the view's click, which would put the keyboard back in the box.
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.askFocus.focus(); cx.notify(); })
        .on_key_down((e, cx) => {
          if (e.modifiers.control || e.modifiers.alt || e.modifiers.platform) return;
          // Space does nothing here: on to the box it would put a stray space in your message.
          if (e.key === "space") { cx.stop_propagation(); return; }
          // A digit with Shift held is the character it types (! @ #), which goes on to the box, not an answer.
          const key = { up: "up", down: "down", enter: "enter", escape: "esc" }[e.key] ?? (/^[0-9]$/.test(e.key) && !e.modifiers.shift ? e.key : null);
          if (!key) return;
          cx.stop_propagation();
          this.keys(key, cx);
        })
        .when(!q, (el) => el
          .child(div().font_family("monospace").text_size(sz(12.5)).children(lines.slice(-14).map((l) => div().child(l))))
          .child(h_flex().pt(6).gap(4).flex_wrap()
            .children(["1", "2", "3", "y", "n", "enter", "esc", "up", "down"].map((k) => small(`key-${k}`, k, (cx) => this.keys(k, cx))))))
        .when(!!q?.question, (el) => el.child(div().pb(sz(4)).text_size(sz(13.5)).children(q.question.split("\n").map((l) => div().child(l || " ")))))
        .children((q?.options ?? []).map((o) => h_flex().id(`ask-${o.n}`).w_full().px(sz(8)).py(sz(6)).gap(sz(8)).items_start().rounded(4)
          .cursor_pointer().bg(o.current ? c.selected : c.hover).hover((x) => x.bg(c.selected))
          .on_click((_e, cx) => this.keys(String(o.n), cx))
          .child(div().flex_none().text_color(o.current ? c.accent : c.dim).child(String(o.n)))
          .child(div().flex_1().min_w(0).child(o.label))))
        .when(!!q, (el) => el.child(h_flex().pt(sz(2)).gap(sz(8)).items_center().text_size(sz(11)).text_color(c.dim)
          .child(div().flex_1().min_w(0).child(q.hint))
          .child(small("key-esc", "esc", (cx) => this.keys("esc", cx))))))(parseAsk(this.screen))))
      .when(!!(this.lookSaid || this.said), (el) => el.child(div().px(12).py(4).text_size(sz(12)).text_color(c.blocked).child(this.lookSaid || this.said))) // a chat that can't be read comes first
      .when(!!this.paneSaid, (el) => el.child(div().px(12).py(4).text_size(sz(12)).text_color(c.blocked).child(this.paneSaid)))
      .when(!!this.models[this.to]?.said, (el) => el.child(div().px(12).py(4).text_size(sz(12)).text_color(c.blocked).child(this.models[this.to].said)))
      // The box, as the agent's own prompt: a shaded bar that grows, and a status line under it with who it goes to
      // (click to change), what that agent is doing, and its model.
      .child(v_flex().px(sz(10)).pt(sz(8)).pb(sz(8)).gap(sz(4)).border_t_1().border_color(c.input)
        .when(this.images.length > 0, (el) => el.child(h_flex().gap(sz(6)).flex_wrap().text_size(sz(11.5))
          // Each as a small picture of itself, as on the phone page, named as its marker in the box; just the name if
          // there's no copy to show.
          .children(this.images.map((p, n) => h_flex().gap(sz(4)).p(sz(3)).items_start().rounded(5).bg(c.hover).text_color(c.muted)
            .child(this.previews[p] ? image(this.previews[p]).h(sz(72)).max_w(sz(180)).rounded(3) : div().px(sz(3)).child(this.marks[p]?.slice(1, -1) ?? `image ${n + 1}`))
            .child(div().id(`unpaste-${n}`).px(sz(3)).cursor_pointer().text_color(c.dim).hover((x) => x.text_color(c.foreground))
              .on_click((_e, cx) => {
                const m = this.marks[p]; // its marker goes with it
                if (m) this.input.set_value(this.input.value().replace(new RegExp(` ?${m.replace(/[[\]]/g, "\\$&")}`), ""));
                this.images.splice(n, 1); cx.notify();
              }).child("×"))))))
        .child(h_flex().w_full().px(sz(8)).py(sz(6)).items_start().rounded(4).bg(c.hover)
          .child(div().flex_none().pr(sz(8)).pt(sz(2)).text_color(c.dim).child("›"))
          .child(div().flex_1().min_w(0).child(Textarea.new(this.input).w_full().bg(c.hover).text_size(sz(13)).text_color(c.foreground))))
        // Under the box, what you can do with this message and this agent, as buttons. Who it goes to, what each agent
        // is doing, Chat | Terminal and direct are in the bar along the pane's bottom edge (./header), which stays when the live
        // terminal fills the tab; outside the drovr layout there is no such bar, so they are here instead.
        .child(h_flex().px(sz(2)).gap(sz(6)).items_center().flex_wrap().text_size(sz(11.5)).text_color(c.dim)
          .when(!bar, (el) => el
            .children(this.agents.map((a) => btn(`to-${a.terminal}`, a.role, (cx) => { this.to = a.terminal; this.screen = ""; this.loadView(cx); }, a.terminal === this.to)))
            .when(!!state, (el) => el.child(div().text_color(state === "working" ? c.accent : state === "blocked" ? c.blocked : c.dim).child(state))))
          // From a task, the orchestrator gets the message about that task: shown as "▸ task" beside it.
          .when(this.to === "drovr-orchestrator" && this.view.kind === "task", (el) => el.child(div().text_color(c.muted).child(`▸ ${this.view.name}`)))
          .when(!!(model || this.models[this.to]?.data), (el) => el.child(this.modelPicker(c, sz, model, state, btnLook)))
          .child(div().flex_1())
          // Mid-turn, Enter sends now to an agent and waits for the orchestrator; this button is the other choice.
          .when(state === "working", (el) => el
            .child(this.holdsByDefault()
              ? btn("view-now", "Send now", (cx) => this.send(cx, true))
              : btn("view-wait", "Queue", (cx) => this.send(cx, false))))
          .when(!!this.picks() || Date.now() - (this.copiedAt ?? 0) < 1500, (el) => el.child(Date.now() - (this.copiedAt ?? 0) < 1500
            ? div().flex_none().text_color(c.done).child("copied") : btn("view-copy", "Copy", (cx) => this.copyPicked(cx))))
          .child(btn("view-notes", `${this.notes ? "☑" : "☐"} notes`, () => { this.notes = !this.notes; this.atEnd = false; }, this.notes)))));
  }
}
