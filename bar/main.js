import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, theme, window, layout, settings, shared } from "herdr";

// The window's top bar without Herdr's tabs: each task is a tab, and the task list already shows and switches them,
// so a row of the same tasks again read as a second, different list. What else that row held stays: the button that
// brings back a hidden sidebar, Files and Changes, and the window's own buttons. The block is draggable (the layout's
// window_drag), so the empty middle moves the window. Herdr's tab row comes back with Tab bar in Settings › Look.
const find = (n, id) => {
  if (n?.id === id) return n;
  for (const c of n?.children ?? []) { const f = find(c, id); if (f) return f; }
  return null;
};

export default class Bar extends View {
  render() {
    const t = theme(), w = window(), root = layout();
    const sidebar = find(root, "sidebar"), panel = find(root, "panel"), body = find(root, "panel-body");
    // A hidden sidebar leaves the sheet at the window's edge: the margin Herdr's tab row keeps there, kept here too.
    const margin = find(root, "sheet-left-margin");
    if (margin && !!margin.hidden === !!sidebar?.hidden) run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // macOS draws its window buttons over the bar's left end when there is no title bar.
    const lights = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / (settings().zoom || 1) - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0)) : 0;
    const stop = (_e, cx) => cx.stop_propagation(); // a press on a button isn't a window drag
    const button = (id, icon, label, action, size = 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(6).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    const panelButton = (id, label, icon) => {
      const on = !!panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7).text_size(12.5)
        .when(on, (el) => el.bg(t.selected)).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
        .on_mouse_down("left", stop)
        .on_click(() => { if (on) run("layout.hide", { id: "panel" }); else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); } })
        .child(svg(icon).size(14)).child(label);
    };
    const big = w?.platform === "windows";
    const winIcon = (name) => svg(`mods/tabs/win-${name}.svg`).size(big ? 16 : 14);
    return h_flex().id("drovr-bar").size_full().items_center().gap(4).pl(Math.max(11, lights)).pr(12)
      .when(!!sidebar?.hidden, (el) => el.child(button("restore-sidebar", svg("mods/workspace-chrome/sidebar.svg").size(15), "Show sidebar", () => {
        if (!((sidebar.size?.px ?? 0) >= 160)) run("layout.resize", { id: "sidebar", px: 268 });
        run("layout.show", { id: "sidebar" });
        run("layout.hide", { id: "sheet-left-margin" });
      })))
      .child(div().flex_1())
      .when(!!panel && enabled.includes("files"), (el) => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(!!panel && enabled.includes("changes"), (el) => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(!!w?.buttons, (el) => el.child(h_flex().ml(16).gap(8).flex_none()
        .child(button("minimize", winIcon("min"), "Minimize", () => run("window.minimize"), big ? 28 : 22))
        .child(button("maximize", winIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), big ? 28 : 22))
        .child(button("close-window", winIcon("close"), "Close window", () => run("window.close"), big ? 28 : 22))));
  }
}
