// Ctrl-click on a pull request's link in a terminal: drovr's own window for it (see popPR in main.js), the same one a
// click on a task's PR opens, fetched with gh on the terminal's own machine (the one whose gh knows that server).
// An issue's link the same way (its own window; issues aren't a task's). Anything else, or a window that can't open,
// goes on to the usual opener.
import { exec, shared, setShared, openOverlay, closeOverlay, focused } from "herdr";

const PR_LINK = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/\d+\/?$/i;
const ISSUE_LINK = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/issues\/\d+\/?$/i;

export async function handleLink({ link, source }) {
  if (link.kind !== "url" || !(PR_LINK.test(link.url) || ISSUE_LINK.test(link.url))) return "pass";
  const url = link.url.replace(/\/$/, ""), on = source.machine ?? null;
  // The task it belongs to, if any: its other PRs let the window say which one to merge first. Quick, or without.
  let prs = [];
  if (PR_LINK.test(url)) try {
    const r = await exec("drovr", ["ls", "--json"], { on, timeout: 8000 });
    const d = r.code === 0 ? JSON.parse(r.stdout) : null;
    const tasks = Array.isArray(d) ? d : d?.tasks ?? [];
    const task = tasks.find((t) => (t.prs ?? []).some((p) => p.url === url));
    prs = task?.prs ?? [];
    // A task's own PR: beside that task's chat (main.js's askPR and the task list's open request), not over it all.
    // Not from a terminal in a window over Herdr (the orchestrator's: it would open behind it), which reports no pane.
    // The task list says it took the request; if none does within a moment (no task list, or it doesn't know the task),
    // the window below, as before.
    if (task && focused()?.pane) {
      const at = Date.now();
      setShared(`drovr-showpr:${on ?? ""}:${task.id}`, { url, at });
      setShared("drovr-opentask", { id: task.id, on, at, url });
      for (let i = 0; i < 6 && shared("drovr-opentask-done") !== at; i++) await exec("sleep", ["0.25"], { timeout: 3000 }).catch(() => {});
      if (shared("drovr-opentask-done") === at) return "handled";
      setShared("drovr-opentask-done", at); // not taken: nobody takes it later
      setShared(`drovr-showpr-done:${on ?? ""}:${task.id}`, at);
    }
  } catch {}
  try {
    const before = shared("drovr-pr-dialog");
    if (before) try { closeOverlay(before); } catch {} // already closed
    setShared("drovr-pr-dialog", openOverlay({ kind: "dialog", width: 0.7, height: 0.85,
      layout: { type: "column", children: [{ type: "block", content: { mod: "drovr", props: { prView: { url, on, prs } } } }] } }));
  } catch { return "pass"; }
  return "handled";
}
