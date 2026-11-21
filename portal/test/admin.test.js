import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregate, passwordOk, estimateCost, cairoDate } from "../src/admin.js";

const now = new Date("2026-11-21T10:00:00Z"); // Sat 21 Nov, 12:00 Cairo

test("aggregate counts per Cairo day, visitors, answers, errors and time", () => {
  const events = [
    { ts: "2026-11-21T08:00:00Z", kind: "page", sid: null },
    { ts: "2026-11-21T08:00:05Z", kind: "verify_ok", sid: "A" },
    { ts: "2026-11-20T23:30:00Z", kind: "verify_ok", sid: "B" },  // 01:30 Cairo on the 21st
    { ts: "2026-11-20T10:00:00Z", kind: "verify_fail", sid: null },
    { ts: "2026-10-01T10:00:00Z", kind: "page", sid: "Z" },       // outside the window
  ];
  const qa = [
    { ts: "2026-11-21T08:01:00Z", sid: "A", error: null, ms: 4000, model: "claude-opus-5-5", input_tokens: 1000, output_tokens: 200, cache_read: 5000 },
    { ts: "2026-11-21T08:02:00Z", sid: "A", error: null, ms: 6000, model: "claude-opus-5-5", input_tokens: 1000, output_tokens: 200, cache_read: 5000 },
    { ts: "2026-11-21T08:03:00Z", sid: "B", error: "visitor_limit", ms: 5 },
  ];
  const r = aggregate(events, qa, 7, now);
  assert.equal(r.rows.length, 7);
  assert.equal(r.rows[0].day, "2026-11-21");
  assert.deepEqual(
    { v: r.rows[0].visitors, p: r.rows[0].pages, l: r.rows[0].logins, q: r.rows[0].questions, a: r.rows[0].answered, e: r.rows[0].errors },
    { v: 2, p: 1, l: 2, q: 3, a: 2, e: 1 });
  assert.equal(r.rows[0].avgSeconds, 5);
  assert.equal(r.rows[1].failedChecks, 1);
  assert.equal(r.totals.visitors, 2);
  assert.equal(r.totals.pages, 1);
  assert.deepEqual(r.errors, { visitor_limit: 1 });
  assert.ok(Math.abs(r.totals.costUsd - 0.0180) < 1e-9); // 2 × (1000×4 + 200×20 + 5000×0.2) / 1e6
});

test("estimateCost ignores unknown models", () => {
  assert.equal(estimateCost([{ model: "other", input_tokens: 1e6 }]), 0);
});

test("cairoDate uses Cairo, not UTC", () => {
  assert.equal(cairoDate("2026-11-20T23:30:00Z"), "2026-11-21");
});

test("passwordOk accepts any username with the right password only", () => {
  const h = (u, p) => "Basic " + btoa(`${u}:${p}`);
  assert.ok(passwordOk(h("me", "s3cret:x"), "s3cret:x"));
  assert.ok(passwordOk(h("", "s3cret:x"), "s3cret:x"));
  assert.ok(!passwordOk(h("me", "wrong"), "s3cret:x"));
  assert.ok(!passwordOk(h("me", "s3cret:x"), ""));
  assert.ok(!passwordOk("Bearer abc", "s3cret:x"));
  assert.ok(!passwordOk("Basic !!!", "s3cret:x"));
  assert.ok(!passwordOk(null, "s3cret:x"));
});
