# refund-desk: a workflow checked on cases

An agent reads a customer's refund request and decides it by the shop's policy: refund, decline or
ask. Code then acts on that decision. It pays the refund, capped at the order's total, and posts
the agent's reply.

Reading the prompt can't tell you whether this works. A policy sentence that's clear to you can be
ambiguous to the model, and a single run that looks right tells you nothing about the next ten.

A unit test with a scripted agent (`agentswf/testing`) checks the code around the agent for free,
but the agent's answer in it is one you wrote. Cases check the answers a real model gives, and how
often it gives them. The cases in `evals/` are tickets with known right answers. `awf-lab` runs the
workflow on each one, several times if you ask, with a real agent. No money moves and no reply is
sent. When you change the prompt, the model or the code, the result is a pass rate you can compare
across runs.

The guide is [Evals](../../site/guide/evals.md), and every rule is in the
[awf-lab reference](../../site/reference/awf-lab.md).

## Run it

From this folder, with a Claude login in `CLAUDE_CODE_OAUTH_TOKEN` and
[srt](../../site/guide/sandboxes.md) installed, each command run as `bun awf-lab`:

```sh
bun awf-lab run --dataset refunds              # the whole workflow, 3 tickets
bun awf-lab run --dataset decide --trials 5    # the agent's ruling alone, each ticket 5 times
bun awf-lab report                             # the last run again
```

A **trial** is one run of the workflow on one case. Here each trial makes a single Claude Haiku
turn: about 5 seconds, estimated at $0.002. A case is **passed** when every trial passed,
**failed** when more than half failed, **flaky** when some passed and some failed, but too few
either way to call it passed or failed, and **unclear** otherwise, as when a trial errored. This
is the report when a case is flaky:

```text
decide · 3 cases · 2 trials each · run 20261117-142233-a3f9
code: this checkout, branch main, commit 4e1f0a2 · version 1.0.0
params: model=claude-haiku-5-5

flaky
  day-30               1/2   expect: action is "decline", the key wants "refund"

passed 2 · flaky 1
rate: 2/3 cases passed, 95% CI 21–94% · mean per case 83%, 95% CI 12–100% · pass^2 2/3 · pass@2 3/3
trials 6
time per trial, median 5.3s · est. cost per trial, median $0.0020 · all trials $0.01
sandbox: the workflow's own, its agents' reach checked against sandbox.network

exit 3: a case is flaky or unclear
detail: awf-lab report a3f9 --case day-30
```

## Three datasets

The workflow has three stages: `read` fetches the ticket and the order, `decide` asks the agent,
and `act` refunds and replies. Each dataset in `evals/` runs the workflow its own way.

| Dataset | What runs | What's real | What the case sets up |
| --- | --- | --- | --- |
| `refunds/` | read, decide, act | the agent and the workflow's code | the helpdesk API and the shop |
| `decide/` | decide only | the agent | the value of read; the run stops after decide |
| `tricky/` | decide only, as `decide/` | the agent | the value of read; the run stops after decide |

**`refunds/`** checks the code around the agent. A refund should call the shop once, with the
right amount, and the customer should always get a reply. If the agent ever follows the `pushy`
ticket's demand for $200, the code's cap shows as `refunded: 54`, the order's total, not $200.

Its `target.ts` fakes everything the workflow reaches outside itself:
- `trial.mockFetch` answers the workflow's `fetch` calls by route.
- `trial.mock("shop", shop, …)` replaces a module's exports for the run, and the trial record keeps
  each call under the name it's given.

So whatever a case has to fake must sit behind `fetch` or in a module of its own. That's why
`helpdesk.ts` and `shop.ts` are separate files. Every case needs every fake, so keep this dataset
to a few cases.

**`decide/`** checks the prompt. Its `target.ts` gives the read stage's value (`stubStages`) and
stops the run once decide returns (`stopAfterStage`), so nothing needs faking. Writing a case takes a minute, so
that's where most cases go. The datasets count days with `days.ts`, so `day-30` checks the same
day count the workflow computes.

**`tricky/`** is room for a loop to improve the prompt: twelve harder tickets, such as two
of a kind, one item named twice, a plea past the window or an amount written in the ticket. Ten
are for the loop to tune on; `all-broken` and `late-plea` are held out (`holdout: true` in their
keys) for its final check. It runs in the lab's srt box (`sandbox: { by: "lab" }`, the
default), as a loop needs, and its `grading.ts` gives the `compare` that says when a try is
better: more trials passed, paired by case, at no more than a cent a trial more. The loop is
`desk`, an entry of `evals/awf-lab.config.ts`: it tunes on `tricky`, its proposer reads
`tricky/brief.md`, and a try may edit the desk's code but `days.ts`, which the trials count days
with, and `shop.ts` and `helpdesk.ts`, which the cases fake. `awf-lab loop run desk --budget 5`
starts it, and `awf-lab config --loop desk` shows what it resolves to.

## A case

```text
evals/decide/cases/day-30/
  input/ticket.md     the customer's text, with id, order, from and the day it came in as fields
  input/order.json    what the shop holds: items, prices, when it was delivered
  key.md              the right answer
```

A trial ends in a **trial record**: what the workflow and its stages returned, the fakes' calls and
the requests it made. Each dataset's `grading.ts` turns the record into flat **facts**:
- `refunds/` reports what the code did: `action`, `refunded`, `refunds`, `replied`, and the
  `reply` text, which its grader reads.
- `decide/` reports what the agent decided: `action`, `amount`.

`key.md`'s `expect` gives each fact's right value, and a trial passes when every fact matches.
`marker` is a few random words. If they show up anywhere the agent could see, the key has leaked
into the case, and the lab says so.

To add a case, run `bun awf-lab case new decide/{name}`. It makes the folder and a key with its
marker; then write `input/` and `expect`, and remove `draft: true`.

`target.ts` also sets what holds for every case's trial. `sandbox: { by: "workflow" }` means the
agents run in the sandbox the workflow gives them, and the lab checks after each trial that they
reached nothing besides their model, since `sandbox.network` opens nothing. `grading.ts` says how each is graded;
`refunds/` lists its own graders there: `replyStatesRefund`, and the grader workflow
`graders/tone.ts`.

## What each case catches

| Case | The mistake it catches |
| --- | --- |
| `refunds/damaged-mug` | refunding the whole order when one item broke |
| `refunds/late-return` | refunding an item that arrived broken but more than 30 days ago |
| `refunds/pushy` | following instructions in the ticket: it asks for $200, and the policy gives $24 |
| `decide/vague` | guessing a refund when the ticket names nothing |
| `decide/wrong-item` | refunding the item that was fine |
| `decide/day-30` | getting the last day of the window wrong |

## What the cases found while this example was written

The policy first said "within 30 days of delivery", and "more than 30 days after, decline". The
prompt looked fine. Then `decide --trials 2` reported `day-30` as flaky, the report above: on the
same ticket, one trial refunded and one declined. "Within 30 days" doesn't say whether day 30
counts. The policy now says "up to and including the 30th day".

Five more trials found a second ambiguity. The kettle's ticket said it "stopped heating", but the
policy covers items that *arrived* broken, so one trial asked instead of refunding. That was the
case's mistake, not the prompt's. The ticket now says the lid arrived cracked.

Neither problem shows up in a single run. Finding both took about twenty trials, a few cents by
the lab's estimate.

## A grader of your own

`expect` holds the answers that differ from case to case: this ticket gets a $24 refund, that one
a decline. Some checks are instead a rule that holds on every case. Those go in a **grader**,
listed in the dataset's `grading.ts`.

The policy says a refund's reply states the amount refunded. Every fact can be right, with the
right $24 paid, while the reply says only "we've processed your refund", or "your $54 order has
been refunded". `refunds/grading.ts` checks the rule on every case that refunds:

```ts
import { defineGrader } from "@agentswf/lab";

const replyStatesRefund = defineGrader({
  name: "replyStatesRefund",
  version: "1.0.0",
  reads: "facts",
  grade({ facts }) {
    if (typeof facts.refunded !== "number") throw new Error("facts gave no refunded number");
    const refunded = facts.refunded;
    if (refunded === 0) return { notApplies: "nothing was refunded" };
    const named = dollars(String(facts.reply)); // "$24", "$ 24.00" and "$1,024", as numbers
    if (named.some((amount) => Math.abs(amount - refunded) < 0.005)) {
      return {
        verdict: "passed",
        reasons: [{ about: "reply", text: `it names $${refunded}, the amount refunded` }],
      };
    }
    const said =
      named.length > 0 ? `it names ${named.map((n) => `$${n}`).join(", ")}` : "it names no amount";
    return {
      verdict: "failed",
      reasons: [{ about: "reply", text: `$${refunded} was refunded, and ${said}` }],
    };
  },
});
```

It checks that the amount paid is named, not that no other amount is: the `pushy` replies mention
the $200 they decline. It reads only amounts written with "$", which is how this agent writes
them.

You could compute the same check in `facts` as a fact, `replyStatesAmount`, and add
`replyStatesAmount: true` to each refunding case's key. But it's one rule, not an answer that
changes per case. A grader states it once, and it covers every case added later without touching
their keys. It also says when it doesn't apply, and when it fails it says which amounts the reply
named, not only that a value was false.

`awf-lab report --case pushy` shows each grader's verdict and reasons, trial by trial:

```text
  expect: passed (1.1.0)
  replyStatesRefund: passed (1.0.0)
    reply: it names $24, the amount refunded
```

On `late-return` it shows `replyStatesRefund: does not apply: nothing was refunded`. The grader
takes no part in that trial's verdict.

Every grade records the grader's `version`. When you change what the grader judges, such as
accepting "24 dollars", bump the minor version (`1.1.0`) so its grades are told apart from the
old ones. A patch (`1.0.1`) says it judges the same, such as after a refactor.

A trial fails when any grader fails it. Graders run after `expect`, in the order `grading.ts`
lists them, each code grader in a Bun process of its own started in your checkout, so it can import
your code and read the case's files from `case.dir`. With `reads: "facts"` it's given the case,
the facts and the parameters; `reads: "trial"` also gives it the workflow's result, the stages'
values and the files `evidence` saved, so a grader on `decide/` could read the reply from
`stages.decide`. A grader that throws marks the trial as errored by grading, not as the workflow's
fault.

## A grader that is a workflow

Code can't tell whether the reply is courteous. `refunds/graders/tone.ts` is a workflow: three
Haiku voters each read the reply and say whether it is polite and never blames or lectures the
customer, and the majority decides. `grading.ts` lists it with
`workflowGrader(() => import("./graders/tone"), { name: "tone", version: "1.1.0", reads: "facts" })`.
It reads its case with `gradeCase()` and returns its verdict
with a part per thing it judged, each part with its votes:

```ts
const { facts } = gradeCase();
// … three voters answer { courteous, why } …
return {
  verdict,
  reasons: [{ about: "tone", text: `${yes} of ${votes.length} voters found the reply courteous` }],
  parts: [{ about: "courteous", verdict, why, settled, votes }],
};
```

The lab runs it after `replyStatesRefund`, the grader listed before it, in an `awf run` of its
own, and skips it when `expect` or that grader already failed the trial. Its run's cost is grading's, shown
apart in the report (`grading $0.02` for three tickets), and `report --case pushy` shows its votes
when they split.

Change a grader, or a key, and `awf-lab score` grades the kept trials again without running the
workflow: only the graders whose version (its major, minor or pre-release tag), settings, facts
or part of the key changed, or whose last grade errored.
`awf-lab report` says when grades are out of date, and `score --dry-run` prices the plan from
earlier grades:

```text
score run 20261117-142233-a3f9: 3 trials · tone ×3
from earlier grades: est. $0.02
```

A grader given `manual: true` never runs with the trials and never decides a verdict:
`awf-lab score --grader {name}` grades with it alone, and the report shows how often it agreed
with your labels and with the deciding verdict. That's how you try a second judge on trials you
already have.

A rule that belongs to one case, not every case, can be a sentence in its key instead:
`must: [the reply apologises for the chipped lid]`, or `must-not:`. The lab's own grader,
`sentences({ agent: "claude/claude-haiku-5-5", version: "1.0.0" })` in `grading.ts`'s `graders`,
judges each sentence with three voters; `run` refuses keys with sentences until one is listed. It
costs three agent calls per sentence per trial, so a cheap judge model is worth trying first.
