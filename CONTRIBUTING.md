# Contributing

Thank you for helping. New to the project? Read the [overview](docs/overview.md) and the [architecture](docs/architecture.md) first.

## Set up

You need Node.js 22.13 or later. No Cloudflare account is needed to run the tests.

```sh
npm ci
npm test
npm run db:migrate:local    # local database
npm run dev:panel           # dashboard
npm run dev:worker          # worker, in a second terminal
```

Trigger a tick by hand while the worker is running:

```sh
curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"
```

Local secrets go in `apps/worker/.dev.vars` and `apps/panel/.dev.vars`. Both are git-ignored; never commit them. Without a valid Access login the local API answers `401`; that is intended.

## Making a change

```mermaid
flowchart LR
    b[Branch from main<br/>feat/… or fix/…] --> c[Code and tests] --> d[Update docs/] --> t[npm run<br/>test:coverage] --> p[Pull request] --> ci[CI passes] --> m[Merge]
```

Keep one topic per pull request, and explain what changes for the user and why.

## Rules that must hold

- **Free plan limits:** at most 50 requests and 50 queries per tick, one cron trigger. A new daily job needs an entry in `JOB_QUERIES`.
- **Secrets** live only in Wrangler secrets. No API response may contain one.
- **Exposed files:** never store their content.
- **Rendering:** `textContent`, never `innerHTML`.
- **API handlers** are wrapped in `withAccess` or `withCustomer`.
- **Texts** go in both `tr.json` and `en.json`; **colours** come from the CSS custom properties.
- **Schema changes** are new numbered migrations.
- **Tests** cover every check and alert rule, with `fetch` mocked.

## Common tasks

| I want to add… | Start at |
|---|---|
| a check on every response | `packages/core/checks/`, called in `checkSite` in `apps/worker/src/tick.js` |
| a daily check | `packages/core/security/`, a job in `packages/core/`, then `DAILY_JOBS` and `JOB_QUERIES` |
| an alert type | `packages/core/alerts/messages.js` (both languages), priority in `notify/push.js` |
| a channel type | `packages/core/notify/`, `CHANNEL_TYPES` in `channels.js`, a migration |
| an integration | [Integrations](docs/integrations.md#adding-a-new-integration) |
| an API route | `apps/panel/functions/api/`, then [the API page](docs/api.md) |

## Documentation

A change is finished when the page that describes it is right. `README.md` stays a short entrance; details belong in [`docs/`](docs/README.md). Write short sentences, prefer a diagram to a long paragraph, and record important choices as a [decision](docs/decisions/README.md).

## License

By contributing you agree that your work is released under the [AGPL-3.0](LICENSE).
