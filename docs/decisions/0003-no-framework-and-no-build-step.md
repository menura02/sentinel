[Documentation](../README.md) › [Decisions](README.md) › 0003

# 0003: No framework and no build step

**Status:** accepted

## Context

The interface is a small set of lists and forms.

## Decision

Write plain HTML, CSS and JavaScript modules, with types in JSDoc comments.

## Consequences

- **Gain:** What is in the repository is what runs in the browser.
- **Gain:** No front-end dependencies to update.
- **Cost:** Rendering code is longer than with a framework.
