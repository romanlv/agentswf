# @agentswf/lab

`awf-lab`: evaluating workflows on cases with known answers, and improving them. A consumer of the
engine (ADR 0002): it starts a folder's own `awf run` and reads the record it prints. The user's
reference is `site/reference/awf-lab.md`, taught by `site/guide/evals.md` and
`site/guide/autoresearch.md`; keep them current with it.

| `src/` | Runs where |
| --- | --- |
| `env/` | `@agentswf/lab` and its `fetch` preload: in a trial's own process, in the project |
| `lab/` | the command line and everything the lab does itself |
| `judge/`, `loop/` | the criteria judge and the loop's proposer: workflows the lab's `awf` runs |
| `format/` | the schemas of every file it reads or writes; pure |
| `shared/` | the process seam, the allowance wait, and `compare/`, which turns two columns into a verdict; imports nothing else of `src/` |
| `help/` | each command's help, which the flag parser and the site read |

- It names no word of one workflow's domain (`mail`, `review`, `finding`), and an agent is used only
  where a step needs judgement. The boundary checker holds the first, and lists the files in `lab/`
  that may do I/O.
- Every file it writes in a format of its own is checked against its schema in `format/` before it is
  written and when it is read. One that fails is refused or left out, never converted. After changing
  a schema, run `bun packages/lab/src/write-schemas.ts`.
- The files a person writes (`target.ts`, `grading.ts`, `awf-lab.config.ts`) carry no format marker.
- Datasets with private data live in their own project's `evals/`, outside this repository.
