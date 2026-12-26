# Quote dispersion v0.1.0

## Goal
Deliver a typed Node ESM library and CLI for keyless BBO comparison on ten Siebly SDKs, with offline fixtures and opt-in convergence limit orders.

## Decisions
- Isolate concurrent venue calls, normalize symbols and sizes, and exclude invalid or stale quotes. Use interpolated quartiles, 10% symmetric trimming and median-normalized bps. Report fee assumptions and quote currency substitutions.
- Share analysis across scan, NDJSON watch, plans and read-only MCP tools. Keep SDK attribution defaults. Use explicit confirmation and environment credentials for live operations and prohibit fixture execution.
- Serialize durable local reservations and receipts. Limit orders to $100 each, $250 per rolling hour, $500 per UTC day and three pending/open. Fail closed on ambiguous outcomes. Bind cancellation to the recorded venue, order and credential identity.
- Use only loopback mocks during development. Disclose Hyperliquid referral and potential 0.1% builder fee.

## Acceptance and tests
- Offline math, CLI, ESM, MCP, journal and SDK HTTP tests cover ten public books and ten signed order payloads including attribution.
- Typecheck, build, lint and test pass. Verify the live public test fails without its opt-in. Never run against production during development.
- Pack and scan all shipped files, install in isolation and exercise help, ESM and strict consumer types. Include npm-first usage and MIT license.
