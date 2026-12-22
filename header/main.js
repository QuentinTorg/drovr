// drovr's pane header, drawn along the bottom of every pane of the `drovr` layout (see ./install). In a task's tab it
// is the bar for talking to its agents: who the chat's box writes to, Chat | Terminal, and "direct". Elsewhere it is a plain
// header: the program, name, folder and status, and on hover the split, zoom and close buttons. Props from the app: { pane, terminal }.

import { View, div, svg, image } from "gpui-kit";
import { h_flex, InputState, Input } from "gpui-base";
import { exec, focused, panes, props, run, theme, home, shared, setShared } from "herdr";

const CHAT = "drovr"; // the chat pane is the drovr mod

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

// Show only this pane of its tab: un-zoom whichever other pane fills it, zoom this one, give it the keyboard.
// The chat pane keeps the tab that way unless a choice was just made (drovr-toggled).
function fill(tab, pane) {
  setShared(`drovr-toggled:${tab}`, Date.now());
  for (const p of panes()) if (p.tab === tab && p.zoomed && p.pane !== pane) run("pane.zoom", { pane: p.pane });
  if (!panes().find((p) => p.pane === pane)?.zoomed) run("pane.zoom", { pane });
  run("pane.focus", { pane });
}

// What Herdr shows now, asked at most ten times a second for all the bars together: there is one on every pane of every
// tab, and Herdr answers on the thread that takes the keys.
let looked = null, lookedAt = 0;
const look = () => {
  const now = Date.now();
  if (!looked || now - lookedAt > 100 || now < lookedAt) { lookedAt = now; looked = { tab: focused()?.tab ?? null, panes: panes() }; }
  return looked;
};

export default class Header extends View {
  init(_props, cx) {
    this.hovered = false;
    this.seen = "";
    // Terminal's message field (see render): what you write goes to the agent whole, through drovr, as the chat's box does.
    this.box = InputState.new({ placeholder: "Message" });
    this.box.on("submit", (_e, cx) => this.send(cx));
    this.box.on("change", (_e, cx) => { if (this.said) { this.said = null; cx.notify(); } });
    // Header mods are redrawn on some pane changes, not all: watch what this one shows and redraw when it changes.
    cx.timer.every(400, (cx) => {
      const { tab, panes: all } = look();
      const p = all.find((x) => x.pane === props()?.pane);
      this.tab = p?.tab ?? null;
      if (p && tab && p.tab !== tab) return; // in a tab you can't see: looked at again once you can
      const now = JSON.stringify(p ? all.filter((x) => x.tab === p.tab).map((x) => [x.pane, x.zoomed, x.status, x.name, x.title]) : null);
      if (now !== this.seen) { this.seen = now; cx.notify(); }
    });
  }

  // The field's text to the agent whose terminal fills the tab. drovr decides whether it can take a message now (it
  // refuses while the agent asks something); refused or failed, the text stays in the field with the reason beside it.
  send(cx) {
    const text = this.box.value().trim(), to = this.sendTo;
    if (!text || !to || this.sending) return;
    this.sending = true; this.said = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("drovr", ["type", to.terminal, "--", text], { on: to.on ?? null, timeout: 40000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      this.sending = false;
      if (r.code === 0) this.box.set_value("");
      else this.said = r.stderr.trim().replace(/^drovr: /, "") || "could not send";
      cx.notify();
    });
  }

  render() {
    const t = theme();
    // In a tab that isn't on screen: nothing. Herdr redraws every bar whenever agents, terminals, focus or shared state
    // change; a focus change is one of those, so a bar is drawn in full the moment its tab shows.
    const shown = this.tab && focused()?.tab;
    if (shown && shown !== this.tab) return div();
    const all = panes(), p = all.find((x) => x.pane === props()?.pane);
    if (!p) return div();
    this.tab = p.tab;
    const tab = all.filter((x) => x.tab === p.tab);
    const chat = tab.find((x) => x.mod === CHAT);
    const terms = tab.filter((x) => x.terminal);
    const bar = h_flex().id(`dh-${p.pane}`).size_full().px(10).gap(8).items_center().bg(t.background)
      .border_t(1).border_color(t.border).text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); });
    const status = (el, st) => el
      .when(st === "working", (x) => x.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", (x) => x.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26")
        .text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")));

    // A task's tab: one bar along the bottom of whichever pane fills it, the chat or an agent's live terminal. Who the
    // box writes to, each with what it is doing, then Chat | Terminal. Terminal is that agent's real terminal filling
    // the tab, with a one-line message field here in the bar; "direct" takes the field away, for typing into the agent
    // itself. A mod can't hold a real terminal, and this bar's height is the layout's, so the field can't grow: a
    // long message, or one with pictures, is for Chat. The chat pane tells the bar its agents (drovr-bar) and takes picks back
    // (drovr-to). The orchestrator isn't in the tab: its live terminal opens over the tab instead.
    if (chat && terms.length) {
      const info = shared(`drovr-bar:${p.tab}`) ?? { agents: [] };
      const zoomed = tab.find((x) => x.zoomed);
      const live = !!zoomed?.terminal;
      const liveAgent = live ? info.agents.find((a) => a.address === zoomed.terminal) : null;
      const to = liveAgent?.terminal ?? info.to;
      // Terminal: the agent's real terminal fills the tab, with a message field here in the bar under it; "direct"
      // takes the field away and gives the terminal the keyboard.
      const termOn = live;
      const direct = !!shared(`drovr-direct:${p.tab}`);
      this.sendTo = liveAgent ? { terminal: liveAgent.terminal, on: info.on ?? null } : null;
      // The switch to Terminal is made in another pane's copy of this bar (the chat's, or the agent's shown before): it
      // says so here, and the copy under the terminal that now fills the tab takes the keyboard into its field.
      const asked = shared(`drovr-boxfocus:${p.tab}`) ?? 0;
      // Only one just made: this copy may be drawn for the first time long after an old one.
      if (asked !== this.askedSeen) { this.askedSeen = asked; if (Date.now() - asked < 2000 && liveAgent && zoomed.pane === p.pane && !direct) this.box.focus(); }
      const toChat = () => { fill(p.tab, chat.pane); setShared(`drovr-focus:${p.tab}`, Date.now()); };
      const goLive = (a) => {
        const pane = a?.address && tab.find((x) => x.terminal === a.address);
        if (pane) { fill(p.tab, pane.pane); setShared(`drovr-boxfocus:${p.tab}`, Date.now()); }
        else if (a?.address) try { run("terminal.peek", { terminal: a.address }); } catch {}
      };
      const pick = (a, cx) => {
        cx.stop_propagation();
        setShared(`drovr-to:${p.tab}`, { to: a.terminal, at: Date.now() });
        if (live) goLive(a);
        cx.notify();
      };
      const chip = (a) => {
        const on = a.terminal === to;
        return h_flex().id(`dh-to-${p.pane}-${a.terminal}`).flex_none().gap(5).items_center().px(8).h(20).rounded(5).border_1()
          .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
          .cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => pick(a, cx))
          // What it is doing, on its own button: turning while it works, a red ? while it asks you something.
          .when(a.state === "working", (x) => x.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900)))
          .when(a.state === "blocked", (x) => x.child(div().flex_none().font_semibold().text_color(t.blocked).child("?")))
          .child(a.role);
      };
      const seg = (id, label, on, fn) => div().id(id).flex_none().px(10).h(20).flex().items_center().rounded(4).cursor_pointer()
        .text_color(on ? t.foreground : t.muted).when(on, (x) => x.bg(t.selected)).hover((x) => x.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); fn(); cx.notify(); }).child(label);
      return h_flex().id(`dh-${p.pane}`).size_full().px(10).gap(6).items_center().bg(t.background)
        .border_t(1).border_color(t.border).text_size(12)
        .children(info.agents.map(chip))
        // Terminal's message field: Enter sends it to that agent whole, so you and the orchestrator never type into
        // the agent's own prompt at once. With "direct" it goes and the terminal has the keyboard.
        .when(termOn && !direct && !!liveAgent, (x) => x.child(h_flex().id(`dh-box-${p.pane}`).flex_1().min_w(80).h(22).px(6).gap(6).items_center().rounded(5).border_1()
          .border_color(this.said ? t.blocked : t.border).bg(t.chrome)
          .child(div().flex_1().min_w(0).child(Input.new(this.box)))
          .when(!!this.said || this.sending, (y) => y.child(div().flex_none().max_w(320).truncate().text_color(this.said ? t.blocked : t.dim).child(this.said ?? "sending…")))))
        .when(!(termOn && !direct && !!liveAgent), (x) => x.child(div().flex_1()))
        .when(termOn, (x) => x.child(h_flex().id(`dh-direct-${p.pane}`).flex_none().gap(5).items_center().px(8).h(20).rounded(5).border_1()
          .border_color(direct ? t.accent : t.border).bg(direct ? t.selected : t.chrome).text_color(direct ? t.foreground : t.muted)
          .cursor_pointer().hover((y) => y.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); setShared(`drovr-direct:${p.tab}`, !direct); if (direct) this.box.focus(); else run("pane.focus", { pane: p.pane }); cx.notify(); })
          .child(direct ? "☑ direct" : "☐ direct")))
        .child(h_flex().flex_none().gap(1).p(1).rounded(5).border_1().border_color(t.border)
          .child(seg(`dh-chat-${p.pane}`, "Chat", !termOn, () => toChat()))
          .child(seg(`dh-term-${p.pane}`, "Terminal", termOn, () => { if (!live) goLive(info.agents.find((a) => a.terminal === to)); })));
    }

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
