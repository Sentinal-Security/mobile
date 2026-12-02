import type { ServerAuditLogEntry } from "../../services/api";
import type { AuditLogEntry } from "./vault";

export type ServerCategoryFilter =
  | "ALL"
  | "AUTH"
  | "MFA"
  | "SSO"
  | "ADMIN"
  | "TELEMETRY";

export type ServerSeverityFilter = "ALL" | "INFO" | "WARN" | "ALERT";

export type LocalEventGroupFilter =
  | "ALL"
  | "APPROVED"
  | "DENIED"
  | "PAIRING"
  | "VAULT";

export interface PaginationResult<T> {
  pageItems: T[];
  safePage: number;
  totalPages: number;
  totalItems: number;
  startIndex: number;
  endIndex: number;
}

/**
 * Paginates an array safely, clamping the current page to valid bounds.
 */
export function paginateItems<T>(
  items: T[],
  page: number,
  pageSize = 5
): PaginationResult<T> {
  const safeSize = Math.max(1, pageSize);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIndex = (safePage - 1) * safeSize;
  const endIndex = Math.min(startIndex + safeSize, totalItems);
  return {
    pageItems: items.slice(startIndex, endIndex),
    safePage,
    totalPages,
    totalItems,
    startIndex,
    endIndex,
  };
}

/**
 * Filters server-synced audit logs by search query, category, and severity.
 */
export function filterServerLogs(
  logs: ServerAuditLogEntry[],
  opts: {
    query?: string;
    category?: ServerCategoryFilter;
    severity?: ServerSeverityFilter;
  }
): ServerAuditLogEntry[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  const category = opts.category ?? "ALL";
  const severity = opts.severity ?? "ALL";

  return logs.filter((log) => {
    if (category !== "ALL") {
      const cat = (log.category || "").toUpperCase();
      const act = (log.actionType || "").toUpperCase();
      if (category === "AUTH" && !cat.includes("AUTH") && !act.includes("LOGIN")) {
        return false;
      }
      if (
        category === "MFA" &&
        !cat.includes("MFA") &&
        !cat.includes("DEVICE") &&
        !act.includes("MFA") &&
        !act.includes("DEVICE")
      ) {
        return false;
      }
      if (category === "SSO" && !cat.includes("SSO") && !act.includes("SSO")) {
        return false;
      }
      if (category === "ADMIN" && !cat.includes("ADMIN") && !cat.includes("USER")) {
        return false;
      }
      if (
        category === "TELEMETRY" &&
        !cat.includes("TELEMETRY") &&
        !cat.includes("CLIENT")
      ) {
        return false;
      }
    }

    if (severity !== "ALL") {
      const sev = (log.severity || "INFO").toUpperCase();
      if (severity === "INFO" && sev !== "INFO") return false;
      if (severity === "WARN" && !sev.includes("WARN")) return false;
      if (
        severity === "ALERT" &&
        !sev.includes("ALERT") &&
        !sev.includes("CRIT") &&
        !sev.includes("HIGH") &&
        !sev.includes("ERROR")
      ) {
        return false;
      }
    }

    if (q) {
      const haystack = [
        log.actionType,
        log.category,
        log.details,
        log.targetResource,
        log.ipAddress,
        log.userAgent,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}

/**
 * Filters local phone audit logs by search query and event group.
 */
export function filterLocalAuditLogs(
  logs: AuditLogEntry[],
  opts: {
    query?: string;
    group?: LocalEventGroupFilter;
  }
): AuditLogEntry[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  const group = opts.group ?? "ALL";

  return logs.filter((log) => {
    if (group !== "ALL") {
      if (group === "APPROVED" && log.eventType !== "LOGIN_APPROVED") return false;
      if (group === "DENIED" && log.eventType !== "LOGIN_DENIED") return false;
      if (
        group === "PAIRING" &&
        log.eventType !== "ACCOUNT_PAIRED" &&
        log.eventType !== "ACCOUNT_DELETED" &&
        log.eventType !== "DEVICE_UNBOUND"
      ) {
        return false;
      }
      if (
        group === "VAULT" &&
        log.eventType !== "VAULT_UNLOCKED" &&
        log.eventType !== "VAULT_LOCKED" &&
        log.eventType !== "PIN_CONFIGURED"
      ) {
        return false;
      }
    }

    if (q) {
      const haystack = [
        log.eventType,
        log.title,
        log.details,
        log.origin,
        log.account,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}
