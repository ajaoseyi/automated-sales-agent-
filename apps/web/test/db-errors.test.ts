import { describe, expect, it } from "vitest";
import { isDbUnreachable } from "../lib/db-errors";

const sysErr = (code: string) => Object.assign(new Error(`connect ${code}`), { code });

describe("isDbUnreachable", () => {
  it("matches pg's dual-stack AggregateError when the tunnel is down", () => {
    // `localhost` resolves to ::1 and 127.0.0.1; node rejects with both inside an AggregateError.
    const e = Object.assign(new AggregateError([sysErr("ECONNREFUSED"), sysErr("ECONNREFUSED")]), { code: "ECONNREFUSED" });
    expect(isDbUnreachable(e)).toBe(true);
    expect(isDbUnreachable(new AggregateError([sysErr("ECONNREFUSED")]))).toBe(true);
  });

  it("matches single network errors and wrapped causes", () => {
    expect(isDbUnreachable(sysErr("ETIMEDOUT"))).toBe(true);
    expect(isDbUnreachable(new Error("auth failed", { cause: sysErr("ENOTFOUND") }))).toBe(true);
  });

  it("ignores query errors and non-errors", () => {
    expect(isDbUnreachable(Object.assign(new Error("relation missing"), { code: "42P01" }))).toBe(false);
    expect(isDbUnreachable(new Error("boom"))).toBe(false);
    expect(isDbUnreachable(null)).toBe(false);
    expect(isDbUnreachable("ECONNREFUSED")).toBe(false);
  });
});
