# RIVIS Cloud Gateway — Cloudflare Pages

This project is staged alongside Netlify without switching existing users.

## Deploy via GitHub integration

- GitHub repository: `permatane/hybrid`
- Project root directory: `cloudflare-gateway`
- Framework preset: None
- Build command: `npm run build`
- Build output directory: `dist`
- Production branch: `main`
- Compatibility date: `2026-11-20`
- Compatibility flag: `nodejs_compat` (from wrangler.toml)

The build generates Pages Functions from the current Netlify functions. All business logic stays sourced from `../netlify/functions`, and HTML/CSS/JS from `../public/rivis-cloud`. The generated browser gateway uses `/api/`, while Netlify retains `/.netlify/functions/`. These are independent deployments.

## Multi-user identity, invitations, and roles

RIVIS 1.5.0 uses Cloudflare D1 as the account registry and provisions a separate Google Drive folder for each user. Before deploying the multi-user build:

1. Create a D1 database named `rivis-accounts` in the same Cloudflare account.
2. In Cloudflare Pages > Settings > Bindings, add a D1 database binding named exactly `RIVIS_DB` and select `rivis-accounts`.
3. Apply `cloudflare-gateway/migrations/0001_multi_user.sql` to that database (Cloudflare dashboard > D1 > Console, or Wrangler).
4. Add secret/variable `RIVIS_ADMIN_EMAILS` containing the initial administrator Gmail address(es), comma-separated. These addresses are bootstrapped as administrators at first successful Google login.
5. Deploy the Cloudflare Pages project. Do not point the production Canvas gateway to this build until the D1 binding and migration are complete.

The OAuth callback now verifies the Google email using Google's userinfo endpoint. Only bootstrapped admins or invited addresses can complete login. Invitations are created by an active admin using `POST /api/admin-users` with `{"action":"invite","email":"person@gmail.com","role":"user"}`. The admin panel in `/rivis-cloud/` supports inviting Gmail addresses, listing users/invitations, revoking pending invitations, and changing user role/status. The session endpoint returns the signed-in user's profile and role. On first login, each user receives a `RIVIS CLOUD LIBRARY` folder in their own Google Drive. Cloud JSON catalog, idea documents, uploaded assets, downloads, and thumbnails are restricted to that folder. The admin's existing `RIVIS_DRIVE_FOLDER_ID` is reused only if Google confirms it is accessible to the bootstrapped admin; otherwise a new folder is created and legacy Sheets migration is not enabled for that account. Other users never read the admin's legacy spreadsheet.

The legacy Netlify deployment remains unchanged and does not provide the multi-user invitation registry. Multi-user login is supported by the Cloudflare Pages deployment with the D1 binding.

## Environment variables (Cloudflare Pages > Settings > Variables and Secrets)

Required:
- `GOOGLE_CLIENT_ID` — Google OAuth public client ID
- `GOOGLE_CLIENT_SECRET` — secret, NEVER commit
- `RIVIS_SESSION_SECRET` — 32 random bytes encoded as base64, secret, NEVER commit
- `RIVIS_ADMIN_EMAILS` — initial admin Gmail address(es), comma-separated (required for bootstrap)
- D1 binding `RIVIS_DB` — account/invitation registry (required)
- `RIVIS_DRIVE_FOLDER_ID` — optional legacy folder for the initial admin account only; new invited users receive a newly created private folder automatically
- `RIVIS_SPREADSHEET_ID` — optional legacy Sheets source used only when the initial admin reuses the configured legacy Drive folder

Set `RIVIS_BASE_URL` to the exact Cloudflare project URL, e.g. `https://rivis-cloud.pages.dev`.
Additional optional legacy storage env vars (if enabled in Netlify) should be copied from Netlify settings, not from source files.

## Google OAuth

Add the authorized redirect URI:
`https://<actual-cloudflare-project>.pages.dev/rivis-cloud/callback`

Ensure OAuth consent screen and authorized origins match your Google project. Users need to reconnect once on the new domain.

## Pre-cutover checks

1. Load `/rivis-cloud/`, verify `/api/gateway-config`.
2. Complete Google sign-in, verify `/api/session` has `connected: true`.
3. Verify JSON library list, save and load one test card.
4. Verify metadata-only update, thumbnail, 4K chunked upload, download ZIP and deletion.
5. Check errors and CPU consumption in Cloudflare logs.

**Do not switch the Canvas Gateway URL before all checks pass.**
Existing Netlify project stays intact as fallback.

## Key limitations

Cloudflare Workers Free has limited CPU per request. This compatibility adapter minimizes code divergence but requires runtime testing, especially for large JSON catalog updates and concurrent uploads. The build does not create a Cloudflare account or register Google OAuth on your behalf.
