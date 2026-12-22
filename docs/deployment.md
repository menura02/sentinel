[Documentation](README.md) › Deployment

# Deployment

From nothing to a running, protected dashboard. Everything fits in Cloudflare's free plan.

```mermaid
flowchart LR
    p[1 · Prerequisites] --> d[2 · Deploy] --> a[3 · Protect with<br/>Cloudflare Access] --> c[4 · Add an<br/>alert channel] --> s[5 · Add your<br/>first site]
    style a stroke-width:3px
```

> Step 3 is not optional: until it is done, every API request is refused and the dashboard shows nothing.

## 1. Prerequisites

- a free Cloudflare account
- a way to be alerted, for example a Telegram bot (create one with @BotFather)
- for email alerts, a domain with Cloudflare Email Routing enabled
- for option B only, Node.js 22.13 or later

## 2. Deploy

### Option A: GitHub Actions (no local tools)

1. Fork this repository.
2. In Cloudflare, create an API token with **Workers Scripts: Edit**, **D1: Edit** and **Cloudflare Pages: Edit**, and note your account ID.
3. In your fork, open **Settings → Secrets and variables → Actions** and add:
   - `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
   - `SENTINEL_WORKER_SECRETS` (optional), a JSON object such as `{"TELEGRAM_BOT_TOKEN":"…","ALERT_EMAIL_FROM":"alerts@example.com","ALERT_TELEGRAM_OPS":"<chat id>","WATCHDOG_URL":"https://hc-ping.com/<uuid>"}`
   - `SENTINEL_PANEL_SECRETS` (optional, after step 3), `{"ACCESS_TEAM_DOMAIN":"https://<team>.cloudflareaccess.com","ACCESS_AUD":"<audience tag>","STATUS_ACCESS_AUD":"<status page audience tag>"}`
4. Open **Actions → Deploy → Run workflow**. It runs the tests, creates the D1 database, applies the migrations, deploys the cron worker and the dashboard, and uploads the secrets. Running it again is safe. To deploy on every push to `main`, add the repository variable `SENTINEL_AUTO_DEPLOY` = `true`.

### Option B: from your computer

```sh
npm ci
npx wrangler login
npm run setup
```

`npm run setup` does the same steps as the workflow and writes the database id into both `wrangler.toml` files. Secrets can be passed the same way, for example `SENTINEL_WORKER_SECRETS='{"TELEGRAM_BOT_TOKEN":"…"}' npm run setup`, or set one by one with `npx wrangler secret put <NAME>` in `apps/worker` and `npx wrangler pages secret put <NAME> --project-name sentinel-panel`.

### What the setup does

```mermaid
flowchart TD
    db[Create the D1 database<br/>if it does not exist] --> mig[Apply the migrations] --> w[Deploy the cron worker] --> ws[Upload the worker secrets] --> pg[Create the Pages project<br/>if it does not exist] --> ps[Upload the dashboard secrets] --> pd[Deploy the dashboard]
```

The worker comes before the dashboard because the dashboard's service binding points at it. Every step checks what already exists, so running it again is also how you **update**.

## 3. Protect the dashboard with Cloudflare Access

One host, four areas, up to four Access applications:

```mermaid
flowchart LR
    you([You and your team]) --> A1[Application 1<br/>whole host<br/>allow: your emails] --> dash[Dashboard and /api]
    jobs([Your jobs]) --> A2[Application 2<br/>/hb/*<br/>bypass] --> hb[Heartbeats]
    cust([Customers]) --> A3[Application 3, optional<br/>/status<br/>allow: customer emails] --> st[Status page]
    vis([Everyone]) --> A4[Application 4, optional<br/>/durum<br/>bypass] --> pub[Public page]
```

1. In **Zero Trust → Access → Applications**, add a self-hosted application for `sentinel-panel.pages.dev` (and your custom domain, if any) with a policy that allows only your email address.
2. Add a second application for the path `/hb/*` on the same host with a **Bypass** policy for everyone, so your jobs can send heartbeats.
3. Copy the first application's **Audience (AUD) tag** and your team domain into `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN`, then run the deploy again (or use `wrangler pages secret put`).
4. *(Optional, for the customer status page)* Add a third application for the path `/status` on the same host, with the **One-time PIN** login method and a policy that allows your customers' email addresses. Put its Audience tag in `STATUS_ACCESS_AUD`. Then add each customer in the dashboard's **Customers** section with the same email address. Until `STATUS_ACCESS_AUD` is set, the status API refuses every request.

5. *(Optional, for the [public status page](monitoring.md#public-status-page))* Add an application for the path `/durum` on the same host with a **Bypass** policy for everyone. Check that its path is exactly `/durum`: a Bypass on the whole host would open the dashboard page (its API would still refuse). Until you add it, visitors see the login instead of the page.

Optionally, add Cloudflare rate limiting rules for `/hb/*` and `/durum/*` as a second line of defence. The free plan counts every request to a Pages Function towards one daily allowance, so a flood on a public path could also slow down the dashboard and the heartbeats.

## 4. Add an alert channel

Store the secret, add the channel, press **Send test**: see [Alert channels](configuration.md#alert-channels). Alerts are in Turkish by default; [switch them to English](configuration.md#settings-in-the-database) if you prefer.

## 5. Add your first site

Follow the [user guide](user-guide.md). The first result appears within a minute or two; the daily checks fill in over the first day.

## Checking that it works

- The dashboard loads after login, without a red "worker" banner.
- The test message arrives.
- Opening the dashboard address in a private window shows the Access login, not the dashboard.
- If you use the public page, opening `/durum` in a private window shows it without a login.
