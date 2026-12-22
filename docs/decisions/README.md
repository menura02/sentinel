[Documentation](../README.md) › Decisions

# Architecture decisions

Short records of the choices that shaped Sentinel: the situation, the decision, and what it costs. Read them before proposing to change one.

```mermaid
flowchart LR
    free[0001 Free plan] --> cron[0002 One cron trigger]
    free --> build[0003 No build step]
    cron --> outbox[0006 Outbox]
    outbox --> confirm[0007 Confirm first]
    access[0004 API checks the login] --> cust[0008 Customer login]
    cust --> pub[0011 Public page]
    access --> secrets[0005 Secret names only]
```

| No. | Decision | Status |
|---|---|---|
| 0001 | [Run entirely on Cloudflare's free plan](0001-run-entirely-on-cloudflares-free-plan.md) | accepted |
| 0002 | [One cron trigger, work spread over ticks](0002-one-cron-trigger-work-spread-over-ticks.md) | accepted |
| 0003 | [No framework and no build step](0003-no-framework-and-no-build-step.md) | accepted |
| 0004 | [The API verifies the Access login itself](0004-the-api-verifies-the-access-login-itself.md) | accepted |
| 0005 | [Store secret names, never values](0005-store-secret-names-never-values.md) | accepted |
| 0006 | [Send alerts through an outbox](0006-send-alerts-through-an-outbox.md) | accepted |
| 0007 | [Confirm before alerting](0007-confirm-before-alerting.md) | accepted |
| 0008 | [Customer status page behind a login](0008-customer-status-page-behind-a-login.md) | accepted, extended by 0011 |
| 0009 | [Learn what is normal, then ask](0009-learn-what-is-normal-then-ask.md) | accepted |
| 0010 | [Run the tests in plain Node](0010-run-the-tests-in-plain-node.md) | accepted |
| 0011 | [A public page that reads only a prepared summary](0011-a-public-page-that-reads-only-a-prepared-summary.md) | accepted |

## Adding one

Copy an existing record, take the next number and add it to the table. Do not rewrite an accepted record when a decision changes: add a new one, and set the old one's status to "replaced by" with a link.
