# GameCore (`ryuis-gamecore`)

## What's new in 1.4.0

- Authoritative multiplayer synchronization (`/net`), client prediction/rollback and confirmed facts.
- Standard subsystem codecs, deterministic replay, and opt-in incremental Merkle hashing.
- Six playable samples, nine package entrypoints and expanded release validation.

[**1.4.0 release & upgrade guide**](docs/RELEASE_1_4.md) · [Changelog](CHANGELOG.md) · [1.5 design draft (not implemented)](docs/CREATURE_SANDBOX_DESIGN.md)

## Interactive sample worlds

| 01 · Rune Vault | 02 · Authority Lab | 03 · Relay Yard |
| :---: | :---: | :---: |
| [![Rune Vault](docs/gamecore-rune-vault.png)](examples/browser-samples/README.md) | [![Authority Lab](docs/gamecore-authority-lab.png)](examples/browser-samples/README.md) | [![Relay Yard](docs/relay-yard.png)](examples/verification-3d/README.md) |
| Turn-based RPG: ECS, combat, equipment, progression, checkpoint continuation. | Authority: command queues, delta sync, rollback and replay. | WebGL 2: spatial projection, collision, camera, animation, deterministic continuation. |
| [Example source](examples/browser-samples/dungeon.mjs) · [Run locally](http://127.0.0.1:4174/dungeon) | [Example source](examples/browser-samples/arena.mjs) · [Run locally](http://127.0.0.1:4174/arena) | [Example source](examples/verification-3d/world.mjs) · [Run locally](http://127.0.0.1:4174/relay-yard) |

| 04 · Net Sync Lab | 05 · Rift Crypt | 06 · Tag Action Trial |
| :---: | :---: | :---: |
| [![Net Sync Lab](docs/gamecore-net-sync.png)](examples/browser-samples/README.md) | [![Rift Crypt](docs/gamecore-rift-crypt.png)](examples/browser-samples/README.md) | [![Tag Action Trial](docs/gamecore-tag-action.png)](examples/browser-samples/README.md) |
| Authoritative multiplayer: `AuthoritativeRoom`, packet loss, rollback & Bucket Merkle convergence. | Hack & slash ARPG: live 60fps Auto-Pilot, `SpatialHashGrid` AoE, affix loot beams & auto-equip. | Tag-action RPG: live 60fps Auto-Pilot, parry/dodge bullet-time, reactions & `GachaEngine`. |
| [Example source](examples/browser-samples/netsync.mjs) · [Run locally](http://127.0.0.1:4174/net-sync) | [Example source](examples/browser-samples/rift.mjs) · [Run locally](http://127.0.0.1:4174/rift) | [Example source](examples/browser-samples/tagaction.mjs) · [Run locally](http://127.0.0.1:4174/tag-action) |

In a source checkout, build and start the linked local gallery:

```sh
pnpm run build
pnpm run demo:examples
```

Or from an installed package:
```sh
node node_modules/ryuis-gamecore/examples/browser-samples/serve.mjs
```

The localhost links work only while the local server is running, not on GitHub itself. All six examples share navigation; their renderers are optional sample adapters, not core runtime dependencies. See [example guides 01/02/04/05/06](examples/browser-samples/README.md) and [03](examples/verification-3d/README.md).

[Historical 1.3.0 release review with 1.4 follow-up, checkpoint compatibility and 3D adapter example](docs/SESSION_REVIEW.md)

<p align="center">
  <strong>Headless, Deterministic, Universal Game State & Simulation Framework</strong><br>
  A zero-dependency, platform-agnostic ECS engine designed to encapsulate game state, math models, rule validation, combat simulation, and presentation protocols.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/ryuis-gamecore"><img src="https://img.shields.io/npm/v/ryuis-gamecore.svg" alt="npm version" /></a>
  <a href="https://github.com/yoonjonglyu/gamecore/blob/master/LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-blue.svg" alt="License: Apache-2.0" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-Strict-blue.svg" alt="TypeScript Strict" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Dependencies-0-brightgreen.svg" alt="Zero Dependencies" /></a>
  <a href="https://github.com/yoonjonglyu/gamecore/actions/workflows/ci.yml"><img src="https://github.com/yoonjonglyu/gamecore/actions/workflows/ci.yml/badge.svg" alt="CI Status" /></a>
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.ko.md">한국어 (Korean)</a>
</p>

---

## 💡 Why GameCore?

Traditional game logic is often entangled with rendering engines (Three.js, Pixi.js, Canvas, React, or Godot).  
**GameCore decouples the entire game state and simulation into a pure, headless TypeScript core**:

* **Zero Runtime Dependencies**: Ultra-lightweight, 0 external npm dependencies in production.
* **100% Platform Agnostic**: Runs identically in Web browsers, Node.js/Bun game servers, React Native, Wasm, or embedded V8 engines (Puerts in Unity / Unreal Engine).
* **Deterministic Verification (PCG32 PRNG)**: Seeded pseudo-random numbers ensure identical simulation results across clients for server-side anti-cheat and replay playback.
* **Declarative Stat & Combat Pipelines**: 4-stage formula calculations with shield absorption, damage mitigations, and elemental reaction registries.
* **Multiplayer Delta Sync (`WorldDiffer`)**: Capture lightweight diffs between snapshots and replicate state across clients in a single line.
* **Tamper-Proof Save Integrity (`SaveManager`)**: Built-in HMAC-SHA256 signature packaging with schema migration chains.
* **First-Class React 19 Bindings**: Tear-free, zero-leak state synchronization using React 19 `useSyncExternalStore`.

---

## 🏛 Architecture Overview

```
┌────────────────────────────────────────────────────────────────────────┐
│                   External Game Project (Consumer)                     │
│  - Master Data Injection (items.json, skills.json, blueprints.json)    │
│  - Custom Components & Systems (Game-specific rules & content)         │
│  - Rendering Layer (React 19, Pixi.js, Three.js, Canvas, Unity/Unreal) │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ Data Injection & System Extensions
┌───────────────────────────────────▼────────────────────────────────────┐
│                        ryuis-gamecore (Engine v1.4)                    │
│                                                                        │
│  ┌─────────────────────────┐  ┌─────────────────────────────────────┐  │
│  │   GameWorldManager      │  │   SeededRandom (PCG32 PRNG)         │  │
│  │   (Facade Orchestrator) │  │   Deterministic replay & rolls      │  │
│  └────────────┬────────────┘  └──────────────────┬──────────────────┘  │
│               │                                  │                     │
│  ┌────────────▼──────────────────────────────────▼──────────────────┐  │
│  │  World (ECS Core) & EventBus                                     │  │
│  │  - Blackboard (Typed global flags, stage & story states)         │  │
│  │  - TimerScheduler (Tick/turn-accurate task scheduling)          │  │
│  │  - Reactive Component Events (`ecs:component:updated/removed`)   │  │
│  │  - `world.batchUpdates(fn)` (Bulk update deduplication)          │  │
│  │  - Zero-dependency `subscribe()` Observer (React 19 bindings)    │  │
│  └────────────┬──────────────────────────────────┬──────────────────┘  │
│               │                                  │                     │
│  ┌────────────▼──────────────┐    ┌──────────────▼──────────────────┐  │
│  │  Pipelines & Systems      │    │  Spatial, AI & Protocols        │  │
│  │  - Custom Stat Pipeline   │    │  - SpatialHashGrid (Continuous) │  │
│  │  - Pluggable Combat Pipe  │    │  - FSM (Action Gating States)   │  │
│  │  - Precision Rounding     │    │  - Quest & Achievement Tracking │  │
│  │  - High-Level Skill Pipe  │    │  - CueProtocol (SFX/VFX events) │  │
│  │  - Status & Equipment     │    │  - WorldDiffer (Delta-Sync)     │  │
│  │  - Turn Queue & Grid Move │    │  - HierarchySystem (Parent/Child)│ │
│  │  - Save Integrity (HMAC)  │    │  - BehaviorTreeRunner & Gacha   │  │
│  └───────────────────────────┘    └─────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────────┘
```

---

## ⚡ Feature Matrix

| Feature | Core Class | Highlights |
|---|---|---|
| **ECS Core** | `World`, `Entity`, `Component` | Tag querying, query caching (`auto`/`always`), batch updates. |
| **Simulation Runtime** | `CommandBus`, `FixedStepRunner` | Unified command routing, fixed-timestep loop, auto-recording & replay verification. |
| **Deterministic PRNG** | `SeededRandom` | PCG32 generator, state serialization, reproducible dice/crits. |
| **4-Stage Stat Pipeline** | `StatPipeline`, `ExtendedStatsComponent` | $\text{Final} = (\text{Base} + \sum \text{Flat}) \times (1 + \sum \%) \times (1 + \sum \text{Amp})$. |
| **Combat Strategy** | `CombatPipeline`, `BarrierComponent` | Pre-hit, damage calculate, shield absorb, and post-hit hooks. |
| **Global Blackboard** | `Blackboard` | Global game flags with `increment()`, `toggle()`, and save serialization. |
| **Action Gating (FSM)** | `FSMComponent`, `FSMSystem` | States (`idle`, `casting`, `stunned`), `canMove`, `canCast`, `canAttack`. |
| **2D Spatial Hash** | `SpatialHashGrid`, `SpatialGridSystem`| $O(1)$ radius and bounding-box queries for continuous 2D coordinates. |
| **Delta Synchronization** | `WorldDiffer` | Micro-patches for multiplayer networking and client state replication. |
| **Entity Hierarchy** | `HierarchyComponent`, `HierarchySystem`| Parent-child attachments, coordinate offsets, and cascade destroy. |
| **Behavior Tree AI** | `BehaviorTreeRunner`, `SelectorNode` | Composable decision nodes (`Sequence`, `Selector`, `Action`, `Condition`). |
| **Gacha Engine** | `GachaEngine` | Deterministic soft/hard pity counters, banner rate-ups, and guarantees. |
| **Save Integrity** | `SaveManager` | Pure TS HMAC-SHA256 signature verification & schema migration. |
| **Presentation Protocol** | `CueQueue`, `CueProtocol` | Decoupled audio/VFX event queue (`sfx`, `vfx`, `shake`, `flash`). |

---

## 🚀 Quick Start (60 Seconds)

### 1. Installation

Node.js **22.12.0 or newer** is required for Node.js consumers and development. CI verifies Node.js 22 and 24. Browser and other supported non-Node.js environments remain headless.

```bash
npm install ryuis-gamecore
# or
pnpm add ryuis-gamecore
```

### 2. One-Line Bootstrap with `GameWorldManager`
```ts
import { GameWorldManager, StatsComponent, FSMComponent, PositionComponent } from 'ryuis-gamecore';

// 1. Create a deterministic game world
const manager = new GameWorldManager({
  seed: 'dungeon-run-42',
  rounding: { mode: 'round', decimals: 0 },
});

// 2. Set global flags
manager.world.blackboard.set('dungeon_level', 1);

// 3. Schedule a delayed event (e.g. 1000ms delay)
manager.world.schedule(1000, () => {
  console.log('1 second elapsed in simulation time!');
});

// 4. Create an entity with components
const hero = manager.world.createEntity('hero');
hero.add(new PositionComponent(100, 200));
hero.add(new StatsComponent({ hp: 100, maxHp: 100, attack: 35, defense: 10 }));
hero.add(new FSMComponent({
  initialState: 'idle',
  states: {
    idle: { canMove: true, canCast: true, canAttack: true, allowedTransitions: ['casting'] },
    casting: { canMove: false, duration: 1500, autoTransitionTo: 'idle' },
  },
}));

// 5. Run simulation tick (updates FSM, schedulers, and systems)
manager.update(16); // 16ms delta
```

---

## 📖 Key Recipes

### Multiplayer Delta Synchronization (`WorldDiffer`)
```ts
import { WorldDiffer } from 'ryuis-gamecore';

// Server side: Capture snapshot and create diff
const prev = WorldDiffer.captureSnapshot(serverWorld);
// ... simulate game ...
const delta = WorldDiffer.createDelta(prev, serverWorld);

// Client side: Apply lightweight network patch in one line
WorldDiffer.applyDelta(clientWorld, delta);
```

### Entity Hierarchy Attachments (`HierarchySystem`)
```ts
import { HierarchyComponent, HierarchySystem, PositionComponent } from 'ryuis-gamecore';

world.addSystem(new HierarchySystem());

const mount = world.createEntity('mount');
mount.add(new PositionComponent(100, 100));

const rider = world.createEntity('rider');
rider.add(new PositionComponent(0, 0));
rider.add(new HierarchyComponent({
  parentId: mount.id,
  offsetX: 0,
  offsetY: -15, // Rider sits 15 units above mount
  cascadeDestroy: true, // Rider is destroyed when mount is destroyed
}));

world.update(16); // Rider position automatically updates to (100, 85)
```

### Save Integrity: Tamper-Proofing (HMAC) vs Corruption Detection (SHA-256)
* **With Secret Key**: Generates an **HMAC-SHA256 cryptographic signature** over version, timestamp, data, and metadata to protect against tampering, replay attacks, and version downgrade.
* **Without Secret Key**: Computes a standard SHA-256 checksum for **accidental corruption detection**.

```ts
import { SaveManager } from 'ryuis-gamecore';

// 1. Serialize with custom metadata and secret key (Tamper-Proof)
const saveStr = SaveManager.serialize(world, 'player-secret-key', 1, {
  metadata: { gachaPity: 45, chapter: 3 },
});

// 2. Restore with cryptographic verification (Discriminated Union)
const result = SaveManager.deserialize(saveStr, restoredWorld, 'player-secret-key');
if (result.success && result.metadata) {
  console.log(result.metadata.gachaPity); // 45
} else if (!result.success) {
  console.error('Save rejected:', result.error, 'Tampered:', result.tampered);
}
```

### Deterministic State Hashing (`world.hash()`)
Quickly detect real-time multiplayer desynchronization and verify replay checkpoints:
```ts
// Calculate 64-character SHA-256 digest of normalized world state
const currentHash = world.hash();
if (serverHash !== clientHash) {
  console.warn('Desynchronization detected! Requesting delta sync patch...');
}
```

> **Deterministic Simulation Note**:
> JavaScript floating-point operations (`Math.sin`, division) may exhibit subtle cross-architecture discrepancies. For strict cross-platform determinism (e.g. Web vs Native V8), use integer math or GameCore's built-in `CombatRoundingConfig` (`applyRounding`) to truncate/round fractional results.

---

## 🆕 What's New in v1.2.0

### Unified `CommandBus` + `FixedStepRunner`
Route all player/AI inputs through a single deterministic command layer, drive fixed-timestep updates regardless of client frame rate, and verify replays automatically:
```ts
import { GameWorldManager, StatsComponent } from 'ryuis-gamecore';

const manager = new GameWorldManager({ seed: 'match-1', stepMs: 16 });
const hero = manager.world.createEntity('hero');
hero.add(new StatsComponent({ hp: 100, maxHp: 100, attack: 20 }));

manager.startRecording({ checkpointInterval: 5 });
manager.enqueue('combat:attack', { attackerId: hero.id, targetId: enemy.id }, { tick: 1 });
const frame = manager.advance(24); // executes 1 fixed 16ms step; frame.alpha === 0.5
const replayData = manager.stopRecording()!;

// Deterministically replay & verify world hash checkpoints on another instance
const result = playbackManager.runner.replay(replayData);
console.log(result.completed, result.desynced); // true, false
```

### Data Integrity, Client Reconciliation & Debug Inspector
* **Static Validation (`data.validate()`)**: Detects broken `skillId`/`itemId`/`equipment` references, circular `StatPipeline` formulas, dangling dialogue targets, and invalid gacha pity configs at startup.
* **Client Prediction Rollback (`SnapshotBuffer`)**: `snapshots.reconcile({ serverTick, serverState, serverHash, world, runner, unackedCommands })` confirms matching ticks or rolls back and replays unacknowledged commands cleanly.
* **Read-Only Debug Diff (`WorldInspector`)**: `WorldInspector.inspectWorld(world)`, `WorldInspector.diffWorlds(worldA, worldB)`, and bounded event timeline logging.
* **Tree-Shakeable Subpaths**: Import only what you need from `ryuis-gamecore/core`, `/combat`, `/spatial`, `/serialization`, `/ai`, `/data`, `/net`, or `/react` (each with dual ESM/CJS bundles & NodeNext `.d.ts`/`.d.cts` declarations).

### Benchmarks (`pnpm run bench`)
Measured on Node `v22.17.1` (`benchmarks/core.bench.ts`, hardware-dependent):

| Workload | Throughput | Mean Latency |
|---|---|---|
| `ECS queryEntities (1000 entities)` | `26,615 ops/s` | `0.0376 ms/op` |
| `SpatialHashGrid queryRadius (1000 entities)` | `62,275 ops/s` | `0.0161 ms/op` |
| `World.hash() (100 entities)` | `797 ops/s` | `1.2551 ms/op` |
| `WorldDiffer.createDelta() (100 entities)` | `2,238 ops/s` | `0.4469 ms/op` |
| `CommandBus + FixedStepRunner.step(1)` | `62,698 ops/s` | `0.0159 ms/op` |

### Simulation Session Matrix (`pnpm run bench:matrix`)
Measured on Node `v22.17.1` (`benchmarks/simulation_matrix.bench.ts`, hardware-dependent):

| Entities | MutRate | `step p50` | `record p50` | `patch p50` | Checkpoint KB | Patch KB |
|---:|---:|---:|---:|---:|---:|---:|
| `100` | `0%` / `1%` / `10%` / `100%` | `1.29` / `1.13` / `1.53` / `1.79 ms` | `2.50` / `2.07` / `2.62` / `2.89 ms` | `2.44` / `2.15` / `3.46` / `11.25 ms` | `22–24 KB` | `0.5–12.5 KB` |
| `1,000` | `0%` / `1%` / `10%` / `100%` | `17.66` / `11.73` / `12.84` / `16.93 ms` | `27.55` / `20.66` / `20.84` / `30.94 ms` | `31.07` / `22.46` / `26.06` / `116.05 ms` | `215–216 KB` | `0.5–121.5 KB` |
| `10,000` | `0%` / `1%` / `10%` / `100%` | `182.77` / `172.03` / `193.54` / `177.61 ms` | `439.15` / `428.56` / `481.26` / `385.98 ms` | `318.31` / `347.68` / `389.35` / `1153.04 ms` | `2146–2166 KB` | `0.5–1210.4 KB` |
| `10,000` (`incrementalHashing: true`) | `0%` / `1%` / `10%` / `100%` | **`0.04`** / **`2.46`** / **`21.76`** / `212.06 ms` | **`2.36`** / **`2.79`** / **`2.75`** / `1.73 ms` | **`1.31`** / **`2.71`** / **`18.83`** / `178.62 ms` | `2146–2165 KB` | `0.5–1210.4 KB` |

---

## 🚀 Opt-In Deterministic Simulation Runtime (v1.3 – v1.4)

See [Simulation Runtime Design](./docs/SIMULATION_DESIGN.md) ([한국어](./docs/SIMULATION_DESIGN.ko.md)) for the full architecture specification.

* **Clock & Phase Contract (`SimulationSession`, `compileSystemGraph`)**: Strict `realtime` (integer microsecond accumulator with `clampedUs`/`droppedSteps` reporting) vs. `turn` clock contract, static phase dependency graph compiler (`decision` → `resolve` → `movement` → `index`) rejecting cycles and unordered `read-write`/`write-write` conflicts, and canonical `(tick, actor, seq)` input sealing with bounded receipt-window deduplication.
* **Complete Checkpoints & Atomic Restore (`DeterministicTaskScheduler`, `RngStreamManager`, `CanonicalCodec`)**: Serializable named-handler task scheduler, registration-order-independent named PCG32 streams, `TurnSystem.exportState()`/`importState()`, and isolated scratch-world validation before atomic checkpoint swap (leaving existing state and listeners untouched on failure).
* **Session Change Tracking & Patch Convergence (`SessionPatchLog`, `applySessionPatch`)**: Per-session tick/byte-bounded history, per-consumer acknowledgement cursors (`ackConsumer`/`pullSync`), coalesced & revert-omitted patches with `tail` convergence (even on RNG/timer-only ticks), and automatic full-checkpoint fallback on cursor expiration or oversized patches.
* **9-Entrypoint Verification & Modular `/core` Decoupling (`pnpm run smoke`)**: Validates all 9 package exports (ESM/CJS + `.d.ts`/`.d.cts`), non-React isolation, constructor identity across root and subpaths, and bundle sizes. `World` and `SimulationSession` accept injected serializers (`ComponentRegistry.createEmpty()`, `ComponentSerializerLookup`, `SessionWorldSerializer`) without statically pulling domain components into `ryuis-gamecore/core`.
* **3D Spatial Hash Grid & Workload Matrix (`SpatialHashGrid3D`, `pnpm run bench:matrix`)**: Opt-in deterministic 3D spatial queries (`unit`, `coordinateSystem`, `(distanceSq, id)` tie-breaking) alongside a `100 / 1,000 / 10,000` entity × `0%–100%` mutation benchmark matrix (`benchmarks/simulation_matrix.bench.ts`).
* **Turnkey Authoritative Multiplayer (`ryuis-gamecore/net`)**: 9th package entrypoint bundling `encodeWireMessage`/`decodeWireMessage`, `SimulatedNetworkLink` (deterministic latency/jitter/drop/reorder/duplicate), `AuthoritativeRoom` (manifest verification, actor-spoofing guard, rate limiting, late-join sync, replay recording), and `ClientSessionAgent` (prediction, fast-path/rollback, lost-ACK recovery). Demonstrated live in **`04 · Net Sync Lab`** (`/net-sync`).
* **Runtime Extensions (`v1.4.0`)**: Opt-in `phaseStructuralIsolation`, transactional post-commit `SessionFact` delivery (`emitFact` / `subscribeFacts`), automatic `state: 'derived'` rebuild (`SpatialGridSystem.rebuildDerivedState`), `SessionReplayRecorder` / `verifySessionReplay`, **`SessionReconciler`** (fast-path prediction matching, rollback + unacked replay, confirmed-only fact delivery), **`createStateCodec()`** with built-in codecs (`TurnSystem`, `BehaviorTreeMemory` + per-agent `RepeatNode`, `DialogueSession`, `GachaEngine`, `CombatSystem`, `SkillSystem`, `MovementSystem`), and opt-in **`incrementalHashing: true` (Bucket Merkle)** with `ctx.edit()`.

### Choosing Between `GameWorldManager` and `SimulationSession`

| Criteria | `GameWorldManager` (Standard Facade) | `SimulationSession` (Strict Deterministic Runtime) |
|---|---|---|
| **Best For** | Single-player RPG/idle/roguelike, rapid prototyping, React/Canvas UIs | Authoritative multiplayer, lockstep/rollback, replay audits, strict save continuation |
| **System Ordering** | Priority-sorted `System.priority` | Static `compileSystemGraph` (`decision → resolve → movement → index`), cycle & RW/WW conflict rejection |
| **Clock & Timers** | `FixedStepRunner` (ms) + closure `TimerScheduler` | Strict `realtime` (integer `stepUs` + rounding carry) vs. `turn` + serializable `DeterministicTaskScheduler` |
| **RNG** | Single shared `world.random` (PCG32) | Registration-order-independent named `RngStreamManager` streams with consumption tracking |
| **Sync & Restore** | `WorldDiffer` + `SnapshotBuffer` | Complete `Checkpoint` (atomic rollback), `SessionPatchLog` (O(K) surgical patch), `SessionReplayRecorder` |
| **Events / Output** | Synchronous `EventBus` | Optional transactional `SessionFact` delivery after commit (`emitFact` / `subscribeFacts`) |

---

## 🆕 What's New in v1.1.3 & v1.1.4

### v1.1.4 Highlights
* **NodeNext ESM + CJS Dual Type Declarations**: Split `package.json` `exports` for `"import"` (`.d.ts`/`.js`) and `"require"` (`.d.cts`/`.cjs`) with `.js`/`.cjs` relative declaration specifiers so TypeScript `--moduleResolution NodeNext` consumers work out of the box.
* **Canonical `World.hash()` & Full `ComponentRegistry`**: Canonical JSON hashing sorts keys deterministically, excludes pending removals, and covers `SkillsComponent`, `StatusEffectsComponent`, `StatModsComponent`, `QuestsComponent`, `ItemDefComponent`, and `InventoryComponent.maxWeight`.
* **Hardened `SaveManager` & `WorldDiffer`**: Rejects legacy v1.1.0/v1.1.1 signatures unless explicitly opted in (`{ allowLegacySignature: true }`), guards migration cycles/downgrades, and syncs entity tags and deleted blackboard keys cleanly across deltas.
* **Core Determinism, Combat & Subsystem Fixes**: Eliminated non-deterministic timestamps/IDs in `QuestsComponent` and `InventoryComponent`, added `magicPen` support in `DefaultDamageCalculator`, prevented `SkillSystem`/`StatusEffectSystem` double-ticking, fixed `ExtendedStatsComponent` defaults, isolated `MovementSystem` collisions by `mapId`, and tightened AI/Gacha/Factory edge cases.

### v1.1.3 Highlights
* Fixed React `useComponent` re-renders via `entity.version` snapshots, wired runtime `CueQueue` / `cue:triggered` emissions, raised A* default `maxSteps` to `10000` with `maxStepsExceeded`, disabled pity on `hardPityCount <= 0`, enforced fail-closed custom constraints, isolated `EventBus` listener exceptions, and automated death loot drops via `killerId`.

---

## 🛠️ Testing & Verification

GameCore includes a comprehensive test suite (337 tests across 40 suites) covering every subsystem:

```bash
# Run unit & integration tests
pnpm test

# Typecheck without emit
pnpm run typecheck

# Build distribution bundle
pnpm run build
```

---

## 🤝 Contributing

Contributions, issues, and feature requests are welcome!  
Please see [CONTRIBUTING.md](./CONTRIBUTING.md) for local development setup and guidelines.

---

## 📜 License

GameCore is open-source software licensed under the **[Apache License 2.0](./LICENSE)**.  
Copyright © 2026 ISA (Yoonjong Ryu).
