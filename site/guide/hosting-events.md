---
title: Hosting events
description: "What keeps a waiting run going: awf tick on a schedule for timers and crashes, and a webhook, a CI job or another workflow calling awf emit for events."
---

# Hosting events

A run of a workflow with [events](/guide/events) parks while it waits: its process exits, and
nothing of awf stays running. That is what lets a run wait a day for a reply without holding a
process. It also means something outside awf has to come back and wake it. There are two
wakers:

- **`awf emit`**, sent by whatever learns about the event: a webhook handler, a CI job, a git hook,
  or another workflow. An event wakes its run at once.
- **`awf tick`**, run on a schedule. It continues the runs whose timer is due, and the ones that
  crashed or failed.

Set up both. Without the first, no events arrive. Without the second, no timer ever fires on a
parked run.

## A run that needs both

This workflow starts when a deploy finishes, waits an hour for the service to settle, then has an
agent check it. A rollback during that hour ends the run without a check:

<<< @/../examples/site/guide/hosting-events.ts#workflow

The sample is checked and tested:
[`examples/site/guide/hosting-events.ts`](https://github.com/romanlv/agentswf/blob/main/examples/site/guide/hosting-events.ts)
and its test.

The deploy pipeline starts the run with an event:

```sh
awf emit --target ~/ops/post-deploy.ts --id api-v42 deploy.done '{"service":"api","version":"v42"}' --event-id api-v42
```

```text
accepted post-deploy/api-v42: started
```

The run reaches the race and parks, and `awf runs` shows it waiting:

```text
post-deploy/api-v42  parked       11-01 16:14  0s        api v42 settling · until 11-01 17:14
```

Then one of two things wakes it:

- a rollback, sent the same way (`awf emit … --id api-v42 deploy.rolled-back '{"version":"v42"}'`),
  which continues it at once;
- the first `awf tick` after the hour, which continues it with the timer due, so the checker runs.

## `awf tick` on a schedule

The same tick starts the runs of workflows [turned on with schedules](/guide/schedules).

```text
<!--@include: @/../packages/engine/src/help/tick.txt-->
```

awf adds a project to `~/.awf/projects` the first time a run with events starts in it, or
`awf schedule add` turns a workflow on there, so one
scheduled `awf tick --all` covers every project on the machine. Each time it runs, for every run
of a workflow with events, `awf tick`:

- **continues a parked run** whose wait has something to take: a timer that is due, or an event
  that arrived while an earlier wake couldn't start the run;
- **continues a crashed or failed run**, unless it is `stuck`: three failures in a row, the first
  included, counting crashes, failed attempts and processes that never started, whoever woke it;
- **starts a run that has no attempt yet**, which happens when the event that made it couldn't
  start its process;
- **leaves the rest**: a running run, one you stopped or cancelled, and one that returned. Of
  workflows without events, only runs a schedule started are looked at: one never launched is
  launched, and a schedule's latest that failed is reported.

It prints a line for each run it started or woke, and nothing when there was none:

```text
continued post-deploy/api-v42: timer
continued post-deploy/web-v17: crashed
```

A run it can't wake until you act, one that is `stuck` or one it can't read, gets a line on stderr
and makes it exit 1, so a scheduler that watches exit codes tells you; the other runs are still
woken. So do a failed scheduled run that isn't retried, and a [scheduled](/guide/schedules) workflow
that no longer loads.

Before it wakes a run, it checks what that run's agents have opened before, in the environment
the run would get: each of their harnesses' logins and the Herdr session. A run that fails the
check isn't woken, gets a line on stderr saying what to fix, and makes the tick exit 1. No attempt
is written, so the run is no nearer `stuck`, and the first tick after the fix wakes it.

The check knows only what a run has recorded. A run whose first agent never opened, as when its
first login check failed, has recorded no harness, and a tick wakes it unchecked; `awf emit` and
`awf run --id` check nothing. Such a run still fails on a missing login and is `stuck` after
three, so gate a scheduled command that starts runs on `awf doctor`, as [cron](#cron) shows.

Every wake takes the run's lock, so a tick that comes while an event is waking the same run
continues it once, not twice. Overlapping ticks are harmless, and the schedule is only how late a
timer may be: with a tick every five minutes, the checker above starts up to five minutes after
the hour.

### Check the machine

On a new machine, or after a login changes, run `awf doctor` in the project before you schedule
anything:

```text
$ awf doctor
no metered key  ready
claude login    not ready: Claude subscription authentication is required (claude.ai login or `claude setup-token`); `claude auth status` reads as unknown. A woken run gets none of the waker's tokens or settings: logins come from the project's .env, and /work/api has none. The waker has CLAUDE_CODE_OAUTH_TOKEN, which a woken run does not get
codex login     ready
pi login        skipped: pi is not on the PATH a woken run gets
cursor login    skipped: cursor-agent is not on the PATH a woken run gets
agy login       skipped: agy is not on the PATH a woken run gets
herdr session   skipped: awf starts Herdr session awf itself when a run needs it
```

It checks the harnesses on your `PATH`, or the ones you name, in the environment a woken run gets
rather than your shell's, and exits 1 while anything is not ready. Here the token is only exported
in the shell: putting it in the project's `.env` fixes it. Run from a terminal, it can't show all
a scheduler's run gets, such as access to the keychain or the `PATH` a run recorded; `awf tick`'s
own check covers a woken run. [awf doctor](/reference/awf#doctor) has its options.

### cron

On Linux, one line in `crontab -e` ticks every five minutes:

```sh
*/5 * * * * PATH="$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin" awf tick --all >> "$HOME/.awf/tick.log" 2>&1
```

A scheduled command that starts a run, rather than waking one, passes no check of its own: put
`awf doctor` before it, naming the harnesses its agents use, so a missing login starts nothing:

```sh
0 6 * * * cd /work/api && PATH="$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin" awf doctor claude && awf run flows/daily.ts --id daily >> "$HOME/.awf/daily.log" 2>&1
```

`awf` runs on Bun, so `PATH` must hold Bun's `bin` directory, which cron's short default `PATH`
doesn't.

### launchd

On macOS, a launch agent does the same. Save this as
`~/Library/LaunchAgents/wf.agents.tick.plist`, with `/Users/you` replaced by your home directory
(launchd doesn't expand `~` or `$HOME`):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>wf.agents.tick</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/you/.bun/bin/awf</string>
    <string>tick</string>
    <string>--all</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/Users/you/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>StartInterval</key>
  <integer>300</integer>
  <key>StandardOutPath</key>
  <string>/Users/you/.awf/tick.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/you/.awf/tick.log</string>
</dict>
</plist>
```

```sh
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/wf.agents.tick.plist   # load it
launchctl bootout gui/$(id -u)/wf.agents.tick                                     # remove it
```

## Sending events with `awf emit`

```text
<!--@include: @/../packages/engine/src/help/emit.txt-->
```

`awf emit` works on the machine that holds the project: it finds the run through the workflow
file, in the nearest directory above it holding `.awf/`. So the sender runs there too, whatever it
is:

- **A webhook handler** on that machine turns a request into `awf emit`, with the event's data as
  its JSON and the source's delivery id as `--event-id`.
- **A CI job** on a runner on that machine runs `awf emit` as a step, as the deploy above does. A
  hosted runner can't reach the project; it calls a webhook on the machine instead.
- **Another workflow** sends with `wf.emit(target, id, name, data, { eventId })`, checked by `tsc`
  against the target's events. Started by `schedules` or a scheduler of your own, such a workflow polls
  a system and sends each change it sees:
  [`examples/event-sketches/mr-tick.ts`](https://github.com/romanlv/agentswf/blob/main/examples/event-sketches/mr-tick.ts)
  sketches one for merge requests.

Give each occurrence an `--event-id`, such as the delivery id or a commit, so a sender that retries
is safe: the same id again is `duplicate`, not a second event, and it still wakes the run if the
first try couldn't. The exit code tells a handler what to answer:

| Exit | What happened | A handler |
| --- | --- | --- |
| 0 | `accepted`, `duplicate` or `refused` (the run returned, or the event can't start one) | answers success |
| 1 | the run's process didn't start, and the event is kept for the next event or `awf tick`; or the target file couldn't be loaded | answers a server error, so the source retries: with the same `--event-id` a retry is a `duplicate` that wakes the run |
| 2 | the event or the command is wrong: a usage error; a target that declares no events, sits directly in your home directory, or whose `prepare` refuses a run with no arguments; an event name, data or id the target doesn't take | answers a client error |

## TUI agents

A run woken by cron, launchd or a webhook has no terminal, and it doesn't need one. Its TUI agents
open as they always do, in the Herdr session named `awf`, which awf starts headless when it isn't
running. So the sample's codex agent keeps its default placement, a TUI in a Herdr pane, and you can watch a woken run's agents
from any terminal:

```sh
HERDR_DISABLE_SOUND=1 herdr session attach awf
```

The one requirement is that `herdr` is on the run's `PATH`, as the harnesses are (see the catches
below). [Harnesses](/guide/harnesses#where-panes-go) covers panes and placement.

## Catches

- **A woken run doesn't get your shell's environment.** Its process gets the `PATH` recorded when
  the run was made, a few plain variables such as `HOME` and `LANG`, and the project's `.env`. It
  doesn't inherit the environment of whatever woke it, cron, `awf emit` or `awf wake`, so a token
  exported there never reaches it: put a variable a woken run needs in the project's `.env`.
  `awf doctor` checks the logins as such a run would see them.
- **The `PATH` that sticks is the first sender's.** A run made by an event records the sender's
  `PATH`, and every attempt after uses it to find `claude` or `codex`. A webhook or CI job with a
  short `PATH` makes runs that can't find their harnesses or `herdr`: give it a `PATH` that holds
  them.
- **A failing run gets two more tries, then stops.** After a crash or a failure, the next tick or
  event continues it; the third failure in a row leaves it `stuck`, and nothing wakes it again.
  `awf logs` says why it failed; once it's fixed, `awf runs {run}` says what to run next.
- **A parked run waits out its timer.** Once you've fixed what parked it, `awf wake {run}` fires
  the timer its wait takes now, rather than at its due time, and continues it.
- **A stopped or cancelled run stays that way.** Neither a tick nor an event continues it; you do,
  as [Runs](/guide/runs) shows.
- **A workflow that polls on a timetable** takes [`schedules`](/guide/schedules), which hold the
  next run while one is still going. Started from a crontab line of your own instead, nothing does.

## See also

- [Programs](/guide/programs): the same calls from a Bun program, typed from the workflow, with
  no `awf` process per event.
- [Events](/guide/events): the workflows these commands wake, their events, timers and waits.
- [Durability](/guide/durability): what a continue reuses and redoes.
- [Following runs](/guide/following-runs): `awf runs` and `awf logs`.
- [Workflow API: Events](/reference/workflow-api#events): `wf.emit`, `awf tick` and parking, in full.
