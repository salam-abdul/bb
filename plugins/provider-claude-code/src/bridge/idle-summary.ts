import { randomUUID } from "node:crypto";
import {
  getSessionMessages,
  query,
  deleteSession,
} from "@anthropic-ai/claude-agent-sdk";
import {
  preparedSummarySchema,
  type PreparedSummary,
} from "../composer-states.js";
import type { SdkSessionOptions } from "./sdk-session.js";
import { strictMcpConfigUnlessManaged } from "./managed-mcp-config.js";

const HOUR = 3600000;
const PREPARE_AFTER_MS = 25 * 60_000;

async function tip(session: string, options: SdkSessionOptions) {
  if (options.env?.CLAUDE_CONFIG_DIR !== process.env.CLAUDE_CONFIG_DIR) return;
  return (
    await getSessionMessages(session, {
      dir: options.cwd,
      includeSystemMessages: true,
    })
  ).at(-1)?.uuid;
}

export async function matchesPreparedSummary(
  candidate: PreparedSummary,
  threadId: string,
  source: string | undefined,
  options: SdkSessionOptions,
) {
  if (
    !options.prepareIdleSummary ||
    candidate.threadId !== threadId ||
    candidate.source !== source ||
    candidate.session === source ||
    Date.now() < candidate.expiresAt
  )
    return false;
  try {
    return (
      (await tip(source, options)) === candidate.sourceTip &&
      (await tip(candidate.session, options)) === candidate.summaryTip
    );
  } catch {
    return false;
  }
}

async function prepare(args: {
  threadId: string;
  source: string;
  options: SdkSessionOptions;
  expiresAt: number;
  controller: AbortController;
}) {
  const { source, options, controller } = args;
  const sourceTip = await tip(source, options);
  if (!sourceTip || controller.signal.aborted || Date.now() >= args.expiresAt)
    return;
  const session = randomUUID();
  const fork = query({
    prompt: "/compact",
    options: {
      abortController: controller,
      cwd: options.cwd,
      systemPrompt: options.systemPrompt,
      model: options.model,
      env: options.env,
      pathToClaudeCodeExecutable: options.pathToClaudeCodeExecutable,
      resume: source,
      forkSession: true,
      sessionId: session,
      persistSession: true,
      settingSources: [],
      ...strictMcpConfigUnlessManaged(),
      settings: {
        disableAllHooks: true,
        autoMemoryEnabled: false,
        idleCompaction: false,
        precomputeCompactionEnabled: false,
      },
      tools: [],
      permissionMode: "dontAsk",
      maxTurns: 1,
      promptSuggestions: false,
    },
  });
  let compacted = false;
  let succeeded = false;
  let ready = false;
  try {
    for await (const message of fork) {
      if (message.session_id !== session) continue;
      if (
        message.type === "system" &&
        message.subtype === "compact_boundary" &&
        message.compact_metadata.trigger === "manual"
      )
        compacted = true;
      if (message.type === "result")
        succeeded = message.subtype === "success" && !message.is_error;
    }
    if (
      !succeeded ||
      !compacted ||
      controller.signal.aborted ||
      (await tip(source, options)) !== sourceTip
    )
      return;
    const summaryTip = await tip(session, options);
    if (!summaryTip || controller.signal.aborted || summaryTip === sourceTip)
      return;
    const summary = preparedSummarySchema.parse({
      source,
      sourceTip,
      session,
      summaryTip,
      threadId: args.threadId,
      expiresAt: args.expiresAt,
    });
    ready = true;
    return summary;
  } finally {
    fork.close();
    if (!ready)
      await deleteSession(session, { dir: options.cwd }).catch(() => {});
  }
}

export class IdleSummary {
  private timer?: ReturnType<typeof setTimeout>;
  private controller?: AbortController;
  cancel() {
    clearTimeout(this.timer);
    this.controller?.abort();
    this.controller = undefined;
  }
  schedule(args: {
    threadId: string;
    source: string;
    options: SdkSessionOptions;
    used: number | null;
    ttl: number | undefined;
    publish: (summary: PreparedSummary) => void;
  }) {
    this.cancel();
    if (
      !args.options.prepareIdleSummary ||
      args.ttl !== HOUR ||
      args.used === null ||
      args.used < 200000
    )
      return;
    const expiresAt = Date.now() + HOUR;
    const controller = new AbortController();
    this.controller = controller;
    this.timer = setTimeout(() => {
      const deadline = setTimeout(() => controller.abort(), 120000);
      void prepare({ ...args, expiresAt, controller })
        .then((summary) => {
          if (summary && !controller.signal.aborted) args.publish(summary);
        })
        .catch(() => {})
        .finally(() => clearTimeout(deadline));
    }, PREPARE_AFTER_MS);
    this.timer.unref();
  }
}
