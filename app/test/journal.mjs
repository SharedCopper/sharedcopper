// The ops in a journal file (a JSON line each) that the server may be writing to right now: what comes after the last
// line break is half a line, so it isn't read yet.
import { readFile } from "node:fs/promises";

export async function journalEntries(file) {
  const text = await readFile(file, "utf8").catch((e) => {
    if (e.code === "ENOENT") return ""; // nothing was changed yet
    throw e;
  });
  return text.slice(0, text.lastIndexOf("\n") + 1).split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
