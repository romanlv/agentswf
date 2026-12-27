/**
 * The property tests on values `bun test` hasn't tried: a new seed, and ten times the runs. A
 * failure is repeated with the seed it prints: `bun run test:properties --seed 123`.
 */
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { seed: { type: "string" }, times: { type: "string", default: "10" } },
});
const seed = values.seed ?? String(Math.floor(Math.random() * 2 ** 31));
console.log(`seed ${seed}, ${values.times} times the runs`);
const tests = Bun.spawn(["bun", "test", "./tests/properties"], {
  cwd: `${import.meta.dir}/..`,
  env: { ...process.env, AWF_PROPERTY_SEED: seed, AWF_PROPERTY_RUNS: values.times },
  stdout: "inherit",
  stderr: "inherit",
});
const code = await tests.exited;
if (code !== 0)
  console.log(`again: bun run test:properties --seed ${seed} --times ${values.times}`);
process.exit(code);
