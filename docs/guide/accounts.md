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
   invite link**). The link is shown once.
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

Every repository in SharedCopper belongs to an organization and lives at `/<org>/<repo>`.

When your account is created, SharedCopper automatically creates a personal organization matching your handle (marked
with a **Personal** badge on `/<handle>`). You are the owner of your personal organization and can invite other users
to it.

### Creating a shared organization

To make an organization for a team or a company (not tied to one person), open `/settings` (or choose **New
organization** from the account menu) and scroll to **Organizations**, which lists the organizations you belong to.
Under **New organization**, enter its **Name** (for example, `Acme Engineering`) and its **Slug**, which becomes its
address (`/acme-eng`; it is filled in from the name until you type your own), then click **Create organization**. You
become its owner, and its page opens. Invite people to it as below.

Open any organization page at `/<org>` to view its **Repositories**, **Members** (members only), **Invite someone**
form (owners only), and **Organization settings** (owners only). Clicking **New repository** on an organization page
opens `/new?org=<org>` with that organization preselected.

## Roles and permissions

What you can do in a repository comes from your role in its organization (per-repo collaborators are not implemented
yet):

- **Viewer**: read access. Open boards and schematics in read-only mode (edits and server jobs are disabled), browse
  history, download files, run exports, and `git fetch` or `git clone`.
- **Editor**: read and write access. Edit live boards and schematics, run DRC and autoroute, upload new repositories
  into the organization, import files with **Update Files…**, name versions, and `git push`.
- **Owner**: everything an editor can do, plus managing organization members and roles, changing organization
  settings, editing repository settings (`/<org>/<repo>/-/settings`), configuring Git mirrors, transferring
  repositories, and deleting repositories, projects, or boards.

Server admins can read every repository on the server. Any repository you do not have permission to read returns a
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

## Repositories and visibility

Each upload on `/` or `/new` creates a repository at `/<org>/<repo>`, which opens the project or standalone board
directly. A project's board can also be opened on its own, without the schematic, at `/<org>/<repo>/-/board`. Raw Git
files are served at `/<org>/<repo>/-/raw/<branch, tag or commit>/<path>`.

Organization owners can open `/<org>/<repo>/-/settings` to edit a repository's **Display name** and **Description**,
change its **Visibility**, rename its **URL name** (**Rename**), **Transfer** it to another organization where you
are an editor or owner (pick the organization, then **Transfer…** and confirm), configure a Git **Mirror** (for repositories holding a KiCad project; standalone board
repositories have no **Mirror** card and no Git access), or delete it (**Delete this repository…**). Renaming or
transferring a repository keeps old web links and Git remote URLs redirecting to the new location.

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

Inviting people to an organization still needs the organization's page (a signed-in session).
