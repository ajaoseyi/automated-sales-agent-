/** Parse a naira amount typed by a person ("₦28,500", "28500.50", "N 3,500") into kobo. */
export function parseNairaToKobo(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  const s = String(input).trim().replace(/^(₦|ngn|n)\s*/i, "").replace(/,/g, "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  const kobo = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(kobo) ? kobo : null;
}

/** Kobo → plain naira string for an input box ("28500" or "28500.5"). */
export function koboToNairaInput(kobo: number | string | bigint): string {
  const k = Number(kobo);
  return k % 100 === 0 ? String(k / 100) : (k / 100).toFixed(2);
}

export function formatNaira(kobo: number | string | bigint): string {
  return "₦" + (Number(kobo) / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 });
}
