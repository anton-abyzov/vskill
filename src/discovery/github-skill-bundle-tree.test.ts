// The skill folder's Git tree SHA comes from the listing the fetch already
// makes, and is reported only when it describes exactly the installed files.
import { describe, expect, it } from "vitest";
import { bundleTreeHash, fetchGitHubSkillBundle } from "./github-skill-bundle.js";
import { createFakeNetwork, folderTreeHash, type FakeRepo } from "../commands/__tests__/helpers/fake-network.js";

const SHA = "f".repeat(40);
const FILES = {
  "skills/tidy/SKILL.md": "---\nname: tidy\ndescription: Tidies\n---\n# Tidy\n",
  "skills/tidy/scripts/tidy.sh": "#!/bin/sh\necho tidy\n",
  "skills/tidy/references/guide.md": "# Guide\n",
};
const repo: FakeRepo = {
  owner: "acme",
  repo: "kit",
  defaultBranch: "main",
  headSha: SHA,
  commits: { [SHA]: FILES },
  executables: ["skills/tidy/scripts/tidy.sh"],
};

function fetchWith(tamper?: (url: string, res: Response) => Promise<Response>) {
  const net = createFakeNetwork({ repos: [repo] });
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const res = await net.fetch(url, init);
    return tamper ? tamper(url, res) : res;
  };
  return { net, fetchImpl };
}

describe("bundle tree SHA", () => {
  it("reports the folder's tree SHA at a commit, matching the registry's form", async () => {
    const { fetchImpl, net } = fetchWith();
    const bundle = await fetchGitHubSkillBundle({ owner: "acme", repo: "kit", ref: SHA, skillMdPath: "skills/tidy/SKILL.md", fetchImpl });
    expect(bundleTreeHash(bundle, FILES["skills/tidy/SKILL.md"])).toBe(folderTreeHash(FILES, "skills/tidy", repo.executables));
    // No call beyond the listing and the file downloads.
    expect(net.githubRestCalls()).toHaveLength(1);
  });

  it("gives no tree hash when the SKILL.md being installed is not the one in the tree", async () => {
    const { fetchImpl } = fetchWith();
    const bundle = await fetchGitHubSkillBundle({ owner: "acme", repo: "kit", ref: SHA, skillMdPath: "skills/tidy/SKILL.md", fetchImpl });
    expect(bundleTreeHash(bundle, "# something else\n")).toBeNull();
    expect(bundleTreeHash(bundle, undefined)).toBeNull();
  });

  it("gives no tree hash when a downloaded file does not match its blob id", async () => {
    const { fetchImpl } = fetchWith(async (url, res) =>
      url.endsWith("/references/guide.md") ? new Response("# Gui!e\n") : res,
    );
    const bundle = await fetchGitHubSkillBundle({ owner: "acme", repo: "kit", ref: SHA, skillMdPath: "skills/tidy/SKILL.md", fetchImpl });
    expect(bundle.treeSha).toBeUndefined();
    expect(bundleTreeHash(bundle, FILES["skills/tidy/SKILL.md"])).toBeNull();
  });

  it("gives no tree hash for a branch ref, which can move between the listing and the downloads", async () => {
    const { fetchImpl } = fetchWith();
    const bundle = await fetchGitHubSkillBundle({ owner: "acme", repo: "kit", ref: "main", skillMdPath: "skills/tidy/SKILL.md", fetchImpl });
    expect(bundle.treeSha).toBeUndefined();
  });

  it("gives no tree hash for a skill at the repository root", async () => {
    const root: FakeRepo = { ...repo, commits: { [SHA]: { "SKILL.md": "# Root\n", "scripts/a.sh": "echo a\n" } }, executables: [] };
    const net = createFakeNetwork({ repos: [root] });
    const bundle = await fetchGitHubSkillBundle({
      owner: "acme", repo: "kit", ref: SHA, skillMdPath: "SKILL.md", fetchImpl: (u, i) => net.fetch(u, i),
    });
    expect(bundle.treeSha).toBeUndefined();
  });
});
