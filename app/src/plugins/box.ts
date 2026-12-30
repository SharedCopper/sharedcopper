// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The box around a plugin's code: a Worker inside a sandboxed frame (public/plugin-box.html), joined to the app by one
// port. In there it has no origin, no storage, no page, and no network. Its script's first message brings the port.
// This file starts it and ends it, and reads nothing of what goes over the port: that is host.ts.

/** The frame's page, as the server serves it: with the policy that the Worker takes over. */
const PAGE = "/plugin-box.html";

export interface Box {
  port: MessagePort;
  /** End it, whatever it's doing. */
  end(): void;
}

/** @a text as base64 of its UTF-8. */
function base64(text: string) {
  const bytes = new TextEncoder().encode(text);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Start @a script in a box of its own. @a problem: it couldn't start, or something in it threw. */
export function startBox(script: string, problem: (text: string) => void): Box {
  const { port1, port2 } = new MessageChannel();
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.hidden = true;
  frame.src = PAGE;
  let ready = false;
  const hear = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow || !frame.contentWindow) return;
    if (e.data?.ready && !ready) {
      ready = true;
      // (No origin to name: the frame has none)
      frame.contentWindow.postMessage(`data:text/javascript;charset=utf-8;base64,${base64(script)}`, "*", [port2]);
    } else if (typeof e.data?.problem === "string") problem(e.data.problem);
  };
  window.addEventListener("message", hear);
  document.body.append(frame);
  return {
    port: port1,
    end() {
      window.removeEventListener("message", hear);
      port1.onmessage = null;
      port1.close();
      // (Its Worker goes with it, in the middle of whatever it does)
      frame.remove();
    },
  };
}
