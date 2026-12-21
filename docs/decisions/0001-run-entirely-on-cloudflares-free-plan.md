[Documentation](../README.md) › [Decisions](README.md) › 0001

# 0001: Run entirely on Cloudflare's free plan

**Status:** accepted

## Context

A monitor for a handful of sites should not cost anything or need a server to maintain.

## Decision

Use Workers, Pages, D1 and Access, and treat the free plan's limits as hard limits in the design.

## Consequences

- **Gain:** No server to patch and no bill.
- **Gain:** The database, login and scheduler come from one place.
- **Cost:** Work must be cut into small pieces ([budgets](../architecture.md#living-within-the-free-plan)).
- **Cost:** Tied to one provider.
