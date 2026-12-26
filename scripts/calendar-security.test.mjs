import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = file => readFileSync(new URL("../extension/" + file, import.meta.url), "utf8");
const origin = "https://zhuoton.application-web.workers.dev";

test("only the production page can relay allowed commands", () => {
  const manifest = JSON.parse(read("manifest.json"));
  assert.deepEqual(manifest.content_scripts.flatMap(s => s.matches), [origin + "/*"]);
  assert.equal(manifest.externally_connectable, undefined);
  let listener;
  const messages = [];
  const window = { addEventListener: (_, fn) => listener = fn, postMessage() {} };
  const chrome = { runtime: { sendMessage: async msg => messages.push(msg) } };
  vm.runInNewContext(read("config.js") + "\n" + read("webapp-bridge.js"), {
    window, location: { origin }, chrome,
  });
  const data = { source: "zhuoton-webapp", type: "CALENDAR", operation: "list" };
  listener({ origin: "http://localhost", source: window, data });
  listener({ origin, source: {}, data });
  listener({ origin, source: window, data: { ...data, type: "GET_SILENT_TOKEN" } });
  listener({ origin, source: window, data });
  assert.deepEqual(messages.map(m => m.operation), ["list"]);
});

test("Calendar credentials remain in the worker and write fields are restricted", async () => {
  const token = "fake-test-credential";
  const calls = [];
  const chrome = { identity: {
    getAuthToken: async () => ({ token }),
    removeCachedAuthToken: async () => {},
  }};
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ email: "sample@example.org", id: "abc", items: [] }) };
  };
  const request = vm.runInNewContext(read("calendar.js") + "\ncalendarRequest", { chrome, fetch, URLSearchParams });
  const args = {
    calendarId: "primary", eventId: "abc",
    timeMin: "2026-01-01T12:00:00Z", timeMax: "2026-01-01T13:00:00Z",
  };
  args.body = { summary: "sample", start: { dateTime: args.timeMin }, end: { dateTime: args.timeMax }, attendees: ["ignored"] };
  for (const op of ["connect", "status", "list", "events", "create", "update", "disconnect"]) {
    const response = await request(op, args);
    assert.equal(response.ok, true, op);
    assert.equal(JSON.stringify(response).includes(token), false);
  }
  assert.equal((await request("fetch", args)).ok, false);
  assert.equal((await request("update", { ...args, eventId: ".." })).ok, false);
  assert.equal(calls.length, 6);
  for (const { url, init } of calls) {
    assert.equal(url.includes(token), false);
    assert.equal(init.redirect, "error");
    if (url.endsWith("/revoke")) assert.equal(init.body.get("token"), token);
    else assert.equal(init.headers.Authorization, "Bearer " + token);
    if (typeof init.body === "string") assert.equal(JSON.parse(init.body).attendees, undefined);
  }
});
