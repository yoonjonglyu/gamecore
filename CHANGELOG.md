# Changelog

All notable changes to this project will be documented in this file.
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.4.0] - 2027-01-02

[Release and upgrade guide](docs/RELEASE_1_4.md) · [한국어](docs/RELEASE_1_4.ko.md). Final review: 337 tests / 40 suites; nine exports, six sample worlds, 10,000-tick golden trace, Edge controls and isolated tarball passed.

### Added
- **Turnkey Authoritative Multiplayer Layer (`ryuis-gamecore/net`)**: Added 9th package entrypoint exporting `SYNC_PROTOCOL_VERSION`, `encodeWireMessage`/`decodeWireMessage` (strict canonical JSON validation), `ClientTransport`/`ServerTransport` interfaces, deterministic `SimulatedNetworkLink` (latency, jitter, drop, duplicate, reorder, `wireEncode`), `AuthoritativeRoom` (manifest check, actor-spoofing guard, per-tick input rate limits, auto replay recording, late-join sync), and `ClientSessionAgent` (prediction, fast-path/rollback, lost-ACK recovery, automatic `sync_request`).
- **04 · Net Sync Lab Browser Sample**: Added `examples/browser-samples/netsync.mjs` & `netsync.html` (`/net-sync`), linked across all four sample worlds (`01 Rune Vault`, `02 Authority Lab`, `03 Relay Yard`, `04 Net Sync Lab`), and covered lossy packet convergence in `pnpm run verify:examples` plus `tests/net_authoritative_room.test.ts` (`332 tests across 40 suites`).
- **05 · Rift Crypt & 06 · Tag Action Trial Browser Samples**: Added hack & slash ARPG (`examples/browser-samples/rift.mjs`, `rift-view.mjs`, `rift.html`, `/rift`) and real-time tag-action RPG (`examples/browser-samples/tagaction.mjs`, `tagaction-view.mjs`, `tagaction.html`, `/tag-action`) samples using existing zero-dependency GameCore APIs (`SpatialGridSystem`, `DropTable`, `AffixGenerator`, `EquipmentSystem`, `FSMSystem`, `StatusReactionRegistry`, `GachaEngine`, `Blackboard`) with live 60fps Auto-Pilot Canvas adapters, instant manual takeover, card-based HUD, 6-way `.sample-nav`, and deterministic verification in `pnpm run verify:examples` and `pnpm run verify:examples:browser`. [Net Sync Lab](docs/gamecore-net-sync.png) / [Rift Crypt](docs/gamecore-rift-crypt.png) / [Tag Action Trial](docs/gamecore-tag-action.png).
- **Client Prediction & Rollback Reconciler (`SessionReconciler`, `applyPatchToCheckpoint`)**: Added dedicated reconciliation for `SimulationSession` separating confirmed vs. predicted hashes, fast-pathing matching predictions without live rollback, rolling back and replaying only unacknowledged inputs on misprediction, keeping far-future inputs once, and delivering `onConfirmedFacts` strictly once per confirmed tick range.
- **Opt-In Bucket Merkle Incremental Hashing (`incrementalHashing`, `hashBucketSize`, `edit()`)**: Added per-entity dirty tracking and bucket Merkle root hashing (`SimulationSessionOptions.incrementalHashing`, `CommandContext.edit()`, `SessionPatchLog` cached reference skipping, and O(K + B) surgical patch verification), achieving **10,000-entity 0% mutation `step p50 = 0.041 ms` (4,458× faster)** and **1% mutation `step p50 = 2.462 ms` / `patch p50 = 2.709 ms` (70× / 128× faster)** while preserving default canonical hashing untouched.
- **Standardized Subsystem State Codecs (`createStateCodec`)**: Added 1-line `createStateCodec()` helper along with `exportState()`/`importState()` across `BehaviorTreeMemory` (plus per-agent `RepeatNode` counters), `DialogueSession` (`DialogueSessionState` without re-triggering `onEnter`), `GachaEngine` (`GachaEngineState`), `CombatSystem`, `SkillSystem`, and `MovementSystem`.
- **Offline Tarball Smoke & Expanded CI**: Added `scripts/verify-tarball.mjs` (`pnpm run verify:tarball`), wired `verify:examples`, `verify:3d`, and `verify:tarball` into `.github/workflows/ci.yml`, expanded `scripts/verify-entrypoints.mjs` / `scripts/check-exports.mts`, and added `tests/v14_reconciler_codecs_incremental.test.ts` (325 tests across 39 suites).
- **Session Runtime Extensions (`SimulationSession`, `SessionReplay`)**: Added opt-in `phaseStructuralIsolation` (per-phase structural spawn barrier), transactional post-commit `SessionFact` delivery (`emitFact` / `subscribeFacts` / `onCommitFacts`), automatic `state: 'derived'` cache rebuild on checkpoint restore and surgical patch apply (`SpatialGridSystem.rebuildDerivedState` / `SessionSystemEntry.rebuildDerived`), and dedicated `SessionReplayRecorder` / `verifySessionReplay` (exported from root, `/core`, and `/serialization`) with empty-tick playback and divergence diagnostics (`firstDiffPath`, `rngUsageCounts`).
- **API & Guard Additions**: Added `StatPipeline.invalidateAll()`, `World.structureVersion`, `WorldSerializer` `DeserializeOptions.skipClone`, `SaveManager.serialize()` custom `serializer` option, and `SaveManager.deserialize()` `maxBytes` & prototype-pollution key checks.
- **Integration & Regression Tests**: Added `tests/session_advanced_runtime.test.ts` covering Stage 1 bug fixes, phase isolation, transactional facts, replay divergence reporting, and tick-by-tick split checkpoint/patch parity across shared immutable `BehaviorTree` memory, delayed combat queues, `TurnSystem`, and derived `SpatialGridSystem`.

### Changed
- **`WorldDiffer` Hot-Path Caching**: Added entity/component signature caching and per-key blackboard JSON caching to skip unchanged entities and redundant deep copies (`createDelta()` improved to `2,238 ops/s` on 100 entities).
- **Hot-Path Performance Optimizations**: Accelerated `crypto.ts` (`TextEncoder` fast path, reused `W` schedule, direct big-endian reads, 256-entry hex lookup table); converted `CanonicalCodec` to zero-wrapper single-pass `stringifyCanonical` with lazy error paths and a bounded key-quote cache; replaced `JSON.parse(JSON.stringify)` in `WorldSerializer` with single-pass `detachJsonValue`; switched `World.hash()` to single-pass canonical stringification; added `structureVersion`-keyed query caching, removed redundant pre-canonicalization in `computeStateHash()`/`_applyVerifiedPatch()`, added lightweight `_captureCommittedRenderInput()` for `RenderSnapshot3D`, entity-signature caching in `SessionPatchLog`, and O(K) surgical patch application (`_applyVerifiedPatch`) with silent reversible rollback.
- **Documentation, Skills & Benchmarks**: Synced `README.md`, `README.ko.md`, `docs/SESSION_REVIEW.md`, `docs/SESSION_REVIEW.ko.md`, `skills/gamecore/SKILL.md`, and `.agents/skills/gamecore-developer/SKILL.md` to `v1.4.0` with updated test counts (`325 tests across 39 suites`), runtime selection guide, and standard vs. `incrementalHashing` matrix benchmarks.

### Fixed
- **Network release boundaries**: validate nested sync messages before dispatch, bind client welcome/sync/ACK to expected identity and room, check the actual state hash before confirming a checkpoint, and preserve quota/actor on duplicate join. Add optional host `authorizeJoin` admission validation; actual authentication remains a transport/host responsibility.
- **`DefaultPostHitMiddleware`**: Respected `ctx.rounding` via `applyRounding()` instead of hardcoding `Math.round`.
- **`CombatSystem`**: Snapshotted and cleared `_pendingAttacks` before iteration so attacks queued inside listeners are preserved on the next tick, and guarded against duplicate `stats:died` emission on reflected self-kills.
- **`StatPipeline`**: Tracked and cleaned stale dynamic formula dependencies on `defineStat()`, and sorted modifier summation by `sourceId` for insertion-order-independent determinism.
- **`StatusEffectSystem`**: Ignored non-positive and non-finite `delta` values in `update()`.
- **`Entity.notifyUpdated()`**: Passed `isStructural = false` to avoid invalidating `World` query caches on in-place field mutations.
- **`benchmarks/simulation_matrix.bench.ts`**: Configured `limits` and `maxHistoryBytes` for the 10,000-entity row so full patch round-trips complete without hitting default bounds or evicting the prior tick.

## [1.3.0] - 2026-12-31

### Interactive examples 01 and 02

- Package Rune Vault (turn-based RPG) and Authority Lab (local deterministic server/client prediction and replay), with Canvas/DOM presentation and loopback server. No new runtime dependency. All three worlds share local navigation and the README gallery, while the original Relay Yard entry remains available.
- Preserve exact inventory slot IDs, split stacks and allocator state when serializing worlds. Legacy snapshots infer the next slot ID from surviving IDs, or recover quantities as before when IDs were absent.
- Verify checkpoint continuation, grid collision, combat, loot, delta and reconciliation through Node and Edge browser controls. [Rune Vault](docs/gamecore-rune-vault.png) / [Authority Lab](docs/gamecore-authority-lab.png) / [Reconciled](docs/gamecore-authority-reconciled.png).

### Relay Yard verification world

- Ship [the maintained 3D example](examples/verification-3d/README.md) ([한국어](examples/verification-3d/README.ko.md)) with a loopback server, original WebGL 2 adapter, deterministic fixture and browser runner. No new runtime dependencies or additional package entrypoints.
- Node and Edge matched every split-run tick and both trace digests across 10,000 ticks and 20,000 ordered commands. Verified manual movement, contact, camera, clip phase and restored state through browser controls. [Screenshot](docs/relay-yard.png) · [Raw measurements](docs/relay-yard.json).
- Confirmed all ten example files in npm pack dry-run and repeated the Node, Edge and localhost checks from an offline tarball install. The second 10,000-pose frame median was 652.7 ms, showing substantial variability on this shared host.
- Fixed the initial clipped view and separated frame pacing from readback. Local median frame intervals were 16.6 / 72.7 / 301.4 ms for 100 / 1,000 / 10,000 poses with one moving actor. Full snapshot projection and tick hashing exceeded the 50 ms budget at both larger scales. See the example for machine, scope and reproduction details.

### 1.3 preview review

- **Checkpoint compatibility** — The session manifest now identifies the `session-2` contract, root seed, stream setup, command/task names and scheduling limits. Older preview checkpoints and patches require a new baseline. The existing 1.2 save and replay formats are separate. See [migration and verification](docs/SESSION_REVIEW.md) and [한국어 검토 기록](docs/SESSION_REVIEW.ko.md).
- **Deterministic continuation** — Preserve consumed internal sequence IDs, disabled systems and sub-microsecond rounding carry. Freeze phase order, reject reentrant steps, duplicate system instances, unsafe deadlines and opaque callbacks. Copy task arguments across scheduling and recurrence.
- **Restore safety** — Validate allocator, codec coverage, stream words, task deadlines, host fields, receipts and pending commands. Compare staged data against the canonical target, swap ECS data without intermediate notifications and reverse codec imports on failure. Successful restores signal `snapshot_restored`. Codecs must support reversible imports. A failed tick still requires recovery from a trusted checkpoint.
- **Patch consistency** — Detach history from callers, reject malformed keys, invalid payloads and conflicting target ticks, carry execution flags and counters, and drop local inputs already covered by the authoritative tick.
- **3D presentation** — Add `captureRenderSnapshot3D` and `sampleRenderFrame3D` to root and spatial exports. Project detached poses with asset revisions, tick-based clip progress, coordinate conversion and correction-aware interpolation. Bound grid scans for extreme cell ranges. Rendering, asset loading, physics and device tracking remain host responsibilities.
- **Package checks** — Resolve inspector codecs through World. Exercise all eight package names in ESM and CommonJS, declarations in NodeNext, optional React isolation, constructor identity and checkpoint-to-render integration. Correct the parity test that previously requested the latest state instead of resuming from tick 3.

### Added
- **P0 Deterministic Simulation Session (`SimulationSession` / `createSimulationSession`)**: Opt-in fixed-contract simulation runtime implementing the `SIMULATION_DESIGN` P0 specification (`Clock` realtime microsecond accumulator with `clampedUs`/`droppedSteps` reporting vs. strict `turn` mode rejecting `advance()`/`scheduleDelayUs()`, deterministic `(tick, actor, seq)` input sealing with bounded receipt-window deduplication/conflict/expiration checks, `debugStep()`, and complete `Checkpoint` capture + isolated atomic `restoreCheckpoint()`).
- **Static System Dependency Graph Compiler (`compileSystemGraph`)**: Pre-execution validation of `Phase` (`decision` → `resolve` → `movement` → `index`), unique IDs, `requires`/`after` dependencies, reverse-phase rejection, cycle path diagnostics, and unordered `read-write`/`write-write` resource conflict detection.
- **Serializable Deterministic Task Scheduler (`DeterministicTaskScheduler`)**: Per-session monotonic task IDs, registered named handlers + canonical JSON arguments, `(dueTick, id)` execution order, next-tick zero-delay semantics, and `maxTasksPerTick` enforcement.
- **Order-Independent Named RNG Streams (`RngStreamManager`)**: Named PCG32 streams derived via `sha256(rootSeed :: stream :: name)` with per-stream consumption counters and reference-preserving `importState()`.
- **Canonical JSON Codec (`CanonicalCodec`)**: Shared UTF-16 key-sorted canonical JSON validator/hasher rejecting circular references, functions, `undefined`, non-finite numbers, and prototype-pollution keys while normalizing `-0` to `0` and enforcing byte/depth/item limits.
- **TurnSystem Checkpoint State**: Added `TurnSystem.exportState()` and `TurnSystem.importState()` (`TurnSystemState`) for lossless round/queue/cursor checkpoint restoration.
- **P1 Session Change Tracking & Patch Convergence (`SessionPatchLog`, `computePatchOps`, `applySessionPatch`)**: Per-session tick history with tick/byte retention bounds, per-consumer acknowledgement cursors (`ackConsumer`, `pullSync`), coalesced/revert-omitted patch generation, RNG/timer/codec `tail` convergence, atomic pre-validated patch application, and automatic checkpoint fallback on cursor expiration or oversized patches.
- **P1 8-Entrypoint Smoke Verification (`scripts/verify-entrypoints.mjs`)**: Expanded `pnpm run smoke` to verify all 8 package exports (ESM & CJS + paired `.d.ts`/`.d.cts` declarations), non-React isolation across the 7 non-React entrypoints, root-vs-subpath constructor identity, and per-entrypoint bundle sizes.
- **P1 Modular Codec Injection & `/core` Decoupling**: Removed static imports of `defaultComponentRegistry` and `defaultWorldSerializer` from `World` and `SimulationSession` via `ComponentSerializerLookup` / `SessionWorldSerializer` injection (`World.setDefaultSerializerRegistry`, `SimulationSession.setDefaultWorldSerializer`, `ComponentRegistry.createEmpty()`), keeping `ryuis-gamecore/core` free of domain component bloat while preserving full backwards compatibility.
- **P2 Deterministic 3D Spatial Hash Grid (`SpatialHashGrid3D`)**: Opt-in 3D spatial partitioning with explicit `unit` (`meter`/`centimeter`/`unit`), `coordinateSystem`, `(distanceSq, id)` tie-breaking, `queryRadius`, `queryAABB`, and `findNearest` (exported from root and `ryuis-gamecore/spatial`).
- **Section 9 Workload Benchmark Matrix (`pnpm run bench:matrix`)**: Added `benchmarks/simulation_matrix.bench.ts` measuring `SimulationSession.step()` and `SessionPatchLog` `p50`/`p95`/`p99` latencies and checkpoint/patch byte sizes across `100 / 1,000 / 10,000` entities and `0% / 1% / 10% / 100%` mutation rates.

### Fixed
- **FixedStepRunner Turn Mode**: Pass `1` turn instead of `stepMs` into `world.update()` when `FixedStepRunner` runs in `mode: 'turn'`.
- **TimerScheduler Per-World IDs**: Scoped `TimerScheduler` task ID allocation per instance instead of a shared static counter.

---

## [1.2.0] - 2026-11-26

### Added
- **Unified Command Bus (`CommandBus`)**: Single validation, middleware, queueing (`enqueue`/`flush` by target tick), dispatching, and auto-recording pipeline across built-in `CoreCommands` (`combat:attack`, `skill:use`, `movement:move`, `equipment:equip`, `equipment:unequip`, `inventory:add`, `inventory:remove`, `fsm:transition`, `turn:end`) and custom project commands (`command:dispatched` / `command:rejected` events).
- **Fixed-Timestep Simulation Runner (`FixedStepRunner`)**: Frame-rate-independent fixed-step simulation loop (`step`, `advance` with `alpha` interpolation factor and spiral-of-death clamping), periodic hash checkpointing, runner state export/import, and integrated replay verification (`runner.replay()`, emitting `simulation:tick`).
- **Integrated Runtime & DX API on `GameWorldManager`**: Added `manager.commands`, `manager.runner`, `manager.dispatch()`, `manager.enqueue()`, `manager.step()`, `manager.advance()`, `manager.startRecording()`, `manager.stopRecording()`, `manager.registerModule()`, optional `cueQueue` & `data` wiring, and `options` forwarding on `manager.load()`.
- **Master Data & Content Validator (`DataValidator` / `DataManager.validate()`)**: Zero-dependency static checks for blueprint skill/item/equipment cross-references, `StatPipeline` circular formula dependencies, `DialogueTreeData` dangling links and unreachable nodes, and `GachaPoolConfig` rates and pity bounds.
- **Snapshot Ring Buffer & Client Reconciliation (`SnapshotBuffer`)**: Tick-indexed snapshot ring buffer (`capture`, `restore`, `reconcile`) enabling optimistic client prediction, fast-path server hash confirmation, and rollback + unacked command replay on misprediction.
- **Tree-Shakeable Subpath Exports**: Added subpath entry points `ryuis-gamecore/core`, `ryuis-gamecore/combat`, `ryuis-gamecore/spatial`, `ryuis-gamecore/serialization`, `ryuis-gamecore/ai`, and `ryuis-gamecore/data` alongside `.` and `./react` with paired NodeNext `.d.ts`/`.d.cts` declarations.
- **Debug Inspector, Reference Demo & Benchmarks**: Added `WorldInspector` (`inspectEntity`, `inspectWorld`, `diffWorlds`, bounded event timeline), `examples/authoritative_arena.ts` (server-authoritative reconciliation & cue sync demo), and `benchmarks/core.bench.ts` (`pnpm run bench`).
- **Multi-Seed Determinism & Subsystems Verification**: Added `tests/simulation_runtime.test.ts`, `tests/determinism_property.test.ts`, `tests/stage2_data_snapshot_subpaths.test.ts`, and `tests/stage3_inspector_arena.test.ts` covering twin-seed parity, variable frame-rate invariance, mid-run Save/Load equivalence, auto-replay checks, validation, reconciliation, and inspection.

### Fixed
- Persist the entity-ID allocator across save/load, rollback and delta synchronization; include it in deterministic hashes. Legacy save data still loads using the highest remaining ID.
- Isolate JSON snapshots from live nested component/blackboard objects and from public snapshot accessor mutation.
- Preserve command actor IDs in replay records and replay fixed ticks without applying frame time scale twice. Legacy checkpoints retain their original hash schema.
- Raise minimum Node.js runtime to `>=22.12.0` (Node 20 is no longer supported); typecheck, test, build and smoke-test on Node 22/24 in CI.

- **Per-World Deterministic Entity IDs**: Moved automatic entity ID allocation into `World._nextEntityId` (synced in `createEntityWithId`), eliminating cross-world static ID leakage so parallel worlds, replays, and server/client simulations start with identical deterministic IDs.

---

## [1.1.4] - 2026-11-25

### Fixed
- **Packaging & NodeNext Type Declarations**: Split `exports` conditions into `"import"` (`.d.ts`/`.js`) and `"require"` (`.d.cts`/`.cjs`), added `scripts/fix-dts.mjs` for NodeNext-compatible relative declaration specifiers, removed duplicate `src/index.js` and legacy `src/model/*` files, and exported `ItemDef` as `export type` along with spatial grid interfaces.
- **ECS Core Lifecycle & Memory Leaks**: Unbound displaced components on `Entity.add()`/`removeAllComponents()`/`clear()`, allowed `EventBus.off()` to cancel `once()` wrappers and cleaned empty listener sets, cleaned `World.destroy()` subscriptions/schedulers/maps, guarded `TimerScheduler` against non-finite deltas/counts and listener exceptions, prevented duplicate `World.addSystem()`, and fixed `Blackboard.fromRecord()` stale key cleanup.
- **Determinism, Canonical `World.hash()`, & Serialization**: Eliminated non-deterministic `Date.now()` / `Math.random()` defaults in `QuestsComponent` and `InventoryComponent`, upgraded `World.hash()` to canonical recursive key sorting with full component coverage, registered `StatusEffectsComponent`/`StatModsComponent`/`SkillsComponent`/`ItemDefComponent` and `InventoryComponent.maxWeight` in `defaultComponentRegistry`, fixed unpaired UTF-16 surrogate encoding in `crypto.ts`, synced tags & deleted blackboard keys in `WorldDiffer`, and required explicit `{ allowLegacySignature: true }` in `SaveManager.deserialize()` with migration cycle/downgrade guards.
- **Combat, Skills, Status, Equipment & Progression**: Applied `magicPen` for magical attacks in `DefaultDamageCalculator`, blocked dead attackers and emitted accurate `BarrierComponent` remainders and reflect/lifesteal events, prevented `SkillSystem` + `StatusEffectSystem` double-ticking, fixed `ExtendedStatsComponent` default HP (`100` / alive), added `StatusEffectSystem` reaction recursion guard and catch-up DoT loop, prevented swap loss when inventory is full in `EquipmentSystem`, scoped `QuestSystem` kills to `killerId`, and prevented reviving dead entities on level-up.
- **Spatial, AI, Dialogue, Idle, Gacha, Data & Factory**: Isolated `MovementSystem` entity collisions by `mapId` and snapshotted queues, fixed `SpatialHashGrid.findNearest` `Infinity` radius scans, checked integer bounds in `GridMap.inBounds`, blocked diagonal corner-cutting across dynamic obstacles in `GridPathfinding`, hardened `FieldOfView` input guards and `extraBlocking`, made `RepeatNode` stateful across `RUNNING` ticks, handled missing initial nodes in `DialogueSession`, preserved overcapped stamina in `OfflineProgressEngine`, fixed Gacha/DropTable/AffixGenerator edge cases, and applied blueprint equipment stats & `itemId: 0` in `EntityFactory`.
- **Docs, Skills & CI**: Aligned `README.md`, `README.ko.md`, `docs/*.md`, `skills/gamecore/SKILL.md`, `.agents/skills/gamecore-developer/SKILL.md`, and `examples/dungeon_crawler.ts` (`EquipmentComponent` & single auto-loot drop), bumped CI `pnpm` to `10`, and added `pnpm run smoke` to CI.

---

## [1.1.3] - 2026-10-19

### Fixed
- **React `useComponent` Hook Re-render Bug**: Changed snapshot evaluation from component reference to `entity.version`, enabling components mutated via internal properties and `entity.notifyUpdated()` to trigger React re-renders correctly.
- **A* Pathfinder Step Limit Signal**: Added `maxStepsExceeded?: boolean` to `PathResult` and raised the default `maxSteps` from 2,000 to 10,000, clearly distinguishing between unreachable targets and step-budget exhaustion.
- **Gacha Pity Zero Invalidation**: Fixed issue where `hardPityCount: 0` caused permanent 100% top-tier drops; values `<= 0` and unset pity options now safely disable pity mechanics without inflating base drop rates.
- **Fail-Closed Custom Constraints**: Unregistered custom constraint handler IDs now fail-closed (`ok: false`) to prevent accidental constraint bypass caused by typos.
- **Level Constraint Component Unification**: Enhanced `ConstraintChecker` level checks to inspect `ProgressionComponent.level` as well as `ClassComponent.level`, resolving initial level evaluation discrepancies.
- **EventBus Exception Isolation**: Enclosed individual listener dispatches within `try/catch` blocks and iterated over static snapshot arrays, ensuring that one failing listener cannot prevent subsequent listeners from executing.
- **TurnSystem Round Initialization Cache**: Updated `TurnSystem.startRound(entities)` to immediately cache supplied entities, preventing `currentEntityId` from resolving to `undefined` before `update()` is called.

### Added
- **Presentation Protocol (Cue) Runtime Wiring**: Wired `AttackRequest.cue` in `CombatSystem` and `StatusReactionRule.cueEffect` / `onReaction.emitCue` in `StatusEffectSystem` to actively dispatch `cue:triggered` events and push into optional `CueQueue` instances.
- **LootSystem Automatic Death Integration**: Extended `stats:died` payload with optional `killerId`, enabling `LootSystem.onInit` to automatically queue and distribute loot/experience to killer entities upon fatal combat.

---

## [1.1.2] - 2026-10-14

### Fixed
- **Plain Node.js ESM Import Resolution**: Bundled ESM and CJS outputs using `tsup` to resolve relative file extension requirements in raw Node.js (`ERR_MODULE_NOT_FOUND`).
- **WorldDiffer Static API Compatibility**: Added static helper methods (`WorldDiffer.captureSnapshot`, `WorldDiffer.createDelta`, `WorldDiffer.applyDelta`) matching documentation while maintaining full instance support.
- **SaveManager Security Hardening**: Expanded HMAC checksum scope to include `version` and `timestamp` (preventing version downgrade and replay attacks), and implemented constant-time comparison to protect against timing attacks.
- **SeededRandom Robustness**: Guarded seed parsing against `NaN`, `Infinity`, and non-finite numbers; upgraded `fork()` to derive child PRNGs from 64-bit entropy.
- **Package Optimization**: Disabled `.map` generation to reduce published bundle size from ~896KB down to lightweight distribution files.
- **Documentation Alignment**: Updated `SaveManager` recipes across `README.md` and `README.ko.md` to demonstrate proper `result.success` handling.

---

## [1.1.1] - 2026-10-14

### Changed
- Relicensed under **Apache License 2.0** for enhanced patent, trademark, and contributor protection.
- Updated minimum Node.js runtime requirement to `>=20.12.0` (for modern Vitest/Rolldown ESM tooling).
- Added multi-language documentation (`README.md` in English, `README.ko.md` in Korean).
- Established CI/CD automation and community templates (`.github/workflows/ci.yml`, issue/PR templates).

---

## [1.1.0] - 2026-10-11

### Added
- **Multiplayer Delta Sync (`WorldDiffer`)**: Lightweight network delta snapshotting (`createDelta`, `applyDelta`) for state replication across clients, spectator modes, and server-authoritative setups.
- **Entity Hierarchy System (`HierarchyComponent`, `HierarchySystem`)**: Parent-child relationship management with coordinate offset tracking (`offsetX`, `offsetY`) and cascading destruction (`cascadeDestroy`).
- **Save Envelope Metadata**: Arbitrary custom metadata bundling directly within HMAC-signed save envelopes (`SaveManager`).
- **Offline Idle Progress Engine (`OfflineProgressEngine`)**: AFK reward simulation with time caps, stamina recovery, and deterministic stage/drop simulation.
- **Branching Dialogue System (`DialogueSession`)**: Graph-based dialogue sessions with blackboard condition evaluations, session variables, and automated side-effect callbacks.
- **2D Grid FOV & LOS (`FieldOfView`)**: Bresenham raycasting field of view, line-of-sight checks, and fog-of-war for tilemaps and tactics.
- **Behavior Tree AI (`BehaviorTreeRunner`)**: Composable reactive AI system with `SelectorNode`, `SequenceNode`, `ActionNode`, `ConditionNode`, and `InverterNode`.
- **Gacha & Pity Engine (`GachaEngine`)**: Deterministic gacha mechanics with soft/hard pity counters, banner rate-ups, and guaranteed drop logic.
- **Developer AI Skills**: Built-in Antigravity IDE and Gemini CLI developer skill recipes for rapid game prototyping.

### Changed
- Preserved original entity IDs across deserialization and network delta patches via `World.createEntityWithId()`.
- Overloaded `PositionComponent` constructor to accept both numeric coordinates `(x, y)` and property objects `{ x, y, z }`.

---

## [1.0.0] - 2026-10-10

### Initial Release
- **Pure ECS Core**: 0-dependency, high-performance Entity-Component-System with tag querying and lifecycle hooks.
- **Event-Driven Architecture**: Decoupled `EventBus` with typed events and subscriber management.
- **Deterministic PRNG**: PCG32 pseudo-random number generator for cross-platform simulation parity and replayability.
- **Combat Pipeline**: Pluggable 4-stage combat lifecycle (`onPreHit`, `onDamageCalculate`, `onShieldAbsorb`, `onPostHit`).
- **4-Stage Stat Pipeline**: Declarative formula calculation: `(Base + Flat) * (1 + Percent) * (1 + Amp)`.
- **Global Blackboard**: Typed global key-value store for world flags, quest states, and game progression.
- **Timer Scheduling**: Frame-accurate delayed and periodic task scheduler (`schedule`, `scheduleEvery`, `scheduleTurns`).
- **FSM State Machine**: Action gating (`canMove`, `canCast`, `canAttack`) and automated transition state machine.
- **2D Spatial Hash Grid**: High-speed continuous coordinate spatial partitioning with $O(1)$ radius and AABB queries.
- **Quest & Achievement Tracking**: Automatic event-driven objective counters and reward distribution.
- **Presentation Protocol (`CueQueue`)**: Clean decoupling of audio/VFX cues (`sfx`, `vfx`, `shake`, `flash`) from simulation logic.
- **HMAC Save Integrity**: SHA256 checksum signatures and schema migration pipeline to prevent local save tampering.
