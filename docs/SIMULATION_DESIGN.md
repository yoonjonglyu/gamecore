# RyuisGameCore | Simulation runtime design

[한국어](./SIMULATION_DESIGN.ko.md) · [README](../README.md) · [Architecture](./ARCHITECTURE.md) · [Systems](./SYSTEMS.md) · [Serialization](./SERIALIZATION.md)

> Review baseline **ryuis-gamecore 1.2.0** · `6d85b42fe6a1b454e52cbfcd517bd35f65ea2f96`. Sections 1–2 describe the checkout. Sections 3–9 propose an opt-in runtime. All new types are sketches.

**First decision** — Make a saved encounter continue identically. Save immediately before a delayed effect, restore into a fresh session, then compare the next damage, turn owner, spawned ID and random draw. A matching hash at load time covers only part of this test.

---

## 1. Current architecture

[GameWorldManager](../src/core/GameWorldManager.ts) composes services and default handlers. [World](../src/core/World.ts) owns entities, systems, a bus, blackboard, scheduler and RNG. The [dungeon example](../examples/dungeon_crawler.ts) wires systems manually and calls `update(16)`. The [arena](../examples/authoritative_arena.ts) drives separate simulations through steps, deltas and prediction correction. Both composition styles are valuable.

### 1.1 Execution trace

1. [FixedStepRunner](../src/simulation/FixedStepRunner.ts) scales frame time before clamping. Defaults are 16 ms, ten steps and a frame cap of step × count. Excess whole-step backlog resets the accumulator to zero. Manual steps honor pause, advance the tick, flush commands and temporarily set scale to one for the world update. Tick event and hook precede recording the checkpoint.
2. [CommandBus](../src/simulation/CommandBus.ts) partitions due inputs in queue order, stamps them with the flush tick, runs middleware, validator and handler, then records successful dispatches using the pre-middleware payload. Attack requests enter a system queue. Dispatch success alone says nothing about a later hit. A throwing handler may already have mutated state.
3. World flushes removals before and after [timers](../src/core/TimerScheduler.ts), rebuilds dirty query lists and iterates a snapshot of systems by descending priority. A dirty flag between systems can rebuild every list again. Pending entities remain addressable until flush even though serialization and hashing skip them. Map iteration follows insertion order while hashing sorts IDs.
4. Manager defaults run in the following order. Hierarchy is optional. Adding it at its default priority links movement and grid updates. A combat system reading that grid earlier in the tick sees the previous index unless explicitly refreshed.

```text
Turn 100 → FSM 95 → StatusEffect 90 → StatMod 85 → Skill 70
→ Combat 60 → Equipment 50 → Loot 40 → Progression 30
→ Movement 20 → [Hierarchy 18] → SpatialGrid 15
```

[EventBus](../src/core/EventBus.ts) synchronously traverses a listener copy, skips removed listeners and logs caught errors. [Entity](../src/core/Entity.ts) exposes explicit `notifyUpdated`. Direct field writes can bypass notifications. World batching coalesces component bus messages but calls `notifyChange` first. The observer version is therefore unsuitable as a transaction count or complete replication log.

### 1.2 What survives a boundary

| Mechanism | Preserved | Limit observed in source |
|---|---|---|
| [WorldSerializer](../src/serialization/WorldSerializer.ts) | Registered components, tags, blackboard, allocator, opt-in PRNG | JSON copy skips unregistered types. World hash uses the default registry with a fallback even when a custom serializer is used. |
| [SnapshotBuffer](../src/serialization/SnapshotBuffer.ts) | Detached entries, default capacity 64, PRNG on by default, optional runner state | Import restores tick and remainder without checking step size. Restore with runner state leaves the command queue in place. Divergent reconcile resets it and resubmits supplied later inputs. |
| [WorldDiffer](../src/serialization/WorldDiffer.ts) | Create, destroy, component and tag changes, blackboard changes and removals, allocator | Full serialization and JSON comparisons even for idle entities. No RNG, tick or base hash. One-argument static delta uses shared history. |
| [ReplayPlayer](../src/replay/ReplayPlayer.ts) + runner | Actions before advance, checkpoints after advance, legacy hash handling | Runner resets tick and queue but expects a prepared world. Playback ignores dispatch results. Without an explicit limit, last action or checkpoint determines duration. |

**Derived failure cases, not reproduced here.** A timer closure, [turn cursor](../src/systems/TurnSystem.ts) or future command may differ between worlds with identical hashes. A turn runner passes `stepMs` to a scheduler that subtracts the delta in turns. With 16 and a two-turn delay, the first step can consume both turns. A random draw alone can change the hash without producing any component patch.

## 2. Local evidence before documentation changes

Windows · Node v22.17.1 · installed tools · one run per command. **31 files, 272 tests passed**. No build or published artifact verification.

```powershell
.\node_modules\.bin\vitest.cmd run --no-cache --reporter=dot
.\node_modules\.bin\tsx.cmd --no-cache benchmarks/core.bench.ts
```

[Property tests](../tests/determinism_property.test.ts) cover paired streams, frame partitions, split save/resume and replay over 30/15/20/15 seeds respectively. [Release cases](../tests/release_determinism.test.ts) exercise allocator history, detached data, actor identity and legacy hashes. [Runtime](../tests/simulation_runtime.test.ts), [snapshot](../tests/stage2_data_snapshot_subpaths.test.ts) and [arena](../tests/stage3_inspector_arena.test.ts) cases cover command timing and correction. These fixtures do not establish equivalence for arbitrary plug-ins.

| [Benchmark](../benchmarks/core.bench.ts) | Warm-up / samples | ms/op | ops/s |
|---|---:|---:|---:|
| queryEntities × 1,000 | 100 / 2,000 | 0.0900 | 11,108 |
| queryRadius × 1,000 | 100 / 2,000 | 0.0555 | 18,024 |
| hash × 100 | 20 / 200 | 2.9495 | 339 |
| createDelta × 100 (unchanged) | 30 / 300 | 1.1227 | 891 |
| attack + step + HP reset | 100 / 1,000 | 0.0219 | 45,702 |

Workloads differ. Measure capture and hashing together on the same scene before choosing a checkpoint interval. These averages provide no tail latency, heap, browser or sustained throughput guarantee.

---

## 3. Proposed execution contract

Keep the dependency-free TypeScript kernel synchronous and single-writer per session. For a pinned manifest M and sealed inputs I, require `step(M, S[t], I[t+1]) → (S[t+1], facts)`. Compare results only across tested runtime profiles. Exclude wall time, frame interpolation, presentation, transport and storage handles. Game rules, assets and platform solvers remain host choices.

```ts
type Clock = { mode: 'realtime', stepUs: number } | { mode: 'turn' }
type Input<C> = { [K in keyof C & string]: Readonly<{
  type: K, payload: C[K], actor: string, seq: number, tick: number
}> }[keyof C & string]
type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
type Task = { id: number, dueTick: number, handler: string,
              args: Json, everyTicks?: number, remaining?: number }
type Phase = 'decision' | 'resolve' | 'movement' | 'index'
interface SystemSpec {
  id: string
  phase: Phase
  requires: readonly string[]
  after: readonly string[]
  reads: readonly string[]
  writes: readonly string[]
  state: 'stateless' | 'derived' | { codec: string }
}
```

### 3.1 Clock and transaction

- **Realtime** — Host converts elapsed time to integer microseconds with carried rounding error, applies speed once and caps input. Consume up to N steps and preserve the fractional remainder. Report discarded whole steps and capped time separately. Authoritative playback uses explicit ticks and never skips simulation to catch up. Pause freezes accumulation and admission to the active tick. Apply pause requests between ticks. Speed zero freezes frame-driven advancement. Explicit debugging steps require a separate control.
- **Turn** — One accepted turn advance consumes one turn. Reject frame advancement in this mode. Convert real-time delays by ceiling division once at registration, only under a realtime clock. Order scheduled work by (dueTick, id), use positive integer intervals and world-local IDs, and defer newly scheduled zero-delay work to the next tick. Bound executions per tick. Overflow faults the tick deterministically.

```text
Ready(t) → Seal(t+1) → Commands → Timers → Decision → Resolve
         → Movement → Hierarchy → Index → Commit(t+1) → Publish
                         failure before commit → Faulted → Restore
```

1. Seal only validated, copied inputs for the next tick. Reject late inputs and out-of-window future ticks. Assign identity from authenticated host context. Dedupe by session, actor and sequence, reject conflicting duplicates, and order by tick, canonical actor ID then sequence. Persist a bounded receipt window and reject expired sequences. Use deterministic rule-specific initiative for contested actions where ID order would bias gameplay.
2. Check ownership, resources and cooldown against current staged state before spending. Return typed rejection with no write or draw. Queue valid intents. Execute due tasks, then systems. Keep the manager ordering within resolution unless a new ruleset explicitly changes it. Distinguish accepted attack, resolved miss and rejected action. Commands produced during processing target a later tick. Internal same-tick effects use bounded phase queues, never recursive public dispatch.
3. Commit only after invariants pass. Publish immutable facts with (session, tick, ordinal) once. On system error discard the working session and reconstruct from last verified checkpoint plus committed inputs. Hold the previous read view until recovery. Observer failure is logged outside simulation. Suppress cues during replay and release confirmed effects once, with a host deduplication ledger for irreversible rewards.

### 3.2 ECS lifetime and extension points

Compile the manifest before spawning. Validate unique IDs, required services and phase direction. Topologically sort each phase with stable ID ties. Reject cycles and unordered read/write or write/write conflicts with a dependency path. Construct per-session instances once. Scope subscriptions and tasks to their owner. On teardown cancel tasks, unsubscribe and dispose in reverse dependency order. Never clear a shared host bus. Freeze registration during a run. A legacy `registerModule` callback must declare its hidden state before joining this profile.

`Reserved → Alive → PendingRemoval → Removed`. Use monotonic safe IDs without reuse within a session. Reject duplicate IDs and exhausted counters. Invalidate external handles on restore via a local epoch. Iterate a stable ascending ID list per phase. Staged value writes are visible to later ordered systems. Structural edits become visible at the next phase barrier. Pending entities immediately reject targeting. Resolve cascades and remove index entries before publish. No pending state may cross commit.

Expose read views plus `edit(id, type, fn)`, spawn, remove, schedule, emit and named RNG capabilities. Disallow escaped mutable references and promises in hooks. Workers may evaluate independent read-only jobs on detached views. Merge by fixed job ID at a barrier, reject stale epochs and never use completion order or timeout to choose a simulation result. Keep serial execution as the reference.

## 4. Checkpoints, saves and replay

```ts
type State = {
  tick: number, world: Json, nextTaskId: number, tasks: Task[],
  rng: Record<string, { state: string, inc: string }>,
  systems: Record<string, Json>, internalInputs: Input<Record<string, Json>>[]
}
type Checkpoint = {
  format: number, hashSchema: number, manifestId: string, clock: Clock,
  state: State, stateHash: string,
  ingress: { receiptWindow: Json, future: Input<Record<string, Json>>[] },
  hostResume?: { remainderUs: number, paused: boolean, speed: number }
}
```

- **Authority** — World contains IDs, nextEntityId, tags, registered values and simulation blackboard. Save turn order, round, cursor, persistent AI memory and pending domain work via system codecs. Require every other queue empty at commit. Save scheduled handler IDs and data, reject opaque callbacks. Rebuild spatial buckets, reverse links, stat caches and listeners from definitions. Omit UI, cue history and profiler state.
- **Identity** — Manifest binds clock, schema IDs, content digest, system order, rounding and RNG algorithm. Hash canonical (hashSchema, manifestId, clock, state). Keep external future arrivals and frame remainder outside that comparison so differently batched frames agree. Protect the complete checkpoint separately for durable saves. Replay reads sealed input logs only. Live resume restores ingress once and deduplicates retries.
- **Encoding** — Share one immutable codec registry among hashing, saving and diffing. Sort record keys by UTF-16 code units, entities numerically, component IDs and tags lexically. Preserve ordered arrays. Encode sets as sorted arrays, maps as typed pairs, BigInt as decimal strings. Reject cycles, functions, undefined and non-finite numbers. Normalize negative zero. Use bounded integers for resources, specified rounding at each rule boundary and golden vectors for fractional operations.
- **Randomness** — [SeededRandom](../src/math/SeededRandom.ts) exports state and increment as strings. Its fork consumes two parent draws. Retain shared-stream behavior for old recordings. New manifests require an explicit seed and a versioned stream initialization table independent of module registration. Persist each stream. Never let presentation consume combat draws. Compare draw counts per stream at the first divergence.

### 4.1 Restore protocol

1. Bound bytes before parsing, then depth, strings, counts, replay tick span and task frequency. Validate envelope shape and expected trust policy. [SaveManager](../src/serialization/SaveManager.ts) selects SHA-256 or keyed HMAC and supports explicit legacy verification. Treat unkeyed checks as corruption detection. Keep secrets in a trusted host. Require authenticated saves for trusted imports and prevent fallback to weaker modes. Track latest accepted revision externally where rollback of durable rewards matters.
2. Verify original envelope before migration. Separate package, save format, component, replay and hash versions. Replace global first-match migration selection in the new path with a frozen chain of pure forward transforms. Validate after each hop. Reject gaps, branches, newer schemas, forbidden prototype keys, invalid references and unknown authoritative types before construction. Map allowed fields explicitly instead of generic assignment as in the [registry fallback](../src/serialization/ComponentRegistry.ts).
3. Build an isolated session, load entities before links, restore RNG and tasks without firing gameplay hooks, rebuild derived state and verify the new canonical form. Compare only matching hash schemas. Swap the session atomically and dispose the old one. On failure retain live state and original bytes. Host writes a new revision, reads it back, then advances a current pointer while retaining the previous valid revision.

Legacy worlds without an allocator can derive max surviving ID + 1 (zero if empty), losing deleted high IDs. Missing timers, actor identity or RNG history cannot be inferred. Mark such imports as best-effort new sessions. Keep unmarked and v2 replay verification on their original paths. New replay headers require initial checkpoint, manifest, final tick and periodic hashes. Advance through idle ticks. Stop on first dispatch outcome or hash mismatch and report tick, input key, system and differing component path without private payloads.

## 5. Change tracking and correction

```ts
type Patch = {
  session: string, manifestId: string, hashSchema: number,
  baseTick: number, baseHash: string, tick: number, hash: string,
  ops: Array<{ op: 'spawn' | 'remove' | 'put' | 'drop' | 'tags' | 'boardSet' | 'boardDelete',
               key: string, value?: Json }>,
  tail: Omit<State, 'world'> & { nextEntityId: number }
}
```

Use a per-session change journal with per-consumer acknowledged cursors. Record the first preimage per entity/component, tag set or board key and the last committed value. Coalesce repeated writes, remove net no-ops, encode new entities in full and let destruction dominate prior edits. A spawn followed by removal still advances the allocator. Keep the complete non-world tail initially so a timer-only or RNG-only delta converges. Compare cost against full snapshots and switch to one when smaller.

Separate query membership invalidation from value changes. Maintain reverse component → query subscriptions for structural edits only. Keep full scans for legacy mutable systems. Run the journal beside full comparison in test builds and block rollout on any omitted write. Bound history by bytes and ticks. A slow consumer falling behind retention receives a full checkpoint.

**Apply** — Ignore an already verified target. Require matching session, manifest, base tick and digest, increasing target tick, valid operation shapes and existing update targets. Stage removals, creations, value changes, references and tail. Verify resulting hash before swapping or acknowledging. On gap, conflict or mismatch discard staging and request a checkpoint via host. Never invent a missing entity on update. Limit catch-up work per host frame without dropping ticks.

**Example** — Predicted tick 44 differs from confirmed tick 42 at the stored 42 boundary. Restore confirmed 42, prune later history, drop acknowledged commands, reapply distinct inputs for 43–44 and keep tick 46 queued once. If 42 is unavailable and only a patch from 42 arrives, request a full state. Track confirmed and predicted hashes separately. Transport, acknowledgement delivery and authority selection belong to adapters.

## 6. Domain contracts

| Source evidence | Proposed contract and acceptance case |
|---|---|
| [StatPipeline](../src/stats/StatPipeline.ts) caches dependencies and detects cycles. | Preserve clamp((base + Σflat) × (1 + Σpercent) × (1 + Σamp)). Pin formula IDs and modifier order by source. Restore base, stacks and resources, rebuild formulas from content, compare cached results to full evaluation after gear removal. |
| [CombatSystem](../src/systems/CombatSystem.ts) accepts a calculator and middleware, updates HP and emits facts and cues. | Freeze middleware order and rounding. Snapshot attacker and target at resolution. Apply hit, damage, barrier, HP and post-hit in order. Cap reflection and reaction depth. Emit death and loot once per life. Test lethal reflection, barrier break and cancelled skill costs. |
| [BehaviorTree](../src/ai/BehaviorTree.ts) has RUNNING and a mutable repeat counter. [DialogueSession](../src/dialogue/DialogueTreeEngine.ts) owns a node cursor. | Share immutable definitions only. Key memory by agent and node. Budget node visits per tick, resume a deterministic cursor, issue intents through the same rule checks. Save FSM timers, dialogue node and consumed choices. Restore without re-running entry rewards. Test two agents sharing a definition. |
| [Hierarchy](../src/systems/HierarchySystem.ts) applies offsets and handles missing parents. [Grid](../src/spatial/SpatialGridSystem.ts) tracks XY changes. [Hash grid](../src/spatial/SpatialHashGrid.ts) sorts neighbors by distance. | Reject cycles on attach, bound depth, resolve parent first, isolate map IDs, refresh moved and removed objects. Use (distance², ID) ties. Define perception against the last committed grid. Compare clustered and negative coordinates with brute force. Cache [FOV](../src/spatial/FieldOfView.ts) by map revision, origin, radius and options. Invalidate after occluder changes. |
| [GachaEngine](../src/gacha/GachaEngine.ts) keeps pool pity and a separate RNG reference. [Data guide](./DATA_AND_FACTORY.md) and [extension guide](./EXTENSIBILITY_GUIDE.md) cover definitions and plug-ins. | Validate references, rates, pity and formula graphs at boot via DataValidator plus module schemas. Pin immutable definitions. Commit pity, stream advance, inventory and receipt together. Test retry at guarantee threshold and full inventory. Host validates offline duration and submits a capped input. Content tuning and entitlement checks stay outside the kernel. |

## 7. Public API and platform boundary

[package.json](../package.json), [root](../src/index.ts), [entries](../src/entries), [React](../src/react/index.ts), [tsup](../tsup.config.ts)

| Import | Current surface |
|---|---|
| `ryuis-gamecore` | GameWorldManager, inventory, quests, progression, aggregate API |
| `/core` | ECS, EventBus, scheduler, RNG, commands, runner, inspector |
| `/combat` | Stats, constraints, damage, skills, status, equipment, turns, cues |
| `/spatial` | Position, map, movement, pathfinding, hash grid, FOV, hierarchy |
| `/serialization` | Registry, saves, diff, snapshots, replay, integrity helpers |
| `/ai` | Behavior tree, FSM, dialogue |
| `/data` | Definitions, validation, factory, loot, affixes, gacha, offline progress |
| `/react` | useEntity, useComponent, useWorld, useWorldEntities |

**Current packaging** — ESM and CommonJS with separate import/require declarations, Node ≥22.12.0, optional React ≥18 peer, no required runtime package, sideEffects false, splitting and tree shaking enabled. World directly imports the default registry which imports domain classes. A narrow entry alone cannot prove a small bundle. The current smoke script checks root, core and serialization only.

**Proposed DX** — Preserve old import names, imperative updates and generics. Add a separate typed session factory with explicit command keys, runtime decoders from unknown, a discriminated result and diagnostic paths. Example below describes the intended call site. Reject misspelled keys and wrong payloads in compile fixtures. Require explicit module registration, inject codecs and use type-only imports across boundaries. Keep existing default registry behind a compatibility factory. Ship a new subpath only after measuring imports. Change defaults or remove APIs only in a major release with a conversion guide.

```ts
type Actions = { move: { entity: number, x: number, y: number } }
const move: Input<Actions> = {
  type: 'move', actor: 'p1', seq: 9, tick: 43,
  payload: { entity: 7, x: 2, y: 4 }
}
// Proposed session.submit(move) → { ok: true } | { ok: false, code, path }
```

**Adapters** — Input devices and sockets submit decoded commands. Hosts own clock sampling, file IO, authentication and reliable delivery. Renderers consume two detached committed poses, interpolation alpha and cues. Audio and VR tracking stay at device rate. A future 3D module can implement spatial queries with explicit units, coordinate frame and stable hit IDs. Record authoritative collision results as inputs if an external physics solver cannot replay deterministically. Keep the current XY grid intact. Avoid DOM, Node built-ins, filesystem, React and engine bindings inside simulation. Verify BigInt support on each target.

## 8. Decision records and delivery gates

All decisions below are proposed. Each phase can ship behind an explicit option. Keep legacy readers and the last valid snapshot available during rollback.

| Priority / ADR | Decision and cost | Exit gate |
|---|---|---|
| P0 / 01 | Freeze v1 behavior in fixtures. Add explicit clock and phase contract. Two profiles increase test cost. | Existing suite stays green. Reproduce turn-unit, equal-priority, removal, pause and queued-input edge cases. Reject invalid dependency graphs at boot. |
| P0 / 02 | Complete checkpoint before optimization. Staging needs temporary memory and codecs. | Split-run equivalence at every cut of a short encounter including delayed damage, future input, active turn, AI and ID deletion. Failed imports leave live state and listeners unchanged. |
| P1 / 03 | Introduce per-session journals after codec parity. Extra write bookkeeping buys sparse updates. | Full diff and journal converge under randomized edits, missed packets, duplicates and reordering. RNG-only changes converge. Cursor eviction triggers resync. |
| P1 / 04 | Isolate module registration and measure entry graphs. More composition code for smaller dependency reach. | Test all eight public entries through installed package exports in ESM/CJS and both declaration modes. Non-React consumers work without React. Compare bundled bytes, module lists and constructor identity across root and subpaths. |
| P2 / 05 | Introduce workers, alternative storage or 3D queries only against a measured need. | Same replay and query oracle as the serial reference, lower measured target cost, documented fallback. Otherwise defer. |

## 9. Verification plan and open decisions

- **Correctness** — Generate seeded streams and shrink a mismatch to the shortest failing prefix. Compare uninterrupted, restored, replayed and corrected runs on every tick using canonical bytes, next allocation, draw counters and ordered facts. Include equal frame totals without clipping, explicit clipping traces, empty ticks, observer exceptions and two interleaved worlds. Archive fixture, seed, manifest and first differing path. Test every supported migration hop and malformed inputs under limits.
- **Proposed load matrix** — Start at 100 / 1,000 / 10,000 entities, 0 / 1 / 10 / 100% changed, uniform and clustered positions. Sweep system count, same-tick commands, timer bursts, AI visits, rollback depth and checkpoint interval independently. Include repeated create/destroy and save/restore cycles. Verify useful work by counting resolved attacks, moved entities and emitted patches.
- **Measurement** — Pin machine, power mode, runtime, revision, seed and content. Warm up each case. Alternate baseline and candidate in at least five fresh process pairs. Record p50/p95/p99 per tick and phase, allocation rate, heap after collection, GC pauses, query rebuilds, capture bytes, journal bytes, replay time and dropped steps. Estimate retained memory as entries × measured resident bytes per entry + journal + live and staging worlds. Validate against heap profiles after eviction and teardown.
- **Release policy to agree** — Any deterministic mismatch blocks release of that profile. Establish noise bands from repeated baseline runs. Recheck regressions outside the band on the same hardware and hold promotion if confirmed or if retained memory grows without bound. Select supported devices, p99 budget, rollback horizon, checkpoint spacing and retention caps from these traces. Cross-runtime parity, package sizes, long-run memory and all proposed APIs remain unverified.
