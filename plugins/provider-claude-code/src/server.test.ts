import { describe, expect, it } from "vitest";
import type { ProviderOptionsContext } from "@get-bb/plugin/server";
import { createFakePluginHost, startPlugin } from "@get-bb/plugin/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin/testing/host";
import claudeCodePlugin from "../server.js";
import hostEntry from "./host.js";

async function loadClaudeCodePlugin() {
  const host = createFakePluginHost({ pluginId: "provider-claude-code" });
  await startPlugin(claudeCodePlugin, { bb: host.bb });
  const declaration = host.harness.registrations.providerRegistrations.find(
    (entry) => entry.id === "claude-code",
  );
  if (declaration === undefined) {
    throw new Error("expected Claude Code to be registered");
  }
  return { declaration, host };
}

function providerOptions(
  declaration: Awaited<ReturnType<typeof loadClaudeCodePlugin>>["declaration"],
  settings: ProviderOptionsContext["settings"],
  promptMode?: "plan",
) {
  const deriveProviderOptions = declaration.deriveProviderOptions;
  if (deriveProviderOptions === undefined) {
    throw new Error("expected Claude Code provider options");
  }
  return deriveProviderOptions({
    threadId: "thread-1",
    projectId: "project-1",
    model: "claude-sonnet-5",
    permissionMode: "accept-edits",
    settings,
    ...(promptMode ? { promptMode } : {}),
  });
}

describe("the Claude Code provider settings", () => {
  it("requires opt-in for background requests and accepts clearing both composer states", async () => {
    const { declaration, host } = await loadClaudeCodePlugin();
    for (const key of ["promptSuggestions", "prepareIdleSummary"] as const) {
      expect(host.harness.registrations.settingsDescriptors[key]).toMatchObject(
        { default: false },
      );
      expect(providerOptions(declaration, {})[key]).toBe(false);
      expect(providerOptions(declaration, { [key]: true })[key]).toBe(true);
      expect(providerOptions(declaration, { [key]: true }, "plan")[key]).toBe(
        true,
      );
    }
    for (const kind of ["suggestion", "summary"]) {
      const schema = declaration.extensionKinds?.[kind]?.state;
      if (!schema) throw new Error("Missing composer state schema");
      expect(await schema["~standard"].validate(null)).toEqual({ value: null });
      expect((await schema["~standard"].validate({})).issues).toBeDefined();
    }
  });
  it("keeps the Claude Code sandbox on by default and derives an explicit opt-out", async () => {
    const { declaration, host } = await loadClaudeCodePlugin();

    expect(
      host.harness.registrations.settingsDescriptors.sandboxEnabled,
    ).toMatchObject({ type: "boolean", default: true });
    expect(providerOptions(declaration, {}).sandboxEnabled).toBe(true);
    expect(
      providerOptions(declaration, { sandboxEnabled: false }).sandboxEnabled,
    ).toBe(false);
  });
});

describe("the Claude Code host entry", () => {
  it("answers the native-roots method the daemon calls by name", async () => {
    const harness = experimental_createHostEntryHarness(hostEntry);
    try {
      await expect(
        harness.experimental_call("resolveNativeRoots", {
          providerId: "claude-code",
          cwd: null,
        }),
      ).resolves.toMatchObject({
        skills: expect.arrayContaining([
          expect.objectContaining({ origin: "user", shape: "skills" }),
        ]),
      });
    } finally {
      await harness.experimental_dispose();
    }
  });
});
