// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { act } from "react";
import { fakeService } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { GitHub } from "./contract";

const app = await loadPluginApp(() => import("./app"));

const pull = (repo: string, number: number, title: string) => ({
  repo,
  number,
  kind: "pr" as const,
  title,
  state: "OPEN",
  author: "octocat",
  labels: [],
  assignees: [],
  url: `https://github.com/${repo}/pull/${number}`,
  body: "",
  updatedAt: "2026-08-20T00:00:00.000Z",
});

function getPull() {
  return {
    pull: {
      repo: "get-bb/bb",
      number: 42,
      title: "Navigation fix",
      state: "OPEN",
      author: "octocat",
      body: "",
      url: "https://github.com/get-bb/bb/pull/42",
      createdAt: "2026-08-20T00:00:00.000Z",
      updatedAt: "2026-08-20T00:00:00.000Z",
      baseRefName: "main",
      headRefName: "fix-navigation",
      additions: 1,
      deletions: 1,
      changedFiles: 2,
      labels: [],
      assignees: [],
      reviewDecision: "",
      mergeStateStatus: "CLEAN",
      reviewRequests: [],
      checks: [],
      comments: [],
      reviews: [],
      reviewThreads: [],
      files: [
        {
          path: "removed.ts",
          status: "removed",
          additions: 0,
          deletions: 1,
          patch: "@@ -1 +0,0 @@\n-removed",
        },
        {
          path: "modified.ts",
          status: "modified",
          additions: 1,
          deletions: 0,
          patch: "@@ -0,0 +1 @@\n+added",
        },
      ],
    },
  };
}

describe("GitHub app navigation", () => {
  it("opens issue details in the URL-backed page instead of a fixed tab", async () => {
    const panel = app.navPanels[0]!;
    expect(panel.fixedTabs).toBeUndefined();

    const slot = renderSlot(
      panel,
      { subPath: "issues" },
      {
        services: [
          fakeService(GitHub, {
            listItems: () => ({
              items: [
                {
                  repo: "get-bb/bb",
                  number: 42,
                  kind: "issue",
                  title: "Route-backed issue",
                  state: "OPEN",
                  author: "octocat",
                  labels: [],
                  assignees: [],
                  url: "https://github.com/get-bb/bb/issues/42",
                  body: "",
                  updatedAt: "2026-08-20T00:00:00.000Z",
                },
              ],
            }),
            listLinks: () => ({ links: {} }),
            status: () => ({
              ghOk: true,
              ghState: "ready",
              ghError: null,
              repos: [{ repo: "get-bb/bb", projectId: null }],
              lastSyncedAt: null,
            }),
            viewer: () => ({ login: "octocat" }),
          }),
        ],
      },
    );

    (await slot.findByText("Route-backed issue")).click();
    expect(slot.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "github",
      options: { subPath: "issues/get-bb/bb/42" },
    });
    slot.lifecycle.unmount();
  });

  it("keeps removed pull-request files out of live workspace navigation", async () => {
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr-1", environment: null, params: null },
      {
        services: [
          fakeService(GitHub, {
            pullForThread: () => ({
              pull: {
                repo: "get-bb/bb",
                number: 42,
                environmentId: "env-1",
              },
            }),
            getPull,
            listLinks: () => ({ links: {} }),
          }),
        ],
      },
    );

    await act(async () => {});
    const removedFile = slot.getByText("removed.ts");
    const modifiedFile = slot.getByText("modified.ts");
    expect(removedFile.closest("a")).toBeNull();
    expect(modifiedFile.closest("a")?.getAttribute("href")).toBe(
      "./modified.ts",
    );

    const diffToggle = removedFile.parentElement?.querySelector("button");
    if (!(diffToggle instanceof HTMLButtonElement)) {
      throw new Error("removed file diff toggle was not rendered");
    }
    expect(diffToggle.getAttribute("aria-label")).toBe(
      "Expand removed.ts diff",
    );
    await act(async () => diffToggle.click());
    const diff = slot.getByTestId("bb-diff");
    expect(diff.getAttribute("data-path")).toBe("removed.ts");
    expect(diffToggle.getAttribute("aria-label")).toBe(
      "Collapse removed.ts diff",
    );
    slot.lifecycle.unmount();
  });
  it("keeps the pick across remounts until the user explicitly unlinks it", async () => {
    let saved: { repo: string; number: number } | null = null;
    const mount = () =>
      renderSlot(
        app.threadPanelActions[0]!,
        { threadId: "thr-1", environment: null, params: null },
        {
          services: [
            fakeService(GitHub, {
              pullForThread: () => ({
                pull: saved
                  ? { ...saved, environmentId: null, manual: true as const }
                  : null,
              }),
              setThreadPull: ({ pull }) => {
                saved = pull;
                return { ok: true as const };
              },
              threadRepos: () => ({ repos: ["get-bb/bb"] }),
              listItems: () => ({
                items: [pull("get-bb/bb", 42, "Pick this change")],
              }),
              listLinks: () => ({ links: {} }),
              status: () => ({
                ghOk: true,
                ghState: "ready",
                ghError: null,
                repos: [],
                lastSyncedAt: null,
              }),
              getPull,
            }),
          ],
        },
      );
    const first = mount();
    const pick = await first.findByText("Pick this change");
    await act(async () => pick.click());
    await first.findByText("removed.ts");
    await act(async () => first.getByText(/All PRs/).click());
    expect(saved).toEqual({ repo: "get-bb/bb", number: 42 });
    first.lifecycle.unmount();
    const second = mount();
    await second.findByText("removed.ts");
    await act(async () => second.getByText(/All PRs/).click());
    await act(async () =>
      second.getByText(/Unlink and use automatic discovery/).click(),
    );
    await second.findByText("Pick this change");
    expect(saved).toBeNull();
    second.lifecycle.unmount();
  });

  it("lists only the thread project's pull requests until another repository is chosen", async () => {
    const picks: unknown[] = [];
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr-1", environment: null, params: null },
      {
        services: [
          fakeService(GitHub, {
            pullForThread: () => ({ pull: null }),
            setThreadPull: (input) => {
              picks.push(input);
              throw new Error("Write failed");
            },
            threadRepos: () => ({ repos: ["get-bb/bb"] }),
            listItems: () => ({
              items: [
                pull("get-bb/bb", 1, "Own repository change"),
                pull("acme/widgets", 2, "Other repository change"),
              ],
            }),
            status: () => ({
              ghOk: true,
              ghState: "ready",
              ghError: null,
              repos: [
                { repo: "acme/widgets", projectId: "proj-other" },
                { repo: "get-bb/bb", projectId: "proj-1" },
              ],
              lastSyncedAt: null,
            }),
          }),
        ],
      },
    );

    await slot.findByText("Own repository change");
    expect(slot.queryByText("Other repository change")).toBeNull();
    expect(slot.getByRole("combobox", { name: "Repository" }).textContent).toBe(
      "get-bb/bb",
    );
    await act(async () => slot.getByText("Own repository change").click());
    expect(picks).toEqual([
      { threadId: "thr-1", pull: { repo: "get-bb/bb", number: 1 } },
    ]);
    expect(slot.queryByText("Own repository change")).not.toBeNull();
    slot.lifecycle.unmount();
  });
});
