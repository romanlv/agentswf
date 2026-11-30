---
title: Run a whole workflow inside a sandbox
type: story
status: todo
priority: P3
epic: sandbox
discovered_in: "story 004, 2026-09-25"
depends_on: ["046"]
---

# Run a whole workflow inside a sandbox

Run the engine and the workflow code inside a docker box or on a remote machine, so every agent and
the control plane live there together.

**Built for srt in [[046-workflow-in-a-box|story 046]]**: `awf run --in srt` (or `--in {file}`),
the provider seam's `box`, and awf-lab's box on it. What is left here: docker
(`awf run --in docker:{image}`), a remote machine, nesting, and watching a remote run. Where the
engine runs is the operator's choice, not the workflow's.

Notes:

- **This is the natural shape for remote execution.** The control plane is a unix socket whose
  connection is the agent's authority, and it does not cross a network (`permissions.md` open
  question 3). With the engine on the remote machine, sockets and session files are local there.
  Only the invocation and `out.json` travel.
- **A docker box would give the engine a proxy.** `awf run --in` with `{ "docker": { "image": … } }`
  would let the engine put the docker provider's proxy in front of the box's network.
- **Open questions:**
  - Can story 004's providers nest inside such a box? For example, srt inside a Linux box needs
    bubblewrap.
  - How are the credentials and the run directory carried in and out of a remote machine? For a
    local box, 046 answers: `seedHome`'s copy-in and refresh-only write-back, and a run root the
    box writes.
  - How does the operator watch progress from outside a remote machine? A local box passes the
    inner `awf run`'s output through.
