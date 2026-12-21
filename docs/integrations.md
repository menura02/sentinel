[Documentation](README.md) › Integrations

# Integrations

Each integration is a module in `packages/core/integrations/` with the same shape: `check(config, env) → { status, metrics, alerts }`. Integrations run once a day and their credentials are stored as Cloudflare secrets.

| Integration | What it watches | Credential |
|---|---|---|
| **Google Search Console** | Index status of key pages (URL Inspection API), sitemap errors, drops in clicks and impressions | Service account with read-only access to the property |
| **Brevo** | Remaining email credits, sender domain verification and authentication | Dedicated Brevo API key |
| **Email DNS** | SPF, DKIM and DMARC records via DNS-over-HTTPS | None |
| **Domain expiry** | Registration expiry date via RDAP | None |
| **Google Safe Browsing** | Whether Google flags the URL as unsafe (optional) | Google API key |
| **Have I Been Pwned** | Addresses on your domain that appear in new data breaches. Sentinel polls the unauthenticated latest-breach endpoint and queries the domain search API only when a new breach appears. Only breach names and the number of affected addresses are kept, never the addresses; each breach alerts once. | HIBP API key and a verified domain (paid subscription for larger domains) |

```mermaid
flowchart LR
    row[(integrations row<br/>type + config)] --> job[Daily job<br/>one per tick]
    secret[[Worker secret]] --> job
    job --> svc[External service]
    svc --> r[status · metrics · problems]
    r --> card[Dashboard]
    r --> new{New problem?}
    new -- yes --> alert[Alert]
    new -- no --> quiet[Nothing sent]
```

An integration alerts when a problem first appears, and again only if it comes back after being fixed. Linked to a site, it uses that site's channels; otherwise the default ones. The database holds only the **name** of the credential's secret, and each type accepts only its own prefix:

| Type | API value | Secret prefix | Options |
|---|---|---|---|
| Google Search Console | `gsc` | `GSC_` | property, up to 5 pages, drop threshold (5–95 %) |
| Brevo | `brevo` | `BREVO_` | sender domain, minimum credits |
| Email DNS | `email_dns` | none | domain, up to 5 DKIM selectors |
| Domain expiry | `domain_expiry` | none | domain |
| Google Safe Browsing / Web Risk | `safe_browsing` | `GOOGLE_` | which of the two APIs |
| Have I Been Pwned | `hibp` | `HIBP_` | domain |

## Google Safe Browsing usage note

The Safe Browsing API is free but licensed for **non-commercial use only**. For commercial use, Google offers the separate Web Risk API. Monitoring client sites for a fee may count as commercial use, so this check is **off by default**. Enable it only if your use is non-commercial, or configure Web Risk instead.

To enable it, add a "Google Safe Browsing / Web Risk" integration in the dashboard with the name of a Wrangler secret that holds the Google API key (`GOOGLE_*`). Safe Browsing (API v5 `urls:search`) checks up to 50 active sites in one request a day; Web Risk (`uris:search`) asks once per URL, so it checks up to 10 sites per integration a day. A flagged site gets one alert and a critical finding that caps its security grade at F until Google no longer lists it.

## Adding a new integration

1. Create `packages/core/integrations/<name>.js` exporting `check(config, env) → { status, metrics, alerts }`.
2. Register it in `MODULES` in `packages/core/integrations/index.js` and validate its config there. Give its secret a prefix of its own.
3. Allow the new type in the `integrations.type` constraint. SQLite cannot change a `CHECK` in place, so this takes a table rebuild in a new migration (see `migrations/0021_safe_browsing.sql`).
4. Add the form fields and the texts in both languages, and tests with a mocked `fetch`.
