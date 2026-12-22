# Context Compactor

![Context Compactor — Keep logs local. Give agents the relevant lines.](docs/banner.svg)

[**Quick start**](#quick-start) · [**Blue Team demo**](#what-would-a-daily-security-review-cost-in-tokens) · [**MCP setup**](#connect-an-agent) · [**CLI reference**](docs/reference.md) · [**ตัวอย่างภาษาไทย**](docs/use-cases.md)

A command fails overnight. Your agent needs the error, the events that led up to it, and a way to check the original log. Context Compactor saves UTF-8 output in local SQLite and returns a searchable source ID with a short preview.

## Quick start

Use Node.js 24 with SQLite FTS5. The first demo needs Bash and awk. It runs without installing packages.

```sh
git clone https://github.com/terngphrp/context-compactor.git
cd context-compactor
./examples/log-triage.sh
```

The demo creates **10,005 synthetic lines** in a temporary directory. It finds a checkout failure between two blocks of healthy probes. The first JSON reply is 121 bytes.

```json
{"source":1,"matched":true,"partial":false,"preview":"09:42:05 ERROR trace=ck781 checkout status=504 elapsed_ms=5000\n"}
```

Run the follow-up command printed by the demo. Searching for `ck781` reveals **two inventory timeouts** before the 504. A card decline belongs to a different request. The trace narrows the investigation, but it doesn't explain why inventory was slow.

## What would a daily security review cost in tokens?

```sh
npm ci
node examples/blue-team.mjs
```

The demo replays **three synthetic days** with one event per minute. It runs the real index, retrieves cases, checks yesterday's IDs and writes a checkpoint. Each day has its own source in the same session.

| Day | Full log | Tool replies | Evidence returned |
| --- | ---: | ---: | --- |
| Dec 1 | 33,125 | 53 | No new review flags |
| Dec 2 | 33,158 | 286 | Endpoint quarantine pending and a six-minute audit collection gap |
| Dec 3 | 33,140 | 242 | Overdue access approval and yesterday's quarantine closure |
| **Total** | **99,423** | **581** | **3 of 3 seeded review cases retrieved** |

**99.42% fewer input tokens in this fixture.** Counts use `o200k_base` on the raw logs and the workflow's JSON replies. This measures retrieval, not a model's ability to detect incidents. It excludes prompts, tool calls, protocol framing and generated answers. [Read the method and limitations →](docs/blue-team.md)

> [!WARNING]
> A severity-only search missed the medium-priority access review. Adding the explicit `review` tag recovered it. An empty result only tells you what matched your query.

## Use your own logs

```sh
export CONTEXT_COMPACTOR_SESSION=build_1
./capture.sh 'error timeout' npm test
```

The wrapper merges stdout and stderr, prints a JSON preview and reports both exit codes on stderr. Use the **producer's exit code** to decide whether the command passed. A line such as `fail 0` still matches `fail`.

| Task | Command |
| --- | --- |
| Keep the full log and rank matching lines | `node cli.mjs compact --query timeout --json < build.log` |
| Skip storage when the complete reply fits | `./capture.sh --auto error npm test` |
| Follow a trace within a token budget | `node cli.mjs search "$id" --query ck781 --tokens 128 --json` |
| Compare the original bytes locally | `node cli.mjs show "$id" \| cmp - build.log` |
| Leave a note for the next session | `node cli.mjs checkpoint "Check inventory latency for ck781"` |
| Recover the note and recent IDs | `node cli.mjs resume` |

Set `id` to the returned `source`. IDs belong to a specific store and session. Identical captures in one session reuse the same ID.

## Connect an agent

Run `npm ci`, then copy the [MCP client example](docs/mcp.example.json) into your client's configuration. Replace both absolute paths. Give the shell and MCP server the same `CONTEXT_COMPACTOR_DIR` and `CONTEXT_COMPACTOR_SESSION`.

The stdio server exposes **compact**, **search**, **checkpoint** and **resume**. It never runs shell commands. Capture large logs in the shell first so the agent can query them without pasting them into chat.

> [!IMPORTANT]
> Captures persist in plaintext until removed. Use a private store and redact secrets before ingestion. Inputs must be valid UTF-8, at most 32 MiB, with no NUL bytes.

[Agent workflow](AGENTS.md) · [Limits and performance](docs/reference.md#performance-caveats) · [Run the tests](tests) with `npm test` · [MIT](LICENSE)
