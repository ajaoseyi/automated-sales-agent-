import { describe, expect, it } from "vitest";
import { buildEndingMessages, parseEnding, quickEnding, type EndingLine } from "../src/agent/ending";
import { buildHandbackAlert } from "../src/handlers/notify-handoff";

const c = (text: string): EndingLine => ({ direction: "inbound", sender: "customer", text });
const t = (text: string): EndingLine => ({ direction: "outbound", sender: "human", text });

describe("ending check", () => {
  it("treats an unanswered customer question as open without asking the model", () => {
    expect(quickEnding([t("We'll deliver tomorrow."), c("What time?")])?.state).toBe("open");
    expect(quickEnding([])?.state).toBe("open");
  });

  it("asks the model otherwise", () => {
    expect(quickEnding([t("Delivered! Enjoy."), c("Thank you so much")])).toBeNull();
    expect(quickEnding([c("I want my money back")])).toBeNull();
  });

  it("reads the model's verdict, and anything unclear counts as open", () => {
    expect(parseEnding('{"state":"ended","reason":"Customer said thanks and bye."}')).toEqual({ state: "ended", reason: "Customer said thanks and bye." });
    expect(parseEnding('Thinking… {"state": "open", "reason": "refund pending"}')).toEqual({ state: "open", reason: "refund pending" });
    expect(parseEnding("ended").state).toBe("open");
    expect(parseEnding('{"state":"maybe"}').state).toBe("open");
    expect(parseEnding("{broken").state).toBe("open");
  });

  it("sends only the last messages, redacts the customer's numbers, and labels who spoke", () => {
    const lines = [c("one"), c("two"), c("three"), c("four"), t("five"), c("call me on 08031234567"), c("seven")];
    const [, user] = buildEndingMessages(lines);
    expect(user!.content).not.toContain("one");
    expect(user!.content).not.toContain("08031234567");
    expect(user!.content).toContain("Teammate: five");
    expect(user!.content).toContain("Customer: seven");
  });
});

describe("hand-back alerts", () => {
  const base = { businessName: "Kemi's Closet", customerName: "Ada", customerId: "2348031234567", sandbox: false, lastMessage: "Hello?" };
  it("reminder says who is waiting, how long, and when the AI takes over", () => {
    const a = buildHandbackAlert({ ...base, kind: "reminder" });
    expect(a.subject).toContain("no reply to Ada for 12 hours");
    expect(a.text).toContain("+234 ••• 4567");
    expect(a.text).toContain("next 2 hours");
    expect(a.text).not.toContain("8031234567");
    expect(a.push).toContain("The AI takes over in 2 h");
  });
  it("take-over notice says the AI has the chat back", () => {
    const a = buildHandbackAlert({ ...base, kind: "takeover" });
    expect(a.subject).toContain("the AI has taken over the chat with Ada");
    expect(a.text).toContain("take over again from the inbox");
  });
});
