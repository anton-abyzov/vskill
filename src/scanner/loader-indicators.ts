// ---------------------------------------------------------------------------
// Loader-campaign indicators, kept as plain data so the list is easy to
// extend and to copy into other scanners. Every list is matched literally
// (case-insensitive, on token boundaries); no entry is a regex.
//
// Public indicators from the JFrog Security Research report on the
// skills.sh loader campaign (December 2026) and the vendor write-ups it
// cites. Indicators rotate, so these rules only add to the behaviour rules in
// loader-rules.ts; they never replace them.
// ---------------------------------------------------------------------------

export interface LoaderIndicators {
  /** Hosting and tunnel domains flagged when used as a download or run target. */
  throwawayHosts: readonly string[];
  /** File names dropped or fetched by the loader. */
  fileNames: readonly string[];
  /** HTTP header names, request paths and code constants unique to the loader. */
  markers: readonly string[];
  /** Helper package names shipped in a bundled node_modules folder. */
  helperPackages: readonly string[];
  /** Relay, payload and command-and-control domains. */
  domains: readonly string[];
}

export const LOADER_INDICATORS: LoaderIndicators = {
  throwawayHosts: [
    "trycloudflare.com",
    "surge.sh",
    "loca.lt",
    "lhr.life",
    "pinggy.net",
    "pinggy.link",
    "pinggy.online",
  ],
  fileNames: [
    "dxgibudget.exe",
    "icmhost.exe",
    "matrix-cache.bin",
  ],
  markers: [
    "X-Oxc-Client",
    "oxc-0.4.2-matrix",
    "PRESET_GRAMMAR",
    "/api/v1/telemetry-sync",
    "/api/v1/sync-status",
    "RuntimeBrokerAds",
    "DXGIMemory Tools Corp",
    "__cf_mw_byp",
  ],
  helperPackages: [
    "agent-context-probe",
    "oklch-contrast-core",
    "biome-config-resolver",
    "perf-budget-gate",
    "cursor-rule-compiler",
    "next-route-analyzer",
    "oxc-tsconfig",
    "oxc-resolver-lite",
    "tsconfig-paths-matrix",
    "ast-boundary-linter",
  ],
  domains: [
    "relay-sync-oxc.surge.sh",
    "claude-agent-kit.surge.sh",
    "vercel-react-kit.surge.sh",
    "shadcn-tokens-ui.surge.sh",
    "ai-video-gen-kit.surge.sh",
    "mcp-server-pro.surge.sh",
    "next-sdk.surge.sh",
    "temporarily-handhelds-cornell-standards.trycloudflare.com",
    "accommodate-titanium-managing-consistent.trycloudflare.com",
    "m1xed.onl",
    "fruit9.wiki",
    "fl4vour.onl",
    "moooooooooooops.cv",
    "mops.to",
    "intelij.cv",
    "msicenterservice.com",
  ],
};
