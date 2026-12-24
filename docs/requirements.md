[Documentation](README.md) › Requirements

# Requirements

What Sentinel must do and the limits it must stay within. This page describes the product as built; planned work is in the [roadmap](roadmap.md).

## Goals

1. Tell the owner about an outage quickly, without false alarms.
2. Notice the outside signs of a compromised site.
3. Give clients a view of their own sites, and only those.
4. Cost nothing to run: stay within Cloudflare's free plan.

**Out of scope:** scanning files on the server, removing malware, and testing sites without permission.

## Who it is for

| Role | Needs |
|---|---|
| **Owner / admin** | manage sites, channels and customers; approve changes; receive alerts |
| **Viewer** | see everything in the dashboard, change nothing |
| **Customer** | see the state of their own sites |
| **Visitor** | see the availability of the sites the owner made public |
| **Scheduled job** | report success or failure with one request |
| **Script** | read or manage data through the API |

```mermaid
flowchart LR
    A([Admin]) --> U1(Manage sites and channels)
    A --> U2(Approve or reject changes)
    A --> U3(Plan maintenance)
    A --> U4(Share sites with customers)
    A --> U5(See status, history and grade)
    V([Viewer]) --> U5
    V --> U6(Export CSV)
    A --> U6
    C([Customer]) --> U7(See own sites on /status)
    P([Visitor]) --> U9(See public sites on /durum)
    J([Scheduled job]) --> U8(Send a heartbeat)
```

## Functional requirements

| ID | Sentinel must… | Details | Code |
|---|---|---|---|
| F1 | check each site every 1, 5, 15, 30 or 60 minutes | [Monitoring](monitoring.md) | `apps/worker/src/tick.js` |
| F2 | confirm an outage and a recovery before alerting | [Reliability](monitoring.md#alert-reliability) | `packages/core/alerts/confirmation.js` |
| F3 | repeat the alert while a site stays down | [Alert rules](monitoring.md#alert-rules) | `packages/core/alerts/reminders.js` |
| F4 | send each alert to a channel at most once | [Delivery](monitoring.md#how-an-alert-is-delivered) | `packages/core/alerts/outbox.js` |
| F5 | check APIs by status code and JSON content | [API checks](monitoring.md#api-checks) | `packages/core/checks/api.js` |
| F6 | check TCP ports | [Ports](monitoring.md#tcp-port-monitors) | `packages/core/ports.js`, `port-job.js` |
| F7 | detect scheduled jobs that did not run | [Heartbeats](monitoring.md#heartbeat-monitoring) | `packages/core/heartbeats.js` |
| F8 | run the daily security checks and give a grade | [Security checks](security-checks.md) | `packages/core/security/` |
| F9 | ask for approval of new or changed page content, DNS records and issuers | [Approval pattern](security-checks.md#the-approval-pattern) | `scripts.js`, `resources.js`, `script-files.js`, `dns.js`, `certs.js` |
| F10 | hold back alerts during maintenance | [Maintenance](monitoring.md#scheduled-maintenance) | `packages/core/maintenance.js` |
| F11 | show each customer only their sites and the shared fields | [Status page](monitoring.md#customer-status-page) | `packages/core/customer-view.js` |
| F12 | email a monthly report per site | [Reports](monitoring.md#reports-and-exports) | `packages/core/reports/monthly.js` |
| F13 | read outside services once a day | [Integrations](integrations.md) | `packages/core/integrations/` |
| F14 | let admins change things and viewers only read | [Roles](configuration.md#team-members-and-roles) | `packages/core/roles.js` |
| F15 | show visitors the availability of chosen sites, and nothing about security | [Public page](monitoring.md#public-status-page) | `packages/core/public-status.js` |
| F16 | keep and chart the history of incidents | [Incident history](monitoring.md#incident-history) | `packages/core/incident-history.js` |

## Quality requirements

| ID | Requirement | How it is ensured |
|---|---|---|
| Q1 | at most 50 outbound requests per tick | budget in `tick.js`, tests |
| Q2 | at most 50 database queries per tick | `query-budget.js`, `query-limit.test.js` |
| Q3 | exactly one cron trigger | CI rule and `test/repo-rules.test.js` |
| Q4 | worker bundle below 3 MiB compressed | `npm run build:check` in CI |
| Q5 | a failing daily job never loses an outage alert | alerts are queued before the jobs run |
| Q6 | no secret in the repository, the database or an API response | design, CI rule, API contract tests |
| Q7 | every API request is authenticated by the API itself | `withAccess`, `withCustomer`, contract tests |
| Q8 | the interface is in Turkish and English, light and dark | [Design system](design-system.md) |
| Q9 | text contrast meets WCAG AA; everything works by keyboard | [Design system](design-system.md#accessibility) |
| Q10 | test coverage stays above the floors | [Testing](testing.md) |
