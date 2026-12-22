# Context Compactor

Store UTF-8 logs locally and give a shell-capable agent a bounded preview. Requires Node.js 24 with SQLite FTS5. The optional capture wrapper uses Bash. Run `npm ci` for the MCP server, token counting and integration tests. The byte-only CLI works with Node alone.

See [runnable use cases](docs/use-cases.md) and [agent instructions](AGENTS.md).

```sh
printf 'start\nerror timeout\n' | node cli.mjs compact --query timeout --json
node --test
```

| Command | Behavior |
| --- | --- |
| `node cli.mjs compact [--query WORDS] [--bytes N] [--json]` | Save stdin. Preview the tail by default, or rank matching parts. |
| `node cli.mjs auto [--query WORDS] [--bytes N] [--json]` | Return the full output without saving when it fits. Otherwise index it like compact. |
| `node cli.mjs search ID --query WORDS [--bytes N] [--json]` | Search one source in the current store. |
| `node cli.mjs show ID` | Stream exact original bytes without a header or cap. |
| `node cli.mjs checkpoint "next step"` | Replace the current session note (2,048 UTF-8 bytes). |
| `node cli.mjs resume` | Return the note and up to eight most recently saved distinct source IDs. |
| `./capture.sh [--auto] QUERY COMMAND [ARG ...]` | Save combined command output and emit a JSON preview up to 2,048 bytes. |

## Agent output

Each JSON reply includes a numeric `source`, `preview` text, `matched` and `partial`. A query miss gives `matched=false` and empty text. Tail mode gives `matched=null`. Silent JSON ingestion returns a null source without saving anything. Plain mode rejects empty input.

`partial=true` means some candidate text was omitted due to clipping or the 1,000-part limit. For a query this concerns the matching parts only. A preview may add line breaks and ellipses. The default 4,096-byte limit covers all stdout including JSON escaping and the final newline. Minimums are 64 bytes for text and 128 for JSON.

The wrapper reports producer and compact exit codes on stderr. It returns the producer code if capture succeeded, otherwise the compact code. Node may also emit an experimental SQLite warning on stderr.

## Scope and limitations

- The default session store is `.context-compactor/store.sqlite` under the working directory. Set `CONTEXT_COMPACTOR_DIR` to pin a directory across commands. IDs are local to that store. Full inputs persist in plaintext. Exclude the directory from version control and avoid sensitive inputs.
- Input is buffered in decoded blocks before the write transaction. Maximum 32 MiB, valid UTF-8, no NUL bytes.
- FTS5 BM25 ranks matches for any of up to 32 distinct words. Statistics span the store. Thai search uses tokens without dictionary segmentation.
- Long lines split near 1,024 UTF-16 units, preserving ordinary word boundaries and line endings where possible. An individual identifier can extend a part up to 4,096 UTF-16 units plus its line ending. Longer tokens may split. Re-ingest older logs to benefit from the new boundaries.

## Routing and memory

Use `--session build_1` on any command or set `CONTEXT_COMPACTOR_SESSION`. Names accept 1–64 ASCII letters, digits, underscores or hyphens. Each named session has a separate SQLite file. IDs are meaningful only with their store and session. Sessions organize data within a trusted local environment. They provide no user access controls.

A repeated byte-identical capture in one session reuses its source ID and updates recency. Older databases remain readable. Data saved before version 0.2 has no fingerprint until re-ingested. Checkpoints are explicit, last write wins. The tool does not read chat history.

Use `--tokens 256` on compact, auto or search to constrain the entire preview with the o200k_base tokenizer in addition to the byte limit. Minimum 64 tokens. The preview may leave room unused. MCP framing, stderr and prompts are outside this limit. Auto skips storage and filtering for a fitting reply, including when a query was provided. A null source with nonempty text means direct output. Use compact for guaranteed retention of nonempty inputs.

## MCP over stdio

Start `node /absolute/path/to/mcp.mjs` from an MCP client with an explicit writable store. An example client entry is in [mcp.example.json](docs/mcp.example.json). Replace both paths. The client launches the process and handles the stdio handshake.

| Tool | Arguments |
| --- | --- |
| compact | text, optional auto, query, bytes, tokens, session |
| search | source, query, optional bytes, tokens, session |
| checkpoint | note, optional session |
| resume | optional session |

The response text contains JSON. MCP previews accept 128–65,536 bytes and optionally 64–16,384 tokens. For command logs use the shell wrapper first so raw logs stay outside the model context. The server accepts supplied text and never launches shell commands. The client must explicitly invoke the tools. No global hooks are installed.

## Performance caveats

- The index stores one row per part. In a single local synthetic run, 1 MiB of two-byte lines produced a 12.1 MiB database in 422 ms. The same input size in 1,024-byte lines produced 1.7 MiB in 16 ms. Both repeated captures took about 4 ms. These measurements include opening a fresh store and indexing in an already running Node process. Content and line counts differed.
- Captures buffer input before committing. SQLite indexing and tokenization are synchronous and can delay other requests on the same server. The store has no automatic expiry. Monitor disk use for long sessions.
