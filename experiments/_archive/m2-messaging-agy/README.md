# M2 on agy, headless

[`../m2-messaging`](../m2-messaging/)'s measure, run 2026-12-17 for
[story 048](../../../docs/stories/048-antigravity-harness.md) on agy 1.5.32, `gemini-4-neon-medium`:
10 pairs a run, 2 runs. The scripts are that experiment's, with agy added and brought up to the
record layout of story 041 (`log.jsonl`, `ops/{op}/live.jsonl`), dashed agent keys and `wfa`. The
verdict is R8 in [`docs/findings/messaging-m2.md`](../../../docs/findings/messaging-m2.md).

```sh
RESULTS=agy bun run.ts agy 10 2
RESULTS=agy bun score.ts agy
```
