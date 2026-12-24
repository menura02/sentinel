# Sentinel

**Self-hosted website health and security monitor that runs entirely on Cloudflare's free tier.**

[![Checks](https://github.com/menura02/sentinel/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/menura02/sentinel/actions/workflows/deploy.yml)

[Documentation](docs/README.md) · [Overview](docs/overview.md) · [Install](docs/deployment.md) · [User guide](docs/user-guide.md) · [Architecture](docs/architecture.md) · [🇹🇷 Türkçe](docs/tr/README.md)

Sentinel tells you when a site goes down, and also when something suggests it has been hacked: a new third-party script, a changed DNS record, an exposed `.env` file, an unexpected certificate, injected spam. It looks at your sites from the outside, so nothing is installed on them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-en-dark.png">
  <img src="docs/images/dashboard-en.png" alt="Sentinel dashboard with four example sites, their state and their security grades">
</picture>

## What it does

| | |
|---|---|
| **Availability** | uptime and response time every 1 to 60 minutes, keywords, JSON APIs, TCP ports, scheduled jobs, SSL expiry, broken links |
| **Security** | scripts, vulnerable JavaScript libraries, DNS, certificates, exposed files, subdomain takeover, SEO spam, blocklists, lookalike domains, summed up in an A–F grade |
| **Alerts** | Telegram, email, Slack, Discord, webhooks, ntfy and Pushover, confirmed before they are sent |
| **Sharing** | a private status page for each customer, an optional public one, monthly email reports, CSV export |
| **Dashboard** | English and Turkish, light and dark, admin and read-only roles, JSON API |

## How it works

```mermaid
flowchart LR
    you([You]) --> access[Cloudflare Access<br/>login] --> panel[Dashboard]
    jobs([Your jobs]) --> hb[Heartbeat<br/>endpoint]
    panel --> db[(D1<br/>database)]
    hb --> db
    worker[Cron Worker<br/>every minute] <--> db
    worker -- checks --> sites([Your sites])
    worker -- alerts --> channels([Your phone,<br/>chat, email])
```

Everything runs in your own Cloudflare account. The [architecture](docs/architecture.md) page explains each part.

## Quick start

You need a free Cloudflare account and Node.js 22.13 or later.

```sh
npm ci
npx wrangler login
npm run setup
```

Then **protect the dashboard with Cloudflare Access**; until you do, it refuses every request. The [deployment guide](docs/deployment.md) covers that step, and a way to install without any local tools.

## Documentation

| I want to… | Read |
|---|---|
| understand what this is | [Overview](docs/overview.md) |
| use it | [User guide](docs/user-guide.md) · [Monitoring and alerts](docs/monitoring.md) · [Security checks](docs/security-checks.md) · [Integrations](docs/integrations.md) |
| install and run it | [Deployment](docs/deployment.md) · [Configuration](docs/configuration.md) · [Operations](docs/operations.md) |
| work on the code | [Contributing](CONTRIBUTING.md) · [Requirements](docs/requirements.md) · [Architecture](docs/architecture.md) · [Data model](docs/data-model.md) · [REST API](docs/api.md) · [Testing](docs/testing.md) · [Design system](docs/design-system.md) |
| know why it is built this way | [Decisions](docs/decisions/README.md) · [Security design](docs/security.md) |
| see what is next | [Roadmap](docs/roadmap.md) |

## Responsible use

Run these checks only against sites you own or have written permission to test. Scanning other people's sites can be illegal. To report a vulnerability in Sentinel itself, see [SECURITY.md](SECURITY.md).

## License

[GNU AGPL v3.0](LICENSE). If you run a modified version as a network service, you must make its source code available to its users.
