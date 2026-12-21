# SEO Site Monitor

This monitor checks a website every 10 minutes and sends an email when something important for SEO changes. Examples are a page that returns 404, a page that becomes `noindex`, or a canonical URL that points somewhere else.

It runs on GitHub Actions, but does not depend on it. `npm run check` does one complete check and works with any scheduler.

**Contents**

- [What it does](#what-it-does)
- [What an alert looks like](#what-an-alert-looks-like)
- [Results from real runs](#results-from-real-runs)
- [Run it locally](#run-it-locally)
- [Run it on GitHub](#run-it-on-github)
- [Point it at another site](#point-it-at-another-site)
- [Settings](#settings)
- [What it checks and why](#what-it-checks-and-why)
- [How it decides that something changed](#how-it-decides-that-something-changed)
- [What it ignores on purpose](#what-it-ignores-on-purpose)
- [Why every 10 minutes?](#why-every-10-minutes)
- [Why are H1 wording changes only logged?](#why-are-h1-wording-changes-only-logged)
- [Known limits](#known-limits)
- [How to stop it](#how-to-stop-it)
- [How to read the logs](#how-to-read-the-logs)
- [Development](#development)

## What it does

```text
Scheduler (GitHub Actions, or any other)
    |
    v
1. Read      robots.txt, the sitemap files, then every page, one request at a time
    |
    v
2. Compare   with the last confirmed state
    |
    |-- nothing differs ----------> save the run log, done
    v
3. Confirm   wait 60 seconds, then fetch what differs again
    |
    v
4. Save      state, events, and the alert in the outbox
    |
    v
5. Send      one email with all alerts, then mark them as sent
```

The list of pages comes from `/sitemap.xml`. The monitor also keeps checking every page that was in the sitemap before, so a page cannot leave the checks by leaving the sitemap.

The state is stored as readable JSON files. On GitHub they are on a separate `data` branch, so the Git history of that branch shows how the site changed over time.

## What an alert looks like

Every alert has the full URL, what changed, the old value, the new value and the UTC time of detection. A problem found at the first check has no old value, and the email says so.

**This is a made-up example.** It shows the real email format, but the page and the change are not real:

```text
Subject: [Critical] /example-page is now noindex (meta tag)

SEO Site Monitor report for https://example.com/
1 item. Highest severity: Critical.

1. [Critical] /example-page is now noindex (meta tag)
   URL:       https://example.com/example-page
   Field:     Robots (meta tag)
   Old value: index, follow
   New value: noindex
   Severity:  Critical
   Detected:  2026-01-15 09:14:22 UTC

All times are UTC. Sent by SEO Site Monitor.
```

## Results from real runs

The run log and the alerts are on the [`data` branch of engelskaya/seo-site-monitor](https://github.com/engelskaya/seo-site-monitor/tree/data). The files for the monitored site are in [this folder](https://github.com/engelskaya/seo-site-monitor/tree/data/tripasia-test-site-974959403130.asia-southeast1.run.app-c5975a28):

- **Run log:** `runs-YYYY-MM.jsonl`, one line for every run
- **Alerts:** the [`outbox/`](https://github.com/engelskaya/seo-site-monitor/tree/data/tripasia-test-site-974959403130.asia-southeast1.run.app-c5975a28/outbox) folder, one file for every run that found something to report, with the time the email was sent
- **All events:** [`events.jsonl`](https://github.com/engelskaya/seo-site-monitor/blob/data/tripasia-test-site-974959403130.asia-southeast1.run.app-c5975a28/events.jsonl), including changes that were only logged

The first GitHub run creates this branch, so the links do not work before that run. The `outbox/` folder and `events.jsonl` appear when there is something to put in them. After that, the branch updates by itself: every completed check adds its results. Nothing on it is written by hand.

## Run it locally

You need Node.js 22 or newer (GitHub uses the version in `.nvmrc`) and Docker for [Mailpit](https://mailpit.axllent.org/). Mailpit is a local mail server that catches emails and shows them in the browser, so nothing is really sent.

1. Install the packages and create the settings file:

   ```sh
   npm ci
   cp .env.example .env
   ```

2. Edit `.env`. With Mailpit, any address works:

   ```sh
   SITE_URL=https://tripasia-test-site-974959403130.asia-southeast1.run.app/
   ALERT_TO=alerts@example.com
   ALERT_FROM=monitor@example.com
   ```

   `SMTP_HOST=localhost` and `SMTP_PORT=1025` are already set for Mailpit. Leave `SMTP_USER` and `SMTP_PASS` empty.

3. Start Mailpit in a second terminal, then open <http://localhost:8025>:

   ```sh
   docker run --rm -p 1025:1025 -p 8025:8025 axllent/mailpit
   ```

4. Check the settings and send a test email:

   ```sh
   npm run check-settings
   npm run test-email
   ```

5. Run a check:

   ```sh
   npm run check
   ```

The first check saves the starting state and reports problems that already exist. Run it again later to detect changes. State and logs are written to `./state`.

| Command | What it does |
|---|---|
| `npm run dry-run` | Reads the site once and prints a table of all pages. Saves nothing and sends nothing. |
| `npm run check` | One complete check, including the email |
| `npm run check -- --detect-only` | The same check, but leaves the email in the outbox. Needs no mail settings. |
| `npm run send-pending` | Sends everything that is waiting in the outbox |
| `npm run test-email` | Sends one email that is clearly marked as a test |
| `npm run check-settings` | Checks the settings without making any request |
| `npm run heartbeat -- success` | Calls the heartbeat URL. Use `fail` to report a failure. |

`npm run check` runs once and stops. To repeat it on your own server, start it from cron or another scheduler. Do not let two checks run at the same time with the same state folder.

## Run it on GitHub

1. Put the code in a **public** GitHub repository, on the default branch. GitHub runs schedules only from the default branch.

2. Open **Settings > Secrets and variables > Actions**.

3. On the **Variables** tab, add `SITE_URL`.

4. On the **Secrets** tab, add:

   | Secret | Needed? |
   |---|---|
   | `ALERT_TO` | Yes. Separate several addresses with commas. |
   | `SMTP_HOST` | Yes |
   | `SMTP_PORT` | Yes. Usually `587` or `465`. |
   | `SMTP_USER`, `SMTP_PASS` | Yes, if your mail server needs a login. Many providers need an app password here. |
   | `ALERT_FROM` | Only if the sender is not `SMTP_USER` |
   | `HEALTHCHECK_URL` | Optional |

5. Open the **Actions** tab and enable workflows if GitHub asks.

6. Choose **Monitor > Run workflow**, tick **Only send a test email**, and run it. Check that the email arrives.

7. Run the workflow again without the tick. This first check creates the `data` branch and sends the first report, if there are problems to report.

After that, the workflow runs by itself at :03, :13, :23, :33, :43 and :53 of every hour. If a setting is missing or wrong, the run stops before it makes any request to the site and names the setting, but never shows its value.

Each run on GitHub works in this order: detect changes, save the state and the outbox to the `data` branch, send the email, then save that it was sent. If the first save fails, no email is sent, and the next run finds the change again.

A run turns red, after the state is saved, in these cases:

- **The email could not be sent.** The alert stays in the outbox and the next run tries again.
- **The mail server rejected some recipients, but not all.** The others got the email, so it is marked as sent and is not sent again. The log and the outbox show only the number of rejected recipients, never an address. Check `ALERT_TO`.
- **An outbox file is damaged.** The file is skipped and named in the log, and all other alerts are still sent. The run stays red until you repair or delete that file on the `data` branch.

Each secret is given only to the workflow steps that need it. `npm ci`, which runs code from other packages, gets none.

### Know when the monitor itself stops

`HEALTHCHECK_URL` is optional. The monitor calls this URL after a good run and `<URL>/fail` after a failed run. It also tries to call `<URL>/fail` when a run is cancelled or reaches the 20-minute limit. GitHub gives such a call only a short time, and none when a run is force-cancelled, so the missing success call is still the safer signal. A service such as [healthchecks.io](https://healthchecks.io/) can then warn you when the calls stop.

## Point it at another site

Change `SITE_URL`: the repository variable on GitHub, or the line in `.env` on your computer. No code change is needed.

Every `SITE_URL` has its own state folder. A new address starts with a fresh first check and is never compared with the old site. If you change back, the monitor continues with the old state.

For a different site, also check these points:

- The site must have a sitemap at `/sitemap.xml`. It can be a normal sitemap or a sitemap index.
- `IGNORE_SELECTORS` should list the parts of the page that change all the time, such as prices.
- `USER_AGENT` should name your own repository, so the site owner knows who is calling.
- A large site needs a longer interval. The interval is the `cron` line in `.github/workflows/monitor.yml`. A GitHub run also stops after 20 minutes (`timeout-minutes`).

## Settings

All settings are environment variables. They are checked at the start of every run. An empty value means "use the default".

| Name | Default | On GitHub | Meaning |
|---|---|---|---|
| `SITE_URL` | none, required | Variable | The site to check |
| `ALERT_TO` | none, required | Secret | Who gets the emails, separated by commas |
| `ALERT_FROM` | `SMTP_USER` | Secret | Sender. Required when there is no `SMTP_USER`. |
| `SMTP_HOST`, `SMTP_PORT` | none, required | Secret | Mail server |
| `SMTP_USER`, `SMTP_PASS` | empty | Secret | Mail login. Set both or neither. With a login, the connection must be encrypted. |
| `USER_AGENT` | `SEO-Site-Monitor/1.0 (+https://github.com/engelskaya/seo-site-monitor)` | Variable | Names the monitor in every request |
| `REQUEST_DELAY_MS` | `1100` | Variable | Shortest time between two request starts. Values below 1000 are rejected. |
| `CONFIRM_DELAY_MS` | `60000` | Variable | Wait before the second look |
| `H1_TEXT_CHANGE` | `log` | Variable | `log` or `email`, for H1 wording changes |
| `CONTENT_DROP_RATIO` | `0.5` | Variable | Alert when the content falls below this share of its normal size |
| `IGNORE_SELECTORS` | `.price,.seats,.live-note,.deal-box,.stamp` | Variable | Parts removed before words are counted. Used for nothing else. |
| `HEALTHCHECK_URL` | empty | Secret | Heartbeat URL |
| `STATE_DIR` | `./state` | Set by the workflow | Where state and logs are saved |

## What it checks and why

Every alert has a severity:

- **Critical:** the page can disappear from search results, or users cannot open it
- **Warning:** something is probably wrong and a person should look
- **Info:** a problem was fixed, or a URL was added to the sitemap

### Main fields

| Field | Sends an email when | Severity |
|---|---|---|
| HTTP status | The page returns 4xx or 5xx, cannot be reached, is in a redirect loop, or redirects to an error | Critical |
| | The page redirects to a working page or to another host, or the redirect target changes | Warning |
| Robots, from the meta tag and the `X-Robots-Tag` header | `noindex` appears | Critical |
| | `nofollow` appears | Warning |
| Canonical URL, from the HTML and the `Link` header | It points to another URL | Critical |
| | It is missing, or there are several different ones | Warning |
| Sitemap | A sitemap file cannot be read | Critical |
| | A URL is removed | Warning |
| | A URL is added | Info |
| Title | The wording changes, or the title is missing | Warning |
| H1 | It is missing or empty, or there is more than one | Warning |

When one of these problems is fixed, you get an Info email. A changed title is always a Warning, even when the old wording returns.

The two robots sources are stored and compared separately, and the email says which one changed. This matters because a `noindex` in the header cannot be seen in the page source. If the sources disagree, search engines follow the most restrictive rule, so a problem in either one is reported.

Changes in rules for one named crawler other than Googlebot, such as Bingbot, are a Warning. So are changes to `nosnippet`, `max-snippet`, `noimageindex` and `unavailable_after`, because they change how a page looks in search results or how long it stays there. `max-snippet:-1` means "no limit", so it is treated like no `max-snippet` at all.

One `X-Robots-Tag` header can hold rules for several crawlers, for example `bingbot: noindex, googlebot: noindex`. This happens when a server or proxy joins repeated headers into one. Each rule is read for the crawler named before it, so the result is the same as with separate headers. A date with a comma in `unavailable_after` is kept in one piece.

### Extra fields

| Field | Sends an email when | Severity | Why it is worth tracking |
|---|---|---|---|
| Content size | The number of words falls below half of the normal size | Critical | A page can return 200 with good tags and still be almost empty, for example after a template or database error. A status check does not see this. |
| JSON-LD | A block becomes invalid, or a type disappears | Warning | Structured data is needed for rich results. It breaks easily, and visitors do not notice. |
| Internal links | No other monitored page links to the page any more | Warning | Search engines find pages and judge their importance through links. A page without links is easy to lose, even when the page itself is fine. |
| Redirect path | See HTTP status | | The final page can look fine while the redirect goes to the wrong place. Every step is saved. |

Recovery sends an Info email for these fields too. For JSON-LD, the email says "problem fixed" only when nothing is left to fix. If one type returns while another is still missing, it names both.

### Only written to the log

- **Meta description:** it does not affect ranking directly, and search engines often write their own text. The change is still useful when you look into a problem later.
- **`robots.txt` and `lastmod`:** useful background, but not a problem by themselves. On the monitored test site, `robots.txt` blocks search engines on purpose.

## How it decides that something changed

1. **It compares meaning, not text.** Each field is turned into a standard form first. For example, `NOINDEX,follow` and `noindex` mean the same, so they are equal. Whole pages are never compared.

2. **The first check is an audit.** It saves the starting state and sends one email with problems that already exist, marked "Already present at first check". They are never called changes. A URL that is added to the sitemap later is checked in the same way. If a page could not be read at first, its problems are marked "Already present at first successful read".

3. **Every change is confirmed.** When something differs, the monitor waits 60 seconds and fetches it again:

   | Second look | Result |
   |---|---|
   | Same new value | Confirmed. The state is updated and the alert is sent. |
   | Old value again | Logged as `transient`, no email |
   | A third value | Logged as `pending`, and checked again in the next run |

   If a field does not settle for 3 runs in a row, you get one "unstable" warning.

   **A page that is down is confirmed even when the error changes.** A failing server often answers 500 once and 503 or nothing the next time. If a working page is unavailable at both looks, you get one Critical alert in the same run, with the error from the second look. While the page stays down:

   | What happens | Result |
   |---|---|
   | The error moves between 5xx codes and "unreachable" | Logged only |
   | The error moves between a 4xx code and 5xx or "unreachable", and both looks agree | One Critical alert |
   | The two looks show different kinds of error | Logged only. No alert, and no "unstable" warning. |
   | The page works again | One Info alert |

4. **One cause gives one alert.** When a page returns 404, its title and H1 are gone too, but you only get the alert about the 404. The last good values are kept and compared again when the page is back.

5. **A broken sitemap does not mean removed pages.** If any sitemap file cannot be read, you get one alert about the file. Its URLs are not reported as removed, and their pages are still checked. If several files fail and one of them works again, you get an Info alert for that file, not a new Critical. While any sitemap file is broken, no URL is reported as removed, not even from a file that works. See [Known limits](#known-limits).

6. **A site-wide failure is one alert.** If more than half of the pages fail in the same way, they are grouped into one alert that lists the URLs. Server errors (5xx) and "unreachable" count as the same way, so an outage with mixed errors is still one alert.

7. **No repeats.** An alert is sent when something changes, not in every run while the problem stays.

8. **A slow drop cannot hide.** Content size is compared with the normal size, not with the last check. The normal size can grow, after two runs with more words, but it never shrinks.

9. **Link counts must be reliable.** If a page that may link to the target could not be read in this run, "no internal links" is not reported.

10. **An alert cannot get lost.** It is saved in the outbox before the state and before the email is sent. If sending fails, the next run tries again. If the mail server accepts at least one recipient, the alert counts as sent.

A failed request (network error, timeout, 429 or 5xx) is repeated up to 2 times before it counts as a failure. If the server says how long to wait, the monitor respects this, up to 30 seconds. There is one exception: after 3 pages in a row gave no answer at all, the next pages are tried only once, until a page answers again. This keeps a run short when the whole site is down. A failure is still looked at a second time before it is reported.

## What it ignores on purpose

These differences never send an email:

- Prices, seats left, visitor counts, card order, the "deal of the hour", nonces, build numbers, request IDs and the "Page generated" time. They change on every request.
- Order, upper case and spaces in robots rules. A missing robots tag is the same as `index, follow`, and `none` is the same as `noindex, nofollow`.
- A canonical URL written as a relative or an absolute address, when the target is the same. A trailing slash, upper or lower case in the path, and the query string do count as differences.
- Extra spaces and HTML entities in titles and H1s
- The order of URLs in the sitemap, and `lastmod`
- New wording in the meta description
- New wording in an H1, with the default setting
- Longer content, or content that shrinks but stays above the limit
- New JSON-LD types, and text changes inside JSON-LD
- Changes in the number of internal links, as long as at least one is left
- One failed request that works when it is repeated
- A page that is already reported as down and only changes between 5xx codes and "unreachable"
- `max-snippet:-1`, which means "no limit"

Most of the differences that can matter later are still written to the log.

## Why every 10 minutes?

I chose 10 minutes as a balance between catching changes quickly and being polite to the site.

- **Fewer missed changes.** The site changes every few hours, day and night. A change that appears and is reverted between two checks cannot be seen, so a short interval lowers that risk.
- **Low load.** The site has 13 pages. One check makes about 17 requests, one at a time and more than a second apart. That is about 2,450 requests a day.
- **Room for skipped runs.** GitHub can delay or skip scheduled runs. If one check is skipped, the gap is about 20 minutes. With hourly checks it would be two hours.
- **Why not faster?** The site changes every few hours, so checking every minute would add load with little benefit. GitHub's shortest schedule is 5 minutes.

This is more frequent than I would use on a large real site. There I would check key pages hourly and the rest daily, and run an extra check after each release.

## Why are H1 wording changes only logged?

By default, the monitor emails when an H1 disappears or a second one appears, because these are clear structural problems. A wording change is often a normal content edit, so it is recorded in the log with the old and new value but does not send an email.

The trade-off is that a wrong but valid-looking H1 will not trigger an email. Set `H1_TEXT_CHANGE=email` to be alerted about wording changes too.

## Known limits

- **Short changes can be missed.** A change that appears and is reverted between two checks is not seen.
- **GitHub can be late.** Scheduled runs can be delayed or skipped, mostly at busy times. The schedule avoids the start of the hour to lower this risk.
- **No JavaScript.** The monitor reads the HTML that the server sends. Tags or text added later by JavaScript are not seen.
- **One location.** Each check comes from one place. Problems in only one country, or pages that differ by country, can be missed.
- **Public logs.** In a public repository, everyone can read the workflow logs and the `data` branch, including the problems found on the site. The monitor does not write email addresses or passwords to them.
- **A rare duplicate email.** If a run crashes after the email is sent but before this is saved, the next run sends the alert again. A duplicate is better than a lost alert.
- **Forks start switched off.** GitHub does not run schedules in a fork until you enable them on the **Actions** tab.
- **Schedules can switch off.** GitHub disables schedules in a public repository after 60 days without repository activity. Enable the workflow again on the **Actions** tab. A heartbeat helps you notice this.
- **Removals wait for a complete sitemap.** While any sitemap file cannot be read, a URL that is removed from another, working sitemap file is not reported. It is reported in the first run after all files can be read again. If a file stays broken for a long time, the removal stays unreported for that time. You do get the Critical alert about the broken file.
- **Only pages from the sitemap.** A page that was never in the sitemap is not checked.
- **Thin pages at the start.** Content size is compared with the first good check. If a page is already almost empty then, this is not reported.
- **Pages shortened on purpose.** If a page is cut to below half of its normal size on purpose, you get one alert. The normal size stays the same, so a further drop is only logged and not reported by email until the page recovers to at least half of its normal size.
- **Known advisories in a dependency.** `npm audit` reports three moderate advisories for `css-what` ([1](https://github.com/advisories/GHSA-4x64-245j-54h4), [2](https://github.com/advisories/GHSA-2xp8-p559-r942), [3](https://github.com/advisories/GHSA-9j36-46c5-8qff)), which is installed through `cheerio`. They concern hostile CSS selectors. The selectors in this project are fixed in the code or come from the `IGNORE_SELECTORS` setting, never from the website.

## How to stop it

**On GitHub:** open **Actions > Monitor**, open the menu with the three dots and choose **Disable workflow**. To start again, choose **Enable workflow**. If a run is in progress, open it and choose **Cancel workflow**.

**Locally:** `npm run check` stops by itself. Press `Ctrl+C` to stop it early. If you added it to cron or another scheduler, remove it there.

The saved state is kept. When you start again, the monitor compares the site with the last saved state and reports what is different.

To start fresh, disable the workflow and delete the site's folder on the `data` branch, or in `./state` on your computer. The next check is then a first check. This also deletes the logs in that folder.

## How to read the logs

Each site has its own folder, named after its host and a short code:

| File | Content |
|---|---|
| `runs-YYYY-MM.jsonl` | One line for every run: time, number of pages and requests, and number of alerts |
| `events.jsonl` | One line for every event, with the old value, the new value and the UTC time |
| `outbox/<run>.json` | The alerts of one run. `status` is `pending` or `sent`, and `sentAt` is the time of the email. `rejectedRecipients` is there only when the mail server rejected some recipients, and holds their number. |
| `state.json` | The last confirmed state of every page |

The `type` in `events.jsonl` tells you what happened:

| Type | Meaning |
|---|---|
| `audit` | A problem that was already there at the first check |
| `change` | A confirmed change |
| `unstable` | A field that did not settle for 3 runs |
| `transient` | A difference that was gone at the second look |
| `pending` | Two different new values, checked again in the next run |
| `log` | A change that is only logged |

Events with `"email": true` are sent by email. To see only these, run this command in the site's folder (it needs [jq](https://jqlang.org/)):

```sh
jq -c 'select(.email) | {time, severity, summary}' events.jsonl
```

To see the runs where something was reported:

```sh
jq -c 'select(.alerts.critical + .alerts.warning + .alerts.info > 0) | {startedAt, alerts}' runs-*.jsonl
```

On GitHub, the **Actions** tab also shows the full output of every run. Look there first when a run is red. If a run stops before it saves its results, it is visible only there and not in the run log.

## Development

```sh
npm run typecheck
npm run lint
npm test
```

The tests use a small local web server and a local mail server. They never call the monitored site. The **CI** workflow runs the same three commands on every push and pull request.

| Folder | Content |
|---|---|
| `src/fetch` | Request queue, retries and redirects |
| `src/sitemap` | Reading the sitemap files |
| `src/extract` | Reading the SEO fields from a page |
| `src/detect` | Comparing, confirming, severity and grouping |
| `src/alert` | Outbox, email text and SMTP |
| `src/state` | State files and logs |
| `src/cli` | The commands |
| `tests` | Tests, in the same structure |
