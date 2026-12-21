[Documentation](README.md) › Testing

# Testing

```mermaid
flowchart TB
    c[Contract tests<br/>every API route: login, roles, no secrets in responses] --> i[Integration tests<br/>whole ticks and handlers on a real SQLite database] --> u[Unit tests<br/>every check, rule, message and validator]
```

Tests run in plain Node with [Vitest](https://vitest.dev) and take seconds. They sit next to the code as `*.test.js`.

```sh
npm test                                         # everything
npx vitest run packages/core/dns.test.js         # one file
npm run test:coverage                            # with coverage, as in CI
```

## How it works without Cloudflare

| Real thing | In tests |
|---|---|
| D1 database | `test/d1.js`: the real migrations on Node's built-in SQLite |
| Network | `vi.stubGlobal('fetch', …)`; tests never call real sites |
| Access login | `test/jwt.js`: signs real JWTs with a throwaway key |
| `HTMLRewriter`, TCP sockets | `test/htmlrewriter.js`, `test/sockets.js` |
| Time | passed in as an argument |

## What must be tested

- Every check and every alert rule: the good case, the bad case, and an unreachable or broken answer.
- Every new API route is covered by the contract tests automatically, because they read the route files.
- `test/repo-rules.test.js` guards project rules: one cron trigger, numbered migrations, no `innerHTML`.
- `test/docs.test.js` guards this documentation: links and images must exist, and every API route and table must be described.

## Checks on every pull request

```mermaid
flowchart LR
    push([Push or<br/>pull request]) --> t[test<br/>Node 22 and 24]
    push --> b[build]
    push --> m[migrations]
    push --> r[rules]
    t --> ok{{All pass?}}
    b --> ok
    m --> ok
    r --> ok
    ok -- started by hand, or<br/>automatic deploy is on --> d[deploy]
```

| Check | Run it locally | What it does |
|---|---|---|
| test | `npm run test:coverage` | all tests; fails below 95 % statements, 90 % branches, 93 % functions or 97 % lines |
| build | `npm run build:check` | bundles both programs; fails if the worker exceeds 3 MiB compressed |
| migrations | `npm run db:migrate:local` | applies every migration to a real local D1 |
| rules | | no secret files, one cron trigger, every script and JSON file parses |

None of them needs Cloudflare credentials.
