# @agentswf/definitions

Reads the `.md` files a workflow's agents and routers are defined in, and checks them against its code.

This package is internal to [agents.wf](https://agents.wf). It is published so that
[`agentswf`](https://www.npmjs.com/package/agentswf) can depend on it, and its exports change
without notice between versions. Install `agentswf` instead, and import `agentswf/definitions`:

```sh
bun add -g agentswf
```

[Definitions](https://agents.wf/guide/definitions) says how to write one.

MIT licensed. Source: [github.com/romanlv/agentswf](https://github.com/romanlv/agentswf/tree/main/packages/definitions).
