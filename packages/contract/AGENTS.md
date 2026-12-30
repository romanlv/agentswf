# @agentswf/contract

**Pure: types and pure functions. No I/O, no `Bun.*`, no `node:` import, no `dependencies`.** The
boundary checker holds it. Formats live here; the engine owns the files written in them.

- An authoring library such as TypeBox is the author's dependency, never this package's: a schema is
  a plain JSON Schema object, and `schema.ts` checks the supported subset and validates.
- The decision builders (`choice`, `score`, `yesNo`) keep a question's literal types, so its answer is
  typed by it. `decisions.typecheck.ts` holds that proof; change it with the types, never to make
  it pass.
- The per-field error text in `schema.ts` is load-bearing: E5 measured 2.00 correction attempts
  against 2.90–4.95 for a bare refusal. Do not make it terser.
