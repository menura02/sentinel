[Documentation](../README.md) › [Decisions](README.md) › 0002

# 0002: One cron trigger, work spread over ticks

**Status:** accepted

## Context

The free plan allows five cron triggers per account and 50 requests per run, but there are many daily jobs.

## Decision

Use one trigger that fires every minute. Each tick checks the sites that are due, then runs the daily jobs that still fit. The list of jobs starts one place later every minute.

## Consequences

- **Gain:** Leaves four triggers for the owner's other projects.
- **Gain:** A failing job is retried on a later tick.
- **Cost:** The exact time of a daily check cannot be chosen.
- **Cost:** Every new job must declare how many queries it uses.
