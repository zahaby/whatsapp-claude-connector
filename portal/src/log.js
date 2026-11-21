// Usage log in Cloudflare D1 (binding LOGS). Every function is a no-op without the binding,
// never throws, and runs after the response via ctx.waitUntil so parents never wait for it.

const clip = (s, n) => (s == null ? null : String(s).slice(0, n));

function later(ctx, promise) {
  const safe = promise.catch(e => console.error("log write failed", e && e.message));
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(safe);
  return safe;
}

export function logEvent(env, ctx, kind, sid = null, detail = null) {
  if (!env.LOGS) return;
  return later(ctx, env.LOGS
    .prepare("INSERT INTO events (ts, kind, sid, detail) VALUES (?1, ?2, ?3, ?4)")
    .bind(new Date().toISOString(), kind, sid, clip(detail, 500))
    .run());
}

export function logQA(env, ctx, r) {
  if (!env.LOGS) return;
  return later(ctx, env.LOGS
    .prepare(`INSERT INTO qa (ts, sid, question, answer, error, ms, model, input_tokens, output_tokens, cache_read, from_label)
              VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`)
    .bind(
      new Date().toISOString(),
      r.sid || null,
      clip(r.question, 2000) || "",
      clip(r.answer, 20000),
      r.error || null,
      r.ms ?? null,
      r.model || null,
      r.usage?.input_tokens ?? null,
      r.usage?.output_tokens ?? null,
      r.usage?.cache_read_input_tokens ?? null,
      r.from || null,
    )
    .run());
}

// Nightly: delete rows older than LOG_DAYS (default 90).
export async function pruneLogs(env) {
  if (!env.LOGS) return;
  const days = Math.max(1, Number(env.LOG_DAYS || 90));
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
  await env.LOGS.batch([
    env.LOGS.prepare("DELETE FROM events WHERE ts < ?1").bind(cutoff),
    env.LOGS.prepare("DELETE FROM qa WHERE ts < ?1").bind(cutoff),
  ]);
}
