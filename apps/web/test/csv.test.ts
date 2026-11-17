import { describe, expect, it } from "vitest";
import { importProductsCsv, parseCsv, PRODUCTS_CSV_TEMPLATE } from "../lib/csv";
import { formatNaira, koboToNairaInput, parseNairaToKobo } from "../lib/money";

describe("parseNairaToKobo", () => {
  it.each([
    ["28500", 2_850_000],
    ["₦28,500", 2_850_000],
    ["N 3,500", 350_000],
    ["NGN4500", 450_000],
    ["1250.5", 125_050],
    ["1250.05", 125_005],
    ["0", 0],
  ])("%s → %d kobo", (input, kobo) => expect(parseNairaToKobo(input)).toBe(kobo));

  it.each(["", "abc", "-500", "12.345", "1e5", "₦", "5 000"])("rejects %j", (input) => expect(parseNairaToKobo(input)).toBeNull());

  it("round-trips for the edit box and formats for display", () => {
    expect(koboToNairaInput(2_850_000)).toBe("28500");
    expect(koboToNairaInput("125050")).toBe("1250.50");
    expect(formatNaira(2_850_000)).toBe("₦28,500");
  });
});

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, commas and newlines in fields, CRLF and BOM", () => {
    const text = '﻿name,description\r\n"Wrap Dress","Bold print, ""limited"" run"\r\n"Tote","line1\nline2"\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      ["name", "description"],
      ["Wrap Dress", 'Bold print, "limited" run'],
      ["Tote", "line1\nline2"],
    ]);
  });
});

describe("importProductsCsv", () => {
  it("reads the downloadable template", () => {
    const r = importProductsCsv(PRODUCTS_CSV_TEMPLATE);
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ name: "Ankara Wrap Dress", variant: "S / M / L", price: "28500", in_stock: true });
  });

  it("matches header aliases and stock wording", () => {
    const r = importProductsCsv("Item,Amount,Size,Availability,Details\nGele,\"₦18,000\",Gold,sold out,Pre-tied\nBracelet,6500,,yes,\n");
    expect(r.rows).toEqual([
      { name: "Gele", price: "18,000", variant: "Gold", in_stock: false, description: "Pre-tied" },
      { name: "Bracelet", price: "6500", variant: "", in_stock: true, description: "" },
    ]);
  });

  it("reports bad rows with line numbers and keeps the good ones", () => {
    const r = importProductsCsv("name,price\nGood,1000\n,2000\nBad price,abc\n");
    expect(r.rows.map((x) => x.name)).toEqual(["Good"]);
    expect(r.errors).toEqual([
      { line: 3, message: "missing product name" },
      { line: 4, message: '"abc" isn\'t a valid price' },
    ]);
  });

  it("says which required columns are missing", () => {
    expect(importProductsCsv("title,colour\nx,red\n").missingColumns).toEqual(["price"]);
  });
});
