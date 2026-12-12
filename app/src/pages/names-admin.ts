// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /admin/names: the other names organizations' owners asked for (plans/org-slug-aliases.md), for the server admins:
// each with its organization, who asked and when, and Approve (the name becomes an alias of the organization) or
// Decline. A name another organization took since it was asked for says so, and only declines. Anyone else gets
// Not found, as the API answers them.

import type { AliasRequest, Me } from "../account-types";
import { loginUrl } from "./menu";
import { api, card, confirmInline, h, rowMain, statusLine, time } from "./ui";

export async function namesAdminPage(main: HTMLElement, me: Me) {
  if (!me.user) return location.replace(loginUrl());
  let requests: AliasRequest[];
  try {
    requests = await api<AliasRequest[]>("/api/admin/alias-requests");
  } catch (e) {
    if ((e as { status?: number }).status === 404) return main.replaceChildren(h("h1", { text: "Not found" }));
    throw e;
  }
  document.title = "Name requests · SharedCopper";
  const status = statusLine();
  const list = h("ul", { className: "rows", id: "name-requests", "aria-label": "Name requests" });
  const empty = () => {
    if (!list.children.length) list.append(h("li", { className: "row empty muted", text: "No pending name requests." }));
  };
  for (const r of requests) {
    const base = `/api/orgs/${encodeURIComponent(r.org.slug)}`;
    const li = h(
      "li",
      { className: "row", "data-request": `${r.org.slug}/${r.slug}` },
      rowMain(
        [h("span", { className: "handle", text: r.slug }), " for ", h("a", { href: `/${encodeURIComponent(r.org.slug)}`, text: r.org.name })],
        [
          r.requestedBy ? `Requested by ${r.requestedBy.name}${r.requestedBy.handle ? ` (${r.requestedBy.handle})` : ""}` : "Requested by a deleted account",
          time(r.createdAt),
          r.taken ? h("span", { className: "row-error", text: "Taken since it was requested" }) : null,
        ],
      ),
    );
    const gone = (text: string) => {
      li.remove();
      empty();
      status.set(text);
    };
    if (!r.taken) {
      const approve = h("button", { type: "button", className: "link-btn", text: "Approve", "aria-label": `Approve ${r.slug} for ${r.org.name}` });
      approve.addEventListener("click", async () => {
        approve.disabled = true;
        try {
          await api(`${base}/aliases`, { body: { slug: r.slug } });
          gone(`Approved ${r.slug} as an alias for ${r.org.name}.`);
        } catch (e) {
          approve.disabled = false;
          status.set(`Not approved: ${(e as Error).message}`, true);
        }
      });
      li.append(approve);
    }
    const decline = h("button", { type: "button", className: "link-btn danger", text: "Decline", "aria-label": `Decline ${r.slug} for ${r.org.name}` });
    confirmInline(decline, {
      prompt: `Decline the request for ${r.slug} for ${r.org.name}?`,
      confirm: "Decline",
      run: async () => {
        await api(`${base}/alias-requests/${encodeURIComponent(r.slug)}`, { method: "DELETE" });
        gone(`Declined ${r.slug} for ${r.org.name}.`);
      },
    });
    li.append(decline);
    list.append(li);
  }
  empty();
  main.replaceChildren(
    h("header", { className: "page-head" }, h("h1", { text: "Name requests" })),
    card(
      "Pending requests",
      h("p", { className: "muted", text: "Other names that organization owners requested. Approving one makes it an alias: links using it redirect to the organization, and nobody else can take it." }),
      list,
      status.el,
    ),
  );
}
