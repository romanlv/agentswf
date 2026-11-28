import { join, relative, sep } from "node:path";

/**
 * A module mocked in the code folder while the workflow loaded the same file from its copy in the
 * scratch folder: the mock misses it. Its path from the code folder; undefined when none.
 */
export function copiedModule(
  mocked: ReadonlySet<string>,
  root: string,
  scratch: string,
): string | undefined {
  if (root === scratch) return undefined;
  for (const file of mocked) {
    const path = relative(root, file);
    if (path.startsWith("..") || file.startsWith(scratch + sep)) continue;
    if (require.cache[join(scratch, path)]) return path;
  }
  return undefined;
}
