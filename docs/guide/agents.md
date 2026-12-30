# AI agents

Connect an AI agent, such as Claude Code, to SharedCopper over the Model Context Protocol (MCP). The agent can read
your boards and schematics, run DRC and ERC, and make edits. Its edits either land live for everyone or wait as
proposals for an editor to accept.

## Connect an agent

An agent acts as you: it can read what you can read, and edit where you're an editor or owner. It connects to
SharedCopper's MCP address, `https://app.sharedcopper.com/api/mcp` (on your own server, its address followed by
`/api/mcp`), and signs in one of two ways.

### Sign in through the browser

Most agents, including Claude Code and Claude's custom connectors, sign in by opening SharedCopper in your browser.

1. Add SharedCopper to the agent as an MCP server over HTTP, with just the address. For Claude Code:

   ```bash
   claude mcp add --transport http sharedcopper https://app.sharedcopper.com/api/mcp
   ```

   In Claude (the app or claude.ai), add a custom connector with the same address.
2. When the agent connects, your browser opens SharedCopper. Sign in if you aren't already.
3. The **Connect** page shows the agent's name, its website, and where the browser returns to. Check them, then choose
   **Allow** to go back to the agent connected, or **Deny** to refuse.
4. Ask the agent something to check it's connected, such as "list my SharedCopper projects".

The agent is now listed on `/settings` under **Connected apps**, with the time you allowed it. Changes it makes show
its name and yours, such as `Claude Code · Ada`. To revoke its access, choose **Disconnect** next to it and confirm:
it stops working at once, until you allow it again.

### Use an API token

An agent that can send a header with its requests can use an API token instead, which suits scripts and shared
setups.

1. Make a token for the agent on `/settings` under **API tokens** (see [API tokens for Git and
   scripts](accounts.md#api-tokens-for-git-and-scripts)). Give it a name that says which agent uses it, such as
   `claude laptop`: that name is shown on every change the agent makes.
2. Add SharedCopper to the agent with the token in an `Authorization: Bearer <token>` header. For Claude Code:

   ```bash
   claude mcp add --transport http sharedcopper https://app.sharedcopper.com/api/mcp \
     --header "Authorization: Bearer scp_..."
   ```

   To share the setting with a project's other developers without sharing your token, put it in the project's
   `.mcp.json` and have each person set `SHAREDCOPPER_TOKEN` to their own token:

   ```json
   {
     "mcpServers": {
       "sharedcopper": {
         "type": "http",
         "url": "https://app.sharedcopper.com/api/mcp",
         "headers": { "Authorization": "Bearer ${SHAREDCOPPER_TOKEN}" }
       }
     }
   }
   ```

To revoke the agent's access, revoke its token on `/settings`.

## What an agent can do

**Read:**

- `list_projects` and `list_boards`: the projects and boards your account can read, with each one's ID and link.
- `board_summary`: a board's version, who has it open, its item counts, and every footprint.
- `find_items` and `get_item`: a board's items by KiCad class or reference, and one item in full.
- `schematic_summary`: a project's schematic, with every symbol and its fields.

**Check:**

- `run_drc`: KiCad's design rules check on a board. The report also shows in the board editor for everyone.
- `run_erc`: the electrical rules check on a project's schematic. The report also shows in the schematic editor.
- `render_board`: a picture of one side of the board.

**Ask** (on a server with [the assistant](#the-assistant)):

- `ask_assistant`: SharedCopper's assistant answers questions about a board or project, such as for a design review. A
  full review can take several minutes. It uses your monthly credits, or
  [your own Claude API key](#use-your-own-api-key) if you've saved one.

**Edit** (where your account is an editor or owner):

- Boards: `place_footprints`, `move_items` (move and rotate), `flip_items`, `set_fields` (a footprint's reference,
  value, and other fields), `set_properties`, and `delete_items`.
- Schematics: `set_symbol_fields` (a symbol's reference, value, footprint, and other fields).

Each edit runs through KiCad and lands as one change in the [history](history.md), by the agent's name (its app's
or its token's) and yours (for example, `claude laptop · Ada`). Everyone with the board open sees it as it
happens, and anyone with edit access can undo it from the history. An agent can try any edit with `dryRun` first to
see what would change without changing anything.

## Review an agent's edits

You can ask an agent to propose a board edit for review instead of making it live: it passes `propose`, and can add
a `note` saying why. Agents' edits are always held when review is turned on for them (see
[Require review](#require-review)).

When a proposal is waiting, the board editor shows a **Proposals** button in its toolbar with the number
waiting. It opens the **Proposals** panel, with a card for each proposal: who made it, its note, what it changes,
and when.

- **Preview** shows the board as it would be after the change, in KiCad's diff colors, as History previews a restore
  (see [Visual diff preview, DRC, and ERC](history.md#visual-diff-preview-drc-and-erc)). **Exit preview** takes you back to the
  board.
- **Accept** applies it for everyone, as one change in the history by the agent, accepted by you (for example,
  `claude laptop · Ada (accepted by Grace)`). If someone changed one of the same items after the agent proposed it,
  SharedCopper says so and leaves the board alone; the agent can propose it again.
- **Reject…** asks why (optional). Type a reason and press **Reject**, or **Cancel** to leave the proposal waiting. The
  agent reads your reason with `list_proposals`, so a reason helps it try again.

Only editors and owners can accept or reject. Everyone who can see the board sees the proposals.

## Require review

Turn on **Agents' and plugins' edits wait for review** to hold every edit an agent makes for review, whatever the agent
asks for. What a plugin changes on a board waits too, and it can't change a schematic then.
You can turn it on for:

- **An organization**: on `/<org>`, under **Organization settings** (owners).
- **A folder**: on the folder's page, under **Folder settings** (owners).
- **A repository**: on `/<org>/<repo>/-/settings`, under **Agents** (owners of its organization or folder).
- **One agent**: on `/settings`, with **Edits from this app wait for review** under **Connected apps**, or **Edits
  using this token wait for review** under **API tokens**.

If review is on at any of these levels, it applies: a repository can't turn off what its organization or folder turned
on. A folder's and a repository's switches say when review is already on above them. An agent can't change these
settings, however it's connected; only a person signed in through the browser can.

Schematic edits can't be held for review yet: with review on, an agent can only try schematic edits with `dryRun`.

## The assistant

On a server with the assistant turned on (app.sharedcopper.com has it), signed-in users have an **Assistant** section
in the board editor's right-hand panel, where you ask Claude about the board you have open. Open it from its heading.

Claude can read the board and its project's schematic, run DRC and ERC, and look at a render of the board, using your
permissions: it has the same read and check tools as your own agents (see
[What an agent can do](#what-an-agent-can-do)). It's read-only and suggests changes for you to make. Any DRC or ERC it
runs appears in the editor's report for everyone under `Claude · <your name>`.

- Type a question and press **Ask** (or Enter; Shift+Enter starts a new line), or pick a suggested question. The
  answer appears as Claude writes it, under a list of what it checked.
- Ask a follow-up in the same box: Claude remembers the chat for a couple of hours. **New chat** starts over.
- **Stop** ends the answer. The step Claude was on still finishes, and uses credits.

Your own AI agents can ask it too, with the `ask_assistant` tool.

Claude can be wrong: check its answers against the design before you act on them.

An organization's owners can turn off the AI assistant for all of its designs. On `/<org>`, under **Organization
settings**, turn off **Allow the AI assistant on this organization's designs**. The **Assistant** section is then hidden
on the organization's boards, and Claude can't read them when someone asks about another organization's board. AI agents
that members connect through API tokens or apps keep their access, but can't ask the assistant about those designs.

### Your credits

Each person gets free credits to use every month. Every question uses some of yours, whichever organization's
board it's about: big boards, and questions that take more checking, use more. The top of the section shows how many
you've used and when they reset, and each answer shows what it used. The **Usage** card on your page
(`/<your handle>#usage`) shows your use, monthly limit, and reset time too.

You can ask while you have credits left, so your last question of the month can go a little over. Once they're used up,
you can ask again when credits reset, at 00:00 UTC on the 1st (the app shows it in your time zone). The server also has
a shared monthly limit: when it's reached, the assistant pauses for everyone until the next reset.

Credits aren't money and have no monetary value. They can't be bought, sold, transferred, or exchanged for cash, and
unused ones don't carry over to the next month. How many you get, and how many a question uses, can change. On
app.sharedcopper.com, the [credit terms](https://app.sharedcopper.com/terms#ai-credits) apply.

### Use your own API key

To go past your monthly credits, use your own Claude API key. Create one in the
[Claude Console](https://platform.claude.com/settings/keys), then add it on `/settings` under **Assistant**. SharedCopper
checks it with Anthropic before saving it.

While your key is saved, it's used for every question you or your agents ask the assistant. Anthropic bills your account
for them, your credits aren't touched, and the server's shared monthly limit doesn't apply to you. If the key stops
working, the assistant tells you instead of switching to your credits.

The key is stored encrypted and never shown again: Settings shows only its last four characters. Remove it there at any time to go back to credits.
