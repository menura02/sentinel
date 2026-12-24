[Documentation](README.md) › Monitoring and alerts

# Monitoring and alerts

What Sentinel checks for availability, when it alerts, and how it avoids false alarms. The daily security checks have [their own page](security-checks.md).

```mermaid
flowchart LR
    subgraph often [At the interval you choose]
        up[Uptime and<br/>response time]
        kw[Keyword]
        api[API assertions]
        hd[Security headers<br/>cookies · versions]
        sc[Script domains]
        port[TCP ports]
    end
    subgraph daily [Once a day]
        ssl[SSL expiry]
        links[Broken links]
        redir[HTTPS redirect]
        sec[Security checks]
        int[Integrations]
    end
    subgraph pushed [Reported by your jobs]
        hb[Heartbeats]
    end
    often --> rules{Alert rules}
    daily --> rules
    pushed --> rules
    rules --> outbox[(Outbox)] --> channels[Your channels]
```

Uptime, keyword, API, header, cookie, version and script domain checks all read **one response**, so a site costs one request per check (two when the first one fails), plus one for each redirect. At most five redirects are followed. When the redirects of many sites do not fit into one tick, the remaining sites are checked first on the next one.

## Site states

```mermaid
stateDiagram-v2
    [*] --> UNKNOWN: site added
    UNKNOWN --> UP: first success
    UNKNOWN --> DOWN: 2 failures in a row
    UP --> DOWN: 2 failures in a row
    DOWN --> UP: 2 successes in a row
```

`PAUSED` (not checked) and `MAINTENANCE` (checked, alerts held back) are laid over the state above when it is shown, so switching them on or off takes effect at once.

## Alert rules

| Rule | Triggers when |
|---|---|
| **Down** | 2 consecutive checks fail, each after an immediate retry |
| **Recovered** | 2 consecutive checks succeed; the alert includes total downtime |
| **Still down** | the site is still down 30 minutes after the first alert, then every 2 hours (configurable) |
| **Slow response** | 3 successful checks in a row take longer than 1500 ms (both configurable; see [Slow responses](#slow-responses)) |
| **Keyword** | the expected word is missing, or an error word appears |
| **API check failed** | counts as **Down**: the status is not one of the expected codes, the response is not JSON, or a JSON assertion does not hold |
| **Header lost** | a security header present in the previous check is missing |
| **New script domain** | the page loads a script from a domain not in its approved list |
| **New on the page** | the daily scan finds a new script or inline script, a changed inline script, or an iframe, stylesheet, form target or embed from an unknown domain |
| **Script content changed** | a script file that was unchanged for 7 daily scans now has different content |
| **Weak cookie** | a cookie is missing `Secure`, `HttpOnly` or `SameSite` |
| **No HTTPS redirect** | `http://` does not redirect to `https://` (checked daily) |
| **SSL expiring** | the certificate expires in 14 days or less (one alert), and again at 3 days or less |
| **Heartbeat late** | a ping has not arrived within its interval plus grace period |
| **Port down** | a TCP port monitor fails 2 consecutive checks; a "port back" alert follows after 2 successes |
| **Flagged unsafe** | Google Safe Browsing lists the URL (only if enabled) |
| **Private address** | the site's name resolves to an address inside a private network; no request is sent to it until that is fixed |
| **DNS changed** | an A, AAAA, NS or MX record differs from the approved set |
| **Exposed file** | a sensitive file such as `/.git/HEAD` or `/.env` is publicly reachable |
| **Unexpected certificate** | a certificate is issued by a CA you have not approved, or for a subdomain not seen before |
| **Takeover risk** | a subdomain's CNAME points to a service that returns a known "unclaimed" fingerprint |
| **SEO spam** | the page served to search engines differs markedly from the one served to visitors, or contains spam links |
| **Hidden from search engines** | a `noindex` tag or header, or a `robots.txt` rule, newly blocks the homepage |
| **Outdated CMS** | the detected WordPress version is older than the latest release |
| **Vulnerable library** | a JavaScript library on the homepage has a known vulnerability, or a new one is published for it; versions that are only a guess never alert |
| **Lookalike domain** | a newly registered domain resembles yours |
| **Blocklisted** | the site's IP address or domain appears in a DNS blocklist |
| **Breach** | an address on your domain appears in a new data breach (HIBP integration) |
| **Score dropped** | a site's security grade falls by one letter or more, but not when only Sentinel's rules changed |
| **Resolved** | a problem from this list is gone; see [One alert when it starts, one when it ends](#one-alert-when-it-starts-one-when-it-ends) |

Sites in maintenance mode are still checked, but no alerts are sent for them.

### Slow responses

The response time is the time until the response headers arrive, measured from Cloudflare's network. A failed check says nothing about speed and is not counted. After as many fast checks as it took slow ones to raise the alert, one resolved message follows, so a site that hovers around the limit does not send a stream of messages.

The limit applies to every site. You can change it under **Alert and history settings** in the dashboard; 0 switches the alert off.

## One alert when it starts, one when it ends

A problem sends one alert when it is found and none while it stays. When a later check finds it gone, one **Resolved** message lists everything that check found fixed. The start, end and severity of each are kept in `security_incidents`.

- **Only a clear answer ends a problem.** A page that could not be read, or a lookup service that was down, changes nothing.
- **Problems that come and go:** security headers, cookies and script domains are read on every check, and a page can alternate between two versions (two servers, a cache). A header must be back for 30 minutes, and a cookie or script domain must stay fixed for 24 hours, before it counts as resolved. Until then it does not alert again either.
- **What you settle yourself** sends no message: approving a script domain, DNS record or certificate closes its problem silently.
- **No resolved message:** new subdomains, lookalike domains, score drops and broken links, which are news or lists rather than states with an end.

## Alert reliability

False alarms teach people to ignore alerts, so Sentinel uses three layers:

1. **Immediate retry:** a failed request is retried a few seconds later before it counts as a failure.
2. **Failure confirmation:** an incident opens only after 2 consecutive failed checks (and, if enabled, after a second location fails too; see below).
3. **Recovery confirmation:** an incident closes only after 2 consecutive successful checks, so a site that flaps up and down does not produce a stream of "down / recovered" messages.

How one outage plays out for a site checked every 5 minutes:

```mermaid
sequenceDiagram
    participant W as Worker
    participant S as Site
    participant Y as You
    W->>S: 12:00 check
    S--xW: fails
    W->>S: retry after 3 s
    S--xW: fails (failure 1)
    Note over W: no alert yet
    W->>S: 12:05 check and retry
    S--xW: fails (failure 2)
    W->>Y: Down
    Note over W: 30 minutes later, still failing
    W->>Y: Still down (then every 2 hours)
    W->>S: next checks
    S-->>W: success 1, success 2
    W->>Y: Recovered, with total downtime
```

## Second-location confirmation

**Optional, off by default.** Cloudflare's free plan does not let us choose where a cron invocation runs, so Sentinel's own checks come from a single location. The most effective defence against false alarms is to confirm an outage from somewhere else, so Sentinel can ask [Globalping](https://globalping.io), a free, open network of measurement probes. Turn it on in the dashboard's **Second-location confirmation** section.

- When a failure is about to open a down incident, two Globalping probes elsewhere in the world request the same URL with the same method. If either gets an answer that counts as up (a status below 400, or one of the site's expected statuses), the incident does not open: the failure is logged as a local problem and the next failed check asks again. If both fail, the down alert names where they were (`Also unreachable from elsewhere: Berlin, DE`). If Globalping cannot answer, the outage is confirmed as usual.
- Only `GET` and `HEAD` checks without custom headers, a body or an Authorization secret are confirmed this way, because the request is repeated by a third party. The site's address is sent to Globalping.
- Each confirmation uses up to four subrequests (one to start the measurement, up to three to read it), and at most two run per tick, only when the checks leave enough of the budget for them and the alerts. Without a token Globalping allows 250 tests an hour per IP; set the worker secret `GLOBALPING_TOKEN` (from a free Globalping account) for 500. Each confirmation uses two tests.

## How an alert is delivered

Alerts are written to the `outbox` table first and sent at the end of the tick, so a crash or a failing channel does not lose them.

```mermaid
flowchart TD
    a[Alert queued<br/>with a dedup key] --> m{Site in<br/>maintenance?}
    m -- yes --> sup[Logged as suppressed]
    m -- no --> r{Does the site have<br/>its own channels?}
    r -- yes --> own[Those channels]
    r -- no --> def[Default channels]
    own --> send[Send]
    def --> send
    send -- delivered --> log[Logged in events:<br/>never sent twice]
    send -- temporary error --> back[Retry after<br/>1, 2, 4, 8 minutes]
    back --> send
    send -- permanent error or<br/>5th failed attempt --> fail[Logged as failed]
```

- A site with its own channels uses **only** those. If all of them are disabled, its alerts go to the default channels rather than nowhere.
- Heartbeat and port alerts always go to the default channels.
- Monthly reports go to email channels only.

Setting up each channel type is described in [Configuration](configuration.md#alert-channels).

## Scheduled maintenance

A maintenance window silences a site's alerts between two times, without anyone having to switch maintenance mode on and off. A window covers one site or every site, and runs once (up to 30 days) or repeats every day or every week. While it is open the site is still checked and incidents are recorded; its alerts are held back when they are sent, exactly as in maintenance mode, and the site shows as `MAINTENANCE` in the dashboard and on the customer status page. Port monitor and heartbeat alerts are not affected.

Times are entered in the browser's time zone. A repeating window advances by a fixed 24 hours or 7 days in UTC, so in a time zone with daylight saving time its local start shifts by an hour twice a year. One-off windows are deleted 30 days after they end.

## API checks

A site can also be a JSON API or a health endpoint. Open **API check** in the site form:

| Option | What it does |
|---|---|
| Method | `GET` (default), `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` or `OPTIONS` |
| Request headers | up to 10 `Name: value` lines. `Authorization`, `Cookie`, `Host`, `User-Agent` and `CF-*` headers cannot be set here. |
| Authorization secret | the name of a worker secret starting with `CHECK_`; its value (for example `Bearer …`) is sent as the `Authorization` header. Only the name is stored. If the secret is not set, the check fails without a request. |
| Request body | sent with `POST`, `PUT`, `PATCH` and `DELETE`, as `application/json` unless a `Content-Type` header is given. It is stored in the database, so never put a secret in it. |
| Expected status | codes, ranges and classes such as `200`, `200-299,304` or `2xx`. Empty means any status below 400. |
| JSON assertions | up to 10 lines of `path operator value`, for example `status == ok`, `data.items[0].id exists` or `queue.size < 100`. Operators: `==`, `!=`, `contains` (text or array element), `exists`, `!exists`, `<`, `>` (numbers). Values are compared as text; numbers, `true`, `false` and `null` as their JSON form. |

A failed API check is a failed uptime check: it is retried once, confirmed and alerted like any outage, and its cause names the first assertion that failed (`assertion:data.status`). The other checks still read the same response, so the keyword check also works on API responses. A failing request is retried once, so a `POST` may be sent twice in one tick: point API checks only at endpoints where that is harmless.

## TCP port monitors

Some services do not speak HTTP: mail servers, databases, SSH, game servers. A port monitor opens a TCP connection to `host:port` at its own interval (1, 5, 15, 30 or 60 minutes) through the Workers [TCP socket API](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/) and closes it as soon as it is established. With **TLS** on, the TLS handshake must succeed too (TLS 1.2 or later, with a certificate from a public CA), which suits ports such as 465, 993 and 995.

- A connection that does not open within 10 seconds counts as a failure. The same confirmation counts as sites apply: an outage is confirmed after 2 consecutive failures and closed after 2 successes, each with one alert to the default channels.
- Up to 10 monitors are checked per tick, from the subrequest budget the site checks leave, and each connection is counted as one subrequest.
- Cloudflare does not allow connections to port 25, to private and loopback addresses, or to Cloudflare's own IP ranges, so a server behind Cloudflare's proxy cannot be checked by its proxied address. Sentinel refuses port 25 and private addresses when the monitor is added; a blocked connection is reported as such.
- Port monitors are managed in the dashboard's **Port monitors** section, where each can be paused or deleted.

## Heartbeat monitoring

Each heartbeat has a URL like `https://<your-dashboard>/hb/<token>`. Add a request to it at the end of your job:

```bash
curl -fsS https://<your-dashboard>/hb/<token>
curl -fsS https://<your-dashboard>/hb/<token>/fail   # report an explicit failure
```

You set the expected interval and a grace period. If no ping arrives in time, Sentinel alerts you.

```mermaid
sequenceDiagram
    participant J as Your backup job
    participant H as /hb/ endpoint
    participant D as D1
    participant W as Worker
    J->>H: GET /hb/TOKEN
    H->>D: store last ping
    H-->>J: 200 OK
    Note over J: the next night the job never runs
    W->>D: every minute: any ping overdue?
    D-->>W: yes, interval + grace has passed
    W->>W: queue "heartbeat late" alert
```

An explicit `/fail` ping alerts right away. Success pings closer together than 10 seconds get `429`. The token is shown once, when the heartbeat is created.

## Reports and exports

- **Monthly report:** at the start of each month, one email per active site covering the previous calendar month (UTC): uptime, incidents, response times and the current security status. Uptime is calculated from incidents, which are kept for good; response times come from the checks that are still stored (30 days by default).
- **CSV export:** hourly uptime and response time, and the incident list, for up to 30 days, from the site detail page.
- **Screenshot on failure** *(optional)*: when a site goes down, a JPEG of its first screen is taken through Cloudflare Browser Rendering and linked from the incident. At most one per minute and 40 a day, only for outages opened in the last 15 minutes, kept for 30 days. It needs `CF_ACCOUNT_ID` and `CF_BROWSER_TOKEN` (see [Configuration](configuration.md)).

## Incident history

**Incident history** in the dashboard lists outages, keyword problems and security problems together, with start, end, length and severity. A chart shows how many began each day (or each week, for 90 days and a year). Filters for period, site, severity and type apply to the list, the numbers and the chart alike. An incident that began earlier but was still open in the period is listed, and not counted as new.

At most the 200 newest incidents are listed; the numbers and the chart count all of them. Security problems are recorded since version 0.9.

## Public status page

`/durum` needs no login. It shows the sites you switch on in the site form, under **Public status page**, and for each one only:

- a name, which can differ from the one in the dashboard
- the current state
- uptime over 90 days, one bar per UTC day
- when each outage began and how long it lasted

It never shows an address, the reason of an outage, security findings or a grade. **No site is on the page until you switch it on**, and at most 20 can be. The page also needs its own Access application ([setup](deployment.md#3-protect-the-dashboard-with-cloudflare-access)).

```mermaid
flowchart LR
    w[Worker] -- every 5 minutes, and when<br/>an outage begins or ends --> s[(Summary:<br/>one row)]
    s --> a["/durum/api/status"] --> v([Visitors])
    f[(Findings, addresses,<br/>error causes)] -. never read by the public page .- a
```

Uptime days are counted once an hour and kept for 400 days, longer than the checks themselves. When the worker stops for more than 15 minutes, the page says that its information is old instead of claiming that all is well. Switching a site off or deleting it removes it: at once when you switch it off, on the next tick when you delete it.

## Customer status page

`/status` is a separate page for your customers. You keep seeing every site in the dashboard; a customer sees only the sites you assign to them.

- **Login:** the status page is its own Cloudflare Access application (one-time PIN by email; the free plan allows 50 users). Its audience tag differs from the dashboard's, so a customer's login never opens the dashboard or its API, and yours does not open the status API unless you add yourself as a customer.
- **Customers:** added in the dashboard with a name, an email address and the sites they can see. The address is not stored: only its SHA-256 hash, to recognise the customer after login, and a masked form (`a***@example.com`) for the dashboard.
- **What customers see:** the site's name and status (up or down) always. Everything else is chosen per site in the site form:

  | Option | Default |
  |---|---|
  | Uptime (24 hours, 7 days, 30 days) and the 30-day uptime bars | on |
  | Response time chart (last 24 hours) | on |
  | Incident history (outages of the last 30 days, without error details) | on |
  | SSL certificate expiry | on |
  | Domain expiry (needs a domain expiry integration) | on |
  | Security grade (A–F) | off |
  | Security findings, as type and severity only, never paths or subjects | off |
  | Last month's report | off |

- **Never shown:** URLs, DNS records, integrations, alert channels, heartbeats, script and certificate baselines, screenshots, other customers and sites that are not theirs.
