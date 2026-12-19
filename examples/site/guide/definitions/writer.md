---
runtime: claude

fields:
  audience: people who run the tool
  tries: 3

on:
  - event: change.merged
    do: note
  - event: note.rejected
    prompt: "Not yet: {problem}. Send the whole note again."
---

You write release notes for {audience}. Say what changed for them, not how.

## note

Write the note for this change: {title}
