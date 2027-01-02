# GameCore 1.4.0 — Release and upgrade guide

[한국어](./RELEASE_1_4.ko.md) · [README](../README.md) · [Changelog](../CHANGELOG.md) · [Earlier checkpoint review](./SESSION_REVIEW.md)

GameCore 1.4.0 extends the platform-independent deterministic simulation core from 1.3.0. Rendering, operating-system APIs, physics engines and secure network transport are still host responsibilities. No new runtime dependency is required (React is an optional peer).

## What's new

| Area | New or improved | When to use |
| --- | --- | --- |
| Simulation | `phaseStructuralIsolation`, transactional `SessionFact`, derived-cache rebuild, `SessionReplayRecorder` and `verifySessionReplay` | Deterministic gameplay, checkpoint restoration, replay validation |
| Prediction | `SessionReconciler`, `applyPatchToCheckpoint` | Client prediction and rollback, confirmed vs. predicted state, exactly-once confirmed facts within the retained session |
| Network | `ryuis-gamecore/net`, `AuthoritativeRoom`, `ClientSessionAgent`, wire codecs and `SimulatedNetworkLink` | Host-managed authoritative room synchronization and repeatable network fault simulation |
| State codecs | `createStateCodec()` plus standard state import/export for behavior-tree memory, dialogue, gacha, combat, skills and movement | Include subsystem state in checkpoints and replay |
| Performance | Opt-in bucket Merkle incremental hashing, `ctx.edit()`, signature caching and bounded surgical patch verification | Large worlds where few entities change per tick |
| Core guards | Save size/key validation, deterministic stat ordering, combat queue and rounding fixes, structural-version query cache | Existing projects without adopting network or incremental APIs |

See the [changelog](../CHANGELOG.md) for complete changes. Previous reported benchmark results are workload- and machine-specific, not general frame-rate guarantees.

## Upgrade from 1.3

- Install `ryuis-gamecore@1.4.0`; Node.js 22.12+ is required. The root and previous subpaths remain, with a ninth entrypoint `/net`. ESM/CJS and matching NodeNext declarations are provided.
- Default canonical hashing remains the default. `incrementalHashing: true` is opt-in: use `ctx.edit()`/proper ECS notifications so mutations are tracked. Do not mix hashing modes or incompatible manifests between peers. Establish a new trusted initial checkpoint when changing hashing modes.
- Register deterministic systems, immutable command payload schemas and reversible codecs on both peers. Preserve original saves; test load, continuation and replay with your own game manifests before shipping a migration.
- Distinguish local prediction from committed effects. Use confirmed facts for presentation/effects that must not be duplicated on rollback; external I/O remains outside deterministic systems.
- `AuthoritativeRoom` accepts a transport, not a production socket server. Authenticate the transport's client identity, provide `authorizeJoin(clientId, actor)` for admission, validate game-specific permissions/payloads with `authorizeInput` and command handlers, and apply host-level connection/rate/size limits. Default actor matching is **not user authentication**. Set `expectedSessionId` on the client; the protocol rejects wrong-session and malformed synchronization envelopes. Retry join on a lost welcome; a new agent is needed after `disconnect()`. State hashes detect mismatches but do not authenticate messages. TLS, access tokens, connection lifecycle, anti-abuse and reconnect policy remain host duties.

## Six interactive examples

| Sample | Demonstrates |
| --- | --- |
| 01 Rune Vault | Turn-based ECS combat, equipment, loot, progression, restore |
| 02 Authority Lab | Command queues, delta sync and rollback |
| 03 Relay Yard | 3D spatial projection, host-side WebGL2 renderer and deterministic continuation |
| 04 Net Sync Lab | Two predicted clients, authoritative room, simulated loss, jitter, reorder and duplicate recovery |
| 05 Rift Crypt | Real-time ARPG, area queries, affix loot and equipment |
| 06 Tag Action Trial | Tag-action combat, timing, reactions and gacha state |

Run `pnpm run build && pnpm run demo:examples` in a checkout or `node node_modules/ryuis-gamecore/examples/browser-samples/serve.mjs` from an installation. Browse [the local gallery](http://127.0.0.1:4174/dungeon) only while its server is running. See [sample guide](../examples/browser-samples/README.md).

## Validation and roadmap

Release review (Windows, Node 22.17.1): typecheck and 337/337 tests in 40 suites passed, all nine ESM/CJS exports and declarations passed, isolated tarball passed, deterministic sample checks and 10,000-tick 3D split/restore golden trace passed. Edge verified controls, save/replay, matching hashes, 390px mobile layout and six-way navigation. CI exercises Node 22 and 24. The examples use simulated transport; real networks and external platform engines are not certified by these checks.

The [1.5 creature taming and base automation design](./CREATURE_SANDBOX_DESIGN.md) is a **draft roadmap**, not part of the 1.4 runtime API. Its capture, party storage, evolution, crafting and job-board concepts are not available in this release.
