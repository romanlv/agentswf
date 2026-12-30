# Messaging patterns for awf's local control plane

What five systems teach about messages between a local engine and terminal agents. The protocol awf
took from them is in [`messaging.md`](../design/messaging.md). None is a dependency: each adds a
daemon, a runtime or a second record, and none can prove that a terminal agent saw a prompt.

The common lesson is that one `delivered` boolean lies. Admitted, offered, observed and processed are
different facts, and after a dispatch may have run, a timeout means "maybe processed", not
"rejected".

## Akka Typed Reliable Delivery: acknowledgement

Delivery to a mailbox isn't processing; only the consumer can confirm that, with `Confirmed`.
Controllers resend, deduplicate and apply the consumer's flow control. A durable queue changes a
producer's confirmation to mean *stored*. Its timeout example returns `MaybeAccepted`
([guide](https://doc.akka.io/libraries/akka-core/current/typed/reliable-delivery.html)).

- **Taken:** typed levels of acknowledgement, stable message ids, redelivery with deduplication, and
  an honest "maybe".
- **Not taken:** a JVM actor runtime, in a module documented as subject to change.

## Erlang/OTP: liveness

A monitor gives a correlated `DOWN` event with a reason when a process exits, and `noproc` at once for
an absent one. Process aliases are reply addresses that can be deactivated
([processes](https://www.erlang.org/doc/system/ref_man_processes.html)). Supervisors bound restarts,
so a child that keeps failing escalates
([supervision](https://www.erlang.org/doc/system/sup_princ.html)).

- **Taken:** peer death as an event, not a guess from a timeout; a session incarnation, whose
  authority never passes to its replacement; revocable reply routes; restart policy apart from
  liveness.
- **Careful:** a live process can be wedged, or accept input without starting a turn. Exit is a fact;
  a missed heartbeat is a suspicion.

## Cap'n Proto RPC: granted routes

A reference both names an object and grants the right to call it, scoped to its connection, and dies
with it ([RPC protocol](https://capnproto.org/rpc.html)).

- **Taken:** a route is granted, never ambient; a request carries a private right to reply; stale or
  over-scoped use is refused at admission.
- **Not taken:** promise pipelining, object tables, three-party introduction.

## HashiCorp `go-plugin`: owning a subprocess

The host launches the child, reads a versioned handshake line from stdout, connects to the address in
it, and owns the startup timeout, the kill and explicit reattach data
([internals](https://github.com/hashicorp/go-plugin/blob/main/docs/internals.md),
[client](https://github.com/hashicorp/go-plugin/blob/main/client.go)).

- **Taken:** the engine owns the endpoint and the child, negotiates a version, and reattaches
  explicitly.
- **Not taken:** the stdout handshake, since a terminal agent's stdout is its UI. Its magic cookie is
  a UX feature, not authentication
  ([tutorial](https://github.com/hashicorp/go-plugin/blob/main/docs/extensive-go-plugin-tutorial.md#handshake)).

## NATS Core and JetStream: vocabulary

Core request/reply answers `no responders` at once when nobody listens, and delivers at most once
([request/reply](https://docs.nats.io/learn/core-nats/request-reply)). JetStream tells "the server
stored it" from "the consumer acknowledged it", and has retry (`nak`), give up (`term`) and still
working (`in-progress`), with a cap on deliveries
([acknowledgement](https://docs.nats.io/learn/jetstream/acknowledgment)).

- **Taken:** a fast "nobody there", with a deadline still behind it for races and stalls; stored told
  apart from acknowledged; bounded redelivery.
- **Not taken:** `nats-server` for one engine. JetStream would keep a false success durably, not solve
  observation. Reconsider for several engines or remote brokers.
