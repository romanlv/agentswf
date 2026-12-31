# agy, Google's Antigravity CLI, as a harness, A1–A21

What `agy` does that a harness definition rests on, measured 2026-12-16 on agy 1.5.32 (Google
login, Google AI Pro plan), Herdr 0.9.5, mostly on `gemini-4-neon-low`. The definition is
[`harnesses/antigravity.ts`](../../packages/harness/src/harnesses/antigravity.ts); its fixtures, captured in these
probes, are under `packages/harness/src/usage/fixtures/antigravity-1.5.32/` and
`packages/harness/src/harnesses/fixtures/login/agy-*`.

| | question | verdict |
|---|---|---|
| A1 | how does a headless turn take its prompt? | `-p` takes it as an argument only, and `-p -` is the prompt `-`. **`--input-format stream-json --output-format stream-json`** reads it on stdin, one `{"event":"user","message":{"content":…}}` per turn, and prints `init`, a `step_update` per step and a closing `result` with `conversation_id` and `response` |
| A2 | does a resume keep the context? | **yes**, `--conversation {id}`; it runs at the `--model` it is given, and its transcript logs the switch |
| A3 | can it be told a conversation id ahead? | **no** |
| A4 | what does its agent's shell hold? | `ANTIGRAVITY_CONVERSATION_ID`, the conversation; also `ANTIGRAVITY_AGENT`, `_AGENTAPI_EXE`, `_APP_DATA_DIR`, `_CSRF_TOKEN`, `_LS_ADDRESS`, `_LS_VERSION`, `_PROJECT_ID`, `_ROOT_CONVERSATION_ID`, `_SOURCE_METADATA`, `_TRAJECTORY_ID`, all withheld from agents |
| A5 | where does it log usage? | `brain/{id}/.system_generated/logs/transcript_full.jsonl` under `~/.gemini/antigravity-cli`, a row per step, written as each ends; a model response and a compaction's checkpoint carry `input_tokens` (uncached), `cache_read_tokens` and `output_tokens`, the response its `model`. Its `output_tokens` holds the thinking: at `high`, 2,941 of them for a one-number answer, 2,938 thinking (the stream's `thinking_tokens`). The `result`'s `usage` is the whole conversation's, not the turn's. `transcript.jsonl` beside it repeats the rows with arguments as strings; `conversations/{id}.db` holds them as protobuf |
| A6 | does it print dollars? | **no** |
| A7 | what moves its state? | **only `HOME`**: `ANTIGRAVITY_APP_DATA_DIR` and the other `ANTIGRAVITY_*` directories it names move nothing. A moved `HOME` loses its login, which is in the macOS keychain; `GEMINI_API_KEY` is ignored under a Google login |
| A8 | billing and plan | `agy login --status` exits 0 with `Signed in as {account} (Google OAuth).`, 1 without a login. `agy usage --json` reads the quota with no model turn: per group of models, a weekly and a 5-hour window as the fraction remaining. `agy -p /credits` showed 0 credits to spend past the plan |
| A9 | fork | headless `/fork` is refused (`not available in print mode`). **ACP's `session/fork`** (`agy acp`, `initialize` then `session/fork {sessionId, mcpServers: []}`) answers a new conversation id with no model call; the fork resumes with its parent's context, and its transcript holds its own steps only, numbered on from its parent's |
| A10 | does a fork read its parent's cache? | **no**: every fork's first request read 0 of ~10k tokens from the cache, then its later requests within the turn read their own. A resumed conversation's later turns do read across processes. Its prompt names its conversation, which a fork changes |
| A11 | compaction | **`/compact {focus}`**, headless on a resume and in the TUI. Headless, a `checkpoint` step ends `DONE`, and agy then answers once on the default model; in a pane, a `Conversation compacted` rule. The summary is the transcript's `CHECKPOINT` row. Asked after, the agent kept what the focus kept and called the dropped fact unknown, but **the summary quotes every user prompt verbatim**, so a fact told in a prompt survives any focus |
| A12 | effort | `--effort` takes `none`, `low`, `medium`, `high`, `xhigh`, `max`; each model some (Neon `low`–`xhigh`, Claude's `low`–`high`), and agy refuses one a model lacks, or a variant id given another effort, before any turn. `--model gemini-4-neon --effort high` logs `gemini-4-neon-high`. A pane relaunched with `--conversation` at another model and effort kept its context |
| A13 | its TUI | `--dangerously-skip-permissions` ran shell commands unasked, though the status line says `auto`. A directory not yet trusted opens on `Do you trust the contents of this project?`, the cursor on Yes; `--settings '{"trustedWorkspaces":[…]}'` trusts that one directory only, not its subdirectories. Ready shows `? for shortcuts`; an interrupt draws `Interrupted · What should Antigravity CLI do instead?` |
| A14 | Herdr | `herdr agent start --kind agy` detects it, and Herdr reports its pane's agent as `agy`, the harness's name |
| A15 | skills | `.agents/skills` from the working directory up to the repository root, and `~/.gemini/config`; nothing but `HOME` turns the operator's off |
| A16 | a missing login | headless exits 1, `Error: authentication required. Run 'agy' to log in, then retry.` on stderr; the TUI opens on `Welcome to the Antigravity CLI. You are currently not signed in.` A refused login was not captured: no made-up one can be put in the keychain |
| A17 | what in a project does it run? | hooks (`hooks.json`) and plugins, which carry their own hooks and MCP servers, from a customization root: `.agents`, `.agent`, `_agents` or `_agent` (its built-in `agy-customizations` docs). A sandbox's protected paths now cover them |
| A18 | is the session Herdr's integration reports a pane's own? | **not always**: its `antigravity-cli` hook (v4, a `PreInvocation` hook in `~/.gemini/config/hooks.json`) reports each invocation's conversation. A turn that used a subagent reported the parent, the subagent twice, then the parent. A subagent's conversation opens on a system message, not the prompt, and answers its parent by `send_message`, later. awf finds a pane's conversation by its prompt's marker, among those whose prompt is the operator's (`USER_EXPLICIT`) |
| A19 | does it run in a sandbox? (agy 1.6.7, srt 0.0.80, 2026-12-31) | **yes, headless and in a pane.** Its login is also in `antigravity-oauth-token` in its state, and a copy of that alone signs in under a moved `HOME`; this changes A7. It binds a local port at start, `--no-server` or not, and opens a terminal per shell command, so srt needs `allowLocalBinding`, which also opens the host's loopback, and `allowPty`. It exits where `www.googleapis.com` is closed. A pane opens on a first-run setup until `cache/onboarding.json` says it is complete |
| A20 | what turns its web search off? (1.6.7) | **an agent whose `tools` leave it out**, by `--agent`: asked to search, it had no such tool. A `permissions.deny` of `search_web(*)` did not: the search ran |
| A21 | what shows that search was off? (1.6.7) | the transcript's `tool_calls`. The stream's `init.tools` lists `search_web` whatever the agent has |

## The evals, live on 2026-12-16

`harnesses`, `compaction`, `fork` (six cases, its cache check set aside for agy, A10), `effort`,
`calling-session` (inside Herdr), `messaging` (`agy` and `agy-tui`), `tools` (with `slow`: agy
hands a shell command back after 5 s, and the tool ran once for its 15 s) and `open` passed for agy.
On `gemini-4-neon-low` the tools lesson's heredoc was chained onto a line with `&& \`, in a pane
twice and headless once, and the call arrived empty; on `gemini-4-neon-medium`, which quick-check
now uses, it did not.
