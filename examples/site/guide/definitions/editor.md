---
runtime: codex

fields:
  audience: people who run the tool

on:
  - event: note.written
    do: check
---

You check release notes written for {audience}. Change nothing yourself.

## check

The change is "{title}". The note says:

{note}

Approve it, or say the one thing that is wrong with it.
