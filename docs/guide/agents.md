# AI agents

Connect an AI agent, such as Claude Code, to SharedCopper over the Model Context Protocol (MCP). The agent can read
your boards and schematics, run checks, and make edits that land live for everyone, or wait for an editor to accept
them.

## Connect an agent

An agent acts as you: it can read what you can read, and edit where you're an editor or owner. It connects to
SharedCopper's MCP address, `https://<host>/api/mcp`, and signs in one of two ways.

### Sign in through the browser

Most agents, including Claude Code and Claude's custom connectors, sign in by opening SharedCopper in your browser.

1. Add SharedCopper to the agent as an MCP server over HTTP, with just the address. For Claude Code:

   ```bash
   claude mcp add --transport http sharedcopper https://app.example.com/api/mcp
   ```

   In Claude (the app or claude.ai), add a custom connector with the same address.
2. When the agent connects, your browser opens SharedCopper. Sign in if you aren't already.
3. The **Connect** page names the agent and asks whether to let it act for you. Choose **Allow**, and the browser goes
   back to the agent. **Deny** tells the agent no.
4. Ask the agent something to check it's connected, such as "list my SharedCopper projects".

The agent is now listed on `/settings` under **Connected apps**, with when you allowed it. Changes it makes show its
name and yours, such as `Claude Code · Ada`. To cut it off, choose **Disconnect** next to it and confirm: it stops
working at once, until you allow it again.

### Use an API token

An agent that can send a header with its requests can use an API token instead, which suits scripts and shared
setups.

1. Make a token for the agent on `/settings` under **API tokens** (see [API tokens for Git and
   scripts](accounts.md#api-tokens-for-git-and-scripts)). Give it a name that says which agent uses it, such as
   `claude laptop`: that name is shown on every change the agent makes.
2. Add SharedCopper to the agent with the token in an `Authorization: Bearer <token>` header. For Claude Code:

   ```bash
   claude mcp add --transport http sharedcopper https://app.example.com/api/mcp \
     --header "Authorization: Bearer scp_..."
   ```

   To share the setting with a project's other developers without sharing your token, put it in the project's
   `.mcp.json` and have each person set `SHAREDCOPPER_TOKEN` to their own token:

   ```json
   {
     "mcpServers": {
       "sharedcopper": {
         "type": "http",
         "url": "https://app.example.com/api/mcp",
         "headers": { "Authorization": "Bearer ${SHAREDCOPPER_TOKEN}" }
       }
     }
   }
   ```

To cut the agent off, revoke its token.

## What an agent can do

**Read:**

- `list_projects` and `list_boards`: what your account can read, with each one's id and page.
- `board_summary`: a board's version, who has it open, its item counts, and every footprint.
- `find_items` and `get_item`: a board's items by KiCad class or reference, and one item in full.
- `schematic_summary`: a project's schematic, with every symbol and its fields.

**Check:**

- `run_drc`: KiCad's design rules check on a board. The report also shows in the board editor for everyone.
- `run_erc`: the electrical rules check on a project's schematic. The report also shows in the schematic editor.
- `render_board`: a picture of one side of the board.

**Edit** (with a token for an editor or owner):

- Boards: `place_footprints`, `move_items` (move and rotate), `flip_items`, `set_fields` (a footprint's reference,
  value, and other fields), `set_properties`, and `delete_items`.
- Schematics: `set_symbol_fields` (a symbol's reference, value, footprint, and other fields).

Each edit runs KiCad's own edit and lands as one change in the [history](history.md), by the agent's name (its
app's or its token's) and yours (for example, `claude laptop · Ada`). Everyone with the board open sees it as it
happens, and anyone with edit access can undo it from the history. An agent can try any edit with `dryRun` first to
see what would change without changing anything.

## Review an agent's edits

An agent can hold a board edit for review instead of making it live: it asks with `propose`, and it can add a `note`
saying why. Agents' edits are always held when review is turned on for them (see [Require review](#require-review)).

When a proposal is waiting, the board editor shows an **Agent proposals** button in its toolbar with the number
waiting. It opens the **Agent proposals** panel, with a card for each proposal: who made it, its note, what it changes,
and when.

- **Preview** shows the board as it would be after the change, in KiCad's diff colors, as History previews a restore
  (see [Visual diff preview and DRC](history.md#visual-diff-preview-and-drc)). **Exit preview** takes you back to the
  board.
- **Accept** applies it for everyone, as one change in the history by the agent, accepted by you (for example,
  `claude laptop · Ada (accepted by Grace)`). If someone changed one of the same items after the agent proposed it,
  SharedCopper says so and leaves the board alone; the agent can propose it again.
- **Reject…** asks why (optional). Type a reason and press **Reject**, or **Keep** to leave the proposal waiting. The
  agent reads your reason with `list_proposals`, so a reason helps it try again.

Only editors and owners can accept or reject. Everyone who can see the board sees the proposals.

## Require review

Turn on **Agents' edits wait for review** to hold every edit an agent makes for review, whatever the agent asks for.
You can turn it on for:

- **An organization**: on `/<org>`, under **Organization settings** (owners).
- **A folder**: on the folder's page, under **Folder settings** (owners).
- **A repository**: on `/<org>/<repo>/-/settings`, under **Agents** (owners of its organization or folder).
- **One agent**: on `/settings`, next to it under **Connected apps**, or next to its token under **API tokens**.

If review is on at any of these levels, it applies: a repository can't turn off what its organization or folder turned
on. Each switch says when review is already on above it. An agent can't change these settings, even with its owner's
token; only a signed-in person can.

Schematic edits can't be held for review yet: with review on, an agent can only try schematic edits with `dryRun`.
