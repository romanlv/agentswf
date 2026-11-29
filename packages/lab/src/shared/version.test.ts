import { describe, expect, test } from "bun:test";
import { checkVersion, versionKey } from "./version";

describe("a declared version", () => {
  test("is semver, a pre-release tag and a build part allowed; anything else is refused", () => {
    for (const ok of ["3.2.0", "3.3.0-tone-rubric", "3.2.1+typo", "1.0.0-rc.1+build.7"]) {
      expect(checkVersion(ok)).toBeUndefined();
    }
    for (const bad of ["3.2", "v3.2.0", "3.2.0-", "03.2.0", "latest", "", 3]) {
      expect(checkVersion(bad)).toBeString();
    }
  });

  test("is matched on its major, minor and pre-release tag: a patch or build part keeps it", () => {
    expect(versionKey("3.2.0")).toBe("3.2");
    expect(versionKey("3.2.1")).toBe("3.2");
    expect(versionKey("3.2.0+typo")).toBe("3.2");
    expect(versionKey("3.3.0")).toBe("3.3");
    expect(versionKey("3.3.0-tone-rubric")).toBe("3.3-tone-rubric");
    expect(versionKey("3.3.4-tone-rubric+x")).toBe("3.3-tone-rubric");
    expect(versionKey("3.3.0-other")).not.toBe(versionKey("3.3.0-tone-rubric"));
  });
});
