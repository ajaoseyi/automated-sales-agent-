import type { ToolSpec } from "@sa/llm";
import type { PhotoRef } from "./photos";

/**
 * Built-in "booking_link" tool: turns what was agreed in chat into a link to the
 * business's own booking page, with the details pre-filled. The business's site
 * prices the booking and takes the payment, so nothing here sets a price.
 *
 * Configured per business in businesses.identity.booking_link:
 *   {
 *     "url": "https://carlot.example/rentals/{item}/book",
 *     "items": { "Cadillac Escalade": "cadillac-escalade", ... }   // product name -> page id
 *   }
 * The query string (plan, hours, zone, date, time, pickup) is what the Carlot
 * booking page reads; see draftFromLink in car-auction-landing.
 */

export interface BookingLinkConfig {
  url: string;
  items: Record<string, string>;
}

export interface BuiltinToolContext {
  /** https URLs that appeared in MCP tool results so far this turn. */
  seenUrls: ReadonlySet<string>;
}

export interface BuiltinTool<R extends BuiltinResult | Promise<BuiltinResult> = BuiltinResult | Promise<BuiltinResult>> {
  exposed: string;
  spec: ToolSpec;
  run(args: Record<string, unknown>, ctx?: BuiltinToolContext): R;
}

export interface BuiltinResult {
  ok: boolean;
  text: string;
  link?: string;
  images?: PhotoRef[];
}

export const BOOKING_TOOL = "booking_link";
const ZONES = ["island", "outskirts", "interstate"] as const;
const MAX_ADVANCE_DAYS = 90;

export function bookingConfig(identity: Record<string, unknown>): BookingLinkConfig | null {
  const c = identity.booking_link as Partial<BookingLinkConfig> | undefined;
  if (!c || typeof c.url !== "string" || !/^https:\/\//.test(c.url) || !c.url.includes("{item}")) return null;
  if (!c.items || typeof c.items !== "object" || !Object.keys(c.items).length) return null;
  return { url: c.url, items: c.items as Record<string, string> };
}

/** "YYYY-MM-DD" for a date in Lagos time. */
export function lagosDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export function bookingLinkTool(config: BookingLinkConfig, now: Date = new Date()): BuiltinTool<BuiltinResult> {
  const items = Object.keys(config.items);
  const today = lagosDay(now);
  const spec: ToolSpec = {
    name: BOOKING_TOOL,
    description:
      "Create the booking link for the customer once they've said yes to a quote. Opens the business's booking page " +
      "with these details filled in; the customer checks them, adds their phone number and pays there (Paystack). " +
      "Only call it with details the customer actually gave. Send the link exactly as returned.",
    parameters: {
      type: "object",
      properties: {
        item: { type: "string", enum: items, description: "The car, exactly as named in the product list." },
        plan: { type: "string", enum: ["airport", "hours"], description: "'airport' for an airport run (up to 3 hours), otherwise 'hours'." },
        hours: { type: "integer", minimum: 1, maximum: 168, description: "Booking length in hours, e.g. 6, 12, 24 or 48. Ignored for airport runs." },
        zone: { type: "string", enum: [...ZONES], description: "Pickup zone." },
        date: { type: "string", description: `Pickup date as YYYY-MM-DD. Today is ${today} (Lagos). Leave out if the customer hasn't said.` },
        time: { type: "string", description: "Pickup time as HH:MM (24-hour), if the customer said one." },
        pickup: { type: "string", description: "Pickup address, if the customer gave one." },
      },
      required: ["item", "plan", "zone"],
    },
  };

  return {
    exposed: BOOKING_TOOL,
    spec,
    run(args) {
      const item = String(args.item ?? "");
      const slug = config.items[item];
      if (!slug) return { ok: false, text: `Unknown item "${item}". Use one of: ${items.join(", ")}.` };
      const plan = args.plan === "airport" ? "airport" : "hours";
      const zone = ZONES.includes(args.zone as (typeof ZONES)[number]) ? (args.zone as string) : null;
      if (!zone) return { ok: false, text: `zone must be one of ${ZONES.join(", ")}.` };
      const hours = plan === "airport" ? 3 : Number(args.hours);
      if (!Number.isInteger(hours) || hours < 1 || hours > 168) return { ok: false, text: "hours must be a whole number from 1 to 168." };
      if (zone === "interstate" && hours < 24) return { ok: false, text: "Interstate bookings are 24 hours or longer." };

      const q = new URLSearchParams({ plan, hours: String(hours), zone });
      const notes: string[] = [];
      if (args.date != null && args.date !== "") {
        const date = String(args.date);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, text: "date must be YYYY-MM-DD." };
        if (date < today) return { ok: false, text: `That date is in the past (today is ${today}).` };
        if (date > addDays(today, MAX_ADVANCE_DAYS - 1)) return { ok: false, text: `Bookings can be made up to ${MAX_ADVANCE_DAYS} days ahead.` };
        q.set("date", date);
      } else notes.push("no date yet: the customer picks it on the page");
      if (args.time != null && args.time !== "") {
        const time = String(args.time);
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, text: "time must be HH:MM (24-hour)." };
        q.set("time", time);
      }
      const pickup = typeof args.pickup === "string" ? args.pickup.trim().slice(0, 200) : "";
      if (pickup.length >= 3) q.set("pickup", pickup);

      const link = `${config.url.replace("{item}", encodeURIComponent(slug))}?${q.toString()}`;
      const summary = [item, plan === "airport" ? "airport run" : `${hours} hours`, zone, q.get("date"), q.get("time")].filter(Boolean).join(" · ");
      return {
        ok: true,
        link,
        text:
          `Booking link: ${link}\nPre-filled: ${summary}${notes.length ? ` (${notes.join("; ")})` : ""}.\n` +
          "Send this link exactly as written. Tell the customer to check the details, add their phone number and pay on the page; " +
          "the page shows the final price, and the booking is confirmed once payment goes through.",
      };
    },
  };
}

/** Prompt lines for the booking tool. */
export function bookingPromptSection(): string {
  return [
    "\n## Booking links",
    `When the customer agrees to a quote and wants to book or pay, call ${BOOKING_TOOL} with the details from the chat ` +
      "(car, plan, hours, zone, and date/time/pickup if they gave them), then send the link it returns. Don't hand over just to send a link.",
    "- If a key detail is missing (which car, how long, or the zone), ask for it first.",
    "- Never write a booking link yourself; only send the one the tool returns.",
  ].join("\n");
}
