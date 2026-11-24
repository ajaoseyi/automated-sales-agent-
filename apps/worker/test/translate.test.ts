import { describe, expect, it } from "vitest";
import { contactsIn, faithfulnessProblems, mask, numbersIn, translateAnswer, type TranslateInput } from "../src/rules/translate";

const base: TranslateInput = {
  businessName: "Carlot",
  situation: "Customer wants money back",
  question: "What's your refund rule?",
  capture: "time limit, condition, who pays return delivery",
  answer: "we dey exchange within 7 days if e never use, no refund o. delivery na 2k",
};

const reply = (rule: string, extra: Record<string, unknown> = {}) => JSON.stringify({ rule, internal: false, unclear: null, ...extra });

describe("numbersIn", () => {
  it("normalises amounts however they're written", () => {
    for (const s of ["5k", "₦5,000", "N5000.00", "five thousand", "5 K"]) expect([...numbersIn(s).all]).toContain("5000");
    expect([...numbersIn("1.5k").digits]).toEqual(["1500"]);
    expect([...numbersIn("two thousand five hundred").all]).toEqual(["2500"]);
  });

  it("doesn't read units or words inside other words as numbers", () => {
    expect([...numbersIn("5 months, often, someone").all]).toEqual(["5"]);
    expect(numbersIn("if one is damaged").digits.size).toBe(0);
  });
});

describe("faithfulnessProblems", () => {
  it("accepts a rewrite that keeps every detail", () => {
    expect(faithfulnessProblems(base.answer, "Offer an exchange within 7 days if the item is unused. Don't give refunds. Delivery is ₦2,000.")).toEqual([]);
    expect(faithfulnessProblems("exchange within seven days", "Offer an exchange within 7 days.")).toEqual([]);
    expect(faithfulnessProblems("if one is damaged, call me", "If an item is damaged, hand the chat to the owner.")).toEqual([]);
  });

  it("catches changed, dropped and invented numbers", () => {
    expect(faithfulnessProblems(base.answer, "Exchange within 14 days. Delivery is ₦2,000.").join(" ")).toMatch(/leaves out.*7.*never wrote: 14/);
    expect(faithfulnessProblems(base.answer, "Exchange within 7 days.").join(" ")).toMatch(/leaves out.*2000/);
    expect(faithfulnessProblems("no refunds", "No refunds after 30 days.").join(" ")).toMatch(/never wrote: 30/);
  });

  it("catches invented or dropped links and handles", () => {
    expect(contactsIn("Pay at https://paystack.com/pay/carlot.")).toEqual(new Set(["https://paystack.com/pay/carlot"]));
    expect(faithfulnessProblems("send them to our IG", "Send them to @carlot_ng.").join(" ")).toMatch(/never wrote: @carlot_ng/);
    expect(faithfulnessProblems("DM @carlot_ng", "Tell them to message us on Instagram.").join(" ")).toMatch(/leaves out: @carlot_ng/);
  });
});

describe("mask", () => {
  it("hides contact details from the model and puts them back", () => {
    const m = mask("call 0803 123 4567 or mail ade@carlot.ng");
    expect(m.masked).toBe("call [PHONE_1] or mail [EMAIL_1]");
    expect(m.unmask("Hand over: call [PHONE_1] or email [EMAIL_1].")).toBe("Hand over: call 0803 123 4567 or email ade@carlot.ng.");
  });
});

describe("translateAnswer", () => {
  it("returns the model's rule, internal flag and what's unclear", async () => {
    const t = await translateAnswer(base, async () => reply("Offer an exchange within 7 days if unused. No refunds. Delivery is ₦2,000.", { unclear: "Who pays delivery on an exchange?" }));
    expect(t).toEqual({ rule: "Offer an exchange within 7 days if unused. No refunds. Delivery is ₦2,000.", internal: false, unclear: "Who pays delivery on an exchange?", fallback: false });
  });

  it("retries once naming the problem, then accepts a faithful rule", async () => {
    const seen: string[] = [];
    const t = await translateAnswer(base, async (msgs) => {
      seen.push(msgs.at(-1)!.content);
      return seen.length === 1 ? reply("Exchange within 14 days. Delivery ₦2,000.") : reply("Exchange within 7 days. Delivery ₦2,000.");
    });
    expect(t.rule).toBe("Exchange within 7 days. Delivery ₦2,000.");
    expect(seen[1]).toMatch(/never wrote: 14/);
  });

  it("keeps the owner's words when the model can't produce a faithful rule", async () => {
    expect(await translateAnswer(base, async () => reply("Exchange within 30 days."))).toEqual({ rule: base.answer, internal: false, unclear: null, fallback: true });
    expect(await translateAnswer(base, async () => "sorry")).toMatchObject({ rule: base.answer, fallback: true });
    expect(await translateAnswer(base, null)).toMatchObject({ rule: base.answer, fallback: true });
  });

  it("never sends phone numbers to the model, but keeps them in the rule", async () => {
    let sent = "";
    const t = await translateAnswer({ ...base, answer: "if e serious, call me on 08031234567" }, async (msgs) => {
      sent = msgs.at(-1)!.content;
      return reply("If it's serious, hand the chat to the owner and share [PHONE_1].");
    });
    expect(sent).not.toContain("08031234567");
    expect(t.rule).toBe("If it's serious, hand the chat to the owner and share 08031234567.");
  });
});
