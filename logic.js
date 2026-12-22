/* The "thinking" part of the budget tracker: money, totals and CSV.
   Nothing here touches the screen, the internet or localStorage, so the tests in
   test/logic.test.js can run these functions without opening a browser.
   app.js imports them from this file. */

export const EXPENSE_CATEGORIES = {
  food: "Food",
  load: "Load",
  transport: "Transport",
  electricity: "Electricity",
  school: "School",
  rent: "Rent",
  padala: "Padala",
  other: "Other",
};
export const INCOME_CATEGORIES = {
  salary: "Salary",
  padala: "Padala received",
  business: "Business",
  other: "Other",
};

export const MAX_CENTS = 99999999999; // about ₱1 billion: more than any family needs, and still exact

/* ===== Dates ===== */
export function monthOf(dateString) {
  return dateString.slice(0, 7);
}
export function isRealDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const check = new Date(y, m - 1, d);
  return y >= 2000 && check.getFullYear() === y && check.getMonth() === m - 1 && check.getDate() === d;
}

/* ===== Entries ===== */
export function isValidEntry(e) {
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

// "1,250.50", "₱ 250", "250" are fine. "abc", "-5", "1.234" are not.
export function parsePesos(text) {
  const clean = text.replace(/[₱,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const cents = Math.round(Number(clean) * 100);
  if (cents <= 0 || cents > MAX_CENTS) return null;
  return cents;
}

// Returns a NEW list with one more entry (the old list is not changed)
export function addEntry(list, { type, category, cents, date, note }) {
  const entry = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    type,
    category,
    cents,
    date,
    note: note.trim(),
    synced: false, // not online yet: syncNow() sends it and flips this to true
  };
  return [...list, entry];
}

export function categoryLabel(entry) {
  const list = entry.type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  return list[entry.category] || "Other";
}

/* ===== Calculations ===== */
export function sum(list, type) {
  return list.filter((e) => e.type === type).reduce((total, e) => total + e.cents, 0);
}

export function balanceOf(list) {
  return sum(list, "income") - sum(list, "expense");
}

export function entriesOfMonth(list, month) {
  return list
    .filter((e) => monthOf(e.date) === month)
    .sort((a, b) => (a.date === b.date ? (a.id < b.id ? 1 : -1) : a.date < b.date ? 1 : -1)); // newest first
}

/* ===== CSV (opens in Excel and Google Sheets) ===== */
export function csvCell(value) {
  let text = String(value);
  // A cell that starts with = + - @ can run as a formula in Excel. A leading ' makes it plain text.
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"'; // quotes around every cell; inner quotes doubled
}

export function buildCsv(list) {
  const rows = [["Date", "Type", "Category", "Amount (PHP)", "Note"]];
  const sorted = [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const e of sorted) {
    rows.push([
      e.date,
      e.type === "income" ? "Income" : "Expense",
      categoryLabel(e),
      (e.cents / 100).toFixed(2), // plain number, so Excel can add it up
      e.note,
    ]);
  }
  // "\uFEFF" at the start tells Excel the file is UTF-8, so letters like ñ show correctly
  return "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
