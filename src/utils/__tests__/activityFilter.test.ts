import test from "node:test";
import assert from "node:assert/strict";
import {
  filterLocalAuditLogs,
  filterServerLogs,
  paginateItems,
} from "../activityFilter.ts";

const sampleServerLogs = [
  {
    id: 1,
    actionType: "MFA_PUSH_APPROVED",
    category: "MFA",
    severity: "INFO",
    targetResource: "Sentinel Web Portal",
    details: "Push challenge approved (YES)",
    ipAddress: "180.191.102.180",
    userAgent: "Mozilla/5.0",
    createdAt: "2026-12-02 15:27:44",
  },
  {
    id: 2,
    actionType: "MOBILE_LOGIN_SUCCESS",
    category: "AUTHENTICATION",
    severity: "INFO",
    targetResource: "Mobile Android Authenticator",
    details: "User signed into mobile app",
    ipAddress: "180.190.127.74",
    userAgent: "Android",
    createdAt: "2026-12-02 15:21:06",
  },
  {
    id: 3,
    actionType: "SSO_LAUNCH",
    category: "SSO",
    severity: "WARN",
    targetResource: "Acme HR Portal",
    details: "Token issued with warning",
    ipAddress: "10.0.0.1",
    userAgent: "Chrome",
    createdAt: "2026-12-02 15:10:00",
  },
  {
    id: 4,
    actionType: "LOGIN_FAILED",
    category: "AUTH",
    severity: "CRITICAL",
    targetResource: "Web Portal",
    details: "Invalid password attempt",
    ipAddress: "203.0.113.5",
    userAgent: "Firefox",
    createdAt: "2026-12-02 15:00:00",
  },
];

const sampleLocalLogs = [
  {
    id: "a",
    timestamp: 1000,
    eventType: "LOGIN_APPROVED" as const,
    title: "Approved Sign-in",
    details: "Approved push for Sentinel Web",
    origin: "Sentinel Web",
    account: "user@example.com",
  },
  {
    id: "b",
    timestamp: 900,
    eventType: "LOGIN_DENIED" as const,
    title: "Denied Sign-in",
    details: "Denied unknown login",
    origin: "Acme HR",
    account: "user@example.com",
  },
  {
    id: "c",
    timestamp: 800,
    eventType: "ACCOUNT_PAIRED" as const,
    title: "Account Paired",
    details: "Paired TOTP",
    account: "user@example.com",
  },
  {
    id: "d",
    timestamp: 700,
    eventType: "VAULT_UNLOCKED" as const,
    title: "Vault Unlocked",
    details: "Biometric unlock",
  },
];

test("paginateItems slices pages and clamps out-of-range pages", () => {
  const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const p1 = paginateItems(items, 1, 5);
  assert.deepEqual(p1.pageItems, [1, 2, 3, 4, 5]);
  assert.equal(p1.totalPages, 3);
  assert.equal(p1.safePage, 1);

  const p3 = paginateItems(items, 99, 5);
  assert.deepEqual(p3.pageItems, [11]);
  assert.equal(p3.safePage, 3);

  const empty = paginateItems([], 2, 5);
  assert.deepEqual(empty.pageItems, []);
  assert.equal(empty.totalPages, 1);
  assert.equal(empty.safePage, 1);
});

test("filterServerLogs filters by category, severity, and query", () => {
  assert.equal(filterServerLogs(sampleServerLogs, { category: "MFA" }).length, 1);
  assert.equal(filterServerLogs(sampleServerLogs, { category: "AUTH" }).length, 2);
  assert.equal(filterServerLogs(sampleServerLogs, { severity: "WARN" }).length, 1);
  assert.equal(filterServerLogs(sampleServerLogs, { severity: "ALERT" }).length, 1);

  const queryMatches = filterServerLogs(sampleServerLogs, { query: "acme hr" });
  assert.equal(queryMatches.length, 1);
  assert.equal(queryMatches[0].id, 3);
});

test("filterLocalAuditLogs filters by event group and query", () => {
  assert.equal(filterLocalAuditLogs(sampleLocalLogs, { group: "APPROVED" }).length, 1);
  assert.equal(filterLocalAuditLogs(sampleLocalLogs, { group: "DENIED" }).length, 1);
  assert.equal(filterLocalAuditLogs(sampleLocalLogs, { group: "PAIRING" }).length, 1);
  assert.equal(filterLocalAuditLogs(sampleLocalLogs, { group: "VAULT" }).length, 1);

  const queryMatches = filterLocalAuditLogs(sampleLocalLogs, { query: "biometric" });
  assert.equal(queryMatches.length, 1);
  assert.equal(queryMatches[0].id, "d");
});
