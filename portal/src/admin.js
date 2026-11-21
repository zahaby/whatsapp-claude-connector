// Usage report for the class parent who runs the portal: GET /<ADMIN_PATH>[?days=7|14|30][&q=text][&format=csv]
// Protected by its own secret path AND a password (HTTP Basic auth, any username).
// Aggregation is a pure function so it runs under `node --test`.

const TZ = "Africa/Cairo";
const DAY_CHOICES = [7, 14, 30, 90];

// USD per million tokens: [input, output, cache read]. Estimate only (cache writes are not logged).
const PRICES = {
  "claude-opus-5-5": [4, 20, 0.2],
  "claude-sonnet-5-5": [2, 10, 0.1],
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
};

export const cairoDate = iso => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso));
export const cairoTime = iso => new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false,
}).format(new Date(iso));

export function estimateCost(rows) {
  let usd = 0;
  for (const r of rows) {
    const key = Object.keys(PRICES).find(k => (r.model || "").startsWith(k));
    if (!key) continue;
    const [i, o, c] = PRICES[key];
    usd += ((r.input_tokens || 0) * i + (r.output_tokens || 0) * o + (r.cache_read || 0) * c) / 1e6;
  }
  return usd;
}

// events: [{ts, kind, sid}], qa: [{ts, sid, error, ms, model, input_tokens, output_tokens, cache_read}]
export function aggregate(events, qa, days, now = new Date()) {
  const dayKeys = [];
  for (let i = 0; i < days; i++) dayKeys.push(cairoDate(new Date(now.getTime() - i * 86400_000).toISOString()));
  const byDay = new Map(dayKeys.map(d => [d, { day: d, pages: 0, logins: 0, failedChecks: 0, visitors: new Set(), questions: 0, answered: 0, errors: 0, msSum: 0, msN: 0 }]));
  const visitors = new Set();
  const errors = {};
  for (const e of events) {
    const d = byDay.get(cairoDate(e.ts));
    if (!d) continue;
    if (e.kind === "page") d.pages++;
    if (e.kind === "verify_ok") d.logins++;
    if (e.kind === "verify_fail") d.failedChecks++;
    if (e.sid) { d.visitors.add(e.sid); visitors.add(e.sid); }
  }
  const inRange = [];
  for (const r of qa) {
    const d = byDay.get(cairoDate(r.ts));
    if (!d) continue;
    inRange.push(r);
    d.questions++;
    if (r.sid) { d.visitors.add(r.sid); visitors.add(r.sid); }
    if (r.error) { d.errors++; errors[r.error] = (errors[r.error] || 0) + 1; }
    else { d.answered++; if (r.ms != null) { d.msSum += r.ms; d.msN++; } }
  }
  const rows = dayKeys.map(k => {
    const d = byDay.get(k);
    return { day: k, pages: d.pages, logins: d.logins, failedChecks: d.failedChecks, visitors: d.visitors.size,
      questions: d.questions, answered: d.answered, errors: d.errors, avgSeconds: d.msN ? d.msSum / d.msN / 1000 : null };
  });
  const sum = f => rows.reduce((a, r) => a + r[f], 0);
  const answeredMs = inRange.filter(r => !r.error && r.ms != null);
  return {
    rows,
    totals: {
      visitors: visitors.size,
      logins: sum("logins"),
      pages: sum("pages"),
      questions: sum("questions"),
      answered: sum("answered"),
      errors: sum("errors"),
      avgSeconds: answeredMs.length ? answeredMs.reduce((a, r) => a + r.ms, 0) / answeredMs.length / 1000 : null,
      inputTokens: inRange.reduce((a, r) => a + (r.input_tokens || 0), 0),
      outputTokens: inRange.reduce((a, r) => a + (r.output_tokens || 0), 0),
      costUsd: estimateCost(inRange),
    },
    errors,
  };
}

// ---------- auth ----------

function sameString(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function passwordOk(header, password) {
  if (!password || !header || !header.startsWith("Basic ")) return false;
  let decoded;
  try { decoded = atob(header.slice(6).trim()); } catch { return false; }
  const i = decoded.indexOf(":");
  return i >= 0 && sameString(decoded.slice(i + 1), password);
}

// ---------- rendering ----------

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = n => (n == null ? "–" : Number(n).toLocaleString("en-US"));
const secs = n => (n == null ? "–" : `${n.toFixed(1)} s`);
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "–");

const ERROR_TEXT = {
  config: "API key problem", upstream: "Claude API error", busy: "Claude rate limit", refused: "Declined by Claude",
  empty: "Empty answer", no_data: "No school updates stored", daily_limit: "Class daily limit reached",
  visitor_limit: "Visitor daily limit reached",
};

function csv(rows) {
  const cell = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["cairo_time", "visitor", "question", "answer", "error", "seconds", "model", "input_tokens", "output_tokens", "cache_read", "school_update"];
  const lines = rows.map(r => [cairoTime(r.ts), r.sid ? r.sid.slice(0, 6) : "", r.question, r.answer, r.error,
    r.ms != null ? (r.ms / 1000).toFixed(1) : "", r.model, r.input_tokens, r.output_tokens, r.cache_read, r.from_label].map(cell).join(","));
  return "﻿" + [head.join(","), ...lines].join("\r\n");
}

function renderPage({ className, days, q, report, recent, latestUpdate, base }) {
  const t = report.totals;
  const tiles = [
    ["Visitors", num(t.visitors), "different devices"],
    ["Logins", num(t.logins), "passed human checks"],
    ["Questions", num(t.questions), `${pct(t.answered, t.questions)} answered`],
    ["Avg. answer time", secs(t.avgSeconds), "answered questions"],
    ["API cost", `$${t.costUsd.toFixed(2)}`, `${num(t.inputTokens + t.outputTokens)} tokens · estimate`],
  ];
  const tabs = DAY_CHOICES.map(d =>
    `<a href="${esc(base)}?days=${d}${q ? `&amp;q=${encodeURIComponent(q)}` : ""}" class="tab${d === days ? " on" : ""}">${d} days</a>`).join("");
  const dayRows = report.rows.map(r => `<tr${r.questions || r.pages ? "" : ' class="quiet"'}>
      <td>${esc(new Date(r.day + "T12:00:00Z").toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }))}</td>
      <td>${num(r.visitors)}</td><td>${num(r.pages)}</td><td>${num(r.logins)}</td>
      <td>${num(r.questions)}</td><td>${num(r.answered)}</td><td>${r.errors ? `<span class="bad">${num(r.errors)}</span>` : "0"}</td>
      <td>${secs(r.avgSeconds)}</td></tr>`).join("");
  const errorList = Object.entries(report.errors).sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `<li><span class="pill bad">${num(n)}</span> ${esc(ERROR_TEXT[k] || k)}</li>`).join("") || "<li>No errors in this period.</li>";
  const qaItems = recent.map(r => `<li class="qa">
      <div class="meta"><span>${esc(cairoTime(r.ts))}</span><span class="who">visitor ${esc(r.sid ? r.sid.slice(0, 6) : "–")}</span>
        ${r.error ? `<span class="pill bad">${esc(ERROR_TEXT[r.error] || r.error)}</span>` : `<span class="pill">${secs(r.ms != null ? r.ms / 1000 : null)}</span>`}
        ${r.from_label ? `<span class="src">from ${esc(r.from_label)} update</span>` : ""}</div>
      <p class="q" dir="auto">${esc(r.question)}</p>
      ${r.answer ? `<details><summary>Answer</summary><p class="a" dir="auto">${esc(r.answer)}</p></details>` : ""}
    </li>`).join("") || `<li class="empty">No questions${q ? " match this search" : ""} in this period.</li>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">
<title>${esc(className)} School Desk Report</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,700&family=Inter:wght@400;500;600&family=IBM+Plex+Sans+Arabic:wght@400;500&display=swap">
<style>
:root { --bg:#f5f7fb; --surface:#fff; --ink:#16223a; --muted:#5b6780; --line:#dde3ee; --blue:#1f4fd1; --blue-soft:#e6edff; --pencil:#f2c230; --bad:#b42318; --bad-soft:#fdecea;
  --display:"Bricolage Grotesque","Inter",system-ui,sans-serif; --body:"Inter","IBM Plex Sans Arabic",system-ui,sans-serif; color-scheme: light; }
@media (prefers-color-scheme: dark) { :root { --bg:#0e1424; --surface:#161e33; --ink:#e8edf8; --muted:#9aa6c0; --line:#27324d; --blue:#7ea2ff; --blue-soft:#1d2a4d; --bad:#ff8a80; --bad-soft:#3a1d1d; color-scheme: dark; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:14.5px/1.5 var(--body); }
.wrap { max-width: 1040px; margin: 0 auto; padding: 20px max(16px, env(safe-area-inset-left)) 48px max(16px, env(safe-area-inset-right)); display:flex; flex-direction:column; gap:22px; }
header { display:flex; flex-wrap:wrap; gap:12px; align-items:flex-end; justify-content:space-between; }
h1 { font-family:var(--display); font-size:24px; margin:0; letter-spacing:-.01em; }
h2 { font-family:var(--display); font-size:17px; margin:0 0 10px; }
.sub { color:var(--muted); font-size:13px; }
.tabs { display:flex; gap:6px; flex-wrap:wrap; }
.tab { padding:6px 12px; border-radius:999px; border:1px solid var(--line); background:var(--surface); color:var(--ink); text-decoration:none; font-size:13px; }
.tab.on { background:var(--blue); border-color:var(--blue); color:#fff; }
.tiles { display:grid; grid-template-columns:repeat(auto-fit, minmax(170px, 1fr)); gap:12px; }
.tile { background:var(--surface); border:1px solid var(--line); border-radius:14px; padding:14px 16px; }
.tile .k { font-size:12px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); }
.tile .v { font-family:var(--display); font-size:28px; font-variant-numeric:tabular-nums; }
.tile .n { font-size:12.5px; color:var(--muted); }
.card { background:var(--surface); border:1px solid var(--line); border-radius:14px; padding:16px; min-width:0; }
.scroll { overflow-x:auto; }
table { border-collapse:collapse; width:100%; font-variant-numeric:tabular-nums; }
th, td { text-align:right; padding:7px 10px; border-bottom:1px solid var(--line); white-space:nowrap; }
th:first-child, td:first-child { text-align:left; }
th { font-size:12px; color:var(--muted); font-weight:600; }
tr.quiet td { color:var(--muted); }
.grid2 { display:grid; grid-template-columns: 1fr 2fr; gap:16px; }
@media (max-width: 760px) { .grid2 { grid-template-columns:1fr; } }
ul { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:8px; }
.pill { display:inline-block; padding:1px 8px; border-radius:999px; background:var(--blue-soft); color:var(--blue); font-size:12px; font-weight:600; }
.pill.bad, .bad { background:var(--bad-soft); color:var(--bad); }
span.bad { padding:1px 7px; border-radius:999px; font-weight:600; }
.qa { border-bottom:1px solid var(--line); padding-bottom:10px; }
.qa:last-child { border-bottom:0; }
.meta { display:flex; flex-wrap:wrap; gap:8px; align-items:center; font-size:12.5px; color:var(--muted); }
.q { margin:6px 0 2px; font-weight:500; white-space:pre-wrap; word-break:break-word; }
.a { margin:6px 0 0; white-space:pre-wrap; word-break:break-word; color:var(--ink); background:var(--bg); border-radius:10px; padding:10px 12px; }
summary { cursor:pointer; color:var(--blue); font-size:13px; }
form.search { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
input[type=search] { flex:1; min-width:180px; font:inherit; padding:8px 12px; border-radius:10px; border:1px solid var(--line); background:var(--bg); color:var(--ink); }
button, .btn { font:inherit; font-weight:600; padding:8px 14px; border-radius:10px; border:0; background:var(--pencil); color:#3a2c00; text-decoration:none; cursor:pointer; }
.btn.ghost { background:var(--blue-soft); color:var(--blue); }
a:focus-visible, button:focus-visible, input:focus-visible, summary:focus-visible { outline:2px solid var(--blue); outline-offset:2px; }
.empty { color:var(--muted); }
</style></head><body><div class="wrap">
<header>
  <div><h1>${esc(className)} School Desk · Report</h1>
  <div class="sub">Cairo time · latest school update: <b>${esc(latestUpdate || "none yet")}</b> · cost is an estimate from logged tokens</div></div>
  <nav class="tabs" aria-label="Period">${tabs}</nav>
</header>
<section class="tiles">${tiles.map(([k, v, n]) => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n}</div></div>`).join("")}</section>
<section class="grid2">
  <div class="card"><h2>Errors</h2><ul>${errorList}</ul></div>
  <div class="card"><h2>Per day</h2><div class="scroll"><table>
    <thead><tr><th>Day</th><th>Visitors</th><th>Page views</th><th>Logins</th><th>Questions</th><th>Answered</th><th>Errors</th><th>Avg. time</th></tr></thead>
    <tbody>${dayRows}</tbody></table></div></div>
</section>
<section class="card">
  <h2>Questions and answers</h2>
  <form class="search" method="get" action="${esc(base)}">
    <input type="hidden" name="days" value="${days}">
    <label for="q" style="position:absolute;left:-9999px">Search questions</label>
    <input id="q" type="search" name="q" value="${esc(q)}" placeholder="Search questions and answers…" dir="auto">
    <button type="submit">Search</button>
    <a class="btn ghost" href="${esc(base)}?days=${days}${q ? `&amp;q=${encodeURIComponent(q)}` : ""}&amp;format=csv">Download CSV</a>
  </form>
  <ul>${qaItems}</ul>
  <p class="sub">Showing the latest ${recent.length} of this period. Use the CSV for everything.</p>
</section>
</div></body></html>`;
}

const HEADERS = {
  "cache-control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

export async function adminReport(request, env, base, latestUpdate) {
  if (!passwordOk(request.headers.get("authorization"), String(env.ADMIN_PASSWORD || "").trim())) {
    return new Response("Sign in to see the report.", {
      status: 401,
      headers: { ...HEADERS, "WWW-Authenticate": 'Basic realm="School Desk report", charset="UTF-8"' },
    });
  }
  const url = new URL(request.url);
  const days = DAY_CHOICES.includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 7;
  const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const className = env.CLASS_NAME || "Class";

  if (!env.LOGS) {
    return new Response("The usage log isn't set up yet (no LOGS database binding). See the README section 'Usage log'.",
      { status: 503, headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8" } });
  }
  // One extra day of margin so the oldest Cairo day is complete.
  const since = new Date(Date.now() - (days + 1) * 86400_000).toISOString();
  const like = `%${q.replace(/[\\%_]/g, c => "\\" + c)}%`;
  const [ev, qa, recent] = await env.LOGS.batch([
    env.LOGS.prepare("SELECT ts, kind, sid FROM events WHERE ts >= ?1").bind(since),
    env.LOGS.prepare("SELECT ts, sid, error, ms, model, input_tokens, output_tokens, cache_read FROM qa WHERE ts >= ?1").bind(since),
    q
      ? env.LOGS.prepare("SELECT * FROM qa WHERE ts >= ?1 AND (question LIKE ?2 ESCAPE '\\' OR answer LIKE ?2 ESCAPE '\\') ORDER BY ts DESC, id DESC LIMIT ?3").bind(since, like, url.searchParams.get("format") === "csv" ? 10000 : 100)
      : env.LOGS.prepare("SELECT * FROM qa WHERE ts >= ?1 ORDER BY ts DESC, id DESC LIMIT ?2").bind(since, url.searchParams.get("format") === "csv" ? 10000 : 100),
  ]);

  if (url.searchParams.get("format") === "csv") {
    return new Response(csv(recent.results), {
      headers: { ...HEADERS, "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="school-desk-questions-${cairoDate(new Date().toISOString())}.csv"` },
    });
  }
  const report = aggregate(ev.results, qa.results, days);
  const html = renderPage({ className, days, q, report, recent: recent.results, latestUpdate, base });
  return new Response(html, { headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } });
}
