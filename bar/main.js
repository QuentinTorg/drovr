import { View, div, svg } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { notify, run, theme, window, layout, layoutOptions, settings, shared, setShared, spaces, checking } from "herdr";

// The window's top bar without Herdr's tabs: each task is a tab, and the task list already shows and switches them,
// so a row of the same tasks again read as a second, different list. What else that row held stays, and works as
// Herdr's tab row (mods/sheet-tabs) does: the button that brings back a hidden sidebar, following the Sidebar button
// choice, Files and Changes remembered per space, and the window's own buttons. The block is draggable (the layout's
// window_drag), so the empty middle moves the window. In a Shells space, its tabs (the shells) show too. Herdr's tab row comes back with Tab bar in Settings › Look, and
// while it is hidden its code doesn't run, so none of this is done twice.
const find = (n, id) => {
  if (n?.id === id) return n;
  for (const c of n?.children ?? []) { const f = find(c, id); if (f) return f; }
  return null;
};
const DEFAULT_WIDTH = 268;
const expanded = (px) => typeof px === "number" && px >= 160;
const railWidth = () => (window()?.platform === "macos" ? 76 : 44);
const sidebarMode = () => (layoutOptions().sidebar_button === "hide" ? "hide" : "rail");
const widthKey = () => JSON.stringify(["sidebar.width", shared("layout")]); // Herdr's own key for it
const hideSidebar = () => { run("layout.hide", { id: "sidebar" }); run("layout.show", { id: "sheet-left-margin" }); };
const showSidebar = () => { run("layout.show", { id: "sidebar" }); run("layout.hide", { id: "sheet-left-margin" }); };
const shownPanel = (panel, body) => (panel && !panel.hidden ? body?.active ?? null : null);
function savedPanels() {
  try { const p = JSON.parse(localStorage.getItem("panels") ?? "{}"); if (p && typeof p === "object" && !Array.isArray(p)) return p; } catch {}
  return {};
}

export default class Bar extends View {
  init() { this.tabScroll = ScrollHandle.new(); } // the shells' tabs, scrolled to the one shown

  // A command on another machine's space fails while that machine is still connecting: said, not lost.
  act(name, args) { try { run(name, args); } catch (e) { notify({ title: "Shells", body: String(e?.message ?? e), level: "error" }); } }

  // The Sidebar button choice changed: fold to a rail or hide, as the tab row does.
  syncSidebar(sidebar) {
    const previous = this.mode, mode = this.mode = sidebarMode();
    if (!sidebar) return;
    const width = sidebar.size?.px ?? DEFAULT_WIDTH;
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const kept = shared(widthKey());
      run("layout.resize", { id: "sidebar", px: expanded(kept) ? kept : DEFAULT_WIDTH });
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(widthKey(), width);
      run("layout.resize", { id: "sidebar", px: railWidth() });
      showSidebar();
    }
  }

  // Files or Changes, per space: a switch to a space brings back the panel it had open.
  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body), stored = savedPanels()[space.id];
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = enabled.includes(stored) ? stored : null;
      if (switching && want !== now) { this.showPanel(want, cx); return; }
    }
    if (this.pending && this.pending.want !== now) return; // asked for, not drawn yet
    this.pending = null;
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) this.savePanel(space.id, now);
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = this.pending = { want: value };
    cx.timer.after(1000, (cx) => { if (this.pending === pending) { this.pending = null; cx.notify(); } });
    if (value) { run("layout.select", { stack: "panel-body", child: value }); run("layout.show", { id: "panel" }); }
    else run("layout.hide", { id: "panel" });
  }

  render(cx) {
    const t = theme(), w = window(), root = layout();
    const sidebar = find(root, "sidebar"), panel = find(root, "panel"), body = find(root, "panel-body");
    const space = spaces().find((s) => s.active);
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    // The width a folded or hidden sidebar comes back at, as the tab row keeps it.
    if (sidebar && !sidebar.hidden && expanded(sidebar.size?.px) && shared(widthKey()) !== sidebar.size.px && !checking()) setShared(widthKey(), sidebar.size.px);
    this.syncSidebar(sidebar);
    this.syncPanel(space, panel, body, enabled, cx);
    // A hidden sidebar leaves the sheet at the window's edge: the margin Herdr's tab row keeps there, kept here too.
    const margin = find(root, "sheet-left-margin");
    if (margin && !!margin.hidden === !!sidebar?.hidden) run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // macOS draws its window buttons over the bar's left end when there is no title bar.
    const lights = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / (settings().zoom || 1) - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0)) : 0;
    const stop = (_e, cx) => cx.stop_propagation(); // a press on a button isn't a window drag
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center()
      .justify_center().rounded(round ? size / 2 : 6).when(round, (el) => el.bg(t.raised)).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).accessibility_label(label).tooltip(label)
      .on_mouse_down("left", stop).on_click(action).child(icon);
    const panelButton = (id, label, icon) => {
      const on = shownPanel(panel, body) === id;
      return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7).text_size(12.5)
        .accessibility_label(label).when(on, (el) => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { if (space) this.savePanel(space.id, on ? null : id); this.showPanel(on ? null : id, cx); })
        .child(svg(icon).size(14)).child(label);
    };
    // In a Shells space its tabs are the shells, and the only way to tell them apart and move between them: there they
    // show here, with + for another and × to close one. A task's tabs stay out (the task list does their job).
    const shellsSpace = !!space?.named && (space.name === "Shells" || space.name.startsWith("Shells · "));
    const shellTab = (tab) => h_flex().id(`shell-tab-${tab.id}`).h(28).pl(10).pr(4).gap(6).flex_none().items_center().rounded(7)
      .text_size(12.5).text_color(tab.active ? t.foreground : t.muted).when(tab.active, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover)).cursor_pointer().on_mouse_down("left", stop)
      .on_click(() => this.act("tab.select", { id: tab.id }))
      .child(div().max_w(160).truncate().child(tab.name || String(tab.index)))
      .child(div().id(`shell-tab-x-${tab.id}`).size(18).flex().items_center().justify_center().rounded(4).text_color(t.dim)
        .hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip("close this shell").on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); this.act("tab.close", { id: tab.id }); }).child("×"));
    // The shown shell kept in view when it changes (a new one from +, or switched by key), in a row too narrow for all.
    const at = shellsSpace ? space.tabs.findIndex((x) => x.active) : -1, shownTab = at >= 0 ? space.tabs[at].id : null;
    if (shownTab !== this.shownTab) { this.shownTab = shownTab; if (at >= 0) this.tabScroll.scroll_to_item(at); }
    const windows = w?.platform === "windows";
    const winIcon = (name) => svg(`mods/tabs/win-${name}.svg`).size(windows ? 16 : 14);
    return h_flex().id("top-bar").size_full().items_center().gap(4).pl(Math.max(11, lights)).pr(12)
      .when(!!sidebar?.hidden, (el) => el.child(button("restore-sidebar", svg("mods/workspace-chrome/sidebar.svg").size(15), "Show sidebar", () => {
        const kept = shared(widthKey());
        run("layout.resize", { id: "sidebar", px: expanded(sidebar.size?.px) ? sidebar.size.px : expanded(kept) ? kept : DEFAULT_WIDTH });
        showSidebar();
      })))
      .when(shellsSpace, (el) => el.child(h_flex().id("shell-tabs").min_w(0).gap(2).items_center().overflow_x_scroll().track_scroll(this.tabScroll)
        .children(space.tabs.map(shellTab)))
        .child(button("shell-tab-new", "+", "another shell", () => this.act("tab.new", { space: space.id }))))
      .child(div().flex_1())
      .when(!!panel && enabled.includes("files"), (el) => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(!!panel && enabled.includes("changes"), (el) => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(!!w?.buttons, (el) => el.child(h_flex().ml(16).gap(8).flex_none()
        .child(button("minimize", winIcon("min"), "Minimize", () => run("window.minimize"), !windows))
        .child(button("maximize", winIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows))
        .child(button("close-window", winIcon("close"), "Close window", () => run("window.close"), !windows))));
  }
}
