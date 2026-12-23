// The money, totals and CSV functions live in logic.js, so they can be tested (see test/).
import {
  EXPENSE_CATEGORIES, INCOME_CATEGORIES, monthOf, isRealDate, isValidEntry, parsePesos,
  addEntry, categoryLabel, sum, balanceOf, entriesOfMonth, buildCsv,
} from "./logic.js";

/* ===== 1. The data =====
   One array of entries is the "truth". Each entry looks like:
   { id: "k3j9x", type: "expense", category: "food", cents: 25000, date: "2026-12-17", note: "palengke" }
   Money is kept in CENTAVOS (whole numbers): 250.00 pesos = 25000. Computers add whole numbers
   exactly, but 0.1 + 0.2 in decimals gives 0.30000000000000004. */
const STORAGE_KEY = "family-budget.entries.v1";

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
function twoDigits(n) {
  return String(n).padStart(2, "0");
}
function monthString(date) {
  return date.getFullYear() + "-" + twoDigits(date.getMonth() + 1);
}

function todayString() {
  const today = new Date();
  return monthString(today) + "-" + twoDigits(today.getDate());
}
function shiftMonth(month, by) {
  const [y, m] = month.split("-").map(Number);
  return monthString(new Date(y, m - 1 + by, 1));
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
// Read saved JSON. Missing or broken data gives back the fallback.
function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function readList(key, isGood) {
  const data = readJson(key, []);
  return Array.isArray(data) ? data.filter(isGood) : [];
}

function loadEntries() {
  return readList(STORAGE_KEY, isValidEntry);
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
function isGoodSession(s) {
  const textFields = ["access_token", "refresh_token", "user_id", "email"];
  return Boolean(s) && textFields.every((field) => typeof s[field] === "string") && Number.isFinite(s.expires_at);
}

function loadSession() {
  const saved = readJson(SESSION_KEY, null);
  return isGoodSession(saved) ? saved : null;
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
  return readList(DELETES_KEY, (id) => typeof id === "string");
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

// Every request to the sign-in service looks the same
function authRequest(path, body) {
  return fetch(SUPABASE_URL + "/auth/v1/" + path, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function requestError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

// Like requestError, plus the server's short code, like "invalid_credentials" or "weak_password"
async function authError(message, res) {
  const error = requestError(message, res.status);
  try {
    const body = await res.json();
    error.code = body.error_code || body.code || "";
  } catch {
    error.code = "";
  }
  return error;
}

async function signIn(email, password) {
  const res = await authRequest("token?grant_type=password", { email, password });
  if (!res.ok) throw await authError("sign in failed", res);
  saveSession(sessionFromResponse(await res.json()));
}

// Sign up: make a NEW account. Supabase stores only a scrambled (hashed) copy of the password.
// If the project asks for email confirmation, there is no session yet: the person must click
// the link in their email first. Returns true when signed in right away.
async function signUp(email, password) {
  const res = await authRequest("signup", { email, password });
  if (!res.ok) throw await authError("sign up failed", res);
  const data = await res.json();
  if (!data.access_token) return false; // waiting for the email confirmation
  saveSession(sessionFromResponse(data));
  return true;
}

async function renewSession() {
  const res = await authRequest("token?grant_type=refresh_token", { refresh_token: session.refresh_token });
  if (!res.ok) {
    const error = requestError("refresh failed", res.status);
    error.authExpired = res.status >= 400 && res.status < 500; // the sign-in is no longer valid
    throw error;
  }
  saveSession(sessionFromResponse(await res.json()));
}

let refreshing = null; // one refresh at a time, even if two requests need it
function freshSession() {
  if (!refreshing) {
    refreshing = renewSession().finally(() => {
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
  if (!res.ok) throw requestError("request failed", res.status);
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

async function sendPendingDeletes() {
  for (const id of [...pendingDeletes]) {
    await api("/rest/v1/entries?id=eq." + encodeURIComponent(id), { method: "DELETE", headers: { Prefer: "return=minimal" } });
    pendingDeletes = pendingDeletes.filter((x) => x !== id);
    savePendingDeletes();
  }
}

const isWaiting = (entry) => entry.synced !== true; // not online yet

async function sendEntries(waiting) {
  await api("/rest/v1/entries?on_conflict=user_id,id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: waiting.map(toServerRow),
  });
  const sentIds = new Set(waiting.map((e) => e.id));
  entries = entries.map((e) => (sentIds.has(e.id) ? { ...e, synced: true } : e));
  saveEntries();
}

async function downloadEntries() {
  const rows = await fetchServerEntries();
  const fromServer = rows
    .map((r) => ({ ...r, synced: true }))
    .filter(isValidEntry)
    .filter((e) => !pendingDeletes.includes(e.id)); // deleted a moment ago: do not bring it back
  const addedMeanwhile = entries.filter(isWaiting); // added while we were syncing
  entries = [...fromServer, ...addedMeanwhile];
  saveEntries();
}

function handleSyncError(error) {
  if (error.authExpired) {
    signOutLocal("Please sign in again.");
  } else if (error instanceof TypeError) {
    setSyncStatus("No internet. Your entries are kept on this device and will go online later.");
  } else {
    setSyncStatus("Could not save online (error " + (error.status || "?") + "). Your entries are safe on this device.");
  }
}

async function syncNow() {
  if (!session) return;
  if (syncing) {
    syncAgain = true; // something changed while we were busy: run once more after
    return;
  }
  syncing = true;
  setSyncStatus("Saving online…");
  try {
    // Only "await" when there is something to send: every await pauses, and a new entry could slip in
    if (pendingDeletes.length > 0) await sendPendingDeletes();
    const waiting = entries.filter(isWaiting);
    if (waiting.length > 0) await sendEntries(waiting);
    await downloadEntries();
    render();
    setSyncStatus("Saved online ✓");
  } catch (error) {
    handleSyncError(error);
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
function currentType() {
  return form.elements.type.value; // "expense" or "income"
}

// Make a new element with a class and text
function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function fillCategories() {
  const list = currentType() === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  categorySelect.replaceChildren();
  for (const [value, label] of Object.entries(list)) {
    const option = make("option", "", label);
    option.value = value;
    categorySelect.append(option);
  }
}

/* ===== 7. Drawing the screen (always drawn FROM the entries array) ===== */
function renderBalance() {
  const balance = balanceOf(entries);
  $("balance").textContent = formatPeso(balance); // everything ever entered
  let note = "";
  if (entries.length === 0) note = "Add your first entry below.";
  else if (balance < 0) note = "You spent more than you received.";
  $("balance-note").textContent = note;
}

function renderMonthTotals(income, expense) {
  $("month-name").textContent = monthLabel(viewMonth);
  $("month-title").textContent = viewMonth === monthOf(todayString()) ? "This month" : "Month totals";
  $("month-income").textContent = formatPeso(income);
  $("month-expense").textContent = formatPeso(expense);
  $("month-net").textContent = formatPeso(income - expense);
}

function render() {
  renderBalance();
  const monthEntries = entriesOfMonth(entries, viewMonth);
  const expense = sum(monthEntries, "expense");
  renderMonthTotals(sum(monthEntries, "income"), expense);
  renderChart(monthEntries, expense);
  renderEntries(monthEntries);
}

// How much was spent in each category, biggest first
function expensesByCategory(monthEntries) {
  const totals = {};
  for (const e of monthEntries) {
    if (e.type === "expense") totals[e.category] = (totals[e.category] || 0) + e.cents;
  }
  return Object.entries(totals).sort((a, b) => b[1] - a[1]);
}

function chartRow(category, cents, totalExpense) {
  const percent = Math.round((cents / totalExpense) * 100);

  const head = make("div", "chart-head");
  head.append(
    make("span", "chart-name", EXPENSE_CATEGORIES[category] || "Other"),
    make("span", "chart-value", formatPeso(cents) + " (" + (percent < 1 ? "less than 1" : percent) + "%)")
  );

  const bar = make("span", "chart-bar");
  bar.style.width = Math.max(percent, 1) + "%"; // set from JavaScript, allowed by our security rules
  const track = make("div", "chart-track");
  track.append(bar);

  const item = make("li");
  item.append(head, track);
  return item;
}

function renderChart(monthEntries, totalExpense) {
  const rows = expensesByCategory(monthEntries);
  $("chart-empty").hidden = rows.length > 0;
  $("chart").replaceChildren(...rows.map(([category, cents]) => chartRow(category, cents, totalExpense)));
}

function deleteButton(entry, title, details) {
  const button = make("button", "delete", "Delete");
  button.type = "button";
  button.dataset.id = entry.id;
  button.setAttribute("aria-label", "Delete " + title + ", " + formatPeso(entry.cents) + ", " + details);
  return button;
}

function entryRow(e) {
  const isIncome = e.type === "income";
  const title = (isIncome ? "Received: " : "Spent: ") + categoryLabel(e);
  const details = dayLabel(e.date) + (e.note ? " · " + e.note : "") + (isWaiting(e) ? " · not online yet" : "");

  const main = make("div", "entry-main");
  main.append(make("div", "entry-title", title), make("div", "entry-sub", details));
  const amount = make("div", "entry-amount", (isIncome ? "+ " : "− ") + formatPeso(e.cents)); // sign AND words: not color alone

  const item = make("li");
  item.append(main, amount, deleteButton(e, title, details));
  return item;
}

function renderEntries(monthEntries) {
  $("entries-empty").hidden = monthEntries.length > 0;
  $("entries").replaceChildren(...monthEntries.map(entryRow));
}

/* ===== 8. Export to CSV (opens in Excel and Google Sheets) ===== */
function exportCsv() {
  if (entries.length === 0) {
    $("export-note").textContent = "There is nothing to download yet.";
    return;
  }
  const blob = new Blob([buildCsv(entries)], { type: "text/csv;charset=utf-8" });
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
function showFieldError(input, errorBox, message) {
  errorBox.textContent = message;
  input.setAttribute("aria-invalid", "true");
  input.focus();
}

function clearFieldError(input, errorBox) {
  errorBox.textContent = "";
  input.removeAttribute("aria-invalid");
}

function addFromForm(event) {
  event.preventDefault(); // do not reload the page
  savedNote.textContent = "";

  const cents = parsePesos(amountInput.value);
  const date = dateInput.value;
  amountError.textContent = "";
  dateError.textContent = "";

  if (cents === null) {
    showFieldError(amountInput, amountError, "Please type the amount in pesos, like 250 or 1,250.50.");
    return;
  }
  amountInput.removeAttribute("aria-invalid");
  if (!isRealDate(date)) {
    showFieldError(dateInput, dateError, "Please choose a date.");
    return;
  }
  dateInput.removeAttribute("aria-invalid");

  entries = addEntry(entries, {
    type: currentType(),
    category: categorySelect.value,
    cents: cents,
    date: date,
    note: noteInput.value,
  });
  saveEntries();
  viewMonth = monthOf(date); // show the month we just added to, so you can see it
  render();
  syncNow();

  savedNote.textContent = "Saved: " + formatPeso(cents) + ".";
  amountInput.value = "";
  noteInput.value = "";
  amountInput.focus(); // ready for the next one
}

function showMonth(step) {
  viewMonth = shiftMonth(viewMonth, step);
  render();
}

function deleteEntry(event) {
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
}

form.addEventListener("submit", addFromForm);

form.addEventListener("change", (event) => {
  if (event.target.name === "type") fillCategories(); // Spent and Received have different categories
});

amountInput.addEventListener("input", () => clearFieldError(amountInput, amountError));
$("prev-month").addEventListener("click", () => showMonth(-1));
$("next-month").addEventListener("click", () => showMonth(1));
$("entries").addEventListener("click", deleteEntry);
$("export").addEventListener("click", exportCsv);

/* The sign-in form. One table of friendly messages is easier to read than a chain of "? :". */
const AUTH_MESSAGES = {
  email_not_confirmed: "This email is not confirmed yet. Open the link we sent to your email, then sign in.",
  invalid_credentials: "Wrong email or password.",
  user_already_exists: "This email already has an account. Please sign in instead.",
  weak_password: "That password is too weak. Use at least 8 characters, not a common word.",
};

let creating = false; // false = "Sign in", true = "Create account"
const loginButtonLabel = () => (creating ? "Create account" : "Sign in");

function authMessage(error) {
  if (error instanceof TypeError) return "No internet. Please try again.";
  if (Object.hasOwn(AUTH_MESSAGES, error.code)) return AUTH_MESSAGES[error.code];
  if (error.status === 429) return "Too many tries. Please wait a few minutes.";
  const action = creating ? "create the account" : "sign in";
  return "Could not " + action + " (error " + error.status + (error.code ? ": " + error.code : "") + ").";
}

// What is wrong with what was typed? Empty text = nothing.
function loginProblem(email, password) {
  if (!email || !password) return "Please type your email and your password.";
  if (creating && password.length < 8) return "Please use a password with at least 8 characters.";
  return "";
}

// Returns false when the new account still has to be confirmed by email
async function authenticate(email, password) {
  if (creating) return signUp(email, password);
  await signIn(email, password);
  return true;
}

async function submitLogin(event) {
  event.preventDefault();
  const email = $("login-email").value.trim();
  const password = $("login-password").value;
  $("login-error").textContent = "";
  if (email && password) $("login-info").textContent = "";
  const problem = loginProblem(email, password);
  if (problem) {
    $("login-error").textContent = problem;
    return;
  }
  const button = $("login-button");
  button.disabled = true;
  button.textContent = creating ? "Creating…" : "Signing in…";
  try {
    const signedIn = await authenticate(email, password);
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
    $("login-error").textContent = authMessage(error);
  } finally {
    button.disabled = false;
    button.textContent = loginButtonLabel();
  }
}

// Switch the same form between "Sign in" and "Create account"
function setMode(createMode) {
  creating = createMode;
  $("login-title").textContent = loginButtonLabel();
  $("login-help").textContent = creating
    ? "Choose an email and a password (at least 8 characters). Your entries will be private to this account."
    : "Sign in to see your entries on this device. Use the same email and password on your phone and your computer.";
  $("login-button").textContent = loginButtonLabel();
  $("mode-toggle").textContent = creating ? "I already have an account" : "New here? Create an account";
  $("login-password").autocomplete = creating ? "new-password" : "current-password";
  $("login-error").textContent = "";
}

async function signOut() {
  if (navigator.onLine) await syncNow(); // try to send everything first
  const notSent = entries.some(isWaiting) || pendingDeletes.length > 0;
  if (notSent && !window.confirm("Some entries are not online yet. If you sign out now, they will be lost. Sign out anyway?")) return;
  signOutLocal("");
}

$("login-form").addEventListener("submit", submitLogin);
$("mode-toggle").addEventListener("click", () => setMode(!creating));
$("sign-out").addEventListener("click", signOut);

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
