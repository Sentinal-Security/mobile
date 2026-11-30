export type PushApprovalMode = "YES_NO" | "NUMBER_MATCH";

export interface MobileRemoteConfig {
  schemaVersion: number;
  configVersion: number;
  pushApprovalMode: PushApprovalMode;
  pushPromptTitle: string;
  pushPromptSubtitle: string;
  pushApproveLabel: string;
  pushDenyLabel: string;
  portalUrl: string;
  updatedAt: string | null;
}

export const REMOTE_CONFIG_SCHEMA_VERSION = 1;

export const DEFAULT_MOBILE_CONFIG: MobileRemoteConfig = {
  schemaVersion: REMOTE_CONFIG_SCHEMA_VERSION,
  configVersion: 1,
  pushApprovalMode: "YES_NO",
  pushPromptTitle: "INCOMING SIGN-IN REQUEST",
  pushPromptSubtitle: "Confirm this sign-in request using device biometrics.",
  pushApproveLabel: "Approve",
  pushDenyLabel: "Deny",
  portalUrl: "https://web-beta-orcin-33.vercel.app/",
  updatedAt: null,
};

function nonEmptyString(val: unknown, fallback: string, maxLen: number): string {
  if (typeof val !== "string") return fallback;
  const trimmed = val.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function safeHttpsUrl(val: unknown, fallback: string): string {
  if (typeof val !== "string") return fallback;
  const trimmed = val.trim();
  if (!trimmed.startsWith("https://")) return fallback;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Sanitizes untrusted remote or cached JSON into a valid MobileRemoteConfig.
 * Prevents corrupted cache, missing fields, or non-HTTPS portal URLs from breaking or compromising the app.
 */
export function sanitizeMobileConfig(raw: unknown): MobileRemoteConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_MOBILE_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== REMOTE_CONFIG_SCHEMA_VERSION) {
    return { ...DEFAULT_MOBILE_CONFIG };
  }

  const rawMode = typeof obj.pushApprovalMode === "string" ? obj.pushApprovalMode.trim().toUpperCase() : "";
  const pushApprovalMode: PushApprovalMode = rawMode === "NUMBER_MATCH" ? "NUMBER_MATCH" : "YES_NO";

  const rawVersion = typeof obj.configVersion === "number" && Number.isFinite(obj.configVersion) && obj.configVersion >= 1
    ? Math.floor(obj.configVersion)
    : DEFAULT_MOBILE_CONFIG.configVersion;

  return {
    schemaVersion: REMOTE_CONFIG_SCHEMA_VERSION,
    configVersion: rawVersion,
    pushApprovalMode,
    pushPromptTitle: nonEmptyString(obj.pushPromptTitle, DEFAULT_MOBILE_CONFIG.pushPromptTitle, 120),
    pushPromptSubtitle: nonEmptyString(obj.pushPromptSubtitle, DEFAULT_MOBILE_CONFIG.pushPromptSubtitle, 255),
    pushApproveLabel: nonEmptyString(obj.pushApproveLabel, DEFAULT_MOBILE_CONFIG.pushApproveLabel, 40),
    pushDenyLabel: nonEmptyString(obj.pushDenyLabel, DEFAULT_MOBILE_CONFIG.pushDenyLabel, 40),
    portalUrl: safeHttpsUrl(obj.portalUrl, DEFAULT_MOBILE_CONFIG.portalUrl),
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : null,
  };
}

/**
 * Deterministically builds 3 unique 2-digit options containing the target matchCode when NUMBER_MATCH mode is active.
 */
export function buildNumberMatchOptions(matchCode: string): string[] {
  const target = (matchCode || "").trim();
  if (!/^\d{2}$/.test(target)) {
    return ["12", "48", "84"];
  }
  const num = parseInt(target, 10);
  const decoyA = String(10 + ((num + 17) % 89)).padStart(2, "0");
  const decoyB = String(10 + ((num + 43) % 89)).padStart(2, "0");
  const unique = Array.from(new Set([target, decoyA, decoyB]));
  while (unique.length < 3) {
    const candidate = String(10 + ((num + unique.length * 19) % 89)).padStart(2, "0");
    if (!unique.includes(candidate)) unique.push(candidate);
  }
  return unique.sort((a, b) => a.localeCompare(b));
}
