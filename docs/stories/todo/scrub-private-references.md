---
title: Remove private project references from the public repository
type: story
status: todo
priority: P3
epic: launch
discovered_in: "story 005 review, 2026-09-25"
depends_on: []
---

# Remove private project references from the public repository

Take the names, paths and projects of the private work awf grew out of out of the docs, code and
history, so the repository stands on its own.

Why it matters: the repository is public now, and should not be tied to the private projects it
was first used on. Story 005 now describes its fixtures without naming the project they came from, but
older files still do.

Notes:

- Nothing sensitive: the references are a company name and its projects' paths (the operator,
  2026-11-02), so this is tidiness, not exposure.

- **Done, 2026-11-13:** the workspace's paths and home-directory paths are out of the docs, the
  tests' comments and data. `examples/event-sketches`, from private workflows, was deleted 2026-12-29.
- **Remains**, found by grep on 2026-11-29; each a choice, none scrubbed yet:
  - `workday-web`, a private project, in `docs/status.md` and story 044; `workday-cli` in story 032;
  - `airkit`, the project `workday-web` moved to, in story 044;
  - the `air-1` dataset, in `docs/status.md`, `docs/design/lab-config.md`,
    `site/reference/awf-lab.md`, and stories 013 and 044;
  - the review project's name in the loop's variant names (`air-skill`, `air-lenses`) and its
    skill (`air-code-review`), in story 013 and [[loop-next]]: the data repository's records use
    them, so renaming breaks the link to them;
  - `awf-chat`, the operator's chat host, named as an app in stories 034 and 043;
  - `/Users/{name}` paths in 12 files under `experiments/_archive/`.
- Git history holds all of the above and more, and is public already. Rewriting it now breaks
  every clone; decide whether it is worth that.
- `experiments/_archive/` has them in logs and results. It is frozen evidence, so decide whether
  to redact it or leave it out of the public repository.
- Find the rest by searching for the private organisation's and projects' names.
