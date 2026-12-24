[Documentation](README.md) › Overview

# Overview

## In one sentence

Sentinel watches your websites around the clock and tells you when one goes down, or when something suggests it has been hacked.

## The problem

A website can fail in ways its owner does not notice:

| What happens | Who usually notices first | What Sentinel does |
|---|---|---|
| The site is down at night | customers | alerts your phone, and reminds you until it is back |
| A nightly backup silently stops running | nobody, until the backup is needed | alerts when the expected signal does not arrive |
| Someone injects a script that steals card details | the bank | alerts when the page loads code from a new place |
| A file with passwords is left publicly readable | attackers | checks for it daily and tells you which file |
| The security certificate or the domain is about to expire | visitors, from a browser warning | warns in advance |

## How it works

```mermaid
flowchart LR
    clock([Every minute]) --> look[Look at the sites<br/>that are due]
    look --> compare[Compare with<br/>what is normal]
    compare --> ok{{Something wrong?}}
    ok -- no --> store[Save the result]
    ok -- yes --> sure{{Still wrong when<br/>checked again?}}
    sure -- no --> store
    sure -- yes --> tell[Alert you]
    tell --> store
    store --> show[Dashboard, reports<br/>and status page]
```

Sentinel looks at sites **from the outside**, the way a visitor or an attacker would. Nothing is installed on the monitored site.

## What it looks like

Every site has one card: its state, its latest results, and an A–F security grade.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/dashboard-en-dark.png">
  <img src="images/dashboard-en.png" alt="Dashboard with four example sites: two are fine, one is down, and one has grade F because of an exposed file">
</picture>

*Example data. "Booking API" is down; "Old landing page" is up, but has grade F because its `/.env` file is publicly readable.*

## Who uses it

```mermaid
flowchart TB
    owner([Owner or agency]) -->|adds sites, gets alerts| S[Sentinel]
    team([Team member]) -->|manages it or only looks,<br/>depending on their role| S
    client([Client]) -->|sees only their own sites| S
    visitor([Visitor]) -->|sees the availability<br/>of public sites| S
    job([Backup or scheduled job]) -->|reports that it ran| S
    S -->|watches| web[Websites, APIs, mail servers]
```

## What makes it different

- **Uptime and security together.** Most uptime monitors stop at "does it answer?".
- **It runs in your own account.** Your data stays in your Cloudflare account; there is no Sentinel company or server in between.
- **It is designed for the free plan.** The limits of Cloudflare's free tier shape the whole [architecture](architecture.md).

## What it is not

- It cannot see files on your server, so it does not replace antivirus or file integrity tools there.
- It does not fix problems; it tells you about them.
- It must be used only on sites you own or may test. See [responsible use](security-checks.md).

## Glossary

| Term | Meaning |
|---|---|
| **Alert channel** | where alerts go: Telegram, email, Slack, Discord, a webhook, ntfy or Pushover |
| **Baseline** | the approved, "normal" state that later scans are compared with |
| **Check** | one look at one site |
| **Cloudflare Access** | the login page in front of the dashboard |
| **Cron Worker** | the program that wakes up every minute and does the checking |
| **D1** | Cloudflare's database, where everything is stored |
| **Finding** | a security problem, such as an exposed file, open until it is fixed |
| **Heartbeat** | the "I ran" signal a scheduled job sends |
| **Incident** | a confirmed problem with a start and, later, an end |
| **Maintenance** | a time when a site is checked but its alerts are held back |
| **Outbox** | the queue of alerts waiting to be sent |
| **Tick** | one run of the Cron Worker, once a minute |
| **Uptime** | the share of time a site was working |

**Next:** the [user guide](user-guide.md), [deployment](deployment.md), or the [architecture](architecture.md).
