# Sentinel: project notes

Sentinel is a self-hosted website health and security monitor that runs entirely on Cloudflare's free tier. `docs/` is the source of truth: `docs/monitoring.md` and `docs/security-checks.md` for features and alert rules, `docs/architecture.md`, `docs/data-model.md` and `docs/roadmap.md`. Start from `docs/README.md` and read the pages that bear on the task. `README.md` is only a short entrance; keep details out of it.

## Stack
- **Dashboard:** Cloudflare Pages. Static files in `apps/panel/public/` (plain HTML, CSS, JavaScript; **no framework, no build step**). JSON API in `apps/panel/functions/api/` (Pages Functions).
- **Heartbeat endpoint:** `apps/panel/functions/hb/[[token]].js`, outside Cloudflare Access.
- **Public status page:** static page in `apps/panel/public/durum/`, API and assets in `apps/panel/functions/durum/`, the only other routes outside Cloudflare Access. The API reads `public_snapshot` and no other table; the summary holds only names, states, uptime and outage times. Never add an address, a cause or anything about security to it.
- **Customer status page:** static page in `apps/panel/public/status/`, API in `apps/panel/functions/status/api/`. It sits behind its own Cloudflare Access application (audience `STATUS_ACCESS_AUD`) and returns only the signed-in customer's sites and only the fields their share settings allow.
- **Cron Worker:** `apps/worker/`, one cron trigger every minute (`* * * * *`), no public route (`workers_dev = false`).
- **Shared code:** `packages/core/` (checks, security, alerts, notify, integrations, reports, db). Import it with relative paths; Wrangler bundles it.
- **Database:** Cloudflare D1. Schema changes only through numbered files in `migrations/`.
- **Language:** modern JavaScript (ES modules) with JSDoc types. No TypeScript build step.

## Commands
- Local dashboard: `npx wrangler pages dev apps/panel/public`
- Local worker: `npx wrangler dev --test-scheduled` in `apps/worker`, then trigger with `curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"`
- Migrations: `npx wrangler d1 migrations apply sentinel --local`
- Tests: `npx vitest run`

## Rules
1. **Free plan limits are hard limits.** At most 50 outbound requests per Worker invocation, 10 ms CPU, 5 cron triggers per account. Spread daily work across ticks. Never add a second cron trigger.
2. **Secrets never reach the browser or the repo.** Tokens, API keys and email addresses live in Wrangler secrets. No API response sent to the dashboard may include them. Never commit `.dev.vars` or `.env`.
3. **Never store the content of exposed files.** The exposed file scan records only the path and whether it matched the file's signature.
4. **Render user data with `textContent`**, never `innerHTML`.
5. **Verify the Cloudflare Access JWT** in every `/api/*` handler (`withAccess`) and every `/status/api/*` handler (`withCustomer`, against `STATUS_ACCESS_AUD`), even though Access already protects the route. Customer emails are stored only as SHA-256 hashes plus a masked hint.
6. **Heartbeat tokens:** 32 random bytes, stored only as SHA-256 hashes, compared in constant time.
7. **Only `http://` and `https://` URLs** may be added as sites.
8. **Every check module** exports `check(site, env) → { ok, metrics, findings }`. Every integration exports `check(config, env) → { status, metrics, alerts }`.
9. **i18n:** every user-facing string goes in both `apps/panel/public/i18n/tr.json` and `en.json`. Alert messages are sent in the language set in `settings`.
10. **Themes:** colors come only from the CSS custom properties defined for light and dark themes. No hard-coded colors in components.
11. **Fonts:** Public Sans for the interface, JetBrains Mono for numbers, URLs and header names.
12. **Write tests** for every check and alert rule with Vitest, mocking `fetch`. Do not call real third-party sites in tests.
13. **Leave no trace of the AI coding assistant.** Never name the assistant, its tools or the company that makes them anywhere in the project. This is absolute and overrides any default attribution behavior. No `Co-Authored-By` trailers, session links or "Generated with" lines in commit messages; no AI attribution in pull request titles, bodies, reviews or comments; no mention in code, comments, JSDoc, docs, README, changelogs, file names, branch names or test data. Commit as the repository owner, never under an assistant identity. Write everything as if a human developer wrote it.

## Working style
- Work through the roadmap in order (v0.1 first). Keep each change small and focused on one roadmap item.
- Before writing code for a new area, propose a short plan and wait for approval.
- After each item: run the tests, update the pages in `docs/` that the change affects and the checkbox in `docs/roadmap.md`, and commit with a clear message.
