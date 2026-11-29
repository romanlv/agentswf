export function extractImports(source: string): string[] {
  const found = new Set<string>();
  for (const pattern of [
    /(?:from|import)\s*["']([^"']+)["']/g,
    /(?:import|require)\s*\(\s*(["'`])([^"'`]+)\1\s*\)/g,
  ]) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[2] ?? match[1];
      if (specifier) found.add(specifier);
    }
  }
  return [...found];
}

/** The receivers whose `.require(…)` loads a module: a member call on any other loads none. */
const LOADER =
  /(?:^|[^\w.$])(?:import\s*\.\s*meta|module|globalThis|global|self|process\s*\.\s*mainModule)\s*\??\.\s*$/;

export function hasUnresolvedDynamicImport(source: string): boolean {
  for (const match of source.matchAll(/(?:import|require)\s*\(\s*([^)]*)\)/g)) {
    const before = source.slice(Math.max(0, match.index - 80), match.index);
    if (/[\w$]$/.test(before)) continue;
    // A member call, `trial.require(…)`, loads no module, but `module.require(…)` does.
    if (/\.\s*$/.test(before) && !LOADER.test(before)) continue;
    const argument = match[1]?.trim() ?? "";
    if (!/^(["'`])[^"'`]*\1$/.test(argument)) return true;
    if (argument.startsWith("`") && argument.includes("${")) return true;
  }
  return false;
}
