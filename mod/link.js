// Ctrl-click on a pull request's link in a terminal: drovr's own window for it (see popPR in main.js), the same one a
// click on a task's PR opens, fetched with gh on the terminal's own machine (the one whose gh knows that server).
// Anything that isn't a pull request, or a window that can't open, goes on to the usual opener.
import { exec, shared, setShared, openOverlay, closeOverlay } from "herdr";

const PR_LINK = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/\d+\/?$/i;

export async function handleLink({ link, source }) {
  if (link.kind !== "url" || !PR_LINK.test(link.url)) return "pass";
  const url = link.url.replace(/\/$/, ""), on = source.machine ?? null;
  // The task it belongs to, if any: its other PRs let the window say which one to merge first. Quick, or without.
  let prs = [];
  try {
    const r = await exec("drovr", ["ls", "--json"], { on, timeout: 8000 });
    const d = r.code === 0 ? JSON.parse(r.stdout) : null;
    const tasks = Array.isArray(d) ? d : d?.tasks ?? [];
    const task = tasks.find((t) => (t.prs ?? []).some((p) => p.url === url));
    prs = task?.prs ?? [];
    // A task's own PR: beside that task's chat (main.js's askPR and the task list's open request), not over it all.
    if (task) {
      const at = Date.now();
      setShared(`drovr-showpr:${on ?? ""}:${task.id}`, { url, at });
      setShared("drovr-opentask", { id: task.id, on, at, url });
      return "handled";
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
