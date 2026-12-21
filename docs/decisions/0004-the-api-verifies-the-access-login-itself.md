[Documentation](../README.md) › [Decisions](README.md) › 0004

# 0004: The API verifies the Access login itself

**Status:** accepted

## Context

Cloudflare Access already protects the dashboard, but one wrong setting could leave the API open.

## Decision

Every handler checks the signed Access token itself, and refuses everything until Access is configured.

## Consequences

- **Gain:** A mistake in the Access setup does not expose data.
- **Cost:** Local use of the API needs a valid token.
