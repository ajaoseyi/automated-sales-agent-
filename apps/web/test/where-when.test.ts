import { describe, expect, it } from "vitest";
import { cleanWhereWhen, friendlyHours, parseTimeRange, parseWhereWhen, whereWhenToText } from "../lib/where-when";

const WEEK = { mon: "09:00-18:00", tue: "09:00-18:00", wed: "09:00-18:00", thu: "09:00-18:00", fri: "09:00-18:00", sat: "09:00-18:00" };

describe("parseTimeRange", () => {
  it.each([
    ["9am-6pm", "09:00-18:00"],
    ["9-6", "09:00-18:00"],
    ["9am to 6", "09:00-18:00"],
    ["09:00-18:00", "09:00-18:00"],
    ["2-6pm", "14:00-18:00"],
    ["9-6pm", "09:00-18:00"],
    ["8.30am - 5.30pm", "08:30-17:30"],
    ["10am till midnight", "10:00-24:00"],
    ["noon-4pm", "12:00-16:00"],
  ])("%s → %s", (input, out) => expect(parseTimeRange(input)).toBe(out));
});

describe("parseWhereWhen", () => {
  it("reads one sentence with an address and hours", () => {
    expect(parseWhereWhen("We're at 12 Allen Avenue, Ikeja, open Mon-Sat 9am-6pm, closed on Sundays")).toEqual({
      locations: ["12 Allen Avenue, Ikeja"],
      hours: { ...WEEK, sun: "closed" },
    });
  });

  it("reads separate lines and value-first phrasing", () => {
    const r = parseWhereWhen("Shop 3-5 Balogun Market, Lagos Island\nOnline orders nationwide\nOpen 9 to 6 Monday to Saturday. Sundays closed");
    expect(r.locations).toEqual(["Shop 3-5 Balogun Market, Lagos Island", "Online orders nationwide"]);
    expect(r.hours).toEqual({ ...WEEK, sun: "closed" });
  });

  it("handles weekdays/weekends, split shifts and 24 hours", () => {
    expect(parseWhereWhen("Weekdays 8am-1pm, 2pm-5pm. Weekends 24 hours").hours).toEqual({
      mon: "08:00-13:00, 14:00-17:00", tue: "08:00-13:00, 14:00-17:00", wed: "08:00-13:00, 14:00-17:00", thu: "08:00-13:00, 14:00-17:00", fri: "08:00-13:00, 14:00-17:00",
      sat: "00:00-24:00", sun: "00:00-24:00",
    });
  });

  it("treats a lunch break as a gap, not extra hours", () => {
    const split = "08:30-13:00, 14:00-17:30";
    expect(parseWhereWhen("weekdays 8:30 to 5:30 but we close for lunch 1-2. saturday half day 10am-2pm, sunday no work").hours).toEqual({
      mon: split, tue: split, wed: split, thu: split, fri: split, sat: "10:00-14:00", sun: "closed",
    });
  });

  it("applies a time without days to every day", () => {
    expect(parseWhereWhen("Open 10am to 8pm").hours).toEqual({ mon: "10:00-20:00", tue: "10:00-20:00", wed: "10:00-20:00", thu: "10:00-20:00", fri: "10:00-20:00", sat: "10:00-20:00", sun: "10:00-20:00" });
  });

  it("handles lists of days and per-day values", () => {
    expect(parseWhereWhen("Mon, Wed and Fri 10-4; Saturday 12pm-3pm").hours).toEqual({ mon: "10:00-16:00", wed: "10:00-16:00", fri: "10:00-16:00", sat: "12:00-15:00" });
  });
});

describe("cleanWhereWhen", () => {
  it("drops malformed AI output", () => {
    expect(cleanWhereWhen({ locations: ["Ikeja", 4, ""], hours: { mon: "09:00 - 18:00", tue: "9 to 6", sun: "Closed", xyz: "closed" } })).toEqual({
      locations: ["Ikeja"],
      hours: { mon: "09:00-18:00", sun: "closed" },
    });
  });
});

describe("display", () => {
  it("formats friendly hours", () => {
    expect(friendlyHours("09:00-18:00")).toBe("9am – 6pm");
    expect(friendlyHours("08:30-13:00, 14:00-17:00")).toBe("8:30am – 1pm, 2pm – 5pm");
  });
  it("round-trips stored data to text", () => {
    const text = whereWhenToText(["12 Allen Avenue, Ikeja"], { ...WEEK, sun: "closed" });
    expect(text).toBe("12 Allen Avenue, Ikeja\nMon–Sat 9am – 6pm\nSun closed");
    expect(parseWhereWhen(text)).toEqual({ locations: ["12 Allen Avenue, Ikeja"], hours: { ...WEEK, sun: "closed" } });
  });
});
