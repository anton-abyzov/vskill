// ---------------------------------------------------------------------------
// Platform security check — queries external SAST scan results (best-effort)
// ---------------------------------------------------------------------------

const BASE_URL = "https://verified-skill.com";

export interface ProviderResult {
  provider: string;
  status: "PASS" | "FAIL" | "PENDING" | "TIMED_OUT";
  verdict: "PASS" | "FAIL" | "CONCERNS" | "PENDING" | null;
  criticalCount: number;
}

export interface PlatformSecurityResult {
  hasCritical: boolean;
  overallVerdict: "PASS" | "FAIL" | "PENDING" | "TIMED_OUT" | "CERTIFIED" | "CONCERNS";
  providers: ProviderResult[];
  reportUrl: string;
}

// ---------------------------------------------------------------------------
// Runtime validation helpers
// ---------------------------------------------------------------------------

const VALID_STATUSES: ReadonlySet<ProviderResult["status"]> = new Set(["PASS", "FAIL", "PENDING", "TIMED_OUT"]);
const VALID_VERDICTS: ReadonlySet<NonNullable<ProviderResult["verdict"]>> = new Set(["PASS", "FAIL", "CONCERNS", "PENDING"]);
const VALID_OVERALL: ReadonlySet<PlatformSecurityResult["overallVerdict"]> = new Set(["PASS", "FAIL", "PENDING", "TIMED_OUT", "CERTIFIED", "CONCERNS"]);

function sanitizeLogValue(v: unknown): string {
  return String(v).replace(/[\x00-\x1f\x7f]/g, "").slice(0, 50);
}

function validateEnum<T extends string>(value: string, allowed: ReadonlySet<T>, fallback: T): T {
  const upper = value.toUpperCase();
  if (allowed.has(upper as T)) return upper as T;
  console.warn(`[platform-security] invalid enum value "${sanitizeLogValue(value)}", using fallback "${fallback}"`);
  return fallback;
}

function safeNumber(value: unknown, fallback: number): number {
  if (value === "") {
    console.warn(`[platform-security] empty string coerced to ${fallback}`);
    return fallback;
  }
  const n = Number(value ?? fallback);
  if (isNaN(n)) {
    console.warn(`[platform-security] non-numeric value coerced to ${fallback}: ${sanitizeLogValue(value)}`);
    return fallback;
  }
  return n;
}

/**
 * Check external SAST scan results from the platform API.
 * Returns null when there is no answer: a skill the platform does not know
 * (404), any other non-2xx, a network error or a timeout. Null means
 * "unverified", never "clean": the install gate (lib/platform-security.ts)
 * fails closed on it, as it does on a PENDING verdict. A missing or unknown
 * verdict string becomes PENDING, never PASS; the gate counts only an
 * explicit PASS or CERTIFIED as clean (platformSecurityVerdict).
 */
export async function checkPlatformSecurity(
  skillName: string,
): Promise<PlatformSecurityResult | null> {
  try {
    const url = `${BASE_URL}/api/v1/skills/${skillName.split("/").map(encodeURIComponent).join("/")}/security`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });

    if (!res.ok) {
      console.warn(`[platform-security] HTTP ${res.status} for ${sanitizeLogValue(skillName)}`);
      return null;
    }

    const data = (await res.json()) as {
      overallVerdict?: string;
      reportUrl?: string;
      providers?: Array<{
        provider?: string;
        status?: string;
        verdict?: string | null;
        criticalCount?: unknown;
      }>;
    };

    const providers: ProviderResult[] = (data.providers || []).map((p) => ({
      provider: String(p.provider || ""),
      status: validateEnum(String(p.status || "PENDING"), VALID_STATUSES, "PENDING"),
      verdict: p.verdict == null ? null : validateEnum(String(p.verdict), VALID_VERDICTS, "PENDING"),
      criticalCount: safeNumber(p.criticalCount, 0),
    }));

    // Empty providers = no scan data available — report as PENDING, not all-clear
    const overallVerdict = providers.length === 0
      ? "PENDING" as const
      : validateEnum(String(data.overallVerdict || "PENDING"), VALID_OVERALL, "PENDING");

    const hasCritical = providers.some(
      (p) => p.status === "FAIL" && p.criticalCount > 0,
    );

    return {
      hasCritical,
      overallVerdict,
      providers,
      reportUrl: String(data.reportUrl || ""),
    };
  } catch (err) {
    console.warn(`[platform-security] check failed for ${sanitizeLogValue(skillName)}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}
