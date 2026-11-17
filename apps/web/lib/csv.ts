import { parseNairaToKobo } from "./money";

/** RFC 4180-ish CSV parser: quoted fields, escaped quotes (""), commas/newlines inside quotes, CRLF, BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"' && field === "") inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

const ALIASES: Record<string, string[]> = {
  name: ["name", "product", "product name", "item", "item name", "title"],
  price: ["price", "amount", "cost", "price (ngn)", "price (₦)", "price ngn", "selling price", "unit price"],
  variant: ["variant", "variants", "size", "sizes", "colour", "color", "option", "options"],
  description: ["description", "details", "desc", "notes"],
  in_stock: ["in stock", "in_stock", "available", "availability", "stock", "status"],
};

export type ProductDraft = {
  name: string;
  variant: string;
  price: string; // naira, as typed
  in_stock: boolean;
  description: string;
}

export interface CsvImport {
  rows: ProductDraft[];
  errors: { line: number; message: string }[];
  missingColumns: string[];
}

const NO = /^(no|n|false|0|out|out of stock|sold out|unavailable|not available)$/i;

/** Map a price-list CSV to product rows. Header names are matched loosely (see ALIASES). */
export function importProductsCsv(text: string): CsvImport {
  const table = parseCsv(text);
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const col: Partial<Record<keyof typeof ALIASES, number>> = {};
  for (const [k, names] of Object.entries(ALIASES)) {
    const i = header.findIndex((h) => names.includes(h));
    if (i >= 0) col[k as keyof typeof ALIASES] = i;
  }
  const missingColumns = (["name", "price"] as const).filter((k) => col[k] === undefined);
  if (missingColumns.length) return { rows: [], errors: [], missingColumns };

  const rows: ProductDraft[] = [];
  const errors: CsvImport["errors"] = [];
  table.slice(1).forEach((r, idx) => {
    const line = idx + 2;
    const get = (k: keyof typeof ALIASES) => (col[k] === undefined ? "" : (r[col[k]!] ?? "").trim());
    const name = get("name");
    const price = get("price");
    if (!name) return errors.push({ line, message: "missing product name" });
    if (parseNairaToKobo(price) === null) return errors.push({ line, message: `"${price || "(empty)"}" isn't a valid price` });
    const stock = get("in_stock");
    rows.push({ name: name.slice(0, 200), variant: get("variant").slice(0, 200), price: price.replace(/^(₦|ngn|n)\s*/i, ""), in_stock: stock ? !NO.test(stock) : true, description: get("description").slice(0, 2000) });
  });
  return { rows, errors, missingColumns: [] };
}

export const PRODUCTS_CSV_TEMPLATE =
  "name,variant,price,in_stock,description\n" +
  'Ankara Wrap Dress,S / M / L,28500,yes,"Midi wrap dress, adjustable tie waist"\n' +
  "Leather Tote Bag,Tan / Black,38000,yes,Fits a 14-inch laptop\n";
