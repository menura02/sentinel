[Documentation](README.md) › Data model

# Data model

All data lives in one Cloudflare D1 (SQLite) database that the dashboard and the worker share. The schema is defined by the numbered files in [`migrations/`](../migrations/). Times are Unix epoch **milliseconds** in UTC; booleans are `0` or `1`.

## Sites, checks and incidents

```mermaid
erDiagram
    sites ||--o| site_state : "latest results"
    sites ||--o{ checks : "history"
    sites ||--o{ uptime_daily : "counts per day"
    sites ||--o{ incidents : "problems"
    incidents ||--o| screenshots : "picture"
    sites |o--o{ maintenance_windows : "silenced by"
    sites {
        int id PK
        text name
        text url
        int interval_min "1, 5, 15, 30, 60"
        text keyword
        int maintenance
        int active "0 = paused"
        int private_dns "1 = name resolves to a private address"
        text auth_secret "secret name only"
    }
    site_state {
        int site_id PK
        text status "UP, DOWN, UNKNOWN"
        int consecutive_failures
        int next_check_at
        int ssl_not_after
        text headers "JSON"
    }
    checks {
        int id PK
        int site_id FK
        int ts
        int ok
        int status_code
        int response_ms
        text error
    }
    incidents {
        int id PK
        int site_id FK
        text kind "down, keyword, slow"
        text severity
        text cause
        int opened_at
        int closed_at "empty while open"
    }
    maintenance_windows {
        int id PK
        int site_id FK "empty = every site"
        int starts_at
        int ends_at
        int repeat_ms "0 = once"
    }
    screenshots {
        int incident_id PK
        blob image
    }
```

## Security

```mermaid
erDiagram
    sites ||--o{ script_baseline : "script domains"
    sites ||--o{ script_files : "script contents"
    sites ||--o{ page_resources : "what the page loads"
    sites ||--o{ dns_baseline : "DNS records"
    sites ||--o{ cert_baseline : "issuers, subdomains"
    sites ||--o{ lookalikes : "similar domains"
    sites ||--o{ findings : "open problems"
    sites ||--o{ scores : "one grade a day"
    sites ||--o{ security_incidents : "history of problems"
    script_files {
        int site_id PK
        text url PK
        text approved_hash "SHA-256"
        text current_hash
        text status
    }
    page_resources {
        int site_id PK
        text kind PK "script, inline_script, iframe, style, form, embed"
        text key PK "address without changing parts"
        text status "learning, approved, pending, ignored"
        text current_hash "inline scripts only"
    }
    dns_baseline {
        int site_id PK
        text type PK
        text value PK
        text status "approved, pending"
    }
    findings {
        int id PK
        int site_id FK
        text kind
        text subject "for example /.env"
        text severity
        int resolved_at "empty while open"
    }
    security_incidents {
        int id PK
        int site_id FK
        text kind
        text subject
        text severity "critical, high, medium, low"
        int opened_at
        int closed_at "empty while open"
        int clear_since "gone, not yet long enough to close"
    }
    scores {
        int site_id PK
        text day PK
        text grade "A to F"
        int points
        text issues "JSON"
    }
```

`script_baseline` and `cert_baseline` follow the pattern of `dns_baseline`: a value, its review status, and when it was first and last seen.

## Alerts, monitors and customers

```mermaid
erDiagram
    channels ||--o{ site_channels : ""
    sites ||--o{ site_channels : "own channels"
    sites |o--o{ outbox : "waiting alerts"
    channels |o--o{ events : "deliveries"
    sites |o--o{ integrations : ""
    sites ||--o{ reports : "sent months"
    customers ||--o{ site_customers : ""
    sites ||--o{ site_customers : "visible to"
    sites ||--o| site_share : "shared fields"
    sites ||--o| public_sites : "on the public page"
    channels {
        int id PK
        text type
        text secret_name "name, never the value"
        int is_default
    }
    outbox {
        int id PK
        text dedup_key UK
        text type
        text payload "JSON"
        int attempts
        int next_attempt_at
    }
    events {
        int id PK
        text dedup_key UK
        text status "sent, failed, suppressed"
    }
    customers {
        int id PK
        text label
        text email_hash "SHA-256"
        text email_hint "masked"
    }
    heartbeats {
        int id PK
        text token_hash "SHA-256"
        int interval_min
        int grace_min
        int last_ping_at
    }
    port_monitors {
        int id PK
        text host
        int port
        int tls
    }
    settings {
        text key PK
        text value
    }
```

`heartbeats`, `port_monitors`, `public_snapshot` and `settings` stand on their own.

## Table reference

| Table | Contents | Kept |
|---|---|---|
| `sites` | what to check and how, including API check options | until deleted |
| `site_state` | latest result of every check, one row per site | with the site |
| `checks` | one row per check | 30 days, adjustable (`checks_retention_days`) |
| `uptime_daily` | checks and failures per UTC day, counted once an hour | 400 days |
| `incidents` | opened and closed problems | with the site |
| `screenshots` | picture taken when an outage began | 30 days |
| `maintenance_windows` | planned maintenance | one-off windows: 30 days after they end |
| `script_baseline` | known script and iframe domains | with the site |
| `script_files` | hash and review state of each script file | with the site; files no longer seen are dropped after 30 days |
| `page_resources` | what the homepage loads and its review state; inline scripts as a hash | with the site; items not seen for a year are dropped |
| `site_libraries` | JavaScript libraries on the homepage, with version and how sure it is | with the site; replaced on every scan |
| `library_checks` | for each library version in use, the advisories OSV lists | until no site uses the version |
| `advisories` | severity, summary and affected versions of each advisory | until no version in use needs it |
| `dns_baseline` | known DNS records | with the site |
| `cert_baseline` | known certificate issuers and subdomains | with the site |
| `lookalikes` | variants of the domain and whether they are registered | with the site |
| `findings` | security problems with first seen, last seen and resolved dates | with the site |
| `security_incidents` | every time a security problem opened and closed; unlike `findings`, a problem that returns gets a new row | with the site |
| `scores` | grade, points, issues, the result of every item and the version of the rules, per day | with the site |
| `channels` | alert channels, by secret name | until deleted |
| `site_channels` | which sites use which channels | with either side |
| `outbox` | alerts waiting to be sent | until delivered or given up |
| `events` | log of every delivery, and the guard against duplicates | not pruned |
| `integrations` | type, options and last result | until deleted |
| `reports` | which month's report was queued for which site | with the site |
| `heartbeats` | name, hashed token, interval, last ping | until deleted |
| `port_monitors` | host, port and latest result | until deleted |
| `customers` | name, hashed and masked email | until deleted |
| `site_customers` | which customer sees which site | with either side |
| `site_share` | what customers see for a site | with the site |
| `public_sites` | which sites are on the public page, with name and order | with the site |
| `public_snapshot` | one row: the summary the public page shows | replaced every five minutes |
| `settings` | [settings](configuration.md#settings-in-the-database), cached values and the last tick | until changed |

Deleting a site deletes its history (`ON DELETE CASCADE`). Its rows in `events` stay, without the link to the site.

## What is never stored

- secret values: only their names
- customer email addresses: only a SHA-256 hash and a masked hint
- heartbeat tokens: only a SHA-256 hash
- the content of exposed files, pages or scripts: only the path, the reason or a hash

## Changing the schema

1. Add the next numbered file, for example `migrations/0039_<name>.sql`. Never edit a migration that is already merged.
2. Apply it locally: `npm run db:migrate:local`.
3. A new value in a `CHECK (… IN (…))` list needs a table rebuild, because SQLite cannot alter the constraint. `0021_safe_browsing.sql` is an example.
4. Add the table to this page. A test fails if one is missing.
