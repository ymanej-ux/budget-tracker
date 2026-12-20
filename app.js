"use strict";

/* ===== 1. The data =====
   One array of entries is the "truth". Each entry looks like:
   { id: "k3j9x", type: "expense", category: "food", cents: 25000, date: "2026-12-17", note: "palengke" }
   Money is kept in CENTAVOS (whole numbers): 250.00 pesos = 25000. Computers add whole numbers
   exactly, but 0.1 + 0.2 in decimals gives 0.30000000000000004. */
const STORAGE_KEY = "family-budget.entries.v1";

const EXPENSE_CATEGORIES = {
  food: "Food",
  load: "Load",
  transport: "Transport",
  electricity: "Electricity",
  school: "School",
  rent: "Rent",
  padala: "Padala",
  other: "Other",
};
const INCOME_CATEGORIES = {
  salary: "Salary",
  padala: "Padala received",
  business: "Business",
  other: "Other",
};

const MAX_CENTS = 99999999999; // about ₱1 billion: more than any family needs, and still exact

// The online database (Supabase). The publishable key is PUBLIC by design: it only lets the app
// knock on the door. The lock is "Row Level Security" in the database: nobody can read or change a
// row unless they signed in as its owner. NEVER put a "secret" or "service_role" key in this file.
const SUPABASE_URL = "https://dsshnscvudmkeixvbidl.supabase.co";
const SUPABASE_KEY = "sb_publishable_KbP_5UYkCtx0A1w5xPycWw_TL8xK4HF";
const SESSION_KEY = "family-budget.session.v1";
const DELETES_KEY = "family-budget.pending-deletes.v1";

let entries = loadEntries();
let session = loadSession(); // who is signed in (null = nobody)
let pendingDeletes = loadPendingDeletes(); // entries deleted while offline, to delete online later
let viewMonth = monthOf(todayString()); // "2026-12": the month shown on screen

/* ===== 2. Things on the page ===== */
const $ = (id) => document.getElementById(id);
const form = $("entry-form");
const amountInput = $("amount");
const categorySelect = $("category");
const dateInput = $("date");
const noteInput = $("note");
const amountError = $("amount-error");
const dateError = $("date-error");
const savedNote = $("saved");
const storageNote = $("storage-note");

const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });
const formatPeso = (cents) => peso.format(cents / 100);

/* ===== 3. Dates (local time, not UTC: at 7 AM in the Philippines, UTC is still "yesterday") ===== */
function todayString() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function monthOf(dateString) {
  return dateString.slice(0, 7);
}
function isRealDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const check = new Date(y, m - 1, d);
  return y >= 2000 && check.getFullYear() === y && check.getMonth() === m - 1 && check.getDate() === d;
}
function shiftMonth(month, by) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + by, 1);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}
function monthLabel(month) {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-PH", { month: "long", year: "numeric" });
}
function dayLabel(dateString) {
  const [y, m, d] = dateString.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-PH", { weekday: "short", month: "short", day: "numeric" });
}

/* ===== 4. Saving and loading (localStorage keeps TEXT only, so we use JSON) =====
   localStorage is now a COPY on this device (so the app works offline). The online database
   is the main copy. An entry with synced: true is already online. */
function isValidEntry(e) {
  return !!(
    e &&
    typeof e.id === "string" &&
    (e.type === "income" || e.type === "expense") &&
    typeof e.category === "string" &&
    Number.isInteger(e.cents) &&
    e.cents > 0 &&
    e.cents <= MAX_CENTS &&
    typeof e.date === "string" &&
    isRealDate(e.date) &&
    typeof e.note === "string"
  );
}

function loadEntries() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(data)) return [];
    return data.filter(isValidEntry);
  } catch {
    return [];
  }
}

function saveEntries() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    storageNote.textContent = "";
  } catch {
    storageNote.textContent = "Could not save. Your entries will be lost when you close this page.";
  }
}

/* ===== 4b. Sign in, and talk to the online database =====
   We use plain fetch() (no outside library), so our strict security rules stay strict. */
function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    if (
      s &&
      typeof s.access_token === "string" &&
      typeof s.refresh_token === "string" &&
      typeof s.user_id === "string" &&
      typeof s.email === "string" &&
      Number.isFinite(s.expires_at)
    ) {
      return s;
    }
  } catch {
    // broken data: act as if nobody is signed in
  }
  return null;
}

function saveSession(s) {
  session = s;
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // cannot store: the user will just have to sign in again next time
  }
}

function loadPendingDeletes() {
  try {
    const data = JSON.parse(localStorage.getItem(DELETES_KEY) || "[]");
    return Array.isArray(data) ? data.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function savePendingDeletes() {
  try {
    localStorage.setItem(DELETES_KEY, JSON.stringify(pendingDeletes));
  } catch {
    // ignore: worst case, a deleted entry comes back after the next sync
  }
}

function sessionFromResponse(data) {
  return {
    access_token: data.access_token, // the "pass" that proves who you are (lasts about an hour)
    refresh_token: data.refresh_token, // used to get a new pass without typing the password again
    expires_at: Math.floor(Date.now() / 1000) + (Number(data.expires_in) || 3600),
    user_id: data.user.id,
    email: data.user.email,
  };
}

async function signIn(email, password) {
  const res = await fetch(SUPABASE_URL + "/auth/v1/token?grant_type=password", {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    const error = new Error("sign in failed");
    error.status = res.status;
    try {
      const body = await res.json();
      error.code = body.error_code || body.code || ""; // like "invalid_credentials" or "email_not_confirmed"
    } catch {
      error.code = "";
    }
    throw error;
  }
  saveSession(sessionFromResponse(await res.json()));
}

// Sign up: make a NEW account. Supabase stores only a scrambled (hashed) copy of the password.
// If the project asks for email confirmation, there is no session yet: the person must click
// the link in their email first. Returns true when signed in right away.
async function signUp(email, password) {
  const res = await fetch(SUPABASE_URL + "/auth/v1/signup", {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    const error = new Error("sign up failed");
    error.status = res.status;
    try {
      const body = await res.json();
      error.code = body.error_code || body.code || ""; // like "weak_password" or "user_already_exists"
    } catch {
      error.code = "";
    }
    throw error;
  }
  const data = await res.json();
  if (data.access_token) {
    saveSession(sessionFromResponse(data));
    return true;
  }
  return false; // waiting for the email confirmation
}

let refreshing = null; // one refresh at a time, even if two requests need it
function freshSession() {
  if (!refreshing) {
    refreshing = (async () => {
      const res = await fetch(SUPABASE_URL + "/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      });
      if (!res.ok) {
        const error = new Error("refresh failed");
        error.status = res.status;
        error.authExpired = res.status >= 400 && res.status < 500; // the sign-in is no longer valid
        throw error;
      }
      saveSession(sessionFromResponse(await res.json()));
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

// One helper for every request to the database
async function api(path, options = {}, retried = false) {
  if (!session) throw new Error("not signed in");
  if (session.expires_at - 60 < Date.now() / 1000) await freshSession();

  const res = await fetch(SUPABASE_URL + path, {
    method: options.method || "GET",
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: "Bearer " + session.access_token,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  if (res.status === 401 && !retried) {
    await freshSession(); // our pass expired: get a new one and try once more
    return api(path, options, true);
  }
  if (!res.ok) {
    const error = new Error("request failed");
    error.status = res.status;
    throw error;
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function fetchServerEntries() {
  const all = [];
  for (let offset = 0; ; offset += 1000) {
    const rows = await api("/rest/v1/entries?select=id,type,category,cents,date,note&order=date.asc,id.asc&limit=1000&offset=" + offset);
    all.push(...rows);
    if (rows.length < 1000) break;
  }
  return all;
}

function toServerRow(e) {
  return { id: e.id, user_id: session.user_id, type: e.type, category: e.category, cents: e.cents, date: e.date, note: e.note };
}

function setSyncStatus(text) {
  $("sync-status").textContent = text;
}

/* Sync = make this device and the online database the same:
   1) send deletes done offline, 2) send entries not online yet, 3) download everything. */
let syncing = false;
let syncAgain = false;

async function syncNow() {
  if (!session) return;
  if (syncing) {
    syncAgain = true; // something changed while we were busy: run once more after
    return;
  }
  syncing = true;
  setSyncStatus("Saving online…");
  try {
    for (const id of [...pendingDeletes]) {
      await api("/rest/v1/entries?id=eq." + encodeURIComponent(id), { method: "DELETE", headers: { Prefer: "return=minimal" } });
      pendingDeletes = pendingDeletes.filter((x) => x !== id);
      savePendingDeletes();
    }

    const waiting = entries.filter((e) => e.synced !== true);
    if (waiting.length > 0) {
      await api("/rest/v1/entries?on_conflict=user_id,id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: waiting.map(toServerRow),
      });
      const sentIds = new Set(waiting.map((e) => e.id));
      entries = entries.map((e) => (sentIds.has(e.id) ? { ...e, synced: true } : e));
      saveEntries();
    }

    const rows = await fetchServerEntries();
    const fromServer = rows
      .map((r) => ({ ...r, synced: true }))
      .filter(isValidEntry)
      .filter((e) => !pendingDeletes.includes(e.id)); // deleted a moment ago: do not bring it back
    const notOnlineYet = entries.filter((e) => e.synced !== true); // added while we were syncing
    entries = [...fromServer, ...notOnlineYet];
    saveEntries();
    render();
    setSyncStatus("Saved online ✓");
  } catch (error) {
    if (error.authExpired) {
      signOutLocal("Please sign in again.");
    } else if (error instanceof TypeError) {
      setSyncStatus("No internet. Your entries are kept on this device and will go online later.");
    } else {
      setSyncStatus("Could not save online (error " + (error.status || "?") + "). Your entries are safe on this device.");
    }
  } finally {
    syncing = false;
    if (syncAgain && session) {
      syncAgain = false;
      syncNow();
    }
  }
}

/* ===== 4c. Show the sign-in screen or the app ===== */
function showApp() {
  $("login-section").hidden = true;
  $("app-content").hidden = false;
  $("signed-in-as").textContent = session.email;
  $("skip-link").href = "#amount";
}

function showLogin(message) {
  $("app-content").hidden = true;
  $("login-section").hidden = false;
  $("login-error").textContent = message || "";
  $("skip-link").href = "#login-email";
}

function signOutLocal(message) {
  saveSession(null);
  entries = []; // the next person to sign in must not see these
  saveEntries();
  pendingDeletes = [];
  savePendingDeletes();
  setSyncStatus("");
  render();
  showLogin(message);
}

/* ===== 5. Reading the form ===== */
// "1,250.50", "₱ 250", "250" are fine. "abc", "-5", "1.234" are not.
function parsePesos(text) {
  const clean = text.replace(/[₱,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const cents = Math.round(Number(clean) * 100);
  if (cents <= 0 || cents > MAX_CENTS) return null;
  return cents;
}

function currentType() {
  return form.elements.type.value; // "expense" or "income"
}

function fillCategories() {
  const list = currentType() === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  categorySelect.replaceChildren();
  for (const [value, label] of Object.entries(list)) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    categorySelect.append(option);
  }
}

function categoryLabel(entry) {
  const list = entry.type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  return list[entry.category] || "Other";
}

/* ===== 6. Calculations ===== */
function sum(list, type) {
  return list.filter((e) => e.type === type).reduce((total, e) => total + e.cents, 0);
}

function entriesOfMonth(month) {
  return entries
    .filter((e) => monthOf(e.date) === month)
    .sort((a, b) => (a.date === b.date ? (a.id < b.id ? 1 : -1) : a.date < b.date ? 1 : -1)); // newest first
}

/* ===== 7. Drawing the screen (always drawn FROM the entries array) ===== */
function render() {
  // Balance: everything ever entered
  const balance = sum(entries, "income") - sum(entries, "expense");
  $("balance").textContent = formatPeso(balance);
  $("balance-note").textContent =
    entries.length === 0 ? "Add your first entry below." : balance < 0 ? "You spent more than you received." : "";

  // Month
  const monthEntries = entriesOfMonth(viewMonth);
  const income = sum(monthEntries, "income");
  const expense = sum(monthEntries, "expense");
  $("month-name").textContent = monthLabel(viewMonth);
  $("month-title").textContent = viewMonth === monthOf(todayString()) ? "This month" : "Month totals";
  $("month-income").textContent = formatPeso(income);
  $("month-expense").textContent = formatPeso(expense);
  $("month-net").textContent = formatPeso(income - expense);

  renderChart(monthEntries, expense);
  renderEntries(monthEntries);
}

function renderChart(monthEntries, totalExpense) {
  const chart = $("chart");
  chart.replaceChildren();

  const byCategory = {};
  for (const e of monthEntries) {
    if (e.type === "expense") byCategory[e.category] = (byCategory[e.category] || 0) + e.cents;
  }
  const rows = Object.entries(byCategory).sort((a, b) => b[1] - a[1]); // biggest first

  $("chart-empty").hidden = rows.length > 0;
  for (const [category, cents] of rows) {
    const percent = Math.round((cents / totalExpense) * 100);

    const item = document.createElement("li");
    const head = document.createElement("div");
    head.className = "chart-head";
    const name = document.createElement("span");
    name.className = "chart-name";
    name.textContent = EXPENSE_CATEGORIES[category] || "Other";
    const value = document.createElement("span");
    value.className = "chart-value";
    value.textContent = formatPeso(cents) + " (" + (percent < 1 ? "less than 1" : percent) + "%)";
    head.append(name, value);

    const track = document.createElement("div");
    track.className = "chart-track";
    const bar = document.createElement("span");
    bar.className = "chart-bar";
    bar.style.width = Math.max(percent, 1) + "%"; // set from JavaScript, allowed by our security rules
    track.append(bar);

    item.append(head, track);
    chart.append(item);
  }
}

function renderEntries(monthEntries) {
  const list = $("entries");
  list.replaceChildren();
  $("entries-empty").hidden = monthEntries.length > 0;

  for (const e of monthEntries) {
    const item = document.createElement("li");

    const main = document.createElement("div");
    main.className = "entry-main";
    const title = document.createElement("div");
    title.className = "entry-title";
    title.textContent = (e.type === "income" ? "Received: " : "Spent: ") + categoryLabel(e);
    const sub = document.createElement("div");
    sub.className = "entry-sub";
    sub.textContent = dayLabel(e.date) + (e.note ? " · " + e.note : "") + (e.synced === true ? "" : " · not online yet");
    main.append(title, sub);

    const amount = document.createElement("div");
    amount.className = "entry-amount";
    amount.textContent = (e.type === "income" ? "+ " : "− ") + formatPeso(e.cents); // sign AND words: not color alone

    const del = document.createElement("button");
    del.type = "button";
    del.className = "delete";
    del.dataset.id = e.id;
    del.textContent = "Delete";
    del.setAttribute("aria-label", "Delete " + title.textContent + ", " + formatPeso(e.cents) + ", " + sub.textContent);

    item.append(main, amount, del);
    list.append(item);
  }
}

/* ===== 8. Export to CSV (opens in Excel and Google Sheets) ===== */
function csvCell(value) {
  let text = String(value);
  // A cell that starts with = + - @ can run as a formula in Excel. A leading ' makes it plain text.
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"'; // quotes around every cell; inner quotes doubled
}

function buildCsv() {
  const rows = [["Date", "Type", "Category", "Amount (PHP)", "Note"]];
  const sorted = [...entries].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const e of sorted) {
    rows.push([
      e.date,
      e.type === "income" ? "Income" : "Expense",
      categoryLabel(e),
      (e.cents / 100).toFixed(2), // plain number, so Excel can add it up
      e.note,
    ]);
  }
  // "﻿" at the start tells Excel the file is UTF-8, so letters like ñ show correctly
  return "﻿" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

function exportCsv() {
  if (entries.length === 0) {
    $("export-note").textContent = "There is nothing to download yet.";
    return;
  }
  const blob = new Blob([buildCsv()], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "family-budget-" + todayString() + ".csv";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $("export-note").textContent = "Downloaded: " + link.download + " (look in your Downloads folder).";
}

/* ===== 9. Listening to the user ===== */
form.addEventListener("submit", (event) => {
  event.preventDefault(); // do not reload the page
  savedNote.textContent = "";

  const cents = parsePesos(amountInput.value);
  const date = dateInput.value;
  amountError.textContent = "";
  dateError.textContent = "";

  if (cents === null) {
    amountError.textContent = "Please type the amount in pesos, like 250 or 1,250.50.";
    amountInput.setAttribute("aria-invalid", "true");
    amountInput.focus();
    return;
  }
  amountInput.removeAttribute("aria-invalid");
  if (!isRealDate(date)) {
    dateError.textContent = "Please choose a date.";
    dateInput.setAttribute("aria-invalid", "true");
    dateInput.focus();
    return;
  }
  dateInput.removeAttribute("aria-invalid");

  entries.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    type: currentType(),
    category: categorySelect.value,
    cents: cents,
    date: date,
    note: noteInput.value.trim(),
    synced: false, // not online yet: syncNow() sends it and flips this to true
  });
  saveEntries();
  viewMonth = monthOf(date); // show the month we just added to, so you can see it
  render();
  syncNow();

  savedNote.textContent = "Saved: " + formatPeso(cents) + ".";
  amountInput.value = "";
  noteInput.value = "";
  amountInput.focus(); // ready for the next one
});

form.addEventListener("change", (event) => {
  if (event.target.name === "type") fillCategories(); // Spent and Received have different categories
});

amountInput.addEventListener("input", () => {
  amountError.textContent = "";
  amountInput.removeAttribute("aria-invalid");
});

$("prev-month").addEventListener("click", () => {
  viewMonth = shiftMonth(viewMonth, -1);
  render();
});
$("next-month").addEventListener("click", () => {
  viewMonth = shiftMonth(viewMonth, 1);
  render();
});

$("entries").addEventListener("click", (event) => {
  const button = event.target.closest(".delete");
  if (!button) return;
  // Deleting cannot be undone, so ask first
  if (!window.confirm("Delete this entry? This cannot be undone.")) return;
  entries = entries.filter((e) => e.id !== button.dataset.id);
  saveEntries();
  pendingDeletes.push(button.dataset.id); // remember to delete it online too
  savePendingDeletes();
  render();
  syncNow();
  $("list-title").setAttribute("tabindex", "-1");
  $("list-title").focus(); // the deleted button is gone, so move focus somewhere safe
});

$("export").addEventListener("click", exportCsv);

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = $("login-email").value.trim();
  const password = $("login-password").value;
  $("login-error").textContent = "";
  if (!email || !password) {
    $("login-error").textContent = "Please type your email and your password.";
    return;
  }
  $("login-info").textContent = "";
  if (creating && password.length < 8) {
    $("login-error").textContent = "Please use a password with at least 8 characters.";
    return;
  }
  const button = $("login-button");
  button.disabled = true;
  button.textContent = creating ? "Creating…" : "Signing in…";
  try {
    const signedIn = creating ? await signUp(email, password) : (await signIn(email, password), true);
    $("login-password").value = ""; // do not leave the password sitting in the box
    if (!signedIn) {
      setMode(false);
      $("login-info").textContent = "Account created. We sent a link to your email: open it, then sign in here.";
      return;
    }
    showApp();
    render();
    amountInput.focus();
    syncNow(); // this also sends any entries saved on this device before you signed in
  } catch (error) {
    $("login-error").textContent =
      error instanceof TypeError
        ? "No internet. Please try again."
        : error.code === "email_not_confirmed"
          ? "This email is not confirmed yet. Open the link we sent to your email, then sign in."
          : error.code === "invalid_credentials"
            ? "Wrong email or password."
            : error.code === "user_already_exists"
              ? "This email already has an account. Please sign in instead."
              : error.code === "weak_password"
                ? "That password is too weak. Use at least 8 characters, not a common word."
                : error.status === 429
                  ? "Too many tries. Please wait a few minutes."
                  : "Could not " + (creating ? "create the account" : "sign in") + " (error " + error.status + (error.code ? ": " + error.code : "") + ").";
  } finally {
    button.disabled = false;
    button.textContent = creating ? "Create account" : "Sign in";
  }
});

// Switch the same form between "Sign in" and "Create account"
let creating = false;
function setMode(createMode) {
  creating = createMode;
  $("login-title").textContent = creating ? "Create account" : "Sign in";
  $("login-help").textContent = creating
    ? "Choose an email and a password (at least 8 characters). Your entries will be private to this account."
    : "Sign in to see your entries on this device. Use the same email and password on your phone and your computer.";
  $("login-button").textContent = creating ? "Create account" : "Sign in";
  $("mode-toggle").textContent = creating ? "I already have an account" : "New here? Create an account";
  $("login-password").autocomplete = creating ? "new-password" : "current-password";
  $("login-error").textContent = "";
}
$("mode-toggle").addEventListener("click", () => setMode(!creating));

$("sign-out").addEventListener("click", async () => {
  if (navigator.onLine) await syncNow(); // try to send everything first
  const waiting = entries.some((e) => e.synced !== true) || pendingDeletes.length > 0;
  if (waiting && !window.confirm("Some entries are not online yet. If you sign out now, they will be lost. Sign out anyway?")) return;
  signOutLocal("");
});

dateInput.value = todayString();
fillCategories();
render();
if (session) {
  showApp();
  syncNow(); // get the newest entries from the online database
} else {
  showLogin();
}

// Come back to the app, or get internet again: sync, so phone and computer stay the same
window.addEventListener("online", syncNow);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") syncNow();
});

/* ===== 10. Work without internet (PWA) =====
   Ask the browser to start the service worker in sw.js. It saves the app's files so the app
   opens offline. This only works on https:// sites and on localhost. */
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {
      // Not a problem: the app still works online, it just will not work offline
    });
  });
}
