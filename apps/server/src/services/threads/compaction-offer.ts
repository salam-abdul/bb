import {
  getExperiments,
  listLatestThreadStateEventRowsByKinds,
  getLatestCompletedThreadContextClearSequence,
  getLatestTokenUsageRow,
  getLatestStoredThreadEventOfTypes,
  type DbConnection,
} from "@bb/db";
import type { ThreadContextWindowUsage } from "@bb/server-contract";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import { parseStoredEvent } from "./thread-data.js";

const COMPACTION_OFFER_MIN_TOKENS = 100_000;

interface CompactionOfferDeps {
  db: DbConnection;
  providerRegistry: Pick<ProviderRegistryService, "supportsManualCompaction">;
}

export function isCompactionOfferEnabled(
  deps: CompactionOfferDeps,
  providerId: string,
): boolean {
  return (
    (providerId === "codex"
      ? getExperiments(deps.db).compactCodexContext
      : getExperiments(deps.db).compactExpiredCache) &&
    deps.providerRegistry.supportsManualCompaction(providerId)
  );
}

interface WithCompactionOfferArgs {
  enabled: boolean;
  providerId: string;
  measurement: { sequence: number; createdAt: number };
  sequenceStart: number;
  threadId: string;
  usage: ThreadContextWindowUsage;
}

export function withCompactionOffer(
  db: DbConnection,
  args: WithCompactionOfferArgs,
): ThreadContextWindowUsage {
  if (!args.enabled) return args.usage;
  if (args.providerId === "codex") {
    const { usedTokens, modelContextWindow } = args.usage;
    if (modelContextWindow <= 0 || usedTokens * 100 < modelContextWindow * 85)
      return args.usage;
    const compacted = getLatestStoredThreadEventOfTypes(db, {
      threadId: args.threadId,
      types: ["thread/compacted"],
      afterSequence: args.measurement.sequence,
    });
    if (compacted) return args.usage;
    return {
      ...args.usage,
      compactionOfferAt: new Date(args.measurement.createdAt).toISOString(),
    };
  }
  if (args.usage.usedTokens < COMPACTION_OFFER_MIN_TOKENS) {
    return args.usage;
  }
  const row = getLatestTokenUsageRow(db, {
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
  if (row === null) return args.usage;
  const event = parseStoredEvent(row);
  if (
    event.type !== "thread/tokenUsage/updated" ||
    event.tokenUsage.promptCacheTtlMs === undefined ||
    getLatestStoredThreadEventOfTypes(db, {
      threadId: args.threadId,
      types: ["thread/compacted"],
      afterSequence: row.sequence,
    })
  ) {
    return args.usage;
  }
  return {
    ...args.usage,
    compactionOfferAt: new Date(
      row.createdAt + event.tokenUsage.promptCacheTtlMs,
    ).toISOString(),
  };
}

export function preparedClaudeSummary(db: DbConnection, threadId: string) {
  const [row] = listLatestThreadStateEventRowsByKinds(db, {
    threadId,
    kinds: ["provider-claude-code/summary"],
  });
  if (!row) return null;
  const event = parseStoredEvent(row);
  if (event.type !== "thread/extensionState/updated" || !event.payload)
    return null;
  if (
    row.sequence <=
    (getLatestCompletedThreadContextClearSequence(db, { threadId }) ?? 0)
  )
    return null;
  if (
    getLatestStoredThreadEventOfTypes(db, {
      threadId,
      types: [
        "turn/input/accepted",
        "thread/compacted",
        "thread/tokenUsage/updated",
      ],
      afterSequence: row.sequence,
    })
  )
    return null;
  const usage = getLatestTokenUsageRow(db, { threadId, sequenceStart: 0 });
  if (!usage) return null;
  const tokens = parseStoredEvent(usage);
  if (
    tokens.type !== "thread/tokenUsage/updated" ||
    tokens.tokenUsage.promptCacheTtlMs !== 3600000 ||
    Date.now() < usage.createdAt + tokens.tokenUsage.promptCacheTtlMs
  )
    return null;
  return event.payload;
}
