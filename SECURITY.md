# Security policy

## Reporting a vulnerability

Please do not describe a vulnerability in a public issue. Use **Report a vulnerability** on the repository's [Security page](https://github.com/menura02/sentinel/security). If that button is not there, open an issue that only asks for a private contact, without any details.

Helpful to include: what an attacker could do, the steps to reproduce it, and the commit you tested.

## Supported versions

Only the latest state of the `main` branch receives fixes.

## Scope

In scope: the dashboard, its API, the customer and public status pages, the heartbeat endpoint, the worker, and the setup script. Out of scope: Cloudflare itself, the sites someone monitors, and attacks that need control of the owner's Cloudflare account.

How Sentinel protects itself is described in the [security design](docs/security.md).

## Responsible use

Run Sentinel's checks only against sites you own or have written permission to test.
