import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MOBILE_CONFIG,
  sanitizeMobileConfig,
  buildNumberMatchOptions,
} from "../remoteConfigSchema.ts";

test("sanitizeMobileConfig falls back to defaults on null or corrupted schemaVersion", () => {
  assert.deepEqual(sanitizeMobileConfig(null), DEFAULT_MOBILE_CONFIG);
  assert.deepEqual(sanitizeMobileConfig({ schemaVersion: 99, pushApprovalMode: "NUMBER_MATCH" }), DEFAULT_MOBILE_CONFIG);
});

test("sanitizeMobileConfig rejects non-HTTPS portalUrl and empty button labels", () => {
  const result = sanitizeMobileConfig({
    schemaVersion: 1,
    configVersion: 4,
    pushApprovalMode: "NUMBER_MATCH",
    pushApproveLabel: "   ",
    pushDenyLabel: "Decline",
    portalUrl: "http://phishing.example.com/",
  });
  assert.equal(result.configVersion, 4);
  assert.equal(result.pushApprovalMode, "NUMBER_MATCH");
  assert.equal(result.pushApproveLabel, DEFAULT_MOBILE_CONFIG.pushApproveLabel);
  assert.equal(result.pushDenyLabel, "Decline");
  assert.equal(result.portalUrl, DEFAULT_MOBILE_CONFIG.portalUrl);
});

test("buildNumberMatchOptions returns 3 unique 2-digit options including matchCode", () => {
  const options = buildNumberMatchOptions("42");
  assert.equal(options.length, 3);
  assert.equal(new Set(options).size, 3);
  assert.ok(options.includes("42"));
});
