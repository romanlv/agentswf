/**
 * The property tests on values `bun test` hasn't tried: a new seed, and ten times the runs, four
 * files at a time. A failure is repeated with the seed it prints: `bun run test:properties --seed 123`.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Glob } from "bun";

const { values } = parseArgs({
  options: { seed: { type: "string" }, times: { type: "string", default: "10" } },
});
const seed = values.seed ?? String(Math.floor(Math.random() * 2 ** 31));
const root = join(import.meta.dir, "..");
const files = [...new Glob("tests/properties/*.test.ts").scanSync({ cwd: root })].sort();
console.log(`seed ${seed}, ${values.times} times the runs`);

let failed = false;
async function runNext(): Promise<void> {
  for (let file = files.shift(); file !== undefined; file = files.shift()) {
    const child = Bun.spawn(["bun", "test", `./${file}`], {
      cwd: root,
      env: { ...process.env, AWF_PROPERTY_SEED: seed, AWF_PROPERTY_RUNS: values.times },
      stdout: "ignore",
      stderr: "pipe",
    });
    const report = await new Response(child.stderr).text();
    const passed = (await child.exited) === 0;
    failed ||= !passed;
    console.log(passed ? `✓ ${file}` : `✗ ${file}\n${report}`);
  }
}
await Promise.all(Array.from({ length: 4 }, runNext));

if (failed) {
  console.log(`again: bun run test:properties --seed ${seed} --times ${values.times}`);
  process.exit(1);
}
