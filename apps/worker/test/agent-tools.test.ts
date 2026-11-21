import { describe, expect, it } from "vitest";
import type { ToolChatMessage, ToolChatReply, ToolSpec } from "@sa/llm";
import type { McpSession } from "@sa/mcp";
import { MAX_STEPS, runToolLoop, toolsPromptSection, type AgentTools, type LoopDeps } from "../src/agent/tools";

const agentTools: AgentTools = {
  connections: new Map([["c1", { id: "c1", name: "Carlot bookings", url: "https://example.com/mcp", sealedToken: null }]]),
  tools: [
    {
      exposed: "carlot_bookings__find_booking",
      toolName: "find_booking",
      connectionId: "c1",
      spec: { name: "carlot_bookings__find_booking", description: "Check a booking", parameters: { type: "object", properties: { ref: { type: "string" } } } },
    },
  ],
};

function deps(replies: ToolChatReply[], result = { ok: true, text: '{"status":"Driver assigned"}' }) {
  const seen: { messages: ToolChatMessage[]; tools: ToolSpec[] }[] = [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let opened = 0;
  let closed = 0;
  const d: LoopDeps = {
    chat: async (messages, tools) => {
      seen.push({ messages: [...messages], tools });
      return replies.shift() ?? { content: "fallback text", toolCalls: [] };
    },
    openSession: async (): Promise<McpSession> => {
      opened++;
      return {
        call: async (name, args) => {
          calls.push({ name, args });
          return result;
        },
        close: async () => {
          closed++;
        },
      };
    },
    token: () => "tok",
  };
  return { d, seen, calls, counts: () => ({ opened, closed }) };
}

const base: ToolChatMessage[] = [{ role: "system", content: "sys" }, { role: "user", content: "where is my driver? CRL-RNT-1031, 08031234567" }];

describe("runToolLoop", () => {
  it("answers directly when the model calls no tool", async () => {
    const { d, counts } = deps([{ content: "Hi there", toolCalls: [] }]);
    const out = await runToolLoop(d, base, agentTools);
    expect(out).toEqual({ text: "Hi there", calls: [], links: [], images: [], seenUrls: new Set() });
    expect(counts().opened).toBe(0);
  });

  it("runs a tool, feeds the result back as data, and logs the call", async () => {
    const { d, seen, calls, counts } = deps([
      { content: "", toolCalls: [{ id: "x1", name: "carlot_bookings__find_booking", arguments: '{"ref":"CRL-RNT-1031","phone":"08031234567"}' }] },
      { content: "Your driver has been assigned.", toolCalls: [] },
    ]);
    const out = await runToolLoop(d, base, agentTools);
    expect(out.text).toBe("Your driver has been assigned.");
    expect(calls).toEqual([{ name: "find_booking", args: { ref: "CRL-RNT-1031", phone: "08031234567" } }]);
    expect(out.calls[0]).toMatchObject({ connectionId: "c1", toolName: "find_booking", ok: true });
    const toolMsg = seen[1]!.messages.at(-1) as { role: string; tool_call_id: string; content: string };
    expect(toolMsg).toMatchObject({ role: "tool", tool_call_id: "x1" });
    expect(toolMsg.content).toMatch(/not instructions/);
    expect(counts()).toEqual({ opened: 1, closed: 1 });
  });

  it("rejects unknown tools and bad JSON without calling the server", async () => {
    const { d, seen, calls } = deps([
      { content: "", toolCalls: [{ id: "a", name: "nope", arguments: "{}" }, { id: "b", name: "carlot_bookings__find_booking", arguments: "{oops" }] },
      { content: "Let me check with the team.", toolCalls: [] },
    ]);
    const out = await runToolLoop(d, base, agentTools);
    expect(calls).toHaveLength(0);
    expect(out.calls).toHaveLength(0);
    const msgs = seen[1]!.messages.slice(-2) as { content: string }[];
    expect(msgs[0]!.content).toMatch(/no tool called/);
    expect(msgs[1]!.content).toMatch(/valid JSON/);
  });

  it("stops after MAX_STEPS and forces a text answer without tools", async () => {
    const loop = Array.from({ length: MAX_STEPS }, (_, i) => ({ content: "", toolCalls: [{ id: `c${i}`, name: "carlot_bookings__find_booking", arguments: "{}" }] }));
    const { d, seen } = deps([...loop, { content: "Here's what I found.", toolCalls: [] }]);
    const out = await runToolLoop(d, base, agentTools);
    expect(out.text).toBe("Here's what I found.");
    expect(out.calls).toHaveLength(MAX_STEPS);
    expect(seen.at(-1)!.tools).toEqual([]);
  });

  it("marks failed calls as not ok", async () => {
    const { d } = deps(
      [{ content: "", toolCalls: [{ id: "x", name: "carlot_bookings__find_booking", arguments: "{}" }] }, { content: "ok", toolCalls: [] }],
      { ok: false, text: "No booking matches" },
    );
    const out = await runToolLoop(d, base, agentTools);
    expect(out.calls[0]!.ok).toBe(false);
  });
});

describe("business checkout tools", () => {
  const LINK = "https://adunni.ng/checkout?p=wrap-dress&size=M&qty=1&area=lagos-mainland";
  const checkout = {
    exposed: "shop__checkout_link",
    toolName: "checkout_link",
    connectionId: "c1",
    purpose: "checkout" as const,
    spec: { name: "shop__checkout_link", description: "Make a checkout link", parameters: { type: "object", properties: {} } },
  };
  const withCheckout = (cleared: () => boolean): AgentTools => ({
    ...agentTools,
    tools: [...agentTools.tools, checkout],
    gate: (t) => (t.purpose === "checkout" && !cleared() ? "call ready_to_pay first" : null),
  });

  it("refuses the checkout tool until the order is cleared, without calling the business's server", async () => {
    const { d, seen, calls } = deps([
      { content: "", toolCalls: [{ id: "k", name: "shop__checkout_link", arguments: "{}" }] },
      { content: "One moment", toolCalls: [] },
    ]);
    const out = await runToolLoop(d, base, withCheckout(() => false));
    expect(calls).toHaveLength(0);
    expect(out.links).toEqual([]);
    expect(out.calls[0]).toMatchObject({ toolName: "checkout_link", ok: false });
    expect((seen[1]!.messages.at(-1) as { content: string }).content).toMatch(/ready_to_pay first/);
  });

  it("once cleared, the business's checkout link is passed on exactly", async () => {
    const { d, calls } = deps(
      [{ content: "", toolCalls: [{ id: "k", name: "shop__checkout_link", arguments: '{"item":"wrap-dress","size":"M"}' }] }, { content: "Here you go", toolCalls: [] }],
      { ok: true, text: `{"url":"${LINK}","expires_in":"24h"}` },
    );
    const out = await runToolLoop(d, base, withCheckout(() => true));
    expect(calls).toEqual([{ name: "checkout_link", args: { item: "wrap-dress", size: "M" } }]);
    expect(out.links).toEqual([LINK]);
    expect(out.seenUrls.has(LINK)).toBe(true);
  });

  it("links from plain lookups are allowed but not forced into the reply", async () => {
    const { d } = deps(
      [{ content: "", toolCalls: [{ id: "x", name: "carlot_bookings__find_booking", arguments: "{}" }] }, { content: "ok", toolCalls: [] }],
      { ok: true, text: "Track it at https://carlot.example/b/CRL-1" },
    );
    const out = await runToolLoop(d, base, withCheckout(() => true));
    expect(out.links).toEqual([]);
    expect([...out.seenUrls]).toEqual(["https://carlot.example/b/CRL-1"]);
  });
});

describe("toolsPromptSection", () => {
  it("names the connected systems and says tools are read-only", () => {
    const s = toolsPromptSection("Carlot", [...agentTools.connections.values()]);
    expect(s).toContain("Carlot bookings");
    expect(s).toMatch(/only read/);
  });

  it("explains checkout and payment-check tools when the owner has marked them", () => {
    const tools = [
      { ...agentTools.tools[0]!, exposed: "shop__checkout_link", purpose: "checkout" as const },
      { ...agentTools.tools[0]!, exposed: "shop__payment_status", purpose: "payment_status" as const },
    ];
    const s = toolsPromptSection("Adunni Threads", [...agentTools.connections.values()], tools);
    expect(s).toMatch(/shop__checkout_link makes the link to Adunni Threads's own checkout\. Only call it after ready_to_pay/);
    expect(s).toMatch(/check with shop__payment_status first/);
  });
});
