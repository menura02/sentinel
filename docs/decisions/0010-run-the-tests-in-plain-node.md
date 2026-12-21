[Documentation](../README.md) › [Decisions](README.md) › 0010

# 0010: Run the tests in plain Node

**Status:** accepted

## Context

Tests can run in a simulated Workers environment or in plain Node.

## Decision

Use Vitest in plain Node, with the real migrations on Node's built-in SQLite and small stand-ins for the rest.

## Consequences

- **Gain:** The whole suite takes seconds.
- **Cost:** Differences to the real runtime can slip through. CI therefore also bundles the code and applies the migrations with Wrangler.
