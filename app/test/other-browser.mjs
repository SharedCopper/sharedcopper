// SPDX-License-Identifier: AGPL-3.0-or-later
// Runs a browser test written for Chromium in Firefox or in WebKit, Safari's engine:
//
//   BROWSER=firefox node --import ./app/test/other-browser.mjs app/test/<test>.mjs …
//
// `playwright.chromium` is then the other browser, without what it doesn't have: Chromium's flags and permissions, and in
// Firefox a phone's page scaling. Ctrl is Cmd in WebKit, which says it's a Mac, and the pages take it at its word.

import { createRequire } from "node:module";

const engine = process.env.BROWSER;
if (engine !== "firefox" && engine !== "webkit") throw new Error("BROWSER: firefox or webkit");
const playwright = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");
const type = playwright[engine];

const contextOptions = ({ permissions: _p, isMobile, ...o } = {}) => ({ ...o, ...(isMobile && engine === "webkit" ? { isMobile } : {}) });
const keys = (k) => (engine === "webkit" ? k.replace(/\bControl\b/g, "Meta") : k);

function page(p) {
  const { press, down, up } = p.keyboard;
  p.keyboard.press = (k, o) => press.call(p.keyboard, keys(k), o);
  p.keyboard.down = (k) => down.call(p.keyboard, keys(k));
  p.keyboard.up = (k) => up.call(p.keyboard, keys(k));
  return p;
}

function context(ctx) {
  ctx.grantPermissions = async () => undefined;
  const { newPage } = ctx;
  ctx.newPage = async () => page(await newPage.call(ctx));
  return ctx;
}

const other = {
  name: () => engine,
  async launch({ args: _args, channel: _channel, ...o } = {}) {
    const browser = await type.launch({ ...o, firefoxUserPrefs: { "dom.events.testing.asyncClipboard": true } });
    const { newContext, newPage } = browser;
    browser.newContext = async (c) => context(await newContext.call(browser, contextOptions(c)));
    browser.newPage = async (c) => page(await newPage.call(browser, contextOptions(c)));
    return browser;
  },
};
Object.defineProperty(playwright, "chromium", { value: other });
