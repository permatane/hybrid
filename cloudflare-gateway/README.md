# RIVIS Cloud Gateway

Cloudflare Pages serves the Gateway, OAuth callback and API. Cloudflare D1 stores the account directory. Google Drive stores each user's catalog and files.

## Deployment

- Use the repository root directory setting `cloudflare-gateway` in Cloudflare Pages.
- Run `npm run build` and publish `dist`.
- Bind the D1 database `rivis-multi-user` as `RIVIS_DB`.
- For a new database, run `migrations/0001_multi_user.sql`. Ensure the user table also has a nullable `last_seen_at TEXT` column for the activity display. Check with `PRAGMA table_info(rivis_users)` before adding the column.
- Existing directories retain their users and Drive folder IDs. No production database change is needed for this release. Historical invitation records are ignored.

Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RIVIS_SESSION_SECRET` (32 random bytes in Base64) and `RIVIS_ADMIN_EMAIL`. Store credentials as Cloudflare secrets. The production origin is `https://rivis-cloud.pages.dev`. Register the exact OAuth redirect URI `https://rivis-cloud.pages.dev/rivis-cloud/callback`. When setting `RIVIS_BASE_URL`, use the same origin. The Pages build always requires the D1 directory.

The bootstrap administrator can use `RIVIS_DRIVE_FOLDER_ID` to keep an existing library. Set `RIVIS_SPREADSHEET_ID` only for the administrator's legacy Sheets migration. Other accounts receive their own Drive folders.

## Account management

1. Sign in with the Gmail configured in `RIVIS_ADMIN_EMAIL`. The Gateway initializes this administrator on first login.
2. Under **Administrasi Pengguna**, enter the exact Gmail address and choose **Tambah pengguna**. The account becomes active immediately. No email is sent.
3. The user selects that Gmail in Google OAuth and grants Drive access. The Gateway checks the verified address and active status in `rivis_users`. A missing entry cannot register through OAuth.
4. **Nonaktifkan** temporarily suspends access while retaining the folder link. **Hapus pengguna** removes the directory entry and folder link. Google Drive files remain in their owner's account. Add the correct address separately after removing a typo.

## Verification

Run `npm test` at the repository root. The Pages build bundles `handlers/*.cjs` into the generated runtime and exposes `/api/*` and `/rivis-cloud/callback`. The RIVIS client checks Gateway readiness and Drive verification. The backend validates the account on each protected request.

The root public page redirects to the separate Vectorich QC deployment at `https://vectorichqc-prv.pages.dev/`.
