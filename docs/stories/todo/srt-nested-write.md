---
title: A write inside a read inside a write, under srt
type: story
status: todo
priority: P3
epic: sandbox
discovered_in: "property tests of the sandbox reach, 2026-12-27"
depends_on: []
---

# A write inside a read inside a write, under srt

When a sandbox's paths nest, the most specific wins (story 004). Under docker it does at any depth.
Under srt it doesn't at the third:

```ts
{ write: ["/w", "/w/a/b/c"], read: ["/w/a/b"], srt: {} }
```

`/w/a/b/c` should be writable, and srt refuses the write: "Operation not permitted". `baseProfile`
(`packages/sandbox/src/srt/profile.ts`) puts `/w/a/b` in `denyWrite`, and srt applies a deny over any
allow, so an allow inside it does nothing. It fails safe, and nobody has met it.

To decide:

- **Refuse such a spec under srt when the sandbox opens**, naming the two paths and docker as the
  provider that can. An agent then never starts with less than its spec says. Paths awf adds itself
  must not trip it.
- Or say in the reference that srt has two levels.
