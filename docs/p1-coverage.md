# P1 exit coverage

| P1 exit criterion | Named test | File |
| --- | --- | --- |
| Invalid actions cause zero side effects | `rejects operation outside scope` | `tests/policy.test.ts` |
| Invalid envelopes cause zero side effects | `rejects actionCount mismatch without side effects`, `rejects oversized envelope` | `tests/protocol.test.ts` |
| Malformed JSON is rejected | `rejects actionCount mismatch without side effects` and `parseEnvelope` malformed-JSON branch | `tests/protocol.test.ts` |
| Duplicates cause no duplicate dispatch | `deduplicates a replay by hash` | `tests/journal.test.ts` |
| Same request ID with changed hash is rejected | `rejects same request ID with a changed hash` | `tests/journal.test.ts` |
| Oversize payloads are rejected | `rejects oversized envelope` | `tests/protocol.test.ts` |
| Secrets are redacted | `redacts bearer tokens and credential assignments` | `tests/log.test.ts` |
| Journal and checkpoint state persist | `writes append-only entries and checkpoints atomically` | `tests/journal.test.ts` |
| Dependency cycles are rejected | `rejects dependency cycle`, `rejects unknown task dependency` | `tests/policy.test.ts` |
| Relay identity is recorded | `records a Luna relay identity and Run`, `rejects a terminal handle as coordinator identity` | `tests/identity.test.ts` |
| Uncertain operations are recorded without relaunch | `records uncertain operations and never creates a fresh identity` | `tests/journal.test.ts` |
| Response sentinel and action count bind completion | `accepts matching response and sentinel` | `tests/protocol.test.ts` |
| Canonicalization and local hash are stable | `canonicalizes actions and computes a stable local hash` | `tests/protocol.test.ts` |
| Replay response causes one dispatch | `replay of identical Gemini response does not create a second dispatch` | `tests/e2e/recovery.test.ts` |
| Relay restart preserves Run and Dispatch reconciliation | `reconciliation survives relay restart by same Run and Dispatch` | `tests/e2e/recovery.test.ts` |

P1 exit verification: `npm run typecheck && npm test && npm run build`.
