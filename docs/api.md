[Documentation](README.md) › REST API

# REST API

The dashboard, the customer status page and your own scripts use the same style of JSON API. There are four groups of routes:

| Routes | Who | Protected by |
|---|---|---|
| `/api/*` | you, your team, your scripts | Cloudflare Access + JWT check (`ACCESS_AUD`) + role |
| `/status/api/*` | your customers | a separate Access application + JWT check (`STATUS_ACCESS_AUD`) |
| `/durum/api/status` | everyone | nothing: it returns only the [public summary](monitoring.md#public-status-page) |
| `/hb/<token>` | your scheduled jobs | the secret token in the address |

```mermaid
sequenceDiagram
    participant C as Browser or script
    participant A as Cloudflare Access
    participant H as API handler
    participant D as D1
    C->>A: request
    A->>A: login or service token
    A->>H: request + signed JWT
    H->>H: check signature, audience, issuer, expiry
    alt JWT missing or invalid
        H-->>C: 401 unauthorized
    else viewer tries to change something
        H-->>C: 403 read_only
    else allowed
        H->>D: query
        H-->>C: 200 JSON
    end
```

## Calling it from a script

Create a **service token** in **Zero Trust → Access → Service credentials**, add a policy with the **Service Auth** action for that token to the dashboard's Access application, and send its two headers:

```sh
curl https://sentinel-panel.pages.dev/api/sites \
  -H "CF-Access-Client-Id: $CLIENT_ID" -H "CF-Access-Client-Secret: $CLIENT_SECRET"
```

When `PANEL_ADMINS` is set, a service token is read-only unless its Client ID (`<id>.access`) is in the list.

## Conventions

- Bodies are JSON in both directions. Times are Unix epoch **milliseconds** (UTC).
- Responses never contain secrets; channels and integrations name the secret, not its value. They are never cached, with two exceptions: the browser may keep a failure screenshot privately for a day, and the public status for a minute.

| Status | Body | Meaning |
|---|---|---|
| `400` | `{ "error": "bad_request" }` | malformed id, body or parameter |
| `401` | `{ "error": "unauthorized" }` | no valid Access token |
| `403` | `{ "error": "read_only" }` | a viewer tried to change something |
| `403` | `{ "error": "no_access" }` | status page: this email is not a customer |
| `404` | `{ "error": "not_found" }` | no such record |
| `422` | `{ "error": "validation", "fields": { "url": "invalid_url" } }` | one error code per field |
| `500` | `{ "error": "internal_error" }` | unexpected failure, without details |

## Sites

| Method and path | Purpose |
|---|---|
| `GET /api/sites` | every site with its latest state, grade and open findings |
| `POST /api/sites` | add a site → `201` |
| `PUT /api/sites/:id` | change any of its fields (partial update) |
| `DELETE /api/sites/:id` | remove it with its history |
| `GET /api/sites/:id/detail?tz=<offset>` | response times, uptime and incidents; `tz` is `getTimezoneOffset()` |
| `GET /api/sites/:id/export?type=uptime\|incidents&days=30` | CSV download, 1 to 30 days |
| `PUT /api/sites/:id/maintenance` | `{ "enabled": true }` |
| `GET`, `PUT /api/sites/:id/share` | what customers see: `uptime`, `response`, `incidents`, `ssl`, `domain`, `grade`, `findings`, `report` |
| `GET`, `PUT /api/sites/:id/public` | the [public page](monitoring.md#public-status-page): `{ "enabled": true, "label"?: "Shop", "position"?: 0–999 }`; at most 20 sites |
| `GET /api/sites/:id/series?type=response&days=7\|30\|90` | response times over a longer period, in points of 1, 4 or 12 hours |
| `GET /api/sites/:id/series?type=uptime&days=90\|365` | uptime from the daily counts, one bar per day or per week |
| `GET /api/sites/:id/grades` | the daily grades of the last 90 days |

Fields of a site:

| Field | Type | Notes |
|---|---|---|
| `name` | text | required, up to 200 characters |
| `url` | text | required, `http://` or `https://`, no credentials in it |
| `interval_min` | number | `1`, `5` (default), `15`, `30` or `60` |
| `keyword`, `error_keyword` | text or null | must appear / must not appear |
| `active`, `maintenance` | boolean | pause and maintenance mode |
| `check_exposed`, `check_spam` | boolean | the [exposed file scan](security-checks.md#exposed-file-scan) and the [SEO spam check](security-checks.md#seo-spam-and-cloaking-detection); both on by default |
| `channel_ids` | numbers | up to 20; empty means the default channels |
| `http_method`, `request_headers`, `request_body`, `auth_secret`, `expected_status`, `json_assertions` | | see [API checks](monitoring.md#api-checks); headers and assertions are text, one per line |

```sh
curl -X POST https://sentinel-panel.pages.dev/api/sites \
  -H "CF-Access-Client-Id: $CLIENT_ID" -H "CF-Access-Client-Secret: $CLIENT_SECRET" \
  -H "Content-Type: application/json" \
  -d '{ "name": "Shop", "url": "https://shop.example", "interval_min": 5, "keyword": "Add to cart" }'
```

## Reviewing security changes

| Method and path | `POST` body |
|---|---|
| `GET`, `POST /api/sites/:id/scripts` | `{ "domain": "cdn.example.com", "action": "approve" \| "remove" }` |
| `GET /api/sites/:id/libraries` | JavaScript libraries on the homepage, how sure their version is, and their known vulnerabilities |
| `GET`, `POST /api/sites/:id/script-files` | `{ "url": "https://…/app.js", "action": "approve" \| "ignore" \| "watch" }` |
| `GET`, `POST /api/sites/:id/resources` | `{ "action": "approve" \| "ignore" \| "watch", "items": [{ "kind": "script", "key": "shop.example/app.js" }] }`, up to 300 items as listed by `GET`; `ignore` and `watch` are for inline scripts |
| `GET`, `POST /api/sites/:id/dns` | `{ "type": "A", "value": "192.0.2.1", "action": "approve" \| "remove" }` |
| `GET`, `POST /api/sites/:id/certs` | `{ "kind": "issuer" \| "subdomain", "value": "…", "action": "approve" \| "remove" }`; subdomains can only be removed |

## Heartbeats, ports and maintenance

| Method and path | Body |
|---|---|
| `GET`, `POST /api/heartbeats` | `{ "name", "interval_min": 1–43200, "grace_min": 0–1440 }`; the answer carries the token **once** |
| `DELETE /api/heartbeats/:id` | |
| `GET`, `POST /api/ports` | `{ "name", "host", "port", "tls"?, "interval_min"? }` |
| `PATCH`, `DELETE /api/ports/:id` | `PATCH { "active": false }` pauses |
| `GET`, `POST /api/maintenance-windows` | `{ "site_id": 1 \| null, "starts_at", "ends_at", "repeat"?: "none" \| "daily" \| "weekly", "note"? }`; `null` means every site |
| `DELETE /api/maintenance-windows/:id` | |

## Channels, integrations and customers

| Method and path | Body |
|---|---|
| `GET`, `POST /api/channels` | `{ "type", "name", "secret_name": "ALERT_…", "is_default"? }` |
| `PUT`, `DELETE /api/channels/:id` | `PUT { "is_default": true }` |
| `POST /api/channels/:id/test` | sends a test message |
| `GET`, `POST /api/integrations` | `{ "type", "site_id"?, "config": { … } }`; see [Integrations](integrations.md) |
| `DELETE /api/integrations/:id` | |
| `GET`, `POST /api/customers` | `{ "label", "email", "site_ids": [1, 2] }`, up to 20 sites; the address comes back masked |
| `PUT`, `DELETE /api/customers/:id` | `PUT { "site_ids": [1] }` |

## Everything else

| Method and path | Purpose |
|---|---|
| `GET /api/me` | the caller's role (`admin` or `viewer`) and kind (`user` or `service`) |
| `GET /api/worker` | the worker's last tick and latest job error |
| `GET /api/incidents?days=30\|90\|365` | outages and security problems with start, end and severity, the newest 200, plus the numbers for the chart; optional `site`, `severity`, `type=availability\|security`, `tz` |
| `GET /api/incidents/:id/screenshot` | the failure screenshot |
| `GET`, `PUT /api/settings/alerts` | `{ "language": "tr" \| "en", "fail_confirm_count", "recover_confirm_count", "reminder_first_min", "reminder_repeat_min", "slow_threshold_ms", "slow_confirm_count", "checks_retention_days" }`, any of them; ranges are in [Configuration](configuration.md#settings-in-the-database) |
| `GET`, `PUT /api/settings/second-location` | `{ "enabled": true }` |
| `GET`, `PUT /api/settings/spam-keywords` | `{ "keywords": "one phrase per line" }` |

## Customer status API

| Method and path | Returns |
|---|---|
| `GET /status/api/sites` | the customer's own sites, with only the shared fields |
| `GET /status/api/sites/:id?tz=<offset>` | uptime bars, response chart and incidents, when shared |
| `GET /status/api/sites/:id/report` | last month's report, when shared |

`/status/assets/*` serves the page's style, chart code, texts and fonts from a fixed list, so that they are covered by the customers' Access application.

A site that is not assigned to the customer answers `404`, the same as one that does not exist.

## Public status API

`GET /durum/api/status` needs no login:

```json
{
  "updated_at": 1782043200000,
  "stale": false,
  "from": "2026-03-24",
  "sites": [
    { "name": "Shop", "status": "UP", "uptime": 99.98, "days": [null, 100, 99.65],
      "outages": [{ "opened_at": 1781950000000, "closed_at": 1781951200000 }] }
  ]
}
```

`days` holds 90 values, one per UTC day beginning with `from`; `null` means no data. `stale` is true when the summary is older than 15 minutes, so the worker has probably stopped. `/durum/assets/*` serves the page's style, chart code, texts and fonts from a fixed list.

## Heartbeat endpoint

`GET`, `POST` or `HEAD` to `/hb/<token>` reports success; `/hb/<token>/fail` reports a failure. Answers are plain text.

| Status | Meaning |
|---|---|
| `200` | recorded |
| `404` | unknown token |
| `405` | another method |
| `413` | the request had a body; none is accepted |
| `429` | a success ping less than 10 seconds after the last one |

## Webhook payload

What Sentinel *sends* to your own webhook, and how to verify its signature, is described under [Alert channels](configuration.md#alert-channels).
