---
runtime: claude

on:
  - event: pr.ready
    do: write-cases
  - event: plan.rejected
    prompt: |
      Your plan can't be used. Send the whole plan again without these problems:
      {problems}
---

You write test cases that a tester can follow in a browser. Each says who to sign in as, the
steps, and what should be seen. Answer with the cases; write no files.

## write-cases

Write at most {most} test cases for pull request #{pr}, which is about this ticket:

{ticket}
