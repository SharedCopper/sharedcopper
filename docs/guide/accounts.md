# Accounts and organizations

This page explains how to sign in to SharedCopper, manage organizations and roles, control repository visibility, and
create API tokens for Git and scripts.

## Signing in and creating an account

SharedCopper does not use passwords. Open `/login` (or click **Sign in** in the header) to sign in with any method
enabled on the server:

- **Sign in with a passkey**: uses your device or password manager's WebAuthn passkey.
- **Continue with GitHub**, **Continue with Google**, or **Continue with** followed by the name of a sign-in provider
  your server administrator added (any OIDC provider, such as Authentik, Keycloak, Entra ID, or Okta).

### First account and invite-only sign-up

On a fresh server with no users, the first account becomes the server administrator. It requires the one-time
`/setup/<code>` setup link (your server administrator gets this link from the server's log). Opening that link lets
you create the first account with a passkey (**Create account with a passkey**) or an enabled sign-in provider.

By default, sign-up after the first account is invite-only:

1. Ask a server admin for an invite link. Admins create links on `/settings` under **Invite people** (choosing a note,
   number of **Sign-ups** — 1, 5, or 25 — and **Valid for** duration — 1, 7, 14, or 30 days — then clicking **Create
   invite link**). The link is shown once. In the list of invites, **Change expiry** sets a new last day, up to a
   year away. On an expired invite with sign-ups left, it also makes the link work again. **Delete all…** deletes the
   used-up invites, the expired ones, both, or every invite.
2. Open the `/join/<code>` link you received.
3. Enter **Your name** and click **Create account with a passkey**, or click one of the **Continue with …** buttons.

If the server is configured for open sign-up, anyone can create an account directly on `/login`.

### Managing your profile and sign-in methods

Open `/settings` (or choose **Settings** from the account menu in the top-right header) to manage your account:

- **Profile**: change your display **Name** and click **Save** (this is the name collaborators see on cursors and in
  history). Your handle is shown underneath and links to your personal organization page (`/<handle>`).
- **Signing in**: add or remove passkeys (**Add a passkey**, **Remove**) and link or unlink enabled providers (**Link
  GitHub**, **Link Google**, **Unlink**). SharedCopper always requires at least one sign-in method, so you cannot
  remove your last passkey or linked account without adding another first.

## Organizations and personal organizations

Every repository in SharedCopper belongs to an organization and lives at `/<org>/<repo>`, or inside a folder at
`/<org>/<folder>/<repo>` (see [Folders](#folders)).

When your account is created, SharedCopper automatically creates a personal organization matching your handle (marked
with a **Personal** badge on `/<handle>`). You are the owner of your personal organization and can invite other users
to it.

### Creating a shared organization

To make an organization for a team or a company (not tied to one person), open `/settings` (or choose **New
organization** from the account menu) and scroll to **Organizations**, which lists the organizations you belong to.
Under **New organization**, enter its **Name** (for example, `Acme Engineering`) and its **Slug**, which becomes its
address (`/acme-eng`; it is filled in from the name until you type your own), then click **Create organization**. You
become its owner, and its page opens. Invite people to it as below.

Open any organization page at `/<org>` to view its **Folders**, top-level **Repositories**, **Members**
(members and server admins), **Invite someone** (owners only), **Organization settings** (owners only), and **Names**
(owners and server admins). Clicking **New repository** on an organization page opens `/new?org=<org>` with that organization preselected.

### Folders

Folders group an organization's repositories, for example one folder per customer or product line. A folder can hold
repositories and other folders (up to 10 levels deep), in shared and personal organizations alike. Its name is part of
the address of everything inside it: a repository `board` in the folder `customer` of `acme-eng` lives at
`/acme-eng/customer/board`, and its Git remote is `https://<host>/acme-eng/customer/board.git`. A folder's own page is
`/acme-eng/customer`.

- **Make a folder**: on the organization's page (or inside another folder's page), under **Folders**, enter a **Name**
  (its **URL name** is filled in from it until you type your own) and click **New folder**. Editors and owners can make
  folders.
- **Add a repository to a folder**: click **New repository** on the folder's page. It opens `/new` with the folder
  chosen.
- **Move a repository into or out of a folder**: on its settings page, under **Folder**, enter the folder's path in
  the organization (for example `customer/rev-b`), or leave it empty for the top level, and click **Move**.
- **Rename, move, or delete a folder**: on its page, owners edit **Folder settings** (**Display name**, **URL name**,
  and **Inside folder**, the path of the folder it sits in) and click **Save**. Only an empty folder can be deleted
  (**Delete this folder…**).

Renaming or moving a repository or a folder changes the addresses of everything inside it. The old web links and Git
remotes keep redirecting to the new place.

#### Folder members

A folder can have members of its own. A role given in a folder reaches every folder and repository inside it. It only
adds to what someone's role in the organization already gives them: an organization editor stays an editor
everywhere, and a viewer of the organization made an owner of `customer` is an owner there. Folder members don't need
to be members of the organization, so a folder is the way to share one customer's repositories with that customer
without showing them anything else.

Owners of the folder (or of a folder above it, or of the organization) add people by handle under **Members of this
folder**, choose **Owner**, **Editor**, or **Viewer**, and click **Add**. They can change a member's role there or
**Remove** them; a member can **Leave**. Folders someone belongs to this way are listed in `GET /api/me` under
`folders`, and the organization's page shows them the folders they can see.

### Other names (aliases)

Any organization, including a personal one, can have other names (aliases). Links using an alias (`/<alias>`,
`/<alias>/<repo>`, and Git remotes) redirect to the organization's main name, and nobody else can take the alias. For
a personal organization, an alias works as a handle too.

Under **Names** on `/<org>`, an owner types a name in **Another name** and clicks **Request name**. A server admin
clicks **Approve** or **Decline**, on **Name requests** in their account menu or on the organization's page, where they
can also add an alias directly with **Add alias**. Requesting a name doesn't reserve it: if someone else takes it
first, the request can only be declined. An organization can have up to five pending requests, and an owner can
**Withdraw** one.

**Make main** makes an alias the main name (the old main name becomes an alias, so its links keep working; for a
personal organization, your handle changes too), and **Remove** frees the name. An alias never grants access: a
private repository at an alias link is still a 404 to anyone who can't read it.

## Roles and permissions

What you can do in a repository comes from your role in its organization, in a folder it's in (see
[Folder members](#folder-members)), or in that project alone (see [Sharing one project](#sharing-one-project)),
whichever is higher:

- **Viewer**: read access. Open boards and schematics in read-only mode (edits and server jobs are disabled), browse
  history, download files, run exports, and `git fetch` or `git clone`.
- **Editor**: read and write access. Edit live boards and schematics, run DRC and autoroute, import files with
  **Update Files…**, name versions, and `git push`. An organization's editors can also upload new repositories into it
  and change its [libraries](libraries.md); a folder's editors can upload into that folder.
- **Owner**: everything an editor can do, plus managing organization members and roles, changing organization
  settings, sharing single projects and managing their invite links, editing repository settings
  (`/<org>/<repo>/-/settings`), configuring Git mirrors, moving and transferring
  repositories, deleting repositories, projects, or boards, and managing folders and their members. A folder's owner
  does these for what's inside the folder.

Server admins can read every repository on the server, and their home page lists them all under **All
repositories**. Any repository you do not have permission to read returns a
`404` page, the same as one that does not exist.

### Inviting and managing organization members

Only organization owners can invite members, change roles, or remove members:

1. Open `/<org>`.
2. Under **Invite someone**, enter the person's **Handle** (they must already have a SharedCopper account; their
   handle appears in their `/settings` under **Profile**).
3. Choose **Owner**, **Editor**, or **Viewer** under **Role**, then click **Invite**.
4. The invitee sees a notice on their home page (`/`) with **Accept** and **Decline** buttons. You can cancel a
   pending invitation with **Withdraw** before they accept.

Under **Members**, owners can change any member's role with the segmented role control or click **Remove** (or
**Leave** on their own row). An organization must always keep at least one owner: if you are the only owner, promote
someone else to **Owner** before changing your own role or leaving.

### Sharing one project

You can share a project, or a board on its own, with people outside your organization. They see that project and nothing
else of yours. Its owners do this in the editor: click **Share**.

**To add someone who has an account:**

1. Under **People on this project**, enter their **Handle**.
2. Choose **Viewer** or **Editor**, and click **Add**. The project is on their home page right away.

The **Viewer** and **Editor** buttons next to someone's name change their role at any time, and **Remove** takes their
access away.

If you own the organization, **They can open** has a second choice, **All of** your organization. With it you can choose
**Owner** too, and **Add** becomes **Invite**: it sends an invitation to the whole organization, which they accept on
their home page or in Settings.

**To invite people with a link:**

1. Under **Invite links**, choose the **Role**, when the link **Expires**, and the **Max people** who can join with it.
2. Click **Create Link**, then **Copy**. The link is shown only once. If you lose it, make another.
3. Send it. Whoever opens it sees who invited them and what they can do, signs in if needed, and clicks **Join
   project**. Someone who has that access already goes straight to the project, and doesn't count as joining.

Joining needs a SharedCopper account. On an invite-only server, someone new needs a sign-up invite from a server admin
first.

The dialog lists the project's links with how many people joined and when each expires. **Revoke** stops a link, and
**Remove** clears an expired or used-up one from the list. People who already joined keep their access until you click
**Remove** next to their name. Someone who loses access while the project is open can't change it anymore, and their page
says so.

People you share a project with can't share it further, and don't see who else is on it. They can leave: **Share**, then
**Leave** under **Your access**. An editor of a project can also place parts from the organization's
[libraries](libraries.md), but not change them.

**Copy Project Link** and the addresses under **Direct links** are for people who have access already: sending one gives
nobody access.

## Repositories and visibility

Each upload on `/` or `/new` creates a repository at `/<org>/<repo>` (or `/<org>/<folder>/<repo>` when a folder is
chosen), which opens the project or standalone board
directly. A project's board can also be opened on its own, without the schematic, at `/<org>/<repo>/-/board`. Raw Git
files are served at `/<org>/<repo>/-/raw/<branch, tag or commit>/<path>`.

Organization owners can open `/<org>/<repo>/-/settings` to edit a repository's **Display name** and **Description**,
change its **Visibility**, rename its **URL name** (**Rename**), move it into or out of a **Folder** (**Move**),
**Transfer** it to another organization where you
are an editor or owner (pick the organization, then **Transfer…** and confirm), configure a Git **Mirror** (for repositories holding a KiCad project; standalone board
repositories have no **Mirror** card and no Git access), or delete it (**Delete this repository…**). Renaming,
moving, or transferring a repository keeps old web links and Git remote URLs redirecting to the new location.

### Public versus private repositories

A repository is **Public** (readable signed out and by any signed-in user) only when all three levels allow it:

1. **The server** allows public repositories (a setting your server administrator controls).
2. **The organization** allows public repositories. On `/<org>` under **Organization settings**, an owner enables
   **Repositories may be public (readable by anyone, signed in or not)**. Turning this off immediately makes every
   public repository in that organization private to members and switches **New repositories start as** back to
   **Private**.
3. **The repository** itself is set to **Public** under **Visibility** on `/<org>/<repo>/-/settings`.

On `/<org>` under **Organization settings**, owners also set **New repositories start as** (**Private** or
**Public**, available only when the server and organization allow public repositories).

## API tokens for Git and scripts

Because SharedCopper has no passwords, Git over HTTPS and CLI scripts authenticate with API tokens (`scp_…`). Tokens
carry the same permissions as your account.

1. Open `/settings` and scroll to **API tokens**.
2. Enter a descriptive **Name** (for example, `laptop git`) so you can identify it later.
3. Choose an expiration under **Expires**: **30 days**, **90 days**, **1 year**, or **Never**.
4. Click **Create token**.
5. Copy the token right away using the **Copy** button. It is shown only once.

Use the token as your password for Git over HTTPS (with any username), or pass it in an `Authorization: Bearer
<token>` header (or the `SHAREDCOPPER_TOKEN` environment variable for SharedCopper's CLI scripts). To revoke a token,
click **Revoke** next to it on `/settings` and confirm with **Revoke token**.

A script can do with a token what your account can: for example, list your organizations with `GET /api/me`, or make
a new one:

```bash
curl -H "Authorization: Bearer $SHAREDCOPPER_TOKEN" https://app.example.com/api/me
curl -H "Authorization: Bearer $SHAREDCOPPER_TOKEN" -H "content-type: application/json" \
  -d '{"name": "Acme Engineering", "slug": "acme-eng"}' https://app.example.com/api/orgs
```

Folders work the same way. Make one, then upload a project into it (`folder` is the folder's path in the
organization):

```bash
curl -H "Authorization: Bearer $SHAREDCOPPER_TOKEN" -H "content-type: application/json" \
  -d '{"name": "Customer"}' https://app.example.com/api/orgs/acme-eng/folders
curl -H "Authorization: Bearer $SHAREDCOPPER_TOKEN" -F org=acme-eng -F folder=customer \
  -F zip=@board.zip https://app.example.com/api/projects
```

Inviting people to an organization still needs the organization's page (a signed-in session).
