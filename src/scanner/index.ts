export { scanContent, SCAN_PATTERNS } from "./patterns.js";
export type {
  ScanPattern,
  ScanFinding,
  ScanVerdict,
  PatternSeverity,
  PatternCategory,
} from "./patterns.js";

export { runTier1Scan, contentKindFor } from "./tier1.js";
export type { Tier1Result, Tier1Options } from "./tier1.js";

// Whole-bundle scanning and the loader, indicator and agent-directive rules
export { runTier1BundleScan, readZipEntries, isAgentRulesFile, BUNDLE_RULES, BUNDLE_RULE_IDS } from "./bundle-scan.js";
export type {
  BundleFiles,
  BundleFinding,
  BundleFileResult,
  BundleScanResult,
  BundleScanOptions,
} from "./bundle-scan.js";
export { LOADER_PATTERNS, LOADER_FILE_RULES, LOADER_RULE_IDS } from "./loader-rules.js";
export type { ContentKind, LoaderRule } from "./loader-rules.js";
export { LOADER_INDICATORS } from "./loader-indicators.js";
export type { LoaderIndicators } from "./loader-indicators.js";
export { DIRECTIVE_PATTERNS, AGENT_DIRECTIVE_RULES, AGENT_DIRECTIVE_RULE_IDS } from "./frontmatter-rules.js";

// Tier 2 LLM-based scanning
export { runTier2Scan } from "./tier2-llm.js";
export type { AIBinding } from "./tier2-llm.js";

// Full-repository scanning
export { shallowClone, discoverFiles, scanRepository } from "./repo-scanner.js";

// Shared types (Tier 2 + repo scanner)
export type {
  Severity,
  SecurityFinding,
  ScanResult,
  PatternCheck,
  RepoFile,
  Tier2Result,
} from "./types.js";
