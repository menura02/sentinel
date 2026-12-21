# Sentinel

**Self-hosted website health and security monitor that runs entirely on Cloudflare's free tier.**

Sentinel does more than check whether your sites are up. It looks at them from the outside, the way an attacker would, and watches for the signs of a compromise: new third-party scripts, changed DNS records, exposed `.git` and `.env` files, unexpected certificates, injected SEO spam. Each site gets an A–F security grade. It alerts you on Telegram and email, and every site has its own check interval (1, 5, 15, 30 or 60 minutes). The dashboard comes in English and Turkish, with light and dark themes.

> 🇹🇷 Türkçe özet için [aşağıya](#türkçe) bakın.

---

## Features

### Availability
- **Uptime & response time** with a per-site interval: 1, 5, 15, 30 or 60 minutes
- **Keyword check:** catches error pages that still return HTTP 200
- **API checks:** any method, custom headers and body, an `Authorization` header from a secret, the status codes that count as up, and assertions on values in a JSON response
- **SSL expiry:** warns 14 days before a certificate expires
- **Broken links:** scans same-origin links on each homepage once a day
- **Heartbeat monitoring:** your own jobs (backups, cron scripts) ping Sentinel; if a ping is late, you get an alert
- **TCP port monitors:** checks that a port such as mail (587, 993), a database or SSH accepts connections, optionally over TLS, with its own interval

### Security
- **Security headers:** checks 6 common headers and alerts when one disappears
- **Script change detection:** records which domains a page loads scripts from and alerts when a **new** one appears, a common first sign of a hacked site
- **Script content changes:** alerts when a script file that had stayed the same is changed in place, even on an approved domain
- **HTTPS redirect:** checks that `http://` redirects to `https://`
- **Cookie flags:** checks `Secure`, `HttpOnly` and `SameSite` on cookies the site sets
- **Version leaks:** flags headers like `Server: Apache/2.4.41` or `X-Powered-By` that reveal software versions
- **Google Safe Browsing** *(optional, off by default)*: alerts if Google flags the site as unsafe. See [the usage note](#google-safe-browsing-usage-note).
- **DNS change monitoring:** alerts when A, AAAA, NS or MX records change, an early sign of a hijacked domain
- **Exposed file scan:** checks that files like `/.git/HEAD` and `/.env` are not publicly reachable
- **Certificate and subdomain watch:** alerts on unexpected certificates and newly seen subdomains in Certificate Transparency logs
- **Subdomain takeover check:** flags subdomains whose CNAME points to a deprovisioned service
- **SEO spam and cloaking detection:** compares what visitors and search engines see, and looks for injected spam links
- **Search visibility:** alerts when a `noindex` tag or header, or `robots.txt`, starts hiding the homepage from search engines
- **CMS version check:** flags outdated WordPress core versions
- **Lookalike domain watch:** finds registered typo and lookalike variants of your domain
- **Security score:** an A–F grade per site that sums up all security checks

See [Security monitoring](#security-monitoring) for how each check works.

### Alerts
- **Telegram, email, Slack, Discord, webhooks, and phone push through ntfy and Pushover**, with deduplication
- **Wake-up alerts:** outages are pushed at the highest priority, and Pushover can repeat them until someone acknowledges
- **Few false alarms:** immediate retry, consecutive-failure confirmation and recovery confirmation (see [Alert reliability](#alert-reliability))
- **Reminders:** "still down after 30 minutes" follow-ups, so a missed alert at night is caught by the next one
- **Per-site channels:** send a client's alerts straight to that client's Telegram group or email address
- **Maintenance mode:** silences alerts for a site while you work on it
- **Scheduled maintenance:** one-off, daily or weekly windows that silence alerts on their own, for one site or all of them
- **Test button:** send a test notification to each channel

### Reporting and integrations
- **Site detail page:** 24-hour response chart, 30-day uptime bars, p95 response time and an incident timeline
- **Screenshot on failure** *(optional)*: when a site goes down, a JPEG of its first screen is taken through Cloudflare Browser Run (Browser Rendering) and linked from the incident on the detail page. The free plan allows 10 browser minutes a day and one request every 10 seconds, so Sentinel takes at most one screenshot per minute and 40 a day, only for outages opened in the last 15 minutes, and keeps them for 30 days. Turn it on with two worker secrets: `CF_ACCOUNT_ID` and `CF_BROWSER_TOKEN` (an API token with the Browser Run edit permission).
- **CSV export:** hourly uptime and response time (checks, failures, average and maximum) and the incident list of the last 30 days, downloaded from the detail page
- **Monthly client report:** uptime, incidents and security status per site, by email
- **Customer status page:** each customer signs in at `/status` through Cloudflare Access with a one-time code sent to their email and sees only the sites assigned to them. For every site you choose what customers see (see [Customer status page](#customer-status-page)).
- **Integrations:** Google Search Console, Brevo, email DNS records (SPF, DKIM, DMARC) and domain expiry

### Dashboard
- **Team roles:** admins and read-only viewers; scripts can use the JSON API with an Access service token
- **Light and dark themes:** follows your system setting by default, with a manual toggle
- **English and Turkish**
- **Private by default:** protected by Cloudflare Access
- **No build step:** plain HTML, CSS and JavaScript

## Architecture

Sentinel has four parts. All of them live in one Cloudflare account.

```mermaid
flowchart TB
    user([You · browser])
    jobs([Your scheduled jobs])
    sites([Monitored websites])
    notify([Telegram + email])

    subgraph cf [Your Cloudflare account]
        access[Cloudflare Access<br/>email login]
        panel[Dashboard · Cloudflare Pages<br/>static UI + Pages Functions API]
        hb[Heartbeat endpoint<br/>/hb/:token]
        worker[Cron Worker<br/>ticks every minute]
        db[(D1 database)]
    end

    user --> access --> panel
    jobs --> hb --> db
    panel -- service binding<br/>“check now” --> worker
    panel --> db
    worker --> db
    worker -- HTTP checks --> sites
    worker -- alerts --> notify
```

| Part | Runs on | What it does |
|---|---|---|
| **Dashboard** | Cloudflare Pages | Static UI (`public/`) plus a JSON API (`functions/api/`) for managing sites and reading history. UI and API share one origin, so no CORS is needed. |
| **Heartbeat endpoint** | Pages Functions | The **only** public route. Receives pings from your jobs at `/hb/<token>`. |
| **Cron Worker** | Cloudflare Workers | Wakes up every minute, checks the sites that are due, evaluates alert rules and sends notifications. It has **no public URL**; the dashboard reaches it only through a service binding. |
| **D1 database** | Cloudflare D1 | Single source of truth, shared by the dashboard and the worker. |
| **Core package** | Shared code | Checks, alert rules, notifiers and integrations, imported by both the worker and the dashboard API. Wrangler bundles it on deploy. |

### What happens on each tick

The free plan allows only 5 Cron Triggers per account, so Sentinel uses a single trigger that fires every minute. On each tick the worker picks the sites whose own interval has elapsed. Daily jobs (SSL, links, redirect check, integrations, reports) are spread across ticks on the same trigger.

1. Load the active sites that are due, plus heartbeats whose deadline has passed.
2. Send one request per site. From that single response, read the status code, response time, keyword, security headers, cookie flags, version headers and the list of script domains.
3. If the request fails, **retry once after a few seconds** in the same invocation.
4. Write the result to `checks` and update `site_state`.
5. Evaluate the alert rules (below) and open or close incidents.
6. Queue the alerts, then run the daily jobs that are due and fit the request and query limits. Each job runs on its own: if one fails, its error is logged, the rest wait for the next tick, and the alerts already queued are still sent.
7. Send notifications to the site's channels and log them in `events`, so the same alert is never sent twice.

### Alert rules

| Rule | Triggers when |
|---|---|
| **Down** | 2 consecutive checks fail, each after an immediate retry |
| **Recovered** | 2 consecutive checks succeed; the alert includes total downtime |
| **Still down** | the site is still down 30 minutes after the first alert, then every 2 hours (configurable) |
| **Slow** | response time is above 1,500 ms for 3 consecutive checks |
| **Keyword** | the expected word is missing, or an error word appears |
| **API check failed** | counts as **Down**: the status is not one of the expected codes, the response is not JSON, or a JSON assertion does not hold |
| **Header lost** | a security header present in the previous check is missing |
| **New script domain** | the page loads a script from a domain not in its approved list |
| **Script content changed** | a script file that was unchanged for 7 daily scans now has different content |
| **Weak cookie** | a cookie is missing `Secure`, `HttpOnly` or `SameSite` |
| **No HTTPS redirect** | `http://` does not redirect to `https://` (checked daily) |
| **SSL expiring** | the certificate expires in 14 days or less (at most once a day) |
| **Heartbeat late** | a ping has not arrived within its interval plus grace period |
| **Port down** | a TCP port monitor fails 2 consecutive checks; a "port back" alert follows after 2 successes |
| **Flagged unsafe** | Google Safe Browsing lists the URL (only if enabled) |
| **DNS changed** | an A, AAAA, NS or MX record differs from the approved set |
| **Exposed file** | a sensitive file such as `/.git/HEAD` or `/.env` is publicly reachable |
| **Unexpected certificate** | a certificate is issued by a CA you have not approved, or for a subdomain not seen before |
| **Takeover risk** | a subdomain's CNAME points to a service that returns a known "unclaimed" fingerprint |
| **SEO spam** | the page served to search engines differs markedly from the one served to visitors, or contains spam links |
| **Hidden from search engines** | a `noindex` tag or header, or a `robots.txt` rule, newly blocks the homepage |
| **Outdated CMS** | the detected WordPress version is older than the latest release |
| **Lookalike domain** | a newly registered domain resembles yours |
| **Blocklisted** | the site's IP address or domain appears in a DNS blocklist |
| **Breach** | an address on your domain appears in a new data breach (HIBP integration) |
| **Score dropped** | a site's security grade falls by one letter or more |

Sites in maintenance mode are still checked, but no alerts are sent for them.

### Scheduled maintenance

A maintenance window silences a site's alerts between two times, without anyone having to switch maintenance mode on and off. A window covers one site or every site, and runs once (up to 30 days) or repeats every day or every week. While it is open the site is still checked and incidents are recorded; its alerts are held back when they are sent, exactly as in maintenance mode, and the site shows as `MAINTENANCE` in the dashboard and on the customer status page. Port monitor and heartbeat alerts are not affected.

Times are entered in the browser's time zone. A repeating window advances by a fixed 24 hours or 7 days in UTC, so in a time zone with daylight saving time its local start shifts by an hour twice a year. One-off windows are deleted 30 days after they end.

### Alert reliability

False alarms teach people to ignore alerts, so Sentinel uses three layers:

1. **Immediate retry:** a failed request is retried a few seconds later before it counts as a failure.
2. **Failure confirmation:** an incident opens only after 2 consecutive failed checks (and, if enabled, after a second location fails too; see below).
3. **Recovery confirmation:** an incident closes only after 2 consecutive successful checks, so a site that flaps up and down does not produce a stream of "down / recovered" messages.

### Watching the worker

A monitor that stops is worse than none, because silence looks like good news. Sentinel watches itself in two ways:

- **Dashboard warning:** every tick records its time. If the last tick is more than 5 minutes old, the dashboard shows a red banner; if a background job failed in the last 24 hours, it shows a yellow one with the error. A failing job never stops the checks or their alerts: its error is logged and the job is retried on the next tick.
- **Outside dead man's switch** *(optional)*: set the worker secret `WATCHDOG_URL` to the ping URL of an outside check, for example a free [healthchecks.io](https://healthchecks.io) check with a 1-minute period. Sentinel requests the URL at the end of every tick, and `<url>/fail` after a tick in which a job failed. If the pings stop, that service alerts you, even when Cloudflare, the worker or your alert channels are down. The ping uses one of the subrequests kept in reserve.

**Second-location confirmation** *(optional, off by default)*: Cloudflare's free plan does not let us choose where a cron invocation runs, so Sentinel's own checks come from a single location. The most effective defence against false alarms is to confirm an outage from somewhere else, so Sentinel can ask [Globalping](https://globalping.io), a free, open network of measurement probes. Turn it on in the dashboard's **Second-location confirmation** section.

- When a failure is about to open a down incident, two Globalping probes elsewhere in the world request the same URL with the same method. If either gets an answer that counts as up (a status below 400, or one of the site's expected statuses), the incident does not open: the failure is logged as a local problem and the next failed check asks again. If both fail, the down alert names where they were (`Also unreachable from elsewhere: Berlin, DE`). If Globalping cannot answer, the outage is confirmed as usual.
- Only `GET` and `HEAD` checks without custom headers, a body or an Authorization secret are confirmed this way, because the request is repeated by a third party. The site's address is sent to Globalping.
- Each confirmation uses up to four subrequests (one to start the measurement, up to three to read it), and at most two run per tick, only when the checks leave enough of the budget for them and the alerts. Without a token Globalping allows 250 tests an hour per IP; set the worker secret `GLOBALPING_TOKEN` (from a free Globalping account) for 500. Each confirmation uses two tests.

### Script change detection

Sentinel uses Cloudflare's `HTMLRewriter` to collect the domains of all `<script src>` and `<iframe src>` elements on the page. The first scan becomes the **approved list**. When a later scan finds a domain that is not on the list, Sentinel sends an alert and marks the site for review. In the dashboard you can **approve** the new domain (for example, after adding an analytics tool yourself) or keep it flagged.

### Script content changes

An attacker who can edit a file the page already loads does not need a new domain. Once a day per site, Sentinel downloads the homepage's script files and compares their SHA-256 hashes with the previous scan. Only the hash is stored, never the content.

- **Learning first:** many scripts, such as tag managers, are rebuilt all the time. A file is watched only after 7 daily scans in a row found it unchanged; one that changes 3 times before that is not watched. Files are told apart by their full address, so a release under a new address (`app.js?ver=2`) starts learning again instead of alerting.
- **On a change:** one alert names the files, the site is marked for review, and the grade loses points until you approve the change in the **Scripts** dialog. If the old content comes back, the file is watched again on its own. You can also stop watching a file there, or start again.
- **Limits:** up to 8 files per scan, those scanned longest ago first, so a page with more scripts takes longer to learn. The first 512 KB of each file is hashed, and no further file is started after 1.5 MB. Redirects, error answers and inline scripts are skipped, and so are scripts that other scripts load.

### Heartbeat monitoring

Each heartbeat has a URL like `https://<your-dashboard>/hb/<token>`. Add a request to it at the end of your job:

```bash
curl -fsS https://<your-dashboard>/hb/<token>
curl -fsS https://<your-dashboard>/hb/<token>/fail   # report an explicit failure
```

You set the expected interval and a grace period. If no ping arrives in time, Sentinel alerts you.

### API checks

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

### TCP port monitors

Some services do not speak HTTP: mail servers, databases, SSH, game servers. A port monitor opens a TCP connection to `host:port` at its own interval (1, 5, 15, 30 or 60 minutes) through the Workers [TCP socket API](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/) and closes it as soon as it is established. With **TLS** on, the TLS handshake must succeed too (TLS 1.2 or later, with a certificate from a public CA), which suits ports such as 465, 993 and 995.

- A connection that does not open within 10 seconds counts as a failure. The same confirmation counts as sites apply: an outage is confirmed after 2 consecutive failures and closed after 2 successes, each with one alert to the default channels.
- Up to 10 monitors are checked per tick, from the subrequest budget the site checks leave, and each connection is counted as one subrequest.
- Cloudflare does not allow connections to port 25, to private and loopback addresses, or to Cloudflare's own IP ranges, so a server behind Cloudflare's proxy cannot be checked by its proxied address. Sentinel refuses port 25 and private addresses when the monitor is added; a blocked connection is reported as such.
- Port monitors are managed in the dashboard's **Port monitors** section, where each can be paused or deleted.

### Customer status page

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

### Google Safe Browsing usage note

The Safe Browsing API is free but licensed for **non-commercial use only**. For commercial use, Google offers the separate Web Risk API. Monitoring client sites for a fee may count as commercial use, so this check is **off by default**. Enable it only if your use is non-commercial, or configure Web Risk instead.

To enable it, add a "Google Safe Browsing / Web Risk" integration in the dashboard with the name of a Wrangler secret that holds the Google API key (`GOOGLE_*`). Safe Browsing (API v5 `urls:search`) checks up to 50 active sites in one request a day; Web Risk (`uris:search`) asks once per URL, so it checks up to 10 sites per integration a day. A flagged site gets one alert and a critical finding that caps its security grade at F until Google no longer lists it.

### Data model (D1)

| Table | Contents |
|---|---|
| `sites` | Name, URL, interval, keyword, maintenance flag, active/paused, notification channels, API check options (method, headers, body, auth secret name, expected status, JSON assertions) |
| `checks` | One row per check: timestamp, ok, status code, response time, error. Kept for 30 days. |
| `site_state` | Latest state: consecutive failures/successes, SSL expiry, headers, cookies, broken links |
| `script_baseline` | Approved script and iframe domains per site |
| `script_files` | SHA-256 hash and review state of each script file per site |
| `dns_baseline` | Approved DNS records per domain |
| `cert_baseline` | Approved certificate issuers and known subdomains per domain |
| `findings` | Security findings (exposed files, takeover risk, SEO spam, outdated CMS, lookalike domains, blocklist listings) with first seen, last seen and resolved dates |
| `scores` | Daily security grade per site, for trends and reports |
| `incidents` | Opened and closed incidents with duration, used for timelines and reports |
| `heartbeats` | Name, hashed token, interval, grace period, last ping |
| `maintenance_windows` | Scheduled maintenance: site (or every site), start, end, repeat period, note |
| `port_monitors` | Host, port, TLS flag, interval and the latest result of each TCP port monitor |
| `channels` | Alert channels (Telegram, email, Slack, Discord, webhook, ntfy, Pushover) by the name of the secret that holds the chat id, address, URL or user key |
| `customers` | Status page customers: name, SHA-256 hash and masked form of their email |
| `site_customers` | Which sites each customer can see |
| `site_share` | What customers can see for each site |
| `events` | Alert history and deduplication |
| `settings` | Language, theme, thresholds, reminder intervals |

### Platform constraints and how Sentinel handles them

- **SSL expiry:** Cloudflare Workers cannot read a remote site's TLS certificate directly. Sentinel looks up the latest certificate in public Certificate Transparency logs ([crt.sh](https://crt.sh)) once a day. Sites on `*.pages.dev` are skipped because Cloudflare renews their certificates automatically.
- **Subrequest limit:** on the free plan, one Worker invocation can make at most 50 outbound requests. Sentinel caps the number of due sites per tick and spreads daily jobs across ticks: broken-link scanning, for example, covers **one** site per tick (up to 20 links).
- **D1 query limit:** on the free plan, one Worker invocation can also make at most [50 D1 queries](https://developers.cloudflare.com/d1/platform/limits/); a batch counts as one. The worker counts its queries, keeps enough for sending alerts, and leaves out a daily job that could go over the limit. The daily jobs start with a different one every minute, so each gets its turn.
- **Email:** alerts are sent with Cloudflare's `send_email` binding, which delivers only to addresses verified in Email Routing. This requires a domain with Email Routing enabled in your Cloudflare account. Per-site email channels must also be verified there.
- **Single location:** Sentinel's own checks run from one location; outages can optionally be confirmed from elsewhere (see [Alert reliability](#alert-reliability)).

### Security

- **Access control:** the whole dashboard, API included, sits behind Cloudflare Access, so only your email can log in. The API also verifies the Access JWT itself, so it stays closed even if Access is misconfigured.
- **Customer status page:** `/status` is behind its own Access application. Its API verifies the JWT against that application's audience tag and serves only the sites assigned to the signed-in customer.
- **One public route only:** `/hb/*` bypasses Access so your jobs can ping it. Tokens are 32 random bytes, stored only as SHA-256 hashes, and the endpoint accepts no request body and is rate-limited.
- **No public worker:** the cron worker has no public route.
- **Secrets stay out of the repo and out of the browser:** tokens, API keys and email addresses are stored as Cloudflare secrets and are never included in any API response sent to the dashboard.
- **XSS-safe rendering:** user-supplied text (site names, URLs) is rendered with `textContent`, never as HTML.
- **Hardened dashboard:** the dashboard sends its own security headers via `_headers`, so Sentinel passes its own checks.
- **URL validation:** only `http://` and `https://` URLs can be added.

## Security monitoring

Sentinel looks at your sites from the outside, the way an attacker would. The checks below run once a day unless noted, and are spread across ticks to stay within the free plan's subrequest limit.

> **Responsible use:** run these checks only against sites you own or have written permission to test. Exposed file scans and subdomain checks against other people's sites can be illegal.

### DNS change monitoring
Sentinel resolves the A, AAAA, NS and MX records of each domain through Cloudflare's DNS-over-HTTPS service and compares them with an **approved set**. A change to name servers or to the IP address is often the first sign that a domain has been hijacked. As with script domains, you can approve an intended change in the dashboard.

Each site is checked once a day (one site per tick, six lookups; NS and MX fall back to the parent domain when the host has none of its own). The first scan is approved automatically. After that, any new NS or MX record waits for approval and alerts. Large hosts and CDNs rotate addresses within a pool, so a new A or AAAA address is approved on its own while at least one current address of that type is already approved; when every address changes at once, the new ones wait for approval and alert.

### Exposed file scan
Sentinel requests a short list of paths that should never be public:

| Path | Why it matters |
|---|---|
| `/.git/HEAD`, `/.git/config` | the full source history, often with credentials |
| `/.env` | database passwords and API keys |
| `/wp-content/debug.log` | error logs with file paths and sometimes data |
| `/.DS_Store` | a list of files in the folder |
| `/phpinfo.php`, `/info.php` | full server configuration |
| `backup.zip`, `db.sql` and similar | complete copies of the site or database |

Sentinel checks only whether the response **looks like** the real file (for example, a `.git/HEAD` that starts with `ref:`). **It never stores the content**, because the content may itself be a secret. The alert names the path and tells you to block it and rotate any credentials it may have exposed.

The scan runs once a day per site, against the site's origin, with one request per path (`/.git/HEAD`, `/.git/config`, `/.env`, `/wp-content/debug.log`, `/.DS_Store`, `/phpinfo.php`, `/info.php`, `/backup.zip`, `/backup.sql`, `/db.sql`, `/dump.sql`). Redirects are not followed and only the first kilobyte is read. A path alerts once when it becomes reachable; when it is blocked again the finding is resolved, and it alerts again if it comes back.

### Certificate and subdomain watch
The daily Certificate Transparency lookup used for SSL expiry also reveals:
- **Unexpected certificates:** a certificate from a CA that is not on the site's approved list (for example, a new issuer when the site always uses Let's Encrypt)
- **New subdomains:** names that appear in certificates for the first time; these are added to the subdomain list for the takeover check

The watch runs once a day per https site with one crt.sh query for every name under the site's registered domain (`%.example.com`; second-level suffixes such as `com.tr` and `co.uk` are handled, and shared platform domains such as `*.pages.dev` are skipped). Issuers are compared by organization (for example "Let's Encrypt"), because intermediate names rotate. The first scan records the current issuers and subdomains silently; after that, a new issuer waits for approval in the dashboard's Certificates dialog and a new subdomain is added to the list, and both send one alert.

CT monitoring does not catch lookalike domains such as `examp1e.com`. That is what the lookalike domain watch is for.

### Subdomain takeover check
For each known subdomain, Sentinel resolves its CNAME. If the target is a hosted service (GitHub Pages, cloud storage buckets, Heroku and others) and the response matches a known "this resource does not exist" fingerprint, the subdomain can be claimed by anyone. Sentinel flags it so you can delete the DNS record. The fingerprint list is based on the open-source [can-i-take-over-xyz](https://github.com/EdOverflow/can-i-take-over-xyz) project.

Each subdomain recorded by the certificate watch is checked about once a day, up to five per tick: one DNS-over-HTTPS lookup follows the CNAME chain, and only when it ends at a listed service does Sentinel request the subdomain over HTTP to compare the answer with the fingerprint (services marked by `NXDOMAIN`, such as Azure, need no request: the lookup itself shows the target is gone). Only services marked "Vulnerable" in the list are used, and the list (CC BY 4.0) is kept in `packages/core/security/takeover-fingerprints.js`. Removing a subdomain in the Certificates dialog also closes its takeover finding.

### SEO spam and cloaking detection
Hacked sites often show spam only to search engines. Sentinel fetches the homepage twice, once as a regular browser and once with a search engine user agent, and alerts if:
- the two versions differ markedly in text or links
- either version redirects to an unrelated domain
- the page contains hidden links or spam keywords from a configurable list, including a Turkish list for illegal betting and gambling spam, a common injection on hacked Turkish sites

The check runs once a day per site (up to four requests). "Differ markedly" means the visible text of the two versions shares less than half of its words (on pages with at least 40 distinct words), or the crawler version links to three or more other sites that the visitor version does not. A link counts as hidden when it sits inside an element hidden with inline CSS (`display:none`, `visibility:hidden`, zero font size or opacity, or pushed off screen). The keyword list is edited in the dashboard's "SEO spam keywords" panel; matching is case-insensitive on the visible text. Only the reason, a few domain names and the matched phrases are kept, never the page.

### Search visibility
A `noindex` left over from a staging site, or a `robots.txt` with `Disallow: /`, can take a site out of Google without anything looking broken. Once a day per site (up to four requests), Sentinel checks three things on the homepage: the `robots` and `googlebot` meta tags, the `X-Robots-Tag` header, and whether `robots.txt` keeps Googlebot from crawling the page.

The first check only records the state, because some sites are hidden on purpose; the reasons are listed on the site card. After that, each new reason alerts once. If the page or `robots.txt` cannot be read, the last known state is kept. The check does not affect the security grade.

### CMS version check
If a page announces a WordPress version (for example, in its `generator` meta tag), Sentinel compares it with the latest release from the WordPress.org API and alerts when the site is behind. A site that hides its version is not penalised.

The check runs once a day per site (the homepage, plus at most one WordPress.org request a day: the latest release is cached in `settings`). An outdated version is a high-weight finding for the security grade, alerts once, and is resolved after the update. The site card shows the detected version next to the latest release.

### Lookalike domain watch
Sentinel generates typo and lookalike variants of your domain (swapped and missing letters, homoglyphs such as `l` → `1`, other TLDs) and checks which are registered. Because a domain can have hundreds of variants, Sentinel checks a slice each day and covers the full list over a week. Newly registered variants trigger an alert.

Variants are built from the site's registered domain: missing, doubled and swapped letters, homoglyphs (`l`/`1`, `o`/`0`, `rn`/`m`, `vv`/`w`, `cl`/`d`) and the same name under common TLDs including `com.tr`. A variant counts as registered when a DNS-over-HTTPS lookup does not answer NXDOMAIN. Up to ten variants are looked up per tick, each about once a week. Variants that were already registered at their first lookup are only recorded; one that becomes registered later alerts and is listed on the site card.

### DNS blocklist monitoring
Once a day per site, Sentinel looks up the IPv4 addresses the site's host name resolves to (up to two) in public DNS blocklists. A listing usually means mail from the server is being rejected, and often that the server or a site on it was abused to send spam or host malware. A new listing alerts once and shows on the site card; it is resolved when a later lookup in the same list comes back clean.

- **Without setup:** SpamCop, PSBL and Mailspike.
- **With a free Spamhaus key:** Spamhaus refuses queries that come through public resolvers, Cloudflare's included, so ZEN (IP addresses) and DBL (the site's domain, without `www.`) are queried only when the worker secret `SPAMHAUS_DQS_KEY` holds a free [Data Query Service](https://www.spamhaus.org/resource-hub/email-security/if-you-query-the-legacy-dnsbls-via-cloudflares-dns-move-to-spamhaus-technologys-free-data-query-service/) key. The key is only part of the DNS query name; it never appears in findings, alerts or API responses.

Lookups go through DNS-over-HTTPS (up to ten per site). Only a listing code (`127.0.0.2`–`127.0.0.254`, or `127.0.1.x` for DBL) counts; error answers such as Spamhaus's `127.255.255.x` neither open nor resolve a listing. Sites given by IP address are looked up directly; IPv6-only sites are not covered.

### Security score
Each site gets an **A–F grade** that sums up its security checks:

| Weight | Checks |
|---|---|
| Critical | exposed files, takeover risk, SEO spam, flagged unsafe, unapproved script domain |
| High | HTTPS redirect, `Strict-Transport-Security`, `Content-Security-Policy`, outdated CMS, unexpected certificate, changed script awaiting review, blocklisted IP or domain |
| Medium | other security headers, cookie flags, version leaks, DMARC policy |
| Low | `security.txt` present |

Any critical finding caps the grade at **F**. The grade appears on site cards, in the detail page and in monthly reports, and a drop of one letter or more triggers an alert.

The grade is computed once a day per site (after the first page check), right after the `security.txt` check: `/.well-known/security.txt`, then `/security.txt`, which counts when it is plain text with a `Contact:` line and an `Expires:` date that has not passed. Each site starts at 100 points and loses 15 per high, 5 per medium and 3 per low issue: 90 and above is A, 80 B, 70 C, 60 D, below that F. DMARC counts only for sites that have an email DNS integration. Each day's grade and its issues are kept in `scores`.

### What Sentinel cannot see
Sentinel works from the outside. It cannot inspect files on your server, so it does not replace server-side file integrity monitoring or malware cleanup. Script change detection and SEO spam detection cover part of that gap from the outside.

## Integrations

Each integration is a module in `packages/core/integrations/` with the same shape: `check(config, env) → { status, metrics, alerts }`. Integrations run once a day and their credentials are stored as Cloudflare secrets.

| Integration | What it watches | Credential |
|---|---|---|
| **Google Search Console** | Index status of key pages (URL Inspection API), sitemap errors, drops in clicks and impressions | Service account with read-only access to the property |
| **Brevo** | Remaining email credits, sender domain verification and authentication | Dedicated Brevo API key |
| **Email DNS** | SPF, DKIM and DMARC records via DNS-over-HTTPS | None |
| **Domain expiry** | Registration expiry date via RDAP | None |
| **Google Safe Browsing** | Whether Google flags the URL as unsafe (optional) | Google API key |
| **Have I Been Pwned** | Addresses on your domain that appear in new data breaches. Sentinel polls the unauthenticated latest-breach endpoint and queries the domain search API only when a new breach appears. Only breach names and the number of affected addresses are kept, never the addresses; each breach alerts once. | HIBP API key and a verified domain (paid subscription for larger domains) |

## Design

- **Typeface:** [Public Sans](https://fonts.google.com/specimen/Public+Sans) for the interface, [JetBrains Mono](https://fonts.google.com/specimen/JetBrains+Mono) for numbers, URLs and header names. Both are free, open source and support Turkish characters.
- **Themes:** light and dark, built on CSS custom properties. The dashboard follows `prefers-color-scheme` by default; a manual choice is remembered in the browser.
- **Accessibility:** text meets WCAG AA contrast in both themes, all controls are real buttons and links reachable by keyboard, and every chart has a text description.

## Project structure

```
sentinel/
├── apps/
│   ├── panel/                    # Cloudflare Pages project
│   │   ├── public/               # index.html, app.js, styles.css, _headers
│   │   │   ├── status/           # customer status page
│   │   │   └── i18n/             # tr.json, en.json
│   │   ├── functions/
│   │   │   ├── api/              # JSON API (behind Access)
│   │   │   ├── status/api/       # customer status page API (behind its own Access application)
│   │   │   └── hb/[[token]].js   # heartbeat endpoint (public)
│   │   └── wrangler.toml
│   └── worker/                   # Cron Worker
│       ├── src/index.js
│       └── wrangler.toml
├── packages/
│   └── core/
│       ├── checks/               # uptime, keyword, headers, cookies, redirect,
│       │                         # scripts, tls, links, safebrowsing
│       ├── security/             # dns, exposed-files, ct, takeover, seo-spam,
│       │                         # cms, lookalike, score
│       ├── alerts/               # rules, incidents, reminders
│       ├── notify/               # telegram, email
│       ├── integrations/         # gsc, brevo, dns, rdap
│       ├── reports/              # monthly report
│       └── db.js
├── migrations/                   # D1 SQL migrations
├── LICENSE
└── README.md
```

## Free tier fit

With a handful of sites, Sentinel uses a small fraction of the free limits. A one-minute tick is 1,440 invocations a day against a limit of 100,000 requests. Five sites at 5-minute intervals produce about 1,440 check rows a day against a free D1 limit of 100,000 writes. Waiting on network requests does not count toward Workers' CPU time.

## Getting started

You need a free Cloudflare account, Node.js 22 or later, a Telegram bot (create one with @BotFather) and, for email alerts, a domain with Email Routing enabled.

### Option A: GitHub Actions (no local tools)

1. Fork this repository.
2. In Cloudflare, create an API token with **Workers Scripts: Edit**, **D1: Edit** and **Cloudflare Pages: Edit**, and note your account ID.
3. In your fork, open **Settings → Secrets and variables → Actions** and add:
   - `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
   - `SENTINEL_WORKER_SECRETS` (optional), a JSON object such as `{"TELEGRAM_BOT_TOKEN":"…","ALERT_EMAIL_FROM":"alerts@example.com","ALERT_TELEGRAM_OPS":"<chat id>","WATCHDOG_URL":"https://hc-ping.com/<uuid>"}`
   - `SENTINEL_PANEL_SECRETS` (optional, after step 5), `{"ACCESS_TEAM_DOMAIN":"https://<team>.cloudflareaccess.com","ACCESS_AUD":"<audience tag>","STATUS_ACCESS_AUD":"<status page audience tag>"}`
4. Open **Actions → Deploy → Run workflow**. It runs the tests, creates the D1 database, applies the migrations, deploys the cron worker and the dashboard, and uploads the secrets. Running it again is safe. To deploy on every push to `main`, add the repository variable `SENTINEL_AUTO_DEPLOY` = `true`.

### Option B: from your computer

```sh
npm ci
npx wrangler login
npm run setup
```

`npm run setup` does the same steps as the workflow and writes the database id into both `wrangler.toml` files. Secrets can be passed the same way, for example `SENTINEL_WORKER_SECRETS='{"TELEGRAM_BOT_TOKEN":"…"}' npm run setup`, or set one by one with `npx wrangler secret put <NAME>` in `apps/worker` and `npx wrangler pages secret put <NAME> --project-name sentinel-panel`.

#### Checks before every deploy

Every pull request and push runs these checks; a deploy starts only when all of them pass. None of them needs Cloudflare credentials, and each can be run locally:

| Check | Locally | What it does |
|---|---|---|
| test | `npm run test:coverage` | Vitest on Node 22 and 24, with coverage floors set in `vitest.config.js`. The HTML report is attached to each run. |
| build | `npm run build:check` | Bundles the worker and the Pages Functions like a deploy would, and fails if the worker is over the Free plan's 3 MiB limit. |
| migrations | `npx wrangler d1 migrations apply sentinel --local` in `apps/worker` | Applies every migration to a real local D1 database. |
| rules | | No `.env` or `.dev.vars` file tracked, exactly one cron trigger, every script and JSON file parses. |

Dependabot opens weekly pull requests for the workflow actions and the dev tools.

### 5. Protect the dashboard with Cloudflare Access

Until this is done, every `/api` request is refused, so the dashboard shows nothing.

1. In **Zero Trust → Access → Applications**, add a self-hosted application for `sentinel-panel.pages.dev` (and your custom domain, if any) with a policy that allows only your email address.
2. Add a second application for the path `/hb/*` on the same host with a **Bypass** policy for everyone, so your jobs can send heartbeats.
3. Copy the first application's **Audience (AUD) tag** and your team domain into `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN`, then run the deploy again (or use `wrangler pages secret put`).
4. *(Optional, for the customer status page)* Add a third application for the path `/status` on the same host, with the **One-time PIN** login method and a policy that allows your customers' email addresses. Put its Audience tag in `STATUS_ACCESS_AUD`. Then add each customer in the dashboard's **Customers** section with the same email address. Until `STATUS_ACCESS_AUD` is set, the status API refuses every request.

### Team members and roles

To give teammates access, add their email addresses to the dashboard's Access policy. Everyone the policy lets in is an admin until you set the Pages secret `PANEL_ADMINS`: a list of email addresses (and service token Client IDs, see below) separated by commas, spaces or new lines. Once it is set, only those identities can change anything; everyone else is a **viewer** who sees the whole dashboard, including site details and CSV exports, but gets no edit controls, and the API refuses their `POST`, `PUT`, `PATCH` and `DELETE` requests with `403 read_only`.

```sh
npx wrangler pages secret put PANEL_ADMINS --project-name sentinel-panel   # e.g. ops@example.com, dev@example.com
```

The list holds email addresses, so it is a secret and never shown in the dashboard; `GET /api/me` tells the dashboard only the caller's role.

### REST API

Scripts and other tools can use the same JSON API as the dashboard. Create a **service token** in **Zero Trust → Access → Service credentials**, add a policy with the **Service Auth** action for that token to the dashboard's Access application, and send its two headers:

```sh
curl https://sentinel-panel.pages.dev/api/sites \
  -H "CF-Access-Client-Id: $CLIENT_ID" -H "CF-Access-Client-Secret: $CLIENT_SECRET"
```

Access turns them into a signed token, which every handler verifies, like a person's. When `PANEL_ADMINS` is set, a service token is read-only unless its Client ID (`<id>.access`) is in the list.

| Endpoint | Methods |
|---|---|
| `/api/me` | `GET` the caller's role |
| `/api/sites`, `/api/sites/:id` | `GET`, `POST`, `PUT`, `DELETE` sites |
| `/api/sites/:id/detail` | `GET` response times, uptime and incidents |
| `/api/sites/:id/export?type=uptime\|incidents&days=30` | `GET` CSV |
| `/api/sites/:id/maintenance` | `PUT { "enabled": true }` |
| `/api/sites/:id/scripts`, `/dns`, `/certs` | `GET` baselines, `POST` approve or reject |
| `/api/sites/:id/share` | `GET`, `PUT` customer share settings |
| `/api/maintenance-windows`, `/:id` | `GET`, `POST`, `DELETE` |
| `/api/heartbeats`, `/:id` | `GET`, `POST`, `DELETE` |
| `/api/ports`, `/:id` | `GET`, `POST`, `PATCH`, `DELETE` |
| `/api/channels`, `/:id`, `/:id/test` | `GET`, `POST`, `PUT`, `DELETE`, `POST` a test message |
| `/api/integrations`, `/:id` | `GET`, `POST`, `DELETE` |
| `/api/customers`, `/:id` | `GET`, `POST`, `PUT`, `DELETE` |
| `/api/incidents/:id/screenshot` | `GET` the failure screenshot |
| `/api/settings/second-location`, `/spam-keywords` | `GET`, `PUT` |
| `/api/worker` | `GET` the worker's last tick and error |

Request and response bodies are JSON; validation errors come back as `422 { "error": "validation", "fields": { … } }`. Responses never contain secrets: channels and integrations name the secret that holds a credential, not its value.

### 6. Alerts

- **Telegram:** set `TELEGRAM_BOT_TOKEN`, send any message to your bot, and put your chat id in a secret such as `ALERT_TELEGRAM_OPS`. In the dashboard, add a Telegram channel with that secret name and press **Send test**.
- **Email:** set `ALERT_EMAIL_FROM` to an address on your Email Routing domain. On the free plan, each recipient must be a verified destination address in Email Routing. Put the recipient in a secret such as `ALERT_EMAIL_OPS` and add an email channel for it.

- **Slack:** create an [incoming webhook](https://api.slack.com/messaging/webhooks) for a channel, put its URL (`https://hooks.slack.com/services/…`) in a secret such as `ALERT_SLACK_OPS` and add a Slack channel for it.
- **Discord:** in the Discord channel's settings, open **Integrations → Webhooks**, create one, put its URL (`https://discord.com/api/webhooks/…`) in a secret such as `ALERT_DISCORD_OPS` and add a Discord channel. Mentions such as `@everyone` in a site name never ping anyone.
- **Webhook:** any https endpoint, for example an automation tool or your own service. Put the URL in a secret such as `ALERT_WEBHOOK_OPS`. Sentinel posts JSON:

  ```json
  { "source": "sentinel", "type": "down", "subject": "[Sentinel] Down: Shop", "text": "…",
    "site": { "name": "Shop", "url": "https://shop.example" }, "incident_id": 7,
    "data": { "cause": "http_503" }, "sent_at": "2026-01-01T12:00:00.000Z" }
  ```

  To verify that a request came from Sentinel, also set `ALERT_WEBHOOK_OPS_SIGNING_KEY`. Each request then carries `X-Sentinel-Timestamp` (Unix seconds) and `X-Sentinel-Signature: sha256=<hex>`, the HMAC-SHA256 of `<timestamp>.<raw body>` with that key. Reject requests whose timestamp is more than a few minutes old.

- **ntfy (phone push):** install the [ntfy](https://ntfy.sh) app, subscribe to a hard-to-guess topic, and put the topic URL (`https://ntfy.sh/<topic>`, or a topic on your own ntfy server) in a secret such as `ALERT_NTFY_ME`. For a protected topic, put an access token in `ALERT_NTFY_ME_TOKEN`.
- **Pushover (phone push):** create an application at Pushover and put its token in `PUSHOVER_APP_TOKEN`; put your user or group key in a secret such as `ALERT_PUSHOVER_ONCALL`. Set `ALERT_PUSHOVER_ONCALL_EMERGENCY` to `1` to use emergency priority for outages: Pushover then repeats the alert every 5 minutes for up to an hour until someone acknowledges it on their phone. A Pushover group key sends to everyone in the group, which works as a simple on-call list.

Push alerts carry a priority: outages (down, still down, port down, late or failed heartbeat) go out at the highest priority, which breaks through do not disturb on most phones; security alerts at high priority; recoveries at normal priority; monthly reports quietly. ntfy topics on the public server are readable by anyone who knows the name, so pick a long random one.

Slack, Discord and webhook URLs are credentials: anyone who has one can post to your channel, so they live only in Wrangler secrets and are never shown in the dashboard. Redirects are not followed; 429 and 5xx answers are retried with backoff.

Optionally, add a Cloudflare rate limiting rule for `/hb/*` as a second line of defence.

## Roadmap

**v0.1: core monitoring and reliable alerts**
- [x] Uptime and response time with a per-site interval (1, 5, 15, 30 or 60 minutes)
- [x] Keyword check and security header check
- [x] Immediate retry, failure confirmation and recovery confirmation
- [x] "Still down" reminders
- [x] Telegram + email alerts with deduplication, and a test button for each channel
- [x] Site states: `UP`, `DOWN`, `MAINTENANCE`, `PAUSED`, `UNKNOWN`
- [x] Maintenance mode
- [x] Dashboard: add, edit, pause and remove sites; English and Turkish; light and dark themes

**v0.2: security checks and history**
- [x] Script change detection with an approved-domain list
- [x] Cookie flags, version leak headers and HTTPS redirect checks
- [x] Heartbeat monitoring
- [x] SSL expiry via Certificate Transparency logs
- [x] Broken-link scanning
- [x] Site detail page: response chart, 30-day uptime bars, incident timeline
- [x] One-click setup: "Deploy to Cloudflare" button or GitHub Actions workflow

**v0.3: clients and integrations**
- [x] Per-site notification channels
- [x] Monthly client report by email
- [x] Google Search Console, Brevo, email DNS records and domain expiry

**v0.4: security monitoring**
- [x] DNS change monitoring
- [x] Exposed file scan
- [x] Certificate and subdomain watch
- [x] Security score (A–F) and `security.txt` check
- [x] SEO spam and cloaking detection
- [x] Subdomain takeover check
- [x] CMS version check
- [x] Have I Been Pwned integration
- [x] Lookalike domain watch

**Later**
- [x] Customer status page behind Cloudflare Access (replaces the public status page and badge: each customer sees only their own sites)
- [x] Screenshot on failure via Cloudflare Browser Rendering (pending a check of its free-plan limits)
- [x] Google Safe Browsing / Web Risk (optional)
- [x] CSV export

**v0.5: reliability and reach**
- [x] Daily jobs isolated from the checks: a failing job never loses a down alert
- [x] Worker watchdog: a dashboard warning when ticks stop, plus an optional external ping
- [x] Webhook, Slack and Discord channels
- [x] TCP port monitors
- [x] API checks: method, headers, body, expected status and JSON assertions
- [x] Second-location confirmation before a down alert

**v0.6: quieter alerts and blocklists**
- [x] Scheduled maintenance windows: one-off, daily or weekly, for one site or all
- [x] DNS blocklist (DNSBL) monitoring for a site's IP addresses and domain
- [x] Tests for the certificate, DNS change and `security.txt` checks

**v0.7: phone alerts and team access**
- [x] ntfy and Pushover channels, with outage alerts at the highest priority and optional Pushover emergency repeats
- [x] Team roles (admin and read-only) and API access with Cloudflare Access service tokens

**v0.8: free plan safety and silent changes**
- [x] D1 query budget: a tick never goes over the free plan's 50 queries
- [x] Script content changes on approved domains
- [x] Search visibility alert: `noindex` or a `robots.txt` that blocks the site

## License

Sentinel is licensed under the **GNU Affero General Public License v3.0** (AGPL-3.0). If you run a modified version as a network service, you must make your source code available to its users. See [LICENSE](LICENSE).

---

## Türkçe

**Sentinel**, tamamen Cloudflare'in ücretsiz katmanında çalışan, kendi hesabına kurduğun bir site sağlık ve güvenlik izleme aracıdır.

Yalnızca sitenin açık olup olmadığına bakmaz; hacklendiğine dair işaretleri de izler: yeni eklenen yabancı script'ler, kaybolan güvenlik başlıkları, zayıflayan çerezler. Telegram, e-posta, Slack, Discord, webhook ya da telefon bildirimiyle (ntfy, Pushover) haber verir. Her site için kontrol sıklığını ayrı seçebilirsin (1, 5, 15, 30 ya da 60 dakika). Panel Türkçe ve İngilizce, açık ve koyu temalıdır.

### Özellikler

**Erişilebilirlik:** Çalışma durumu ve yanıt süresi, anahtar kelime kontrolü, API kontrolü (yöntem, başlık, gövde, beklenen durum kodu, JSON doğrulaması), SSL bitiş tarihi, kırık linkler, heartbeat izleme (yedekleme gibi görevlerin "ben çalıştım" sinyali), TCP port izleme (e-posta, veritabanı, SSH gibi HTTP dışı servisler).

**Güvenlik:** 6 güvenlik başlığı, script değişikliği izleme (sayfaya yeni bir alan adından script eklenirse ya da uzun süredir aynı kalan bir script dosyasının içeriği değişirse uyarı), HTTP'den HTTPS'e yönlendirme, çerez bayrakları (`Secure`, `HttpOnly`, `SameSite`), sürüm sızıntısı (`Server`, `X-Powered-By`), isteğe bağlı Google Safe Browsing.

**Güvenlik izleme:** Sentinel sitelerine dışarıdan, bir saldırganın bakacağı gibi bakar:
- **DNS değişikliği:** A, AAAA, NS ya da MX kayıtları değişirse uyarı (alan adı ele geçirilmesinin ilk işareti)
- **Açıkta kalmış dosyalar:** `/.git/HEAD`, `/.env`, `debug.log`, yedek dosyalar gibi yolların erişilebilir olup olmadığı. İçerik asla kaydedilmez.
- **Sertifika ve alt alan adı:** Onaylanmamış bir kurumdan sertifika ya da ilk kez görülen bir alt alan adı çıkarsa uyarı
- **Alt alan adı ele geçirme:** Kapatılmış bir servisi gösteren CNAME kayıtları
- **SEO spam ve gizleme:** Arama motoruna ve ziyaretçiye farklı sayfa gösterilmesi, gizli linkler, yasa dışı bahis ve kumar spam'i için Türkçe kelime listesi
- **Arama görünürlüğü:** `noindex` etiketi ya da başlığı veya `robots.txt` ana sayfayı arama motorlarına kapatırsa uyarı
- **CMS sürümü:** Eski WordPress sürümü
- **Sahte alan adları:** Alan adının kayıtlı yazım hatası ve benzer harf varyasyonları
- **Kara liste (DNSBL):** Sitenin IP adresi SpamCop, PSBL ya da Mailspike listelerine girerse uyarı; ücretsiz bir Spamhaus anahtarıyla (`SPAMHAUS_DQS_KEY`) Spamhaus ZEN ve alan adı için DBL de sorgulanır
- **Veri sızıntısı:** Alan adındaki e-posta adresleri yeni bir sızıntıda çıkarsa (Have I Been Pwned)
- **Güvenlik puanı:** Tüm kontrolleri özetleyen A–F notu. Kritik bir bulgu notu doğrudan F'ye düşürür.

> **Sorumlu kullanım:** Bu kontrolleri yalnızca sahibi olduğun ya da yazılı izin aldığın sitelerde çalıştır. Başkalarının sitelerinde açık dosya ve alt alan adı taraması yasa dışı olabilir.

**Uyarılar:** Telegram, e-posta, Slack, Discord, webhook ve ntfy ya da Pushover ile telefon bildirimi (kesintiler en yüksek öncelikle; Pushover onaylanana kadar tekrarlayabilir); anında yeniden deneme, hata onayı ve düzelme onayıyla az yanlış alarm; "hâlâ çökük" hatırlatmaları; site başına bildirim kanalı; bakım modu; bir kez, her gün ya da her hafta tekrarlanan planlı bakım pencereleri; test bildirimi butonu.

**Raporlama ve entegrasyonlar:** Site detay sayfası (24 saatlik yanıt grafiği, 30 günlük çalışma çubukları, olay zaman çizelgesi), aylık müşteri raporu, müşteri durum sayfası, Google Search Console, Brevo, e-posta DNS kayıtları ve alan adı bitiş tarihi.

**Müşteri durum sayfası:** Müşteri `/status` adresine Cloudflare Access ile, e-postasına gelen tek kullanımlık kodla girer ve yalnızca kendisine atanan siteleri görür. Sen panelde bütün siteleri görmeye devam edersin. Müşterinin neleri göreceğini (uptime, yanıt süresi, kesintiler, SSL ve alan adı bitiş tarihi, güvenlik notu, bulgular, aylık rapor) her site için ayrı ayrı seçersin. Müşterinin e-postası saklanmaz; yalnızca özeti ve maskeli hali tutulur.

**Panel:** Açık/koyu tema (varsayılan olarak sistem ayarını izler), Türkçe/İngilizce, Cloudflare Access ile korumalı, build adımı yok. Ekip üyeleri yönetici ya da salt okunur olabilir (`PANEL_ADMINS` sırrı); betikler aynı JSON API'yi bir Access servis anahtarıyla kullanabilir.

### Mimari kısaca

- **Panel (Cloudflare Pages):** Arayüz ve API aynı adreste çalışır, ikisi de Cloudflare Access arkasındadır.
- **Müşteri durum sayfası:** `/status` kendi Access uygulamasının arkasındadır; müşterinin girişi paneli açmaz.
- **Heartbeat adresi:** Tek herkese açık yol. Token'lar yalnızca hash olarak saklanır.
- **Cron Worker:** Dakikada bir uyanır, sırası gelen siteleri kontrol eder. Herkese açık bir adresi yoktur.
- **D1 veritabanı:** Panel ve Worker'ın ortak veritabanı. Kontrol geçmişi 30 gün saklanır.

### Bilinen sınırlar

- **Tek konumdan kontrol:** Ücretsiz planda cron'un hangi bölgede çalışacağı seçilemez. Yanlış alarmları yeniden deneme ve onay katmanları azaltır; istersen kesintiler, ücretsiz Globalping ağı üzerinden başka konumlardan da doğrulanır (varsayılan olarak kapalı).
- **Sunucu içi dosyalar:** Sentinel dışarıdan baktığı için sunucudaki dosyaları göremez. Sunucu tarafı dosya bütünlüğü izlemenin ve zararlı yazılım temizliğinin yerini tutmaz.
- **Google Safe Browsing:** Yalnızca ticari olmayan kullanım için ücretsizdir. Müşteri sitelerini ücretli izliyorsan bu ticari kullanım sayılabilir. Bu yüzden özellik varsayılan olarak kapalıdır.

### Tasarım

Arayüz fontu Public Sans, rakam ve adresler için JetBrains Mono. İkisi de ücretsiz ve Türkçe karakterleri destekler.

### Kurulum

En kolay yol: depoyu fork'la, **Settings → Secrets and variables → Actions** bölümüne `CLOUDFLARE_API_TOKEN` ve `CLOUDFLARE_ACCOUNT_ID` ekle, sonra **Actions → Deploy → Run workflow** ile çalıştır. Veritabanı, Worker ve panel otomatik kurulur. Kendi bilgisayarından kurmak istersen `npm ci`, `npx wrangler login` ve `npm run setup` yeterli. Ardından paneli Cloudflare Access ile koruman gerekir (`/hb/*` yolu hariç); bu yapılana kadar API her isteği reddeder. Adımların tamamı yukarıdaki "Getting started" bölümünde.

### Lisans

AGPL-3.0. Değiştirilmiş bir sürümü ağ üzerinden hizmet olarak sunarsan, kaynak kodunu kullanıcılarına açman gerekir.
