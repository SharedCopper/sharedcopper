// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An org's usage of its quotas (server/src/quotas.ts, plans/usage-quotas.md): a card with a meter per quota (private
// repos, storage, job minutes this month, open documents), each "used of limit" or "no limit". On Settings (the
// user's own org) and on an org's page for its members, with the id "usage" (the server's refusals point at
// /<org>#usage). GET /api/orgs/<org>/usage.

import type { OrgUsage, QuotaKind } from "../account-types";
import { formatBytes } from "../bytes";
import { api, card, h, time } from "./ui";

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
  storageBytes: "Full: uploads, imports and pushes wait until something is deleted. Editing goes on.",
  jobMinutes: "Used up: DRC, ERC, exports, renders and autoroutes wait for next month. Downloads still work.",
  openDocs: "At the limit: close a document in another tab to open one more.",
};

/** The usage card of org @a slug, filled in once its usage loads (its error said in it otherwise). */
export function usageCard(slug: string, intro: string) {
  const list = h("ul", { className: "quotas", "aria-label": "Usage" });
  const status = h("p", { className: "muted", role: "status", text: "Loading…" });
  const el = card("Usage", h("p", { className: "muted", text: intro }), status, list);
  el.id = "usage";
  void api<OrgUsage>(`/api/orgs/${encodeURIComponent(slug)}/usage`).then(
    (u) => {
      status.remove();
      list.append(
        quotaRow({ kind: "privateRepos", label: "Private repos", used: u.privateRepos, limit: u.limits.privateRepos, show: String }),
        quotaRow({ kind: "storageBytes", label: "Storage", used: u.storageBytes, limit: u.limits.storageBytes, show: formatBytes }),
        quotaRow({
          kind: "jobMinutes",
          label: "Server job minutes this month",
          used: u.jobMinutes,
          limit: u.limits.jobMinutes,
          show: minutes,
          unit: "minutes",
          note: h("span", {}, "DRC, ERC, exports, renders, zone fills and autoroutes. Counts again from ", time(u.month.resets), "."),
        }),
        quotaRow({ kind: "openDocs", label: "Documents open", used: u.openDocs, limit: u.limits.openDocs, show: String, unit: "open now" }),
      );
      // Opened at /<org>#usage (a refusal's link): bring it into view once it has its height
      if (location.hash === "#usage") el.scrollIntoView({ block: "start" });
    },
    (e: Error) => {
      status.textContent = `Usage couldn't load: ${e.message}`;
      status.classList.add("error");
    },
  );
  return el;
}
