/* "Characterization" tests: they record what the app does TODAY, so a refactor can
   prove it changed nothing. No real internet or database is used.
   Run:  node --test test/app.behaviour.mjs */
import { test } from "node:test";
import fs from "node:fs";
import { makeBrowser, matchSnapshot } from "./fake-browser.mjs";
import * as logic from "../logic.js";

const read = (name) => fs.readFileSync(new URL("../" + name, import.meta.url), "utf8");
const NOW = 1798000000000;
const ENTRIES = "family-budget.entries.v1";
const SESSION = "family-budget.session.v1";
const DELETES = "family-budget.pending-deletes.v1";

const reply = (status, body) => ({
  ok: status < 300,
  status,
  json: async () => {
    if (body === undefined) throw new Error("no body");
    return body;
  },
  text: async () => (body === undefined ? "" : JSON.stringify(body)),
});
const TOKEN = { access_token: "test-pass", refresh_token: "test-refresh", expires_in: 3600, user: { id: "u1", email: "test@example.test" } };
const session = (over = {}) =>
  JSON.stringify({ access_token: "old-pass", refresh_token: "test-refresh", user_id: "u1", email: "test@example.test", expires_at: NOW / 1000 + 3600, ...over });
const row = (id, type, category, cents, date, note = "") => ({ id, type, category, cents, date, note });

/* "plan" is a list of answers for the next requests. When it is empty the server is fine. */
function open(storage, rows = []) {
  const plan = [];
  let b;
  const fetch = async (url, options = {}) => {
    const path = url.replace(/^https:\/\/[^/]+/, "");
    b.events.push([options.method || "GET", path, options.headers, options.body]);
    const next = plan.shift();
    if (next === "offline") throw new TypeError("no internet");
    if (next) return next;
    if (path.startsWith("/auth/")) return reply(200, TOKEN);
    if (path.startsWith("/rest/v1/entries?select")) return reply(200, rows.slice(Number(path.split("offset=")[1]), Number(path.split("offset=")[1]) + 1000));
    return reply(204);
  };
  b = makeBrowser({ html: read("index.html"), now: NOW, storage, fetch });
  const source = read("app.js").replace(/import\s*\{[^}]*\}\s*from\s*"\.\/logic\.js";/, "");
  b.run(source, { ...logic });
  b.plan = plan;
  b.login = (email, password) => {
    b.type("login-email", email);
    b.type("login-password", password);
    b.tap("login-button");
  };
  b.add = (amount, note = "") => {
    b.type("amount", amount);
    b.type("note", note);
    b.$("entry-form").dispatch("submit");
  };
  b.pick = (value) => {
    const radios = b.doc.querySelectorAll("[name]");
    for (const r of radios) r.checked = r.getAttribute("value") === value;
    b.$("entry-form").dispatch("change", { target: radios.find((r) => r.checked) });
  };
  return b;
}

test("family budget behaves the same as before", async () => {
  let all = "";

  /* sign in and sign up, with every error message */
  let b = open();
  await b.snap("signed out");
  b.login("  ", "");
  await b.snap("empty fields");
  const failures = [
    reply(400, { error_code: "invalid_credentials" }),
    reply(400, { code: "email_not_confirmed" }),
    reply(429),
    reply(500, {}),
    reply(400, { code: "something_else" }),
    "offline",
  ];
  for (const failure of failures) {
    b.plan.push(failure);
    b.login("test@example.test", "not-a-real-password");
    await b.snap("sign in fails");
  }
  b.tap("mode-toggle");
  await b.snap("create mode");
  b.login("test@example.test", "short");
  await b.snap("short password");
  for (const failure of [reply(422, { code: "weak_password" }), reply(422, { code: "user_already_exists" }), reply(500)]) {
    b.plan.push(failure);
    b.login("test@example.test", "not-a-real-password");
    await b.snap("sign up fails");
  }
  b.plan.push(reply(200, { user: {} }));
  b.login("test@example.test", "not-a-real-password");
  await b.snap("check your email");
  b.tap("mode-toggle");
  b.tap("mode-toggle");
  b.login("test@example.test", "not-a-real-password");
  await b.snap("account created and signed in");
  all += b.text();

  /* using the app */
  const rows = [
    row("a", "income", "salary", 2000000, "2026-12-01"),
    row("b", "expense", "food", 25000, "2026-12-02", "palengke"),
    row("c", "expense", "rent", 500000, "2026-12-03"),
    row("d", "expense", "load", 100, "2026-12-04"),
    row("bad", "nothing", "food", -1, "x"),
  ];
  b = open({ [SESSION]: session() }, rows);
  await b.snap("opens signed in");
  b.add("abc");
  await b.snap("bad amount");
  b.type("amount", "5");
  await b.snap("typing clears the error");
  b.$("date").value = "";
  b.add("5");
  await b.snap("bad date");
  b.$("date").value = "2026-11-15";
  b.add("1,250.50", "bus");
  await b.snap("added in another month");
  b.tap("next-month");
  await b.snap("next month");
  b.tap("prev-month");
  b.tap("prev-month");
  await b.snap("empty month");
  b.tap("next-month");
  b.tap("next-month");
  b.pick("income");
  await b.snap("income categories");
  b.pick("expense");
  b.answers.push(false);
  const del = () => b.$("entries").querySelector(".delete");
  b.tap(del());
  await b.snap("kept it");
  b.tap(del());
  await b.snap("deleted");
  b.tap("export");
  b.advance(2000);
  await b.snap("exported");

  /* trouble while saving online */
  b.plan.push("offline");
  b.add("10");
  await b.snap("offline");
  b.plan.push(reply(500));
  b.add("11");
  await b.snap("server error");
  b.window.emit("online");
  await b.snap("back online");
  b.plan.push(reply(401), reply(200, TOKEN));
  b.add("12");
  await b.snap("expired pass is renewed");
  b.doc.visibilityState = "visible";
  b.doc.listeners.visibilitychange[0]();
  await b.snap("came back to the app");
  b.add("13");
  b.add("14");
  await b.snap("two quick saves");

  /* signing out */
  b.plan.push("offline");
  b.add("15");
  await b.snap("one waiting");
  b.plan.push("offline");
  b.answers.push(false);
  b.tap("sign-out");
  await b.snap("stayed signed in");
  b.globals.navigator.onLine = false;
  b.tap("sign-out");
  await b.snap("signed out anyway");
  b.tap("export");
  await b.snap("nothing to export");
  all += b.text();

  /* offline delete sent later, expired sign-in, more than 1000 rows, full storage */
  b = open({ [SESSION]: session({ expires_at: 1 }), [DELETES]: '["z",5]', [ENTRIES]: "{broken" });
  await b.snap("old pass, pending delete");
  b.plan.push(reply(401), reply(400));
  b.window.emit("online");
  await b.snap("sign-in no longer valid");
  all += b.text();

  const many = Array.from({ length: 1001 }, (_, i) => row("m" + i, "expense", "food", 100, "2025-01-01"));
  b = open({ [SESSION]: session() }, many);
  b.localStorage.failing = true;
  await b.settle();
  b.window.emit("online");
  await b.snap("storage is full");
  all += b.text().replace(/^-- saved: .{2000,}$/gm, "-- saved: (very long)");

  b = open({ [SESSION]: '{"access_token":1}' });
  await b.snap("broken session");
  all += b.text();

  matchSnapshot(new URL("behaviour.snapshot.txt", import.meta.url), all);
});
