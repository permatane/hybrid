# RIVIS deployment (Cloudflare Pages only)

See [Cloudflare Gateway deployment](cloudflare-gateway/README.md). The former Netlify picker token endpoint is retired. Historical release instructions remain recoverable from Git history; do not redeploy them.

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
