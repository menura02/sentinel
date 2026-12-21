[Documentation](../README.md) › [Decisions](README.md) › 0005

# 0005: Store secret names, never values

**Status:** accepted

## Context

Channels and integrations need credentials, and the database is read by the dashboard.

## Decision

Keep values in Wrangler secrets. The database holds the name, and each feature accepts only names with its own prefix.

## Consequences

- **Gain:** Neither a database leak nor an API bug reveals a credential.
- **Cost:** Adding a channel takes two steps: set the secret, then add the channel.
