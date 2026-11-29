import { gather, problems } from "./lab-cases";
import { assertLiveOptIn, report } from "./live";

/**
 * awf-lab's box, live (story 046): the lookup case of `lab-cases`, its whole trial run by
 * `awf run --in srt`, on one codex agent, whose login is a file only awf carries into the box and
 * writes back. Checks what `lab-cases` checks, and that the trial ran in the lab's box. srt must
 * be installed and codex logged in. ~20 s, ~$0.001.
 */
if (import.meta.main) {
  assertLiveOptIn();
  const evidence = await gather({
    runtime: { harness: "codex", model: "gpt-6-luna", effort: "low", placement: "headless" },
    box: true,
  });
  const found = problems(evidence);
  if (evidence.trial && evidence.trial.sandbox.by !== "lab") {
    found.push(`the trial ran in ${evidence.trial.sandbox.by}'s sandbox, not the lab's box`);
  }
  report(found, {
    result: evidence.trial?.result,
    calls: evidence.trial?.calls,
    estimateUsd: evidence.trial?.estimate,
    store: evidence.store,
    ...(found.length > 0 ? { labOutput: evidence.out } : {}),
  });
}
