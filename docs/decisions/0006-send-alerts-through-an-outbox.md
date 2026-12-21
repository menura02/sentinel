[Documentation](../README.md) › [Decisions](README.md) › 0006

# 0006: Send alerts through an outbox

**Status:** accepted

## Context

A tick can fail between noticing an outage and sending the alert, and a channel can be unreachable.

## Decision

Queue alerts in the database first, under a unique key, and send them at the end of the tick. Retry temporary failures with growing pauses.

## Consequences

- **Gain:** An alert survives a crash and is not sent twice to the same channel.
- **Gain:** Alerts are stored before daily jobs run.
- **Cost:** A few more queries per tick.
