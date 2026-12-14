// drovr's pane header, drawn on every pane of the `drovr` layout (see ./install). In a task's tab, where the chat pane
// fills the tab and switches between chat and terminal itself, it shows only the task's folder. Elsewhere it is a
// plain header: the program, name, folder and status, and on hover the split, zoom and close buttons. Props from the app: { pane, terminal }.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home } from "herdr";

const CHAT = "drovr"; // the chat pane is the drovr mod

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export default class Header extends View {
  init(_props, cx) {
    this.hovered = false;
    this.seen = "";
    // Header mods are redrawn on some pane changes, not all: watch what this one shows and redraw when it changes.
    cx.timer.every(400, (cx) => {
      const p = this.me();
      const now = JSON.stringify(p ? panes().filter((x) => x.tab === p.tab).map((x) => [x.pane, x.zoomed, x.status, x.name, x.title]) : null);
      if (now !== this.seen) { this.seen = now; cx.notify(); }
    });
  }

  me() { return panes().find((p) => p.pane === props()?.pane); }

  render() {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const tab = panes().filter((x) => x.tab === p.tab);
    const chat = tab.find((x) => x.mod === CHAT);
    const terms = tab.filter((x) => x.terminal);
    const bar = h_flex().id(`dh-${p.pane}`).size_full().px(10).gap(8).items_center().bg(t.background)
      .border_b(1).border_color(t.border).text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); });
    const status = (el, st) => el
      .when(st === "working", (x) => x.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", (x) => x.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26")
        .text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")));

    // A task's tab: its chat pane fills it, with the chat | terminal switch at its bottom beside the agents. Here just
    // where its work is.
    if (chat && terms.length) return bar.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(folder(terms[0].cwd)));

    const prog = p.program;
    const pic = prog?.icon ? (prog.tint ? svg(prog.icon).size(14).flex_none().text_color(t.dim) : image(prog.icon).w(14).h(14).flex_none()) : null;
    const button = (id, icon, command, args) => div().id(id).p(3).rounded(4).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); run(command, args); })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
    return status(bar.on_click(() => run("pane.focus", { pane: p.pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground)
        .child(p.name || ((prog?.agent || prog?.shell) && prog.name) || p.title || prog?.name || (p.mod ?? "shell")))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd))), p.status)
      .when(this.hovered, (el) => el
        .child(button(`dh-r-${p.pane}`, "split-right", "pane.split", { direction: "right", pane: p.pane }))
        .child(button(`dh-d-${p.pane}`, "split-down", "pane.split", { direction: "down", pane: p.pane }))
        .child(button(`dh-z-${p.pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane: p.pane }))
        .child(button(`dh-x-${p.pane}`, "close", "pane.close", { pane: p.pane })));
  }
}
