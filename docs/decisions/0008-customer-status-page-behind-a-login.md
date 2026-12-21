[Documentation](../README.md) › [Decisions](README.md) › 0008

# 0008: Customer status page behind a login

**Status:** accepted

## Context

The first plan had a public status page and a badge. That would have needed a second public route, and would have shown every client's sites to everyone.

## Decision

Give customers their own login through a separate Access application. Each sees only their sites, and the owner chooses the fields per site.

## Consequences

- **Gain:** The heartbeat endpoint stays the only public route.
- **Gain:** A customer's login never opens the dashboard.
- **Cost:** Visitors cannot see the status without an account.
