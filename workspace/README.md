# Opportunity Ledger workspace

Private Cloudflare Workers / D1 / R2 review application, deployed on its own as the `opportunity-ledger-workspace` Worker at `ledger.mazzeleczzare.com`. The original read-only ingestion service in the repo root stays independent.

> **Changed 2026-12-11 (v0.2.0):** this workspace was first written for OpenAI Sites hosting, where the Sites dispatcher signed visitors in and set an `oai-authenticated-user-id` header. On plain Cloudflare anyone can send that header, so it no longer grants anything. Sign-in is now Cloudflare Access (the same `daedalus-labs` team as the desk) plus a second check inside the Worker, and the unattended refresh is the Worker's own cron trigger. The original Sites wording is kept below, struck through, for the record.

## Access (two gates, fail closed)

1. Cloudflare Access application `opportunity-ledger-workspace` on `ledger.mazzeleczzare.com`, allowing one email.
2. The Worker verifies `Cf-Access-Jwt-Assertion` on every request (RS256 signature against the team's published keys, issuer, audience, expiry, the one allowed email). Missing Access secrets: 503 for everything. Bad or absent assertion: 403. `workers_dev` and preview URLs are off so nothing sits outside Access.

There are no identity-less routes. `/api/refresh` and `/api/health` need sign-in like everything else; `/api/schedule-state` was removed.

## Run and deploy

- `node --test test/*.test.mjs`: database, normalization, policy, Access gate and reconciliation probes using SQLite and real RS256 signatures.
- `node scripts/build.mjs && node scripts/validate-artifact.mjs`: embed the interface into a standalone Worker ES module and check it loads.
- `npx wrangler d1 migrations apply opportunity-ledger-workspace --remote && npx wrangler deploy` from this folder, after setting the secrets listed in `wrangler.jsonc`.

## Unattended refresh

Cron `0 13 * * *` (13:00 UTC: 8:00 AM Eastern in winter, 9:00 AM in summer) fetches the four fixed public boards. Each run writes the schedule card's state, a one-line outcome and the time it actually ran; a configured cron alone is never shown as a run. Runs share the four-minute database lease with manual refreshes.

<details><summary>Original Sites-hosting text (2026-11-13), superseded</summary>

~~Sites owns authentication and storage provisioning.~~ ~~Publish the exact pushed source through Sites with `.openai/hosting.json`, the Worker output, and `drizzle/` migrations.~~

~~Do not deploy this Worker independently without adding an authenticated gateway: identity-less refresh, health and schedule-state routes intentionally rely on the owner-private Sites dispatch gate. Never make this Site public.~~

~~Use the owner-private Sites service credential acquired from `get_site` at execution time. POST JSON `{}` to `/api/refresh` with `OAI-Sites-Authorization: Bearer <service credential>`. A linked schedule should run daily at 08:00 America/New_York. Schedule-state is recorded only after native schedule creation succeeds.~~

</details>

## Data paths

1. Direct bounded Ashby feeds: Semgrep, AfterQuery, Theori and Socure, from the original repository registry. Complete successful feeds retain raw bytes in R2 and normalized records in D1. Only complete snapshots mark missing sightings. Missing is not closed.
2. Existing API: configure `LEDGER_BASE_URL` and secret `LEDGER_TOKEN` in Worker settings (`LEDGER_BASE_URL` as a var, `LEDGER_TOKEN` as a secret). `/opportunities?limit=100` is a candidate-only capped view under the old policy. It does not establish completeness. No closure inference from API omissions.
3. Review writes persist in D1, with optimistic version checks. Audit events record decisions and reconciliation notes. Drafts are never sent.

## Scoring and identity

Canonical HTTPS URL deduplicates exact listings after removing tracking parameters. Similar titles with distinct requisition URLs stay separate. SHA-256 IDs derive from canonical URLs. Normalized hashes use fixed-key JSON (`workspace-normalizer-v1`), distinct from the original Ledger's RFC 8785 contract. Raw hashes cover the whole feed. JSON pointers locate individual postings.

Title-based tracks: AI security, LLM red teaming, interpretability, model behavior, product security, product engineering. Scores: domain 55 or engineering 40; preferred city or explicit US remote 20; publication recency 15/8/0; sighting within 48h 10. Scores never establish work authorization, salary, seniority or qualification. Location matching is a review aid, not an eligibility predicate.

## Setup limits at authoring

Original service URL, bearer secret, account-side D1/R2 provisioning, and original cron execution were not verified. The workspace D1 database and R2 bucket are separate from the original service. Confirm actual publication and database/readback before reporting them ready. Four boards are not comprehensive frontier-lab coverage. No automatic application submission, email, or LinkedIn messaging exists.

## Source evidence

Inspected 2026-11-13: https://github.com/mazze93/opportunity-ledger/blob/main/README.md ; `src/index.ts`, `src/queries.ts`, `config/targets.json`, `wrangler.jsonc`. The tracked Wrangler file still contains a placeholder D1 ID; that is not proof the production service is absent or deployed.
