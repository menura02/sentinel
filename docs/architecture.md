[Documentation](README.md) › Architecture

# Architecture

Sentinel is two small programs and one database in a single Cloudflare account: a **dashboard** people use and a **worker** that does the checking. They share their code and their data.

## Context: Sentinel and the world around it

```mermaid
flowchart TB
    admin([Admin and team])
    customer([Customers])
    jobs([Scheduled jobs])
    S[[Sentinel]]
    sites[Monitored sites,<br/>APIs and ports]
    channels[Telegram · email · Slack · Discord<br/>webhook · ntfy · Pushover]
    lookups[Public data: DNS-over-HTTPS · crt.sh<br/>OSV.dev · RDAP · WordPress.org · blocklists]
    optional[Optional: Globalping · Brevo · Google<br/>Have I Been Pwned · outside watchdog]

    admin -->|manage| S
    customer -->|view own sites| S
    jobs -->|ping| S
    S -->|check| sites
    S -->|alert| channels
    S -->|look up| lookups
    S -.-> optional
```

## Containers: what runs where

```mermaid
flowchart TB
    user([You · browser])
    cust([Customer · browser])
    jobs([Your scheduled jobs])
    visitors([Visitors])
    sites([Monitored sites])
    notify([Alert channels])

    subgraph cf [Your Cloudflare account]
        access1[Cloudflare Access<br/>team login]
        access2[Cloudflare Access<br/>customer login]
        subgraph pages [Cloudflare Pages: sentinel-panel]
            panel[Dashboard<br/>static files + /api]
            status[Status page<br/>/status + /status/api]
            hb[Heartbeat endpoint<br/>/hb/:token]
            pub[Public page<br/>/durum]
        end
        worker[Cron Worker: sentinel-worker<br/>runs every minute, no public address]
        db[(D1 database)]
    end

    user --> access1 --> panel
    cust --> access2 --> status
    jobs --> hb
    visitors --> pub
    panel --> db
    status --> db
    hb --> db
    pub -- one prepared row --> db
    panel -- service binding:<br/>send test message --> worker
    worker --> db
    worker -- checks --> sites
    worker -- alerts --> notify
```

| Part | Runs on | Responsibility | Code |
|---|---|---|---|
| **Dashboard** | Cloudflare Pages | static interface and JSON API on one origin, so no CORS | `apps/panel/public/`, `functions/api/` |
| **Status page** | Cloudflare Pages | read-only view for customers | `public/status/`, `functions/status/api/` |
| **Heartbeat endpoint** | Pages Functions | takes pings; outside Access, protected by its token | `functions/hb/` |
| **Public page** | Cloudflare Pages | availability of the sites you choose; outside Access, reads one prepared row | `public/durum/`, `functions/durum/` |
| **Cron Worker** | Cloudflare Workers | checks, alert rules, sending | `apps/worker/` |
| **Database** | Cloudflare D1 | the single source of truth | `migrations/` |
| **Core package** | both | all shared logic; Wrangler bundles it | `packages/core/` |

The dashboard and the worker do not call each other for data: they meet in the database. The one exception is the **Send test** button, because only the worker holds the alert secrets.

## Components: the core package

```mermaid
flowchart TB
    tick[apps/worker<br/>tick.js] --> checks
    tick --> jobs
    tick --> alerts
    api[apps/panel<br/>API handlers] --> auth
    api --> manage
    subgraph core [packages/core]
        checks[checks/<br/>read one response]
        security[security/<br/>look at a site from outside]
        jobs[daily jobs<br/>dns, certs, takeover, score…]
        integrations[integrations/]
        reports[reports/]
        alerts[alerts/<br/>confirmation, incidents,<br/>reminders, messages, outbox]
        notify[notify/<br/>one module per channel type]
        auth[access, roles, http<br/>login and permissions]
        manage[sites, channels, customers…<br/>validation and queries]
        db[db]
    end
    jobs --> security
    jobs --> integrations
    jobs --> reports
    alerts --> notify
    checks --> db
    manage --> db
```

Modules share two shapes, which keeps them small and easy to test:

- a check exports `check(site, env) → { ok, metrics, findings }`
- an integration exports `check(config, env) → { status, metrics, alerts }`

Checks and integrations only *report*. Storing results and deciding on alerts happens in the job or the tick that calls them.

## What happens every minute

```mermaid
sequenceDiagram
    autonumber
    participant C as Cron
    participant T as Tick
    participant S as Sites
    participant D as D1
    participant N as Channels
    C->>T: every minute
    T->>D: which sites are due? (at most 20)
    T->>S: one request each, retry once after 3 s
    opt second location is on
        T->>T: ask Globalping before confirming
    end
    T->>D: save results, open or close incidents
    T->>D: claim reminders, find late heartbeats
    T->>D: queue the alerts in the outbox
    loop jobs that still fit the budget
        T->>S: public summary, ports, screenshots, then daily jobs
        T->>D: save results, queue their alerts
    end
    T->>N: send what is in the outbox
    T->>D: record this tick
    T-->>N: ping the outside watchdog, if set
```

The order matters. Outage alerts are stored **before** any daily job runs, so a crash in a daily job cannot lose them. If a job fails, its error is recorded, the other jobs wait for the next tick, and sending continues.

## Living within the free plan

One tick may make 50 outbound requests and 50 database queries. The tick keeps count and starts a job only if it still fits.

```mermaid
pie showData
    title Outbound requests on the busiest possible tick (50)
    "20 sites, each with a retry" : 40
    "Notifications" : 8
    "Kept in reserve" : 2
```

| Limit | How Sentinel stays below it |
|---|---|
| 50 outbound requests per run | at most 20 sites per tick; every redirect is counted, and sites that no longer fit go first on the next tick; daily jobs get what is left, always leaving 5 for alerts and 2 in reserve |
| 50 D1 queries per run | every query is counted; a batch counts as one; 12 are kept for sending and recording |
| 10 ms of CPU per run | small, regular work; waiting for the network does not count |
| 5 cron triggers per account | one trigger; daily work is spread over the minutes of the day |
| 3 MiB worker size | no runtime dependencies; checked in CI |

There are 19 daily jobs. Each handles one site (or a few names) per tick, and the list starts one place later every minute, so on busy ticks every job still gets its turn:

```mermaid
flowchart LR
    m0[12:00] --> a1[redirect] --> a2[SSL] --> a3[certificates] --> a4[…]
    m1[12:01] --> b1[SSL] --> b2[certificates] --> b3[takeover] --> b4[…]
    m2[12:02] --> c1[certificates] --> c2[takeover] --> c3[script files] --> c4[…]
```

A one-minute tick is 1,440 runs a day against a free limit of 100,000. Five sites checked every 5 minutes write about 1,440 check rows a day against a limit of 100,000 writes.

## Platform constraints

| Constraint | Consequence |
|---|---|
| Workers cannot read another site's TLS certificate | SSL expiry comes from public Certificate Transparency logs ([crt.sh](https://crt.sh)); `*.pages.dev` is skipped because Cloudflare renews it |
| the place where a cron run executes cannot be chosen | checks come from one location; [second-location confirmation](monitoring.md#second-location-confirmation) is optional |
| the `send_email` binding delivers only to verified addresses | each recipient is verified in Email Routing first |
| no TCP connections to port 25, private addresses or Cloudflare's own ranges | such port monitors are refused or reported as blocked |

## Project structure

```
sentinel/
├── apps/
│   ├── panel/                  # Cloudflare Pages project
│   │   ├── public/             # dashboard: HTML, CSS, JavaScript, no build step
│   │   │   ├── status/         # customer status page
│   │   │   ├── durum/          # public status page
│   │   │   ├── i18n/           # tr.json, en.json
│   │   │   └── _headers        # the dashboard's own security headers
│   │   └── functions/
│   │       ├── api/            # dashboard API
│   │       ├── status/         # customer API and its assets
│   │       ├── durum/          # public status API and its assets (public)
│   │       └── hb/             # heartbeat endpoint (public)
│   └── worker/src/             # index.js (entry), tick.js (one tick)
├── packages/core/              # shared logic: checks, security, alerts, notify, …
├── migrations/                 # numbered D1 migrations
├── scripts/                    # setup and build check
├── test/                       # test helpers and repository rules
└── docs/                       # this documentation
```

**See also:** [data model](data-model.md), [security design](security.md), [why it was built this way](decisions/README.md).
