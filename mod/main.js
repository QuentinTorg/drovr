// drovr's task list: tasks by repo, each with one short ask and its pull requests. What
// needs you is on top and marked; parked tasks are folded at the bottom. Click a task to
// go to its tab and read its summary; click a pull request number to open it; "chat" opens a
// small window with the task's latest messages and a box to write to its agents.
// The data is `drovr ls --json`, asked of this computer and every connected machine.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView, ScrollHandle } from "gpui-base";
import { exec, spaces, machines, focused, run, theme, window, checking, props, openOverlay, closeOverlay } from "herdr";

const EVERY = 4000; // ms between looks; reading the records costs no model call
// The first sentence: what a glance shows. The whole ask is on hover and in `drovr show`.
const brief = (text) => (text ?? "").match(/^(.+?[.?!])(\s|$)/s)?.[1] ?? (text ?? "");
const ORDER = { error: 0, you: 1, waiting: 2, "": 3 };
// ● needs you · ? an agent is asking (approval or question) · spinner: an agent is working
// ○ a step waiting for the orchestrator · ! status failed · z parked · ✓ finished
const MARK = { error: "!", you: "●", waiting: "○", parked: "z", "": "·" };
const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const working = (t) => /( working| finished)$/.test(t.doing ?? ""); // finished: a turn ended and the status is being read
const blocked = (t) => (t.doing ?? "").endsWith(" blocked");
const OPEN = (p) => p.state === "open" || p.state === "draft";
const opener = () => (window()?.platform === "macos" ? "open" : "xdg-open");
// Web links only: agent text could otherwise hide a local file or another scheme behind a link.
// Bring an agent's terminal forward: its task's tab, then its pane; a peek if it has no pane there.
const goTo = (on, space, tab, terminal) => {
  const pre = on ? `${on}/` : "";
  try {
    run("space.select", { id: pre + space });
    run("tab.select", { id: pre + tab });
    run("pane.focus", { terminal: pre + terminal });
  } catch {
    try { run("terminal.peek", { terminal: pre + terminal }); } catch {}
  }
};

// Through Herdr when there's a context: it asks the desktop properly, so the browser comes to the front. A browser
// started by xdg-open as a program of its own is kept behind the window you are in (GNOME's focus guard).
const openUrl = (url, cx) => /^https?:\/\//i.test(url) && (cx?.open_url ? cx.open_url(url) : exec(opener(), [url]).catch(() => {}));

// Plain text as Markdown with its links live: web addresses, and "#599" for the task's own pull requests.
function linked(text, prs = []) {
  const url = Object.fromEntries(prs.map((p) => [String(p.number), p.url]));
  return (text ?? "").split(/(https?:\/\/[^\s)<>]*[^\s)<>.,;:!?'"])/).map((part, i) => i % 2 ? `<${part}>`
    : part.replace(/[\\`*_[\]<>]/g, "\\$&").replace(/#(\d+)\b/g, (m, n) => (url[n] ? `[#${n}](${url[n]})` : m))).join("");
}

// The chat as drovr prints it, split into messages: who wrote to whom, when, and what.
function parseChat(text) {
  const out = [];
  let ts = "";
  for (const line of (text ?? "").split("\n")) {
    let m;
    if ((m = line.match(/^--- (.+) ---$/))) ts = m[1].slice(11);
    else if ((m = line.match(/^TO ([\w-]+) from the ([\w-]+): ?(.*)$/))) out.push({ kind: "to", who: `${m[2] === "person" ? "you" : m[2]} → ${m[1].toLowerCase()}`, mine: m[2] === "person", body: m[3], ts });
    else if ((m = line.match(/^([\w-]+) REPLY: ?(.*)$/))) out.push({ kind: "reply", who: m[1].toLowerCase(), body: m[2], ts });
    else if ((m = line.match(/^([\w-]+) working note: ?(.*)$/))) out.push({ kind: "note", who: m[1].toLowerCase(), body: m[2], ts });
    else if ((m = line.match(/^\(([\w-]+) has not finished this turn\)$/))) out.push({ kind: "state", body: `${m[1].toLowerCase()} is still working…` });
    else if ((m = line.match(/^\(([\w-]+)'s turn was interrupted\)$/))) out.push({ kind: "state", body: `${m[1].toLowerCase()}'s turn was interrupted` });
    else if (out.length && out[out.length - 1].kind !== "state") out[out.length - 1].body += "\n" + line;
  }
  return out;
}

export default class Tasks extends View {
  init(_props, cx) {
    this.chat = props()?.chat ?? null; // opened as the chat window for one task
    if (this.chat) return this.initChat(cx);
    this.tasks = [];
    this.byMachine = {}; // machine -> its tasks as last heard
    this.problem = null;
    this.open = null; // the task whose summary is shown
    this.parked = false; // whether the parked tasks are unfolded
    this.settings = null; // machine -> its drovr settings, read while the settings are unfolded
    this.said = null; // what the last park or resume answered, if it failed
    if (checking()) return;
    this.frame = 0;
    // Only redraws while something works, and slowly: mods draw on the window's own thread, so every redraw of
    // the list delays typing in every terminal.
    cx.timer.every(500, (cx) => { if (this.tasks.some(working)) { this.frame++; cx.notify(); } });
    this.ticks = 0;
    cx.timer.every(EVERY, (cx) => {
      // Less often while the window is in the background, but still fresh when you come back.
      if (window()?.active !== false || ++this.ticks % 5 === 0) this.refresh(cx);
    });
    this.refresh(cx);
  }

  refresh(cx) {
    if (this.busy) return; // one look at a time, however slow a machine is
    this.busy = true;
    cx.spawn(async (cx) => {
      const ms = machines().map((m) => m.name);
      const heard = {};
      const failed = [];
      let answered = 0; // machines that answered this time; kept old lists don't count
      await Promise.all((ms.length ? ms : [null]).map(async (on) => {
        const key = on ?? "";
        try {
          const r = await exec("drovr", ["ls", "--json"], { on, timeout: 10000 });
          if (r.code !== 0) throw new Error(r.stderr.trim() || `drovr exited ${r.code}`);
          heard[key] = JSON.parse(r.stdout).map((t) => ({ ...t, on }));
          answered++;
        } catch (e) {
          // A machine that did not answer keeps what it last said; one without drovr is not a problem.
          if (this.byMachine[key]) heard[key] = this.byMachine[key];
          failed.push(String(e?.message ?? e));
        }
        if (!this.settings) return;
        try { // only while the settings are unfolded
          const r = await exec("drovr", ["set", "--json"], { on, timeout: 10000 });
          if (r.code === 0 && this.settings) this.settings[key] = JSON.parse(r.stdout);
        } catch {}
      }));
      this.byMachine = heard;
      this.tasks = Object.values(heard).flat();
      // A computer that is only a window onto others needs no drovr of its own: complain only if no machine answered,
      // even while an old list is still shown (drovr broken by an update, say, would otherwise go unnoticed).
      this.problem = answered === 0 && failed.length ? failed[0] : null;
      this.busy = false;
      // Redraw only when something changed (see the spinner above for why that matters).
      const seen = JSON.stringify([this.tasks, this.problem, this.settings]);
      if (seen !== this.seen) { this.seen = seen; cx.notify(); }
      this.name(this.tasks);
    });
  }

  // drovr's terminals arrive in spaces and tabs nobody has named yet: name them after the repo and the task.
  name(tasks) {
    const all = spaces();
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

  show(t) {
    const pre = t.on ? `${t.on}/` : "";
    this.open = this.open === t.key ? null : t.key;
    this.confirming = this.forceFor = this.refusal = null; // a close question belongs to the moment it was asked
    const space = spaces().find((s) => s.id === pre + t.space);
    if (!space?.tabs.some((x) => x.id === pre + t.tab)) return; // its agents have ended: nothing to go to
    try {
      run("space.select", { id: space.id });
      run("tab.select", { id: pre + t.tab });
    } catch {}
  }

  // Run a drovr command on a task (park, resume, allow), on the machine the task lives on.
  act(t, verb, cx, ...more) {
    if (this.acting) return; // one at a time: a second click must not start a second agent
    this.acting = true;
    this.said = null;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("drovr", [verb, t.id, ...more], { on: t.on, timeout: 60000 });
        if (r.code !== 0) this.said = (r.stderr.trim() || `${verb} failed`).replace(/^drovr: /, "").replace(/ Use --force to discard\.$/, "");
        if (verb === "close") {
          // Refused because something would be lost: ask again, now offering to discard it.
          if (r.code !== 0 && /Use --force to discard\.$/.test(r.stderr.trim())) {
            this.forceFor = t.key;
            const lost = r.stderr.trim().match(/not closing '[^']*': (.*)\. Use --force to discard\.$/)?.[1];
            this.refusal = lost ? lost[0].toUpperCase() + lost.slice(1) : null;
            this.said = null; // shown in the question instead
          }
          else { this.confirming = this.forceFor = null; if (r.code === 0) this.open = null; }
        }
      } catch (e) {
        this.said = String(e?.message ?? e);
      }
      this.acting = false;
      this.refresh(cx);
      cx.notify();
    });
  }

  // Change one setting on one machine.
  set(on, key, value, cx) {
    this.said = null;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("drovr", ["set", key, String(value), "--json"], { on: on || null, timeout: 10000 });
        if (r.code !== 0) this.said = r.stderr.trim() || `drovr set ${key} failed`;
        else if (this.settings) this.settings[on] = JSON.parse(r.stdout);
      } catch (e) {
        this.said = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  render(cx) {
    if (this.chat) return this.renderChat(cx);
    const c = theme();
    const here = focused()?.tab;
    const all = this.tasks.map((t) => ({ ...t, key: `${t.on ?? ""}:${t.id}` }));
    const tasks = all.filter((t) => t.mark !== "parked");
    const parked = all.filter((t) => t.mark === "parked");

    // A pull request is its number and a link, with ✓ once the task's reviewer has passed it.
    // Highlighted: nothing but you stands before a merge. Red: conflicts, failing checks or changes requested.
    // Plain: open but waiting (hover says for what). Struck through: merged or closed.
    const pr = (t, p) => div().id(`pr-${t.key}-${p.url}`).flex_none().cursor_pointer().text_size(12)
      .text_color(!OPEN(p) ? c.dim : !p.wait || p.wait === "draft" ? c.done
        : p.conflicts || p.checks === "fail" || p.review === "changes" ? c.blocked : c.muted)
      .when(!OPEN(p), (el) => el.line_through())
      .hover((el) => el.underline())
      .tooltip([p.state, OPEN(p) && p.review === "passed" && "review passed", p.wait !== p.state && p.wait].filter(Boolean).join(", "))
      .on_click((_e, cx) => { this.linked = Date.now(); cx.stop_propagation(); openUrl(p.url, cx); })
      .child(`#${p.number}${OPEN(p) && p.review === "passed" ? "✓" : ""}`);
    // The whole word is the target, not just its text: padding all round, and the press is kept from the row.
    const word = (id, text, fn) => div().id(id).flex_none().px(6).py(2).rounded(4).cursor_pointer().text_size(11).text_color(c.accent)
      .hover((el) => el.bg(c.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.linked = Date.now(); cx.stop_propagation(); fn(cx); }).child(text);
    const need = tasks.filter((t) => t.mark === "you" || t.mark === "error");
    // Repos with something that needs you come first.
    const needs = (repo) => need.some((t) => t.repo_name === repo);
    const repos = [...new Set(tasks.map((t) => t.repo_name))].sort((a, b) => needs(b) - needs(a) || a.localeCompare(b));

    const row = (t) => {
      const mine = t.mark === "you" || t.mark === "error";
      const shown = here === (t.on ? `${t.on}/` : "") + t.tab;
      const open = this.open === t.key;
      const s = t.status ?? {};
      const prs = (t.prs ?? []).filter((p) => open || OPEN(p)); // merged and closed ones only when the task is open
      const folded = (t.prs ?? []).length - prs.length;
      return v_flex()
        .id(`task-${t.key}`)
        .px(10).py(5).gap(1).rounded(6).cursor_pointer()
        .when(shown, (el) => el.bg(c.selected))
        .hover((el) => el.bg(c.hover))
        // A click on a link inside the row also reaches the row. Decide a moment later, once the link has
        // said so: a link never folds the task, though it may unfold it.
        .on_click((_e, cx) => cx.timer.after(40, (cx) => {
          const link = Date.now() - (this.linked ?? 0) < 400;
          if (!link || this.open !== t.key) this.show(t);
          cx.notify();
        }))
        .child(
          h_flex().gap(6).items_center()
            .child(div().flex_none().w(10).text_color(t.mark === "error" ? c.blocked : mine || blocked(t) ? c.accent : c.dim)
              // A working agent spins even when its last summary asked you something: the summary is a turn behind.
              .child(t.mark === "error" || t.mark === "parked" ? MARK[t.mark]
                : blocked(t) ? "?" : working(t) ? SPIN[this.frame % SPIN.length]
                : t.status?.next === "nobody" ? "✓" : MARK[t.mark] ?? "·"))
            .child(div().flex_1().min_w(0).truncate().text_color(mine ? c.foreground : c.muted).when(mine, (el) => el.font_semibold()).child(t.name)))
        .child(div().id(`ask-${t.key}`).pl(16).text_size(12).text_color(mine ? c.muted : c.dim).when(!open, (el) => el.truncate())
          .when(!t.error && !!s.ask && brief(s.ask) !== s.ask, (el) => el.tooltip(String(s.ask)))
          .child(t.error ? `status failed: ${t.error}`
            // While an agent works, what it does now says more than the ask it is answering.
            : blocked(t) ? `${t.doing.split(" ")[0]} is asking something — open chat`
            : working(t) && (t.mark === "" || t.mark === "waiting") ? `${t.doing}${t.doing.endsWith(" finished") ? " — reading…" : "…"}`
            : brief(s.ask) || "no status yet"))
        .when(prs.length + folded > 0, (el) => el.child(h_flex().pl(16).gap(6).flex_wrap().items_center()
          .children(prs.map((p) => pr(t, p)))
          .when(folded > 0, (x) => x.child(div().text_size(11).text_color(c.dim).child(`+${folded} done`)))))
        .when(open && !!s.summary, (el) => el.child(div().pl(16).pt(3).text_size(12).text_color(c.muted)
          .child(TextView.markdown(`summary-${t.key}`, linked(s.summary, t.prs))
            .on_link_click((url, cx) => { this.linked = Date.now(); cx.stop_propagation(); openUrl(url, cx); }))))
        // Its agents by role; a click on a running one goes to its terminal.
        .when(open, (el) => el.child(h_flex().pl(16).pt(3).gap(8).flex_wrap().text_size(11).text_color(c.dim)
          .when(!(t.agents ?? []).length, (x) => x.child("no agents"))
          .children((t.agents ?? []).map((a) => a.ended ? div().child(`${a.role} (ended)`)
            : div().id(`go-${t.key}-${a.role}`).cursor_pointer().text_color(c.muted).hover((x) => x.text_color(c.foreground).underline())
              .tooltip(`go to the ${a.role}'s terminal`)
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { this.linked = Date.now(); cx.stop_propagation(); goTo(t.on, t.space, t.tab, a.terminal); })
              .child(`${a.role} ↗`)))))
        .when(open && this.confirming === t.key, (el) => el.child(v_flex().ml(16).mt(4).p(6).gap(4).rounded(6).bg(c.hover)
          .child(div().text_size(11).text_color(c.foreground)
            .child(this.forceFor === t.key ? `${this.refusal ?? "It has unsaved work"}. Discard it?`
              : "Close? Ends its agents and removes its worktree."))
          .child(h_flex().gap(4).flex_wrap()
            .child(word(`close-yes-${t.key}`, this.forceFor === t.key ? "discard and close" : "close", (cx) =>
              this.act(t, "close", cx, ...(this.forceFor === t.key ? ["--force"] : []))))
            .child(word(`close-no-${t.key}`, "cancel", (cx) => { this.confirming = this.forceFor = null; this.said = null; cx.notify(); })))))
        .when(open, (el) => el.child(h_flex().pl(11).pt(2).gap(4).flex_wrap()
          .when(!!s.flagged && / steps without you; continue\?/.test(s.ask ?? ""), (x) => x.child(word(`continue-${t.key}`, "continue", (cx) => this.act(t, "continue", cx))))
          .child(word(`chat-${t.key}`, "chat", () => openOverlay({ mod: "drovr", kind: "window", key: `drovr-chat`, width: 460, height: 560,
            props: { chat: { id: t.id, on: t.on ?? null, name: t.name, space: t.space, tab: t.tab } } })))
          .child((t.agents ?? []).some((a) => !a.ended)
            ? word(`park-${t.key}`, "park", (cx) => this.act(t, "park", cx))
            : word(`resume-${t.key}`, "resume", (cx) => this.act(t, "resume", cx)))
          // What may happen on this task without you; both off unless you tick them.
          .children([["review", "auto review"], ["merge", "may merge"]].map(([k, label]) => {
            const on = (t.allow ?? []).includes(k);
            return word(`allow-${k}-${t.key}`, `${on ? "☑" : "☐"} ${label}`, (cx) => {
              if (this.acting) return;
              // Shown at once; the next look confirms it, or puts it back if drovr refused.
              const mine = this.tasks.find((x) => x.id === t.id && (x.on ?? null) === (t.on ?? null));
              if (mine) mine.allow = on ? (mine.allow ?? []).filter((x) => x !== k) : [...(mine.allow ?? []), k];
              cx.notify();
              this.act(t, "allow", cx, k, ...(on ? ["--off"] : []));
            });
          }))
          .child(word(`close-${t.key}`, "close…", (cx) => { this.confirming = t.key; this.forceFor = null; cx.notify(); }))));
    };

    const group = (repo) => {
      const ts = tasks.filter((t) => t.repo_name === repo)
        .sort((a, b) => (ORDER[a.mark] ?? 3) - (ORDER[b.mark] ?? 3) || a.name.localeCompare(b.name));
      const n = ts.filter((t) => t.mark === "you" || t.mark === "error").length;
      return v_flex().gap(1)
        .child(h_flex().px(10).pt(8).pb(2).gap(6).text_size(11).text_color(c.dim)
          .child(div().flex_1().min_w(0).truncate().child(repo))
          .when(n > 0, (el) => el.child(div().flex_none().text_color(c.accent).child(`${n}`))))
        .children(ts.map(row));
    };

    // The one after the open task, so clicking again walks through all that need you.
    const next = need[(need.findIndex((t) => t.key === this.open) + 1) % (need.length || 1)];
    return v_flex().id("drovr-root").size_full().bg(c.chrome).text_size(13).overflow_y_scrollbar()
      .child(h_flex().px(10).pt(10).pb(4).gap(6).items_center()
        .child(div().flex_1().font_semibold().text_color(c.foreground).child("Tasks"))
        .when(!!next, (el) => el.child(div().id("drovr-next").flex_none().px(6).rounded(6).cursor_pointer()
          .text_size(12).text_color(c.accent).hover((x) => x.bg(c.hover))
          .on_click((_e, cx) => { this.open = null; this.show({ ...next }); cx.notify(); })
          .child(`${need.length} need you →`))))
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
      .children(repos.map(group))
      .when(parked.length > 0, (el) => el
        .child(h_flex().id("drovr-parked").px(10).pt(12).pb(2).gap(6).cursor_pointer().text_size(11).text_color(c.dim)
          .hover((x) => x.text_color(c.muted))
          .on_click((_e, cx) => { this.parked = !this.parked; cx.notify(); })
          .child(`${this.parked ? "▾" : "▸"} Parked`).child(div().child(`${parked.length}`)))
        .when(this.parked, (x) => x.children(parked.sort((a, b) => a.name.localeCompare(b.name)).map(row))))
      .child(h_flex().id("drovr-settings").px(10).pt(12).pb(2).cursor_pointer().text_size(11).text_color(c.dim)
        .hover((x) => x.text_color(c.muted))
        .on_click((_e, cx) => { this.settings = this.settings ? null : {}; this.refresh(cx); cx.notify(); })
        .child(`${this.settings ? "▾" : "▸"} Settings`))
      .children(Object.entries(this.settings ?? {}).map(([on, v]) => {
        const methods = ["squash", "merge", "rebase"];
        const line = (label, ...controls) => h_flex().pl(11).gap(4).items_center().text_size(11).text_color(c.muted)
          .child(div().pl(5).child(label)).children(controls);
        const tick = (k, label) => word(`set-${k}-${on}`, `${v[k] ? "☑" : "☐"} ${label}`, (cx) => this.set(on, k, v[k] ? "off" : "on", cx));
        return v_flex().pb(8).gap(1)
          .when(Object.keys(this.settings).length > 1, (el) => el.child(div().pl(16).pt(4).text_size(11).text_color(c.dim).child(on || "this computer")))
          .child(line("new tasks:", tick("review", "auto review"), tick("merge", "may merge")))
          .child(line("merge by", word(`set-method-${on}`, v.method, (cx) => this.set(on, "method", methods[(methods.indexOf(v.method) + 1) % 3], cx))))
          .child(line("review rounds without me:",
            word(`set-less-${on}`, "−", (cx) => v.cycles > 1 && this.set(on, "cycles", v.cycles - 1, cx)),
            div().child(`${v.cycles}`),
            word(`set-more-${on}`, "+", (cx) => v.cycles < 20 && this.set(on, "cycles", v.cycles + 1, cx))));
      }));
  }

  // ---------- the chat window: one task's latest messages, and a box to write to one of its agents ----------

  initChat(cx) {
    this.text = "";
    this.agents = [];
    this.to = null; // the terminal the box writes to; the author's unless another is picked
    this.hold = true; // a message to a working agent waits until it finishes
    this.held = []; // messages waiting for that, each with the terminal it is for
    this.screen = ""; // the end of the picked agent's terminal: its model, and any question it is stuck on
    this.showScreen = false;
    this.notes = false; // the agents' working notes, hidden unless asked for
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Message — Enter sends" });
    this.input.on("submit", (_e, cx) => this.send(cx));
    this.input.focus();
    this.handle = cx.focus_handle();
    cx.timer.every(EVERY, (cx) => this.loadChat(cx));
    this.loadChat(cx);
  }

  loadChat(cx) {
    if (this.loading) return;
    this.loading = true;
    const { id, on } = this.chat;
    cx.spawn(async (cx) => {
      try {
        const [chat, show, screen] = await Promise.all([
          exec("drovr", ["chat", id, "--last", "3"], { on, timeout: 15000 }),
          exec("drovr", ["ls", "--json"], { on, timeout: 10000 }),
          this.to ? exec("hc", ["read", this.to], { on, timeout: 10000 }) : null]);
        if (screen?.code === 0) this.screen = screen.stdout;
        if (chat.code === 0 && chat.stdout !== this.text) {
          this.text = chat.stdout;
          this.atEnd = false; // new messages: bring the newest into view on the next draw
        }
        const t = show.code === 0 ? JSON.parse(show.stdout).find((x) => x.id === id) : null;
        if (t) {
          // The orchestrator too, so you can tell it about this task (for example "carry on").
          this.agents = [...(t.agents ?? []).filter((a) => !a.ended), { role: "orchestrator", terminal: "drovr-orchestrator" }];
          if (!this.agents.some((a) => a.terminal === this.to)) this.to = (this.agents.find((a) => a.role === "author") ?? this.agents[0])?.terminal ?? null;
        }
        this.said = chat.code === 0 ? null : chat.stderr.trim();
        // Held messages go to the agent they were written for, once it is idle; not into a question it is asking.
        for (const to of [...new Set(this.held.map((h) => h.to))]) {
          const state = this.agents.find((a) => a.terminal === to)?.state;
          if (state === "idle" || state === "done") await this.release(to, cx);
        }
      } catch (e) {
        this.said = String(e?.message ?? e);
      }
      this.loading = false;
      cx.notify();
    });
  }

  send(cx) {
    const message = this.input.value().trim();
    if (!message || !this.to || this.sending) return;
    const target = this.agents.find((a) => a.terminal === this.to);
    if (this.hold && target?.state === "working") { // keep it here, out of the agent's prompt, until it finishes
      this.held.push({ to: this.to, text: message });
      this.input.set_value("");
      cx.notify();
      return;
    }
    this.sending = true;
    cx.spawn(async (cx) => {
      if (await this.deliver(message, cx)) this.input.set_value(""); // else it stays in the box to try again
      this.sending = false;
      this.loadChat(cx);
    });
  }

  // Send what is held for one terminal; kept if the send fails.
  async release(to, cx) {
    const mine = this.held.filter((h) => h.to === to);
    this.held = this.held.filter((h) => h.to !== to);
    if (!(await this.deliver(mine.map((h) => h.text).join("\n\n"), cx, to))) this.held = [...mine, ...this.held];
  }

  async deliver(message, cx, to = this.to) {
    try {
      const text = to === "drovr-orchestrator" ? `About task ${this.chat.id} (${this.chat.name}): ${message}` : message;
      const r = await exec("hc", ["send", to, "--", text], { on: this.chat.on, timeout: 30000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "hc send failed");
      this.said = null;
      return true;
    } catch (e) {
      this.said = String(e?.message ?? e);
      return false;
    } finally {
      cx.notify();
    }
  }

  keys(key, cx) {
    exec("hc", ["keys", this.to, key], { on: this.chat.on, timeout: 10000 }).then(() => this.loadChat(cx)).catch(() => {});
  }

  renderChat(cx) {
    const c = theme();
    const close = () => closeOverlay(props().overlay);
    const target = this.agents.find((a) => a.terminal === this.to);
    const lines = this.screen.split("\n").filter((l) => l.trim());
    // Codex shows its model in the status line at the bottom, e.g. "GPT-6.2-Sol medium · Context 3% used".
    const model = lines.slice(-4).join(" ").match(/\b((?:gpt|claude|o\d)[\w.-]*(?:\s+(?:minimal|low|medium|high|xhigh|max))?)\s+·/i)?.[1];
    const asking = target?.state === "blocked";
    const shown = parseChat(this.text).filter((m) => this.notes || m.kind !== "note");
    if (!this.atEnd && shown.length) { this.scroll.scroll_to_item(shown.length - 1); this.atEnd = true; }
    const stop = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    const small = (id, text, fn, on = false) => stop(div().id(id).flex_none().px(6).py(1).rounded(4).cursor_pointer().text_size(11)
      .text_color(on ? c.foreground : c.accent).when(on, (el) => el.bg(c.selected)).hover((el) => el.bg(c.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); })).child(text);
    const pick = (a) => div().id(`to-${a.terminal}`).flex_none().px(6).rounded(4).cursor_pointer().text_size(11)
      .text_color(a.terminal === this.to ? c.foreground : c.dim).when(a.terminal === this.to, (el) => el.bg(c.selected))
      .hover((el) => el.bg(c.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.to = a.terminal; this.screen = ""; this.loadChat(cx); cx.notify(); }).child(a.role);
    return v_flex().id("drovr-chat").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { close(); cx.stop_propagation(); } })
      .size_full().bg(c.popover).text_color(c.foreground).text_size(13)
      .child(h_flex().px(12).pt(10).pb(6).gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().font_semibold().child(this.chat.name))
        .child(div().id("chat-close").flex_none().px(6).rounded(4).cursor_pointer().text_color(c.dim)
          .hover((el) => el.bg(c.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => close()).child("✕")))
      .child(div().id("chat-body").flex_1().min_h(0).px(12).overflow_y_scrollbar().text_size(12.5)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .track_scroll(this.scroll)
        .children(shown.map((m, i) => m.kind === "state"
          ? div().pt(8).text_size(11).text_color(c.dim).child(m.body)
          : v_flex().pt(10).gap(2)
            .child(h_flex().gap(6).text_size(11)
              .child(div().font_semibold().text_color(m.mine ? c.accent : m.kind === "reply" ? c.foreground : c.dim).child(m.kind === "note" ? `${m.who}, working` : m.who))
              .child(div().text_color(c.dim).child(m.ts ?? "")))
            .child(div().text_color(m.kind === "note" ? c.dim : c.foreground).when(m.kind === "note", (el) => el.text_size(11.5))
              .child(TextView.markdown(`msg-${i}`, m.body.trim()).selectable(true).on_link_click((url, cx) => openUrl(url, cx))))))
        .when(!shown.length, (el) => el.child(div().pt(10).text_color(c.dim).child("nothing yet"))))
      // The agent's own screen: shown when it is stuck on a question or approval, or when asked for.
      .when(asking || this.showScreen, (el) => el.child(v_flex().mx(10).mt(6).p(8).rounded(6).bg(c.background)
        .when(asking, (x) => x.child(div().pb(4).text_size(11).text_color(c.accent).child(`${target.role} is asking — answer with the keys below`)))
        .child(div().font_family("monospace").text_size(11).text_color(c.muted).children(lines.slice(-14).map((l) => div().child(l))))
        .child(h_flex().pt(6).gap(4).flex_wrap()
          .children(["1", "2", "3", "y", "n", "enter", "esc", "up", "down"].map((k) => small(`key-${k}`, k, (cx) => this.keys(k, cx)))))))
      .when(!!this.said, (el) => el.child(div().px(12).py(4).text_size(12).text_color(c.blocked).child(this.said)))
      .when(this.held.length > 0, (el) => el.child(h_flex().px(12).py(2).gap(6).text_size(11).text_color(c.dim)
        .child(div().flex_1().min_w(0).truncate().child(`held until ${[...new Set(this.held.map((h) => this.agents.find((a) => a.terminal === h.to)?.role ?? "it"))].join(", ")} finishes: ${this.held.map((h) => h.text).join(" / ")}`))
        .child(small("held-now", "send now", (cx) => { cx.spawn(async (cx) => { for (const to of [...new Set(this.held.map((h) => h.to))]) await this.release(to, cx); }); }))
        .child(small("held-drop", "drop", (cx) => { this.held = []; cx.notify(); }))))
      .child(v_flex().p(10).gap(6)
        .child(h_flex().gap(4).items_center().text_size(11).text_color(c.dim).child(div().child("to"))
          .children(this.agents.map(pick)).when(!this.agents.length, (el) => el.child(div().child("no running agent")))
          .child(div().flex_1())
          .when(!!target, (x) => x
            .child(div().text_color(c.dim).child([target?.state, model].filter(Boolean).join(" · ")))
            .child(small("chat-screen", "screen", (cx) => { this.showScreen = !this.showScreen; cx.notify(); }, this.showScreen))
            // Out of the way first, so the terminal is not behind this window.
            .child(small("chat-terminal", "terminal", () => { const { on, space, tab } = this.chat; const to = this.to; close(); goTo(on, space, tab, to); }))))
        .child(h_flex().gap(4).items_center().text_size(11).text_color(c.dim)
          .child(small("chat-hold", `${this.hold ? "☑" : "☐"} hold until it finishes`, (cx) => { this.hold = !this.hold; cx.notify(); }))
          .child(small("chat-notes", `${this.notes ? "☑" : "☐"} working notes`, (cx) => { this.notes = !this.notes; this.atEnd = false; cx.notify(); })))
        .child(div().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.input).h(34).px(10).rounded(8).border_1().border_color(c.input).bg(c.background).text_size(12.5).text_color(c.foreground))));
  }
}
