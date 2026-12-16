# RIVIS Cloud Gateway — Cloudflare Pages

This project reuses the maintained Netlify business logic while isolating each user's Google Drive storage.

## Multi-user deployment (required for invitation-only access)

RIVIS Multi-User uses Cloudflare D1 for the account directory and Google Drive OAuth for per-user storage. Do not enable public registration.

### 1. Create and bind D1

1. In Cloudflare Dashboard, open **Storage & databases → D1 SQL Database**.
2. Create a database named `rivis-multi-user`.
3. Open the database and run the SQL from `cloudflare-gateway/migrations/0001_multi_user.sql`.
4. Open **Workers & Pages → rivis-cloud → Settings → Bindings**.
5. Add a **D1 database** binding with variable name `RIVIS_DB` and select `rivis-multi-user`.
6. Redeploy the Pages project after saving the binding.

The D1 binding is mandatory. Without it, invitation-only login fails closed.

### 2. Configure Cloudflare Variables and Secrets

Required:
- `GOOGLE_CLIENT_ID` — OAuth Web Client ID.
- `GOOGLE_CLIENT_SECRET` — OAuth Web Client Secret (Secret).
- `RIVIS_SESSION_SECRET` — 32 random bytes encoded as Base64 (Secret).
- `RIVIS_ADMIN_EMAIL` — the one bootstrap administrator Gmail address.
- `RIVIS_MULTI_USER_ENABLED` — set to `true`.

Optional:
- `RIVIS_DRIVE_FOLDER_ID` — keep the existing RIVIS Drive folder here if it belongs to the bootstrap admin. The admin retains access to the existing Cloud Gallery data. Other users get a new personal folder in their own Drive.
- `RIVIS_SPREADSHEET_ID` — only needed if the administrator still needs the legacy Sheets-to-Drive JSON migration.

Do not place OAuth secrets or session secrets in GitHub source files.

### 3. Google OAuth configuration

Add the exact Cloudflare Pages origin to Authorized JavaScript Origins and this Redirect URI to Authorized Redirect URIs:

`https://<your-cloudflare-project>.pages.dev/rivis-cloud/callback`

OAuth scopes now include OpenID/email/profile plus `drive.file`. The email is read from Google's verified user-info endpoint. Only the configured bootstrap admin or an email already invited by that admin can complete login.

### 4. Admin and user workflow

1. Set `RIVIS_ADMIN_EMAIL` to the administrator Gmail.
2. Open the Gateway and sign in using that Gmail. On first sign-in, the admin account is bootstrapped in D1.
3. The administrator opens **Administrasi Pengguna**, enters a Gmail address, and selects **Undang pengguna**.
4. The invited user signs in with exactly that Gmail address.
5. RIVIS creates a folder named **RIVIS Cloud Library** in that user's own Google Drive and stores the folder ID in D1.
6. Cloud Gallery catalog JSON, idea JSON, images, references, thumbnails and downloads are scoped to that user's folder.
7. Admin can promote an active user or revoke access. Disabled/revoked accounts are rejected by the Gateway on every request.

### 5. RIVIS application access gate\n\nWhen multi-user mode is enabled, the GitHub support runtime checks the public Gateway configuration and places an access screen over the RIVIS UI. A user must sign in through the invited Gmail and verify their personal Drive before the screen unlocks. The screen is rechecked after a page refresh. The Canvas UI gate is a client-side access barrier, not a cryptographic protection for source code or a substitute for hosting the app behind an identity-aware proxy. The Gateway and Cloud Gallery endpoints enforce invitation and account status on the server.\n\n### 6. Storage isolation and compatibility

- The bootstrap admin can retain the existing configured Drive folder; invited users never use that folder.
- Each user has a separate D1 account record and Drive folder ID.
- Catalog cache keys are partitioned by personal Drive folder.
- Download and thumbnail endpoints verify that a file belongs to the current user's Drive folder.
- Existing Netlify deployment remains on its legacy single-user configuration unless multi-user mode is explicitly enabled there. The supported multi-user deployment target is Cloudflare Pages with D1 bound as `RIVIS_DB`.
- Existing RIVIS image generation, prompts, metadata, local Library, and Canvas bridge are unchanged.

### 7. Build and validation

- Project root: `cloudflare-gateway`
- Build command: `npm run build`
- Output directory: `dist`
- The build generates API routes from `netlify/functions`, including `admin-users`.

Before switching the Canvas Gateway URL, test admin login, invitation acceptance, uninvited Gmail rejection, user A/B folder separation, save/load, upload/download, thumbnail, archive/delete, and revocation. Do not cut over until all checks pass.
