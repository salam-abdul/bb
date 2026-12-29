import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IdleSummary, matchesPreparedSummary } from "../idle-summary.js";

const { query, tip, remove } = vi.hoisted(() => ({
  query: vi.fn(),
  tip: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query,
  getSessionMessages: tip,
  deleteSession: remove,
}));

function setup() {
  vi.useFakeTimers();
  const manager = new IdleSummary();
  const source = randomUUID();
  const sourceTip = randomUUID();
  const summaryTip = randomUUID();
  const options = {
    cwd: "/example",
    systemPrompt: "Test",
    allowBypassPermissions: false,
    prepareIdleSummary: true,
    env: process.env,
  };
  const args = {
    source,
    threadId: "t",
    options,
    used: 200000,
    ttl: 3600000,
    publish: vi.fn(),
  };
  tip.mockImplementation(async (id: string) => [
    { uuid: id === source ? sourceTip : summaryTip },
  ]);
  remove.mockResolvedValue(undefined);
  query.mockImplementation(({ options: { sessionId } }) => ({
    close: vi.fn(),
    async *[Symbol.asyncIterator]() {
      yield {
        type: "system",
        subtype: "compact_boundary",
        session_id: sessionId,
        compact_metadata: { trigger: "manual" },
      };
      yield {
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: sessionId,
      };
    },
  }));
  return { manager, args };
}

describe("Claude idle summary", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });
  it("isolates preparation and accepts only the matching conversation after expiry", async () => {
    const { manager, args } = setup();
    manager.schedule(args);
    await vi.advanceTimersByTimeAsync(1499999);
    expect(query).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "/compact",
        options: expect.objectContaining({
          resume: args.source,
          forkSession: true,
          tools: [],
          permissionMode: "dontAsk",
          settings: expect.objectContaining({ disableAllHooks: true }),
        }),
      }),
    );
    expect(args.publish).toHaveBeenCalledOnce();
    const candidate = args.publish.mock.calls[0][0];
    const valid = () =>
      matchesPreparedSummary(
        candidate,
        args.threadId,
        args.source,
        args.options,
      );
    expect(await valid()).toBe(false);
    await vi.advanceTimersByTimeAsync(2100000);
    expect(await valid()).toBe(true);
    expect(
      await matchesPreparedSummary(
        candidate,
        "fork",
        args.source,
        args.options,
      ),
    ).toBe(false);
    tip.mockResolvedValueOnce([{ uuid: randomUUID() }]);
    expect(await valid()).toBe(false);
    tip.mockRejectedValueOnce(new Error("gone"));
    expect(await valid()).toBe(false);
  });
  it("skips opt-outs, small histories, short caches and a quick follow-up", async () => {
    const { manager, args } = setup();
    for (const input of [
      { ...args, options: { ...args.options, prepareIdleSummary: false } },
      { ...args, used: 199999 },
      { ...args, ttl: 300000 },
      { ...args, ttl: undefined },
    ]) {
      manager.schedule(input);
      await vi.advanceTimersByTimeAsync(1500000);
    }
    manager.schedule(args);
    manager.cancel();
    await vi.advanceTimersByTimeAsync(1500000);
    expect(query).not.toHaveBeenCalled();
  });
  it("rejects an apparent success without a compact boundary and removes only the scratch session", async () => {
    const { manager, args } = setup();
    query.mockImplementationOnce(({ options: { sessionId } }) => ({
      close: vi.fn(),
      async *[Symbol.asyncIterator]() {
        yield {
          type: "result",
          subtype: "success",
          session_id: sessionId,
          is_error: false,
        };
      },
    }));
    manager.schedule(args);
    await vi.advanceTimersByTimeAsync(1500000);
    expect(args.publish).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledOnce();
    expect(remove.mock.calls[0][0]).not.toEqual(args.source);
  });
});
