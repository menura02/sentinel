[Documentation](../README.md) › [Decisions](README.md) › 0007

# 0007: Confirm before alerting

**Status:** accepted

## Context

People ignore a monitor that cries wolf, and all checks come from one location.

## Decision

Retry at once, require two failed checks to open an incident and two good ones to close it. Offer confirmation from a second location as an option.

## Consequences

- **Gain:** Few false alarms.
- **Cost:** An outage is reported one interval later.
- **Cost:** The second location sends the site's address to a third party, so it is off by default.
