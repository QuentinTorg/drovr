import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, shared, setShared, placement, checking } from "herdr";

// Notifications at the top right instead of Herdr's bottom right, where they covered the chat's message box. Two
// copies of this mod: drovr's layout names it as the one Herdr hands each notification to (its "toast"), and that
// copy only passes it on and closes; a block floating at the top of the work area shows them, newest first, and can be
// dragged to another spot (Herdr keeps it). Kept in shared state, so every window shows the same ones.
const KEY = "drovr-toasts";
const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const life = (n) => n.timeout ?? (n.level === "error" ? 12000 : 6000);
const live = (list, now = Date.now()) => list.filter((n) => now - n.at < life(n));

export default class Toasts extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.overlay) {
      // Handed one by Herdr: passed on to the floating copy. At most a few at once: older ones go first.
      if (!checking()) setShared(KEY, [...live(shared(KEY) ?? []), {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: Date.now(),
        title: p.title ?? "", body: p.body ?? "", level: p.level ?? "info", icon: p.icon ?? null, action: p.action ?? null,
        timeout: typeof p.timeout === "number" ? p.timeout : null,
      }].slice(-4));
      closeOverlay(p.overlay);
      this.relay = true;
      return;
    }
    // The floating copy: each goes when its time is up, but not while the pointer is on them (and not for a moment
    // after it leaves), so one being read doesn't vanish.
    cx.timer.every(500, () => {
      if (placement()?.hovered) { this.heldAt = Date.now(); return; }
      if (this.heldAt && Date.now() - this.heldAt < 2000) return;
      const all = shared(KEY) ?? [], left = live(all);
      if (left.length !== all.length) setShared(KEY, left);
    });
  }

  dismiss(id) { setShared(KEY, (shared(KEY) ?? []).filter((n) => n.id !== id)); }

  render() {
    if (this.relay) return div();
    const t = theme();
    const list = [...(shared(KEY) ?? [])].reverse();
    if (!list.length) return div(); // nothing: the block hides
    return v_flex().w(340).gap(4).children(list.map((n) => h_flex().id(`toast-${n.id}`).w_full().min_h(52).px(14).py(8).gap(12).items_center()
      .rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click(() => { if (n.action?.name) run(n.action.name, n.action.args ?? {}); this.dismiss(n.id); })
      .child(n.icon ? image(n.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[n.level] ?? "accent"]))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().font_semibold().text_size(13).text_color(t.foreground).child(n.title.split("\n", 1)[0]))
        .when(!!n.body, (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(n.body.split("\n", 1)[0]))))
      .child(div().id(`toast-x-${n.id}`).flex_none().px(4).rounded(4).text_color(t.dim).hover((s) => s.bg(t.raised).text_color(t.foreground))
        .tooltip("dismiss").on_click((_e, cx) => { cx.stop_propagation(); this.dismiss(n.id); }).child("×"))));
  }
}
