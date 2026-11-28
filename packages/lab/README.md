# @agentswf/lab

`awf-lab` tells you whether a change made a workflow better. It runs the workflow, with its real
agents, on cases whose right answer you know, grades each result, and compares two versions of the
code or two settings case by case. `awf-lab loop` lets an agent propose changes and keeps one only
when it is shown better.

- [Evals](https://agents.wf/guide/evals): cases, graders, and comparing versions.
- [Autoresearch](https://agents.wf/guide/autoresearch): the loop.
- [awf-lab reference](https://agents.wf/reference/awf-lab): every command, file and rule, and how
  to install it.

The same pages are in this repository under [`site/`](../../site/guide/evals.md). A worked example
is [`examples/refund-desk`](../../examples/refund-desk/README.md).
[`AGENTS.md`](AGENTS.md) says how the package is laid out; story
[044](../../docs/stories/044-cases-for-a-workflow.md) says why it works this way.
