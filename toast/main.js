import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, shared, setShared, placement, checking, panes } from "herdr";

// Notifications at the top right instead of Herdr's bottom right, where they covered the chat's message box. Two
// copies of this mod: drovr's layout names it as the one Herdr hands each notification to (its "toast"), and that
// copy only passes it on and closes; a block floating at the top of the work area shows them, newest first, and can be
// dragged to another spot (Herdr keeps it). Kept in shared state, so every window shows the same ones.
const KEY = "drovr-toasts";
const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const life = (n) => n.timeout ?? (n.level === "error" ? 12000 : 6000);
const live = (list, now = Date.now()) => list.filter((n) => now - n.at < life(n));

// Herdr's "needs login" notification: its command is what the person needs, so it gets a Copy button, as in Herdr's.
const loginOf = (body) => /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(body ?? "")?.[1] ?? null;

// A click on one: Herdr's action (an agent's goes to its terminal), unless that terminal is one of drovr's agents or an
// orchestrator, which opens its chat instead, as a click in the task list does. The task list publishes which terminal
// is whose ("drovr-term-tasks") and takes the request ("drovr-opentask", "drovr-openorch").
function open(n) {
  const a = n.action;
  if (!a?.name) return;
  const args = a.args ?? {}, term = args.terminal ?? (args.pane != null ? panes().find((p) => p.id === args.pane)?.terminal : null);
  const to = term != null ? (shared("drovr-term-tasks") ?? {})[String(term)] : null;
  if (to?.orch) setShared("drovr-openorch", { on: to.on, at: Date.now() });
  else if (to) setShared("drovr-opentask", { id: to.id, on: to.on, at: Date.now() });
  else run(a.name, args);
}

export default class Toasts extends View {
  open(n) { open(n); }

  // Handed one by Herdr: passed on to the floating copy. Looked at in render too, in case Herdr hands new props to a
  // copy still open rather than opening another; each set of props is passed on once. Not pruned here: one expired
  // but held under the pointer stays. At most six: a burst's oldest go.
  relayProps() {
    const p = props() ?? {}, seen = JSON.stringify(p);
    if (seen === this.relayed) return;
    this.relayed = seen;
    if (!checking()) setShared(KEY, [...(shared(KEY) ?? []), {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: Date.now(),
      title: p.title ?? "", body: p.body ?? "", level: p.level ?? "info", icon: p.icon ?? null, action: p.action ?? null,
      timeout: typeof p.timeout === "number" ? p.timeout : null,
    }].slice(-6));
    closeOverlay(p.overlay);
  }

  init(_props, cx) {
    if (props()?.overlay) { this.relay = true; this.relayProps(); return; }
    // The floating copy: each goes when its time is up, but not while the pointer is on them (and not for a moment
    // after it leaves), so one being read doesn't vanish.
    cx.timer.every(500, () => {
      if (this.held()) return;
      const all = shared(KEY) ?? [], left = live(all);
      if (left.length !== all.length) setShared(KEY, left);
    });
  }

  held() {
    if (placement()?.hovered) { this.heldAt = Date.now(); return true; }
    return !!this.heldAt && Date.now() - this.heldAt < 2000;
  }

  dismiss(id) { setShared(KEY, (shared(KEY) ?? []).filter((n) => n.id !== id)); }

  render() {
    if (this.relay) { this.relayProps(); return div(); }
    const t = theme();
    // Expired ones not drawn even before the timer drops them (a restart's leftovers), unless held under the pointer.
    const all = shared(KEY) ?? [];
    const list = [...(this.held() ? all : live(all))].reverse();
    if (!list.length) return div(); // nothing: the block hides
    return v_flex().w(340).gap(4).children(list.map((n) => h_flex().id(`toast-${n.id}`).w_full().min_h(52).px(14).py(8).gap(12).items_center()
      .rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click(() => { this.open(n); this.dismiss(n.id); })
      .child(n.icon ? image(n.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[n.level] ?? "accent"]))
      .child(((login) => v_flex().flex_1().min_w(0)
        .child(div().truncate().font_semibold().text_size(13).text_color(t.foreground).child(login ? `${login} needs a login: run` : n.title.split("\n", 1)[0]))
        .when(!login && !!n.body, (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(n.body.split("\n", 1)[0])))
        .when(!!login, (el) => el.child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(`hc machine login ${login}`).text_size(12).text_color(t.muted).child(`hc machine login ${login}`))
          .child(div().id(`toast-copy-${n.id}`).flex_none().px(6).py(3).rounded(4).bg(t.raised).text_size(12).text_color(t.foreground)
            .cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(`hc machine login ${login}`); this.copied = n.id; cx.notify(); })
            .child(this.copied === n.id ? "Copied" : "Copy")))))(loginOf(n.body)))
      .child(div().id(`toast-x-${n.id}`).flex_none().px(4).rounded(4).text_color(t.dim).hover((s) => s.bg(t.raised).text_color(t.foreground))
        .tooltip("dismiss").on_click((_e, cx) => { cx.stop_propagation(); this.dismiss(n.id); }).child("×"))));
  }
}
