// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /admin/feedback: the feedback sent from the app's Send feedback dialog to this server (server/src/feedback.ts;
// plans/app-feedback.md), for its admins. The list (newest first, by status), and one feedback in full
// (?id=<id>): its message, sender, screenshots, what they pointed at (a board item links to the board, zoomed to
// it), the details they included, the file, and the copy for the SharedCopper developers. Opening a new one marks
// it read. Anyone else gets Not found, as the API answers them.

import type { Me } from "../account-types";
import type { FeedbackDetail, FeedbackKind, FeedbackPick, FeedbackStatus, FeedbackSummary } from "../feedback-types";
import { pickLabel } from "../feedback/pick";
import { loginUrl } from "./menu";
import { api, card, crumbs, h, rowMain, segmented, statusLine, time } from "./ui";

const KIND: Record<FeedbackKind, string> = { bug: "Bug", idea: "Idea", question: "Question", other: "Other" };
const STATUS: Record<FeedbackStatus, string> = { new: "New", read: "Read", done: "Done" };
/** The dialog's names for the details a sender included (feedback/dialog.ts). */
const DETAILS: Record<string, string> = { app: "App and page", browser: "Browser and device", graphics: "Graphics", errors: "Recent errors", collab: "Live session", peer: "MCAD tool", solidworks: "SolidWorks and add-in", failures: "Recent failures" };
/** The developers' copy, in the list. */
const COPY: Record<string, string> = { pending: "developer copy pending", sent: "sent to developers", failed: "developer copy failed" };

type Filter = FeedbackStatus | "all";
interface ListAnswer {
  items: FeedbackSummary[];
  counts: Record<FeedbackStatus, number>;
  more: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const kb = (bytes: number) => (bytes >= 1 << 20 ? `${(bytes / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Not for this viewer: as if there were nothing here. */
function notFound(main: HTMLElement) {
  main.replaceChildren(h("h1", { text: "Not found" }));
}

export async function feedbackAdminPage(main: HTMLElement, me: Me) {
  if (!me.user) return location.replace(loginUrl());
  const id = new URLSearchParams(location.search).get("id");
  try {
    if (id) await detailPage(main, id);
    else await listPage(main);
  } catch (e) {
    if ((e as { status?: number }).status === 404) return notFound(main);
    throw e;
  }
}

async function listPage(main: HTMLElement) {
  document.title = "Feedback received · SharedCopper";
  const params = new URLSearchParams(location.search);
  let filter = (["new", "read", "done", "all"].includes(params.get("status") ?? "") ? params.get("status") : "new") as Filter;
  const query = (before?: string) => `/api/admin/feedback?${new URLSearchParams({ ...(filter !== "all" ? { status: filter } : {}), ...(before ? { before } : {}) })}`;
  const first = await api<ListAnswer>(query());

  const list = h("ul", { className: "rows", id: "feedback-list", "aria-label": "Feedback" });
  const more = h("button", { type: "button", className: "quiet-btn", text: "Show older" });
  const status = statusLine();
  const filters = segmented<Filter>(
    "Filter by status",
    [
      { value: "new", label: `New (${first.counts.new})` },
      { value: "read", label: `Read (${first.counts.read})` },
      { value: "done", label: `Done (${first.counts.done})` },
      { value: "all", label: "All" },
    ],
    filter,
    (v) => {
      filter = v;
      history.replaceState(null, "", v === "new" ? location.pathname : `?status=${v}`);
      void load();
    },
  );
  filters.el.id = "feedback-filter";

  const show = (a: ListAnswer, append: boolean) => {
    const rows = a.items.map((f) => {
      const first = f.excerpt.split("\n")[0];
      const href = `?id=${encodeURIComponent(f.id)}`;
      return h(
        "li",
        { className: "row", "data-feedback": f.id },
        rowMain(
          [h("span", { className: "badge", text: KIND[f.kind] }), " ", h("a", { href, text: first.length > 120 ? `${first.slice(0, 119)}…` : first || "(no text)" })],
          [
            f.user ? `${f.user.name}${f.user.handle ? ` (${f.user.handle})` : ""}` : (f.tool ?? "Deleted account"),
            time(f.createdAt),
            f.page,
            f.screenshots ? plural(f.screenshots, "screenshot") : null,
            f.picks ? `${f.picks} pointed at` : null,
            f.hasFile ? "file" : null,
            f.upstream !== "none" ? COPY[f.upstream] : null,
            filter === "all" ? STATUS[f.status] : null,
          ],
        ),
      );
    });
    if (append) list.append(...rows);
    else list.replaceChildren(...rows);
    if (!list.children.length) list.append(h("li", { className: "row empty muted", text: filter === "all" ? "No feedback yet." : `No ${STATUS[filter as FeedbackStatus].toLowerCase()} feedback.` }));
    more.hidden = !a.more;
    more.dataset.before = a.items.at(-1)?.id ?? "";
  };
  const load = async () => {
    status.set("");
    try {
      show(await api<ListAnswer>(query()), false);
    } catch (e) {
      status.set(`Couldn't load feedback: ${(e as Error).message}`, true);
    }
  };
  more.addEventListener("click", async () => {
    more.disabled = true;
    try {
      show(await api<ListAnswer>(query(more.dataset.before)), true);
    } catch (e) {
      status.set(`Couldn't load older feedback: ${(e as Error).message}`, true);
    } finally {
      more.disabled = false;
    }
  });
  show(first, false);
  main.replaceChildren(
    h("header", { className: "page-head" }, h("h1", { text: "Feedback received" })),
    h("p", { className: "muted", text: "What people sent with the Feedback button on this server. Only server admins can see this page." }),
    h("section", { className: "card" }, filters.el, list, more, status.el),
  );
}

/** Where a board pick is: the board's page, zoomed to it and selected. */
function pickHref(p: Extract<FeedbackPick, { kind: "board" }>) {
  return `/?${new URLSearchParams({ doc: p.doc, focus: p.bboxMm.join(","), item: p.uuid })}`;
}

async function detailPage(main: HTMLElement, id: string) {
  const f = await api<FeedbackDetail>(`/api/admin/feedback/${encodeURIComponent(id)}`);
  document.title = `${KIND[f.kind]} · Feedback received · SharedCopper`;
  const base = `/api/admin/feedback/${encodeURIComponent(id)}`;
  const status = statusLine();
  const statusControl = segmented<FeedbackStatus>("Status", (["new", "read", "done"] as const).map((s) => ({ value: s, label: STATUS[s] })), f.status, async (v) => {
    status.set("");
    try {
      await api(base, { method: "PATCH", body: { status: v } });
      status.set(`Marked ${STATUS[v].toLowerCase()}.`);
    } catch (e) {
      status.set(`Couldn't update the status: ${(e as Error).message}`, true);
    }
  });
  statusControl.el.id = "feedback-status";
  // Opening a new one reads it
  if (f.status === "new") {
    await api(base, { method: "PATCH", body: { status: "read" } });
    statusControl.set("read");
  }

  const who = f.user
    ? h("span", {}, f.user.name, f.user.handle ? " " : null, f.user.handle ? h("span", { className: "handle", text: f.user.handle }) : null, " · ", h("a", { href: `mailto:${f.user.email}`, text: f.user.email }))
    : h("span", { className: "muted", text: f.tool ?? "Deleted account" });

  const shots = f.screenshots
    ? card(
        "Screenshots",
        h(
          "div",
          { className: "feedback-shots" },
          ...Array.from({ length: f.screenshots }, (_, n) =>
            h("a", { href: `${base}/screenshot/${n}`, target: "_blank", rel: "noopener", "aria-label": `Screenshot ${n + 1} (opens full size in a new tab)` }, h("img", { src: `${base}/screenshot/${n}`, alt: `Screenshot ${n + 1}`, loading: "lazy" })),
          ),
        ),
      )
    : null;

  const picks = f.pickList.length
    ? card(
        "Pointed at",
        h(
          "ol",
          { className: "feedback-picks" },
          ...f.pickList.map((p) =>
            h(
              "li",
              {},
              h("span", { text: pickLabel(p) }),
              p.kind === "board" ? h("a", { href: pickHref(p), "aria-label": `Show ${pickLabel(p)} on the board`, text: "Show on the board" }) : null,
              p.kind === "board" || p.kind === "schematic" ? h("span", { className: "muted small", text: [p.kind === "schematic" && p.sheet ? `sheet ${p.sheet}` : null, p.uuid ? `uuid ${p.uuid}` : null, p.seq !== null ? `seq ${p.seq}` : null].filter(Boolean).join(" · ") }) : null,
              p.kind === "ui" ? h("code", { text: p.path + (p.feedbackId ? ` [data-feedback-id=${p.feedbackId}]` : "") }) : null,
            ),
          ),
        ),
      )
    : null;

  const details = Object.keys(f.metadata).length
    ? card(
        "Details included",
        ...Object.entries(f.metadata).map(([k, v]) => h("details", { className: "feedback-meta" }, h("summary", { text: DETAILS[k] ?? k }), h("pre", { text: JSON.stringify(v, null, 2) }))),
      )
    : null;

  const upstream =
    f.upstream === "none"
      ? "No copy went to the SharedCopper developers."
      : f.upstream === "sent"
        ? `A copy went to the SharedCopper developers${f.upstreamReply ? ", with the sender's email" : ""}${f.upstreamId ? ` (their reference: ${f.upstreamId})` : ""}.`
        : f.upstream === "pending"
          ? `A copy for the SharedCopper developers is waiting to be sent${f.upstreamAttempts ? ` (${plural(f.upstreamAttempts, "try", "tries")} so far: ${f.upstreamError ?? "no response"})` : ""}.`
          : `The copy for the SharedCopper developers couldn't be sent after ${plural(f.upstreamAttempts, "try", "tries")}: ${f.upstreamError ?? "no error details"}.`;

  main.replaceChildren(
    crumbs([{ text: "Feedback received", href: "/admin/feedback" }, { text: `${KIND[f.kind]} from ${f.user?.name ?? f.tool ?? "a deleted account"}` }]),
    h("section", { className: "card", id: "feedback-detail", "data-feedback": f.id },
      h("div", { className: "card-head" }, h("h2", {}, h("span", { className: "badge", text: KIND[f.kind] }), " ", time(f.createdAt)), statusControl.el),
      h("p", { className: "muted" }, who, " · from ", h("a", { href: f.page, text: f.page })),
      h("p", { className: "feedback-text", id: "feedback-text", text: f.text }),
      f.file ? h("p", {}, "Attached: ", h("a", { href: `${base}/file`, download: f.file.name, text: f.file.name }), ` (${kb(f.file.size)})`) : null,
      h("p", { className: "muted small", id: "feedback-upstream", text: upstream }),
      h("p", { className: "muted small" }, "Reference ", h("code", { text: f.id })),
      status.el,
    ),
    ...[shots, picks, details].filter((c): c is HTMLElement => c !== null),
  );
}
