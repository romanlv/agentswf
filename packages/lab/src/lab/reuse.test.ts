import { describe, expect, test } from "bun:test";
import { reuseKey } from "./reuse";

describe("the reuse key: what a kept trial must match", () => {
  const base = {
    version: "3.2.0",
    params: { model: "a", helpdesk: "none" },
    input: "0".repeat(64),
    settings: { sandbox: "workflow", agentReach: { network: [] } },
    awf: "0.2.0",
  };
  const key = reuseKey(base);

  test("a patch or build part keeps it; a major, minor or pre-release tag changes it", () => {
    expect(reuseKey({ ...base, version: "3.2.1" })).toBe(key);
    expect(reuseKey({ ...base, version: "3.2.0+typo" })).toBe(key);
    expect(reuseKey({ ...base, version: "3.3.0" })).not.toBe(key);
    expect(reuseKey({ ...base, version: "4.2.0" })).not.toBe(key);
    const tagged = reuseKey({ ...base, version: "3.2.0-tone" });
    expect(tagged).not.toBe(key);
    expect(reuseKey({ ...base, version: "3.2.4-tone" })).toBe(tagged);
    expect(reuseKey({ ...base, version: "3.2.0-other" })).not.toBe(tagged);
  });

  test("agentswf's version, a parameter, a setting or the built case changes it; their order doesn't", () => {
    expect(reuseKey({ ...base, awf: "0.2.1" })).not.toBe(key);
    expect(reuseKey({ ...base, params: { ...base.params, model: "b" } })).not.toBe(key);
    expect(reuseKey({ ...base, params: { helpdesk: "none", model: "a" } })).toBe(key);
    expect(reuseKey({ ...base, settings: { ...base.settings, timeout: "5m" } as object })).not.toBe(
      key,
    );
    expect(reuseKey({ ...base, input: "1".repeat(64) })).not.toBe(key);
  });

  test("a loop's id stands in for the version, matched whole", () => {
    const start = reuseKey({ ...base, version: "loop desk 2026-11-29T00:00:00.000Z" });
    expect(start).not.toBe(key);
    expect(reuseKey({ ...base, version: "loop desk 2026-11-29T00:00:00.000Z try 1" })).not.toBe(
      start,
    );
    expect(reuseKey({ ...base, version: "loop desk 2026-11-30T00:00:00.000Z" })).not.toBe(start);
  });
});
