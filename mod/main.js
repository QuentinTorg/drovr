// drovr's task list: tasks by repo, each with one short ask. What needs you is on top
// and marked. Click a task to go to its tab and read its summary.
// The data is `drovr ls --json`, asked of this computer and every connected machine.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, spaces, machines, focused, run, theme, window, checking } from "herdr";

const EVERY = 4000; // ms between looks; reading the records costs no model call
const ORDER = { error: 0, you: 1, waiting: 2, "": 3 };
const MARK = { error: "!", you: "●", waiting: "○", "": "·" };

export default class Tasks extends View {
  init(_props, cx) {
    this.tasks = [];
    this.byMachine = {}; // machine -> its tasks as last heard
    this.problem = null;
    this.open = null; // the task whose summary is shown
    if (checking()) return;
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
      let problem = null;
      await Promise.all((ms.length ? ms : [null]).map(async (on) => {
        const key = on ?? "";
        try {
          const r = await exec("drovr", ["ls", "--json"], { on, timeout: 10000 });
          if (r.code !== 0) throw new Error(r.stderr.trim() || `drovr exited ${r.code}`);
          heard[key] = JSON.parse(r.stdout).map((t) => ({ ...t, on }));
        } catch (e) {
          // A machine that did not answer keeps what it last said; one without drovr is not a problem.
          if (this.byMachine[key]) heard[key] = this.byMachine[key];
          if (on === null) problem = String(e?.message ?? e);
        }
      }));
      this.byMachine = heard;
      this.tasks = Object.values(heard).flat();
      this.problem = problem;
      this.busy = false;
      cx.notify();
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
    const space = spaces().find((s) => s.id === pre + t.space);
    if (!space?.tabs.some((x) => x.id === pre + t.tab)) return; // its agents have ended: nothing to go to
    try {
      run("space.select", { id: space.id });
      run("tab.select", { id: pre + t.tab });
    } catch {}
  }

  render(cx) {
    const c = theme();
    const here = focused()?.tab;
    const tasks = this.tasks.map((t) => ({ ...t, key: `${t.on ?? ""}:${t.id}` }));
    const need = tasks.filter((t) => t.mark === "you" || t.mark === "error");
    // Repos with something that needs you come first.
    const needs = (repo) => need.some((t) => t.repo_name === repo);
    const repos = [...new Set(tasks.map((t) => t.repo_name))].sort((a, b) => needs(b) - needs(a) || a.localeCompare(b));

    const row = (t) => {
      const mine = t.mark === "you" || t.mark === "error";
      const shown = here === (t.on ? `${t.on}/` : "") + t.tab;
      const open = this.open === t.key;
      const s = t.status ?? {};
      return v_flex()
        .id(`task-${t.key}`)
        .px(10).py(5).gap(1).rounded(6).cursor_pointer()
        .when(shown, (el) => el.bg(c.selected))
        .hover((el) => el.bg(c.hover))
        .on_click((_e, cx) => { this.show(t); cx.notify(); })
        .child(
          h_flex().gap(6).items_center()
            .child(div().flex_none().w(10).text_color(t.mark === "error" ? c.blocked : mine ? c.accent : c.dim).child(MARK[t.mark] ?? "·"))
            .child(div().flex_1().min_w(0).truncate().text_color(mine ? c.foreground : c.muted).when(mine, (el) => el.font_semibold()).child(t.name)))
        .child(div().pl(16).text_size(12).text_color(mine ? c.muted : c.dim).when(!open, (el) => el.truncate())
          .child(t.error ? `status failed: ${t.error}` : s.ask ?? "no status yet"))
        .when(open && !!s.summary, (el) => el.child(div().pl(16).pt(3).text_size(12).text_color(c.muted).child(s.summary)))
        .when(open, (el) => el.child(div().pl(16).pt(3).text_size(11).text_color(c.dim)
          .child((t.agents ?? []).map((a) => `${a.role} ${a.terminal}${a.ended ? " (ended)" : ""}`).join(" · ") || "no agents")));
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
      .when(!!this.problem, (el) => el.child(div().px(10).py(4).text_size(12).text_color(c.blocked).child(this.problem)))
      .when(!this.problem && tasks.length === 0, (el) => el.child(div().px(10).py(4).text_size(12).text_color(c.dim)
        .child('No tasks yet. Start one: drovr new <name> "<prompt>" --repo <path>')))
      .children(repos.map(group));
  }
}
