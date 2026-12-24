[Documentation](README.md) › Roadmap

# Roadmap

Every milestone up to v0.8 is done; v0.9 is in progress. The versions are planning milestones: there are no tagged releases yet.

```mermaid
timeline
    title Milestones
    v0.1 : Uptime checks : Reliable alerts : Dashboard
    v0.2 : Script detection : Heartbeats : SSL expiry : History
    v0.3 : Client channels : Monthly reports : Integrations
    v0.4 : Security monitoring : A–F grade
    Between : Customer status page : CSV export : Screenshots
    v0.5 : Port and API checks : Second location : More channels
    v0.6 : Maintenance windows : Blocklists
    v0.7 : Phone alerts : Team roles
    v0.8 : D1 query budget : Script content : Search visibility
    v0.9 : Safe requests : Change tracking : Vulnerability scan : Public status page
```

## Known gaps

Found while checking the documentation against the code:

- [x] **Slow response alert.** The settings and the incident type existed, but no code opened a "slow" incident or sent an alert.
- [x] **Settings form.** The language of alerts, the confirmation counts and the reminder intervals could only be changed with SQL.
- [x] **Assets of the customer page.** `/status` loaded its style, chart code, texts and fonts from addresses that belong to the dashboard's Access application, which a customer cannot open. They now come from `/status/assets`.

## Milestones

### v0.1: core monitoring and reliable alerts

- [x] Uptime and response time with a per-site interval (1, 5, 15, 30 or 60 minutes)
- [x] Keyword check and security header check
- [x] Immediate retry, failure confirmation and recovery confirmation
- [x] "Still down" reminders
- [x] Telegram + email alerts with deduplication, and a test button for each channel
- [x] Site states: `UP`, `DOWN`, `MAINTENANCE`, `PAUSED`, `UNKNOWN`
- [x] Maintenance mode
- [x] Dashboard: add, edit, pause and remove sites; English and Turkish; light and dark themes

### v0.2: security checks and history

- [x] Script change detection with an approved-domain list
- [x] Cookie flags, version leak headers and HTTPS redirect checks
- [x] Heartbeat monitoring
- [x] SSL expiry via Certificate Transparency logs
- [x] Broken-link scanning
- [x] Site detail page: response chart, 30-day uptime bars, incident timeline
- [x] One-click setup: "Deploy to Cloudflare" button or GitHub Actions workflow

### v0.3: clients and integrations

- [x] Per-site notification channels
- [x] Monthly client report by email
- [x] Google Search Console, Brevo, email DNS records and domain expiry

### v0.4: security monitoring

- [x] DNS change monitoring
- [x] Exposed file scan
- [x] Certificate and subdomain watch
- [x] Security score (A–F) and `security.txt` check
- [x] SEO spam and cloaking detection
- [x] Subdomain takeover check
- [x] CMS version check
- [x] Have I Been Pwned integration
- [x] Lookalike domain watch

### Between v0.4 and v0.5

- [x] Customer status page behind Cloudflare Access (replaces the public status page and badge: each customer sees only their own sites)
- [x] Screenshot on failure via Cloudflare Browser Rendering
- [x] Google Safe Browsing / Web Risk (optional)
- [x] CSV export

### v0.5: reliability and reach

- [x] Daily jobs isolated from the checks: a failing job never loses a down alert
- [x] Worker watchdog: a dashboard warning when ticks stop, plus an optional external ping
- [x] Webhook, Slack and Discord channels
- [x] TCP port monitors
- [x] API checks: method, headers, body, expected status and JSON assertions
- [x] Second-location confirmation before a down alert

### v0.6: quieter alerts and blocklists

- [x] Scheduled maintenance windows: one-off, daily or weekly, for one site or all
- [x] DNS blocklist (DNSBL) monitoring for a site's IP addresses and domain
- [x] Tests for the certificate, DNS change and `security.txt` checks

### v0.7: phone alerts and team access

- [x] ntfy and Pushover channels, with outage alerts at the highest priority and optional Pushover emergency repeats
- [x] Team roles (admin and read-only) and API access with Cloudflare Access service tokens

### v0.8: free plan safety and silent changes

- [x] D1 query budget: a tick never goes over the free plan's 50 queries
- [x] Script content changes on approved domains
- [x] Search visibility alert: `noindex` or a `robots.txt` that blocks the site

### v0.9: security monitoring

- [x] Foundation: requests only to public addresses, a history of security problems, and a message when a problem is resolved
- [x] Change tracking: scripts, iframes and outside domains on the page, with approval
- [x] Security score: how it is calculated, how to fix each item, and "unknown" for what could not be measured
- [x] Vulnerability scan: JavaScript libraries and their versions, compared with OSV
- [x] Incident history with charts, and a public status page that shows availability only
- [x] The exposed file scan and the SEO spam check can be switched off per site
- [x] Periods for the response time and uptime charts
- [x] Small screens: charts read by touch, a jump menu on the overview, no sideways scrolling
