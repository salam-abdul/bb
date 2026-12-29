import { z } from "zod";

export const SUGGESTION = "provider-claude-code/suggestion";
export const SUMMARY = "provider-claude-code/summary";

export const preparedSummarySchema = z.object({
  threadId: z.string(),
  source: z.uuid(),
  sourceTip: z.uuid(),
  session: z.uuid(),
  summaryTip: z.uuid(),
  expiresAt: z.number().int().positive(),
});
export type PreparedSummary = z.infer<typeof preparedSummarySchema>;
export const composerStates = {
  suggestion: {
    state: z
      .object({ id: z.uuid(), text: z.string().trim().min(1).max(500) })
      .nullable(),
  },
  summary: { state: preparedSummarySchema.nullable() },
};
