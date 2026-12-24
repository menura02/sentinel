[Documentation](README.md) › Operations

# Operations

Running Sentinel day to day, and what to do when something goes wrong.

## Watching the worker

A monitor that stops is worse than none, because silence looks like good news. Sentinel is watched from two sides:

```mermaid
flowchart LR
    w[Worker] -- records every tick --> db[(D1)]
    db --> b{{Last tick older<br/>than 5 minutes?}}
    b -- yes --> red[Red banner in the dashboard]
    w -- pings every tick --> hc[Outside service<br/>for example healthchecks.io]
    hc -- pings stop --> y([It alerts you])
```

- **Dashboard banner:** red when the last tick is more than 5 minutes old, yellow when a background job failed in the last 24 hours, with the error.
- **Outside watchdog** *(recommended)*: set `WATCHDOG_URL` to the ping address of an outside check with a 1-minute period. It is called after every tick, and `<url>/fail` after a tick in which a job failed. This is the only part that still works when Cloudflare or your alert channels are down.

## Runbook

| Symptom | Likely cause | What to do |
|---|---|---|
| Dashboard loads but shows nothing; API answers `401` | Access secrets missing or wrong | check `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` against the Access application, set them, deploy again |
| Status page refuses everyone | `STATUS_ACCESS_AUD` not set | set the third application's audience tag |
| Customer logs in but has no access | address not added, or spelled differently | add it under **Customers**, the same as in the Access policy |
| Red banner: worker stopped | deploy failed, or trigger missing | in the Cloudflare dashboard, check the worker's **Triggers** and **Logs**; run the deploy again |
| Yellow banner: a job failed | an outside service is unreachable, or a bug | read the error; one-off network errors clear by themselves, a repeated one needs a look at the logs |
| Test message fails with `missing_secret` | the secret is not set on the worker, or its name differs | `npx wrangler secret list` in `apps/worker` |
| Test email fails | recipient not verified | verify it in Cloudflare Email Routing |
| No alerts, although a site is down | maintenance, a window, or no channel | see the query below |
| SSL expiry is missing | crt.sh is busy, or the site is on `*.pages.dev` | wait: a failed lookup is retried after 6 hours |
| Too many outage alerts | unreliable network path, or a slow site | turn on second-location confirmation, or raise **Failed checks in a row before "down"** under **Alert and history settings** |
| Heartbeat answers `429` | pings less than 10 seconds apart | ping once per run |

### Why was an alert not sent?

Every delivery is logged. In `apps/worker`:

```sh
npx wrangler d1 execute sentinel --remote --command \
  "SELECT datetime(ts / 1000, 'unixepoch') AS at_utc, type, status, detail FROM events ORDER BY ts DESC LIMIT 20"
```

| `status` | `detail` | Meaning |
|---|---|---|
| `sent` | | delivered to the channel |
| `suppressed` | `maintenance` | held back by maintenance |
| `suppressed` | `no_channel` | no channel applies: add one or make one the default |
| `failed` | an error | gave up; fix the cause and use **Send test** |

### Live logs

```sh
npx wrangler tail sentinel-worker
```

## Updating

```mermaid
flowchart LR
    pull[Get the new version] --> ci[Checks pass] --> dep[Actions → Deploy → Run,<br/>or npm run setup] --> ver[Banner gone?<br/>Test message arrives?]
```

Migrations are applied before the new code is deployed. They only move forward: there are no "down" migrations.

## Rolling back

1. Return to the previous [worker version](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/) and [Pages deployment](https://developers.cloudflare.com/pages/configuration/rollbacks/), or deploy the previous commit.
2. The database keeps the newer schema. If older code cannot work with it, write a new migration that corrects it.

## Backup and restore

- **Save a copy:** `npx wrangler d1 export sentinel --remote --output sentinel-backup.sql`. The file lists your sites and findings, so store it safely and never commit it.
- **Go back in time:** D1 can restore the database to an earlier minute. See [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) for the commands and how far back your plan reaches. A restore overwrites everything written since.
- **Secrets cannot be read back.** Keep the originals in a password manager.

## Replacing a leaked credential

1. Create a new one at the service, for example with `/revoke` at @BotFather.
2. Overwrite the secret: `npx wrangler secret put <NAME>`.
3. Press **Send test**, then revoke the old one if that did not happen in step 1.

A leaked heartbeat address cannot be changed: delete the heartbeat and create a new one.

## Regular care

| When | What |
|---|---|
| Weekly | review sites marked "Needs review"; merge Dependabot updates |
| Monthly | send a test to each channel; save a database copy |
| When someone leaves | remove them from the Access policy, `PANEL_ADMINS` and the alert groups |
