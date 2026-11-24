import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  exchangeCode,
  findPhoneNumber,
  isGraphId,
  openAccessToken,
  registerNumber,
  sealAccessToken,
  subscribeApp,
  wabaIdsForToken,
  WhatsAppOnboardingError,
} from "../src/onboarding";

const fetchMock = vi.fn();
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  process.env.WHATSAPP_APP_ID = "1234567";
  process.env.WHATSAPP_APP_SECRET = "s3cret";
  process.env.WHATSAPP_GRAPH_VERSION = "v23.0";
});
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("isGraphId", () => {
  it("accepts numeric Meta ids only", () => {
    expect(isGraphId("942853398765091")).toBe(true);
    expect(isGraphId("123/../me")).toBe(false);
    expect(isGraphId("")).toBe(false);
    expect(isGraphId(42)).toBe(false);
  });
});

describe("exchangeCode", () => {
  it("swaps the signup code for a token with the app id and secret", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { access_token: "EAAB-token" }));
    await expect(exchangeCode("a-signup-code-123")).resolves.toBe("EAAB-token");
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.pathname).toBe("/v23.0/oauth/access_token");
    expect(url.searchParams.get("client_id")).toBe("1234567");
    expect(url.searchParams.get("client_secret")).toBe("s3cret");
    expect(url.searchParams.get("code")).toBe("a-signup-code-123");
  });

  it("surfaces Meta's error as an exchange failure", async () => {
    fetchMock.mockResolvedValueOnce(reply(400, { error: { message: "Code expired", code: 100 } }));
    await expect(exchangeCode("old-code-xyz")).rejects.toMatchObject({ step: "exchange", message: "Code expired", code: 100 });
  });
});

describe("findPhoneNumber", () => {
  const numbers = { data: [{ id: "111111", display_phone_number: "+234 801 234 5678", verified_name: "Carlot" }, { id: "222222" }] };

  it("returns the picked number when the token can see it", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, numbers));
    await expect(findPhoneNumber("999999", "111111", "tok")).resolves.toEqual({ id: "111111", displayNumber: "+234 801 234 5678", verifiedName: "Carlot" });
    expect(fetchMock.mock.calls[0]![1].headers.authorization).toBe("Bearer tok");
  });

  it("refuses a number that isn't in the WABA (ids from the browser aren't trusted)", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, numbers));
    await expect(findPhoneNumber("999999", "333333", "tok")).rejects.toBeInstanceOf(WhatsAppOnboardingError);
  });

  it("uses the only number when none was reported, and refuses to guess between several", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { data: [numbers.data[0]] }));
    await expect(findPhoneNumber("999999", null, "tok")).resolves.toMatchObject({ id: "111111" });
    fetchMock.mockResolvedValueOnce(reply(200, numbers));
    await expect(findPhoneNumber("999999", null, "tok")).rejects.toThrow(/several numbers/);
  });

  it("never puts a non-numeric WABA id in a URL", async () => {
    await expect(findPhoneNumber("1/../me", "111111", "tok")).rejects.toThrow(/Invalid/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("wabaIdsForToken", () => {
  it("reads WABA ids from the token's granular scopes", async () => {
    fetchMock.mockResolvedValueOnce(
      reply(200, { data: { granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ["555555", "555555"] }, { scope: "business_management", target_ids: ["777777"] }] } }),
    );
    await expect(wabaIdsForToken("tok")).resolves.toEqual(["555555"]);
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.searchParams.get("access_token")).toBe("1234567|s3cret");
  });
});

describe("subscribe and register", () => {
  it("subscribes the app to the WABA", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { success: true }));
    await subscribeApp("555555", "tok");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://graph.facebook.com/v23.0/555555/subscribed_apps");
    expect(fetchMock.mock.calls[0]![1].method).toBe("POST");
  });

  it("registers with a 6-digit PIN and rejects anything else before calling Meta", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { success: true }));
    await registerNumber("111111", "123456", "tok");
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ messaging_product: "whatsapp", pin: "123456" });
    await expect(registerNumber("111111", "12ab", "tok")).rejects.toThrow(/6 digits/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("token sealing", () => {
  it("round-trips and is bound to the business and channel account", () => {
    process.env.STORAGE_MASTER_KEY = randomBytes(32).toString("hex");
    const sealed = sealAccessToken("biz-1", "acct-1", "EAAB-secret");
    expect(sealed.toString("utf8")).not.toContain("EAAB-secret");
    expect(openAccessToken("biz-1", "acct-1", sealed)).toBe("EAAB-secret");
    expect(() => openAccessToken("biz-2", "acct-1", sealed)).toThrow();
    expect(openAccessToken("biz-1", "acct-1", null)).toBeUndefined();
  });
});
