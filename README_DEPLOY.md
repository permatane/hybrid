# RIVIS deployment (Cloudflare Pages only)

See [Cloudflare Gateway deployment](cloudflare-gateway/README.md). The former Netlify picker token endpoint is retired. Historical release instructions remain recoverable from Git history; do not redeploy them.

## Gallery deletion hotfix — Canvas 3.4.175 / Gateway 1.6.7

- Delete checks cross-card references in bounded requests, then moves verified, non-shared images to Google Drive Trash in batches. The existing catalog holds a short-lived HMAC-authenticated scan/cursor tied to its revision and the bulk job; concurrent RIVIS writes invalidate the evidence. Each successful bulk card reuses the verified scan of remaining cards. No D1 migration. The 26-Drive-request guard prevents uncontrolled subrequests; retrying partial work recognizes already-trashed assets. Direct third-party edits to Drive outside RIVIS during a deletion are not transactional.
- **Hapus Pilihan** sits next to **Batalkan Pilihan** on mobile. Double confirmation, sequential operations, off-page selection support, progress and failed-card recovery; only verified completed deletions stay removed. Original image files go to Trash; card JSON is permanently deleted after asset checks; local Library copies are unchanged.
- Replace old pinned Canvas HTML with 3.4.175, as older direct clients do not understand partial delete responses.

## Admin-panel hotfix — Canvas 3.4.174 / Gateway 1.6.6

- Keep the verified admin Gateway open until the admin selects **Kembali ke RIVIS**. Regular users still proceed automatically. The account role comes from the verified Gateway session; no permissions or schema change. Repeated verification does not dismiss a manually reopened panel.
- Update the pinned Canvas HTML to 3.4.174. No D1 migration.

## Gemini Canvas candidate — Canvas 3.4.173 / Gateway 1.6.5

- External Gemini Canvas uses a native Shadow DOM account panel (no Gateway iframe or dashboard popup). Login opens only the official Google authentication flow and explicit Canvas authorization. After approval the original Canvas checks a one-time D1 relay; Google's cross-origin opener isolation does not break the authenticated connection. Logout revokes the distinct Canvas session. No account switch button; select another Gmail on next login.
- Canvas receives only a memory-only random bearer credential. Server stores its SHA-256 hash and encrypted Google session, checks relay claim, origin, expiration, account registry and account ID on every allowed bridge endpoint. CORS permits sandbox origin `null` but never sends or accepts ambient cookies; the same-origin OAuth popup requires a separately generated finish secret. Login relay expires after 10 minutes; Canvas access expires after 12 hours or on logout/revocation. Reloading Canvas requires logging in again.
- Apply additive migration 0005 to separate staging D1 before testing. Production requires a backup and owner approval before application/merge. Keep existing production deploy and old Canvas HTML for rollback. Do not copy production secrets to staging. The exact staging redirect URI must be registered with staging Google OAuth. No default OAuth configuration changes are made.
- Run `python scripts/sync-canvas-gateway.py` after changing Gateway UI/engine; the generated hybrid module is pinned and SHA-256 verified with the other release modules. Generate a new HTML using `scripts/make-canvas-release.py` with the reviewed Git commit and matching Gateway origin. Old Gemini exports remain pinned to their old runtime.
- Run `npm test`, `npm run build`, and the optional Chromium smoke tests `tests/hosted-browser-smoke.cjs` and `tests/canvas-browser-smoke.cjs`. Mocked OAuth tests do not replace real Google authentication, Drive read/write and the live Gemini sandbox acceptance test.

## Integrated Gateway candidate — Canvas 3.4.172 / Gateway 1.6.4

- Open the hosted Canvas at `/app/` (the Pages root redirects there). The account panel is an inline same-origin Gateway frame; Google sign-in uses the same top-level tab and returns to the hosted Canvas. The only account actions are Login and Logout. Google offers account selection on the next login. Standalone `/rivis-cloud/` and legacy pinned releases retain their explicit pairing protocol.
- No OAuth redirect URI, secret, session schema, D1 migration or Drive configuration change. Same-origin frame messaging checks source, origin and fresh channel. Legacy cross-origin pairing still requires user consent. The hosted app is intentionally not embeddable cross-site; browser storage isolation prevents the old Gemini Canvas origin from sharing its local drafts/IndexedDB. Existing cloud data stays in Drive; sync or export unsaved local cards from the old Canvas before moving.
- Tailwind CSS is compiled at build time; JSZip is served locally from locked dependencies. Runtime SHA-256 hashes are generated from the deployed bytes. Hosted app and Gateway reject third-party framing; CSP blocks external scripts.
- Install dependencies with `npm ci --prefix cloudflare-gateway` before running `npm test` or `npm run build`. Optional Chromium smoke test uses Playwright installed in your test environment: `node tests/hosted-browser-smoke.cjs` (set `CHROMIUM_EXECUTABLE` to use an existing Chromium). It mocks Google redirect and API sessions; no live secrets, account records or Drive mutation.
- Stage with distinct preview OAuth secrets and D1; verify real Google login, logout/relogin, account isolation and Drive read/write before deploying to main. Retain prior production deployment for rollback.

## Gateway 1.6.3 — Google Drive JSON compatibility

- Canvas/runtime remains 3.4.171. No schema, OAuth, or binding changes.
- Retain the original media ETag and conditional PATCH when available. If the media response omits ETag, capture the same Drive v3 file version before and after reading, then verify that original version immediately before the update, under the existing per-folder D1 mutation lease.
- Missing/unverifiable versions or version changes reject the operation. The fallback serializes RIVIS writers but is not an atomic conditional update against external direct Drive edits.

## Hotfix 3.4.171 / Gateway 1.6.2
- Open Google sign-in in a separate tab when a Canvas Gateway pairing is pending; primary Gateway keeps its opener and verifies the resulting authenticated session. A fresh reconnect uses a distinct popup and channel; the pairing consent is visible above the user directory. No new OAuth, D1 migration or credentials required.
- Existing Canvas 3.4.170 is pinned to its old runtime: replace with the 3.4.171 production HTML. OAuth/session and Google Drive integration still require device testing.

## Phase One staging candidate 3.4.170 / Gateway 1.6.1
- Apply additive migration 0004 (per-folder write leases) to staging before deploying the candidate. Production must apply 0003 and 0004 only after backup and explicit approval; do not apply to production during staging.
- Drive writes require the ETag of the document originally read; duplicates or missing ETags fail closed. Retrying a failed catalog save can recover an orphaned idea document. These are not multi-file transactions; real Google Drive ETag handling needs staging acceptance.
- Library removal acknowledges IndexedDB persistence and restores cards on failed writes. Preview OAuth configuration is reported separately from D1 configuration.

## Remediation release 3.4.169 / Gateway 1.6.0
- Preview: separate database `rivis-users-staging`; production remains `rivis-multi-user`.
- Run all migrations in order on **new staging**. Production already has 0001–0002; apply only 0003 after backup and explicit owner approval BEFORE merging. Existing sessions lacking registry IDs require fresh Google OAuth. No old Library or Drive data is deleted.
- Preview needs distinct staging OAuth credentials, session secret and administrator address; register the exact preview redirect URI. Do not copy production secrets/Drive IDs into preview.
- Pair the new Canvas runtime using the Gateway's visible consent button. Old runtime is incompatible with protocol 2. Keep current production deploy available until end-to-end staging acceptance.
- Release Canvas must pin a reviewed commit and SHA-256 for AI, vector, support and META GEN. Generate a new Canvas when upgrading, not a mixed moving-branch runtime.
- Library initially quarantines unowned legacy data; explicit owner claim creates an account-scoped copy in IndexedDB. Existing unscoped records remain intact. Offline test mode is separate in memory.
- Vector ZIP is a WORKBENCH package. Edit SVG externally, use the CSV future filename (`-edt.svg`), then recheck metadata and final vector in the external workflow. Not a submission-ready package.
- No private VectorichQC source is included, and no QC verifier/route change is included.
- Tests: `npm test` and `npm run build`. Preview OAuth/Drive and real Gemini Canvas must be tested with fixture users and a separate Drive folder, not production.

## Rollback
Do not reverse/drop the additive session table or trigger migration. Restore the previous compatible Canvas and Pages deployment together if approved. Cloudflare rollback is not a Drive rollback; reconcile any files separately. Never bind preview back to production D1.
