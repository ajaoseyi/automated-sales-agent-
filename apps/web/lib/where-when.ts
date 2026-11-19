/**
 * "Where and when": the owner describes locations and opening hours in their own
 * words, and we turn that into `businesses.locations` + `businesses.hours`.
 *
 * This file is pure (no server-only imports) so it can be unit tested. The AI
 * extraction lives in where-when-ai.ts and falls back to parseWhereWhen() here.
 */

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Day = (typeof DAYS)[number];
export const DAY_LABEL: Record<Day, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const DAY_SHORT: Record<Day, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

export interface WhereWhen {
  locations: string[];
  /** Missing day = not stated. Values: "closed" or "HH:MM-HH:MM" (comma-separated for split shifts). */
  hours: Partial<Record<Day, string>>;
}

export const MAX_LOCATIONS = 10;
/** A valid stored hours value. */
export const HOURS_VALUE = /^(closed|([01]\d|2[0-4]):[0-5]\d-([01]\d|2[0-4]):[0-5]\d(, ([01]\d|2[0-4]):[0-5]\d-([01]\d|2[0-4]):[0-5]\d)*)$/;

// ---------------------------------------------------------------- rule-based parser

const DAY_WORD: [RegExp, Day][] = [
  [/^mon(day)?s?$/, "mon"],
  [/^tue(s|sday)?s?$/, "tue"],
  [/^wed(nesday)?s?$/, "wed"],
  [/^thu(r|rs|rsday)?s?$/, "thu"],
  [/^fri(day)?s?$/, "fri"],
  [/^sat(urday)?s?$/, "sat"],
  [/^sun(day)?s?$/, "sun"],
];
const DAY_RE = String.raw`(?:mon(?:day)?s?|tue(?:s|sday)?s?|wed(?:nesday)?s?|thu(?:r|rs|rsday)?s?|fri(?:day)?s?|sat(?:urday)?s?|sun(?:day)?s?)`;
const GROUP_RE = String.raw`(?:weekdays?|week\s*days|weekends?|daily|every\s*day|everyday|all\s+week|7\s+days(?:\s+a\s+week)?)`;
const TIME_RE = String.raw`(?:noon|midday|midnight|\d{1,2}(?:[:.]\d{2})?\s*(?:[ap]\.?m\.?)?)`;
const TO_RE = String.raw`\s*(?:-|–|—|to|till|til|until|through|thru)\s*`;

const TOKEN = new RegExp(
  [
    String.raw`(?<allday>24\s*(?:hours|hrs|\/\s*7)|open\s+all\s+day\s+and\s+night)`,
    String.raw`(?<range>${TIME_RE}${TO_RE}${TIME_RE})`,
    String.raw`(?<closed>\bclosed\b|\bshut\b|\bno\s+work\b)`,
    String.raw`(?<dayrange>\b${DAY_RE}${TO_RE}${DAY_RE}\b)`,
    String.raw`(?<group>\b${GROUP_RE}\b)`,
    String.raw`(?<day>\b${DAY_RE}\b)`,
  ].join("|"),
  "gi",
);

const HOURS_HINT = new RegExp(String.raw`\b(${DAY_RE}|${GROUP_RE}|open(s|ing)?|close[sd]?|hours|24\s*\/\s*7)\b|\d\s*[ap]\.?m\b|\d{1,2}:\d{2}`, "i");
const LOCATION_PREFIX = /^(?:(?:we(?:'re| are)|our (?:shop|store|office|outlet|showroom) is|located|location|address|find us|visit us|you can find us)\s*(?:at|in|on|:)?\s*|locations?\s*:\s*|address\s*:\s*)/i;

function dayOf(word: string): Day | null {
  const w = word.toLowerCase().replace(/\./g, "");
  return DAY_WORD.find(([re]) => re.test(w))?.[1] ?? null;
}

function groupDays(word: string): Day[] {
  const w = word.toLowerCase();
  if (/^week\s*days?$/.test(w) || w === "weekday") return ["mon", "tue", "wed", "thu", "fri"];
  if (/^weekends?$/.test(w)) return ["sat", "sun"];
  return [...DAYS];
}

function dayRange(text: string): Day[] {
  const [a, b] = text.split(new RegExp(TO_RE, "i")).map((s) => dayOf(s.trim()));
  if (!a || !b) return [];
  const i = DAYS.indexOf(a);
  const j = DAYS.indexOf(b);
  return j >= i ? DAYS.slice(i, j + 1) : [...DAYS.slice(i), ...DAYS.slice(0, j + 1)];
}

interface T { h: number; m: number; mer: "am" | "pm" | null }
function time(s: string, isEnd: boolean): T | null {
  const w = s.trim().toLowerCase();
  if (w === "noon" || w === "midday") return { h: 12, m: 0, mer: "pm" };
  if (w === "midnight") return { h: isEnd ? 24 : 0, m: 0, mer: null };
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*([ap])?/.exec(w);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 24 || min > 59) return null;
  return { h, m: min, mer: m[3] ? (m[3] === "a" ? "am" : "pm") : null };
}

const to24 = (t: T) => (t.mer === "pm" && t.h < 12 ? t.h + 12 : t.mer === "am" && t.h === 12 ? 0 : t.h);
const fmt = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

/** "9am-6pm", "9-6", "09:00 to 18:00", "2-6pm" → "HH:MM-HH:MM". */
export function parseTimeRange(text: string): string | null {
  const parts = text.split(new RegExp(TO_RE, "i"));
  if (parts.length !== 2) return null;
  const a = time(parts[0]!, false);
  const b = time(parts[1]!, true);
  if (!a || !b) return null;
  let start = to24(a);
  let end = to24(b);
  if (!a.mer && b.mer === "pm" && start + 12 <= end) start += 12; // "2-6pm"
  if (!b.mer && a.mer === "pm" && end < 12) end += 12; // "2pm-6"
  if (!b.mer && end <= start && end + 12 <= 24) end += 12; // "9-6", "9am-6"
  if (end <= start || end > 24) return null;
  return `${fmt(start, a.m)}-${fmt(end, b.m)}`;
}

const merge = (a: string, b: string) => (a === "closed" || b === "closed" ? b : `${a}, ${b}`);

/**
 * Walk the day and time tokens of one line in order. Handles both "Mon-Sat 9-6"
 * and "9-6 Mon to Sat", "closed on Sundays", and split shifts ("Mon-Fri 9-1, 2-6").
 */
function parseHoursLine(line: string, hours: Partial<Record<Day, string>>) {
  let days: Day[] = []; // days waiting for a value
  let value: string | null = null; // value waiting for days
  let lastDays: Day[] = []; // days that just got a value
  let prevWasValue = false;
  let sawDays = false;
  let prevEnd = 0;
  for (const m of line.matchAll(TOKEN)) {
    const g = m.groups!;
    const gap = line.slice(prevEnd, m.index);
    prevEnd = m.index + m[0].length;
    const v = g.allday ? "00:00-24:00" : g.range ? parseTimeRange(g.range) : g.closed ? "closed" : null;
    // "we close for lunch 1-2" is a gap in the opening hours, not more opening hours.
    if (g.range && v && /\b(lunch|break)\b/i.test(gap)) {
      for (const d of lastDays.length ? lastDays : DAYS) if (hours[d]) hours[d] = withBreak(hours[d]!, v);
      prevWasValue = false;
      continue;
    }
    if (g.allday || g.range || g.closed) {
      if (!v) continue;
      if (days.length) {
        for (const d of days) hours[d] = v;
        lastDays = days;
        days = [];
      } else if (prevWasValue && lastDays.length && g.range && hours[lastDays[0]!] !== "closed") {
        for (const d of lastDays) hours[d] = merge(hours[d]!, v);
      } else value = value ? merge(value, v) : v;
      prevWasValue = true;
      continue;
    }
    const found = g.dayrange ? dayRange(g.dayrange) : g.group ? groupDays(g.group) : g.day ? [dayOf(g.day)].filter((d): d is Day => !!d) : [];
    if (!found.length) continue;
    sawDays = true;
    prevWasValue = false;
    if (value) {
      for (const d of [...days, ...found]) hours[d] = value;
      lastDays = [...days, ...found];
      days = [];
      value = null;
    } else days.push(...found);
  }
  // A time with no days at all ("open 9am to 6pm") covers every day not yet stated.
  if (value && !sawDays) for (const d of DAYS) if (!(d in hours)) hours[d] = value;
}

const mins = (t: string) => {
  const [h, m] = t.split(":").map(Number) as [number, number];
  return h * 60 + m;
};

/** Cut a break out of a single opening range: "08:30-17:30" minus "13:00-14:00". */
function withBreak(open: string, brk: string): string {
  if (!/^\d\d:\d\d-\d\d:\d\d$/.test(open)) return open;
  const [os, oe] = open.split("-") as [string, string];
  let [bs, be] = brk.split("-").map(mins) as [number, number];
  // "lunch 1-2" reads as 01:00-02:00; shift into the afternoon if that's before opening.
  if (bs < mins(os) && be + 720 <= 1440) [bs, be] = [bs + 720, be + 720];
  if (bs <= mins(os) || be >= mins(oe) || be <= bs) return open;
  return `${os}-${fmt(Math.floor(bs / 60), bs % 60)}, ${fmt(Math.floor(be / 60), be % 60)}-${oe}`;
}

/** Deterministic fallback when no AI provider is available. */
export function parseWhereWhen(text: string): WhereWhen {
  const hours: Partial<Record<Day, string>> = {};
  const locations: string[] = [];
  const segments = text
    .split(/\r?\n|;|\.\s+(?=(?:open|we|our|closed|mon|tue|wed|thu|fri|sat|sun|week|daily|every)\b)/i)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const seg of segments) {
    if (!HOURS_HINT.test(seg)) {
      addLocation(locations, seg);
      continue;
    }
    // "12 Allen Avenue, Ikeja, open Mon-Sat 9-6": text before the first hours word is an address.
    const cut = seg.search(new RegExp(String.raw`\b(open(s|ing)?|hours|closed|${DAY_RE}|${GROUP_RE})\b`, "i"));
    if (cut > 0) {
      const before = seg.slice(0, cut).replace(/[\s,;:–—-]+(and|but|we('re| are)|from)?[\s,]*$/i, "");
      if (before.split(/\s+/).length >= 2 && !HOURS_HINT.test(before)) addLocation(locations, before);
    }
    parseHoursLine(cut > 0 ? seg.slice(cut) : seg, hours);
  }
  return { locations, hours: orderHours(hours) };
}

function addLocation(list: string[], raw: string) {
  const s = raw.replace(LOCATION_PREFIX, "").replace(/^[-•*\d.)\s]+(?=\D)/, (m) => (/^\d/.test(m.trim()) ? m : "")).replace(/[.,;:\s]+$/, "").trim();
  if (s.length < 3 || list.length >= MAX_LOCATIONS) return;
  if (!list.some((x) => x.toLowerCase() === s.toLowerCase())) list.push(s.slice(0, 200));
}

const orderHours = (h: Partial<Record<Day, string>>) => Object.fromEntries(DAYS.filter((d) => h[d]).map((d) => [d, h[d]!])) as Partial<Record<Day, string>>;

/** Keep only well-formed values (used on AI output). */
export function cleanWhereWhen(raw: { locations?: unknown; hours?: unknown }): WhereWhen {
  const locations: string[] = [];
  if (Array.isArray(raw.locations)) for (const l of raw.locations) if (typeof l === "string") addLocation(locations, l);
  const hours: Partial<Record<Day, string>> = {};
  if (raw.hours && typeof raw.hours === "object") {
    for (const d of DAYS) {
      const v = (raw.hours as Record<string, unknown>)[d];
      if (typeof v !== "string") continue;
      const norm = v.trim().toLowerCase().replace(/\s*,\s*/g, ", ").replace(/\s*-\s*/g, "-");
      if (HOURS_VALUE.test(norm)) hours[d] = norm;
    }
  }
  return { locations, hours };
}

// ---------------------------------------------------------------- display

/** "09:00-18:00" → "9am – 6pm". */
export function friendlyHours(v: string): string {
  if (v === "closed") return "Closed";
  if (v === "00:00-24:00") return "Open 24 hours";
  return v
    .split(", ")
    .map((r) =>
      r
        .split("-")
        .map((t) => {
          const [h, m] = t.split(":").map(Number) as [number, number];
          if (h === 24 || h === 0) return "midnight";
          if (h === 12 && m === 0) return "noon";
          const hh = h % 12 || 12;
          return `${hh}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
        })
        .join(" – "),
    )
    .join(", ");
}

/** Turn stored data back into text, for businesses saved before the free-text field. */
export function whereWhenToText(locations: string[], hours: Partial<Record<Day, string>>): string {
  const lines = [...locations];
  let i = 0;
  while (i < DAYS.length) {
    const v = hours[DAYS[i]!];
    let j = i;
    while (j + 1 < DAYS.length && v && hours[DAYS[j + 1]!] === v) j++;
    if (v) lines.push(`${i === j ? DAY_SHORT[DAYS[i]!] : `${DAY_SHORT[DAYS[i]!]}–${DAY_SHORT[DAYS[j]!]}`} ${v === "closed" ? "closed" : friendlyHours(v)}`);
    i = j + 1;
  }
  return lines.join("\n");
}
