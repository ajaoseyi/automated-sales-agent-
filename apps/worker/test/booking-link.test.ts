import { describe, expect, it } from "vitest";
import { bookingConfig, bookingLinkTool, lagosDay } from "../src/agent/booking";
import { runToolLoop } from "../src/agent/tools";

const config = {
  url: "https://carlot.example/rentals/{item}/book",
  items: { "Cadillac Escalade": "cadillac-escalade", "Toyota Land Cruiser Prado TX-L": "toyota-prado-txl" },
};
// 18 Nov 2026, 20:00 in Lagos.
const now = new Date("2026-11-18T19:00:00Z");
const tool = bookingLinkTool(config, now);

describe("bookingConfig", () => {
  it("needs an https url with {item} and at least one item", () => {
    expect(bookingConfig({ booking_link: config })).toEqual(config);
    expect(bookingConfig({})).toBeNull();
    expect(bookingConfig({ booking_link: { ...config, url: "http://carlot.example/{item}" } })).toBeNull();
    expect(bookingConfig({ booking_link: { ...config, url: "https://carlot.example/book" } })).toBeNull();
    expect(bookingConfig({ booking_link: { ...config, items: {} } })).toBeNull();
  });
});

describe("booking_link tool", () => {
  it("builds the pre-filled link from the chat details", () => {
    const r = tool.run({ item: "Cadillac Escalade", plan: "hours", hours: 24, zone: "island", date: "2026-11-19", time: "10:00", pickup: "Lekki Phase 1" });
    expect(r.ok).toBe(true);
    expect(r.link).toBe("https://carlot.example/rentals/cadillac-escalade/book?plan=hours&hours=24&zone=island&date=2026-11-19&time=10%3A00&pickup=Lekki+Phase+1");
    expect(r.text).toContain(r.link!);
  });

  it("maps the product name to the site's page id and fixes airport runs at 3 hours", () => {
    const r = tool.run({ item: "Toyota Land Cruiser Prado TX-L", plan: "airport", hours: 10, zone: "outskirts" });
    expect(r.link).toBe("https://carlot.example/rentals/toyota-prado-txl/book?plan=airport&hours=3&zone=outskirts");
    expect(r.text).toContain("no date yet");
  });

  it("rejects bad input instead of building a wrong link", () => {
    expect(tool.run({ item: "Bugatti", plan: "hours", hours: 24, zone: "island" }).ok).toBe(false);
    expect(tool.run({ item: "Cadillac Escalade", plan: "hours", hours: 24, zone: "abuja" }).ok).toBe(false);
    expect(tool.run({ item: "Cadillac Escalade", plan: "hours", hours: 0, zone: "island" }).ok).toBe(false);
    expect(tool.run({ item: "Cadillac Escalade", plan: "hours", hours: 12, zone: "interstate" }).ok).toBe(false);
    expect(tool.run({ item: "Cadillac Escalade", plan: "hours", hours: 24, zone: "island", date: "2026-11-17" }).ok).toBe(false); // yesterday
    expect(tool.run({ item: "Cadillac Escalade", plan: "hours", hours: 24, zone: "island", date: "2027-06-01" }).ok).toBe(false); // > 90 days
    expect(tool.run({ item: "Cadillac Escalade", plan: "hours", hours: 24, zone: "island", time: "25:00" }).ok).toBe(false);
  });

  it("uses the Lagos date for 'today'", () => {
    expect(lagosDay(new Date("2026-11-18T23:30:00Z"))).toBe("2026-11-19"); // 00:30 in Lagos
    expect(tool.spec.parameters).toMatchObject({ properties: { date: { description: expect.stringContaining("2026-11-18") } } });
  });
});

describe("runToolLoop with a built-in tool", () => {
  it("runs it in-process, logs it, and returns the link", async () => {
    let step = 0;
    const out = await runToolLoop(
      {
        chat: async () =>
          step++ === 0
            ? { content: "", toolCalls: [{ id: "c1", name: "booking_link", arguments: JSON.stringify({ item: "Cadillac Escalade", plan: "hours", hours: 24, zone: "island" }) }] }
            : { content: "Here's your booking link 👇🏾", toolCalls: [] },
        openSession: async () => {
          throw new Error("no MCP in this test");
        },
        token: () => null,
      },
      [{ role: "user", content: "yes, send the link" }],
      { tools: [], connections: new Map(), builtins: [tool] },
    );
    expect(out.text).toBe("Here's your booking link 👇🏾");
    expect(out.links).toEqual(["https://carlot.example/rentals/cadillac-escalade/book?plan=hours&hours=24&zone=island"]);
    expect(out.calls).toMatchObject([{ connectionId: null, toolName: "booking_link", ok: true }]);
  });
});
