[Documentation](README.md) › Security design

# Security design

How Sentinel protects itself and the data it holds. To report a vulnerability, see [SECURITY.md](../SECURITY.md). For the checks Sentinel runs on *your sites*, see [Security checks](security-checks.md).

## What is worth protecting

| Asset | Why |
|---|---|
| Alert and API credentials | with them, someone can post to your channels or use your accounts |
| Findings | a list of your sites' weak points |
| Site, DNS and subdomain lists | a map for an attacker |
| Customer addresses | personal data |
| The alerts themselves | silencing Sentinel hides an attack |

## Trust boundaries

```mermaid
flowchart LR
    subgraph internet [Internet: not trusted]
        b([Browser])
        c([Customer])
        j([Job])
        s([Monitored sites:<br/>their content is hostile])
    end
    subgraph edge [Cloudflare Access]
        a1{{Team login}}
        a2{{Customer login}}
    end
    subgraph app [Sentinel]
        api["/api<br/>checks JWT and role"]
        sapi["/status/api<br/>checks JWT and customer"]
        hb["/hb<br/>checks token hash"]
        w[Worker<br/>no public address]
        db[(D1)]
        sec[[Secrets]]
    end
    b --> a1 --> api --> db
    c --> a2 --> sapi --> db
    j --> hb --> db
    w --> db
    sec --> w
    s -. responses .-> w
```

## Threats and defences

| Threat | Defence |
|---|---|
| Someone opens the dashboard or its API | Cloudflare Access; **and** every handler checks the JWT's signature, audience, issuer and expiry itself, so a mistake in the Access setup does not open the API |
| Access is not set up yet | the API refuses every request until it is |
| A customer reaches the dashboard, or another customer's sites | separate Access applications with different audience tags; each query is limited to the customer's own sites; a foreign site answers `404` |
| A viewer changes something | `403 read_only` for every method that writes |
| Guessing a heartbeat token | 32 random bytes; stored as a SHA-256 hash; compared in constant time |
| Flooding the public route | no request body accepted; repeated success pings are refused for 10 seconds; an extra Cloudflare rate limiting rule is recommended |
| Calling the worker directly | `workers_dev = false`, no routes; only the dashboard's service binding reaches it |
| The database leaks | it holds secret *names*, hashes and masked addresses, no credentials |
| A channel or integration is pointed at another secret | each type accepts only its own name prefix (`ALERT_`, `CHECK_`, `BREVO_`, …) |
| A monitored page tries to inject code into the dashboard | everything is rendered with `textContent`; the Content Security Policy blocks inline scripts |
| A huge or endless response | time limits and size limits on every read |
| Dangerous addresses | only `http://` and `https://`; port monitors refuse private addresses |
| A secret is committed by accident | git-ignored files, and a CI rule that fails the build |
| Sentinel is stopped silently | dashboard banner, optional [outside watchdog](operations.md#watching-the-worker) |

## How a request is authorised

```mermaid
flowchart TD
    r[Request to /api] --> t{{Access JWT present,<br/>signature valid?}}
    t -- no --> e1[401]
    t -- yes --> c{{Audience, issuer<br/>and time right?}}
    c -- no --> e1
    c -- yes --> p{{PANEL_ADMINS set?}}
    p -- no --> ok[Admin: allowed]
    p -- yes --> l{{Caller on the list?}}
    l -- yes --> ok
    l -- no --> m{{Only reading?}}
    m -- yes --> ok2[Viewer: allowed]
    m -- no --> e2[403 read_only]
```

## Data sent to third parties

| Service | Receives | When |
|---|---|---|
| Your alert channels | site name, address and the problem | on an alert |
| Cloudflare DNS-over-HTTPS | host names, lookalike names, blocklist lookups | daily |
| crt.sh | the domain | daily |
| RDAP servers | the domain | daily, with a domain expiry integration |
| WordPress.org | nothing about your site | daily, if a site runs WordPress |
| Globalping | the site's address | only if second-location confirmation is on |
| Google, Brevo, Have I Been Pwned | what that integration needs | only if you add it |

## Limits of the design

- Anyone who controls the Cloudflare account controls Sentinel. Protect that account with two-factor login.
- Until `PANEL_ADMINS` is set, everyone allowed in by the Access policy is an admin.
- The request body of an API check is stored as written. Never put a secret in it; use a `CHECK_*` secret.
- An ntfy topic on the public server can be read by anyone who knows its name.
