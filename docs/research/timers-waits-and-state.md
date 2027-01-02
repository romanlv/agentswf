# Timers, waits and state: how other runtimes do it

What thirteen frameworks do with state, events and a timer that moves, from their own docs, checked
2026-10-30. It backs [[037-workflow-timers]] and [[052-workflow-state]].

The case compared: after a handover, nudge the author in 2 days; a reply puts the nudge off to 2 days
after it; an approval drops it.

## Three patterns

1. **Times derived from state, compared by key.** Code says what it wants given the state, and the runtime
   starts, moves or stops the difference. Moving the nudge is changing a field. Elm, React, Vue, Svelte,
   Temporal's `condition`. awf's `wf.at` is this one.
2. **Timers set by key, where setting again replaces.** gen_statem, Akka, Orleans, a Durable Object's
   alarm. Where the runtime owns the timer, a replaced one never delivers.
3. **Timeouts tied to a state.** Leave the state and the timer goes. gen_statem's `state_timeout`, XState's
   `after`.

## Compared

| | Who holds state | How the nudge moves | What survives a crash | State and ack commit together |
| --- | --- | --- | --- | --- |
| [Elm](https://guide.elm-lang.org/effects/time) | the runtime | change the model; subscriptions follow | nothing | in memory |
| [React](https://react.dev/reference/react/useEffect) | React | deps change: cleanup, then setup | nothing | in memory |
| [Vue 3](https://vuejs.org/api/reactivity-core) | reactive refs | a `computed` changes; the watcher re-runs | nothing | in memory |
| [Svelte 5](https://svelte.dev/docs/svelte/$effect) | `$state` signals | a `$derived` changes; `$effect` re-runs | nothing | in memory |
| [gen_statem](https://www.erlang.org/doc/system/statem.html) | the library | set the same name again | nothing, unless code stores it | in memory |
| [XState](https://stately.ai/docs/persistence) | the actor | `reenter` restarts `after` | a snapshot, if the app saves one | no |
| [Akka Typed](https://doc.akka.io/libraries/akka-core/current/typed/persistence.html) | the journal | `startSingleTimer` with the same key | state by replay; timers only if re-armed | no durable input to ack |
| [Restate](https://docs.restate.dev/foundations/key-concepts) | its K/V, per key | cancel the stored id, send a new delayed call | state, journal, delayed calls | yes, one log |
| [Temporal](https://docs.temporal.io/develop/typescript) | local variables, by replay | re-enter `condition` with a new timeout | everything in the history | yes, per step |
| [Durable Objects](https://developers.cloudflare.com/durable-objects/api/alarms/) | object storage | `setAlarm` overwrites | state and alarm, written together | input is the caller's |
| [Orleans](https://learn.microsoft.com/en-us/dotnet/orleans/grains/timers-and-reminders) | grain state | `RegisterOrUpdateReminder`, same name | reminder definitions; state if written | no, separate writes |
| [Durable entities](https://learn.microsoft.com/en-us/azure/azure-functions/durable/durable-functions-entities) | entity state | can't; a stale signal is ignored on arrival | state per operation | yes, per operation |
| [Inngest](https://www.inngest.com/docs/guides/debounce) | Inngest | each event restarts the debounce | the pending run | yes |

## How they keep and save state

- **Elm** folds one message at a time into one model. A one-shot delay can't be cancelled, so the model
  carries a counter to ignore stale ones.
- **Vue and Svelte** declare state as named, typed values, and derive others from them. Their auto-tracked
  effects have no name, only a place in the code, so a restart couldn't find one, and Svelte's tracking
  drops reads after an `await`.
- **[Zustand](https://github.com/pmndrs/zustand/blob/main/docs/reference/middlewares/persist.md)** keeps the
  actions that change state beside it, so every change has a name. `persist` saves it with a `version`, and
  `migrate(saved, version)` upgrades an older one on load. It saves on every `set`, tied to nothing, so a
  crash between a save and the work after it is the app's problem.
- **Restate** commits a message's state writes with its completion, and runs long work as a separate call
  whose result comes back as a message. Moving a timer means keeping an invocation id in state, by hand.
- **Akka** persists the decision, then runs the effect. The effect isn't run again on recovery, so a crash
  between the two loses it, and timers vanish unless code re-arms them.
- **XState** doesn't re-run actions when it restores a snapshot, but restarts invocations. The snapshot
  names the machine's states and has no version.

## What awf avoids

- A later value silently ignored, as with React's `useState(initial)`. `wf.timer(name, when)` has this: the
  first call names the time.
- Identity by call order or code position. Effects need explicit names, built from state.
- Relative timeouts in a wait that is read again: they restart on every pass.
- Scheduled messages that can't be withdrawn, which push a staleness check into code.
- Effects run at most once after a save, and timers that vanish on restart.
- Long work inside the step that owns the state.
- Saved state with no version.
- A time that activity puts off, with no cap (Inngest's `timeout` on a debounce).
