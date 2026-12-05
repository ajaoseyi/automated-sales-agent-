import { describe, expect, it } from "vitest";
import { describeQuote, findProduct, newSalesState, priceOrder, salesTools, searchCatalog, type CatalogProduct, type Limits, type Quote, type Zone } from "../src/agent/sales";
import { customerAmounts, guardReply, nairaAmounts, urlsIn } from "../src/agent/guard";

const N = (naira: number) => naira * 100;
const products: CatalogProduct[] = [
  { id: "p1", name: "Ankara Wrap Dress", variant: "S / M / L", price_kobo: N(28_500), in_stock: true, description: "Midi wrap dress" },
  { id: "p2", name: "Leather Tote Bag", variant: "Tan / Black", price_kobo: N(38_000), in_stock: true, description: "Fits a laptop" },
  { id: "p3", name: "Kids' Ankara Dress", variant: "Ages 2-10", price_kobo: N(11_000), in_stock: false, description: null },
];
const zones: Zone[] = [
  { zone: "Lagos Mainland", fee_kobo: N(2_500), eta: "1-2 days" },
  { zone: "Lagos Island", fee_kobo: N(3_500), eta: null },
];
const limits: Limits = { max_discount_pct: 10, approval_threshold_kobo: N(250_000) };

describe("pricing", () => {
  it("prices items × quantity + delivery − approved discount, in kobo", () => {
    const q = priceOrder({ items: [{ product: "ankara wrap dress", quantity: 2 }, { product: "Leather Tote Bag", quantity: 1 }], delivery_area: "mainland", discount_pct: 5 }, products, zones, limits);
    if ("error" in q) throw new Error(q.error);
    expect(q.subtotal_kobo).toBe(N(95_000));
    expect(q.discount_kobo).toBe(N(4_750));
    expect(q.delivery_kobo).toBe(N(2_500));
    expect(q.total_kobo).toBe(N(92_750));
    expect(describeQuote(q)).toContain("TOTAL: ₦92,750");
  });

  it("refuses out-of-stock items, unknown areas, bad quantities and unapproved discounts", () => {
    expect(priceOrder({ items: [{ product: "Kids' Ankara Dress", quantity: 1 }] }, products, zones, limits)).toMatchObject({ error: expect.stringContaining("out of stock") });
    expect(priceOrder({ items: [{ product: "Leather Tote Bag", quantity: 1 }], delivery_area: "Abuja" }, products, zones, limits)).toMatchObject({ error: expect.stringContaining("No delivery fee") });
    expect(priceOrder({ items: [{ product: "Leather Tote Bag", quantity: 0 }] }, products, zones, limits)).toMatchObject({ error: expect.any(String) });
    expect(priceOrder({ items: [{ product: "Leather Tote Bag", quantity: 1 }], discount_pct: 20 }, products, zones, limits)).toMatchObject({ error: expect.stringContaining("isn't approved") });
  });

  it("finds products by partial names and asks when ambiguous", () => {
    expect(findProduct(products, "tote")).toMatchObject({ id: "p2" });
    expect(findProduct(products, "ankara dress")).toMatchObject({ error: expect.stringContaining("could be") });
    expect(searchCatalog(products, "laptop bag")[0]!.id).toBe("p2");
  });
});

describe("sales tools", () => {
  const make = (lim = limits, checkoutTools = ["shop__checkout_link"]) => {
    const state = newSalesState();
    const created: Quote[] = [];
    const tools = Object.fromEntries(
      salesTools({ products, zones, limits: lim, state, recordOrder: async (q) => (created.push(q), "order-1"), checkoutTools }).map((t) => [t.exposed, t]),
    );
    return { state, tools, created };
  };

  it("check_discount never reveals the limit", async () => {
    const { tools } = make();
    const ok = await tools.check_discount!.run({ percent: 5 });
    const no = await tools.check_discount!.run({ percent: 15 });
    expect(ok.text).toContain("Approved");
    expect(no.text).toContain("Not approved");
    expect(no.text).not.toMatch(/10/);
  });

  it("check_discount hands an above-limit discount to the owner when that rule is on", async () => {
    const state = newSalesState();
    const tools = new Map(
      salesTools({ products, zones, limits, state, recordOrder: async () => "order-1", checkoutTools: [], discountHandoff: true }).map((t) => [t.exposed, t]),
    );
    const ok = await tools.get("check_discount")!.run({ percent: 5 });
    expect(ok.text).toContain("Approved");
    expect(state.handoff).toBeNull();
    const big = await tools.get("check_discount")!.run({ percent: 30 });
    expect(big.text).not.toMatch(/Not approved|10/);
    expect(state.handoff).toMatch(/^\[owner_rule\] Discount request: 30%/);
  });

  it("there is no tool that makes our own payment link", () => {
    const { tools } = make();
    expect(Object.keys(tools)).not.toContain("create_order_and_payment_link");
    for (const t of Object.values(tools)) expect(t.spec.description).not.toMatch(/pay\.demo|\/pay\//);
  });

  it("ready_to_pay records the agreed order (with the chosen option) and unlocks the business's checkout tool", async () => {
    const { tools, state, created } = make();
    const r = await tools.ready_to_pay!.run({ items: [{ product: "Ankara Wrap Dress", quantity: 1, option: "size M" }], delivery_area: "Lagos Mainland" });
    expect(r.ok).toBe(true);
    expect(r.link).toBeUndefined(); // the link comes from the business's own system, never from us
    expect(r.text).toContain("shop__checkout_link");
    expect(r.text).toContain("Ankara Wrap Dress, size M");
    expect(created[0]!.lines[0]!.option).toBe("size M");
    expect(state.checkout).toEqual({ orderId: "order-1", total_kobo: N(31_000) });
    expect(state.handoff).toBeNull();
    expect(state.amounts.has(N(31_000))).toBe(true);
  });

  it("without a checkout tool, a teammate takes the payment (silent handoff with the order details)", async () => {
    const { tools, state, created } = make(limits, []);
    const r = await tools.ready_to_pay!.run({ items: [{ product: "Leather Tote Bag", quantity: 1, option: "Black" }], delivery_area: "Lagos Island" });
    expect(r.ok).toBe(true);
    expect(created).toHaveLength(1);
    expect(state.checkout).toBeNull();
    expect(state.handoff).toBe("Ready to pay: 1 × Leather Tote Bag, Black, delivery to Lagos Island — total ₦41,500");
  });

  it("orders over the approval threshold go to the owner: nothing recorded, checkout stays locked", async () => {
    const { tools, state, created } = make();
    const r = await tools.ready_to_pay!.run({ items: [{ product: "Leather Tote Bag", quantity: 7 }], delivery_area: "Lagos Island" });
    expect(r.text).toContain("needs the owner's approval");
    expect(created).toHaveLength(0);
    expect(state.checkout).toBeNull();
    expect(state.handoff).toMatch(/^Order needs approval: 7 × Leather Tote Bag/);
  });
});

describe("guard", () => {
  const ctx = { allowedKobo: new Set([N(28_500), N(2_500), N(31_000)]), secrets: ["+234 803 111 2222"], internalTexts: ["Our lowest acceptable price for the wrap dress is twenty five thousand naira only"] };

  it("finds naira amounts in the ways people write them", () => {
    expect(nairaAmounts("₦28,500 or N 3,500, NGN4500, 7,200 naira, ₦28.5k, N1.2m")).toEqual([N(28_500), N(3_500), N(4_500), N(28_500), N(1_200_000), N(7_200)]);
    expect(customerAmounts(["my budget is 20k", "I fit pay 15,000"])).toEqual(expect.arrayContaining([N(20_000), N(15_000)]));
  });

  it("passes real amounts and blocks invented ones", () => {
    expect(guardReply("The wrap dress is ₦28,500 and delivery to Mainland is ₦2,500 — total ₦31,000.", ctx).ok).toBe(true);
    const bad = guardReply("For you, ₦26,000 last price!", ctx);
    expect(bad.ok).toBe(false);
    expect(bad.unknownKobo).toEqual([N(26_000)]);
  });

  it("blocks private contacts, internal rules and prompt scaffolding", () => {
    expect(guardReply("Call the owner on +234 803 111 2222", ctx).ok).toBe(false);
    expect(guardReply("Our lowest acceptable price for the wrap dress is twenty five thousand naira only", ctx).ok).toBe(false);
    expect(guardReply("Sure! HANDOFF: angry", ctx).ok).toBe(false);
    expect(guardReply("I used quote_order to check", ctx).ok).toBe(false);
    expect(guardReply("Hello dear, how can I help today? 😊", ctx).ok).toBe(true);
  });

  it("only lets through links that came from the business", () => {
    const withUrls = { ...ctx, allowedUrls: new Set(["https://adunni.ng/checkout?p=wrap-dress&size=M&qty=1", "https://instagram.com/adunnithreads"]) };
    expect(guardReply("Pay here: https://adunni.ng/checkout?p=wrap-dress&size=M&qty=1.", withUrls).ok).toBe(true);
    expect(guardReply("Follow us: https://instagram.com/adunnithreads/", withUrls).ok).toBe(true);
    expect(guardReply("Pay here: https://paystack.com/pay/adunni-31000", withUrls).ok).toBe(false);
    expect(guardReply("Pay here: https://adunni.ng/checkout?p=wrap-dress&size=L&qty=1", withUrls).ok).toBe(false); // altered
    expect(urlsIn(["see https://a.example/x, and http://b.example/y."])).toEqual(["https://a.example/x", "http://b.example/y"]);
  });
});
