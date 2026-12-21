// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, test } from "bun:test";
import { addMonths, dayOf, endOfDay, lastWholeDay, monthWeeks } from "../../src/pages/calendar";

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

describe("the calendar's days", () => {
  test("a day ends just before the next, over a daylight-saving change too", () => {
    for (const d of [new Date(2026, 11, 31, 15), new Date(2026, 2, 8, 1), new Date(2026, 10, 1, 1)]) {
      const end = endOfDay(d);
      expect(ymd(end)).toBe(ymd(d));
      expect([end.getHours(), end.getMinutes()]).toEqual([23, 59]);
      expect(ymd(dayOf(d, 1))).not.toBe(ymd(d));
    }
  });

  test("the last whole day before a limit", () => {
    expect(ymd(lastWholeDay(new Date(2027, 11, 20, 22, 0)))).toBe("2027-12-19");
    expect(ymd(lastWholeDay(endOfDay(new Date(2027, 11, 20))))).toBe("2027-12-20");
  });

  test("a month later stays in the next month when it's shorter", () => {
    expect(ymd(addMonths(new Date(2027, 0, 31), 1))).toBe("2027-02-28");
    expect(ymd(addMonths(new Date(2027, 0, 15), -1))).toBe("2026-12-15");
  });

  test("a month's weeks hold each of its days once, under its weekday", () => {
    for (const firstDay of [0, 1, 6])
      for (let m = 0; m < 14; m++) {
        const weeks = monthWeeks(new Date(2026, m, 1), firstDay);
        weeks.forEach((w) => w.forEach((d, i) => d && expect(d.getDay()).toBe((firstDay + i) % 7)));
        const days = weeks.flat().filter((d) => d !== null);
        expect(days.map((d) => d.getDate())).toEqual(Array.from({ length: new Date(2026, m + 1, 0).getDate() }, (_, i) => i + 1));
        expect(weeks.every((w) => w.some((d) => d))).toBe(true);
      }
  });
});
