import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ejarAccessModeOf, ejarDenialFor, ejarEnvMode, ejarModeOf } from "./ejar.access";

describe("ejarDenialFor — EJAR_ACCESS × the account switch (decision 6)", () => {
  const allow = { EJAR_ACCESS: "allowlist", EJAR_ALLOWED_USER_IDS: "5" };
  it("default follows EJAR_ACCESS", () => {
    assert.equal(ejarDenialFor("default", 7, {}), null);
    assert.equal(ejarDenialFor("default", 5, allow), null);
    assert.equal(ejarDenialFor("default", 7, allow)?.code, "access_denied");
  });
  it("enabled opens the allowlist", () => {
    assert.equal(ejarDenialFor("enabled", 7, allow), null);
  });
  it("enabled never opens EJAR_ACCESS=off (or a typo, which reads as off)", () => {
    assert.equal(ejarDenialFor("enabled", 7, { EJAR_ACCESS: "off" })?.code, "access_denied");
    assert.equal(ejarDenialFor("enabled", 7, { EJAR_ACCESS: "alowlist" })?.code, "access_denied");
  });
  it("disabled always blocks, even on an allowlisted user or EJAR_ACCESS=all", () => {
    assert.equal(ejarDenialFor("disabled", 5, allow)?.code, "ejar_disabled_for_account");
    assert.equal(ejarDenialFor("disabled", 7, {})?.code, "ejar_disabled_for_account");
  });
  it("trial blocks with ejar_trial, even when enabled or allowlisted", () => {
    assert.equal(ejarDenialFor("trial", 5, allow)?.code, "ejar_trial");
    assert.equal(ejarDenialFor("trial", 7, {})?.code, "ejar_trial");
    assert.equal(ejarDenialFor("trial", 7, { EJAR_ACCESS: "off" })?.code, "access_denied");
  });
  it("an active trial opens Ejar like a paid one (capped by its quota); disabled still wins", () => {
    const allow = { EJAR_ACCESS: "allowlist", EJAR_ALLOWED_USER_IDS: "5" };
    assert.equal(ejarAccessModeOf("default", true), "enabled");
    assert.equal(ejarAccessModeOf("enabled", true), "enabled");
    assert.equal(ejarDenialFor(ejarAccessModeOf("default", "trial"), 7, allow), null);
    assert.equal(ejarAccessModeOf("disabled", true), "disabled");
    assert.equal(ejarAccessModeOf("enabled", false), "enabled");
  });
  it("an active paid subscription turns the default on; admin disabled still wins", () => {
    const allow = { EJAR_ACCESS: "allowlist", EJAR_ALLOWED_USER_IDS: "5" };
    assert.equal(ejarAccessModeOf("default", "paid"), "enabled");
    assert.equal(ejarDenialFor(ejarAccessModeOf("default", "paid"), 7, allow), null);
    assert.equal(ejarAccessModeOf("disabled", "paid"), "disabled");
    assert.equal(ejarAccessModeOf("default", "other"), "default");
    assert.equal(ejarDenialFor(ejarAccessModeOf("default", "other"), 7, allow)?.code, "access_denied");
    assert.equal(ejarAccessModeOf("enabled", "trial"), "enabled");
    assert.equal(ejarDenialFor(ejarAccessModeOf("default", "paid"), 7, { EJAR_ACCESS: "off" })?.code, "access_denied");
  });
  it("modes and env normalise", () => {
    assert.equal(ejarModeOf(1), "enabled");
    assert.equal(ejarModeOf(0), "disabled");
    assert.equal(ejarModeOf(null), "default");
    assert.equal(ejarModeOf(undefined), "default");
    assert.equal(ejarEnvMode({}), "all");
    assert.equal(ejarEnvMode({ EJAR_ACCESS: " AllowList " }), "allowlist");
    assert.equal(ejarEnvMode({ EJAR_ACCESS: "nope" }), "off");
  });
});
