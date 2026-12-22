# SEO Site Monitor
 
Checks every page in a website's sitemap every 10 minutes and sends an email when something important for SEO changes. It runs on GitHub Actions, but `npm run check` works with any scheduler.
 
Every alert gives the URL, what changed, the old value, the new value and the UTC time of detection.
 
## Real results
 
The monitor has been live since 21 December 2026. Its results are on the [`data` branch](https://github.com/engelskaya/seo-site-monitor/tree/data), which updates by itself. In [the site's folder](https://github.com/engelskaya/seo-site-monitor/tree/data/tripasia-test-site-974959403130.asia-southeast1.run.app-c5975a28):
 
- `outbox/`: the alerts, with the time each email was sent
- `events.jsonl`: every event, including changes that were only logged
- `runs-YYYY-MM.jsonl`: one line for every check
- `state.json`: the last confirmed state of every page
 
## How to run it
 
**On GitHub**
 
1. Put the code on the default branch of a public repository.
2. In **Settings > Secrets and variables > Actions**, add the variable `SITE_URL` and the secrets `ALERT_TO` (addresses separated by commas), `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASS`.
3. Open **Actions > Monitor > Run workflow**. Run it once with **Only send a test email** ticked, then once without.
 
After that, it runs by itself. To stop it, open **Actions > Monitor**, then the menu with three dots, and choose **Disable workflow**.
 
**Locally** (Node.js 22 or newer, and Docker for the test mail server)
 
```sh
npm ci
cp .env.example .env    # set SITE_URL, ALERT_TO and ALERT_FROM
docker run -d --rm -p 1025:1025 -p 8025:8025 axllent/mailpit
npm run check           # emails appear at http://localhost:8025
```
 
`npm run dry-run` prints a table of all pages and saves nothing. `npm test` runs the tests, which never call the live site.
 
**Another site:** change `SITE_URL`. Each site gets its own state and a fresh first check. It needs a sitemap at `/sitemap.xml`. All other settings are explained in [`.env.example`](.env.example).
 
## What it checks
 
| Field | Sends an email when | Severity |
|---|---|---|
| HTTP status | The page fails, or a redirect ends in an error | Critical |
| | It redirects to a working page, or the target changes | Warning |
| Robots meta tag and `X-Robots-Tag` header, compared separately | `noindex` appears | Critical |
| | `nofollow` appears | Warning |
| | Snippet, image or expiry rules change, or rules for another named crawler | Warning |
| Canonical | It points to another URL | Critical |
| | It is missing, or there are several different ones | Warning |
| Sitemap | A sitemap file cannot be read | Critical |
| | A URL is removed / added | Warning / Info |
| Title | The wording changes, or it is missing | Warning |
| H1 | It is missing, or there is more than one | Warning |
 
When a problem is fixed, an Info email is sent.
 
**Extra checks, and why**
 
| Field | Sends an email when | Why |
|---|---|---|
| Content size (Critical) | More than half of the words disappear | A page can return 200 with good tags and still be almost empty |
| JSON-LD (Warning) | It becomes invalid, or a type disappears | Rich results need it, and visitors do not notice when it breaks |
| Internal links (Warning) | No other monitored page links to the page | Search engines find and rank pages through links |
 
## How it decides that something changed
 
- **It compares meaning, not text.** `NOINDEX,follow` and `noindex` are equal. Whole pages are never compared.
- **It looks twice.** When something differs, it waits 60 seconds and fetches it again. It sends an email only if the change is still there. A field that does not settle for 3 checks gives one "unstable" warning.
- **The first check is an audit.** Problems that already exist are reported as "Already present at first check", not as changes.
- **One cause gives one alert.** A page that returns 404 is not also reported for its missing title and H1. A site-wide failure is one alert, and a broken sitemap does not mean that its pages were removed.
- **No repeats.** A problem is reported once, and again when it is fixed.
- **Alerts are not lost.** They are saved before the email is sent, and sent again at the next check if sending fails.
- **Removed pages stay monitored.** Every page that was ever in the sitemap is still checked.
 
It sends one request at a time, at least 1.1 seconds apart, with a User-Agent that names the monitor.
 
### Why every 10 minutes?
 
The site changes every few hours, day and night. A change that is reverted between two checks cannot be seen, so a short interval lowers that risk. The load is low: about 17 requests per check. GitHub can skip a scheduled run, and then the gap is about 20 minutes instead of two hours with hourly checks. Checking every minute would add load with little benefit.
 
On a large real site, hourly checks for key pages and daily checks for the rest would be enough, with an extra check after each release.
 
## What it ignores on purpose
 
- Prices, seats left, visitor counts, card order, timestamps and other values that change on every request
- Order, case and spaces in robots rules. A missing robots tag equals `index, follow`.
- Extra spaces and HTML entities in titles and H1s, and relative or absolute forms of the same canonical URL
- One failed request that works when it is repeated
- `robots.txt`, which blocks search engines on this test site on purpose, and `lastmod`
- **New H1 wording.** It is often a normal edit, so it is only logged. The trade-off is that a wrong but valid-looking H1 sends no email. Set `H1_TEXT_CHANGE=email` to change this.
- **Meta description changes.** They do not affect ranking directly, so they are only logged.
 
## Known limits
 
- Changes that appear and are reverted between two checks are missed.
- GitHub can delay or skip scheduled runs, so checks may run less often than every 10 minutes. It also disables schedules after 60 days without repository activity.
- Tags or text added by JavaScript are not seen.
- Checks come from one location, and only pages from the sitemap are checked.
- While one sitemap file is broken, URLs removed from the other files are not reported until all files work again.
- After a page loses more than half of its text, a further drop is only logged until the page recovers.
- If a run crashes right after sending, the same email can be sent twice.
- The logs are public. They contain no email addresses or passwords.
- `npm audit` reports three moderate advisories in `css-what`, used by `cheerio`. They concern hostile CSS selectors, and this project never takes selectors from the website.
 
