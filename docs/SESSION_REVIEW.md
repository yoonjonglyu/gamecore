# RyuisGameCore 1.3 preview review

[한국어](./SESSION_REVIEW.ko.md) · [Original design](./SIMULATION_DESIGN.md) · [Changelog](../CHANGELOG.md)

**Baseline** — Clean working tree at `849a28f`, three local commits ahead of the local origin/master reference. This is the 1.3 preview described by the README. At the review baseline, package metadata was 1.2.0; the completed 1.3.0 release adopts the reviewed implementation. The original design records the earlier baseline. This review covers the local changes on top of the preview.

## 1. Findings and decisions

| Design | Preview behavior and correction |
|---|---|
| §3 clock, phase order | The runner already consumes one turn and sessions separate real time from turns. Per-frame rounding lost small deltas. Carry fractional microseconds in hostResume across saves. Reject unsafe elapsed time and reentrant steps, freeze the compiled order and reject duplicate system instances. |
| §4 future behavior | After internal sequence 1 drained, restore reused 1 while uninterrupted execution issued 2. Checkpoint and patch tail now preserve nextInternalSeq and disabledSystems. Different root seeds could diverge on the first lazy stream. The manifest now binds the seed, initial stream names, command and task keys, receipt and scheduling policy. |
| §4 restore | Previously a second deserialization and codec imports ran directly on live objects. Stage once, round-trip canonical data, bind staged ECS and board data silently, import codecs, verify their exports and undo failed imports in reverse. Only a successful restore increments generation and sends snapshot_restored. Reacquire entity references after success. |
| §4 validation | Require a default RNG stream, bounded decimal words and odd increments. Check IDs, task deadlines, internal commands, future command digests within retained receipts and host fields. Reject unregistered component loss and opaque world timers. Detach scheduled arguments from callers and repeat handlers. Strict JSON checks for session serialization leave legacy defaults unchanged. |
| §5 replication | Mutating the object returned from record could rewrite retained history. Return a detached copy and fail before recording oversize codec failures. Check patch byte limits, target/tail tick agreement, operation fields and reserved board keys. Keep only later local commands when jumping to a confirmed tick. |
| §7 package | WorldInspector still imported domain codecs into /core. Resolve codecs through World and an injected serializer. The previous smoke test loaded seven files directly. Test package specifiers in ESM and CommonJS, React isolation, hook exports, shared constructors, a live patch and projection plus strict NodeNext declaration resolution. |
| §8 spatial | SpatialHashGrid3D already existed. Unsafe cell integers can stop advancing. Sparse or unsafe cell ranges now scan stored objects, then apply the same geometric filters and deterministic ordering. Query radii test object centers. |

## 2. Compatibility and recovery

**Preview migration** — The manifest includes the new `session-2` runtime discriminator. Old preview checkpoints and patches are rejected. They lack enough information to recover consumed sequence numbers and enabled flags. Keep original data and use the matching preview runtime to export domain data. Start a new session or rebuild from a known initial state and trusted input log with fresh checkpoints. Do not edit the hash to force acceptance. Legacy WorldSerializer, SaveManager and replay formats remain separate.

Use the same schemaVersion, contentDigest, system definitions and registered codecs on both peers. Bump schemaVersion for changed handler behavior, formulas or rounding. Handler names cannot identify code changes. When importing /core alone, supply a serializer for ECS components. Listen for the added WorldChangeEvent variant in exhaustive switches. Use named session tasks. Keep the last known good checkpoint outside the session. A failed tick can leave partial writes and is blocked from capture. Restore the trusted checkpoint before continuing.

## 3. Rendering adapter example

```ts
import { createSimulationSession } from 'ryuis-gamecore/core'
import { WorldSerializer } from 'ryuis-gamecore/serialization'
import { PositionComponent, captureRenderSnapshot3D, sampleRenderFrame3D } from 'ryuis-gamecore/spatial'

const session = createSimulationSession({
  clock: { mode: 'realtime', stepUs: 16000 },
  seed: 'demo', serializer: new WorldSerializer(),
})
const entity = session.world.createEntity().add(new PositionComponent(2, 4))
const capture = () => captureRenderSnapshot3D(session, 'room-1', entity => {
  const p = entity.components.find(c => c.type === 'PositionComponent')?.data
  if (!p) return undefined
  return {
    asset: 'unit', revision: '1',
    position: [Number(p.x), 0, Number(p.y)],
    rotation: [0, 0, 0, 1],
    animation: { clip: 'idle', startTick: 0, durationTicks: 60, loop: true },
  }
})
const previous = capture()
entity.get(PositionComponent)?.set(4, 4)
const frame = session.advance(24)
if (!frame.ok) throw Error(frame.message)
const instances = sampleRenderFrame3D(previous, capture(), frame.alpha)
// instances[0].position = [3, 0, 4]
```

- Project once per committed tick from detached data. Sample many times per display frame as needed. The example maps XY to the XZ ground plane. A native 3D model can use its own registered component. Input poses are world-space metres, right-handed Y-up, unit quaternion XYZW after normalization. Z-up maps to (x, −z, y). Left-handed Y-up reflects Z and maps quaternion (a,b,c,w) to (−a,−b,c,w). Centimetres multiply position by 100.
- Interpolate adjacent poses only within the same session, manifest, generation, entity and asset revision. Rotation uses shortest-arc normalized linear interpolation. A gap, restore, patch, spawn or asset replacement snaps to current. Missing IDs leave the full replacement list. The host must choose a new session ID when restarting. Animation progress comes from start tick and duration, wrapping or clamping independently of render speed.
- Resolve assets in a host allowlist keyed by asset and revision. Check session, generation, ID and revision again before binding an asynchronous result. Release removed resources, select placeholders and seek the chosen clip on the host. Devices, headset tracking, cameras, skeletal evaluation, audio, mesh loading, rendering, physics and network transport remain external. Record externally resolved collisions as validated commands if needed.

## 4. Local verification and remaining work

Windows, Node 22.17.1, installed dependencies. Baseline **289 tests in 34 files** passed. All eight initial boundary tests failed before fixes. Final **306 tests in 36 files** passed with one worker. Typecheck, build and smoke passed. The build generated 96 declaration pairs. React resolution was blocked for the seven non-React imports, then released for the hook checks. Tests use package self-references against the local build.

```sh
pnpm exec vitest run --no-cache --maxWorkers=1 --no-file-parallelism --reporter=dot
pnpm run typecheck
pnpm run build
pnpm run smoke
```

[Boundary tests](../tests/session_boundaries.test.ts) · [3D tests](../tests/render_snapshot_3d.test.ts) · [Actual split at tick 3 and continuation to tick 6](../tests/p1_p2_decoupling_and_3d.test.ts) · [Runtime smoke](../scripts/verify-entrypoints.mjs) · [Type fixture](../scripts/check-exports.mts)

1. **Trust boundary.** The state hash excludes ingress and host timing. Expired receipts cannot authenticate older queued payloads. Authenticate the complete envelope outside the simulation, bind expectedSessionId and validate actor authority, payload schemas and quotas. Codecs must be synchronous, reversible and free of external side effects. A rollback failure faults the session. Discard a compromised instance and recreate from trusted state.
2. **Still open.** Systems can directly mutate ECS and emit synchronous events. Full phase barriers for structural writes, automatic derived-cache rebuild, a session-specific replay log and transactional fact delivery remain work. Checkpoints cover declared codecs only. Keep domain caches and side effects under explicit host control. Prioritize a restore test covering real AI memory and delayed combat queues together.
## 5. Post-1.3.0 follow-up pass (completed)

1. **Core bug fixes & guards.** `DefaultPostHitMiddleware` now applies `ctx.rounding` via `applyRounding`; `CombatSystem` snapshots `_pendingAttacks` before iteration (preserving attacks queued inside listeners) and guards against duplicate self-kill `stats:died`; `StatPipeline` cleans stale dynamic dependencies, sorts modifier summation by `sourceId`, and adds `invalidateAll()`; `StatusEffectSystem` ignores non-positive/non-finite deltas; `SaveManager.serialize()` accepts custom `serializer` and `deserialize()` rejects prototype-pollution keys and optional `maxBytes` violations; `Entity.notifyUpdated()` passes `isStructural = false` so `World.structureVersion` / query caches only invalidate on structural changes.
2. **Runtime extensions & parity test.** Added opt-in `phaseStructuralIsolation`, transactional post-commit `SessionFact` delivery (`emitFact` / `subscribeFacts`), automatic `state: 'derived'` cache rebuild (`SpatialGridSystem.rebuildDerivedState` / `SessionSystemEntry.rebuildDerived`), and dedicated `SessionReplayRecorder` / `verifySessionReplay` (including empty-tick playback and `firstDiffPath` / `rngUsageCounts` divergence reporting). Added [tests/session_advanced_runtime.test.ts](../tests/session_advanced_runtime.test.ts) covering shared immutable `BehaviorTree` agent memory + delayed combat queues + `TurnSystem` + derived `SpatialGridSystem` across every split checkpoint and patch.
3. **Hot-path performance optimizations.** Accelerated `crypto.ts` (`TextEncoder` fast path, reused `W` schedule, direct big-endian reads, hex lookup table), converted `CanonicalCodec` to zero-wrapper single-pass stringify with lazy error path construction and a bounded key-quote cache, replaced `JSON.parse(JSON.stringify)` in `WorldSerializer` with single-pass `detachJsonValue`, removed redundant pre-canonicalization in `SimulationSession.computeStateHash()` / `_applyVerifiedPatch()`, added `World.structureVersion`-keyed query caching, lightweight `_captureCommittedRenderInput()` projection in `RenderSnapshot3D`, entity-signature caching in `SessionPatchLog`, and O(K) surgical patch application (`_applyVerifiedPatch`) with silent reversible rollback.
4. **Verification (Node 22.17.1, Windows).** `pnpm run typecheck` passed, **38 test files / 318 tests** passed, `pnpm run build` emitted 97 declaration pairs, and `pnpm run smoke` passed all 8 exports (ESM/CJS, React isolation, constructor identity, NodeNext declarations). On `benchmarks/simulation_matrix.bench.ts`:
   - `100 entities` (`0%` / `1%` mut): `step p50` `3.34 → 1.29 ms` / `3.06 → 1.13 ms`, `patch p50` `16.29 → 2.44 ms` / `15.90 → 2.15 ms` (**6.7×–7.4×** faster).
   - `1,000 entities` (`0%` / `1%` / `10%` mut): `step p50` `33.92 → 17.66 ms` / `33.40 → 11.73 ms` / `26.37 → 12.84 ms`, `patch p50` `149.37 → 31.07 ms` / `148.90 → 22.46 ms` / `124.79 → 26.06 ms` (**4.8×–6.6×** faster).
   - `10,000 entities` (`0%` / `1%` / `10%` / `100%` mut): completed full patch round-trip without hitting default limits (`limits` + `maxHistoryBytes` configured in benchmark; `Patch KB` `0.5 / 12.4 / 120.5 / 1210.4 KB`, `Checkpoint KB` `2146–2166 KB`).
   - `benchmarks/core.bench.ts`: `queryEntities` `26,615 ops/s`, `SpatialHashGrid.queryRadius` `62,275 ops/s`, `World.hash()` `701 ops/s`, `WorldDiffer.createDelta()` `1,925 ops/s`, `CommandBus + FixedStepRunner.step(1)` `62,698 ops/s`.

## 6. v1.4.0 summary (2027-01-02)

- Added `SessionReconciler` + `applyPatchToCheckpoint` for confirmed-vs-predicted rollback/replay and confirmed-only fact delivery.
- Added `createStateCodec()` and standard `exportState()`/`importState()` support across `BehaviorTreeMemory` (plus per-agent `RepeatNode` counters), `DialogueSession` (no `onEnter` replay on restore), `GachaEngine`, `CombatSystem`, `SkillSystem`, and `MovementSystem`.
- Added opt-in `incrementalHashing: true` (bucket Merkle root hashing + `ctx.edit()` + cached `SessionPatchLog` record + O(K + B) surgical patch verification): on 10,000 entities, `0%` mut `step p50` dropped `182.77 → 0.04 ms` (**4,458×**) and `1%` mut `step p50` / `patch p50` dropped `172.03 → 2.46 ms` (**70×**) / `347.68 → 2.71 ms` (**128×**).
- Added signature/JSON caching to `WorldDiffer` (`2,238 ops/s` on 100 entities).
- Added turnkey authoritative networking layer (`ryuis-gamecore/net`: `SyncProtocol`, `SimulatedNetworkLink`, `AuthoritativeRoom`, `ClientSessionAgent`) and `04 · Net Sync Lab` (`/net-sync`), fixed dropped-`sync_request` latching in `ClientSessionAgent`, and verified **40 test files / 332 tests**, 9-entrypoint smoke + NodeNext declarations, 10,000-tick 3D golden trace, lossy Net Sync Lab convergence, and packed tarball install.

- Final release review: hardened network envelope/identity and checkpoint state integrity with five regression cases. **337 tests / 40 files** passed, typecheck/build, nine entrypoints and declarations, six sample worlds, Edge mobile/navigation checks and isolated package verification passed. See [the release guide](./RELEASE_1_4.md).
