/**
 * A version as a person declares it, on a trial or a grader: semver, `MAJOR.MINOR.PATCH` with an
 * optional pre-release tag and build part. Kept trials and grades belong to its major, minor and
 * pre-release tag: a patch or a build part says nothing that matters changed, and is recorded.
 * What counts as mattering is the author's call; nothing checks it.
 */
export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** `MAJOR.MINOR.PATCH` alone: a comparison's version, which takes no tag. */
const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** A comparison's version when it gives none. */
export const DEFAULT_VERSION = "1.0.0";

export function checkVersion(version: unknown): string | undefined {
  if (typeof version !== "string") {
    return `version is semver, such as "1.0.0": got ${JSON.stringify(version) ?? String(version)}`;
  }
  return SEMVER.test(version)
    ? undefined
    : `version ${version} is not semver: {major}.{minor}.{patch}, with an optional -{tag} and +{build}`;
}

export function checkRelease(version: string): string | undefined {
  return RELEASE.test(version) ? undefined : `version ${version} is not {major}.{minor}.{patch}`;
}

/**
 * What kept trials and grades are matched on: `{major}.{minor}`, and `-{tag}` when the version has
 * one. A patch or a build part never changes it.
 */
export function versionKey(version: string): string;
export function versionKey(version: string | undefined): string | undefined;
export function versionKey(version: string | undefined): string | undefined {
  if (version === undefined) return undefined;
  const match = SEMVER.exec(version);
  if (!match) return version;
  const [, major, minor, , tag] = match;
  return `${major}.${minor}${tag !== undefined ? `-${tag}` : ""}`;
}
