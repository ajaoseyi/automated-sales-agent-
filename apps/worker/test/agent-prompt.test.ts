import { describe, expect, it } from "vitest";
import { buildSystemPrompt, COMPACT_LIST_MAX, formalityLine, FULL_LIST_MAX, parseAgentReply, type AgentContext } from "../src/agent/prompt";

const ctx: AgentContext = {
  business: {
    name: "Carlot",
    category: "Car hire",
    about: "Chauffeured cars in Lagos.",
    where_when: "Lekki, open 7am–10pm daily",
    locations: [],
    hours: {},
    identity: { agent_name: "Tayo", phone: "+234 706 000 0000" },
  },
  products: [
    { name: "Toyota Camry", variant: "2020", price_kobo: "4500000", in_stock: true, description: null },
    { name: "Lexus RX", variant: null, price_kobo: "9000000", in_stock: false, description: "SUV" },
  ],
  zones: [{ zone: "Island", fee_kobo: "0", eta: "same day" }],
  tone: "Warm, light pidgin is fine.",
  faqs: [{ q: "Do you drive outside Lagos?", a: "Yes, with notice." }],
  cards: [{ title: "Late payment", rule_summary: "Hold the booking for 1 hour." }],
  escalations: [{ description: "The customer asks for a human" }],
  customerName: "Tunde",
};

describe("buildSystemPrompt", () => {
  const p = buildSystemPrompt(ctx);
  it("includes the business facts", () => {
    expect(p).toContain("You are Tayo");
    expect(p).toContain("Toyota Camry (2020): ₦45,000");
    expect(p).toContain("Lexus RX: ₦90,000 [OUT OF STOCK]");
    expect(p).toContain("Island: ₦0, same day");
    expect(p).toContain("Late payment: Hold the booking for 1 hour.");
    expect(p).toContain("The customer asks for a human");
    expect(p).toContain("Lekki, open 7am–10pm daily");
  });

  it("uses the standard persona, not the owner's free-form tone", () => {
    expect(p).toContain("You are Tayo, the sales assistant on Carlot's WhatsApp line in Nigeria.");
    expect(p).toContain("Never use emoji.");
    expect(p).toContain("even if the customer writes in Pidgin");
    expect(p).toContain("say you're Carlot's assistant and keep helping");
    expect(p).toContain("Type of business: Car hire");
    expect(p).not.toContain("light pidgin");
    expect(p).not.toContain("Tone of voice");
    expect(p).toContain("a short hello with the business name");
  });

  it("uses the owner's greeting when set", () => {
    const g = buildSystemPrompt({ ...ctx, business: { ...ctx.business, identity: { greeting: "Welcome to Carlot!" } } });
    expect(g).toContain(`(the owner's own): "Welcome to Carlot!"`);
    expect(g).toContain("You are Carlot assistant,");
  });

  it("puts the per-turn details after everything else", () => {
    const at = (s: string) => p.indexOf(s);
    expect(at("## This conversation")).toBeGreaterThan(at("## Handing over to a human"));
    expect(at("It is now ")).toBeGreaterThan(at("## This conversation"));
    expect(at("The customer's WhatsApp name is Tunde.")).toBeGreaterThan(at("## This conversation"));
    // The business part is identical across turns (time and customer vary).
    const other = buildSystemPrompt({ ...ctx, customerName: "Bisi", now: new Date("2027-01-01T10:00:00Z") });
    const prefix = (s: string) => s.slice(0, s.indexOf("## This conversation"));
    expect(prefix(other)).toBe(prefix(p));
  });
});

describe("formalityLine", () => {
  it("only shifts formality", () => {
    expect(formalityLine(null)).toBeNull();
    expect(formalityLine("Warm, light pidgin is fine.")).toBeNull();
    expect(formalityLine("Friendly and casual, lots of emoji")).toBe("Keep it a bit more casual than usual.");
    expect(formalityLine("Informal and chatty")).toBe("Keep it a bit more casual than usual.");
    expect(formalityLine("Formal and professional")).toBe("Keep it a bit more formal than usual.");
    expect(formalityLine("Formal at first, casual later")).toBeNull();
  });
  it("adds the line to the persona", () => {
    expect(buildSystemPrompt({ ...ctx, tone: "Very formal" })).toContain("- Keep it a bit more formal than usual.");
  });
});

describe("product list size", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ name: `Car ${i + 1}`, variant: null, price_kobo: "100000", in_stock: true, description: `details ${i + 1}` }));

  it("keeps descriptions up to FULL_LIST_MAX products", () => {
    const p = buildSystemPrompt({ ...ctx, products: many(FULL_LIST_MAX) });
    expect(p).toContain(`Car ${FULL_LIST_MAX}: ₦1,000 — details ${FULL_LIST_MAX}`);
    expect(p).not.toContain("Short list without details");
  });

  it("lists every product compactly above FULL_LIST_MAX", () => {
    const n = FULL_LIST_MAX + 1;
    const p = buildSystemPrompt({ ...ctx, products: many(n) });
    expect(p).toContain("Short list without details");
    expect(p).toContain(`- Car ${n}: ₦1,000\n`);
    expect(p).not.toContain("details 1");
    expect(p).not.toContain("more products");
  });

  it("points to search_catalog past COMPACT_LIST_MAX", () => {
    const p = buildSystemPrompt({ ...ctx, products: many(COMPACT_LIST_MAX + 5) });
    expect(p).toContain(`- Car ${COMPACT_LIST_MAX}: ₦1,000`);
    expect(p).not.toContain(`Car ${COMPACT_LIST_MAX + 1}:`);
    expect(p).toContain("…and 5 more products; use search_catalog to find them.");
  });
});

describe("parseAgentReply", () => {
  it("passes plain replies through", () => {
    expect(parseAgentReply("The Camry is ₦45,000 for 10 hours.")).toEqual({ text: "The Camry is ₦45,000 for 10 hours.", handoffReason: null });
  });
  it("strips the handoff line and returns the reason", () => {
    const r = parseAgentReply("No wahala, a teammate will continue here shortly.\nHANDOFF: customer wants a refund");
    expect(r).toEqual({ text: "No wahala, a teammate will continue here shortly.", handoffReason: "customer wants a refund" });
  });
  it("falls back to a default message when only the marker is returned", () => {
    const r = parseAgentReply("HANDOFF: angry customer");
    expect(r.handoffReason).toBe("angry customer");
    expect(r.text.length).toBeGreaterThan(0);
  });
});
