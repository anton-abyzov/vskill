// ---------------------------------------------------------------------------
// vskill.lock schema
// ---------------------------------------------------------------------------

export interface SkillLockEntry {
  version: string;
  sha: string;
  /**
   * Hash of the whole skill bundle as fetched (every file, SKILL.md
   * included; see lockfile/bundle-hash.ts). `sha` covers SKILL.md only.
   * Absent on entries written before it existed.
   */
  bundleSha?: string;
  tier: string;
  installedAt: string;
  source: string;
  /** Marketplace origin (e.g. "specweave") */
  marketplace?: string;
  /** Whether this entry is a plugin directory (not a single SKILL.md) */
  pluginDir?: boolean;
  /** Installation scope: user-global or project-local */
  scope?: "user" | "project";
  /** Absolute path where the plugin was installed */
  installedPath?: string;
  /** Sorted list of relative file paths for ghost file detection */
  files?: string[];
  /** When set, skill is pinned at this version and skipped by `update` */
  pinnedVersion?: string;
  /** 0737 — canonical source repo URL for the upstream SKILL.md (e.g. "https://github.com/owner/repo"). */
  sourceRepoUrl?: string;
  /** 0737 — relative path from the source repo root to the skill's SKILL.md (e.g. "skills/foo/SKILL.md"). */
  sourceSkillPath?: string;
  /** Stable source kind for provenance-aware update checks. */
  sourceType?: "github" | "registry" | "plugin" | "local" | "hosted-private";
  /** Git ref/branch used when the skill was installed. */
  sourceBranch?: string;
  /**
   * True when the user chose `sourceBranch` (a ref in the source or URL), so
   * `update` keeps reading it instead of the approved version's commit.
   */
  sourceRefExplicit?: boolean;
  /** Upstream commit SHA at install time, when resolvable. */
  sourceCommitSha?: string;
  /** Plugin namespace that provided this skill, when installed from a plugin layout. */
  sourcePluginName?: string;
  /** Skill folders a plugin install wrote (`pluginDir` entries); doctor finds the plugin by them. */
  skills?: string[];
  /**
   * 1792: agent ids this entry was installed for. `update` keeps to them.
   * Absent on entries written before 1792: every detected agent is a target.
   */
  agents?: string[];
  /**
   * 1996: copies this entry covers that are not the version it records: the
   * agents that hold them ("*": any of them) and the files they may have
   * beyond `files`. The next `update` writes them again.
   */
  stale?: { agents: string[]; files: string[] };
  /**
   * 1792: `false` when the source declared no version and `version` is the
   * "1.0.0" placeholder. Absent when the source declared one.
   */
  versionDeclared?: boolean;
  /**
   * Installed from a private GitHub repo. Such skills are only ever updated
   * from that repo: no registry fallback, no registry lookups, no telemetry.
   */
  sourcePrivate?: boolean;
  /** Authenticated tenant artifact identity; never resolve this through public APIs. */
  hostedPrivate?: {
    tenantId: string;
    tenantSlug: string;
    skillId: string;
    skillSlug: string;
    /** The skill's name and display name, for the blocklist check of a pinned copy. Absent on older entries. */
    names?: string[];
    treeHash: string;
    agents: string[];
    /** Complete managed inventory per installed agent, including delayed copies. */
    agentFiles?: Record<string, string[]>;
    copy: boolean;
  };
}

export interface VskillLock {
  version: 1;
  agents: string[];
  skills: Record<string, SkillLockEntry>;
  createdAt: string;
  updatedAt: string;
  /** ISO timestamp of last update check (throttle hint to 24h) */
  lastUpdateCheck?: string;
}
