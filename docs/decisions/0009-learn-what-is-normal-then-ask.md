[Documentation](../README.md) › [Decisions](README.md) › 0009

# 0009: Learn what is normal, then ask

**Status:** accepted

## Context

Scripts, DNS records and certificates differ from site to site, so no fixed list of "bad" values works.

## Decision

Approve the first scan automatically and hold anything new for review. Watch a script file only after seven unchanged daily scans.

## Consequences

- **Gain:** Works without setup.
- **Cost:** A site that is already compromised when added is learned as normal. Other checks, such as SEO spam and exposed files, do not depend on a baseline.
