import { describe, expect, it } from "vitest";
import { buildSystemPrompt, parseAgentReply, type AgentContext } from "../src/agent/prompt";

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
