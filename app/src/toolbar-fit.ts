// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The board page's toolbar fits its controls by measuring them, not by the window's width: which controls show
// (the presence pill, MCAD, Proposals, Share, a project's view switch, the crumbs) changes what fits, so fixed
// breakpoints left controls on top of each other at some widths. Each step drops more labels (every control keeps
// its accessible name) until the controls fit; the last wraps the toolbar onto a second row. style.css has the
// steps (.toolbar[data-fit]).

/** The steps, in order: the right-hand buttons' labels go, then the tools' labels, then the toolbar wraps. */
const STEPS = 3;

/** The board's name may shorten to this (CSS pixels), not further: labels go before the name does. */
const NAME_MIN = 90;

/** The right edge of @a group's visible content (its children's boxes: popovers inside them don't count). */
function contentRight(group: Element): number {
  let right = -Infinity;
  for (const c of group.children) {
    const r = c.getBoundingClientRect();
    if (r.width > 0) right = Math.max(right, r.right);
  }
  return right;
}

/** Whether @a bar's groups each end before the next one starts, the last within the bar, and the name is readable. */
function fits(bar: HTMLElement): boolean {
  const name = bar.querySelector(".board-name");
  if (name && name.clientWidth < Math.min(name.scrollWidth, NAME_MIN)) return false;
  // (The strip is a box of its own only when all else fails: style.css)
  const groups = [...bar.children].flatMap((g) => (g.classList.contains("toolbar-strip") ? [...g.children] : [g])).filter((g) => g.getBoundingClientRect().width > 0);
  const end = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
  return groups.every((g, i) => {
    const next = groups[i + 1];
    const r = next?.getBoundingClientRect();
    // (A wrapped group starts its own row: only one on the same row can be overlapped)
    const limit = r && r.top < g.getBoundingClientRect().bottom - 1 ? r.left : end;
    return contentRight(g) <= limit + 0.5;
  });
}

/** Keeps @a bar's controls from overlapping: refits when it resizes or what it shows changes. */
export function fitToolbar(bar: HTMLElement): void {
  const fit = () => {
    let step = 0;
    bar.dataset.fit = "0";
    while (step < STEPS && !fits(bar)) bar.dataset.fit = String(++step);
  };
  // (The window's event comes before the frame's layout: each step is measured, never shown)
  addEventListener("resize", fit);
  // Everything else is fitted once, as the next frame starts: still before it's drawn. At once could be inside a round of
  // some resize observer, where the bar and the page under it may not change size anymore (browsers report it as an error)
  let queued = false;
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fit();
    });
  };
  new ResizeObserver(queue).observe(bar);
  const changed = new MutationObserver(queue);
  changed.observe(bar, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
  // (The page's mode classes show and hide some of its controls: .viewer-only, a project's view switch)
  changed.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  // (A font that arrives changes the labels' widths, and nothing else says so)
  document.fonts.addEventListener("loadingdone", queue);
  fit();
}
