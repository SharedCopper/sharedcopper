// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Assistant credits as people read them (plans/ai-allowance.md): whole credits, rounded down so an allowance never
// reads as used up before it is, and "<1" for some use under one.

export const creditsNumber = (n: number) => (n > 0 && n < 1 ? "<1" : Math.floor(n).toLocaleString());

export const creditsText = (n: number) => `${creditsNumber(n)} ${n > 0 && n < 2 ? "credit" : "credits"}`;
