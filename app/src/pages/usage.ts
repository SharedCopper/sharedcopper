// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An org's usage of its quotas (server/src/quotas.ts, plans/usage-quotas.md): a card with a meter per quota (private
// repos, storage, job minutes this month, open documents, and a personal org's AI assistant credits this month when the
// server has AI on), each "used of limit" or "no limit". On Settings (the
// user's own org) and on an org's page for its members, with the id "usage" (the server's refusals point at
// /<org>#usage). GET /api/orgs/<org>/usage. A server admin also sets the org's own limits there (PUT
// /api/orgs/<org>/quota): each one the default (the server's), none, or a number.

import type { JobKind, OrgUsage, QuotaKind, QuotaLimits } from "../account-types";
import { formatBytes } from "../bytes";
import { creditsNumber, creditsText } from "../credits";
import { api, card, field, h, segmented, statusLine, time } from "./ui";

/** Minutes, to a tenth below 10. */
const minutes = (n: number) => (n < 10 ? (Math.round(n * 10) / 10).toString() : Math.round(n).toString());

interface Row {
  kind: QuotaKind;
  label: string;
  used: number;
  limit: number | null;
  /** How an amount reads ("12 MB", "4.2"). */
  show: (n: number) => string;
  /** After the amounts: "minutes", "open now". */
  unit?: string;
  note?: Node;
}

/** One quota: its name, "used of limit", and a meter (none without a limit). */
function quotaRow(r: Row) {
  const used = r.show(r.used);
  const unit = r.unit ? ` ${r.unit}` : "";
  const text = r.limit === null ? `${used}${unit} · no limit` : `${used} of ${r.show(r.limit)}${unit}`;
  const li = h("li", { className: "quota", "data-quota": r.kind }, h("div", { className: "quota-head" }, h("span", { className: "quota-name", text: r.label }), h("span", { className: "quota-amount", text })));
  if (r.limit !== null) {
    const share = r.limit > 0 ? Math.min(1, r.used / r.limit) : 1;
    const state = share >= 1 ? "full" : share >= 0.8 ? "near" : "ok";
    const fill = h("span", { className: "quota-fill" });
    fill.style.width = `${(share * 100).toFixed(1)}%`;
    // (Nothing used, nothing drawn: the sliver a little use gets would read as some)
    if (r.used <= 0) fill.hidden = true;
    li.dataset.state = state;
    li.append(
      h(
        "span",
        { className: "quota-bar", role: "meter", "aria-label": r.label, "aria-valuemin": 0, "aria-valuemax": r.limit, "aria-valuenow": Math.min(r.used, r.limit), "aria-valuetext": text },
        fill,
      ),
    );
    if (state === "full") li.append(h("p", { className: "quota-note full", text: FULL[r.kind] }));
  }
  if (r.note) li.append(h("p", { className: "quota-note muted small" }, r.note));
  return li;
}

/** What a full quota stops, said where it's full. */
const FULL: Record<QuotaKind, string> = {
  privateRepos: "At the limit: make a repo public or delete one to add another private one.",
  storageBytes: "Full: uploads, imports, and pushes stop until something is deleted. Editing and downloads still work.",
  jobMinutes: "Used up: jobs still run in the background, after everyone else's. An autoroute may pause for someone else's.",
  openDocs: "At the limit: one must close, yours or a teammate's, before another opens.",
  aiCredits: "Used up: the assistant stops until your credits reset.",
};

const JOBS: Record<JobKind, string> = {
  autoroute: "autoroutes",
  drc: "DRC",
  erc: "ERC",
  fill: "zone fills",
  export: "exports",
  "3d": "3D renders and models",
  mcad: "MCAD sync",
};

/** What the job minutes went to, the most first ("Used by: autoroutes (41 min), DRC (2.5 min)."); "" for less than a tenth of one. */
function jobsText(kinds: OrgUsage["jobKinds"]): string {
  const used = (Object.entries(kinds) as [JobKind, number][]).filter(([, n]) => n >= 0.05).sort((a, b) => b[1] - a[1]);
  return used.length ? ` Used by: ${used.map(([kind, n]) => `${JOBS[kind]} (${minutes(n)} min)`).join(", ")}.` : "";
}

/** The rows of usage @a u. */
const rows = (u: OrgUsage) => [
  quotaRow({ kind: "privateRepos", label: "Private repos", used: u.privateRepos, limit: u.limits.privateRepos, show: String }),
  quotaRow({ kind: "storageBytes", label: "Storage", used: u.storageBytes, limit: u.limits.storageBytes, show: formatBytes }),
  quotaRow({
    kind: "jobMinutes",
    label: "Server job minutes this month",
    used: u.jobMinutes,
    limit: u.limits.jobMinutes,
    show: minutes,
    unit: "minutes",
    note: h("span", {}, "DRC, ERC, exports, renders, zone fills, and autoroutes. Resets ", time(u.month.resets), ".", jobsText(u.jobKinds)),
  }),
  quotaRow({ kind: "openDocs", label: "Open documents", used: u.openDocs, limit: u.limits.openDocs, show: String }),
  ...(u.ai ? [aiRow(u)] : []),
];

/** The AI assistant's row: a personal org's, on a server with AI on. */
const aiRow = (u: OrgUsage) => (u.limits.aiCredits === 0 ? noCreditsRow(u) : creditsRow(u));

/** No credits at all (an admin's limit of 0): said so, with no meter to read as used up. */
const noCreditsRow = (u: OrgUsage) =>
  h(
    "li",
    { className: "quota", "data-quota": "aiCredits" },
    h(
      "div",
      { className: "quota-head" },
      h("span", { className: "quota-name", text: "Assistant credits this month" }),
      h("span", { className: "quota-amount", text: u.aiCredits > 0 ? `${creditsText(u.aiCredits)} used · none left` : "None" }),
    ),
    h("p", { className: "quota-note muted small", text: "This account doesn't get Assistant credits. A server admin can change that." }),
  );

const creditsRow = (u: OrgUsage) =>
  quotaRow({
    kind: "aiCredits",
    label: "Assistant credits this month",
    used: u.aiCredits,
    limit: u.limits.aiCredits,
    show: creditsNumber,
    unit: "credits",
    note: h("span", {}, "Free credits your questions to Claude used, on any organization's designs. Unused ones don't carry over. Resets ", time(u.month.resets), "."),
  });

/** How each limit is set in the admin's form: its label, and its unit in the box (storage in MB). */
const LIMITS: { kind: QuotaKind; label: string; unit: string; scale: number; show: (n: number) => string }[] = [
  { kind: "privateRepos", label: "Private repos", unit: "repos", scale: 1, show: String },
  { kind: "storageBytes", label: "Storage", unit: "MB", scale: 1e6, show: formatBytes },
  { kind: "jobMinutes", label: "Server job minutes per month", unit: "minutes", scale: 1, show: String },
  { kind: "openDocs", label: "Open documents at once", unit: "documents", scale: 1, show: String },
  { kind: "aiCredits", label: "Assistant credits per month", unit: "credits", scale: 1, show: creditsNumber },
];

type Mode = "server" | "none" | "own";

/** A server admin's form for org @a slug's own limits; @a done gets the usage the server answers with. */
function limitsForm(slug: string, u: OrgUsage & { base: QuotaLimits }, done: (u: OrgUsage) => void) {
  const status = statusLine();
  const controls = LIMITS.filter((l) => l.kind !== "aiCredits" || u.ai).map((l) => {
    const own = u.override?.[l.kind];
    const mode: Mode = own === undefined ? "server" : own === null ? "none" : "own";
    const base = u.base[l.kind];
    const box = field(l.unit, { inputmode: "decimal", "data-limit": l.kind, value: typeof own === "number" ? String(own / l.scale) : "" });
    box.el.hidden = mode !== "own";
    const pick = segmented<Mode>(
      l.label,
      [
        { value: "server", label: base === null ? "Default: no limit" : `Default: ${l.show(base)}` },
        { value: "none", label: "No limit" },
        { value: "own", label: "Set" },
      ],
      mode,
      (m) => {
        box.el.hidden = m !== "own";
        if (m === "own") box.input.focus();
      },
    );
    pick.el.dataset.limit = l.kind;
    const el = h("div", { className: "field quota-limit" }, h("span", { text: l.label }), h("div", { className: "quota-limit-controls" }, pick.el, box.el));
    return { l, pick, box, el };
  });
  const save = async (e: Event) => {
    e.preventDefault();
    const limits: Partial<QuotaLimits> = {};
    for (const { l, pick, box } of controls) {
      if (pick.value === "none") limits[l.kind] = null;
      if (pick.value !== "own") continue;
      const n = Number(box.input.value.trim());
      if (!box.input.value.trim() || !Number.isFinite(n) || n < 0) {
        box.input.focus();
        return status.set(`${l.label}: enter a number, 0 or more.`, true);
      }
      limits[l.kind] = Math.round(n * l.scale);
    }
    status.set("Saving…");
    try {
      const fresh = await api<OrgUsage>(`/api/orgs/${encodeURIComponent(slug)}/quota`, { method: "PUT", body: { limits: Object.keys(limits).length ? limits : null } });
      done(fresh);
      status.set("Saved.");
    } catch (err) {
      status.set(`Couldn't save limits: ${(err as Error).message}`, true);
    }
  };
  return h(
    "form",
    { className: "quota-limits", id: "quota-limits", "aria-label": "This organization's limits", onsubmit: save },
    h("h3", { text: "Limits (server admins only)" }),
    h("p", { className: "muted small", text: "Default follows the server's setting. Lowering a limit never deletes anything: it only stops what would go over it. Past the job minutes, jobs run in the background." }),
    ...controls.map((c) => c.el),
    h("button", { type: "submit", className: "primary", id: "save-limits", text: "Save limits" }),
    status.el,
  );
}

/** The usage card of org @a slug, filled in once its usage loads (its error said in it otherwise). */
export function usageCard(slug: string, intro: string) {
  const list = h("ul", { className: "quotas", "aria-label": "Usage" });
  const status = h("p", { className: "muted", role: "status", text: "Loading…" });
  const el = card("Usage", h("p", { className: "muted", text: intro }), status, list);
  el.id = "usage";
  const show = (u: OrgUsage) => list.replaceChildren(...rows(u));
  void api<OrgUsage>(`/api/orgs/${encodeURIComponent(slug)}/usage`).then(
    (u) => {
      status.remove();
      show(u);
      if (u.base) el.append(limitsForm(slug, { ...u, base: u.base }, show));
      // Opened at /<org>#usage (a refusal's link): bring it into view once it has its height
      if (location.hash === "#usage") el.scrollIntoView({ block: "start" });
    },
    (e: Error) => {
      status.textContent = `Couldn't load usage: ${e.message}`;
      status.classList.add("error");
    },
  );
  return el;
}
