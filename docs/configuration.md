[Documentation](README.md) › Configuration

# Configuration

Sentinel is configured in three places:

```mermaid
flowchart LR
    ws[[Worker secrets<br/>tokens, addresses, keys]] --> worker[Cron Worker]
    ps[[Pages secrets<br/>login settings]] --> panel[Dashboard]
    db[(D1: settings table<br/>sites, channels…)] --> worker
    db <--> panel
```

Secrets are never written to the repository, the database or an API response. The database stores only the *name* of a secret.

## Worker secrets

Set with `npx wrangler secret put <NAME>` in `apps/worker`, or together through `SENTINEL_WORKER_SECRETS` (see [Deployment](deployment.md)).

| Secret | Needed for | Value |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Telegram | bot token from @BotFather |
| `ALERT_EMAIL_FROM` | email | sender address on your Email Routing domain |
| `ALERT_*` | each channel | chat id, address, webhook URL, topic URL or user key |
| `ALERT_*_SIGNING_KEY` | signed webhooks *(optional)* | key for the HMAC signature |
| `ALERT_*_TOKEN` | protected ntfy topics *(optional)* | ntfy access token |
| `ALERT_*_EMERGENCY` | Pushover *(optional)* | `1` repeats outage alerts until acknowledged |
| `PUSHOVER_APP_TOKEN` | Pushover | application token |
| `CHECK_*` | API checks *(optional)* | full `Authorization` header value |
| `BREVO_*`, `GSC_*`, `HIBP_*`, `GOOGLE_*` | [integrations](integrations.md) | that service's credential |
| `CF_ACCOUNT_ID`, `CF_BROWSER_TOKEN` | screenshot on failure *(optional)* | account id, API token with the Browser Rendering edit permission |
| `WATCHDOG_URL` | outside watchdog *(optional)* | ping URL, for example from healthchecks.io |
| `GLOBALPING_TOKEN` | second location *(optional)* | raises the hourly limit from 250 to 500 tests |
| `SPAMHAUS_DQS_KEY` | Spamhaus blocklists *(optional)* | free Data Query Service key |

## Dashboard secrets

Set with `npx wrangler pages secret put <NAME> --project-name sentinel-panel`, or through `SENTINEL_PANEL_SECRETS`.

| Secret | Value |
|---|---|
| `ACCESS_TEAM_DOMAIN` | `https://<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | audience tag of the dashboard's Access application |
| `STATUS_ACCESS_AUD` | audience tag of the status page's Access application *(optional)* |
| `PANEL_ADMINS` | who may change things; see [Team members and roles](#team-members-and-roles) *(optional)* |

## Settings in the database

| Key | Default | Meaning | Where to change it |
|---|---|---|---|
| `language` | `tr` | language of alert messages: `tr` or `en` | dashboard |
| `fail_confirm_count` | `2` | failed checks before an outage is confirmed (1 to 10) | dashboard |
| `recover_confirm_count` | `2` | successful checks before it is closed (1 to 10) | dashboard |
| `reminder_first_min` | `30` | minutes until the first "still down" (5 to 1440) | dashboard |
| `reminder_repeat_min` | `120` | minutes between later reminders (15 to 10080) | dashboard |
| `checks_retention_days` | `30` | days each check's result is kept (30 to 365) | dashboard |
| `second_location` | off | confirm outages from elsewhere | dashboard |
| `spam_keywords` | built-in list | phrases for the SEO spam check | dashboard |
| `slow_threshold_ms` | `1500` | response time above which a check is slow (up to 9500); `0` switches the alert off | dashboard |
| `slow_confirm_count` | `3` | slow checks before the alert, and fast ones before it is resolved (1 to 10) | dashboard |

Most are in the dashboard under **Alert and history settings**. Any of them can also be changed without the dashboard; for example, to keep check rows for 60 days, run this in `apps/worker`:

```sh
npx wrangler d1 execute sentinel --remote --command "UPDATE settings SET value = '60' WHERE key = 'checks_retention_days'"
```

Keeping check rows longer uses more of the database's free storage. The response time chart can show up to 90 days, as far as rows are kept; CSV files cover 30 days either way. With more than 31 days, the monthly report's response times cover the whole month. After you shorten the period, old rows are deleted for good, a portion every hour, so it can take days until all are gone. Incidents and daily uptime counts are kept separately.

The dashboard's own language and theme are chosen in its top bar and remembered in each browser.

## Alert channels

First store the secret, then add a channel with that secret's name in the dashboard and press **Send test**.

![The alert channels section with a Telegram, an email and a Pushover channel](images/channels-en.png)

- **Telegram:** set `TELEGRAM_BOT_TOKEN`, send any message to your bot, and put your chat id in a secret such as `ALERT_TELEGRAM_OPS`. In the dashboard, add a Telegram channel with that secret name and press **Send test**.
- **Email:** set `ALERT_EMAIL_FROM` to an address on your Email Routing domain. On the free plan, each recipient must be a verified destination address in Email Routing. Put the recipient in a secret such as `ALERT_EMAIL_OPS` and add an email channel for it.

- **Slack:** create an [incoming webhook](https://api.slack.com/messaging/webhooks) for a channel, put its URL (`https://hooks.slack.com/services/…`) in a secret such as `ALERT_SLACK_OPS` and add a Slack channel for it.
- **Discord:** in the Discord channel's settings, open **Integrations → Webhooks**, create one, put its URL (`https://discord.com/api/webhooks/…`) in a secret such as `ALERT_DISCORD_OPS` and add a Discord channel. Mentions such as `@everyone` in a site name never ping anyone.
- **Webhook:** any https endpoint, for example an automation tool or your own service. Put the URL in a secret such as `ALERT_WEBHOOK_OPS`. Sentinel posts JSON:

  ```json
  { "source": "sentinel", "type": "down", "subject": "[Sentinel] Down: Shop", "text": "…",
    "site": { "name": "Shop", "url": "https://shop.example" }, "incident_id": 7,
    "data": { "cause": "http_503" }, "sent_at": "2026-01-01T12:00:00.000Z" }
  ```

  To verify that a request came from Sentinel, also set `ALERT_WEBHOOK_OPS_SIGNING_KEY`. Each request then carries `X-Sentinel-Timestamp` (Unix seconds) and `X-Sentinel-Signature: sha256=<hex>`, the HMAC-SHA256 of `<timestamp>.<raw body>` with that key. Reject requests whose timestamp is more than a few minutes old.

- **ntfy (phone push):** install the [ntfy](https://ntfy.sh) app, subscribe to a hard-to-guess topic, and put the topic URL (`https://ntfy.sh/<topic>`, or a topic on your own ntfy server) in a secret such as `ALERT_NTFY_ME`. For a protected topic, put an access token in `ALERT_NTFY_ME_TOKEN`.
- **Pushover (phone push):** create an application at Pushover and put its token in `PUSHOVER_APP_TOKEN`; put your user or group key in a secret such as `ALERT_PUSHOVER_ONCALL`. Set `ALERT_PUSHOVER_ONCALL_EMERGENCY` to `1` to use emergency priority for outages: Pushover then repeats the alert every 5 minutes for up to an hour until someone acknowledges it on their phone. A Pushover group key sends to everyone in the group, which works as a simple on-call list.

Push alerts carry a priority: outages (down, still down, port down, late or failed heartbeat) go out at the highest priority, which breaks through do not disturb on most phones; security alerts at high priority; recoveries at normal priority; monthly reports quietly. ntfy topics on the public server are readable by anyone who knows the name, so pick a long random one.

Slack, Discord and webhook URLs are credentials: anyone who has one can post to your channel, so they live only in Wrangler secrets and are never shown in the dashboard. Redirects are not followed; 429 and 5xx answers are retried with backoff.

Optionally, add a Cloudflare rate limiting rule for `/hb/*` (and `/durum/*`, if you use the public page) as a second line of defence.

## Team members and roles

To give teammates access, add their email addresses to the dashboard's Access policy. Everyone the policy lets in is an admin until you set the Pages secret `PANEL_ADMINS`: a list of email addresses (and service token Client IDs, see below) separated by commas, spaces or new lines. Once it is set, only those identities can change anything; everyone else is a **viewer** who sees the whole dashboard, including site details and CSV exports, but gets no edit controls, and the API refuses their `POST`, `PUT`, `PATCH` and `DELETE` requests with `403 read_only`.

```sh
npx wrangler pages secret put PANEL_ADMINS --project-name sentinel-panel   # e.g. ops@example.com, dev@example.com
```

The list holds email addresses, so it is a secret and never shown in the dashboard; `GET /api/me` tells the dashboard only the caller's role.
