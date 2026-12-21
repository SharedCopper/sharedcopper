// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A month calendar to pick one day (an invite's expiry), in place of the native date input: WAI-ARIA's date grid
// pattern. Arrows move by a day or a week, Home and End to the week's ends, Page Up and Page Down by a month; Enter
// or Space (a button's own) picks. Days are the viewer's local ones.

import { h } from "./ui";

/** @a d's day at midnight, moved by @a days (calendar days: a daylight-saving change doesn't shift it). */
export const dayOf = (d: Date, days = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

/** The last moment of @a d's day: something that expires on a day works all of that day. */
export const endOfDay = (d: Date) => new Date(dayOf(d, 1).getTime() - 1);

/** The last day that ends no later than @a limit. */
export const lastWholeDay = (limit: Date) => (endOfDay(limit) > limit ? dayOf(limit, -1) : dayOf(limit));

/** @a d's day @a months later, or that month's last day when it's shorter (January 31 → February 28). */
export function addMonths(d: Date, months: number) {
  const last = new Date(d.getFullYear(), d.getMonth() + months + 1, 0);
  return new Date(last.getFullYear(), last.getMonth(), Math.min(d.getDate(), last.getDate()));
}

/** The weeks of @a month's month, each of 7 days from @a firstDay (0: Sunday); null outside the month. */
export function monthWeeks(month: Date, firstDay: number): (Date | null)[][] {
  const [y, m] = [month.getFullYear(), month.getMonth()];
  const blank = (new Date(y, m, 1).getDay() - firstDay + 7) % 7;
  const days = new Date(y, m + 1, 0).getDate();
  return Array.from({ length: Math.ceil((blank + days) / 7) }, (_, w) =>
    Array.from({ length: 7 }, (_, i) => {
      const n = w * 7 + i - blank + 1;
      return n < 1 || n > days ? null : new Date(y, m, n);
    }),
  );
}

/** The viewer's first day of the week (0: Sunday, also where the browser can't say). */
function localFirstDay() {
  const locale = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number } };
  return (locale.getWeekInfo?.().firstDay ?? 7) % 7;
}

/** A calendar named @a label on @a value's day, from @a min's day to @a max's. @a onChange gets each day picked. */
export function calendar(label: string, o: { value: Date; min: Date; max: Date; onChange: (day: Date) => void }) {
  const [min, max] = [dayOf(o.min), dayOf(o.max)];
  const clamp = (d: Date) => (d < min ? min : d > max ? max : d);
  const firstDay = localFirstDay();
  let picked = clamp(dayOf(o.value));
  /** The day the keyboard is on: its month is the one shown. */
  let at = picked;

  const title = h("span", { className: "calendar-title", "aria-live": "polite" });
  const prev = h("button", { type: "button", className: "quiet-btn", "aria-label": "Previous month", text: "‹" });
  const next = h("button", { type: "button", className: "quiet-btn", "aria-label": "Next month", text: "›" });
  const body = h("tbody");
  // (2023-01-01 was a Sunday)
  const names = Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + firstDay + i));
  const grid = h(
    "table",
    { role: "grid", "aria-label": label },
    h("thead", {}, h("tr", {}, ...names.map((d) => h("th", { scope: "col", abbr: d.toLocaleDateString([], { weekday: "long" }), text: d.toLocaleDateString([], { weekday: "short" }) })))),
    body,
  );

  function draw(focus = false) {
    title.textContent = at.toLocaleDateString([], { month: "long", year: "numeric" });
    prev.disabled = new Date(at.getFullYear(), at.getMonth(), 0) < min;
    next.disabled = new Date(at.getFullYear(), at.getMonth() + 1, 1) > max;
    const today = dayOf(new Date()).getTime();
    let current: HTMLButtonElement | undefined;
    body.replaceChildren(
      ...monthWeeks(at, firstDay).map((week) =>
        h(
          "tr",
          {},
          ...week.map((d) => {
            if (!d) return h("td");
            const b = h("button", {
              type: "button",
              text: String(d.getDate()),
              "aria-label": d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" }),
              "aria-current": d.getTime() === today ? "date" : null,
              tabindex: d.getTime() === at.getTime() ? 0 : -1,
              disabled: d < min || d > max,
              onclick: () => {
                picked = at = d;
                draw(true);
                o.onChange(d);
              },
            });
            if (d.getTime() === at.getTime()) current = b;
            return h("td", { role: "gridcell", "aria-selected": String(d.getTime() === picked.getTime()) }, b);
          }),
        ),
      ),
    );
    if (focus) current?.focus();
  }

  const go = (d: Date, focus: boolean) => {
    at = clamp(d);
    draw(focus);
  };
  prev.addEventListener("click", () => go(addMonths(at, -1), false));
  next.addEventListener("click", () => go(addMonths(at, 1), false));
  grid.addEventListener("keydown", (e) => {
    const inWeek = (at.getDay() - firstDay + 7) % 7;
    const to = {
      ArrowLeft: () => dayOf(at, -1),
      ArrowRight: () => dayOf(at, 1),
      ArrowUp: () => dayOf(at, -7),
      ArrowDown: () => dayOf(at, 7),
      Home: () => dayOf(at, -inWeek),
      End: () => dayOf(at, 6 - inWeek),
      PageUp: () => addMonths(at, -1),
      PageDown: () => addMonths(at, 1),
    }[e.key];
    if (!to) return;
    e.preventDefault();
    go(to(), true);
  });
  draw();
  return {
    el: h("div", { className: "calendar", role: "group", "aria-label": label }, h("div", { className: "calendar-head" }, prev, title, next), grid),
    get value() {
      return picked;
    },
    focus: () => body.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus(),
  };
}
