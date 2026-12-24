[Documentation](README.md) › User guide

# User guide

How to use the dashboard, step by step. It must be [installed](deployment.md) first. The language and theme are chosen at the top right.

> If you see "read only" at the top, you are a viewer: you can look at everything, but the buttons that change things are hidden.

## 1. Set up where alerts go

Go to **Alert channels**. A channel needs a secret that holds its address, which whoever installed Sentinel adds ([how](configuration.md#alert-channels)). Then:

1. Choose the type, give it a name and enter the secret's name.
2. Keep **Default channel** ticked if it should receive the alerts of all sites. Untick it for a channel meant for one client.
3. Press **Send test**. If the message does not arrive, the error is shown.

![Alert channels](images/channels-en.png)

## 2. Add a site

Press **Add site**. Only the name and the address are required.

<img src="images/add-site-en.png" alt="The Add site form" width="420">

| Field | Tip |
|---|---|
| **Check interval** | 5 minutes suits most sites; use 1 minute for critical ones |
| **Expected word** | a word that is always on the page, such as "Add to cart"; catches broken pages that still answer "OK" |
| **Error word** | a word that must not appear, such as "Database error" |
| **API check** | for addresses that return data instead of a page ([details](monitoring.md#api-checks)) |
| **Alert channels** | pick some to send this site's alerts *only* there |
| **What customers can see** | used by the [status page](#7-share-with-a-customer) |
| **Public status page** | shows the site to everyone at `/durum`, availability only ([details](monitoring.md#public-status-page)) |
| **Optional checks** | switch off the exposed file scan or the request made as a search engine |

## 3. Read a site card

![Dashboard with four example sites](images/dashboard-en.png)

| On the card | Meaning |
|---|---|
| **A–F** | security grade, updated once a day ([how it is calculated](security-checks.md#security-score)) |
| **Up / Down** | the confirmed state; one failed check alone does not change it |
| **Maintenance / Paused** | checked without alerts / not checked at all |
| **Unknown** | not checked yet |
| red labels, such as **Needs review (1)** | something waits for you |

A new site fills in gradually: the first check comes within a minute or two, the daily checks during the first day.

## 4. See the history

Click the site's name.

![Site detail page with response chart, uptime bars and incidents](images/site-detail-en.png)

The page shows the last 24 hours of response times, 30 days of uptime, every incident, and every item behind the grade with its result and how to fix it. **p95** means that 95 % of requests were at least this fast. The CSV links download up to 30 days.

The menu above each chart changes its period: up to 90 days of response times, and up to a year of uptime. Response times reach back only as far as check records are kept (30 days unless you extend it under **Alert and history settings**), and longer periods fill up as data is collected. They are read when you pick them, not every minute.

**Incident history** at the top of the site list shows the outages and security problems of all sites, with a chart and filters for period, site, severity and type.

## 5. React to an alert

```mermaid
flowchart TD
    al([An alert arrives]) --> k{{What kind?}}
    k -- Down --> d[Open the site yourself.<br/>Check hosting, DNS, recent changes]
    k -- New script, DNS record<br/>or certificate --> q{{Did you or your team<br/>make this change?}}
    q -- yes --> ap[Approve it in the<br/>site's dialog]
    q -- no --> hk[Treat it as a break-in:<br/>change passwords, check the site,<br/>then remove the entry]
    k -- Exposed file --> ex[Block the file, then replace every<br/>password and key it contained]
    k -- Vulnerable library --> li[Update the library to<br/>the version in the alert]
    k -- Expiring soon --> re[Renew it]
    k -- Heartbeat late --> jb[Check the job on your server]
```

**Scripts**, **DNS** and **Certificates** on the site card open the lists to review. Approve only what you recognise.

## 6. Avoid alerts during planned work

- **Right now:** press **Start maintenance** on the card, and **End maintenance** afterwards.
- **In advance:** add a window under **Scheduled maintenance**, once, daily or weekly, for one site or all of them.

The site is still checked; only the alerts are held back. Heartbeat and port alerts are not affected.

## 7. Share with a customer

1. Allow the customer's email address in the status page's Access application ([setup](deployment.md#3-protect-the-dashboard-with-cloudflare-access)).
2. Under **Customers**, add them with the same address and tick their sites.
3. In each site's form, choose what they may see.

They sign in at `/status` with a code sent by email and see only this:

![Customer status page with two sites](images/status-page-en.png)

## 8. Watch your own jobs

For backups and other scheduled jobs, add a **heartbeat** with how often the job runs and a grace period. Copy the address straight away, **it is shown only once**, and call it at the end of the job:

```bash
./backup.sh && curl -fsS https://<your-dashboard>/hb/<token>
```

![Heartbeats: one late, one on time](images/heartbeats-en.png)

## Other sections

- **Port monitors:** mail servers, databases and other services that are not websites ([details](monitoring.md#tcp-port-monitors)).
- **Integrations:** Search Console, Brevo, email DNS, domain expiry and more ([details](integrations.md)).
- **Second-location confirmation:** asks probes elsewhere before reporting an outage ([details](monitoring.md#second-location-confirmation)).
- **SEO spam keywords:** remove words that belong on your own sites.

## On a phone

The dashboard works in a phone's browser. The menu at the top of the overview jumps to a section; swipe it sideways to see the rest. On a chart, tap or drag sideways to read a value, and tap elsewhere to close it.

## Questions

**My site is down but there is no alert yet.** An outage is confirmed after two failed checks in a row, so with a 5-minute interval it takes 5 to 10 minutes. Use a 1-minute interval for critical sites.

**Alerts come in the wrong language.** Their language is separate from the dashboard's. Choose it under **Alert and history settings**.

**The grade did not change after I fixed something.** The checks behind it and the grade itself run once a day.
