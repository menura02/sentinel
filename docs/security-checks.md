[Documentation](README.md) › Security checks

# Security checks

Sentinel looks at your sites from the outside, the way an attacker would. The checks below run once a day unless noted, and are spread across ticks to stay within the free plan's subrequest limit.

> **Responsible use:** run these checks only against sites you own or have written permission to test. Exposed file scans and subdomain checks against other people's sites can be illegal.

| Check | What it can reveal | When |
|---|---|---|
| [Script domains](#script-change-detection) | injected third-party code | every check |
| [What the page loads](#change-tracking) | new code or a new receiver of form data on a known page | daily |
| [Script content](#script-content-changes) | a file changed in place | daily |
| [DNS changes](#dns-change-monitoring) | a hijacked domain | daily |
| [Exposed files](#exposed-file-scan) | leaked source code, passwords, backups | daily |
| [Certificates and subdomains](#certificate-and-subdomain-watch) | certificates you did not ask for | daily |
| [Vulnerability scan](#vulnerability-scan) | JavaScript libraries with known security problems | daily |
| [Subdomain takeover](#subdomain-takeover-check) | a forgotten DNS record anyone can claim | daily |
| [SEO spam and cloaking](#seo-spam-and-cloaking-detection) | spam shown only to search engines | daily |
| [Search visibility](#search-visibility) | a site hidden from search by mistake | daily |
| [CMS version](#cms-version-check) | outdated WordPress | daily |
| [Lookalike domains](#lookalike-domain-watch) | phishing preparations | weekly per name |
| [Blocklists](#dns-blocklist-monitoring) | an abused server | daily |

## The approval pattern

Script domains, page resources, DNS records and certificate issuers work the same way: learn what is normal, then ask you about anything new.

```mermaid
stateDiagram-v2
    [*] --> Approved: seen in the first scan
    [*] --> Pending: seen for the first time later
    Pending --> Approved: you approve it
    Pending --> [*]: you remove it
    note right of Pending: one alert is sent, the site is marked for review
```

## Script change detection

Sentinel uses Cloudflare's `HTMLRewriter` to collect the domains of all `<script src>` and `<iframe src>` elements on the page. The first scan becomes the **approved list**. When a later scan finds a domain that is not on the list, Sentinel sends an alert and marks the site for review. In the dashboard you can **approve** the new domain (for example, after adding an analytics tool yourself) or keep it flagged.

## Change tracking

The domain check misses a new script on a domain you already trust, and code written straight into the page. Once a day per site, Sentinel records everything the homepage loads or sends data to and compares it with what it knows:

| Item | Waits for your approval when |
|---|---|
| Script | it is new, even on a known domain |
| Inline script | it is new, or its code changed after 7 unchanged scans |
| Iframe, stylesheet, embedded object | its domain is unknown |
| Form target on another host | that host is unknown |

The first scan is approved. Later findings are put together in **one** alert, and the site is marked for review. Approve items one by one or all at once in the **Scripts** dialog; an approved item never alerts again, even if it leaves the page and returns. An unapproved item that two scans in a row no longer find is reported as resolved. A script or iframe from a new domain is reported as a new script domain instead, and approving the domain approves what the page loads from it.

**Values that change on every load** do not count as a change:

- `nonce` attributes are not read. Parameters such as `v`, `ver`, `t` and `_` are dropped.
- Version numbers and build hashes in addresses become `*`: `app.3f2a9c1b.js` is kept as `app.*.js`.
- Inline scripts are compared by their code. Text in quotes and numbers are left out, so a new token, time or price makes no difference. Only a hash is stored, never the code. JSON blocks are data and are skipped.
- An inline script that still changes 3 times while it is being learned is set to **not watched**. You can start watching it again in the dialog.

**What it does not see:** scripts are not run, so code that a tag manager adds later is invisible. A file with a new build hash in a known pattern counts as the same file; the [content check](#script-content-changes) looks inside files. A change only inside quoted text of an inline script goes unnoticed. The first 1 MB of the page and 300 items are read.

## Script content changes

An attacker who can edit a file the page already loads does not need a new domain. Once a day per site, Sentinel downloads the homepage's script files and compares their SHA-256 hashes with the previous scan. Only the hash is stored, never the content.

- **Learning first:** many scripts, such as tag managers, are rebuilt all the time. A file is watched only after 7 daily scans in a row found it unchanged; one that changes 3 times before that is not watched. Files are told apart by their full address, so a release under a new address (`app.js?ver=2`) starts learning again instead of alerting.
- **On a change:** one alert names the files, the site is marked for review, and the grade loses points until you approve the change in the **Scripts** dialog. If the old content comes back, the file is watched again on its own and a resolved message is sent. You can also stop watching a file there, or start again.
- **Limits:** up to 8 files per scan, those scanned longest ago first, so a page with more scripts takes longer to learn. The first 512 KB of each file is hashed, and no further file is started after 1.5 MB. Redirects, error answers and inline scripts are skipped, and so are scripts that other scripts load.

```mermaid
stateDiagram-v2
    [*] --> Learning
    Learning --> Watched: unchanged for 7 daily scans
    Learning --> Ignored: changed 3 times
    Watched --> Changed: content differs (alert)
    Changed --> Watched: you approve it, or the old content returns
    Watched --> Ignored: you stop watching it
```

## DNS change monitoring

Sentinel resolves the A, AAAA, NS and MX records of each domain through Cloudflare's DNS-over-HTTPS service and compares them with an **approved set**. A change to name servers or to the IP address is often the first sign that a domain has been hijacked. As with script domains, you can approve an intended change in the dashboard.

Each site is checked once a day (one site per tick, six lookups; NS and MX fall back to the parent domain when the host has none of its own). The first scan is approved automatically. After that, any new NS or MX record waits for approval and alerts. Large hosts and CDNs rotate addresses within a pool, so a new A or AAAA address is approved on its own while at least one current address of that type is already approved; when every address changes at once, the new ones wait for approval and alert. A waiting record that disappears again is dropped, with a resolved message.

## Exposed file scan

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

The scan runs once a day per site, against the site's origin, with one request per path (`/.git/HEAD`, `/.git/config`, `/.env`, `/wp-content/debug.log`, `/.DS_Store`, `/phpinfo.php`, `/info.php`, `/backup.zip`, `/backup.sql`, `/db.sql`, `/dump.sql`). Redirects are not followed and only the first kilobyte is read. A path alerts once when it becomes reachable; when it is blocked again a resolved message is sent, and it alerts again if it comes back.

You can switch this scan off for a site in its form, for example when its firewall blocks the requests. Open findings are then closed without a message, and the grade shows the item as "not applicable".

## Certificate and subdomain watch

The daily Certificate Transparency lookup used for SSL expiry also reveals:
- **Unexpected certificates:** a certificate from a CA that is not on the site's approved list (for example, a new issuer when the site always uses Let's Encrypt)
- **New subdomains:** names that appear in certificates for the first time; these are added to the subdomain list for the takeover check

The watch runs once a day per https site with one crt.sh query for every name under the site's registered domain (`%.example.com`; second-level suffixes such as `com.tr` and `co.uk` are handled, and shared platform domains such as `*.pages.dev` are skipped). Issuers are compared by organization (for example "Let's Encrypt"), because intermediate names rotate. The first scan records the current issuers and subdomains silently; after that, a new issuer waits for approval in the dashboard's Certificates dialog and a new subdomain is added to the list, and both send one alert.

CT monitoring does not catch lookalike domains such as `examp1e.com`. That is what the lookalike domain watch is for.

## Vulnerability scan

Finds the JavaScript libraries a homepage loads and compares their versions with [OSV.dev](https://osv.dev), an open vulnerability database. Only library names and versions are sent there, never the site. Scripts are read, never run, and no attack is tried.

How sure the version is decides what happens:

| Shown as | Read from | Alert | Grade |
|---|---|---|---|
| Exact version | a public CDN address such as `cdn.jsdelivr.net/npm/jquery@3.4.1` | yes | yes |
| Likely version | the file's own comment, such as `/*! jQuery v3.4.1`, bundles included | yes, marked as likely | yes |
| Needs confirming | a file name, `?ver=`, or an open version such as `@3` | no | no |

- **When:** libraries are collected by the daily script content scan (up to 8 files per site and day), and every version in use is looked up once a day. When OSV does not answer, the lookup is tried again after an hour and nothing is assumed.
- **On a match:** one alert names the library, the severity, up to three advisories and the version that fixes all of them. A new advisory for the same version alerts again. When the version is gone from the page, a "resolved" message follows.
- **Grade:** each vulnerable library costs points by its severity, at most as a high issue: whether a flaw can be used on your site cannot be seen from outside.
- **Site page:** lists every recognized library with its files, advisories, severity, source link and fixed version.

What it does not see: libraries that do not name themselves (many bundlers remove the comments), inline scripts, scripts added by other scripts, and pages other than the homepage. "No known vulnerabilities" therefore speaks only about the recognized libraries. The recognized names are in `packages/core/security/library-signatures.js`.

## Subdomain takeover check

For each known subdomain, Sentinel resolves its CNAME. If the target is a hosted service (GitHub Pages, cloud storage buckets, Heroku and others) and the response matches a known "this resource does not exist" fingerprint, the subdomain can be claimed by anyone. Sentinel flags it so you can delete the DNS record. The fingerprint list is based on the open-source [can-i-take-over-xyz](https://github.com/EdOverflow/can-i-take-over-xyz) project.

Each subdomain recorded by the certificate watch is checked about once a day, up to five per tick: one DNS-over-HTTPS lookup follows the CNAME chain, and only when it ends at a listed service does Sentinel request the subdomain over HTTP to compare the answer with the fingerprint (services marked by `NXDOMAIN`, such as Azure, need no request: the lookup itself shows the target is gone). Only services marked "Vulnerable" in the list are used, and the list (CC BY 4.0) is kept in `packages/core/security/takeover-fingerprints.js`. Removing a subdomain in the Certificates dialog also closes its takeover finding.

## SEO spam and cloaking detection

Hacked sites often show spam only to search engines. Sentinel fetches the homepage twice, once as a regular browser and once with a search engine user agent, and alerts if:
- the two versions differ markedly in text or links
- either version redirects to an unrelated domain
- the page contains hidden links or spam keywords from a configurable list, including a Turkish list for illegal betting and gambling spam, a common injection on hacked Turkish sites

The check runs once a day per site (two requests, plus redirects). "Differ markedly" means the visible text of the two versions shares less than half of its words (on pages with at least 40 distinct words), or the crawler version links to three or more other sites that the visitor version does not. A link counts as hidden when it sits inside an element hidden with inline CSS (`display:none`, `visibility:hidden`, zero font size or opacity, or pushed off screen). The keyword list is edited in the dashboard's "SEO spam keywords" panel; matching is case-insensitive on the visible text. Only the reason, a few domain names and the matched phrases are kept, never the page.

Like the exposed file scan, this check can be switched off per site in its form.

## Search visibility

A `noindex` left over from a staging site, or a `robots.txt` with `Disallow: /`, can take a site out of Google without anything looking broken. Once a day per site (two requests, plus redirects), Sentinel checks three things on the homepage: the `robots` and `googlebot` meta tags, the `X-Robots-Tag` header, and whether `robots.txt` keeps Googlebot from crawling the page.

The first check only records the state, because some sites are hidden on purpose; the reasons are listed on the site card. After that, each new reason alerts once. If the page or `robots.txt` cannot be read, the last known state is kept. The check does not affect the security grade.

## CMS version check

If a page announces a WordPress version (for example, in its `generator` meta tag), Sentinel compares it with the latest release from the WordPress.org API and alerts when the site is behind. A site that hides its version is not penalised.

The check runs once a day per site (the homepage, plus at most one WordPress.org request a day: the latest release is cached in `settings`). An outdated version is a high-weight finding for the security grade, alerts once, and is resolved after the update. The site card shows the detected version next to the latest release.

## Lookalike domain watch

Sentinel generates typo and lookalike variants of your domain (swapped and missing letters, homoglyphs such as `l` → `1`, other TLDs) and checks which are registered. Because a domain can have hundreds of variants, Sentinel checks a slice each day and covers the full list over a week. Newly registered variants trigger an alert.

Variants are built from the site's registered domain: missing, doubled and swapped letters, homoglyphs (`l`/`1`, `o`/`0`, `rn`/`m`, `vv`/`w`, `cl`/`d`) and the same name under common TLDs including `com.tr`. A variant counts as registered when a DNS-over-HTTPS lookup does not answer NXDOMAIN. Up to ten variants are looked up per tick, each about once a week. Variants that were already registered at their first lookup are only recorded; one that becomes registered later alerts and is listed on the site card.

## DNS blocklist monitoring

Once a day per site, Sentinel looks up the IPv4 addresses the site's host name resolves to (up to two) in public DNS blocklists. A listing usually means mail from the server is being rejected, and often that the server or a site on it was abused to send spam or host malware. A new listing alerts once and shows on the site card; it is resolved when a later lookup in the same list comes back clean.

- **Without setup:** SpamCop, PSBL and Mailspike.
- **With a free Spamhaus key:** Spamhaus refuses queries that come through public resolvers, Cloudflare's included, so ZEN (IP addresses) and DBL (the site's domain, without `www.`) are queried only when the worker secret `SPAMHAUS_DQS_KEY` holds a free [Data Query Service](https://www.spamhaus.org/resource-hub/email-security/if-you-query-the-legacy-dnsbls-via-cloudflares-dns-move-to-spamhaus-technologys-free-data-query-service/) key. The key is only part of the DNS query name; it never appears in findings, alerts or API responses.

Lookups go through DNS-over-HTTPS (up to ten per site). Only a listing code (`127.0.0.2`–`127.0.0.254`, or `127.0.1.x` for DBL) counts; error answers such as Spamhaus's `127.255.255.x` neither open nor resolve a listing. Sites given by IP address are looked up directly; IPv6-only sites are not covered.

## Security score

Each site gets an **A–F grade** that sums up its security checks. Every item has one of four results:

| Result | Meaning | Costs points |
|---|---|---|
| Passed | measured and fine | no |
| To fix | measured and not fine | yes |
| Unknown | could not be measured, or not yet | no |
| Not applicable | does not concern this site, such as cookie flags on a page without cookies | no |

The detail page lists all of them: the points each problem costs, how to fix it, why an item is unknown, and how many items were measured.

| Weight | Items |
|---|---|
| Critical | exposed files, takeover risk, SEO spam, flagged unsafe, unapproved script domain |
| High (−15) | HTTPS redirect, SSL connection, `Strict-Transport-Security`, `Content-Security-Policy`, outdated CMS, unexpected certificate, changed script or page resource awaiting review, vulnerable JavaScript library (by its severity), blocklisted IP or domain |
| Medium (−5) | SSL expiry, other security headers, cookie flags, version leaks, SPF, DMARC |
| Low (−3) | `security.txt` |

Each site starts at 100 points: 90 and above is A, 80 B, 70 C, 60 D, below that F. Each open finding costs its own points, so two blocklists cost twice. Any critical finding caps the grade at **F**. The grade appears on site cards, in the detail page and in monthly reports, and a drop of one letter or more triggers an alert.

What some items look at:

- **`Strict-Transport-Security`:** missing or `max-age=0` is high, less than 180 days is medium.
- **`Content-Security-Policy`:** missing is high. Medium when it does not limit scripts, or allows `*`, `http:`, `https:`, `data:` or `'unsafe-inline'` without a nonce or hash. Only the response header is read, not a `<meta>` tag.
- **`X-Frame-Options`:** `DENY` or `SAMEORIGIN`; `frame-ancestors` in the CSP counts too.
- **`Referrer-Policy`:** `unsafe-url` and `no-referrer-when-downgrade` cost 3 points.
- **SSL connection:** a Worker cannot read a certificate, but its request fails with status 525 or 526 when the certificate is not valid.
- **SSL expiry:** 14 days or less costs points. The date comes from certificate logs, whose newest certificate may not be the installed one. When the logs do not answer, the item is unknown.
- **SPF and DMARC:** looked up once a day for the site's registered domain (two DNS queries). SPF fails when it is missing, duplicated or allows everyone; DMARC fails when it is missing or `p=none`. On shared hosts such as `pages.dev` they do not apply, unless the site has an email DNS integration.
- **Daily scans:** an item passes only after a run that could measure something, and turns unknown after 7 days without one.

The grade is computed once a day per site (after the first page check), right after the `security.txt` check: `/.well-known/security.txt`, then `/security.txt`, which counts when it is plain text with a `Contact:` line and an `Expires:` date that has not passed. Each day's grade and items are kept in `scores`. The detail page charts the last 90 days and marks the day the rules changed.

The items are in `packages/core/security/score-rules.js`. When a change there can move the grade of a site that did not change, raise `RULES_VERSION`: the first grade under new rules never sends a "score dropped" alert.

```mermaid
flowchart LR
    s[100 points] --> h[−15 per high issue] --> m[−5 per medium issue] --> l[−3 per low issue] --> c{Any critical<br/>finding?}
    c -- yes --> F[Grade F]
    c -- no --> g[90+ A · 80+ B · 70+ C · 60+ D · below F]
```

## What Sentinel cannot see

Sentinel works from the outside. It cannot inspect files on your server, so it does not replace server-side file integrity monitoring or malware cleanup. Script change detection and SEO spam detection cover part of that gap from the outside.
