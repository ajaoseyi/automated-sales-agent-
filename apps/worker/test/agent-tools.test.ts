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
    expect(out).toEqual({ text: "Hi there", calls: [], links: [], images: [] });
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

describe("toolsPromptSection", () => {
  it("names the connected systems and says tools are read-only", () => {
    const s = toolsPromptSection("Carlot", [...agentTools.connections.values()]);
    expect(s).toContain("Carlot bookings");
    expect(s).toMatch(/only read/);
  });
});
