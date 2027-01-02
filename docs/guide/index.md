# Getting started with SharedCopper

This guide explains what SharedCopper is, walks through your first collaborative session, and links to every other
page in the user guide.

## What SharedCopper is

SharedCopper is a browser-based, real-time collaborative PCB and schematic editor. It runs KiCad's own C++ engines
(pcbnew and eeschema) compiled to WebAssembly in your browser and on the server, so `.kicad_pcb`, `.kicad_sch`, and
`.kicad_pro` files stay compatible with desktop KiCad without a local install.

Every uploaded project or standalone board lives in a repository under an organization at `/<org>/<repo>`. Everyone
with write access to that organization edits the same live document together, sees each other's cursors, selections,
and in-progress moves or routes, and keeps their own undo stack and per-user view settings.

SharedCopper is not affiliated with or endorsed by the KiCad project. Some areas, such as interactive routing and MCAD
ProSTEP IDX sync, are still in progress and noted where relevant in this guide.

## Five-minute walkthrough

Follow these steps to bring a KiCad design into SharedCopper, edit it with a teammate, and export it back to KiCad.

1. **Sign in.** Open `/login` (or click **Sign in** in the top-right corner). SharedCopper has no passwords: sign in
   with a passkey, GitHub, Google, or an OIDC provider configured on the server. If this is a new account on an
   invite-only server, open the invite link (`/join/<code>`) first; on a brand-new server with no users, open the
   setup link (your server administrator gets this link from the server's log) so your account becomes the server
   admin. See [Accounts and organizations](accounts.md).
2. **Choose an organization and start a project.** Click **New repository** on the home page (`/`), which opens
   `/new`, and choose the organization under **Organization** (the last one you used is selected; the first time,
   your personal organization). To start from scratch, choose **Empty project** under **Start from**, or
   **Template** for an outline such as an Arduino shield's. Enter a **Project name**, optionally a **Title**, and click
   **Create and open**. To upload an existing design, keep
   **Upload files** selected and drop a KiCad project folder or `.zip` archive, or click
   **Choose a folder…** or **Choose files…** to pick a project or a standalone `.kicad_pcb` (with an optional
   `.kicad_pro`). You can also drop a board file from Altium, Eagle, PADS, Allegro, or other tools to convert it. Enter
   an optional title and click **Upload and open** (or **Convert and open**). See [Projects, uploads, and
   downloads](projects.md).
3. **Open the board and schematic.** A project opens at `/<org>/<repo>` with both editors available. Use the
   **Board**, **Schematic**, **3D**, and **Split** controls in the top toolbar to view one alone or two side by side
   (Split is available on screens wider than 900 px). Use the mouse wheel to zoom, middle- or right-drag to pan, and
   press `Home` to fit the view.
4. **Invite a teammate.** Open the organization page (`/<org>`; your personal one is **Your page** in the account menu). As
   an owner, under **Invite someone**, enter your teammate's handle (shown on their `/settings` page), pick **Viewer**,
   **Editor**, or **Owner**, and click **Invite**. They accept the invitation on their home page and then open the same
   `/<org>/<repo>` URL.
5. **Edit together.** On the board, select and drag a footprint, press `R` to rotate or `F` to flip, press `X` to
   route a track, or edit values in the **Inspector**. On the schematic, draw wires with `W`, place symbols with `A`,
   or drag parts with `G`. Everyone connected sees your cursor, selection, and in-progress moves, and each person
   undoes only their own edits with `Ctrl+Z`.
6. **Check and sync.** The server checks the design while you edit. Open **DRC** from the board toolbar or **Electrical Rules
   Checker** from the schematic toolbar to review what it found.
   After changing the schematic, press `F8` on the schematic (or click **Update PCB from Schematic** in its toolbar) to
   open **Update PCB from Schematic** and apply the changes to the board in one undoable step. See [Schematic and board
   sync](sync.md).
7. **Download or clone.** Click **Export** in the board toolbar (with **KiCad 10** selected by default) to download
   the live board, or download the entire project from its **Download** menu on the home page. For projects, you can
   also clone the repository over HTTPS with `git clone https://<host>/<org>/<repo>.git` using an API token from
   `/settings`. See [Git and mirrors](git.md).

## Find any command

In any editor or the Gerber viewer, press `Ctrl+K` (`Cmd+K` on macOS) or click the magnifying glass in the toolbar, and
type what you're looking for. `Enter` starts the selected tool, opens the dialog or panel, or changes the setting. A
setting that needs a choice from you, such as **Renderer** or **Crosshair**, only lights up, so you can see where it is.

- **Any words will do.** Type them in any order, or just the start of each word; small typos are fine. What KiCad or
  another tool calls something works too: **polygon pour** finds **Draw a filled zone**, and **trace** finds **Route
  tracks**.
- **Each result says where it belongs** and shows its key if it has one, so next time you can press that.
- **In a project, it finds panels, dialogs, and settings too:** most of the **⋯** menu, every page of **Board Setup** and
  **Schematic Setup**, and the side panels. Choosing something from another view switches to the board, the schematic, or
  the 3D view first; a split view stays split.
- **Results under Other pages,** such as **Gerber viewer**, leave the editor and open in the same tab.
- **What you can't use right now is gray, with the reason,** such as **Select something first** or **View only**.
- **Before you type,** the box lists everything you can find there, with the ones you used last at the top.

## Guide contents

- [Accounts and organizations](accounts.md): signing in without passwords, organizations, member roles, public versus
  private repositories, and API tokens.
- [Projects, uploads, and downloads](projects.md): uploading KiCad projects and standalone boards, converting boards
  from other EDA tools, downloading KiCad 10.0 or nightly files, exporting a project's files with jobsets, importing
  edits with **Update Files…**, and deleting to the trash.
- [Board editor](board-editor.md): rendering, navigation, selection, routing, zones, footprints, placement tools,
  drawing and edit handles, properties, **Footprint Fields Table**, **Board Setup**, placement links, automatic and manual DRC, **Autoroute**, **Fabrication
  Outputs**, the **MCAD** panel, per-user view state, and collaborator presence.
- [Schematic editor](schematic-editor.md): navigating sheets, collaborative editing, symbols, annotation, automatic and
  manual ERC,
  **Symbol Fields Table** and BOM export, library updates, pin swaps, **Pin Planner**, attributes, **Design Variants**, **Schematic
  Setup**, **Find and Replace**, **Net Navigator**, plots, and netlists.
- [Libraries and design blocks](libraries.md): the project's own libraries, your organization's, and yours, **Manage Symbol Libraries…**
  and **Manage Footprint Libraries…**, and sharing a project that uses your own.
- [Drawing sheet editor](drawing-sheets.md): the border and title block around your boards and schematics.
- [Schematic and board sync](sync.md): cross-probing, **Update PCB from Schematic** (`F8`), **Update Schematic from
  PCB**, **Assign Footprints**, and placement links across both editors.
- [Simulator](simulator.md): running a schematic as a circuit, plotting and measuring its signals, tuning values, and
  simulation models.
- [Gerber viewer](gerber-viewer.md): looking at Gerber and drill files from any design tool, measuring, comparing two
  versions, and checking a board's files before you order it.
- [PCB Calculator](pcb-calculator.md): track and via sizes, controlled impedance, resistor dividers, spacing for a
  voltage, and other numbers a board needs.
- [Plugins](plugins.md): turning plugins on, installing them, what they can do, and plugins in a project. To make one,
  see [Writing plugins](writing-plugins.md).
- [History](history.md): browsing versions read-only, naming versions, what happened to one item, full and partial
  restore, revert, replay, visual diff comparison, DRC and ERC after history operations, and the fabrication files of
  named versions.
- [Git and mirrors](git.md): cloning, pulling, and pushing over HTTPS with API tokens, commit and tag generation,
  two-way mirrors to GitHub or other git hosts, generated README sections, and the `sharedcopper/renders` branch.
- [AI agents](agents.md): connecting Claude Code or another MCP agent through the browser or with an API token; what
  agents can read, check, and edit; reviewing their edits in **Proposals**; requiring review; and revoking
  access under **Connected apps**.
- [Phones and tablets](touch.md): moving the view, selecting, moving, and drawing with your fingers, and the panels on a
  small screen.
- [Keyboard shortcuts](shortcuts.md): complete shortcut tables for global actions, each editor, the 3D view, and the
  Gerber viewer.
- [Links to a tool](links.md): a link that opens a tool, panel, dialog, or setting in the project you used last.
- [Sending feedback](feedback.md): the **Feedback** button, screenshots with highlight and black-out boxes, pointing at
  what you mean, the details you choose to include, and the **Feedback received** page for server admins.

If you are deploying or administering a SharedCopper server, see [Running SharedCopper as a service](../deploy.md).
