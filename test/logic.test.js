// A test = a small program that runs your code with known input
// and checks that the answer is the one you expect.
import { describe, it, expect } from "vitest";
import { parsePesos, addEntry, sum, balanceOf, entriesOfMonth, buildCsv } from "../logic.js";

// Money is in centavos: 1500000 = ₱15,000.00
const salary = { type: "income", category: "salary", cents: 1500000, date: "2026-12-15", note: "kinsenas" };
const food = { type: "expense", category: "food", cents: 25050, date: "2026-12-17", note: "palengke" };
const load = { type: "expense", category: "load", cents: 10000, date: "2026-11-30", note: "" };

// Build the list the same way the app does: one addEntry at a time
const sample = () => [salary, food, load].reduce(addEntry, []);

describe("adding income and expenses", () => {
  it("turns typed pesos into centavos", () => {
    expect(parsePesos("250")).toBe(25000);
    expect(parsePesos("₱ 1,250.50")).toBe(125050);
  });

  it("refuses amounts that are not money", () => {
    for (const bad of ["", "abc", "-5", "0", "1.234"]) {
      expect(parsePesos(bad)).toBeNull();
    }
  });

  it("adds an income entry", () => {
    const list = addEntry([], salary);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ ...salary, synced: false });
    expect(list[0].id).toBeTruthy();
  });

  it("adds an expense without changing the old list", () => {
    const before = addEntry([], salary);
    const after = addEntry(before, { ...food, note: "  palengke  " });
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(2);
    expect(after[1]).toMatchObject(food); // extra spaces in the note are removed
  });
});

describe("totals", () => {
  it("adds up all income", () => {
    expect(sum(sample(), "income")).toBe(1500000);
  });

  it("adds up all expenses", () => {
    expect(sum(sample(), "expense")).toBe(35050);
  });

  it("counts only the chosen month", () => {
    const december = entriesOfMonth(sample(), "2026-12");
    expect(sum(december, "expense")).toBe(25050);
    expect(december.map((e) => e.date)).toEqual(["2026-12-17", "2026-12-15"]); // newest first
  });
});

describe("balance", () => {
  it("is income minus expenses", () => {
    expect(balanceOf(sample())).toBe(1464950);
  });

  it("goes below zero when you spend more than you received", () => {
    expect(balanceOf(addEntry([], food))).toBe(-25050);
  });

  it("is zero when there are no entries", () => {
    expect(balanceOf([])).toBe(0);
  });
});

describe("CSV export", () => {
  it("writes a header and one line per entry, oldest first", () => {
    expect(buildCsv(sample())).toBe(
      "\uFEFF" +
        '"Date","Type","Category","Amount (PHP)","Note"\r\n' +
        '"2026-11-30","Expense","Load","100.00",""\r\n' +
        '"2026-12-15","Income","Salary","15000.00","kinsenas"\r\n' +
        '"2026-12-17","Expense","Food","250.50","palengke"\r\n',
    );
  });

  it("keeps commas and quotes inside one cell", () => {
    const list = addEntry([], { ...food, note: 'bugas, "premium"' });
    expect(buildCsv(list)).toContain('"bugas, ""premium"""');
  });

  it("stops a note from running as an Excel formula", () => {
    const list = addEntry([], { ...food, note: "=1+1" });
    expect(buildCsv(list)).toContain('"\'=1+1"');
  });
});
