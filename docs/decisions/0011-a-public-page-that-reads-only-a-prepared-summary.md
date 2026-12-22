[Documentation](../README.md) › [Decisions](README.md) › 0011

# 0011: A public page that reads only a prepared summary

**Status:** accepted; extends [0008](0008-customer-status-page-behind-a-login.md)

## Context

Visitors of a site also want to know whether it is down, and they have no account. Decision 0008 left them out, because a public page means a second route without a login next to a database full of findings.

## Decision

Add a page at `/durum` without a login, beside the customer page. The worker writes a small summary every five minutes; the public API returns that summary and queries no other table. No site is on the page until the owner switches it on.

## Consequences

- **Gain:** Findings, addresses and error causes cannot leak through the public route: the row it reads does not contain them.
- **Gain:** A visit costs one database query, however many sites are shown.
- **Cost:** The page can be up to five minutes behind, except when an outage begins or ends: then it is written on the next tick.
- **Cost:** Its visits use the same daily allowance of Pages Functions requests as the dashboard and the heartbeats.
- **Cost:** `/durum` needs one more Access application, with a Bypass policy.
