# School Desk: no-login chat for a class's parents

A small Cloudflare Worker that lets the parents of one class ask questions like *"What's tomorrow's homework?"*
or *"إيه واجب بكرة؟"* and get answers taken only from the daily Blended digest emails that one class parent
receives. Share it only with the school's approval.

```
Blended task ──email──► your Gmail ──filter: auto-forward──► digest@<your-domain>
                                                                  │ Cloudflare Email Routing
                                                                  ▼
                                   Worker "school-desk" ── stores the digest in KV (90 days)
                                        ▲        │
  phone / laptop ──HTTPS──► https://school.<your-domain>/<secret-path>      └──► Claude API (your key)
```

- **No login.** Anyone who has the full link can use it. The path is random (at least 16 characters), the
  site root and every other path return 404, and pages carry `noindex`. Treat the link like a password:
  share it only with family. To revoke it, set a new `PORTAL_PATH` (step 4) and redeploy.
- **Runs on Cloudflare**, not on your PC: it works while ZahabY-PC or the Mac is off.
- **The scheduled task needs no change.** Gmail forwards the digest emails it already sends.
- **Cost control.** Before the first question, each visitor passes a Cloudflare Turnstile check (usually
  invisible) and gets a signed cookie valid for 12 hours; `/api/ask` refuses requests without it, so scripts
  can't call Claude through the page. Each visitor gets `SESSION_QUESTION_LIMIT` questions a day (default 30),
  and the whole class `DAILY_QUESTION_LIMIT` (default 300). Also set a monthly spend limit on the key in the
  Claude Console.
- Nothing personal is in this folder: names, email addresses and the secret path are deploy-time settings.

## Privacy: the digests come from one family's account

The digests are built from your own Blended account, so they can include things meant only for your
family (your child's name, a part in the school show, an inbox message addressed to you). Three layers
keep those out of other parents' answers:

1. **Name redaction:** every name in `REDACT_NAMES` (your child, you, your spouse; Latin and Arabic
   spellings) becomes `[name]` when a digest is stored, and again when it is read.
2. **Class-wide answers only:** Claude is told to share homework, tests, events and materials for the
   whole class, and to decline anything about one child or family.
3. **No raw view:** parents never see a digest itself, only answers; the page shows just the time of the
   latest update.

This lowers the risk; it is not a guarantee. The safest fix is at the source: have the scheduled task
leave personal items out of the email, or mark them so they can be dropped (see the end of this file).

## Files

```
src/index.js     Worker: page, /api/latest, /api/ask, and the email handler
src/digest.js    parse a digest email (subject -> id/date, clean links, strip forward headers)
src/prompt.js    system prompt, Cairo dates and Sunday–Thursday school week, chat-history checks
src/page.html    the chat page (mobile-first, English/Arabic, light/dark)
test/            node --test unit tests (npm test)
wrangler.toml    Worker config: route, KV binding, non-secret settings
```

## Deploy (one time, about 20 minutes)

Prerequisites: Node.js 20+, the Cloudflare account that holds your domain (the same one the
WhatsApp tunnel uses), and a Claude API key from https://platform.claude.com (set a monthly spend
limit on it).

1. Install and log in:

   ```bash
   cd portal
   npm install
   npx wrangler login
   ```

2. Create the storage and paste the printed `id` into `wrangler.toml` (`REPLACE_WITH_KV_NAMESPACE_ID`):

   ```bash
   npx wrangler kv namespace create DIGESTS
   ```

3. In `wrangler.toml`, replace `school.example.com` with your subdomain (e.g. `school.<your-domain>`) and set
   `CLASS_NAME` (e.g. `"Year 1E"`).

4. Set the secrets. Each command prompts for the value, so nothing lands in your shell history.

   ```bash
   node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"
   ```

   Copy that output: it is your secret path. Then:

   ```bash
   npx wrangler secret put PORTAL_PATH
   ```

   ```bash
   npx wrangler secret put ANTHROPIC_API_KEY
   ```

   `ALLOWED_FROM` is the address the digest emails come from (your Gmail address):

   ```bash
   npx wrangler secret put ALLOWED_FROM
   ```

   `FORWARD_TO` is where anything that is not a digest goes (your Gmail address again; it must be a
   verified destination in step 6):

   ```bash
   npx wrangler secret put FORWARD_TO
   ```

   `REDACT_NAMES` is the comma-separated list of names to hide, e.g. `Ali, Ali Mohamed El Zahaby, Mohamed, Riham, علي`:

   ```bash
   npx wrangler secret put REDACT_NAMES
   ```

   Human check (Cloudflare Turnstile, free): dashboard → **Turnstile** → **Add widget** → name `school-desk`,
   hostname `school.<your-domain>`, mode **Managed** → **Create**. Copy the two keys it shows:

   ```bash
   npx wrangler secret put TURNSTILE_SITE_KEY
   ```

   ```bash
   npx wrangler secret put TURNSTILE_SECRET_KEY
   ```

   Without both, the page works with no human check (the daily caps still apply).

5. Deploy:

   ```bash
   npm run deploy
   ```

   The site is now at `https://school.<your-domain>/<PORTAL_PATH>`. It says "no school updates yet" until step 8.

6. Cloudflare dashboard → your domain → **Email** → **Email Routing**:
   - **Enable Email Routing.** It adds MX records. **If this domain already receives email somewhere
     else, stop:** enabling it would take over that mail. Use a subdomain or ask before going on.
   - **Destination addresses** → add your Gmail address and click the verification link Cloudflare emails you.
   - **Routing rules** → **Create address** `digest@<your-domain>` → action **Send to a Worker** → `school-desk`.

7. Gmail (web) → Settings → **Forwarding and POP/IMAP** → **Add a forwarding address** → `digest@<your-domain>`.
   Gmail sends a confirmation email there. The Worker passes it on to your Gmail (via `FORWARD_TO`);
   open it and confirm. Then Settings → **Filters** → **Create a new filter**:
   - From: your Gmail address, Subject: `Blended update`
   - **Forward it to** `digest@<your-domain>` (keep Gmail's copy; don't archive or delete).

8. Backfill: Gmail filters only apply to new mail, so forward the last week's "Blended update" emails to
   `digest@<your-domain>` by hand (normal **Forward**; the Worker strips the forward header).
   Refresh the site: the header shows the newest update.

## Check and run it

- Logs while you test: `npx wrangler tail` shows `stored digest 2026-11-19-6pm` for each email, or
  `digest ... not stored: sender not allowed / dkim failed` with the reason.
- If digests are forwarded back to your Gmail instead of stored and the log says `dkim failed`, set
  `REQUIRE_DKIM = "false"` in `wrangler.toml` and redeploy (the sender allow-list still applies).
- Unit tests: `npm test`. Bundle check without deploying: `npm run check`.
- Settings in `wrangler.toml`: `MODEL` (default `claude-opus-5-5`), `EFFORT` (default `low`),
  `DAILY_QUESTION_LIMIT`. For lower cost, set `MODEL = "claude-haiku-5-5"`.

## Optional: scheduled-task edits

- **Personal items:** ask the task to put anything addressed to your family alone (personal inbox
  messages, notes about your child) under a final "Private:" heading; the Worker drops that heading and
  everything after it before storing. Or leave those items out of the email.
- **"What did my child take today?"** Answers are only as detailed as the digests. To get day-by-day lesson content, add a short
**"Taught this week"** section to the scheduled task's email (from the Arabic/Islamic weekly
plans etc.). The Worker stores the whole email, and the chat already looks for that section.

## Usage log (optional, free)

Page views, human checks ("logins"), limit hits, and every question with its answer are stored in a
Cloudflare D1 database (free tier: 5 GB, 100,000 writes a day). No IP addresses or names: `sid` is the
anonymous 12-hour visitor session. Rows older than `LOG_DAYS` (default 90) are deleted every night.
The page tells parents their questions are saved.

Set it up once, in the `portal` folder:

```bash
npx wrangler d1 create school-desk-logs
```

Paste the printed `database_id` into `wrangler.toml` (replace `REPLACE_WITH_D1_DATABASE_ID`), then:

```bash
npx wrangler d1 execute school-desk-logs --remote --file=schema.sql
```

```bash
npm run deploy
```

Read it in the Cloudflare dashboard → **Storage & Databases** → **D1** → `school-desk-logs` → **Console**,
or from the command line with `npx wrangler d1 execute school-desk-logs --remote --command "<SQL>"`.

Visitors and questions per day (Cairo time):

```sql
SELECT date(ts, '+2 hours') AS day,
       SUM(kind = 'verify_ok')   AS logins,
       SUM(kind = 'page')        AS page_views,
       COUNT(DISTINCT sid)       AS visitors
FROM events GROUP BY day ORDER BY day DESC LIMIT 14;
```

```sql
SELECT date(ts, '+2 hours') AS day, COUNT(*) AS questions,
       SUM(error IS NULL) AS answered, ROUND(AVG(ms) / 1000.0, 1) AS avg_seconds,
       SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens
FROM qa GROUP BY day ORDER BY day DESC LIMIT 14;
```

Latest questions and answers:

```sql
SELECT datetime(ts, '+2 hours') AS cairo_time, question, answer, error, from_label
FROM qa ORDER BY id DESC LIMIT 20;
```

Questions that went wrong:

```sql
SELECT datetime(ts, '+2 hours') AS cairo_time, error, question FROM qa
WHERE error IS NOT NULL ORDER BY id DESC LIMIT 20;
```

## Report page (no Cloudflare login)

A password-protected report at its own secret path: visitors, logins, questions, answer rate, average
answer time, estimated API cost, a per-day table, errors, and the latest questions and answers with
search and a CSV download (7, 14, 30 or 90 days). It needs the usage log above, and is off until both
secrets are set:

```bash
npx wrangler secret put ADMIN_PATH
```

Use a new random value (same `node -e ...` command as for `PORTAL_PATH`, but a different result).

```bash
npx wrangler secret put ADMIN_PASSWORD
```

Then open `https://school.<your-domain>/<ADMIN_PATH>`; the browser asks for a username (anything) and the
password. Never share this link with parents: it shows every question and answer.
