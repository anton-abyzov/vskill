// ---------------------------------------------------------------------------
// vskill install -- install a skill from GitHub or local plugin directory
// ---------------------------------------------------------------------------

import {
  readFileSync,
  existsSync,
  copyFileSync,
  statSync,
  chmodSync,
  readdirSync,
} from "node:fs";
import { join, resolve, basename } from "node:path";
import os from "node:os";
import { resolveTilde } from "../utils/paths.js";
import { reportInstall, reportInstallBatch, submitSkill } from "../api/client.js";
import { filterAgents } from "../utils/agent-filter.js";
import { detectInstalledAgents, AGENTS_REGISTRY } from "../agents/agents-registry.js";
import type { AgentDefinition } from "../agents/agents-registry.js";
import { agentGlobalInstallDirs, resolveAgentGlobalSkillsDir } from "../agents/global-dirs.js";
import { ensureLockfile, writeLockfile, readLockfile, removeSkillFromLock } from "../lockfile/index.js";
import { buildGitHubInstallLockEntry } from "./add-lockfile.js";
import type { SkillLockEntry } from "../lockfile/types.js";
import { prepareGitHubSkillBundle } from "./add-github-bundle.js";
import {
  gateBundle,
  readLocalBundle,
  reportBundleGate,
  withoutAgentRulesFiles,
  type BundleGateResult,
} from "./bundle-gate.js";
import { computeBundleSha } from "../lockfile/bundle-hash.js";
import { prepareSkillDirectory, writeAgentFiles } from "../installer/canonical.js";
import type { GitHubSkillBundle } from "../discovery/github-skill-bundle.js";
import { printDeprecationsIn, printPluginDirDeprecations } from "../lib/deprecation.js";
import { runTier1Scan } from "../scanner/index.js";
import { isBinary } from "../scanner/repo-scanner.js";
import { getAvailablePlugins, getPluginSource, getPluginVersion, hasPlugin, discoverUnregisteredPlugins } from "../marketplace/index.js";
import type { UnregisteredPlugin } from "../marketplace/index.js";
import { checkInstallSafety, checkLocalInstallSafety } from "../blocklist/blocklist.js";
import { checkRepoInstallSafety } from "../blocklist/entry-safety.js";
import { blockedAmong, printBlockedError, printBlockedWarning, printRejectedWarning, printTaintedWarning } from "./install-blocklist.js";
import { mayEnableFromBranch, pluginOverVerified, readApprovedPluginSkill, takesUnapproved, type PluginConsent, type PluginSkillRead } from "./plugin-approval.js";
import { getSkill, searchSkills } from "../api/client.js";
import type { SkillSearchResult } from "../api/client.js";
import { platformClean, platformSecurityVerdict, UNVERIFIED_EXIT_CODE } from "../lib/platform-security.js";
import { gateSiblings } from "./sibling-gate.js";
import {
  isApprovedTier,
  approvedCommitMissing,
  approvedTree,
  printDefaultPin,
  refuseOverVerified,
  resolveDefaultPin,
  InstallRefusal,
  settleBundle,
  settlePluginReview,
  uncoveredCommit,
  withCoverage,
} from "./install-trust.js";
import { hardFailIds } from "../scanner/judge-guard.js";
import { pickShortName, localPluginPath, installMethodLabel } from "../lib/install-resolution.js";
import { childPath, pathCollision, safeRepoPath, safeSegment, unsafeSegment } from "../installer/safe-segment.js";
import { writeFileInside } from "../installer/real-dirs.js";
import { assertSkillsRoot, removeSkillFolder } from "../installer/installed-files.js";
import { contentsApiUrl, fetchOrAbsent, GitHubReadError, listFolderOrAbsent, rawFileUrl, readTextOrAbsent } from "../lib/github-read.js";
import {
  assertManifest, commandFiles, filesBeside, filesBesideNote, readListedCommand, readListedSkillMd, removeDroppedFiles,
} from "./plugin-source.js";
import { installForAgents, installPerBase } from "./agent-installs.js";
import { recordHalfWritten, watchWrite } from "./partial-write.js";
import { usesTransformer } from "../installer/multi-install.js";
import { exitCodeOf, raiseExitCode, refuseUnsafeName } from "./exit-code.js";
import { clashMessage, pluginFolderClashes, splitSharedFolders } from "./name-collisions.js";
import { getTrustLabel } from "../lib/trust-label.js";
import { gatePluginCommands } from "./plugin-commands-gate.js";
import { decideRegistryTier, decideRegistryTierForSkills, printTierDecision, readPluginDirSkills } from "../lib/registry-tier.js";
import { discoverSkills, getDefaultBranch, getBranchHeadSha, checkRepoExists, warnRateLimitOnce, wasGitHubRateLimited } from "../discovery/github-tree.js";
import { githubFetch, GitHubFetchError, privateRepoHint } from "../lib/github-fetch.js";
import { isPrivateOrUnknownRepo, localDirGitHubRepo, parseGitHubRepoRef } from "../lib/private-source.js";
import { getRepoVisibility } from "../lib/repo-visibility.js";
import { parseGitHubSource, classifyIdentifier } from "../utils/validation.js";
import {
  parseSkillsShUrl,
  isCompleteParsed,
  isIncompleteParsed,
} from "../resolvers/url-resolver.js";
import type { DiscoveredSkill } from "../discovery/github-tree.js";
import {
  bold,
  green,
  red,
  yellow,
  dim,
  cyan,
  spinner,
  link,
  formatInstalls,
} from "../utils/output.js";
import { isTTY, createPrompter } from "../utils/prompts.js";
import { ensureFrontmatter } from "../installer/frontmatter.js";
import { ensureSkillMdNaming, cleanStaleNesting } from "../installer/migrate.js";
import { getMarketplaceName } from "../marketplace/index.js";
import { rankSearchResults, formatSkillId, getSkillUrl, getTrustBadge, formatResultLine } from "../utils/skill-display.js";
import { computeSha } from "../updater/source-fetcher.js";
import { extractFrontmatterVersion, setFrontmatterVersion, resolveLockVersion } from "../utils/version.js";
import { withAgents, agentIds, earlierCopiesNote, recordedFiles } from "../lockfile/entry-agents.js";
import {
  approvedHolder, earlierFiles, folderOwners, foreignOwner, foreignOwnerMessage, releasedNote, releaseOwners, sameOrigin, type FolderOwner, type HeldCopy,
  type WrittenFolder,
} from "../lockfile/folder-owners.js";
import { splitVersionSuffix, resolveRegistryVersionOrExit, versionCommit, type RegistryLookup } from "../lib/registry-version.js";
// 0724 T-006: enable-after-install path. We delegate every enabledPlugins
// mutation to the claude CLI (ADR 0724-01), and we honour the --no-enable
// flag to skip it. Uninstall is imported for F-003 rollback of earlier
// already-enabled plugins on a partway failure.
import {
  claudePluginInstall,
  claudePluginUninstall,
  claudePluginMarketplaceAdd,
  claudePluginMarketplaceList,
} from "../utils/claude-plugin.js";
import {
  buildPerAgentReport,
  resolvePluginId,
} from "../lib/skill-lifecycle.js";

// ---------------------------------------------------------------------------
// 0894: a GitHub skill's complete folder is fetched by
// prepareGitHubSkillBundle (./add-github-bundle.ts) — every nested file,
// binaries as bytes, exec bits kept, limits that fail instead of truncating.

/** Validate that a download_url from GitHub Contents API points to a trusted GitHub domain. */
function isGitHubDownloadUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" && (hostname === "raw.githubusercontent.com" || hostname === "api.github.com");
  } catch {
    return false;
  }
}

function pluginNameFromSkillPath(path: string | undefined): string | null {
  if (!path) return null;
  const match = path.match(/^plugins\/([^/]+)\/skills\/[^/]+\/SKILL\.md$/);
  return match?.[1] ?? null;
}

// Marketplace detection — auto-detect Claude Code plugin marketplaces
// ---------------------------------------------------------------------------

interface MarketplaceDetectionResult {
  isMarketplace: boolean;
  manifestContent?: string;
}

/**
 * Try to parse marketplace manifest content from a GitHub Contents API response.
 * Returns the manifest string if valid, or null.
 */
function parseManifestFromContentsApi(
  data: { download_url?: string; content?: string; encoding?: string },
): Promise<string | null>;
async function parseManifestFromContentsApi(
  data: { download_url?: string; content?: string; encoding?: string },
): Promise<string | null> {
  // Prefer download_url for raw content — validate URL before fetching (SSRF prevention)
  if (data.download_url && isGitHubDownloadUrl(data.download_url)) {
    const rawRes = await githubFetch(data.download_url);
    if (rawRes.ok) {
      const content = await rawRes.text();
      if (getAvailablePlugins(content).length > 0) return content;
    }
  }
  // Fallback: decode base64 content from API response
  if (data.content && data.encoding === "base64") {
    const content = Buffer.from(data.content, "base64").toString("utf-8");
    if (getAvailablePlugins(content).length > 0) return content;
  }
  return null;
}

/**
 * Check if a GitHub repo contains `.claude-plugin/marketplace.json`.
 *
 * Strategy: Contents API → retry once (1s) → raw fallback → give up.
 * On 404, returns immediately (not a marketplace repo — no retry needed).
 * On 403 rate limit, warns once and falls through to raw fallback; when that
 * cannot be read either, throws (GitHubReadError).
 */
export async function detectMarketplaceRepo(
  owner: string,
  repo: string,
): Promise<MarketplaceDetectionResult> {
  const contentsUrl = `https://api.github.com/repos/${owner}/${repo}/contents/.claude-plugin/marketplace.json`;
  const headers = { Accept: "application/vnd.github.v3+json", "User-Agent": "vskill-cli" };

  // Attempt 1: Contents API
  let skipRetry = false;
  try {
    const res = await githubFetch(contentsUrl, { headers });
    if (res.status === 404) return { isMarketplace: false };
    if (res.status === 403 || res.status === 429) warnRateLimitOnce(res);
    // 0932: a rate limit will not clear in 1s; go straight to raw.
    skipRetry = wasGitHubRateLimited();
    if (res.ok) {
      const data = (await res.json()) as { download_url?: string; content?: string; encoding?: string };
      const content = await parseManifestFromContentsApi(data);
      if (content) return { isMarketplace: true, manifestContent: content };
    }
  } catch {
    // network error — continue to retry
  }

  // Attempt 2: Retry Contents API after 1s delay
  if (!skipRetry) try {
    await new Promise((r) => setTimeout(r, 1000));
    const res = await githubFetch(contentsUrl, { headers });
    if (res.status === 404) return { isMarketplace: false };
    if (res.status === 403) warnRateLimitOnce(res);
    if (res.ok) {
      const data = (await res.json()) as { download_url?: string; content?: string; encoding?: string };
      const content = await parseManifestFromContentsApi(data);
      if (content) return { isMarketplace: true, manifestContent: content };
    }
  } catch {
    // network error — continue to raw fallback
  }

  // Attempt 3: Raw fallback (bypasses API rate limits). 1996: only a 404 means
  // the repo is not a marketplace; any other failure throws.
  const branch = await getDefaultBranch(owner, repo);
  const res = await fetchOrAbsent(
    rawFileUrl(owner, repo, branch, ".claude-plugin/marketplace.json"),
    ".claude-plugin/marketplace.json",
  );
  const content = res ? await res.text() : "";
  if (res) assertManifest(content, owner, repo);
  if (getAvailablePlugins(content).length > 0) return { isMarketplace: true, manifestContent: content };

  return { isMarketplace: false };
}

/**
 * Install plugins from a Claude Code plugin marketplace repo.
 *
 * Shows a checkbox list of available plugins (all unchecked by default),
 * then installs each selected plugin via file-system extraction to agent skill dirs.
 */
async function installMarketplaceRepo(
  owner: string,
  repo: string,
  manifestContent: string,
  opts: AddOptions,
  preSelected?: string[],
): Promise<void> {
  const plugins = getAvailablePlugins(manifestContent);
  const marketplaceName = getMarketplaceName(manifestContent);

  if (plugins.length === 0) {
    console.error(red("No plugins found in marketplace.json"));
    process.exit(1);
  }

  // Discover plugin directories not yet in marketplace.json
  const discoveryResult = await discoverUnregisteredPlugins(owner, repo, manifestContent, warnRateLimitOnce);
  const unregistered = discoveryResult.plugins;
  if (discoveryResult.failed && opts.force && (opts.yes || opts.all) && !preSelected?.length) {
    throw new InstallRefusal("Could not list the repository's plugins/ folder, so --force cannot include every plugin. Nothing was installed.", 1);
  }

  const headerParts = [
    `\n${bold("Claude Code Plugin Marketplace")} detected: ${cyan(`${owner}/${repo}`)}\n`,
    dim(`Marketplace: ${marketplaceName || "unknown"} — ${plugins.length} registered plugin${plugins.length === 1 ? "" : "s"}`),
  ];
  if (unregistered.length > 0) {
    headerParts.push(dim(`, ${unregistered.length} unregistered`));
  }
  headerParts.push("\n");
  if (unregistered.length > 0) {
    headerParts.push(yellow(`  ${unregistered.length} new plugin${unregistered.length === 1 ? "" : "s"} not yet in marketplace.json\n`));
  }
  if (discoveryResult.failed && unregistered.length === 0) {
    headerParts.push(yellow("  Plugin list may be incomplete — could not fetch latest from GitHub\n"));
  }
  console.log(headerParts.join(""));

  // Check lockfile for already-installed plugins
  let lockDir = lockfileRoot(opts);
  let lock = readLockfile(lockDir);
  const installedSet = new Set<string>();
  if (lock) {
    for (const [name, entry] of Object.entries(lock.skills)) {
      if (sameOrigin(entry.source, `github:${owner}/${repo}`)) {
        installedSet.add(name);
      }
    }
  }

  // Select plugins
  let selectedPlugins: typeof plugins;
  let selectedUnregistered: UnregisteredPlugin[] = [];
  let usedInteractiveCheckbox = false;

  // When a specific plugin is named (preSelected), skip the checkbox entirely
  if (preSelected && preSelected.length > 0) {
    const matched = plugins.filter((p) => preSelected.includes(p.name));
    if (matched.length > 0) {
      selectedPlugins = matched;
      console.log(dim(`Installing ${matched.length} plugin${matched.length === 1 ? "" : "s"}: ${matched.map((p) => p.name).join(", ")}`));
    } else {
      // Named plugin not in marketplace — try unregistered
      const matchedUnreg = unregistered.filter((u) => preSelected.includes(u.name));
      if (matchedUnreg.length > 0) {
        selectedPlugins = [];
        selectedUnregistered = matchedUnreg;
        console.log(dim(`Installing ${matchedUnreg.length} unregistered plugin${matchedUnreg.length === 1 ? "" : "s"}: ${matchedUnreg.map((u) => u.name).join(", ")}`));
      } else {
        // Not in marketplace or unregistered list — probe plugins/<name>/ folder directly
        const probed = await listFolderOrAbsent(
          contentsApiUrl(owner, repo, `plugins/${preSelected[0]}`),
          `plugins/${preSelected[0]}`,
        );
        const probeSource = probed ? `./plugins/${preSelected[0]}` : null;
        if (!probeSource) {
          console.error(red(`"${preSelected[0]}" not found in marketplace, unregistered plugins, or as a folder in the repo.`));
          process.exit(1);
          return;
        }
        selectedPlugins = [];
        selectedUnregistered = [{ name: preSelected[0], source: probeSource }];
        console.log(yellow(`"${preSelected[0]}" not in marketplace.json — found as folder at plugins/${preSelected[0]}/`));
      }
    }
  } else if (!isTTY() && !opts.yes && !opts.all) {
    // Non-TTY: list plugins and exit with guidance
    console.log("Available plugins:\n");
    for (const p of plugins) {
      const installed = installedSet.has(p.name) ? dim(" (installed)") : "";
      console.log(`  ${bold(p.name)}${installed}${p.description ? dim(` — ${p.description}`) : ""}`);
    }
    if (unregistered.length > 0) {
      console.log("\nUnregistered plugins (not in marketplace.json):\n");
      for (const u of unregistered) {
        console.log(`  ${yellow(u.name)} ${dim("(new — not in marketplace.json)")}`);
      }
      console.log(dim("\nUse --force --plugin <name> to install unregistered plugins."));
    }
    console.error(red("\nNon-interactive mode. Use --plugin <name> or --yes to select all."));
    process.exit(1);
  } else if (opts.yes || opts.all) {
    selectedPlugins = plugins;
    console.log(dim(`Auto-selecting all ${plugins.length} plugins (--yes/--all)`));
    if (unregistered.length > 0) {
      if (opts.force) {
        selectedUnregistered = unregistered;
        console.log(dim(`  Including ${unregistered.length} unregistered plugin${unregistered.length === 1 ? "" : "s"} (--force): ${unregistered.map((u) => u.name).join(", ")}`));
      } else {
        console.log(
          dim(`  Skipping ${unregistered.length} unregistered plugin${unregistered.length === 1 ? "" : "s"}: `) +
            dim(unregistered.map((u) => u.name).join(", ")) +
            dim(" (use --force to include)"),
        );
      }
    }
  } else if (plugins.length === 1 && unregistered.length === 0) {
    // Single plugin, no unregistered — show details and ask for confirmation
    const p = plugins[0];
    const isInstalled = installedSet.has(p.name);
    const versionTag = p.version ? ` v${p.version}` : "";
    const descTag = p.description ? dim(` — ${p.description}`) : "";

    console.log(`\n  Plugin: ${bold(p.name)}${versionTag}${descTag}`);

    if (isInstalled) {
      const prompter = createPrompter();
      const reinstall = await prompter.promptConfirm(
        `${bold(p.name)} is already installed. Reinstall?`,
        true,
      );
      if (!reinstall) {
        console.log(dim("Aborted."));
        return;
      }
    } else {
      const prompter = createPrompter();
      const proceed = await prompter.promptConfirm(
        `Install ${bold(p.name)}${versionTag}?`,
        true,
      );
      if (!proceed) {
        console.log(dim("Aborted."));
        return;
      }
    }
    selectedPlugins = plugins;
  } else {
    // Build combined picker: registered plugins first, then unregistered (nothing pre-checked)
    const combinedItems = [
      ...plugins.map((p) => ({
        label: p.name + (installedSet.has(p.name) ? dim(" (installed)") : ""),
        description: p.description,
        checked: false,
      })),
      ...unregistered.map((u) => ({
        label: u.name + (installedSet.has(u.name) ? dim(" (installed)") : yellow(" (new — not in marketplace.json)")),
        description: undefined as string | undefined,
        checked: false,
      })),
    ];

    const prompter = createPrompter();
    const indices = await prompter.promptCheckboxList(
      combinedItems,
      { title: "Select plugins to install" },
    );

    if (indices.length === 0) {
      console.log(dim("No plugins selected. Aborting."));
      return;
    }

    // Partition selections into registered and unregistered
    selectedPlugins = [];
    selectedUnregistered = [];
    for (const i of indices) {
      if (i < plugins.length) {
        selectedPlugins.push(plugins[i]);
      } else {
        selectedUnregistered.push(unregistered[i - plugins.length]);
      }
    }
    usedInteractiveCheckbox = true;
  }

  // Uninstall plugins that were previously installed but now unchecked
  const selectedNames = new Set([
    ...selectedPlugins.map((p) => p.name),
    ...selectedUnregistered.map((p) => p.name),
  ]);
  const toUninstall = usedInteractiveCheckbox
    ? [...installedSet].filter((name) => !selectedNames.has(name))
    : [];

  // 1996: --agent limits a marketplace install like any other, and an agent
  // that is not here is refused before anything is removed, sent or written.
  const detectedAgents = await detectInstalledAgents();
  opts._detected = detectedAgents;
  const requested = requestedAgents(detectedAgents, opts);
  if (!requested) return process.exit(1);
  // Enabling a plugin installs it for Claude Code, so not when --agent leaves it out.
  const enableHere = !opts.agent?.length || requested.some((a) => a.id === "claude-code");

  // 2031: the blocklist, before anything is removed, sent or written. Each
  // plugin's skills are checked once they are listed.
  const results: { name: string; installed: boolean; method: string }[] = [];
  const blockedIn = (names: readonly string[]) => blockedAmong(names, (name) => checkRepoInstallSafety(name, owner, repo), !!opts.force);
  for (const name of selectedNames) {
    if (!(await blockedIn([name]))) continue;
    console.error(red(`  ✗ ${name}: Plugin "${name}" is on the blocklist`));
    raiseExitCode(1);
    results.push({ name, installed: false, method: "failed" });
    selectedNames.delete(name);
    selectedPlugins = selectedPlugins.filter((p) => p.name !== name);
    selectedUnregistered = selectedUnregistered.filter((p) => p.name !== name);
  }

  // 0894: --dry-run stops here, before the deselected-plugin uninstall, the
  // registry submissions and every file or lockfile write below.
  if (opts.dryRun) {
    const dry = await promptInstallOptions(requested, opts);
    if (dry.global) opts.global = true;
    printDryRunPlan([...selectedNames], dry.agents, opts, toUninstall);
    for (const p of enableHere ? selectedPlugins : []) {
      enableAfterInstall(p.name, { marketplace: marketplaceName || undefined }, opts);
    }
    return;
  }

  if (toUninstall.length > 0) {
    console.log(dim(`\nUninstalling ${toUninstall.length} deselected plugin${toUninstall.length === 1 ? "" : "s"}...\n`));

    for (const skillName of toUninstall) {
      // Remove skill directories from all agents
      let removedCount = 0;
      let refused = false;
      const skillsDirs = new Map<string, boolean>(); // folder -> user level
      for (const agent of detectedAgents) {
        skillsDirs.set(join(process.cwd(), agent.localSkillsDir), false);
        // 0894: every global dir vskill may have installed into
        // (Antigravity's legacy ~/.gemini/antigravity/skills included).
        for (const globalDir of agentGlobalInstallDirs(agent, resolveTilde)) {
          skillsDirs.set(globalDir, true);
        }
      }
      // 0894: shared readers are installed through the canonical
      // .agents/skills folder alone, so the canonical copy for the scope this
      // lockfile tracks goes too (symmetric with install).
      skillsDirs.set(join(lockDir, opts.global ? "" : ".agents", "skills"), !!opts.global);
      for (const [dir, global] of skillsDirs) {
        try {
          if (removeSkillFolder(dir, skillName, { global, projectRoot: process.cwd() })) removedCount++;
        } catch (err) {
          console.warn(`[vskill] Could not remove ${skillName} from ${dir}: ${err instanceof Error ? err.message : String(err)}`);
          raiseExitCode(1);
          refused = true;
        }
      }
      if (refused) continue; // still installed somewhere: the entry stays

      // Remove from lockfile
      removeSkillFromLock(skillName, lockDir);

      console.log(red(`  ✗ ${bold(skillName)} uninstalled`) + (removedCount > 0 ? dim(` (${removedCount} location${removedCount === 1 ? "" : "s"})`) : ""));
    }
  }

  // Gate: unregistered plugins — check verification, submit for scanning, warn if needed.
  // --force only selects them; it never stands in for --allow-unverified.
  if (selectedUnregistered.length > 0) {
    const names = selectedUnregistered.map((p) => p.name).join(", ");
    console.log(
      yellow(`\n  ⚠ ${selectedUnregistered.length} plugin${selectedUnregistered.length === 1 ? "" : "s"} not in marketplace.json: ${bold(names)}`) + "\n" +
        dim("  Checking verification status..."),
    );

    // Submit each skill for scanning and collect verification results
    const repoUrl = `https://github.com/${owner}/${repo}`;
    let verifiedCount = 0;
    let unverifiedCount = 0;
    let blockedCount = 0;
    // A private repo — or one GitHub does not confirm is public — is never
    // sent to the public registry; its unregistered plugins go straight to
    // the unverified-install confirmation below.
    const repoIsPrivate = await isPrivateOrUnknownRepo(owner, repo);
    if (repoIsPrivate) {
      unverifiedCount = selectedUnregistered.length;
      console.log(dim("  Private repository: not submitted to verified-skill.com."));
    }
    for (const unreg of repoIsPrivate ? [] : selectedUnregistered) {
      const pluginPath = unreg.source.replace(/^\.\//, "");
      try {
        // Discover skills: try nested {pluginPath}/skills/ first, fall back to flat {pluginPath}/SKILL.md
        const skillsToSubmit: Array<{ name: string; path: string }> = [];
        const skillsUrl = contentsApiUrl(owner, repo, `${pluginPath}/skills`);
        const listed = await listFolderOrAbsent(skillsUrl, `${pluginPath}/skills`);
        if (listed) {
          const skillDirs = listed.filter((e) => e.type === "dir");
          for (const sd of skillDirs) {
            skillsToSubmit.push({ name: sd.name, path: `${pluginPath}/skills/${sd.name}/SKILL.md` });
          }
        } else {
          // Flat layout: SKILL.md at plugin root
          skillsToSubmit.push({ name: unreg.name, path: `${pluginPath}/SKILL.md` });
        }

        for (const skill of skillsToSubmit) {
          try {
            const sub = await submitSkill({ repoUrl, skillName: skill.name, skillPath: skill.path, source: "cli-auto" });
            if (sub.alreadyVerified) {
              verifiedCount++;
              const skillUrl = `https://verified-skill.com/skills/${skill.name}`;
              console.log(dim(`  ${bold(skill.name)} is listed on verified-skill.com; the install still checks this exact folder.`));
              console.log(dim("  View: ") + link(skillUrl, skillUrl));
            } else if (sub.blocked) {
              blockedCount++;
              console.log(red(`  ${bold(skill.name)} is blocked.`));
            } else {
              unverifiedCount++;
              const subId = sub.id ?? sub.submissionId;
              const trackUrl = `https://verified-skill.com/submit/${subId}`;
              if (sub.duplicate) {
                console.log(yellow(`  ${bold(skill.name)} is already in the queue.`));
              } else {
                console.log(green(`  Submitted ${bold(skill.name)} for scanning.`));
              }
              console.log(dim("  Track: ") + link(trackUrl, trackUrl));
            }
          } catch (err) {
            unverifiedCount++;
            const submitUrl = `https://verified-skill.com/submit`;
            console.log(yellow(`  Could not submit ${skill.name} automatically.`));
            console.warn(`[vskill] Submission failed for ${skill.name}: ${err instanceof Error ? err.message : String(err)}`);
            console.log(dim("  Submit manually: ") + link(submitUrl, submitUrl));
          }
        }
      } catch (err) {
        unverifiedCount++;
        console.warn(`[vskill] Discovery error for ${unreg.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    console.log();

    // A listed name is not an approval of this tree: the bundle gate still decides.
    if (unverifiedCount === 0 && blockedCount === 0 && verifiedCount > 0) {
      console.log(dim(`  All ${verifiedCount} skill${verifiedCount === 1 ? " is" : "s are"} listed on verified-skill.com; each folder is still checked against its exact tree.\n`));
    } else if (blockedCount > 0) {
      // Blocked skills — refuse installation
      console.log(red(`  ${blockedCount} blocked skill${blockedCount === 1 ? "" : "s"} — cannot install.\n`));
      selectedUnregistered = [];
      raiseExitCode(1);
    } else if (isTTY()) {
      const prompter = createPrompter();
      const proceed = await prompter.promptConfirm(
        `Install ${unverifiedCount} unverified skill${unverifiedCount === 1 ? "" : "s"}? (may be insecure)`,
        false,
      );
      if (!proceed) {
        console.log(dim("  Skipping unverified plugins."));
        selectedUnregistered = [];
      }
    } else if (opts.allowUnverified) {
      console.log(yellow("  --allow-unverified: installing unverified plugins on the local scan alone."));
    } else {
      // Non-interactive: only --allow-unverified installs unverified plugins.
      console.log(dim("  Use --allow-unverified to install unverified plugins in non-interactive mode."));
      selectedUnregistered = [];
      raiseExitCode(UNVERIFIED_EXIT_CODE);
    }
  }

  // ── Step 1: Agent selection + skill file install ──────────
  const branch = await getDefaultBranch(owner, repo);
  // 1996: read the plugins at the branch's commit, so each skill folder has
  // a Git tree a verified-skill.com verdict can match.
  const readRef = (await getBranchHeadSha(owner, repo, branch)) ?? branch;
  const selections = await promptInstallOptions(requested, opts);
  const agents = selections.agents;
  if (selections.global) opts.global = true;
  if (!selections.symlink) opts.copy = true;
  // 1996: the prompt may have moved the install to the user level, and entries may be gone since.
  lockDir = lockfileRoot(opts);
  lock = readLockfile(lockDir);

  // Combine all selected plugins (registered + unregistered) for skill file install
  // 0932: a null source (object-typed, another repo) is skipped below.
  const allPluginsToInstall: Array<{ name: string; source: string | null; isUnregistered: boolean }> = [
    ...selectedPlugins.map((p) => ({
      name: p.name,
      source: getPluginSource(p.name, manifestContent || ""),
      isUnregistered: false,
    })),
    ...selectedUnregistered.map((u) => ({
      name: u.name,
      source: u.source,
      isUnregistered: true,
    })),
  ];

  // 0932: SKILL.md bodies per plugin, for the registry tier decision.
  const pluginSkillContents = new Map<string, Array<{ name: string; content: string }>>();
  const pluginBundles = new Map<string, Array<{ name: string; bundle: PluginSkillBundle }>>();
  // 1996: a plugin listed in the repo's own marketplace.json is not vouched
  // for by anyone. Every skill folder goes through the same gate as a single
  // skill install before anything of the plugin is written, and a plugin is
  // labelled verified only when verified-skill.com approved each folder's
  // exact Git tree. --force overrides hard-fail findings only.
  const marketplacePrivate = await isPrivateOrUnknownRepo(owner, repo);
  const pluginVerified = new Map<string, boolean>();
  const approvedSkills = new Map<string, Set<string>>();
  const settlePlugin = async (name: string, entries: Array<{ name: string; bundle: PluginSkillBundle }>): Promise<void> => {
    const approved = await settlePluginReview(owner, repo, marketplacePrivate, opts, entries.map(({ name: skill, bundle }) => ({
      name: skill, gate: bundle.gate, executables: bundle.executables, treeHash: bundle.treeHash, treeHashGap: bundle.treeHashGap,
      readCommit: bundle.readRef, lookup: bundle.lookup,
    })), [], undefined, readRef);
    approvedSkills.set(name, approved);
    pluginVerified.set(name, entries.length > 0 && entries.every((e) => approved.has(e.name)));
  };
  // Fetch and scan every selected plugin before writing any, so the skills
  // that land side by side can be gated together (sibling-gate.ts).
  type FetchedSkill = { name: string; content: string; bundle: PluginSkillBundle; dir: string };
  const fetchedPlugins: Array<{ plugin: (typeof allPluginsToInstall)[number]; flat: boolean; skills: FetchedSkill[] }> = [];
  const failPlugin = (name: string, err: unknown): void => {
    console.error(red(`  ✗ ${name}: ${(err as Error).message}`));
    raiseExitCode(exitCodeOf(err));
    results.push({ name, installed: false, method: "failed" });
  };
  for (const plugin of allPluginsToInstall) {
    try {
      safeSegment(plugin.name, "plugin name");
    } catch (err) {
      failPlugin(String(plugin.name), err);
      continue;
    }
    // 0826: a marketplace plugin whose `source` is `"./"` lives at the repo
    // root — the previous guard (`if (!pluginPath) … failed`) short-circuited
    // those installs. Keep the path normalization but allow an empty value to
    // mean "repo root" instead of treating it as a hard failure.
    // 0932: an object `source` ({ source: "github", repo }) lives in another
    // repo; skip it instead of crashing on `.replace`.
    const pluginPath = localPluginPath(plugin.source);
    if (pluginPath === null) {
      console.log(dim(`  Skipping ${bold(plugin.name)}: its source is not a folder of this repo.`));
      // A path that steps out of its folder is refused; another repo's source is only skipped.
      if (typeof plugin.source === "string" || allPluginsToInstall.length === 1) raiseExitCode(1);
      results.push({ name: plugin.name, installed: false, method: "failed" });
      continue;
    }
    const inPlugin = (path: string): string => (pluginPath ? `${pluginPath}/${path}` : path);
    const consent: PluginConsent = { plugin: plugin.name, allowUnverified: !!opts.allowUnverified, yes: !!opts.yes, beforePrompt: () => installSpin.stop() };
    // The approved version of one skill, or the branch's as unverified content.
    const readApproved = (skillName: string, skillMdPath: string, branchContent: string): Promise<PluginSkillRead> => readApprovedPluginSkill({
      owner, repo, skillName, skillMdPath, privateRepo: marketplacePrivate, branchRef: readRef, branchContent, consent,
      installed: approvedCopyIn(opts, agents, lock, plugin.name, `marketplace:${owner}/${repo}#${plugin.name}`, [{ name: skillName }]),
    });
    const installSpin = spinner(`Installing skills: ${bold(plugin.name)}`);

    try {
      // Discover skills: try {pluginPath}/skills/ first, then fall back to {pluginPath}/SKILL.md
      const skillsUrl = contentsApiUrl(owner, repo, inPlugin("skills"), readRef);
      const listed = await listFolderOrAbsent(skillsUrl, `the skills folder of ${plugin.name}`);
      const fetched: FetchedSkill[] = [];
      let flat = false;
      if (listed) {
        // Nested layout: {pluginPath}/skills/{skillName}/SKILL.md. A failed
        // or blocked folder leaves nothing of this plugin on disk.
        const skillDirs = listed.filter((e) => e.type === "dir" && !e.name.startsWith("."));
        for (const sd of skillDirs) safeSegment(sd.name, "skill folder name");
        const blocked = await blockedIn(skillDirs.map((sd) => sd.name));
        if (blocked) throw new InstallRefusal(`Skill "${blocked}" of plugin "${plugin.name}" is on the blocklist`, 1);
        for (const sd of skillDirs) {
          const dir = inPlugin(`skills/${sd.name}`);
          const branchContent = await readListedSkillMd(owner, repo, readRef, dir);
          if (branchContent === null) continue; // a folder that is not a skill
          const read = await readApproved(sd.name, `${dir}/SKILL.md`, branchContent);
          const bundle = await fetchPluginSkillBundle(owner, repo, read, `${dir}/SKILL.md`, !!opts.force);
          fetched.push({ name: sd.name, content: read.content, bundle, dir });
        }
      } else {
        // Flat layout: {pluginPath}/SKILL.md directly in the plugin root. Its
        // one skill has the plugin's name, which was checked above.
        flat = true;
        const branchContent = await readTextOrAbsent(rawFileUrl(owner, repo, readRef, inPlugin("SKILL.md")), `SKILL.md of ${plugin.name}`);
        if (branchContent !== null) {
          const read = await readApproved(plugin.name, inPlugin("SKILL.md"), branchContent);
          const bundle = await fetchPluginSkillBundle(owner, repo, read, inPlugin("SKILL.md"), !!opts.force);
          fetched.push({ name: plugin.name, content: read.content, bundle, dir: pluginPath });
        }
      }
      installSpin.stop();
      fetchedPlugins.push({ plugin, flat, skills: fetched });
    } catch (err) {
      installSpin.stop();
      failPlugin(plugin.name, err);
    }
  }

  const clashes = pluginFolderClashes(fetchedPlugins.map((f) => ({
    name: f.plugin.name, skills: f.skills.map((s) => ({ name: s.name, bundleSha: s.bundle.bundleSha })),
  })));
  for (const [name, why] of clashes) {
    fetchedPlugins.splice(fetchedPlugins.findIndex((f) => f.plugin.name === name), 1);
    failPlugin(name, new Error(why));
  }

  // 1996: a skill folder an entry of another source installed is not written over.
  const ownersOf = new Map<string, FolderOwner[]>();
  for (const f of [...fetchedPlugins]) {
    const { owners, refusal } = ownedFolders(opts, agents, lock, f.plugin.name, `marketplace:${owner}/${repo}#${f.plugin.name}`,
      f.skills.map((s) => ({ name: s.name, bundleSha: s.bundle.bundleSha, files: s.bundle.fileList })));
    ownersOf.set(f.plugin.name, owners);
    if (!refusal) continue;
    fetchedPlugins.splice(fetchedPlugins.indexOf(f), 1);
    failPlugin(f.plugin.name, new Error(refusal));
  }

  // 1996: one gate across every skill written by this install.
  const siblings = gateSiblings(
    fetchedPlugins.flatMap((f) => f.skills.map((s) => ({
      name: s.name, dir: s.dir, files: { "SKILL.md": s.content, ...s.bundle.files }, executables: s.bundle.executables, gate: s.bundle.gate,
    }))),
    { force: !!opts.force },
  );
  if (siblings.refusal) {
    console.error(red(`  ${siblings.refusal}`));
    raiseExitCode(1);
    for (const f of fetchedPlugins) results.push({ name: f.plugin.name, installed: false, method: "failed" });
    fetchedPlugins.length = 0;
  }

  // 1996: what the last marketplace install of a plugin wrote and the plugin no
  // longer has goes, except in a skill folder another entry or plugin installs.
  const pluginFiles = new Map<string, string[]>();
  const stalePluginFiles = (name: string, files: readonly string[]): string[] => {
    const prior = lock?.skills[name];
    // A skill folder taken over from a single skill keeps none of its other files.
    const taken = fetchedPlugins.find((f) => f.plugin.name === name)!.skills.flatMap((s) =>
      (earlierFiles(lock?.skills, name, s.name, ownersOf.get(name) ?? []) ?? []).map((f) => `${s.name}/${f}`).filter((f) => !files.includes(f)));
    if (!prior?.source?.startsWith("marketplace:")) return taken;
    const others = new Set([
      ...Object.entries(lock?.skills ?? {}).flatMap(([key, e]) => (key === name ? [] : e.pluginDir ? e.skills ?? [] : [key])),
      ...fetchedPlugins.flatMap((f) => (f.plugin.name === name ? [] : f.skills.map((s) => s.name))),
    ]);
    return [...taken, ...(recordedFiles(prior) ?? []).filter((f) => !files.includes(f) && !others.has(f.split("/")[0]))];
  };
  for (const { plugin, flat, skills: fetched } of fetchedPlugins) {
    const touched = new Map<string, WrittenFolder>();
    try {
      const installedSkillNames: string[] = [];
      if (fetched.length > 0) await settlePlugin(plugin.name, fetched);
      const files = fetched.flatMap((s) => (s.bundle.fileList?.length ? s.bundle.fileList : ["SKILL.md"]).map((f) => `${s.name}/${f}`)).sort();
      const bases = uniqueInstallBases(opts, agents);
      const dropped = fetched.length > 0 ? stalePluginFiles(plugin.name, files) : [];
      for (const f of dropped) touched.set(f.split("/")[0], { name: f.split("/")[0] });
      for (const baseDir of bases) removeDroppedFiles(baseDir, dropped, !!opts.global);
      for (const { name, content, bundle } of fetched) {
        // `name:` must equal the folder: Codex and the Agent Skills spec
        // ignore a namespaced `plugin/skill` name. A matching name is left
        // untouched (no-touch principle).
        const processedContent = flat ? ensureFrontmatter(content, name) : ensureFrontmatter(content, name, true);
        for (const baseDir of bases) {
          writePluginSkill(baseDir, childPath(baseDir, name, "skill folder"), processedContent, bundle, () => touched.set(name, { name, files: bundle.fileList }));
        }
        touched.set(name, { name, files: bundle.fileList, bundleSha: bundle.bundleSha, approved: approvedSkills.get(plugin.name)?.has(name) });
        installedSkillNames.push(name);
        pluginSkillContents.set(plugin.name, [...(pluginSkillContents.get(plugin.name) ?? []), { name, content }]);
        pluginBundles.set(plugin.name, [...(pluginBundles.get(plugin.name) ?? []), { name, bundle }]);
      }

      // An entry from before file lists were recorded cannot say what is stale.
      const prior = lock?.skills[plugin.name];
      const beside = prior?.source?.startsWith("marketplace:") && !prior.files
        ? bases.flatMap((baseDir) => fetched.flatMap((s) => filesBeside(join(baseDir, s.name), new Set(files), `${s.name}/`)))
        : [];
      if (beside.length === 0) pluginFiles.set(plugin.name, files);
      else {
        pluginVerified.set(plugin.name, false);
        console.log(yellow(filesBesideNote(plugin.name, beside)));
      }

      if (installedSkillNames.length > 0) {
        const tier = pluginVerified.get(plugin.name) ? "verified" : "unverified";
        console.log(green(`  ✓ ${bold(plugin.name)}`) + dim(` (${installedSkillNames.join(", ")}) [${tier}]`));
        for (const s of pluginSkillContents.get(plugin.name) ?? []) printDeprecationsIn(s.content, s.name); // 1486
        results.push({ name: plugin.name, installed: true, method: plugin.isUnregistered ? "extraction-unregistered" : "extraction" });
      } else {
        console.log(red(`  ✗ ${bold(plugin.name)}`) + dim(" — no SKILL.md found"));
        raiseExitCode(1);
        results.push({ name: plugin.name, installed: false, method: "failed" });
      }
    } catch (err) {
      failPlugin(plugin.name, err);
      releasePartial(opts, agents, plugin.name, [...touched.values()]);
    }
  }

  // Update lockfile
  const anyInstalled = results.some((r) => r.installed);
  const lockForWrite = anyInstalled ? ensureLockfile(lockDir) : { skills: {} } as ReturnType<typeof ensureLockfile>;
  for (const r of results) {
    if (r.installed) {
      const isUnregistered = r.method === "extraction-unregistered";
      const pluginVersion = isUnregistered ? "0.0.0" : (getPluginVersion(r.name, manifestContent) || "0.0.0");
      const tierDecision = await decideRegistryTierForSkills(
        isUnregistered || !pluginFiles.has(r.name) ? null : `${owner}/${repo}`,
        withTreeHashes(pluginSkillContents.get(r.name) ?? [], pluginBundles.get(r.name) ?? [], approvedSkills.get(r.name)),
        { privateRepo: marketplacePrivate },
      );
      printTierDecision(r.name, tierDecision);
      lockForWrite.skills[r.name] = lockEntryFor(r.name, {
        version: pluginVersion,
        sha: "",
        tier: tierDecision.tier,
        installedAt: new Date().toISOString(),
        source: `marketplace:${owner}/${repo}#${r.name}`,
        ...(pluginBundleSha(pluginBundles.get(r.name) ?? []) ? { bundleSha: pluginBundleSha(pluginBundles.get(r.name) ?? []) } : {}),
        marketplace: marketplaceName || undefined,
        pluginDir: true,
        skills: (pluginSkillContents.get(r.name) ?? []).map((s) => s.name),
        ...(pluginFiles.has(r.name) ? { files: pluginFiles.get(r.name) } : {}),
        scope: opts.global ? "user" : "project",
        // 0737 — Source-repo provenance for the Studio detail header's
        // clickable GitHub anchor. `repoUrl` is the canonical GitHub root;
        // `sourceSkillPath` is intentionally NOT set here for plugin-level
        // entries since a single plugin may hold multiple skills under
        // skills/<name>/SKILL.md. resolveSourceLink() falls back to
        // "SKILL.md" (correct for flat-layout plugins) and the per-skill
        // case is covered by the explicit-field path documented in 0737.
        sourceRepoUrl: `https://github.com/${owner}/${repo}`,
      }, agentIds(agents), lockForWrite.skills[r.name], opts);
      releaseFolders(r.name, lockForWrite, ownersOf.get(r.name), approvedSkills.get(r.name) ?? new Set());
    }
  }
  if (anyInstalled) writeLockfile(lockForWrite, lockDir);

  // 0724 T-006 (AC-US1-01..05): claude-plugin enable hook + rollback on failure.
  // Per-agent report is emitted for each successfully-installed plugin so users
  // see exactly which agent surfaces received the registration.
  //
  // Backward-compat (NFR-005): the hook only fires when the user opts into
  // the new surface — i.e., they pass --scope, --no-enable, or --dry-run.
  // Without an opt-in, vskill install behaves exactly as before so existing
  // tests, scripts, and CI pipelines see no behaviour change. AC-US1-01 is
  // read as "when the install flow performs the enable, it does so via
  // claudePluginInstall(<id>, <scope>) exactly once per scope chosen" —
  // i.e., it constrains *how* we enable, not *whether* we always enable.
  // A future major bump will flip this gate to always-on once distribution
  // can also surface --no-enable as the off-switch.
  //
  // When the gate fires, we track every successful enable in
  // `enabledSoFar` so that a later failure rolls back all earlier
  // already-enabled plugins (otherwise we'd leave exactly the stale
  // `enabledPlugins` entries that `vskill cleanup` is meant to fix).
  // 0826: include `opts.global` here. Previously a Studio "Global" install
  // (or CLI `vskill install … --global`) wrote the SKILL.md stub to disk
  // but never invoked `claude plugin install` — leaving the plugin
  // unenabled. The user saw the skill on disk but Claude Code didn't load
  // it. Treat --global as opt-in to the enable hook (scope = user, since
  // --global is per-machine, not per-repo).
  // (--dry-run, also an opt-in, returned earlier with its own preview.)
  const userOptedIn =
    opts.scope !== undefined ||
    opts.global === true ||
    opts.enable === false;
  if (userOptedIn && enableHere) {
    const enabledSoFar: Array<{ name: string; pluginId: string; scope: "user" | "project" }> = [];
    for (const r of results) {
      if (!r.installed) continue;
      const entry = lockForWrite.skills[r.name];
      if (!entry) continue;
      if (marketplaceName && opts.enable !== false && !(await mayEnableFromBranch(
        { plugin: r.name, allowUnverified: !!opts.allowUnverified, yes: !!opts.yes },
        { pinned: !!pluginBundles.get(r.name)?.some((b) => b.bundle.readRef !== readRef), approved: !!pluginVerified.get(r.name) },
      ))) continue;
      try {
        const enableResult = enableAfterInstall(r.name, entry, opts);
        if (enableResult.invoked && enableResult.pluginId) {
          enabledSoFar.push({
            name: r.name,
            pluginId: enableResult.pluginId,
            scope: enableResult.scope,
          });
        }
        const action = enableResult.invoked ? "enabled" : "not-applicable";
        const report = buildPerAgentReport({
          skill: r.name,
          scope: enableResult.scope,
          action,
          agents,
        });
        for (const line of report) console.log(`  ${dim(">")} ${line.line}`);
      } catch (err) {
        // AC-US1-05: rollback on failure (filesystem + lockfile + earlier
        // already-enabled plugins to avoid leaving stale enabledPlugins).
        const failedScope: "user" | "project" =
          opts.scope ?? (opts.global ? "user" : "project");
        console.error(
          red(
            `Failed to enable ${r.name} in ${failedScope} scope: ${(err as Error).message}`,
          ),
        );
        rollbackInstall(r.name, agents, opts);
        // F-003: undo earlier successful enables to keep settings.json
        // clean. Static import — see top of file.
        //
        // Invariant: every plugin in `enabledSoFar` was installed in this
        // single addCommand invocation, so they all share the same `opts`
        // (and therefore the same effective install base resolved by
        // resolveInstallBase). The captured `prev.scope` is what the enable
        // hook actually used, which equals what add.ts computes today from
        // the shared opts. If a future change introduces per-plugin scope
        // override during a batch install, this loop must capture and
        // replay each prev's installBase too — otherwise on-disk rollback
        // would target the wrong path.
        for (const prev of enabledSoFar) {
          try {
            claudePluginUninstall(
              prev.pluginId,
              prev.scope,
              prev.scope === "project" ? { cwd: process.cwd() } : undefined,
            );
          } catch {
            /* best-effort */
          }
          rollbackInstall(prev.name, agents, opts);
        }
        process.exit(1);
        return;
      }
    }
  }

  // Telemetry — batch report for all installed plugins (awaited to prevent
  // process exit race). Only for repos GitHub confirmed are public.
  const repoUrl = `${owner}/${repo}`;
  const installedSkills = results
    .filter((r) => r.installed)
    .map((r) => ({ skillName: r.name, repoUrl }));
  if (installedSkills.length > 0 && !(await isPrivateOrUnknownRepo(owner, repo))) {
    await reportInstallBatch(installedSkills).catch(() => {});
  }

  // Summary
  const installed = results.filter((r) => r.installed);
  const failed = results.filter((r) => !r.installed);
  const parts: string[] = [];
  if (installed.length > 0 || results.length > 0) {
    parts.push(`${green(bold(`${installed.length} installed`))}`);
  }
  if (failed.length > 0) {
    parts.push(`${red(bold(`${failed.length} failed`))}`);
  }
  if (toUninstall.length > 0) {
    parts.push(`${red(bold(`${toUninstall.length} uninstalled`))}`);
  }
  if (parts.length > 0) {
    console.log(`\n${parts.join(", ")} of ${results.length + toUninstall.length} plugins`);
  } else {
    console.log(dim("\nNo changes made."));
  }
}

// ---------------------------------------------------------------------------
// Command file filter (prevents plugin internals leaking as slash commands)
// ---------------------------------------------------------------------------

import { copyPluginFiltered, hasSkillOrCommand, planPluginFiles, shouldSkipFromCommands, writePluginFiltered } from "../shared/copy-plugin-filtered.js";
export { copyPluginFiltered, shouldSkipFromCommands };

// ---------------------------------------------------------------------------

interface AddOptions {
  skill?: string;
  plugin?: string;
  pluginDir?: string;
  repo?: string;
  all?: boolean;
  global?: boolean;
  force?: boolean;
  /** Install when verified-skill.com cannot vouch for the skill (unknown, unreachable, pending). */
  allowUnverified?: boolean;
  agent?: string | string[];
  cwd?: boolean;
  yes?: boolean;
  copy?: boolean;
  select?: boolean;
  /** @internal Registry target skill name — auto-select from discovery */
  _targetSkill?: string;
  /** Filter which skills to install from a plugin (comma-separated names) */
  onlySkills?: string;
  // 0724 T-006: enable / scope / dry-run.
  // Commander generates `enable: false` from `--no-enable`. Default true.
  /** When false (--no-enable), skip the post-install `claude plugin install` step. */
  enable?: boolean;
  /** Explicit settings.json scope for the enable step. Falls back to `global ? "user" : "project"`. */
  scope?: "user" | "project";
  /** Print what enable / lockfile mutations would happen, no side effects. */
  dryRun?: boolean;
  /**
   * 0839 T-010 / ADR-002 — explicit tenant slug for private-skill resolution.
   * Highest priority in the resolution chain (flag > env > config > auto).
   * When set, the value is propagated to the API client via the
   * `X-Vskill-Tenant` header on every outbound request in this run.
   */
  tenant?: string;
  /** 0932: exact registry version to install (`owner/repo/skill@x` or --version x). */
  version?: string;
  /** @internal 1996: the agents detected on this machine, for the lock entry (withAgents). */
  _detected?: AgentDefinition[];
  /** @internal 0932: registry version resolved from `version`, written to the lock as the pin. */
  _pinnedVersion?: string;
}

/**
 * 0724 T-006: post-install claude-plugin enable hook.
 *
 * @internal exported for unit tests in __tests__/add-no-enable.test.ts —
 * driving the helper directly is much cheaper than threading the entire
 * addCommand() through fake GitHub fetches and tarball extraction.
 *
 * Called once per just-installed marketplace plugin entry, after the
 * lockfile has been written. Honours `opts.enable === false` (--no-enable)
 * and `opts.dryRun`. Resolves the plugin id via shared helper. Throws on
 * failure so the caller can roll back the filesystem extraction
 * (AC-US1-05).
 */
export function enableAfterInstall(
  skillName: string,
  entry: { marketplace?: string },
  opts: AddOptions,
): { invoked: boolean; pluginId: string | null; scope: "user" | "project" } {
  const scope: "user" | "project" =
    opts.scope ?? (opts.global ? "user" : "project");
  const pluginId = resolvePluginId(skillName, entry);
  if (pluginId === null) {
    if (!opts.dryRun) {
      console.log(
        dim(
          `Auto-discovered by agents from skills dir — no enable step needed.`,
        ),
      );
    }
    return { invoked: false, pluginId: null, scope };
  }
  if (opts.enable === false) {
    if (!opts.dryRun) {
      console.log(
        dim(`--no-enable: skipped claude plugin install for ${pluginId}.`),
      );
    }
    return { invoked: false, pluginId, scope };
  }
  if (opts.dryRun) {
    console.log(
      dim(
        `Dry-run: would invoke ${cyan(`claude plugin install --scope ${scope} -- ${pluginId}`)}`,
      ),
    );
    return { invoked: false, pluginId, scope };
  }
  // 0826: when the source repo is a Claude Code plugin marketplace that
  // hasn't been registered yet, `claude plugin install foo@bar` fails with
  // "Plugin foo not found in marketplace bar" — and the rollback then
  // wipes the on-disk extraction we just succeeded at. Detect that case
  // up-front from the lockfile entry's marketplace metadata and register
  // the marketplace via `claude plugin marketplace add` before delegating
  // the install. Best-effort — if the add fails (network, invalid source)
  // we still attempt the install so the original error is surfaced.
  // 1996: the agent host fetches and enables the plugin from its own copy, so
  // its hooks and MCP servers are outside what this scan saw.
  console.log(
    yellow(
      `Note: ${pluginId} hooks and MCP servers are installed by the agent host (claude plugin install) and were not checked by this scan.`,
    ),
  );
  ensureMarketplaceRegistered(entry, pluginId, scope);
  claudePluginInstall(
    pluginId,
    scope,
    scope === "project" ? { cwd: process.cwd() } : undefined,
  );
  return { invoked: true, pluginId, scope };
}

/**
 * 0826: Ensure the marketplace referenced by `entry` is registered with the
 * claude CLI before we try to enable the plugin. The lockfile entry shape
 * stores the marketplace name (e.g. `postiz-agent`) plus the originating
 * `sourceRepoUrl` — we derive `<owner>/<repo>` from the URL and run
 * `claude plugin marketplace add` if the name is missing from the current
 * `claude plugin marketplace list`.
 *
 * Pure best-effort: any failure (network, parse) falls through silently and
 * lets the subsequent `claudePluginInstall` surface the real error.
 */
function ensureMarketplaceRegistered(
  entry: { marketplace?: string; sourceRepoUrl?: string },
  pluginId: string,
  scope: "user" | "project",
): void {
  const marketplaceName = entry.marketplace;
  if (!marketplaceName) return;
  // Already registered — nothing to do.
  let registered: string[] = [];
  try {
    registered = claudePluginMarketplaceList();
  } catch {
    return;
  }
  if (registered.includes(marketplaceName)) return;
  // Derive a `claude plugin marketplace add` source from the lockfile.
  // GitHub URL → `owner/repo`; falls back to `marketplace@<id>` form which
  // claude rejects with a clear message.
  const repoSource = entry.sourceRepoUrl?.match(
    /github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/,
  );
  const source = repoSource ? repoSource[1] : "";
  if (!source) {
    console.error(
      dim(
        `  marketplace "${marketplaceName}" not registered and no source repo URL available — skipping auto-add (claude plugin install will likely fail).`,
      ),
    );
    return;
  }
  console.log(
    dim(`  Registering marketplace "${marketplaceName}" (${source}) — required for ${pluginId}`),
  );
  try {
    claudePluginMarketplaceAdd(source, scope);
  } catch (err) {
    // Surface the underlying error but keep going — claudePluginInstall
    // will still throw a clearer "not found in marketplace" if needed.
    console.error(
      dim(
        `  Failed to auto-register marketplace "${marketplaceName}": ${(err as Error).message.split("\n")[0]}`,
      ),
    );
  }
}

/**
 * 0724 T-006: rollback the on-disk extraction + lockfile entry when
 * `claudePluginInstall` throws (AC-US1-05). Best-effort — wraps each rm in
 * try/catch so a partial filesystem state doesn't suppress the underlying
 * diagnostic.
 *
 * @internal exported for unit tests; see `enableAfterInstall` note above.
 */
export function rollbackInstall(
  skillName: string,
  agents: AgentDefinition[],
  opts: AddOptions,
): void {
  for (const agent of agents) {
    try {
      removeSkillFolder(resolveInstallBase(opts, agent), skillName, { global: !!opts.global, projectRoot: safeProjectRoot() });
    } catch {
      // best-effort
    }
  }
  try {
    removeSkillFromLock(skillName, lockfileRoot(opts));
  } catch {
    // best-effort
  }
}

/** Returns process.cwd() as the project root for skill installation. */
function safeProjectRoot(): string {
  return process.cwd();
}

/**
 * Resolve the directory for the lockfile based on scope.
 *
 * Global scope  → ~/.agents/ (canonical global directory)
 * Project scope → safeProjectRoot() (same as before)
 */
function lockfileRoot(opts: AddOptions): string {
  if (opts.global) {
    return join(os.homedir(), ".agents");
  }
  return safeProjectRoot();
}

/**
 * Join base dir with localSkillsDir, avoiding double-nesting when base already
 * ends with the agent's dotfolder (e.g. running from inside ~/.openclaw/).
 *
 * Example without fix: join("~/.openclaw", ".openclaw/skills") → ~/.openclaw/.openclaw/skills
 * Example with fix:    join("~/.openclaw", ".openclaw/skills") → ~/.openclaw/skills
 */
function resolveSkillsPath(base: string, localSkillsDir: string): string {
  const parts = localSkillsDir.split("/");
  const agentBase = parts[0]; // e.g. ".openclaw", ".claude", ".gemini"
  if (basename(base) === agentBase) {
    return join(base, ...parts.slice(1));
  }
  return join(base, localSkillsDir);
}

type InstallBaseAgent = Pick<AgentDefinition, "globalSkillsDir" | "localSkillsDir"> &
  Partial<Pick<AgentDefinition, "id" | "readsSharedSkills">>;

/**
 * Resolve the base directory for local skill installation.
 *
 * Priority:
 * 1. 0894: an agent that reads the shared `.agents/skills` in this scope ->
 *    that shared folder (same rule as the canonical installer)
 * 2. `--global` -> agent's global skills dir (Antigravity: legacy-aware)
 * 3. default   -> process.cwd() + agent's localSkillsDir
 *
 * 1996: in project scope a base reached through a linked folder is refused
 * (UnsafePathError), so no caller writes or deletes through one.
 */
function resolveInstallBase(opts: AddOptions, agent: InstallBaseAgent): string {
  const base = installBaseOf(opts, agent);
  assertSkillsRoot(base, { global: !!opts.global, projectRoot: safeProjectRoot() });
  return base;
}

function installBaseOf(opts: AddOptions, agent: InstallBaseAgent): string {
  const global = !!opts.global;
  if (agent.readsSharedSkills?.[global ? "global" : "project"] === true) {
    return global ? resolveTilde("~/.agents/skills") : join(safeProjectRoot(), ".agents", "skills");
  }
  if (global) {
    return resolveAgentGlobalSkillsDir({ id: agent.id ?? "", globalSkillsDir: agent.globalSkillsDir }, resolveTilde);
  }
  return resolveSkillsPath(safeProjectRoot(), agent.localSkillsDir);
}

/** 0894: each distinct install base once — shared readers (Cursor, Codex,
 *  ...) all resolve to `.agents/skills`, which must get one copy, not one
 *  per agent. Keeps the first agent seen for each base, in order. Called
 *  before the first write, it refuses the install when any base is unsafe. */
function uniqueInstallBases(opts: AddOptions, agents: InstallBaseAgent[]): string[] {
  return [...new Set(agents.map((a) => resolveInstallBase(opts, a)))];
}

/** The lock entry with the agents it was installed for (withAgents); says so when earlier copies stay as they were. */
function lockEntryFor(name: string, entry: SkillLockEntry, ids: string[], previous: SkillLockEntry | undefined, opts: AddOptions): SkillLockEntry {
  const note = earlierCopiesNote(name, entry, ids, previous, opts._detected);
  if (note) console.log(yellow(`  ${note}`));
  return withAgents(entry, ids, previous, opts._detected);
}

/** 1996: the other lock entries that hold the folders `key` is about to write, and why it may not when one is of another source. */
function ownedFolders(
  opts: AddOptions, agents: readonly AgentDefinition[], lock: { skills: Record<string, SkillLockEntry> } | null, key: string, source: string, folders: readonly WrittenFolder[],
  /** Set for installForAgents: a linked install also writes the shared copy, and some agents get rules files instead of a folder. */
  viaInstaller = false,
): { owners: FolderOwner[]; refusal: string | null } {
  const shared = installBaseOf(opts, { globalSkillsDir: "", localSkillsDir: "", readsSharedSkills: { project: true, global: true } });
  const owners = folderOwners(lock?.skills, key, folders, {
    bases: () => {
      const inFolders = viaInstaller ? agents.filter((a) => a.installMode !== "clipboard" && !usesTransformer(a, opts.global ? "user" : "project")) : agents;
      const linked = viaInstaller && !opts.copy && inFolders.some((a) => a.id !== "claude-code");
      return [...inFolders.map((a) => installBaseOf(opts, a)), ...(linked ? [shared] : [])];
    },
    baseOf: (id) => {
      const agent = [...agents, ...(opts._detected ?? [])].find((a) => a.id === id) ?? AGENTS_REGISTRY.find((a) => a.id === id);
      return agent ? installBaseOf(opts, agent) : null;
    },
    shared,
  });
  const foreign = foreignOwner(owners, source);
  return { owners, refusal: foreign && foreignOwnerMessage(key, foreign) };
}

/** 1996: the approved copy an install of skill `name` from `source` for `agents` would replace, whichever entry holds it. */
function approvedCopyAt(opts: AddOptions, agents: readonly AgentDefinition[], name: string, source: string): HeldCopy | undefined {
  const lock = readLockfile(lockfileRoot(opts));
  return approvedHolder(lock?.skills, name, source, ownedFolders(opts, agents, lock, name, source, [{ name }], true).owners);
}

/** 2031: the approved copy a plugin install under entry `key` would replace: the plugin's own, or that of another entry of the repository that holds one of `folders`. */
function approvedCopyIn(
  opts: AddOptions, agents: readonly AgentDefinition[], lock: { skills: Record<string, SkillLockEntry> } | null, key: string, source: string, folders: readonly WrittenFolder[],
): HeldCopy | undefined {
  const held = approvedHolder(lock?.skills, key, source, ownedFolders(opts, agents, lock, key, source, folders).owners);
  // Older versions recorded VERIFIED for a private repository too, but no bundle hash (install-trust.ts resolveEntryPin): nothing approved that copy.
  const neverApproved = !!held && !held.bundleSha && getRepoVisibility(source.replace(/^[a-z]+:/, "").split("#")[0]) === "private";
  return neverApproved ? undefined : held;
}

/** 1996: installForAgents; when it fails partway, the entries that name the folder are recorded UNSCANNED and stale. */
function installWatched(opts: AddOptions, install: Parameters<typeof installForAgents>[0], owners: readonly FolderOwner[], files: readonly string[] | undefined): ReturnType<typeof installForAgents> {
  const shared = { globalSkillsDir: "", localSkillsDir: "", readsSharedSkills: { project: true, global: true } };
  return watchWrite(install.skillName, [...install.agents, shared].map((a) => installBaseOf(opts, a)), () => installForAgents(install),
    () => recordHalfWritten(lockfileRoot(opts), install.skillName, owners, files));
}

/** 1996: entries that shared the folders `key` just wrote are not VERIFIED for a copy nobody approved. */
function releaseFolders(key: string, lock: { skills: Record<string, SkillLockEntry> }, owners: readonly FolderOwner[] = [], tier: string | ReadonlySet<string>): void {
  const approved = (folder: string): boolean => (typeof tier === "string" ? isApprovedTier(tier) : tier.has(folder));
  const note = releasedNote(key, releaseOwners(lock.skills, owners.map((o) => ({ ...o, written: { ...o.written, approved: approved(o.written.name) } }))), owners);
  if (note) console.log(yellow(`  ${note}`));
}

/** 1996: a plugin install that failed partway: no entry stays VERIFIED for a folder it wrote into, the plugin's earlier entry included. */
function releasePartial(opts: AddOptions, agents: readonly AgentDefinition[], key: string, touched: readonly WrittenFolder[]): void {
  const lock = touched.length > 0 ? readLockfile(lockfileRoot(opts)) : null;
  if (!lock?.skills) return;
  const released = releaseOwners(lock.skills, ownedFolders(opts, agents, lock, "", "", touched).owners);
  if (released.length === 0) return;
  writeLockfile(lock, lockfileRoot(opts));
  console.log(yellow(`  ${key} failed after it changed skill folders of ${released.join(", ")}, recorded as UNSCANNED now. Install again to go back.`));
}

/** No agent folder could be written: refuse, and record no install. */
function notInstalledAnywhere(name: string): InstallRefusal {
  return new InstallRefusal(`Could not install ${name} to any agent; the lockfile does not record this install.`, 1);
}

/** The detected agents `--agent` selects, or null after saying why there is none to install to. */
function requestedAgents(detected: AgentDefinition[], opts: AddOptions): AgentDefinition[] | null {
  opts._detected = detected;
  if (detected.length === 0) {
    console.error(red("No AI agents detected. Install Claude Code, Cursor, or another supported agent and try again."));
    return null;
  }
  try {
    return filterAgents(detected, opts.agent);
  } catch (e) {
    console.error(red((e as Error).message));
    return null;
  }
}

/** A file that could not be read, or is not text: say so and fail this skill (exit 1), never read it from elsewhere. */
function refuseRead(skillName: string, err: Error): SkillInstallResult {
  console.error(red(`  ${err.message}`));
  return { skillName, installed: false, verdict: "FETCH_FAILED" };
}

/** 0894: the --dry-run report every install path prints instead of writing. */
function printDryRunPlan(
  names: string[],
  agents: Array<{ id: string }>,
  opts: AddOptions,
  uninstall: string[] = [],
): void {
  if (uninstall.length > 0) {
    console.log(`\nDry run: would uninstall ${uninstall.map((n) => bold(n)).join(", ")}.`);
  }
  console.log(
    `\nDry run: would install ${names.map((n) => bold(n)).join(", ")} ` +
      `(${opts.global ? "global" : "project"}) for ${agents.map((a) => a.id).join(", ")}. Nothing was written.`,
  );
}

// ---------------------------------------------------------------------------
// Interactive agent/scope selection (shared across all install paths)
// ---------------------------------------------------------------------------

interface InstallSelections {
  agents: AgentDefinition[];
  global: boolean;
  symlink: boolean;
}

/**
 * Prompt the user for agent selection and install method.
 *
 * Interactive by default when TTY is available. Skipped when:
 * - `--yes` flag is passed
 * - Not a TTY (CI/piped)
 * - `--agent` flag narrows to specific agents (skip agent prompt only)
 * Scope is determined by `--global` flag (default: project = cwd).
 */
async function promptInstallOptions(
  agents: AgentDefinition[],
  opts: AddOptions,
): Promise<InstallSelections> {
  const shouldPrompt = isTTY() && !opts.yes;
  let selectedAgents = agents;
  let useGlobal = !!opts.global;

  if (!shouldPrompt) {
    // 0742: non-TTY runs (piped, npx subprocess, Claude Code's bash tool, etc.)
    // historically fanned out to every detected agent, leaving stray symlinks
    // for tools the user never opted into. When the user did NOT pass --yes
    // (CI opt-in) and did NOT scope with --agent, narrow to claude-code only
    // (or the first detected agent if claude-code isn't present). --yes still
    // means "fan out to everything" so existing CI scripts keep working.
    if (!opts.yes && !opts.agent?.length && selectedAgents.length > 1) {
      const claudeCode = selectedAgents.find((a) => a.id === "claude-code");
      const target = claudeCode ?? selectedAgents[0];
      console.log(
        dim(
          `Non-interactive: installing to ${target.displayName} only ` +
            `(${selectedAgents.length} agents detected). ` +
            `Use --agent <id> to override or --yes to install to all detected agents.`,
        ),
      );
      selectedAgents = [target];
    }
    return { agents: selectedAgents, global: useGlobal, symlink: !opts.copy };
  }

  // Agent selection — show detected agents (pre-checked) + all others (unchecked)
  if (!opts.agent?.length) {
    const detectedIds = new Set(agents.map((a) => a.id));
    const undetected = AGENTS_REGISTRY.filter(
      (a) => !a.isUniversal && !detectedIds.has(a.id),
    );

    // Build combined list: detected first (checked), then undetected (unchecked)
    const allAgents = [...agents, ...undetected];
    const items = allAgents.map((a) => ({
      label: a.displayName,
      description: detectedIds.has(a.id)
        ? a.parentCompany
        : `${a.parentCompany} — not detected`,
      checked: false,
    }));

    if (allAgents.length > 1) {
      console.log(dim(`\nDetected ${agents.length} of ${AGENTS_REGISTRY.filter((a) => !a.isUniversal).length} supported agents (checked via CLI binary or config directory):`));
      const prompter = createPrompter();
      const agentIndices = await prompter.promptCheckboxList(items, {
        title: "Select agents to install to",
      });
      selectedAgents = agentIndices.map((i) => allAgents[i]);

      if (selectedAgents.length === 0) {
        console.log(dim("No agents selected. Aborting."));
        return process.exit(0);
      }
    } else if (agents.length === 1) {
      console.log(dim(`\nDetected agent: ${agents[0].displayName}`));
    }
  }

  // Scope: skip prompt if --global or --cwd already set
  if (!opts.global && !opts.cwd) {
    const prompter2 = createPrompter();
    const scopeIdx = await prompter2.promptChoice("Installation scope:", [
      { label: "Project", hint: "install in current project root" },
      { label: "Global", hint: "install in user home directory" },
    ]);
    useGlobal = scopeIdx === 1;
  } else {
    useGlobal = !!opts.global;
  }

  // Installation method — only meaningful with 2+ agents. With one agent there
  // is no source-of-truth dedup to gain, and for `claude-code` the symlink path
  // falls through to a direct copy via COPY_FALLBACK_AGENTS regardless of the
  // user's choice. Skip the prompt and use the existing default.
  let useSymlink = !opts.copy;
  if (!opts.copy && selectedAgents.length > 1) {
    const prompter3 = createPrompter();
    const methodIdx = await prompter3.promptChoice("Installation method:", [
      { label: "Symlink", hint: "single source of truth, easy updates" },
      { label: "Copy to all agents", hint: "independent copies, no symlink dependency" },
    ]);
    useSymlink = methodIdx === 0;
  }

  // Installation summary
  const methodLabel = useSymlink ? "Symlink" : "Copy";
  const scopeLabel = useGlobal ? "Global" : "Project";
  console.log("");
  console.log(cyan("  Installation Summary"));
  console.log(dim("  ─────────────────────────────────────────────────"));
  console.log(dim(`  Scope: ${bold(scopeLabel)}  |  Method: ${bold(methodLabel)}`));
  console.log(dim(`  Agents (${selectedAgents.length}):`));
  for (const agent of selectedAgents) {
    // 0894: same resolver the installs use, so the preview cannot drift.
    const base = resolveInstallBase({ ...opts, global: useGlobal }, agent);
    console.log(dim(`    ${agent.displayName}: ${base}/`));
  }
  console.log(dim("  ─────────────────────────────────────────────────"));

  return { agents: selectedAgents, global: useGlobal, symlink: useSymlink };
}

async function fetchSkillContent(url: string): Promise<string> {
  const spin = spinner("Fetching skill");
  try {
    const content = await readTextOrAbsent(url, "SKILL.md");
    if (content === null) {
      spin.stop();
      // 0932: after a rate limit the default branch was never read, so do
      // not suggest the repo is private; say which limit was hit.
      const hint = wasGitHubRateLimited()
        ? "\nThe GitHub API rate limit was hit, so vskill could not list the repo and guessed this path. " +
          "Set GITHUB_TOKEN or run `vskill auth login`, then retry."
        : "Make sure the repo exists and has a SKILL.md on the default branch." + privateRepoHint();
      console.error(red(`SKILL.md not found at ${url}\n`) + dim(hint.replace(/^\n/, "")));
      return process.exit(1);
    }
    spin.stop(green("Fetched SKILL.md"));
    return content;
  } catch (err) {
    spin.stop();
    console.error(red((err as Error).message));
    return process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Plugin directory installation (local path)
// ---------------------------------------------------------------------------

/**
 * Resolve the plugin subdirectory from marketplace.json or plugins/ folder.
 * Returns the absolute path to the plugin's source directory.
 */
function resolvePluginDir(
  basePath: string,
  pluginName: string,
): string | null {
  const marketplacePath = join(basePath, ".claude-plugin", "marketplace.json");
  if (existsSync(marketplacePath)) {
    const content = readFileSync(marketplacePath, "utf-8");
    const source = getPluginSource(pluginName, content);
    if (source) return resolve(basePath, source);
  }

  // Fallback: check if plugins/<name> exists as a directory
  const pluginDir = resolve(basePath, "plugins", pluginName);
  if (existsSync(pluginDir) && statSync(pluginDir).isDirectory()) {
    return pluginDir;
  }

  return null;
}

/**
 * List plugin names available under a --plugin-dir root: marketplace.json
 * entries first, then plugins/ subdirectories (mirrors resolvePluginDir).
 */
function listPluginDirPlugins(basePath: string): string[] {
  const names = new Set<string>();
  const mktPath = join(basePath, ".claude-plugin", "marketplace.json");
  if (existsSync(mktPath)) {
    try {
      for (const p of getAvailablePlugins(readFileSync(mktPath, "utf-8"))) {
        names.add(p.name);
      }
    } catch { /* unreadable manifest — fall through to plugins/ listing */ }
  }
  const pluginsRoot = join(basePath, "plugins");
  if (existsSync(pluginsRoot)) {
    try {
      for (const d of readdirSync(pluginsRoot, { withFileTypes: true })) {
        if (d.isDirectory()) names.add(d.name);
      }
    } catch { /* best-effort */ }
  }
  return [...names];
}

/**
 * Collect all file contents from a plugin directory for security scanning.
 * Concatenates content from all readable files.
 */
export function collectPluginContent(pluginDir: string): string {
  const files = readdirSync(pluginDir, { recursive: true }) as string[];
  const parts: string[] = [];

  for (const file of files) {
    const fullPath = join(pluginDir, file);
    try {
      const buffer = readFileSync(fullPath);
      // Images and other binaries decode to junk that looks like hidden
      // Unicode (a GIF header can spell tag characters); they are not text
      // an agent reads, so they are not scanned as text.
      if (isBinary(buffer)) continue;
      parts.push(`--- ${file} ---\n${buffer.toString("utf-8")}`);
    } catch {
      // Skip unreadable files (directories, etc.)
    }
  }

  return parts.join("\n");
}

/**
 * Fix permissions on hook scripts (.sh files) in the installed directory.
 */
function fixHookPermissions(targetDir: string): void {
  const files = readdirSync(targetDir, { recursive: true }) as string[];

  for (const file of files) {
    if (file.endsWith(".sh")) {
      chmodSync(join(targetDir, file), 0o755);
    }
  }
}

/**
 * Install a plugin from a local directory.
 */
async function installPluginDir(
  basePath: string,
  pluginName: string,
  opts: AddOptions,
  repoUrl?: string,
): Promise<void> {
  // Resolve the plugin subdirectory from marketplace.json
  const pluginDir = resolvePluginDir(basePath, pluginName);
  if (!pluginDir) {
    const mktPath = join(basePath, ".claude-plugin", "marketplace.json");
    let available = "";
    if (existsSync(mktPath)) {
      const mktJson = readFileSync(mktPath, "utf-8");
      const allPlugins = getAvailablePlugins(mktJson);
      if (allPlugins.length > 0) {
        available = `\nAvailable plugins: ${allPlugins.map((p) => bold(p.name)).join(", ")}`;
      }
    }
    console.error(
      red(`"${pluginName}" not found in marketplace.json or as a plugins/ folder.\n`) +
        dim(`Checked: ${mktPath} and plugins/${pluginName}/`) +
        available
    );
    process.exit(1);
  }

  // The plugin dir's origin: a GitHub repo GitHub confirms is public, or
  // nothing. A private, unconfirmed or non-GitHub remote (or no remote at
  // all) is never mentioned to verified-skill.com.
  const publicRemote = await resolvePublicGitHubRemote(basePath, repoUrl);

  // Blocklist + rejection check (before scanning). A private or unconfirmed
  // origin scopes the local blocklist match and never leaves the machine.
  const localOrigin = repoUrl ? parseGitHubRepoRef(repoUrl) : localDirGitHubRepo(basePath);
  const localOriginUrl = localOrigin ? `https://github.com/${localOrigin.owner}/${localOrigin.repo}` : undefined;
  const blockedPlugin = await blockedAmong([pluginName], (name) => publicRemote
    ? checkInstallSafety(name, undefined, `https://github.com/${publicRemote}`)
    : checkLocalInstallSafety(name, undefined, localOriginUrl), !!opts.force);
  if (blockedPlugin) process.exit(1);

  // Pre-install overview
  console.log(`\n${bold("Install Preview")}`);
  console.log(dim("  ─────────────────────────────────────────────────"));
  console.log(`  Plugin: ${bold(pluginName)}`);
  console.log(`  Source: ${dim(pluginDir)}`);
  console.log(dim("  ─────────────────────────────────────────────────\n"));

  // Every file of the plugin, each with its own verdict; the copy below
  // writes from this map and nothing else.
  console.log(dim("Running security scan on every plugin file..."));
  const localBundle = readLocalBundle(pluginDir);
  for (const [p, why] of [...localBundle.symlinks.map((l) => [l, "symbolic link"]), ...localBundle.skipped.map((b) => [b, "backslash in name"])]) console.log(yellow(`  Not installed: ${p} (${why})`));
  // 2031: every folder with a SKILL.md is a skill the copy installs. A checkout
  // of a public repository may hold skills nobody published, so their names are
  // looked up in the downloaded list only.
  const skillNames = Object.keys(localBundle.files).flatMap((f) => /(?:^|\/)([^/]+)\/skill\.md$/i.exec(f)?.[1] ?? []);
  const blockedSkill = await blockedAmong(skillNames.filter((name) => name !== pluginName), (name) => checkLocalInstallSafety(name, undefined, localOriginUrl), !!opts.force);
  if (blockedSkill) {
    console.error(red(`\nSkill "${blockedSkill}" of plugin "${pluginName}" is on the blocklist`));
    return process.exit(1);
  }
  const gate = gateBundle(localBundle.files, { force: !!opts.force, executables: localBundle.executables });
  const refusal = reportBundleGate(gate, pluginName);
  if (refusal) {
    console.error(red(`\n${refusal}`));
    process.exit(1);
  }
  // A local folder has no platform verdict: unless it is inert it is
  // unverified content (prompt, or --allow-unverified in a run that cannot
  // ask). --force overrides hard-fail findings only.
  {
    const localArgs = {
      owner: "local", repo: "folder", skillName: pluginName, label: pluginName, privateRepo: true,
      force: !!opts.force, allowUnverified: !!opts.allowUnverified, yes: !!opts.yes,
    };
    const local = { state: "unverified", why: "a local folder has no verified-skill.com verdict" } as const;
    if ((await settleBundle(localArgs, local, gate, { executables: localBundle.executables })) === "blocked") {
      return process.exit(UNVERIFIED_EXIT_CODE);
    }
  }
  const content = collectPluginContent(pluginDir);
  if (!hasSkillOrCommand(planPluginFiles(localBundle.files, childPath(resolve("/"), pluginName, "plugin folder")))) {
    throw new InstallRefusal(`Plugin "${pluginName}" has no SKILL.md and no commands to install.`, 1);
  }

  // Detect installed agents and apply --agent filter
  const agents = requestedAgents(await detectInstalledAgents(), opts);
  if (!agents) return process.exit(1);

  // Interactive agent/scope selection
  const selections = await promptInstallOptions(agents, opts);
  const selectedAgents = selections.agents;
  if (selections.global) opts.global = true;

  // Read version from marketplace.json — absent when the plugin resolved via
  // the plugins/<name>/ fallback, so default instead of crashing with ENOENT
  const mktPath = join(basePath, ".claude-plugin", "marketplace.json");
  const version = existsSync(mktPath)
    ? getPluginVersion(pluginName, readFileSync(mktPath, "utf-8")) || "0.0.0"
    : "0.0.0";

  if (opts.dryRun) {
    printDryRunPlan([pluginName], selectedAgents, opts);
    return;
  }

  // Install: recursively copy plugin directory to each agent
  const sha = computeSha(content);
  let writtenFiles: string[] = [];
  const unfinished = new Set<string>(); // skills folders whose copy was changed and not completed
  const { owners, refusal: owned } = ownedFolders(opts, selectedAgents, readLockfile(lockfileRoot(opts)), pluginName, `local:${resolve(basePath)}`, [{ name: pluginName }]);
  if (owned) throw new InstallRefusal(owned, 1);

  uniqueInstallBases(opts, selectedAgents); // refuses before any write
  const { installed: installedAgents, locations } = installPerBase(selectedAgents, (a) => resolveInstallBase(opts, a), (base) => {
    const cacheDir = childPath(base, pluginName, "plugin folder");
    // Exactly the files the gate scanned, from the bytes it scanned, over
    // a full clean: no stale files from older installs.
    writtenFiles = writePluginFiltered(localBundle.files, cacheDir, {
      sourceName: basename(pluginDir), executables: localBundle.executables, root: base, replace: true, onWrite: () => unfinished.add(base),
    });
    ensureSkillMdNaming(cacheDir, { caseOnly: true });
    fixHookPermissions(cacheDir);
    unfinished.delete(base);
    return cacheDir;
  });

  if (locations.length === 0) {
    releasePartial(opts, selectedAgents, pluginName, unfinished.size > 0 ? [{ name: pluginName }] : []);
    throw notInstalledAnywhere(pluginName);
  }

  // Compute lockfile directory (global → ~/.agents/, project → project root)
  const lockDir = lockfileRoot(opts);

  // Update lockfile
  const lock = ensureLockfile(lockDir);
  // A local folder has no commit to compare with an approved bundle.
  const tierDecision = await decideRegistryTierForSkills(publicRemote, readPluginDirSkills(pluginDir), {
    privateRepo: !publicRemote,
  });
  printTierDecision(pluginName, tierDecision);
  lock.skills[pluginName] = lockEntryFor(pluginName, {
    version,
    sha,
    tier: tierDecision.tier,
    installedAt: new Date().toISOString(),
    // Absolute, so later commands resolve the same checkout from any folder.
    source: `local:${resolve(basePath)}`,
    scope: opts.global ? "user" : "project",
    files: writtenFiles,
    bundleSha: gate.bundleSha,
  }, agentIds(installedAgents), lock.skills[pluginName], opts);
  releaseFolders(pluginName, lock, owners, tierDecision.tier);
  lock.agents = [...new Set([...(lock.agents || []), ...installedAgents.map((a: { id: string }) => a.id)])];
  writeLockfile(lock, lockDir);
  printPluginDirDeprecations(pluginDir, pluginName); // 1486: name the replacement

  // Print summary
  console.log(
    green(
      `\nInstalled ${bold(pluginName)} to ${locations.length} agent${locations.length === 1 ? "" : "s"}:\n`
    )
  );
  for (const loc of locations) {
    console.log(`  ${dim(">")} ${loc}`);
  }
  console.log(dim(`\nSHA: ${sha} | Version: ${version}`));

  // Report skill installs in a single batch — only for a plugin dir whose
  // origin is a GitHub repo confirmed public (see resolvePublicGitHubRemote).
  if (publicRemote) {
    try {
      const skillDirs = readdirSync(pluginDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(pluginDir, d.name, "SKILL.md")));
      const batch = skillDirs.map((d) => ({ skillName: d.name, repoUrl: publicRemote }));
      if (batch.length > 0) await reportInstallBatch(batch).catch(() => {});
    } catch { /* best-effort */ }
  }
}

/**
 * "owner/repo" of a local plugin dir's origin when it is a GitHub repo that
 * GitHub confirms is public; null otherwise (private, visibility unknown,
 * non-GitHub remote, no remote, not a git checkout).
 */
async function resolvePublicGitHubRemote(
  basePath: string,
  explicitRepoUrl?: string,
): Promise<string | null> {
  const gh = explicitRepoUrl ? parseGitHubRepoRef(explicitRepoUrl) : localDirGitHubRepo(basePath);
  if (!gh) return null;
  if (await isPrivateOrUnknownRepo(gh.owner, gh.repo)) return null;
  return `${gh.owner}/${gh.repo}`;
}

// ---------------------------------------------------------------------------
// Single GitHub skill install (fetch, scan, install to agents)
// Returns null on failure, skill entry on success.
// ---------------------------------------------------------------------------

interface SkillInstallResult {
  skillName: string;
  installed: boolean;
  verdict: string;
  score?: number;
  sha?: string;
  version?: string;
  versionDeclared?: boolean; // 1792: false when `version` is the placeholder
  /**
   * 0743 — repo-relative path to the SKILL.md (e.g.
   * "plugins/sw/skills/greet-anton/SKILL.md"). Threaded from
   * `DiscoveredSkill.path` so the lockfile-write loop can persist
   * `sourceSkillPath` for the studio detail-header anchor.
   */
  sourceSkillPath?: string;
  /** 0894: every installed file, relative to the skill folder. */
  files?: string[];
  /** 0932: lock tier decided against the registry. */
  tier?: "VERIFIED" | "UNSCANNED";
  /** Whole-bundle hash of what was fetched and scanned. */
  bundleSha?: string;
  /** Commit read when it was not the shared one (the approved version's). */
  commitSha?: string;
  /** 1996: the selected agents that were installed (a refused one is left out). */
  agentIds?: string[];
  /** 1996: other lock entries whose folder this install wrote over. */
  owners?: FolderOwner[];
}

async function installOneGitHubSkill(
  owner: string,
  repo: string,
  skillName: string,
  rawUrl: string,
  opts: AddOptions,
  agents: Array<{ id: string; displayName: string; localSkillsDir: string; globalSkillsDir: string }>,
  projectRoot: string,
  agentRawUrls?: Record<string, string>,
  /**
   * 0743 — repo-relative SKILL.md path from `DiscoveredSkill.path`. Threaded
   * through to the lockfile so the studio detail-header anchor resolves to
   * the actual file (not /blob/HEAD/SKILL.md at the repo root).
   */
  sourceSkillPath?: string,
  /**
   * 0894: the ONE ref (commit SHA when known) that SKILL.md, the bundle and
   * the lockfile all use, so they can never come from different commits.
   */
  ref?: string,
  /** 1996: this skill's folder, fetched and gated with its siblings at `ref`. */
  sibling?: SiblingSkill | UnreadSkill,
): Promise<SkillInstallResult> {
  if (refuseUnsafeName(skillName, sourceSkillPath)) return { skillName, installed: false, verdict: "UNSAFE_NAME" };
  if (ref && sourceSkillPath) rawUrl = rawFileUrl(owner, repo, ref, sourceSkillPath);
  // Blocklist + rejection check BEFORE fetching (prevents misleading 404)
  const repoUrl = `https://github.com/${owner}/${repo}`;
  const safety = await checkRepoInstallSafety(skillName, owner, repo);
  if (safety.blocked && !opts.force) {
    printBlockedError(safety.entry!);
    return { skillName, installed: false, verdict: "BLOCKED" };
  }
  if (safety.blocked && opts.force) {
    printBlockedWarning(safety.entry!);
  }
  if (safety.rejected) {
    printRejectedWarning(safety.rejection!);
  }
  if (safety.tainted) {
    printTaintedWarning(skillName, safety.taintReason);
  }

  // Default pin: the approved version's commit, when the registry has one.
  const privateRepo = await isPrivateOrUnknownRepo(owner, repo);
  const pin = await resolveDefaultPin(owner, repo, skillName, privateRepo);
  const installedCopy = approvedCopyAt(opts, agents as AgentDefinition[], skillName, `github:${owner}/${repo}`);
  const overVerified = refuseOverVerified(owner, repo, skillName, privateRepo, pin, installedCopy, !!opts.allowUnverified);
  if (overVerified) return refuseRead(skillName, new Error(overVerified));
  let pinnedCommit: string | undefined;
  let content: string | undefined;
  if (pin.approved && sourceSkillPath && pin.approved.gitSha !== ref) {
    try {
      const approvedText = await readTextOrAbsent(rawFileUrl(owner, repo, pin.approved.gitSha!, sourceSkillPath), sourceSkillPath);
      if (approvedText === null) return refuseRead(skillName, new Error(approvedCommitMissing(owner, repo, pin.approved, sourceSkillPath)));
      content = approvedText;
      pinnedCommit = pin.approved.gitSha!;
      ref = pinnedCommit;
      printDefaultPin(skillName, pin.approved);
    } catch (err) {
      return refuseRead(skillName, err as Error);
    }
  }

  // The folder fetched and gated with its siblings, when this install reads the same commit.
  const sameRead = sibling && !pinnedCommit ? sibling : undefined;
  // 1996: not read again, or it would be installed without the siblings' gate.
  if (sameRead?.error) return refuseRead(skillName, sameRead.error);
  if (content === undefined && sameRead) content = sameRead.content;
  // Fetch content (non-exiting for multi-skill support)
  if (content === undefined) {
    try {
      const text = await readTextOrAbsent(rawUrl, sourceSkillPath ?? "SKILL.md");
      if (text === null) return refuseRead(skillName, new Error(`SKILL.md not found at ${rawUrl}`));
      content = text;
    } catch (err) {
      return refuseRead(skillName, err as Error);
    }
  }

  // Platform security check on owner/repo/skill (skipped for private repos).
  // An unverified answer is settled after the bundle scan.
  const gateArgs = {
    owner, repo, skillName, privateRepo, force: !!opts.force, allowUnverified: !!opts.allowUnverified, yes: !!opts.yes,
  };
  const rawPlatform = await platformSecurityVerdict(gateArgs);
  const platform = withCoverage(rawPlatform, uncoveredCommit(pin, ref));
  if (platform.state === "blocked") {
    return { skillName, installed: false, verdict: "SECURITY_FAIL" };
  }

  // Tier 1 scan of SKILL.md alone: only a hard-fail finding refuses here;
  // everything else is decided by the whole-bundle gate below.
  const scanResult = runTier1Scan(content);
  printDeprecationsIn(content, skillName); // 1486: name the replacement

  if (hardFailIds(scanResult.findings).length > 0 && !opts.force) {
    const verdictColor = scanResult.verdict === "FAIL" ? red : yellow;
    console.log(
      `  ${bold("Score:")} ${verdictColor(String(scanResult.score))}/100  ` +
        `${bold("Verdict:")} ${verdictColor(scanResult.verdict)}`
    );
    if (scanResult.findings.length > 0) {
      console.log(
        dim(
          `  Found ${scanResult.findings.length} issue${scanResult.findings.length === 1 ? "" : "s"}: ` +
            `${scanResult.criticalCount} critical, ${scanResult.highCount} high, ${scanResult.mediumCount} medium`
        )
      );
      for (const f of scanResult.findings) {
        console.log(dim(`    ${f.patternId} [${f.severity}] ${f.patternName}: ${JSON.stringify(f.match)} (line ${f.lineNumber})`));
      }
    }
    return { skillName, installed: false, verdict: "FAIL", score: scanResult.score };
  }

  // 0894: the complete skill folder (nested dirs, binaries, exec bits).
  let bundleFiles: Record<string, string | Uint8Array> | undefined;
  let bundleExecutables: string[] | undefined;
  let installedFiles: string[] | undefined;
  let bundleSha: string | undefined;
  let treeHash: string | null = null;
  let treeHashGap: string | null = null;
  let bundleGate: import("./bundle-gate.js").BundleGateResult | undefined;
  if (sourceSkillPath) {
    const prepared = sameRead?.prepared ?? await prepareGitHubSkillBundle({
      owner,
      repo,
      ref: ref || (await getDefaultBranch(owner, repo)),
      skillMdPath: sourceSkillPath,
      force: !!opts.force,
      skillMd: content,
      label: skillName,
    });
    if (!prepared.ok) {
      console.log(red(`  ${prepared.message}`));
      return { skillName, installed: false, verdict: prepared.verdict, score: scanResult.score };
    }
    bundleFiles = Object.keys(prepared.bundle.files).length > 0 ? prepared.bundle.files : undefined;
    bundleExecutables = prepared.bundle.executables;
    installedFiles = prepared.bundle.fileList;
    bundleSha = prepared.bundleSha;
    treeHash = prepared.treeHash;
    treeHashGap = prepared.treeHashGap;
    bundleGate = prepared.gate;
  }

  // Fetch agent files (agents/*.md) if discovered and the path is unknown
  let agentFiles: Record<string, string> | undefined;
  if (!sourceSkillPath && agentRawUrls && Object.keys(agentRawUrls).length > 0) {
    agentFiles = {};
    const fetches = Object.entries(agentRawUrls).map(async ([relPath, url]) => {
      const text = await readTextOrAbsent(url, relPath);
      if (text !== null) agentFiles![relPath] = text;
    });
    try {
      await Promise.all(fetches);
    } catch (err) {
      return refuseRead(skillName, err as Error);
    }
    if (Object.keys(agentFiles).length === 0) agentFiles = undefined;
  }
  if (!sourceSkillPath) {
    // The same whole-bundle gate as a full folder: SKILL.md plus agent files.
    const gate = gateBundle({ "SKILL.md": content, ...(agentFiles ?? {}) }, { force: !!opts.force });
    const refusal = reportBundleGate(gate, skillName);
    if (refusal) {
      console.log(red(`  ${refusal}`));
      return { skillName, installed: false, verdict: "FAIL", score: scanResult.score };
    }
    if (agentFiles) agentFiles = withoutAgentRulesFiles(agentFiles);
    bundleSha = gate.bundleSha;
    bundleGate = gate;
  }

  const settleOpts = { executables: bundleExecutables, treeHash, treeHashGap, lookup: pin.lookup, platformOk: platformClean(rawPlatform) };
  const settled = await settleBundle(gateArgs, platform, bundleGate!, settleOpts);
  if (settled === "blocked") {
    return { skillName, installed: false, verdict: "UNVERIFIED", score: scanResult.score };
  }

  // Install to each agent. F9: route through the SAME per-agent dispatch as
  // Studio so Tier-2 agents (cursor/windsurf/aider/copilot) get their real
  // artifact instead of a dead-letter <agent>/skills/<name>/SKILL.md. Tier-1
  // agents keep the canonical symlink/copy batch behaviour.
  const sha = computeSha(content);

  const lockedSkills = readLockfile(lockfileRoot(opts));
  const { owners, refusal: owned } = ownedFolders(opts, agents as AgentDefinition[], lockedSkills, skillName, `github:${owner}/${repo}`, [{ name: skillName, bundleSha, files: installedFiles }], true);
  if (owned) return refuseRead(skillName, new Error(owned));

  let installedAgents: AgentDefinition[];
  try {
    ({ installed: installedAgents } = installWatched(opts, {
      skillName,
      rawContent: content,
      agents: agents as AgentDefinition[],
      scope: opts.global ? "user" : "project",
      projectRoot,
      copy: !!opts.copy,
      bundleFiles: bundleFiles ?? agentFiles,
      bundleExecutables,
      previousFiles: earlierFiles(lockedSkills?.skills, skillName, skillName, owners),
    }, owners, installedFiles));
  } catch (err) {
    console.error(red(`  Failed to install skill "${skillName}": ${(err as Error).message}`));
    return { skillName, installed: false, verdict: "WRITE_ERROR", score: scanResult.score };
  }

  const { version: skillVersion, declared: versionDeclared } = resolveLockVersion(
    content,
    pinnedCommit && !extractFrontmatterVersion(content) ? pin.approved?.version : undefined,
  );
  const tierDecision = await decideRegistryTier(`${owner}/${repo}/${skillName}`, content, {
    privateRepo, treeHash, lookup: pin.lookup, approved: approvedTree(bundleGate!, settleOpts) !== null,
  });
  printTierDecision(skillName, tierDecision);
  return {
    skillName, installed: true, verdict: scanResult.verdict, score: scanResult.score, sha,
    version: skillVersion, versionDeclared, sourceSkillPath, files: installedFiles, tier: tierDecision.tier, bundleSha,
    ...(pinnedCommit ? { commitSha: pinnedCommit } : {}), agentIds: agentIds(installedAgents), owners,
  };
}

// ---------------------------------------------------------------------------
// Bulk repo plugin installation: --repo with --all
// ---------------------------------------------------------------------------

/** A skill folder fetched and gated together with the other skills of one install (sibling-gate.ts). */
interface SiblingSkill {
  content: string;
  prepared: Extract<Awaited<ReturnType<typeof prepareGitHubSkillBundle>>, { ok: true }>;
  error?: undefined;
}

/** A skill folder that could not be read: its install fails with this error. */
interface UnreadSkill {
  error: Error;
  content?: undefined;
  prepared?: undefined;
}

/**
 * 1996: fetch and scan every selected skill of a multi-skill repository
 * install at one commit, then gate them together (sibling-gate.ts). Returns
 * the prepared folders by skill name, or null after printing the refusal
 * when a hard-fail finding shows up only across folders. A skill that could
 * not be read carries its error; one the scan blocks is left out, and its own
 * install reports it.
 */
async function prepareSiblingSkills(
  owner: string,
  repo: string,
  skills: ReadonlyArray<{ name: string; path?: string }>,
  ref: string,
  force: boolean,
): Promise<Map<string, SiblingSkill | UnreadSkill> | null> {
  const out = new Map<string, SiblingSkill | UnreadSkill>();
  for (const skill of skills) {
    if (!skill.path) continue;
    try {
      const content = await readTextOrAbsent(rawFileUrl(owner, repo, ref, skill.path), skill.path);
      if (content === null) throw new Error(`${skill.path} was listed but is not there.`);
      const prepared = await prepareGitHubSkillBundle({ owner, repo, ref, skillMdPath: skill.path, force, skillMd: content, label: skill.name });
      if (prepared.ok) out.set(skill.name, { content, prepared });
      else if (prepared.verdict === "BUNDLE_ERROR") throw new Error(prepared.message);
    } catch (err) {
      out.set(skill.name, { error: err as Error });
    }
  }
  const siblings = gateSiblings([...out.entries()].flatMap(([name, s]) => {
    if (s.error) return [];
    const path = skills.find((k) => k.name === name)!.path!;
    return {
      name,
      dir: path.replace(/\/?SKILL\.md$/i, ""),
      files: { "SKILL.md": s.content, ...s.prepared.bundle.files },
      executables: s.prepared.bundle.executables,
      gate: s.prepared.gate,
    };
  }), { force });
  if (siblings.refusal) {
    console.error(red(`\n${siblings.refusal}`));
    return null;
  }
  return out;
}

async function installAllRepoPlugins(
  ownerRepo: string,
  opts: AddOptions,
): Promise<void> {
  const [owner, repo] = ownerRepo.split("/");
  if (!owner || !repo) {
    console.error(red("--repo must be in owner/repo format (e.g. anton-abyzov/vskill)"));
    process.exit(1);
  }

  // Fetch marketplace.json
  const branch = await getDefaultBranch(owner, repo);
  const manifestUrl = rawFileUrl(owner, repo, branch, ".claude-plugin/marketplace.json");
  const manifestSpin = spinner("Fetching marketplace.json");
  let manifestContent: string;
  try {
    const res = await fetchOrAbsent(manifestUrl, "marketplace.json");
    if (!res) {
      manifestSpin.stop();
      console.error(
        red(`marketplace.json not found at ${owner}/${repo}\n`) +
          dim("Ensure the repo has .claude-plugin/marketplace.json on the default branch." + privateRepoHint())
      );
      return process.exit(1);
    }
    manifestContent = await res.text();
    assertManifest(manifestContent, owner, repo);
    manifestSpin.stop(green("Found marketplace.json"));
  } catch (err) {
    manifestSpin.stop();
    console.error(red((err as Error).message));
    process.exit(1);
    return;
  }

  // Get all plugins
  const allPlugins = getAvailablePlugins(manifestContent);
  if (allPlugins.length === 0) {
    console.error(red("No plugins found in marketplace.json"));
    process.exit(1);
  }

  console.log(bold(`\nInstalling all ${allPlugins.length} plugins from ${owner}/${repo}:\n`));
  for (const p of allPlugins) {
    console.log(`  ${dim(">")} ${p.name}${p.description ? dim(` — ${p.description}`) : ""}`);
  }
  console.log();

  // Install each plugin sequentially (--all implies --yes)
  const forceOpts = { ...opts, yes: true };
  let installed = 0;
  let failed = 0;

  for (let i = 0; i < allPlugins.length; i++) {
    const p = allPlugins[i];
    console.log(dim(`[${i + 1}/${allPlugins.length}] `) + bold(p.name));
    try {
      await installRepoPlugin(ownerRepo, p.name, forceOpts);
      installed++;
    } catch (err) {
      // 1996: a refused plugin fails the run (1 over 3), as a single install would.
      console.error(red(`  ${err instanceof InstallRefusal ? "Refused" : "Failed"}: ${(err as Error).message}`));
      raiseExitCode(exitCodeOf(err));
      failed++;
    }
  }

  // Summary
  console.log(
    `\n${green(bold("Done!"))} Installed ${bold(String(installed))}` +
      (failed > 0 ? `, ${red(`failed ${failed}`)}` : "") +
      ` of ${allPlugins.length} plugins.`
  );
}

// ---------------------------------------------------------------------------
// Remote plugin installation from a GitHub repository with marketplace.json
// ---------------------------------------------------------------------------

/**
 * A plugin skill's complete folder (scripts/, references/, assets/, nested
 * dirs), fetched and scanned like a single-skill install. Plugin installs
 * used to write SKILL.md only, so a skill whose SKILL.md runs
 * scripts/x.py arrived broken. A failed fetch or blocking finding throws:
 * the plugin is never installed half-copied.
 */
async function fetchPluginSkillBundle(
  owner: string,
  repo: string,
  read: PluginSkillRead,
  skillMdPath: string,
  force: boolean,
): Promise<PluginSkillBundle> {
  const prepared = await prepareGitHubSkillBundle({ owner, repo, ref: read.ref, skillMdPath, force, skillMd: read.content });
  if (!prepared.ok) throw new InstallRefusal(prepared.message, 1);
  return {
    ...prepared.bundle, bundleSha: prepared.bundleSha, treeHash: prepared.treeHash, treeHashGap: prepared.treeHashGap, gate: prepared.gate,
    readRef: read.ref, lookup: read.pin.lookup,
  };
}

/** A plugin skill's fetched folder with its lockfile and registry hashes and its gate result. */
type PluginSkillBundle = GitHubSkillBundle & {
  bundleSha: string; treeHash: string | null; treeHashGap: string | null; gate: BundleGateResult;
  /** The commit (or branch) it was read at, and the registry's answer for the skill. */
  readRef: string; lookup?: RegistryLookup;
};

/** Plugin skills with the tree hash of each folder and what the gate settled (`approved`), for decideRegistryTierForSkills. */
function withTreeHashes(
  skills: ReadonlyArray<{ name: string; content: string }>,
  bundles: ReadonlyArray<{ name: string; bundle?: Pick<PluginSkillBundle, "treeHash" | "lookup"> }>,
  approved: ReadonlySet<string> | undefined,
): Array<{ name: string; content: string; treeHash: string | null; lookup?: RegistryLookup; approved: boolean }> {
  const byName = new Map(bundles.map((b) => [b.name, b.bundle]));
  return skills.map((s) => ({
    name: s.name, content: s.content, treeHash: byName.get(s.name)?.treeHash ?? null, lookup: byName.get(s.name)?.lookup, approved: !!approved?.has(s.name),
  }));
}

/** One hash for a plugin: the bundle hash of each of its skills, by skill name. */
function pluginBundleSha(skills: Array<{ name: string; bundle?: { bundleSha: string } }>): string | undefined {
  if (skills.length === 0 || skills.some((s) => !s.bundle?.bundleSha)) return undefined;
  return computeBundleSha(Object.fromEntries(skills.map((s) => [s.name, s.bundle!.bundleSha])));
}

/**
 * Write one plugin skill into skillDir inside the skills folder root:
 * SKILL.md, then its bundled files. A linked folder between root and
 * skillDir is refused; a symlink left at skillDir by an older install is
 * replaced by a real folder (unlinking never touches the link's target), so
 * nothing is written through it.
 */
function writePluginSkill(
  root: string,
  skillDir: string,
  skillMd: string,
  bundle?: GitHubSkillBundle,
  /** Called before the first file is written. */
  onWrite?: () => void,
): void {
  prepareSkillDirectory(skillDir, root); // refuses the skills root itself
  onWrite?.();
  writeFileInside(skillDir, join(skillDir, "SKILL.md"), skillMd, "utf-8");
  // Before the bundle: a bundled folder named after the skill is not stale nesting.
  cleanStaleNesting(skillDir);
  if (!bundle || Object.keys(bundle.files).length === 0) return;
  writeAgentFiles(skillDir, bundle.files, {
    executables: new Set(bundle.executables),
    anyPath: true,
    root,
  });
}

async function installRepoPlugin(
  ownerRepo: string,
  pluginName: string,
  opts: AddOptions,
  overrideSource?: string,
): Promise<void> {
  const [owner, repo] = ownerRepo.split("/");
  if (!owner || !repo) {
    throw new Error("--repo must be in owner/repo format (e.g. anton-abyzov/vskill)");
  }
  // 1996: the name becomes a folder and a lockfile key.
  pluginName = safeSegment(pluginName, "plugin name");

  // Fetch marketplace.json from GitHub. A missing manifest is NOT fatal:
  // the --plugin help text promises "checks marketplace.json, then plugins/
  // folder", so we fall through to the plugins/<name>/ probe below (F3).
  const branch = await getDefaultBranch(owner, repo);
  // 1996: read everything at the branch's commit, so each skill folder has a
  // Git tree a verified-skill.com verdict can match.
  const readRef = (await getBranchHeadSha(owner, repo, branch)) ?? branch;
  const manifestUrl = rawFileUrl(owner, repo, readRef, ".claude-plugin/marketplace.json");
  const manifestSpin = spinner("Fetching marketplace.json");
  let manifestContent: string | null = null;
  try {
    const res = await fetchOrAbsent(manifestUrl, "marketplace.json");
    if (res) {
      manifestContent = await res.text();
      assertManifest(manifestContent, owner, repo);
      manifestSpin.stop(green("Found marketplace.json"));
    } else {
      manifestSpin.stop(yellow(`No marketplace.json at ${owner}/${repo} — checking plugins/ folder`));
    }
  } catch (err) {
    manifestSpin.stop();
    throw err;
  }

  // Find the plugin in the marketplace (or use override for unregistered plugins)
  let pluginSource =
    overrideSource || (manifestContent ? getPluginSource(pluginName, manifestContent) : null);
  // 1996: listed with a source in another repository; plugins/<name>/ here is not it.
  if (!pluginSource && manifestContent && hasPlugin(pluginName, manifestContent)) {
    throw new Error(`Plugin "${pluginName}" is listed in marketplace.json with a source that is not a folder of ${owner}/${repo}. Install it from that source.`);
  }
  if (!pluginSource) {
    // Not in marketplace.json (or no manifest at all) — probe plugins/<name>/
    const probeSpin = spinner(`Looking for "${pluginName}" folder in repo`);
    const probed = await listFolderOrAbsent(
      contentsApiUrl(owner, repo, `plugins/${pluginName}`, readRef),
      `plugins/${pluginName}`,
    ).finally(() => probeSpin.stop());
    if (probed) {
      pluginSource = `./plugins/${pluginName}`;
      console.log(yellow(`"${pluginName}" not in marketplace.json — found as folder at plugins/${pluginName}/`));
    }
    if (!pluginSource) {
      if (!manifestContent) {
        throw new Error(
          `"${pluginName}" not found at ${owner}/${repo}: the repo has no ` +
            `.claude-plugin/marketplace.json and no plugins/${pluginName}/ folder.` +
            privateRepoHint()
        );
      }
      const available = getAvailablePlugins(manifestContent).map((p) => p.name);
      throw new Error(
        `"${pluginName}" not found in marketplace.json or as a folder in the repo.\n` +
          `Available plugins: ${available.join(", ")}`
      );
    }
  }
  const pluginVersion =
    overrideSource || !manifestContent
      ? "0.0.0"
      : getPluginVersion(pluginName, manifestContent) || "0.0.0";
  // "./" or a trailing slash would put an empty segment in every path below.
  const pluginPath = safeRepoPath(pluginSource);
  if (pluginPath === null) throw new Error(`Plugin "${pluginName}" has a source path that leaves its folder: ${pluginSource}`);
  const pathPrefix = pluginPath ? `${pluginPath}/` : "";

  // Blocklist + rejection check BEFORE fetching content
  const blockedIn = (names: readonly string[]) => blockedAmong(names, (name) => checkRepoInstallSafety(name, owner, repo), !!opts.force);
  if (await blockedIn([pluginName])) throw new Error(`Plugin "${pluginName}" is on the blocklist`);

  // Discover skills via GitHub Contents API
  const discoverSpin = spinner(`Discovering skills in ${pluginName}`);
  // 1996: a 404 means the plugin has no such folder or file. Any other failure
  // throws, so a plugin is never installed with a part missing.
  let skillEntries: Array<{ name: string }>;
  let cmdEntries: Array<{ name: string; sha?: string }>;
  let flatLayout = false;
  try {
    skillEntries = ((await listFolderOrAbsent(contentsApiUrl(owner, repo, `${pathPrefix}skills`, readRef), `${pathPrefix}skills`)) ?? [])
      .filter((e) => e.type === "dir" && !e.name.startsWith("."));
    for (const e of skillEntries) safeSegment(e.name, "skill folder name");
    // Flat layout fallback: check for SKILL.md directly at plugin root
    if (skillEntries.length === 0 && (await readTextOrAbsent(rawFileUrl(owner, repo, readRef, `${pathPrefix}SKILL.md`), `${pathPrefix}SKILL.md`)) !== null) {
      flatLayout = true;
      skillEntries = [{ name: pluginName }];
    }
    cmdEntries = commandFiles((await listFolderOrAbsent(contentsApiUrl(owner, repo, `${pathPrefix}commands`, readRef), `${pathPrefix}commands`)) ?? [], `${pathPrefix}commands`);
  } catch (err) {
    discoverSpin.stop();
    throw err;
  }
  for (const e of cmdEntries) safeSegment(e.name, "command file name");

  discoverSpin.stop(green(`Found ${skillEntries.length} skills, ${cmdEntries.length} commands`));

  if (skillEntries.length === 0 && cmdEntries.length === 0) {
    throw new Error(`No skills or commands found in plugin "${pluginName}"`);
  }

  // Every skill folder the plugin has, before --only-skills narrows the list.
  const discoveredSkillNames = skillEntries.map((e) => e.name);

  // Filter skills by --only-skills if provided
  if (opts.onlySkills) {
    const allowed = new Set(opts.onlySkills.split(",").map((s) => s.trim().toLowerCase()));
    const before = skillEntries.length;
    skillEntries = skillEntries.filter((e) => allowed.has(e.name.toLowerCase()));
    if (skillEntries.length < before) {
      console.log(
        dim(`  Filtered skills: ${before} → ${skillEntries.length} (--only-skills: ${opts.onlySkills})`)
      );
    }
  }

  const blockedSkill = await blockedIn(skillEntries.map((e) => e.name).filter((name) => name !== pluginName));
  if (blockedSkill) throw new InstallRefusal(`Skill "${blockedSkill}" of plugin "${pluginName}" is on the blocklist`, 1);

  // 2031: each skill is read at its approved version's commit, and an approved
  // copy is not replaced by one whose approval is unknown. Asked again once
  // the agents and the level are known.
  const privateRepo = await isPrivateOrUnknownRepo(owner, repo);
  const lockSource = `github:${owner}/${repo}#plugin:${pluginName}`;
  const startGlobal = !!opts.global;
  const heldAtStart = approvedCopyIn(opts, [], readLockfile(lockfileRoot(opts)), pluginName, lockSource, [{ name: pluginName }]);
  const reads = new Map<string, PluginSkillRead>();
  const consent: PluginConsent = { plugin: pluginName, allowUnverified: !!opts.allowUnverified, yes: !!opts.yes };

  // Fetch all skill and command content
  const allContent: string[] = [];
  const skills: Array<{ name: string; content: string; bundle?: PluginSkillBundle }> = [];
  const withoutSkillMd = new Set<string>();
  for (const entry of skillEntries) {
    const skillMdPath = flatLayout
      ? `${pathPrefix}SKILL.md`
      : `${pathPrefix}skills/${entry.name}/SKILL.md`;
    const branchContent = flatLayout
      ? await readTextOrAbsent(rawFileUrl(owner, repo, readRef, skillMdPath), skillMdPath)
      : await readListedSkillMd(owner, repo, readRef, `${pathPrefix}skills/${entry.name}`);
    // The layout check just read this file: a 404 now is a failed read, not an answer.
    if (branchContent === null && flatLayout) throw new GitHubReadError(`Could not read ${skillMdPath}: GitHub served it a moment ago but answered HTTP 404.`, 404);
    if (branchContent === null) { // a folder that is not a skill (any more)
      withoutSkillMd.add(entry.name);
      continue;
    }
    const read = await readApprovedPluginSkill({
      owner, repo, skillName: entry.name, skillMdPath, privateRepo, branchRef: readRef, branchContent, consent, installed: heldAtStart,
    });
    reads.set(entry.name, read);
    // Throws on a failed download or a blocking finding in a bundled file.
    const bundle = await fetchPluginSkillBundle(owner, repo, read, skillMdPath, !!opts.force);
    skills.push({ name: entry.name, content: read.content, bundle });
    allContent.push(read.content);
  }

  const commands: Array<{ name: string; content: string }> = [];
  for (const entry of cmdEntries) {
    const content = await readListedCommand(owner, repo, readRef, `${pathPrefix}commands`, entry);
    commands.push({ name: entry.name, content });
    allContent.push(content);
  }

  // Tier 1 scan on all content combined
  console.log(dim("\nRunning security scan..."));
  const combined = allContent.join("\n---\n");
  const scanResult = runTier1Scan(combined);
  for (const s of skills) printDeprecationsIn(s.content, s.name); // 1486: name the replacement

  const verdictColor =
    scanResult.verdict === "PASS"
      ? green
      : scanResult.verdict === "CONCERNS"
        ? yellow
        : red;

  console.log(
    `${bold("Score:")} ${verdictColor(String(scanResult.score))}/100  ` +
      `${bold("Verdict:")} ${verdictColor(scanResult.verdict)}\n`
  );

  // Only a hard-fail finding refuses outright. Each skill folder was gated
  // with its own files above; every skill folder, and the commands unless
  // they are inert, are settled like a single skill install
  // (install-trust.ts settlePluginReview).
  const combinedHardFail = hardFailIds(scanResult.findings);
  if (combinedHardFail.length > 0 && !opts.force) {
    throw new InstallRefusal(`Scan FAIL (${combinedHardFail.join(", ")}). Refusing to install. Use --force to install anyway.`, 1);
  }
  // 1996: the skills and commands land side by side: one gate across them
  // for hard-fail findings, and a file naming a sibling's file makes both
  // not inert (sibling-gate.ts).
  const siblings = gateSiblings([
    ...skills.filter((s) => s.bundle).map((s) => ({
      name: s.name,
      dir: flatLayout ? pluginPath : `${pathPrefix}skills/${s.name}`,
      files: { "SKILL.md": s.content, ...s.bundle!.files },
      executables: s.bundle!.executables,
      gate: s.bundle!.gate,
    })),
    ...(commands.length > 0
      ? [{ name: "commands", dir: `${pathPrefix}commands`, files: Object.fromEntries(commands.map((c) => [c.name, c.content])) }]
      : []),
  ], { force: !!opts.force });
  if (siblings.refusal) throw new InstallRefusal(siblings.refusal, 1);
  // 1996: commands get the same code-aware gate as a skill folder.
  const commandGate = gatePluginCommands(commands, { force: !!opts.force, siblingReasons: siblings.reasons.get("commands") });
  if (commandGate.refusal) throw new InstallRefusal(commandGate.refusal, 1);
  if (skills.length === 0 && commandGate.installable.length === 0) {
    throw new InstallRefusal(`Nothing to install from plugin "${pluginName}": no skill or command could be read.`, 1);
  }
  const skillFileNames = skills.flatMap((s) => {
    const prefix = s.name === pluginName ? "" : `${s.name}/`;
    const files = s.bundle?.fileList?.length ? s.bundle.fileList : ["SKILL.md"];
    return files.map((f) => `${prefix}${f}`);
  }).sort();
  // 1996: skills and commands share the plugin's folder.
  const clash = pathCollision([...skillFileNames, ...commandGate.installable.map((c) => c.name)]);
  if (clash) {
    throw new InstallRefusal(`Plugin "${pluginName}" would write ${clash[0]} and ${clash[1]} to one place. Nothing was installed.`, 1);
  }
  // 2031: no approval covers commands, so beside an approved copy they need consent even when inert.
  const commandFacts = heldAtStart && commandGate.facts
    ? { ...commandGate.facts, docsOnly: false, reasons: ["commands no approval covers, for an approved copy", ...commandGate.facts.reasons] }
    : commandGate.facts;
  let approvedSkills = new Set<string>();
  if (!opts.dryRun) {
    approvedSkills = await settlePluginReview(owner, repo, privateRepo, opts, skills.filter((s) => s.bundle).map((s) => ({
      name: s.name, gate: s.bundle!.gate, executables: s.bundle!.executables, treeHash: s.bundle!.treeHash,
      treeHashGap: s.bundle!.treeHashGap, readCommit: s.bundle!.readRef, lookup: s.bundle!.lookup,
    })), commandGate.review, commandFacts, readRef);
    // --force lifted a finding of the scan over all of it: nothing here is approved.
    if (combinedHardFail.length > 0) approvedSkills = new Set();
  }

  // Detect agents
  let agents = await detectInstalledAgents();
  opts._detected = agents;
  if (agents.length === 0) {
    throw new Error("No AI agents detected. Install Claude Code, Cursor, or another supported agent and try again.");
  }
  try {
    agents = filterAgents(agents, opts.agent);
  } catch (e) {
    throw new Error((e as Error).message);
  }

  const selections = await promptInstallOptions(agents, opts);
  const selectedAgents = selections.agents;
  if (selections.global) opts.global = true;
  if (!selections.symlink) opts.copy = true;

  // Install skills and commands with namespace prefix
  const sha = computeSha(combined);

  if (opts.dryRun) {
    printDryRunPlan([pluginName], selectedAgents, opts);
    const enableResult = enableAfterInstall(pluginName, {}, opts);
    const report = buildPerAgentReport({
      skill: pluginName,
      scope: enableResult.scope,
      action: "not-applicable",
      agents: selectedAgents,
    });
    for (const line of report) console.log(`  ${dim(">")} ${line.line}`);
    return;
  }

  // This plugin's files from the last install, to drop what upstream removed.
  // readLockfile, not ensureLockfile: nothing is written before the install succeeds.
  // A marketplace install keeps its files beside the plugin folder; only those in it count (earlierFiles).
  const lockBefore = readLockfile(lockfileRoot(opts));
  const previousPlugin = lockBefore?.skills?.[pluginName];
  // A plugin named like the skills folder puts its skills straight into it.
  const pluginFolders = [pluginName, ...(uniqueInstallBases(opts, selectedAgents).some((b) => basename(b) === pluginName) ? skills.map((s) => s.name) : [])].map((name) => ({ name }));
  const held = approvedCopyIn(opts, selectedAgents, lockBefore, pluginName, lockSource, pluginFolders);
  // Only for an approved copy not looked at yet: another level's, or another entry's.
  if (held && (!!opts.global !== startGlobal || held.key !== heldAtStart?.key)) {
    for (const [name, read] of reads) {
      const refusal = await pluginOverVerified(owner, repo, name, privateRepo, read.pin, held, consent);
      if (refusal) throw new InstallRefusal(refusal, 1);
    }
    if (commandGate.installable.length > 0 && !(await takesUnapproved(consent, `No approval covers the plugin's commands, and ${held.key ?? pluginName} is an approved copy.`))) {
      throw new InstallRefusal(
        `Not installing the plugin: no approval covers its commands, and ${held.key ?? pluginName} is an approved copy. Use --allow-unverified to install them on the local scan alone.`,
        UNVERIFIED_EXIT_CODE,
      );
    }
  }
  const { owners, refusal: owned } = ownedFolders(opts, selectedAgents, lockBefore, pluginName, lockSource, pluginFolders);
  if (owned) throw new InstallRefusal(owned, 1);
  const previousPluginFiles: string[] = earlierFiles(lockBefore?.skills, pluginName, pluginName, owners) ?? [];
  const installedFiles = [...skillFileNames, ...commandGate.installable.map((c) => c.name)].sort();
  // Skills the plugin still has but --only-skills leaves out stay. A
  // plugin-named skill sits in the plugin folder itself, beside the others.
  const skillDirOf = (file: string): string | undefined =>
    discoveredSkillNames.find((n) => n !== pluginName && file.startsWith(`${n}/`)) ??
    (previousPluginFiles.includes(`${file.split("/")[0]}/SKILL.md`) ? undefined : pluginName);
  const leftOut = new Set(discoveredSkillNames.filter((n) => !withoutSkillMd.has(n) && !skills.some((s) => s.name === n)));
  const stalePluginFiles = previousPluginFiles.filter((f) => !installedFiles.includes(f) && !leftOut.has(skillDirOf(f) ?? ""));
  // They stay on record too, so a later install can remove them; copies no approved entry names keep the plugin from being VERIFIED.
  const keptFiles = previousPluginFiles.filter((f) => !installedFiles.includes(f) && !stalePluginFiles.includes(f));
  const keptApproved = keptFiles.length > 0 && isApprovedTier(previousPlugin?.tier);
  uniqueInstallBases(opts, selectedAgents); // refuses before any write
  const beside: string[] = [];
  const unfinished = new Set<string>(); // skills folders whose copy was changed and not completed
  const { installed: installedAgents, locations } = installPerBase(selectedAgents, (a) => resolveInstallBase(opts, a), (baseDir) => {
    const plugDir = basename(baseDir) === pluginName ? baseDir : childPath(baseDir, pluginName, "plugin folder");
    if (plugDir !== baseDir && stalePluginFiles.length > 0) {
      unfinished.add(baseDir);
      removeDroppedFiles(plugDir, stalePluginFiles);
    }
    // Skills: {agent-dir}/{plugin-name}/{skill-name}/SKILL.md
    for (const skill of skills) {
      // Prevent double-nesting when plugin has a single skill with same name
      // (e.g., frontend-design plugin containing frontend-design skill)
      // A plugin named like the skills folder itself still gets a folder.
      const skillDir = skill.name === pluginName && plugDir !== baseDir
        ? plugDir
        : childPath(plugDir, skill.name, "skill folder");
      writePluginSkill(
        baseDir,
        skillDir,
        ensureFrontmatter(skill.content, skill.name, true),
        skill.bundle,
        () => unfinished.add(baseDir),
      );
    }
    // Commands: {agent-dir}/{plugin-name}/{command-name}.md (never an agent rules file)
    for (const cmd of commandGate.installable) {
      writeFileInside(baseDir, childPath(plugDir, cmd.name, "command file"), cmd.content, "utf-8");
      unfinished.add(baseDir);
    }
    ensureSkillMdNaming(plugDir, { caseOnly: true });
    // Older entries recorded no command files, so a dropped one cannot be told from the user's.
    if (previousPlugin && plugDir !== baseDir && !leftOut.has(pluginName)) {
      beside.push(...filesBeside(plugDir, new Set(installedFiles)).filter((f) => /^[^/]+\.md$/.test(f)));
    }
    for (const name of keptApproved ? [] : leftOut) {
      const own = name === pluginName; // that skill sits in the plugin folder itself
      const there = filesBeside(own ? plugDir : join(plugDir, name), new Set()).filter((f) => !own || f === "SKILL.md");
      beside.push(...there.map((f) => (own ? f : `${name}/${f}`)));
    }
    unfinished.delete(baseDir);
    return plugDir;
  });

  if (locations.length === 0) {
    releasePartial(opts, selectedAgents, pluginName, unfinished.size > 0 ? pluginFolders : []);
    throw notInstalledAnywhere(pluginName);
  }

  // Update lockfile (global → ~/.agents/, project → project root)
  const lockDir = lockfileRoot(opts);
  const lock = ensureLockfile(lockDir);
  if (beside.length > 0) console.log(yellow(filesBesideNote(pluginName, beside)));
  const tierDecision = await decideRegistryTierForSkills(beside.length > 0 ? null : `${owner}/${repo}`, withTreeHashes(skills, skills, approvedSkills), {
    privateRepo,
    extraFiles: commands.length,
  });
  printTierDecision(pluginName, tierDecision);
  lock.skills[pluginName] = lockEntryFor(pluginName, {
    version: pluginVersion,
    sha,
    tier: tierDecision.tier,
    installedAt: new Date().toISOString(),
    source: lockSource,
    scope: opts.global ? "user" : "project",
    files: [...installedFiles, ...keptFiles].sort(),
    ...(pluginBundleSha(skills) ? { bundleSha: pluginBundleSha(skills) } : {}),
  }, agentIds(installedAgents), lock.skills[pluginName], opts);
  // Another agent's copy of an earlier install was left half replaced.
  if (unfinished.size > 0 && previousPlugin) {
    lock.skills[pluginName].tier = "UNSCANNED";
    console.log(yellow(`  ${pluginName}: a copy above was left half replaced, so it is recorded as UNSCANNED. Install it again for every agent.`));
  }
  releaseFolders(pluginName, lock, owners, unfinished.size > 0 ? "UNSCANNED" : tierDecision.tier);
  lock.agents = [...new Set([...(lock.agents || []), ...installedAgents.map((a: { id: string }) => a.id)])];
  writeLockfile(lock, lockDir);

  // 0724 T-006 / 0826 parity: the claude-plugin enable gate previously lived
  // only in installMarketplaceRepo, so --scope/--global/--dry-run/--no-enable
  // were silently ignored on the --repo --plugin path. Repo-plugin installs
  // write SKILL.md straight into each agent's skills dir and the lockfile
  // entry carries no `marketplace`, so resolvePluginId() is null and
  // enableAfterInstall never shells out to the claude CLI (it cannot throw,
  // hence no rollback wiring here) — the gate only surfaces the same
  // acknowledgement + per-agent report as the marketplace path. The identical
  // opt-in condition keeps the default flow unchanged (NFR-005).
  // (--dry-run, also an opt-in, returned earlier with its own preview.)
  const userOptedIn =
    opts.scope !== undefined ||
    opts.global === true ||
    opts.enable === false;
  if (userOptedIn) {
    const enableResult = enableAfterInstall(pluginName, lock.skills[pluginName], opts);
    const report = buildPerAgentReport({
      skill: pluginName,
      scope: enableResult.scope,
      action: enableResult.invoked ? "enabled" : "not-applicable",
      agents: installedAgents,
    });
    for (const line of report) console.log(`  ${dim(">")} ${line.line}`);
  }

  // Summary
  console.log(
    green(
      `\nInstalled ${bold(pluginName)} (${skills.length} skills, ${commands.length} commands) ` +
        `to ${locations.length} agent${locations.length === 1 ? "" : "s"}:\n`
    )
  );
  for (const loc of locations) {
    console.log(`  ${dim(">")} ${loc}`);
  }
  console.log(dim(`\nSHA: ${sha} | Version: ${pluginVersion}`));
  if (skills.length > 0) {
    console.log(dim(`Skills: ${skills.map((s) => `${pluginName}:${s.name}`).join(", ")}`));
  }

  // Report skill installs in a single batch (awaited to prevent process exit
  // race) — only for repos GitHub confirmed are public.
  const batch = skills.map((s) => ({ skillName: s.name, repoUrl: ownerRepo }));
  if (batch.length > 0 && !(await isPrivateOrUnknownRepo(owner, repo))) {
    await reportInstallBatch(batch).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export async function addCommand(
  source: string | undefined,
  opts: AddOptions
): Promise<void> {
  // 0839 T-010 / ADR-002 / F-001 — apply explicit `--tenant` to the process
  // env so every downstream API call (apiRequest -> buildRequestHeaders)
  // sees it, then ALWAYS restore the prior value on exit. The flag wins
  // over VSKILL_TENANT and config.json by virtue of being applied last;
  // `invalidateAuthCache` is called so the read-once-per-process cache
  // refreshes against the new env value. Tenant resolution beyond the
  // flag (env > config > auto-pick) is handled at the API layer + by
  // error surfacing on the response side (401/402 below).
  //
  // The try/finally is critical: process.env mutation MUST NOT leak across
  // in-process re-invocations (test harness, future composite command,
  // install-all loop). The finally arm restores the prior value
  // (or `delete`s if no value existed) so the next caller sees a clean
  // env, exactly as documented in ADR-002 ("flag is per-call, env var is
  // for CI").
  const priorTenantEnv = process.env.VSKILL_TENANT;
  const priorTenantHadValue = "VSKILL_TENANT" in process.env;
  const tenantOverrideApplied = !!(opts.tenant && opts.tenant.length > 0);
  if (tenantOverrideApplied) {
    process.env.VSKILL_TENANT = opts.tenant;
    // The API client may have cached a previous (null) tenant on import.
    // Invalidate so the new override takes effect on the very next call.
    try {
      const mod = await import("../api/client.js");
      mod.invalidateAuthCache();
    } catch {
      /* non-fatal — fresh CLI run hasn't cached anything yet */
    }
  }

  try {
    return await addCommandInner(source, opts);
  } finally {
    // 0839 F-001 — always restore the prior process.env.VSKILL_TENANT so
    // `--tenant` does not leak. Run unconditionally so any path that
    // mutated env (whether explicitly via opts.tenant or via a nested
    // helper, present or future) is also cleaned up. Skip when nothing
    // changed to avoid cache thrash.
    if (tenantOverrideApplied) {
      if (priorTenantHadValue) {
        process.env.VSKILL_TENANT = priorTenantEnv as string;
      } else {
        delete process.env.VSKILL_TENANT;
      }
      // Invalidate the cache once more so any subsequent in-process call
      // re-reads the (now-restored) env state instead of the override.
      try {
        const mod = await import("../api/client.js");
        mod.invalidateAuthCache();
      } catch {
        /* non-fatal */
      }
    }
  }
}

/** 1996: a name that several folders of the repository answer to names none of them. */
function refuseAmbiguous(owner: string, repo: string, skill: string, ref: string, paths: string[]): never {
  console.error(red(clashMessage(owner, repo, ref, paths.map((path) => ({ name: skill, path })))));
  return process.exit(1);
}

async function addCommandInner(
  source: string | undefined,
  opts: AddOptions
): Promise<void> {
  // Bulk repo mode: --repo with --all
  if (opts.repo && opts.all) {
    return installAllRepoPlugins(opts.repo, opts);
  }

  // Remote plugin mode: GitHub repo with --plugin
  if (opts.repo && opts.plugin) {
    try {
      return await installRepoPlugin(opts.repo, opts.plugin, opts);
    } catch (err) {
      console.error(red((err as Error).message));
      process.exit(err instanceof InstallRefusal ? err.exitCode : 1);
    }
  }

  // Plugin directory mode: local path with --plugin
  if (opts.pluginDir && opts.plugin) {
    return installPluginDir(opts.pluginDir, opts.plugin, opts);
  }

  // --plugin-dir without --plugin: explain what's needed and list what the
  // directory offers, instead of the misleading "provide a source" error.
  if (opts.pluginDir) {
    const names = listPluginDirPlugins(opts.pluginDir);
    console.error(
      red("--plugin-dir requires --plugin <name> to select which plugin to install.") +
        (names.length > 0
          ? `\nAvailable plugins in ${opts.pluginDir}: ${names.map((n) => bold(n)).join(", ")}`
          : dim(`\nNo plugins found in ${opts.pluginDir} (checked .claude-plugin/marketplace.json and plugins/).`))
    );
    process.exit(1);
    return;
  }

  // All other modes require source
  if (!source) {
    console.error(red("Please provide a source (owner/repo, URL, or local path)"));
    process.exit(1);
    return;
  }

  // Source + --plugin: treat source as repo, route to plugin install
  if (opts.plugin && source && !source.includes("://")) {
    const srcParts = source.split("/");
    if (srcParts.length === 2) {
      try {
        return await installRepoPlugin(source, opts.plugin, opts);
      } catch (err) {
        console.error(red((err as Error).message));
        process.exit(err instanceof InstallRefusal ? err.exitCode : 1);
      }
    }
  }

  // Skills.sh URL resolver — handle marketplace browse URLs
  if (source.includes("://")) {
    const skillsShResult = parseSkillsShUrl(source);
    if (isIncompleteParsed(skillsShResult)) {
      console.error(
        red("Incomplete skills.sh URL — expected /owner/toolkit/skill")
      );
      process.exit(1);
      return;
    }
    if (isCompleteParsed(skillsShResult)) {
      console.log(dim("Resolving skills.sh URL..."));
      // Resolve to owner/toolkit and install the specific skill
      source = `${skillsShResult.owner}/${skillsShResult.toolkit}`;
      opts.skill = skillsShResult.skill;
    }
  }

  // Normalize full GitHub URLs to owner/repo shorthand
  const parsed = parseGitHubSource(source);
  if (parsed) {
    // F1: a deep link (/tree/<ref>/<dir> or /blob/<ref>/.../SKILL.md) pins a
    // single skill — install ONLY that one instead of discovering the repo.
    if (parsed.skillPath !== undefined) {
      const skillName = parsed.skillPath
        ? parsed.skillPath.split("/").pop()
        : undefined;
      const subpath = parsed.skillPath
        ? `${parsed.skillPath}/SKILL.md`
        : "SKILL.md";
      return installSingleSkillLegacy(
        parsed.owner,
        parsed.repo,
        skillName,
        opts,
        subpath,
        undefined,
        parsed.ref,
      );
    }
    source = `${parsed.owner}/${parsed.repo}`;
  }

  // 0932: `owner/repo/skill@1.2.3` (also accepted here when called directly).
  const versionSplit = splitVersionSuffix(source);
  if (versionSplit.version) {
    source = versionSplit.source;
    opts.version = versionSplit.version;
  }
  if (opts.version && source.split("/").length !== 3) {
    console.error(red("--version needs owner/repo/skill, or a hosted private skill with --tenant."));
    return process.exit(1);
  }

  // GitHub mode: owner/repo or owner/repo/skill
  const parts = source.split("/");

  // 3-part format: owner/repo/skill-name → check marketplace first, then legacy
  if (parts.length === 3) {
    const [threeOwner, threeRepo, threeSkill] = parts;
    // 0932: a pinned version installs the commit the registry scanned for it.
    let pinnedRef: string | undefined;
    if (opts.version) {
      const pinned = await resolveRegistryVersionOrExit(threeOwner, threeRepo, threeSkill, opts.version);
      pinnedRef = await versionCommit(threeOwner, threeRepo, pinned);
      opts._pinnedVersion = pinned.version;
      console.log(dim(`Resolved ${threeOwner}/${threeRepo}/${threeSkill}@${pinned.version} to commit ${pinnedRef?.slice(0, 12)}`));
    }
    const detection = await detectMarketplaceRepo(threeOwner, threeRepo);
    if (detection.isMarketplace && detection.manifestContent) {
      // Direct plugin name match (e.g. owner/repo/pluginName)
      if (!pinnedRef && hasPlugin(threeSkill, detection.manifestContent)) {
        return installMarketplaceRepo(threeOwner, threeRepo, detection.manifestContent, opts, [threeSkill]);
      }
      // Skill-inside-plugin: search all plugins for a skill with this name
      const branch = pinnedRef ?? (await getDefaultBranch(threeOwner, threeRepo));
      const mktPlugins = getAvailablePlugins(detection.manifestContent);
      const found = new Map<string, string>(); // SKILL.md path -> plugin
      for (const plugin of mktPlugins) {
        // "./" (repo root) normalizes to "" — no leading slash in the subpath.
        // 0932: an object source points at another repo: skip it.
        const pluginPath = localPluginPath(plugin.source);
        if (pluginPath === null) continue;
        const subpath = `${pluginPath ? `${pluginPath}/` : ""}skills/${threeSkill}/SKILL.md`;
        if (found.has(subpath)) continue;
        const probeUrl = rawFileUrl(threeOwner, threeRepo, branch, subpath);
        if (await fetchOrAbsent(probeUrl, subpath)) found.set(subpath, plugin.name);
      }
      if (found.size > 1) return refuseAmbiguous(threeOwner, threeRepo, threeSkill, branch, [...found.keys()]);
      for (const [subpath, plugin] of found) {
        return installSingleSkillLegacy(threeOwner, threeRepo, threeSkill, opts, subpath, plugin, pinnedRef);
      }
    }

    // Try discovery to find actual skill path before falling back to hardcoded pattern
    const discovered = await discoverSkills(threeOwner, threeRepo, { ref: pinnedRef, descriptions: false });
    const matches = discovered.filter((s) => s.name === threeSkill);
    if (matches.length > 1) {
      return refuseAmbiguous(threeOwner, threeRepo, threeSkill, pinnedRef ?? (await getDefaultBranch(threeOwner, threeRepo)), matches.map((m) => m.path));
    }
    const discoveredMatch = matches[0];
    if (discoveredMatch) {
      return installSingleSkillLegacy(threeOwner, threeRepo, threeSkill, opts, discoveredMatch.path, undefined, pinnedRef);
    }

    // Fallback: discovery didn't find the skill — try hardcoded skills/{name}/SKILL.md
    return installSingleSkillLegacy(threeOwner, threeRepo, threeSkill, opts, undefined, undefined, pinnedRef);
  }

  if (parts.length !== 2) {
    // No slash → search registry and disambiguate
    return resolveViaSearch(source, opts);
  }

  const [owner, repo] = parts;

  // --skill flag: check marketplace first, then legacy single-skill mode
  if (opts.skill) {
    const detection = await detectMarketplaceRepo(owner, repo);
    if (detection.isMarketplace && detection.manifestContent && hasPlugin(opts.skill, detection.manifestContent)) {
      return installMarketplaceRepo(owner, repo, detection.manifestContent, opts, [opts.skill]);
    }
    return installSingleSkillLegacy(owner, repo, opts.skill, opts);
  }

  // Marketplace detection: check for .claude-plugin/marketplace.json
  // before running skill discovery (avoids unnecessary API calls)
  if (!opts.plugin) {
    const detection = await detectMarketplaceRepo(owner, repo);
    if (detection.isMarketplace && detection.manifestContent) {
      // 1996: the registry named one skill; the marketplace's other plugins are not it.
      if (opts._targetSkill) return addCommandInner(`${owner}/${repo}/${opts._targetSkill}`, { ...opts, _targetSkill: undefined });
      return installMarketplaceRepo(owner, repo, detection.manifestContent, opts);
    }
  }

  // Discovery mode: find all skills in the repo
  const discovered: DiscoveredSkill[] = (await discoverSkills(owner, repo, { onRefused: refuseUnsafeName })) || [];

  // Coming from the registry by name: only the skill of that name, or of the
  // older `<owner>-<repo>-<name>` form. 1996: never another one in its place.
  let candidates = discovered;
  if (opts._targetSkill) {
    const target = opts._targetSkill.toLowerCase();
    const named = (n: string): boolean => n.toLowerCase() === target || `${owner}-${repo}-${n}`.toLowerCase() === target;
    const exact = discovered.filter((s) => s.name === opts._targetSkill);
    candidates = exact.length > 0 ? exact : discovered.filter((s) => named(s.name));
    if (candidates.length === 0) {
      console.error(
        red(`Skill "${opts._targetSkill}" not found among ${discovered.length} skills in this repo.`) + "\n" +
        dim(`Available: ${discovered.map((s) => s.name).join(", ")}`) + "\n" +
        dim(`Use the exact name: vskill install ${owner}/${repo}/<skill-name>`)
      );
      return process.exit(1);
    }
    console.log(dim(`Auto-selected skill: ${candidates[0].name}`));
    delete opts._targetSkill;
  }

  if (discovered.length === 0) {
    // Fallback: discovery returned nothing — try root SKILL.md directly
    return installSingleSkillLegacy(owner, repo, undefined, opts);
  }

  // Detect agents
  const agents = requestedAgents(await detectInstalledAgents(), opts);
  if (!agents) return process.exit(1);

  // Interactive agent/scope/method selection
  const selections = await promptInstallOptions(agents, opts);
  const selectedAgents = selections.agents;
  if (selections.global) opts.global = true;
  if (!selections.symlink) opts.copy = true;

  // Compute project root ONCE for consistent lockfile + skill locations
  const projectRoot = safeProjectRoot();

  // Skill selection (multi-skill repos, when interactive)
  let selectedSkills = candidates;

  if (selectedSkills.length > 1 && isTTY() && !opts.yes) {
    const prompter = createPrompter();
    const skillIndices = await prompter.promptCheckboxList(
      selectedSkills.map((s) => ({ label: s.name, description: s.description, checked: true })),
      { title: "Select skills to install" },
    );
    selectedSkills = skillIndices.map((i) => selectedSkills[i]);

    if (selectedSkills.length === 0) {
      console.log(dim("No skills selected. Aborting."));
      return process.exit(0);
    }
  }

  // 1996: skills that would share one folder are refused, never installed over each other.
  const sourceBranch = await getDefaultBranch(owner, repo);
  const { kept, clashes } = splitSharedFolders(selectedSkills);
  selectedSkills = kept;
  for (const clash of clashes) {
    console.error(red(`  ${clashMessage(owner, repo, sourceBranch, clash)}`));
    raiseExitCode(1);
  }

  if (opts.dryRun) {
    printDryRunPlan(selectedSkills.map((s) => s.name), selectedAgents, opts);
    return;
  }

  // 0894: resolve the commit ONCE; SKILL.md, bundle and lockfile all use it.
  const sourceCommitSha = await getBranchHeadSha(owner, repo, sourceBranch);

  // 1996: several skills land side by side. Fetch and scan them first, so
  // they are gated together (sibling-gate.ts); each install below reuses its
  // folder when it reads the same commit.
  const siblingBundles = selectedSkills.length > 1
    ? await prepareSiblingSkills(owner, repo, selectedSkills, sourceCommitSha || sourceBranch, !!opts.force)
    : new Map<string, SiblingSkill | UnreadSkill>();
  if (siblingBundles === null) return process.exit(1);

  // Install selected skills
  const results: SkillInstallResult[] = clashes.flat().map((s) => ({ skillName: s.name, installed: false, verdict: "NAME_COLLISION" }));
  for (const skill of selectedSkills) {
    console.log(dim(`\nInstalling skill: ${bold(skill.name)}...`));
    try {
      const result = await installOneGitHubSkill(
        owner, repo, skill.name, skill.rawUrl, opts, selectedAgents, projectRoot, skill.agentRawUrls, skill.path,
        sourceCommitSha || sourceBranch, siblingBundles.get(skill.name),
      );
      results.push(result);
    } catch (err) {
      console.error(red(`  Unexpected error installing "${skill.name}": ${(err as Error).message}`));
      results.push({ skillName: skill.name, installed: false, verdict: "ERROR" });
    }
  }

  // Update lockfile (global → ~/.agents/, project → project root).
  // 0743: delegated to buildGitHubInstallLockEntry so `sourceRepoUrl` and
  // `sourceSkillPath` are persisted alongside the legacy `source` string.
  const lockDir = lockfileRoot(opts);
  const anyInstalled = results.some((r) => r.installed);
  const lock = anyInstalled ? ensureLockfile(lockDir) : { skills: {} } as ReturnType<typeof ensureLockfile>;
  for (const r of results) {
    if (r.installed && r.sha) {
      lock.skills[r.skillName] = lockEntryFor(r.skillName, buildGitHubInstallLockEntry({
        version: r.version || "1.0.0",
        versionDeclared: r.versionDeclared,
        sha: r.sha,
        owner,
        repo,
        sourceSkillPath: r.sourceSkillPath ?? null,
        branch: sourceBranch,
        commitSha: r.commitSha ?? sourceCommitSha,
        pluginName: pluginNameFromSkillPath(r.sourceSkillPath),
        global: !!opts.global,
        files: r.files,
        tier: r.tier ?? "UNSCANNED",
        bundleSha: r.bundleSha,
      }), r.agentIds ?? [], lock.skills[r.skillName], opts);
      releaseFolders(r.skillName, lock, r.owners, r.tier ?? "UNSCANNED");
    }
  }
  lock.agents = [...new Set([...(lock.agents || []), ...results.flatMap((r) => r.agentIds ?? [])])];
  if (anyInstalled) writeLockfile(lock, lockDir);

  // Summary
  const installedCount = results.filter((r) => r.installed).length;
  console.log(green(`\nInstalled ${bold(String(installedCount))} of ${results.length} skills:\n`));
  for (const r of results) {
    const icon = r.installed ? green("✓") : red("✗");
    const scoreTag = r.score != null ? ` ${r.score}/100` : "";
    const detail = r.installed
      ? dim(`(${r.verdict}${scoreTag})`)
      : red(`(${r.verdict}${scoreTag})`);
    console.log(`  ${icon} ${r.skillName} ${detail}`);
  }
  // Batch report all installed skills (awaited to prevent process exit race)
  const discoveredBatch = results
    .filter((r) => r.installed)
    .map((r) => ({ skillName: r.skillName, repoUrl: `${owner}/${repo}` }));
  if (discoveredBatch.length > 0 && !(await isPrivateOrUnknownRepo(owner, repo))) {
    await reportInstallBatch(discoveredBatch).catch(() => {});
  }
  const forceRecoverable = results.some(
    (r) => !r.installed && ["FAIL", "CONCERNS", "BLOCKED", "REJECTED", "SECURITY_FAIL"].includes(r.verdict),
  );
  if (forceRecoverable) {
    console.log(dim("\nUse --force to install skills that failed security checks."));
  }
  if (results.some((r) => !r.installed && r.verdict === "UNVERIFIED")) {
    console.log(dim("Use --allow-unverified to install skills verified-skill.com has no verdict for (local scan only)."));
  }
  // 1996: a skill that did not install makes the run fail like a single
  // install would: 1 for any refusal or error, 3 when every one is unverified.
  for (const r of results) if (!r.installed) raiseExitCode(r.verdict === "UNVERIFIED" ? UNVERIFIED_EXIT_CODE : 1);

  // Post-install hint: check if other installed skills have updates (T-011/T-012/T-013)
  const { postInstallHint } = await import("./outdated.js");
  await postInstallHint(lock, lockDir, results.map((r) => r.skillName));
}

// ---------------------------------------------------------------------------
// Search result display helpers (used by install recommendation fallback)
// ---------------------------------------------------------------------------

function formatSearchResultId(r: SkillSearchResult): string {
  const displayName = r.skillSlug || r.name.split("/").pop() || r.name;
  const publisher = r.ownerSlug && r.repoSlug
    ? `${r.ownerSlug}/${r.repoSlug}`
    : extractSearchBaseRepo(r.repoUrl);
  return publisher ? `${publisher}/${displayName}` : displayName;
}

function formatSearchUrl(r: SkillSearchResult): string {
  if (r.ownerSlug && r.repoSlug && r.skillSlug) {
    return `https://verified-skill.com/skills/${encodeURIComponent(r.ownerSlug)}/${encodeURIComponent(r.repoSlug)}/${encodeURIComponent(r.skillSlug)}`;
  }
  const parts = r.name.split("/");
  if (parts.length === 3) {
    return `https://verified-skill.com/skills/${parts.map(encodeURIComponent).join("/")}`;
  }
  const base = extractSearchBaseRepo(r.repoUrl);
  if (base) {
    const sn = r.name.split("/").pop() || r.name;
    return `https://verified-skill.com/skills/${base.split("/").map(encodeURIComponent).join("/")}/${encodeURIComponent(sn)}`;
  }
  return `https://verified-skill.com/skills/${encodeURIComponent(r.name)}`;
}

function formatSearchBadge(certTier: string | undefined, trustTier: string | undefined): string {
  if (certTier === "CERTIFIED") return green("\u2713 certified");
  if (certTier === "VERIFIED") return cyan("\u2713 verified");
  switch (trustTier) {
    case "T4": return green("\u2713 certified");
    case "T3": return cyan("\u2713 verified");
    case "T2": return yellow("~ pending");
    case "T1": return dim("~ unreviewed");
    default: return dim("~ unreviewed");
  }
}

function extractSearchBaseRepo(repoUrl: string | undefined): string | null {
  if (!repoUrl) return null;
  const match = repoUrl.match(/([^/]+\/[^/]+?)(?:\/tree\/|\.git|$)/);
  return match ? match[1] : null;
}

// ---------------------------------------------------------------------------
// Search-first disambiguation — resolve flat name via search API
// ---------------------------------------------------------------------------

async function resolveViaSearch(
  flatName: string,
  opts: AddOptions,
): Promise<void> {
  let results: import("../api/client.js").SkillSearchResult[];
  try {
    const response = await searchSkills(flatName);
    results = response.results;
  } catch (err) {
    // Search API failed — fall back to existing direct lookup behavior
    console.warn(`[vskill] Search API unavailable: ${err instanceof Error ? err.message : String(err)}`);
    console.log(
      yellow("Tip: Prefer owner/repo format for direct GitHub installs.")
    );
    return installFromRegistry(flatName, opts);
  }

  const ranked = rankSearchResults(results, flatName);
  const installable = ranked.filter(
    (r) => !r.isBlocked && r.ownerSlug && r.repoSlug && r.skillSlug,
  );

  // Zero installable results
  if (installable.length === 0) {
    // Display whatever results we have (blocked with labels)
    if (ranked.length > 0) {
      console.log(bold(`\nSearch results for "${flatName}":\n`));
      for (const r of ranked) {
        console.log(formatResultLine(r));
        console.log();
      }
    }
    console.error(
      red(`No installable skills found matching "${flatName}".\n`) +
        dim(`Try ${cyan(`vskill find ${flatName}`)} for a broader search, or `) +
        dim(`use ${cyan("owner/repo/skill")} for exact installs.`)
    );
    process.exit(1);
    return;
  }

  // 0932: auto-install only an exact skill-slug match (unique); a fuzzy hit
  // (sw-do -> inbox-sweep) is never installed without the user choosing it.
  const pick = pickShortName(installable, flatName, opts);
  if (pick.kind === "pick") {
    const r = pick.result;
    console.log(dim(`${opts.yes ? "Auto-selecting exact match" : "Found"}: ${formatSkillId(r)}`));
    return addCommand(`${r.ownerSlug}/${r.repoSlug}/${r.skillSlug}`, opts);
  }

  // Several (or only fuzzy) matches — display them
  console.log(bold(`\nMultiple skills match "${flatName}":\n`));
  for (const r of ranked) {
    console.log(formatResultLine(r));
    console.log();
  }

  // --yes or non-TTY: list the candidates and exit
  if (opts.yes || !isTTY()) {
    const exactNote = pick.candidates.length > 0 && pick.candidates.every((r) => r.skillSlug?.toLowerCase() === flatName.toLowerCase())
      ? `Several repos publish "${flatName}". `
      : `No skill is named exactly "${flatName}". `;
    console.error(
      red("Ambiguous match. ") + dim(exactNote) + "\n" +
        dim("Candidates:\n") +
        pick.candidates.map((r) => `  ${r.ownerSlug}/${r.repoSlug}/${r.skillSlug}`).join("\n") + "\n" +
        dim(`Specify the exact skill: ${cyan(`vskill install owner/repo/skill`)}`)
    );
    process.exit(1);
    return;
  }

  // TTY: interactive prompt — only installable results are selectable
  const choices = installable.map((r) => ({
    label: formatSkillId(r),
    hint: getTrustBadge(r.certTier, r.trustTier).replace(/\x1b\[[0-9;]*[A-Za-z]/g, "") || undefined,
  }));

  const prompter = createPrompter();
  const selected = await prompter.promptChoice("Select a skill to install:", choices);
  const chosen = installable[selected];
  const fullPath = `${chosen.ownerSlug}/${chosen.repoSlug}/${chosen.skillSlug}`;
  return addCommand(fullPath, opts);
}

// ---------------------------------------------------------------------------
// Registry name install — look up skill by name, install from content
// ---------------------------------------------------------------------------

async function installFromRegistry(
  skillName: string,
  opts: AddOptions,
): Promise<void> {
  const unsafeName = unsafeSegment(skillName); // the typed name becomes the install folder
  if (unsafeName) { console.error(red(`Refusing skill name ${JSON.stringify(skillName)}: it ${unsafeName}.`)); return process.exit(1); }
  const spin = spinner("Looking up skill in registry");
  let detail: Awaited<ReturnType<typeof getSkill>>;

  try {
    detail = await getSkill(skillName);
    spin.stop(green(`Found: ${detail.name} by ${detail.author}`));

    // Display trust tier and score if available
    if (detail.trustTier) {
      const trustLabel = getTrustLabel(detail.trustTier);
      const trustColor = detail.trustTier === "T0" ? red
        : detail.trustTier === "T1" ? yellow
        : green;
      console.log(
        `${bold("Registry trust (name only, not this folder):")} ${trustColor(`${detail.trustTier} (${trustLabel})`)}` +
          (detail.trustScore != null ? ` ${dim(`score ${detail.trustScore}/100`)}` : "")
      );

      // T0 (blocked): require --force
      if (detail.trustTier === "T0" && !opts.force) {
        console.error(red(bold("\n  BLOCKED: This skill has trust tier T0 (blocked)")));
        console.error(dim("  Use --force to override (NOT recommended)"));
        process.exit(1);
      }

      // T1 (unscanned): amber warning
      if (detail.trustTier === "T1") {
        console.log(yellow("  Warning: Unverified skill (T1 -- no scan results)"));
      }
    }
  } catch (lookupErr) {
    spin.stop();

    // 0839 T-010 — surface auth + entitlement failures from the platform
    // (apiRequest annotates errors with .status and .parsedBody). These
    // are NOT "skill not found" misses; we must NOT swallow them into the
    // search-suggestion fallback.
    const e = lookupErr as Error & {
      status?: number;
      parsedBody?: { upgradeUrl?: string; message?: string };
    };

    if (e.status === 401) {
      // AC-US1-04 — anonymous or expired token. Do NOT clear the keychain
      // (only `auth logout` does that); the token may simply have expired
      // server-side, and the user should refresh, not lose their config.
      console.error(
        red(`Authentication required for "${skillName}".`) +
          "\n" +
          dim("Run `vskill auth login` to sign in."),
      );
      process.exit(1);
    }
    if (e.status === 402) {
      // AC-US1-05 / AC-US2-04 — entitlement gate; the platform returns 402
      // with `{ upgradeUrl, message }` so the CLI can deep-link the user
      // straight to the right purchase page.
      const upgradeUrl = e.parsedBody?.upgradeUrl;
      const message =
        e.parsedBody?.message ?? "This skill requires a paid plan.";
      console.error(red(`${message}`));
      if (upgradeUrl) {
        console.error(dim(`Upgrade: ${cyan(upgradeUrl)}`));
      }
      process.exit(1);
    }
    if (e.status === 403) {
      // Membership/scope failure — different from 401. Print verbatim so
      // the platform's message reaches the user (e.g. "skill found in 2
      // tenants — pass --tenant <slug>").
      const msg = e.parsedBody?.message ?? e.message;
      console.error(red(msg));
      process.exit(1);
    }

    // 1996: a rate limit or an outage does not mean the skill is not there.
    if (e.status === 429 || (e.status !== undefined && e.status >= 500)) {
      console.error(red(`Could not look up "${skillName}" (HTTP ${e.status}${e.status === 429 ? ", rate limited" : ""}). Try again later.`));
      return process.exit(1);
    }

    // Skill not in registry — check blocklist before showing generic "not found"
    const safety = await checkInstallSafety(skillName);
    if (safety.blocked) {
      printBlockedError(safety.entry!);
      process.exit(1);
    }

    // Search for matching skills and show recommendations
    try {
      const response = await searchSkills(skillName, { limit: 5 });
      const results = response.results
        .filter((r) => !r.isBlocked)
        .sort((a, b) => {
          const certRank = (t: string | undefined) => t === "CERTIFIED" ? 0 : t === "VERIFIED" ? 1 : 2;
          const certDiff = certRank(a.certTier) - certRank(b.certTier);
          if (certDiff !== 0) return certDiff;
          return (b.githubStars ?? 0) - (a.githubStars ?? 0);
        });

      if (results.length > 0) {
        console.error(
          red(`Skill "${skillName}" not found as an exact registry name.\n`)
        );
        console.log(bold("Did you mean:\n"));
        for (const r of results) {
          const skillId = formatSearchResultId(r);
          const stars = r.githubStars ?? 0;
          const starsStr = `\u2605${formatInstalls(stars)}`;
          const badge = formatSearchBadge(r.certTier, r.trustTier);
          console.log(`  ${bold(skillId)}  ${dim(starsStr)}${badge ? "  " + badge : ""}`);
          const url = formatSearchUrl(r);
          console.log(`  ${link(url, cyan(url))}`);
          console.log();
        }
        const top = results[0];
        const topId = formatSearchResultId(top);
        console.log(dim("Install with exact name:"));
        console.log(cyan(`  npx vskill install ${topId}\n`));
        process.exit(1);
        return;
      }
    } catch (err) {
      // Search also failed — fall through to generic error
      console.warn(`[vskill] Could not fetch suggestions for "${skillName}": ${err instanceof Error ? err.message : String(err)}`);
    }

    console.error(
      red(`Skill "${skillName}" not found in registry.\n`) +
        dim(`Use ${cyan("owner/repo")} for GitHub installs, or `) +
        dim(`${cyan("vskill find <query>")} to search.`)
    );
    process.exit(1);
    return;
  }

  if (!detail.content) {
    // Registry doesn't serve content inline — fall back to GitHub install
    let ownerRepo: string | undefined;
    if (detail.repoUrl) {
      const match = detail.repoUrl.match(/github\.com\/([^/]+\/[^/]+?)(?:\.git)?(?:\/|$)/);
      if (match) ownerRepo = match[1];
    }
    if (!ownerRepo) {
      console.error(
        red(`Skill found but content not available and no source repo.\n`) +
          dim(`Use ${cyan("owner/repo")} for GitHub installs.`)
      );
      process.exit(1);
      return;
    }

    // If registry knows the plugin name, use plugin install path
    if (detail.pluginName && ownerRepo) {
      console.log(dim(`Registry has no inline content — installing plugin ${detail.pluginName} from GitHub (${ownerRepo})...`));
      try {
        return await installRepoPlugin(ownerRepo, detail.pluginName, opts);
      } catch (err) {
        console.error(red((err as Error).message));
        process.exit(err instanceof InstallRefusal ? err.exitCode : 1);
      }
    }

    console.log(dim(`Registry has no inline content — installing from GitHub (${ownerRepo})...`));
    const tipCmd = detail.pluginName
      ? `vskill install ${ownerRepo} --plugin ${detail.pluginName}`
      : `vskill install ${ownerRepo}`;
    console.log(yellow(`Tip: Next time use: ${tipCmd}`));
    return addCommand(ownerRepo, { ...opts, _targetSkill: detail.name.split("/").pop() || skillName });
  }

  const content = detail.content;

  // Blocklist + rejection check
  const safety = await checkInstallSafety(skillName, undefined, detail.repoUrl);
  if (safety.blocked && !opts.force) {
    printBlockedError(safety.entry!);
    process.exit(1);
  }
  if (safety.blocked && opts.force) {
    printBlockedWarning(safety.entry!);
  }
  if (safety.rejected) {
    printRejectedWarning(safety.rejection!);
  }
  if (safety.tainted) {
    printTaintedWarning(skillName, safety.taintReason);
  }

  // Tier 1 scan
  console.log(dim("\nRunning security scan..."));
  const scanResult = runTier1Scan(content);
  printDeprecationsIn(content, skillName); // 1486: name the replacement

  const verdictColor =
    scanResult.verdict === "PASS"
      ? green
      : scanResult.verdict === "CONCERNS"
        ? yellow
        : red;

  console.log(
    `${bold("Score:")} ${verdictColor(String(scanResult.score))}/100  ` +
      `${bold("Verdict:")} ${verdictColor(scanResult.verdict)}\n`
  );

  // A hard-fail finding refuses (exit 1 unless --force). Other HIGH or
  // CRITICAL findings need a verdict for a Git tree, which inline registry
  // content does not carry: unverified content (install-trust.ts).
  const registryGate = gateBundle({ "SKILL.md": content }, { force: !!opts.force });
  const registryRefusal = reportBundleGate(registryGate, skillName);
  if (registryRefusal) {
    console.error(red(`\n${registryRefusal}`));
    process.exit(1);
  }
  // --force overrides hard-fail findings only, never the unverified decision.
  // Unless the content is inert, it needs a yes or --allow-unverified.
  {
    const registryArgs = {
      owner: "registry", repo: "inline", skillName, label: skillName, privateRepo: true,
      force: !!opts.force, allowUnverified: !!opts.allowUnverified, yes: !!opts.yes,
    };
    const inline = { state: "unverified", why: "inline registry content is not tied to a verified Git tree" } as const;
    if ((await settleBundle(registryArgs, inline, registryGate)) === "blocked") {
      return process.exit(UNVERIFIED_EXIT_CODE);
    }
  }

  // Detect installed agents and apply --agent filter
  const agents = requestedAgents(await detectInstalledAgents(), opts);
  if (!agents) return process.exit(1);

  // Interactive agent/scope selection
  const selections = await promptInstallOptions(agents, opts);
  const selectedAgents = selections.agents;
  if (selections.global) opts.global = true;

  // Compute project root for consistent lockfile + skill locations
  const projectRoot = safeProjectRoot();

  // Install to each agent
  const sha = computeSha(content);

  if (opts.dryRun) {
    printDryRunPlan([skillName], selectedAgents, opts);
    return;
  }

  const processedContent = ensureFrontmatter(content, skillName);
  uniqueInstallBases(opts, selectedAgents); // refuses before any write
  const { owners, refusal: owned } = ownedFolders(opts, selectedAgents, readLockfile(lockfileRoot(opts)), skillName, `registry:${skillName}`, [{ name: skillName }]);
  if (owned) throw new InstallRefusal(owned, 1);
  const { installed: installedAgents, locations } = installPerBase(selectedAgents, (a) => resolveInstallBase(opts, a), (baseDir) => {
    const skillDir = join(baseDir, skillName);
    writePluginSkill(baseDir, skillDir, processedContent);
    return skillDir;
  });
  if (locations.length === 0) throw notInstalledAnywhere(skillName);

  // Update lockfile (global → ~/.agents/, project → project root)
  const lockDir = lockfileRoot(opts);
  const lock = ensureLockfile(lockDir);
  const { version: registryVersion, declared: registryDeclared } = resolveLockVersion(content, detail.version);
  const tierDecision = await decideRegistryTier(skillName, content);
  printTierDecision(skillName, tierDecision);
  lock.skills[skillName] = lockEntryFor(skillName, {
    version: registryVersion,
    ...(registryDeclared ? {} : { versionDeclared: false }),
    sha,
    tier: tierDecision.tier,
    installedAt: new Date().toISOString(),
    source: `registry:${skillName}`,
    scope: opts.global ? "user" : "project",
    files: ["SKILL.md"],
    bundleSha: computeBundleSha({ "SKILL.md": content }),
  }, agentIds(installedAgents), lock.skills[skillName], opts);
  releaseFolders(skillName, lock, owners, tierDecision.tier);
  lock.agents = [...new Set([...(lock.agents || []), ...installedAgents.map((a: { id: string }) => a.id)])];
  writeLockfile(lock, lockDir);

  console.log(green(`\nInstalled ${bold(skillName)} to ${locations.length} agent${locations.length === 1 ? "" : "s"}:\n`));
  for (const loc of locations) {
    console.log(`  ${dim(">")} ${loc}`);
  }
  console.log(dim(`\nSHA: ${sha} | Version: ${detail.version || "0.0.0"}`));
  await reportInstall(detail.name || skillName, detail.repoUrl).catch(() => {});
}

// ---------------------------------------------------------------------------
// Legacy single-skill install (preserves original behavior exactly)
// ---------------------------------------------------------------------------

async function installSingleSkillLegacy(
  owner: string,
  repo: string,
  skill: string | undefined,
  opts: AddOptions,
  skillSubpathOverride?: string,
  pluginNamespace?: string,
  refOverride?: string,
): Promise<void> {
  const skillName = skill || repo; // blocklist + rejection check BEFORE fetching (prevents misleading 404)
  if (refuseUnsafeName(skillName, skillSubpathOverride)) return process.exit(1);
  const repoUrl = `https://github.com/${owner}/${repo}`;
  const safety = await checkRepoInstallSafety(skillName, owner, repo);
  if (safety.blocked && !opts.force) {
    printBlockedError(safety.entry!);
    process.exit(1);
  }
  if (safety.blocked && opts.force) {
    printBlockedWarning(safety.entry!);
  }
  if (safety.rejected) {
    printRejectedWarning(safety.rejection!);
  }
  if (safety.tainted) {
    printTaintedWarning(skillName, safety.taintReason);
  }

  // Check if the repo exists before attempting to fetch SKILL.md
  const repoExists = await checkRepoExists(owner, repo);
  if (!repoExists) {
    console.error(
      red(`Repository ${owner}/${repo} does not exist on GitHub.`) + "\n" +
      dim(`Hint: To search by name, use: vskill install ${skill || repo}`)
    );
    return process.exit(1);
  }

  const branch = refOverride || (await getDefaultBranch(owner, repo));
  // Candidate subpaths: explicit override wins; otherwise try the conventional
  // skills/{name}/ layout first, then root-level {name}/ (e.g. higgsfield-ai/skills).
  const subpathCandidates = skillSubpathOverride
    ? [skillSubpathOverride]
    : skill
      ? [`skills/${skill}/SKILL.md`, `${skill}/SKILL.md`]
      : ["SKILL.md"];

  // A ref the user gave wins. Otherwise a public skill the registry approved
  // reads its newest approved version's commit; the branch stays the lock's.
  const privateRepo = await isPrivateOrUnknownRepo(owner, repo);
  const pin = await resolveDefaultPin(owner, repo, skillName, privateRepo);
  const approved = refOverride ? null : pin.approved;
  const overVerified = (forAgents?: readonly AgentDefinition[], newScope = true): string | null => {
    if (refOverride) return null;
    const installed = approvedCopyAt(opts, forAgents ?? [], skillName, `github:${owner}/${repo}`);
    // Asked again once the agents are known: only for a copy not looked at yet.
    if (forAgents && (!installed || (!newScope && installed.key === skillName))) return null;
    return refuseOverVerified(owner, repo, skillName, privateRepo, pin, installed, !!opts.allowUnverified);
  };
  const refusedOver = overVerified();
  if (refusedOver) {
    console.error(red(refusedOver));
    return process.exit(1);
  }
  let skillSubpath = subpathCandidates[0];
  let content: string | undefined;
  let pinnedCommit: string | undefined;
  if (approved) {
    for (const candidate of subpathCandidates) {
      const approvedText = await readTextOrAbsent(rawFileUrl(owner, repo, approved.gitSha!, candidate), candidate);
      if (approvedText !== null) {
        content = approvedText;
        skillSubpath = candidate;
        pinnedCommit = approved.gitSha!;
        printDefaultPin(skillName, approved);
        break;
      }
    }
    if (!pinnedCommit) {
      console.error(red(approvedCommitMissing(owner, repo, approved, subpathCandidates[0])));
      return process.exit(1);
    }
  } else if (refOverride && !opts._pinnedVersion) {
    console.log(dim(`Reading ${refOverride} as given; it is VERIFIED only if its folder matches an approved bundle.`));
  }
  // 0932: a full commit sha (a pinned registry version) needs no lookup.
  const sourceCommitSha =
    pinnedCommit ?? (/^[0-9a-f]{40}$/i.test(branch) ? branch : await getBranchHeadSha(owner, repo, branch));
  // 0894: SKILL.md, the bundle and the lockfile all read this one commit.
  const contentRef = sourceCommitSha || branch;

  // Fetch SKILL.md — first candidate that exists wins
  for (let i = 0; content === undefined && i < subpathCandidates.length; i++) {
    const candidate = subpathCandidates[i];
    const candidateUrl = rawFileUrl(owner, repo, contentRef, candidate);
    const isLast = i === subpathCandidates.length - 1;
    if (isLast) {
      content = await fetchSkillContent(candidateUrl);
      skillSubpath = candidate;
      break;
    }
    const text = await readTextOrAbsent(candidateUrl, candidate);
    if (text !== null) {
      content = text;
      skillSubpath = candidate;
      break;
    }
  }
  if (content === undefined) return process.exit(1);

  // Platform security check. Skipped for private repos: the registry looks
  // skills up by name, so it would leak the name and could match an
  // unrelated public skill. An unverified answer is settled after the
  // whole-bundle scan below.
  const gateArgs = {
    owner, repo, skillName, privateRepo, force: !!opts.force, allowUnverified: !!opts.allowUnverified, yes: !!opts.yes,
  };
  const rawPlatform = await platformSecurityVerdict(gateArgs);
  const platform = withCoverage(rawPlatform, uncoveredCommit(pin, sourceCommitSha));
  if (platform.state === "blocked") return process.exit(1);

  // Run tier1 scan
  console.log(dim("\nRunning security scan..."));
  const scanResult = runTier1Scan(content);
  printDeprecationsIn(content, skillName); // 1486: name the replacement

  const verdictColor =
    scanResult.verdict === "PASS"
      ? green
      : scanResult.verdict === "CONCERNS"
        ? yellow
        : red;

  console.log(
    `${bold("Score:")} ${verdictColor(String(scanResult.score))}/100  ` +
      `${bold("Verdict:")} ${verdictColor(scanResult.verdict)}\n`
  );

  if (scanResult.findings.length > 0) {
    console.log(
      dim(
        `Found ${scanResult.findings.length} issue${scanResult.findings.length === 1 ? "" : "s"}: ` +
          `${scanResult.criticalCount} critical, ${scanResult.highCount} high, ${scanResult.mediumCount} medium`
      )
    );
  }

  // Only a hard-fail finding in SKILL.md refuses here (exit 1 unless
  // --force). Other findings are decided with the whole bundle below: they
  // install when verified-skill.com approved this exact folder, and are
  // otherwise unverified content (install-trust.ts settleBundle).
  const skillMdHardFail = hardFailIds(scanResult.findings);
  if (skillMdHardFail.length > 0 && !opts.force) {
    console.error(
      red(`\nScan FAILED (${skillMdHardFail.join(", ")}). Refusing to install.\n`) +
        dim("Use --force to install anyway (not recommended).")
    );
    process.exit(1);
  }
  if (skillMdHardFail.length > 0 && opts.force) {
    console.log(yellow("\n--force: installing despite FAIL verdict.\n"));
  }

  // Detect installed agents and apply --agent filter
  const agents = requestedAgents(await detectInstalledAgents(), opts);
  if (!agents) return process.exit(1);

  // Interactive agent/scope selection
  const selections = await promptInstallOptions(agents, opts);
  const selectedAgents = selections.agents;
  // 1996: the prompt can move the install to the user level, which has its own lockfile.
  const newScope = !!selections.global && !opts.global;
  if (newScope) opts.global = true;
  if (!selections.symlink) opts.copy = true;
  const refusedCopy = overVerified(selectedAgents, newScope);
  if (refusedCopy) {
    console.error(red(refusedCopy));
    return process.exit(1);
  }

  if (opts.dryRun) {
    printDryRunPlan([skillName], selectedAgents, opts);
    if (platform.state === "unverified") {
      console.log(dim(`Unverified (${platform.why}); a real install decides on the whole-bundle scan.`));
    }
    return;
  }

  // 0894: the complete skill folder — every nested file, binaries as bytes,
  // exec bits kept — read from the same commit, scanned, never truncated; not
  // downloaded for --dry-run.
  const prepared = await prepareGitHubSkillBundle({
    owner,
    repo,
    ref: contentRef,
    skillMdPath: skillSubpath,
    force: !!opts.force,
    skillMd: content,
    label: skillName,
  });
  if (!prepared.ok) {
    console.error(red(`\n${prepared.message}`));
    return process.exit(1);
  }
  const settleOpts = {
    executables: prepared.bundle.executables,
    treeHash: prepared.treeHash,
    treeHashGap: prepared.treeHashGap,
    lookup: pin.lookup,
    platformOk: platformClean(rawPlatform),
  };
  const settled = await settleBundle(gateArgs, platform, prepared.gate, settleOpts);
  if (settled === "blocked") return process.exit(UNVERIFIED_EXIT_CODE);
  const bundle = prepared.bundle;
  const lockBefore = readLockfile(lockfileRoot(opts));
  const { owners, refusal: owned } = ownedFolders(opts, selectedAgents, lockBefore, skillName, `github:${owner}/${repo}`, [
    { name: skillName, bundleSha: prepared.bundleSha, files: bundle.fileList },
  ], true);
  if (owned) {
    console.error(red(owned));
    return process.exit(1);
  }
  const previousFiles = earlierFiles(lockBefore?.skills, skillName, skillName, owners);

  // Install to each agent using canonical installer (flat directory). A
  // plugin skill keeps `name:` equal to its folder: Codex and the Agent Skills
  // spec ignore a namespaced `plugin/skill` name. A matching name is left
  // untouched (no-touch principle).
  let installContent = pluginNamespace
    ? ensureFrontmatter(content, skillName, true)
    : content;
  // A pinned install records the registry's version; a release published
  // without bumping its SKILL.md would otherwise leave the file naming an
  // older one beside a lock that names this one (as update does since 0765).
  // The lock sha stays the downloaded content's.
  if (opts._pinnedVersion && extractFrontmatterVersion(installContent) !== opts._pinnedVersion) {
    try {
      installContent = setFrontmatterVersion(installContent, opts._pinnedVersion);
    } catch {
      // A frontmatter the narrow writer will not edit keeps its own version.
    }
  }
  const sha = computeSha(content);
  const projectRoot = safeProjectRoot();

  // F9: dispatch through the shared per-agent mechanism so Tier-2 agents get
  // their real format-transformed artifact (cursor → .cursor/rules/<name>.mdc,
  // windsurf → rules/<name>.md, copilot → instructions, aider → conventions +
  // conf.yml) instead of a dead-letter skills/<name>/SKILL.md. Tier-1 agents
  // keep the canonical symlink/copy store + claude-code COPY_FALLBACK.
  const { written: locations, installed: installedAgents } = installWatched(opts, {
    skillName,
    rawContent: installContent,
    agents: selectedAgents,
    scope: opts.global ? "user" : "project",
    projectRoot,
    copy: !!opts.copy,
    bundleFiles: Object.keys(bundle.files).length > 0 ? bundle.files : undefined,
    bundleExecutables: bundle.executables,
    previousFiles,
  }, owners, bundle.fileList);

  // Update lockfile (global → ~/.agents/, project → project root).
  // 0743: persist `sourceSkillPath` from the locally-derived `skillSubpath`
  // so the studio detail-header anchor opens the correct file on GitHub
  // (no more 404s on `/blob/HEAD/SKILL.md` for nested-layout repos).
  const lockDir = lockfileRoot(opts);
  const lock = ensureLockfile(lockDir);
  const { version: ghVersion, declared: ghDeclared } = resolveLockVersion(
    content,
    opts._pinnedVersion ?? (pinnedCommit && !extractFrontmatterVersion(content) ? approved?.version : undefined),
  );
  const tierDecision = await decideRegistryTier(`${owner}/${repo}/${skillName}`, content, {
    privateRepo, treeHash: prepared.treeHash, lookup: pin.lookup, approved: approvedTree(prepared.gate, settleOpts) !== null,
  });
  printTierDecision(skillName, tierDecision);
  lock.skills[skillName] = lockEntryFor(skillName, buildGitHubInstallLockEntry({
    version: ghVersion,
    versionDeclared: ghDeclared,
    sha,
    owner,
    repo,
    sourceSkillPath: skillSubpath,
    branch,
    refExplicit: !!refOverride && !opts._pinnedVersion,
    commitSha: sourceCommitSha,
    pluginName: pluginNamespace ?? pluginNameFromSkillPath(skillSubpath),
    global: !!opts.global,
    files: bundle.fileList,
    tier: tierDecision.tier,
    bundleSha: prepared.bundleSha,
  }), agentIds(installedAgents), lock.skills[skillName], opts);
  releaseFolders(skillName, lock, owners, tierDecision.tier);
  if (opts._pinnedVersion) lock.skills[skillName].pinnedVersion = opts._pinnedVersion;
  lock.agents = [...new Set([...(lock.agents || []), ...installedAgents.map((a: { id: string }) => a.id)])];
  writeLockfile(lock, lockDir);

  // Phone home (awaited to prevent process exit race) — public repos only.
  if (!(await isPrivateOrUnknownRepo(owner, repo))) {
    await reportInstall(skillName, `${owner}/${repo}`).catch(() => {});
  }

  // Print summary
  const method = installMethodLabel(locations, !!opts.copy);
  console.log(green(`\nInstalled ${bold(skillName)} (${method}) to ${locations.length} agent${locations.length === 1 ? "" : "s"}:\n`));
  for (const loc of locations) {
    console.log(`  ${dim(">")} ${loc}`);
  }
  console.log(dim(`\nSHA: ${sha}`));
}
