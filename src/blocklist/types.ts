// ---------------------------------------------------------------------------
// Blocklist types — malicious skills registry
// ---------------------------------------------------------------------------

export interface BlocklistEntry {
  skillName: string;
  sourceUrl?: string;
  sourceRegistry?: string;
  contentHash?: string;
  threatType: string;
  severity: string;
  reason: string;
  evidenceUrls: string[];
  discoveredAt: string;
}

export interface BlocklistCache {
  entries: BlocklistEntry[];
  count: number;
  lastUpdated: string;
  fetchedAt: string;
  etag?: string;
}

export interface RejectionInfo {
  skillName: string;
  state: string;
  reason: string;
  score: number | null;
  rejectedAt: string;
  repoUrl?: string;
}

/**
 * How a blocklist question was answered: by verified-skill.com in this call,
 * from the copy on disk, or not at all. With "none", `blocked: false` says
 * nothing about the skill.
 */
export type BlocklistChecked = "live" | "cache" | "none";

export interface InstallSafetyResult {
  blocked: boolean;
  checked: BlocklistChecked;
  /** When the cached copy was fetched; set only when it is out of date and could not be refreshed. */
  staleCacheFrom?: string;
  entry?: BlocklistEntry;
  rejected: boolean;
  rejection?: RejectionInfo;
  tainted?: boolean;
  taintReason?: string;
}
