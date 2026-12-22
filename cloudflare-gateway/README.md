# RIVIS Cloud Gateway

Cloudflare Pages serves the Gateway, OAuth callback and API. Cloudflare D1 stores the account directory. Google Drive stores each user's catalog and files.

## Deployment

- Use the repository root directory setting `cloudflare-gateway` in Cloudflare Pages.
- Install dependencies using `npm ci`, run `npm run build` and publish `dist`.
- Bind production D1 `rivis-multi-user` as `RIVIS_DB`. Preview uses separate empty D1 `rivis-users-staging`. Configure distinct preview OAuth and secrets.
- For a new database, run migrations 0001 through 0007 in order. For an existing 0001–0002 production database, apply 0003 and 0004 after a backup, explicit production approval and before deployment.
- Existing directories retain their users and Drive folder IDs. Migration 0003 creates a session registry and revocation triggers; users must sign in again. Historical invitation records are ignored. Migration 0004 creates expiring per-folder Cloud Gallery mutation leases; migration 0005 adds expiring encrypted Canvas session relays; migration 0006 adds the FIFO mutation queue; migration 0007 adds the canonical Drive folder registry. Gateway folder resolution falls back to deterministic oldest-folder lookup until 0007 is applied. Apply to staging before deploying; on an existing production database apply only missing migrations after backup and explicit approval.

Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RIVIS_SESSION_SECRET` (32 random bytes in Base64) and `RIVIS_ADMIN_EMAIL`. Store credentials as Cloudflare secrets. The production origin is `https://rivis-cloud.pages.dev`. Register the exact OAuth redirect URI `https://rivis-cloud.pages.dev/rivis-cloud/callback`. When setting `RIVIS_BASE_URL`, use the same origin. The Pages build always requires the D1 directory.

The bootstrap administrator can use `RIVIS_DRIVE_FOLDER_ID` to keep an existing library. Set `RIVIS_SPREADSHEET_ID` only for the administrator's legacy Sheets migration. Other accounts receive their own Drive folders. Only the configured Super Admin may promote/demote administrators.

## Account management

1. Sign in with the Gmail configured in `RIVIS_ADMIN_EMAIL`. The Gateway initializes this administrator on first login.
2. Under **Administrasi Pengguna**, enter the exact Gmail address and choose **Tambah pengguna**. The account becomes active immediately. No email is sent.
3. The user selects that Gmail in Google OAuth and grants Drive access. The Gateway checks the verified address and active status in `rivis_users`. A missing entry cannot register through OAuth.
4. **Nonaktifkan** temporarily suspends access while retaining the folder link. **Hapus pengguna** removes the directory entry and folder link. Google Drive files remain in their owner's account. Add the correct address separately after removing a typo.

## Verification

Run `npm test` at the repository root. The Pages build bundles `handlers/*.cjs` into the generated runtime and exposes `/api/*` and `/rivis-cloud/callback`. The updated Canvas must use protocol 2 MessageChannel and explicit Gateway confirmation. The RIVIS client checks Gateway readiness and Drive verification. The backend validates the account on each protected request.

The Pages root redirects to the integrated RIVIS Canvas at `/app/`. Standalone Gateway remains at `/rivis-cloud/`. The hosted app is top-level only; local storage from an external Gemini Canvas origin is not automatically transferred.
