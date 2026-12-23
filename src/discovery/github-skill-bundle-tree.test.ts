// The skill folder's Git tree SHA comes from the listing the fetch already
// makes, and is reported only when it describes exactly the installed files.
import { describe, expect, it } from "vitest";
import { bundleTreeHash, fetchGitHubSkillBundle, treeHashGap } from "./github-skill-bundle.js";
import { gitBlobSha } from "../lib/git-object-hash.js";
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

  it("reports the commit's root tree for a skill at the repository root, as the platform does", async () => {
    const files = { "SKILL.md": "# Root\n", "scripts/a.sh": "echo a\n", "src/app.ts": "export {};\n", "tests/a.test.ts": "x\n" };
    const root: FakeRepo = { ...repo, commits: { [SHA]: files }, executables: [] };
    const net = createFakeNetwork({ repos: [root] });
    const bundle = await fetchGitHubSkillBundle({
      owner: "acme", repo: "kit", ref: SHA, skillMdPath: "SKILL.md", fetchImpl: (u, i) => net.fetch(u, i),
    });
    // Only the convention folders are installed; the hash names the root tree that holds them.
    expect(bundle.fileList).toEqual(["SKILL.md", "scripts/a.sh"]);
    expect(bundleTreeHash(bundle, files["SKILL.md"])).toBe(folderTreeHash(files, ""));
    expect(bundleTreeHash(bundle, "# other\n")).toBeNull();
  });

  it("gives no root tree hash for a branch ref, and says why", async () => {
    const files = { "SKILL.md": "# Root\n", "scripts/a.sh": "echo a\n" };
    const root: FakeRepo = { ...repo, commits: { [SHA]: files }, executables: [] };
    const net = createFakeNetwork({ repos: [root] });
    const bundle = await fetchGitHubSkillBundle({
      owner: "acme", repo: "kit", ref: "main", skillMdPath: "SKILL.md", fetchImpl: (u, i) => net.fetch(u, i),
    });
    expect(bundleTreeHash(bundle, files["SKILL.md"])).toBeNull();
    expect(treeHashGap(bundle, files["SKILL.md"])).toMatch(/branch/);
  });

  it("reports the folder's tree for a folder over the file limit, from the listing, not the contents", async () => {
    const files: Record<string, string> = { "skills/big/SKILL.md": "# Big\n", "skills/big/scripts/a.sh": "echo a\n" };
    for (let i = 0; i < 12; i++) files[`skills/big/data/f${i}.txt`] = `row ${i}\n`;
    const big: FakeRepo = { ...repo, commits: { [SHA]: files }, executables: [] };
    const net = createFakeNetwork({ repos: [big] });
    const bundle = await fetchGitHubSkillBundle({
      owner: "acme", repo: "kit", ref: SHA, skillMdPath: "skills/big/SKILL.md", limits: { maxFiles: 5 },
      fetchImpl: (u, i) => net.fetch(u, i),
    });
    expect(bundle.degraded).toMatch(/file install limit/);
    expect(bundle.fileList).toEqual(["SKILL.md", "scripts/a.sh"]);
    expect(bundleTreeHash(bundle, files["skills/big/SKILL.md"])).toBe(folderTreeHash(files, "skills/big"));
  });

  it("reads the folder's tree with a non-recursive listing when the recursive one is truncated", async () => {
    const { fetchImpl } = fetchWith(async (url, res) => {
      if (url.includes("/git/trees/") && url.includes("recursive=1")) {
        const body = (await res.json()) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...body, truncated: true }), { status: 200 });
      }
      if (url.includes("/contents/")) {
        // The contents API lists one folder with blob ids.
        const dir = decodeURIComponent(new URL(url).pathname.split("/contents/")[1]);
        const prefix = `${dir}/`;
        const entries = Object.entries(FILES)
          .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
          .map(([p, c]) => ({ name: p.slice(prefix.length), path: p, type: "file", size: Buffer.byteLength(c), sha: gitBlobSha(c) }));
        return entries.length ? new Response(JSON.stringify(entries), { status: 200 }) : new Response("{}", { status: 404 });
      }
      return res;
    });
    const bundle = await fetchGitHubSkillBundle({ owner: "acme", repo: "kit", ref: SHA, skillMdPath: "skills/tidy/SKILL.md", fetchImpl });
    expect(bundle.degraded).toMatch(/truncated/);
    expect(bundleTreeHash(bundle, FILES["skills/tidy/SKILL.md"])).toBe(folderTreeHash(FILES, "skills/tidy", repo.executables));
  });

  it("says why there is no tree hash when a file does not match its blob id", async () => {
    const { fetchImpl } = fetchWith(async (url, res) =>
      url.endsWith("/references/guide.md") ? new Response("# Gui!e\n") : res,
    );
    const bundle = await fetchGitHubSkillBundle({ owner: "acme", repo: "kit", ref: SHA, skillMdPath: "skills/tidy/SKILL.md", fetchImpl });
    expect(treeHashGap(bundle, FILES["skills/tidy/SKILL.md"])).toMatch(/blob id/);
  });
});
