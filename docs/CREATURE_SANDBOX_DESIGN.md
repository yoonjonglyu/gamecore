# RyuisGameCore | v1.5.0 Creature Taming & Base Automation Design

[한국어](./CREATURE_SANDBOX_DESIGN.ko.md) · [README](../README.md) · [Architecture](./ARCHITECTURE.md) · [Systems](./SYSTEMS.md) · [Simulation Design](./SIMULATION_DESIGN.md)

> Baseline **ryuis-gamecore 1.4.0** · post-`0befc75` design specification for the next release. All new classes, interfaces, and subpath placements in this document are **design sketches** subject to refinement before implementation.
>
> **Core constraints**: `0-Dependency` pure TypeScript, deterministic PCG32 PRNG (`SeededRandom` / `RngStreamManager`), `CanonicalCodec`-compatible serialization and reversible `exportState()`/`importState()`, tree-shakeable entrypoints with non-React isolation, and strict headless separation from rendering, 3D physics, and network transport.

---

## 1. Current v1.4.0 Coverage vs. Genre Gaps

| Domain | Already Covered in v1.4.0 | Key Gaps Targeted for v1.5.0 |
|---|---|---|
| **Combat · Stats · Status** | `CombatPipeline`, `DefaultDamageCalculator`, `StatPipeline`, `ExtendedStatsComponent`, `StatusEffectSystem`, `StatusReactionRegistry`, `SkillSystem` | Multi-type effectiveness matrix (`0×..4×`) and STAB, `-6..+6` stat stage multipliers, simultaneous round-commit priority resolver, field weather/terrain/entry-hazard (`onSwitchIn`) lifecycle |
| **Taming · Growth · Storage** | `EntityFactory`, `ProgressionSystem`, `InventoryComponent`, `EquipmentSystem`, `DropTable`, `AffixGenerator`, `GachaEngine` | Capture probability/multi-shake pipeline and ownership transfer, unique-instance **party + multi-page box** storage, evolution/form-change engine, breeding/egg-hatch inheritance, codex (`seen`/`caught`/milestones) |
| **Base Automation · Survival** | `BehaviorTreeRunner`, `FSMComponent`, `SpatialHashGrid`/`3D`, `HierarchySystem`, `Blackboard`, `OfflineProgressEngine`, `DeterministicTaskScheduler` | Recipe validation & multi-worker crafting queues (`WorkstationQueue`), suitability-matched **JobBoard** (post/claim/release), needs/condition (`hunger`/`stamina`/`sanity`/`sleep`), harvestable resource nodes & respawn timers |
| **Sync · Replay** | `SimulationSession`, `SessionReconciler`, `SessionReplayRecorder`, `incrementalHashing`, `ryuis-gamecore/net` | `createStateCodec()` registrations for new systems and 3-way checkpoint/patch/replay parity inside `SimulationSession` |

---

## 2. Proposed v1.5.0 Modules (API Sketches)

### 2.1 `TypeChart` & `ElementalDamageCalculator` (`ryuis-gamecore/combat`)

Attaches multi-type elemental effectiveness and same-type attack bonus (STAB) as a pluggable `DamageCalculator` strategy in `CombatPipeline`, keeping it distinct from `StatusReactionRegistry` (status-pair chemical/elemental reactions).

```ts
export interface TypeChartConfig {
  types: readonly string[];
  /** multiplier[attackType][defendType] — defaults to 1.0 when omitted */
  matrix: Record<string, Record<string, number>>;
  stabMultiplier?: number; // default: 1.5
}

export class TypeChart {
  constructor(config: TypeChartConfig);
  getEffectiveness(attackType: string, defenderTypes: readonly string[]): number; // 0 | 0.25 | 0.5 | 1 | 2 | 4 ...
  hasStab(attackType: string, attackerTypes: readonly string[]): boolean;
  exportState(): TypeChartConfig;
}
```

- **Integration point**: Reads `attackType`, `defenderTypes`, and `attackerTypes` from `AttackRequest` metadata, multiplies the `DefaultDamageCalculator` result by effectiveness × STAB, and applies `applyRounding()`.
- **Validation**: Extend `DataValidator` to flag unknown type references.

### 2.2 `CapturePipeline` (`CaptureFormula` / `CaptureSystem`, `ryuis-gamecore/combat`)

Deterministically evaluates wild creature capture attempts, produces a multi-shake roll sequence (e.g., 0–3 shakes) with `CueQueue` hooks, and transfers ownership on success.

```ts
export interface CaptureAttemptRequest {
  throwerId: number;
  targetId: number;
  toolId: string;
  toolMultiplier: number;      // capture tool grade multiplier
  statusBonus?: number;        // status modifier (sleep/paralyze/freeze)
  backStrikeBonus?: number;    // ambush/rear strike bonus (default 1.0)
  shakeCount?: number;         // default 3
}

export interface CaptureResult {
  success: boolean;
  probability: number;         // normalized 0..1 chance
  shakesPassed: number;        // 0..shakeCount
  reason?: 'already_owned' | 'uncapturable' | 'escaped';
}
```

- **Resolution flow**:
  1. Verify target is `wild` and not marked uncapturable.
  2. Compute final probability from HP ratio, species catch factor, tool multiplier, status bonus, and rear-strike bonus using explicit `SeededRandom`.
  3. Execute `shakeCount` independent rolls; stop early on failure and emit break-free feedback with `shakesPassed`.
  4. On success, swap `wild` → `tamed`, bind `ownerId`, and insert into `PartyBoxStorage` (overflowing to storage boxes when the party is full).
- **Presentation hooks**: `cue:triggered` (`capture:throw`, `capture:shake`, `capture:success`, `capture:break`).

### 2.3 `RosterComponent` & `PartyBoxStorage` (`ryuis-gamecore/data`)

Unlike stack/weight-based `InventoryComponent`, `RosterComponent` manages **unique entity instances** (distinct stats, skills, IVs, traits, and condition) across active party slots and multi-page storage boxes.

```ts
export interface PartyBoxOptions {
  partyLimit?: number;         // default: 6
  boxCount?: number;           // default: 16
  boxCapacity?: number;        // default: 30
}

export class RosterComponent extends Component {
  party: Array<number | null>; // active party entity IDs
  boxes: Array<Array<number | null>>; // multi-page storage
  depositToBox(entityId: number, preferredBox?: number): { ok: boolean; box?: number; slot?: number };
  withdrawToParty(entityId: number, preferredSlot?: number): { ok: boolean; slot?: number };
  swapSlots(a: RosterRef, b: RosterRef): boolean;
  hasUsableMember(isUsable: (entityId: number) => boolean): boolean; // wipeout check
  exportState(): RosterSerializedState;
  importState(state: RosterSerializedState): void;
}
```

- **Extension hooks**:
  - Configurable **EXP-share callback** (`onPartyExp`) for inactive party members.
  - Registered in `WorldSerializer` / `ComponentRegistry` with deterministic slot ordering.
  - Compatible with `SimulationSession` `createStateCodec()`.

### 2.4 `SimultaneousTurnResolver` & `FieldConditionSystem` (`ryuis-gamecore/combat`)

Complements the sequential `TurnSystem` queue with a **simultaneous round-commit action resolver** and **field/stage lifecycle manager**.

- **Deterministic action ordering**:
  1. Action tier: `escape` > `switch` > `item` > `move`
  2. Move priority (integer, descending)
  3. Effective speed (`speed` × stage multiplier × optional `invertSpeedOrder` field flag)
  4. Tie-breaker: injected `SeededRandom` or deterministic `(actorId, seq)` order
- **Stat stages (`-6..+6`)**: Standard `stageMultiplier(stage)` helper integrated with `StatPipeline`, with optional auto-reset on switch-out.
- **Field conditions (`FieldConditionSystem`)**:
  - Turn-counted `weather`, `terrain`, `room`, and `hazards[]` with expiry events.
  - `onSwitchIn` hook triggering entry-hazard damage/status upon party swaps.
  - Full `exportState()`/`importState()` support.

### 2.5 `EvolutionEngine`, `BreedingEngine` & `CodexTracker` (`ryuis-gamecore/data`)

- **`EvolutionEngine`**: Reuses `ConstraintChecker` to evaluate level, item, affinity, time-of-day, and trade rules; swaps `speciesId`, recalculates growth curves, and emits learnset prompts with cancellation and branching support.
- **`BreedingEngine`**:
  - Combines parent IVs, traits, and inheritable skills via explicit `SeededRandom` into an egg entity/record.
  - Drives hatching via `DeterministicTaskScheduler` or step counters so hatches trigger on the exact same tick across checkpoint restores.
- **`CodexTracker`**:
  - Tracks per-species `seen`, `caught`, `captureCount`, and `defeatedCount`.
  - Emits `codex:milestone` events for threshold rewards/bonuses.
  - Code-point-sorted `exportState()`/`importState()`.

### 2.6 `RecipeRegistry` & `WorkstationQueueSystem` (`ryuis-gamecore/data`)

Unifies crafting, cooking, smelting, and construction under one deterministic time-based queue.

```ts
export interface RecipeDef {
  id: string;
  stationTag?: string;
  inputs: ReadonlyArray<{ itemId: string; quantity: number }>;
  outputs: ReadonlyArray<{ itemId: string; quantity: number }>;
  workRequired: number;        // cumulative work units needed
  category?: string;
}

export interface CraftOrder {
  orderId: number;             // monotonic deterministic ID
  recipeId: string;
  remainingQty: number;
  progressWork: number;        // progress on current unit
  reserved: boolean;
}
```

- **Atomic reservation & refund**: Consumes ingredients from `InventoryComponent` when queuing an order and refunds uncompleted units on cancel.
- **Multi-worker speed scaling**: Advances `progressWork += sum(workerSuitabilitySpeed) * (dtMs / 1000)` each tick and emits finished outputs on completion.
- **Checkpoint safety**: Preserves `nextOrderId` and every active order in `exportState()`/`importState()`.

### 2.7 `JobBoard`, `NeedsComponent` & `ResourceNodeSystem` (`ryuis-gamecore/ai` & `/data`)

Connects base automation (mining, logging, hauling, cooking, power generation) directly to `BehaviorTreeRunner` and `SpatialHashGrid`/`3D`.

- **`JobBoard` (`ryuis-gamecore/ai`)**:
  - Posts typed work items (`postJob({ type, requiredSuitability, minLevel, targetId, position, priority })`).
  - Atomic claiming (`claimJob(workerId, capabilities, origin)`): filters by suitability level, sorts by priority → distance → `jobId`, and prevents double assignment.
  - Lifecycle helpers (`releaseJob`, `completeJob`) with automatic release on worker removal/KO.
  - Optional `BehaviorTreeRunner` helper nodes (`HasClaimedJob`, `ClaimBestJob`).
- **`NeedsComponent` & `NeedsSystem` (`ryuis-gamecore/data`)**:
  - Normalized gauges (`hunger`, `stamina`, `sanity`, `sleep` in `0..100`) decaying over time and task intensity.
  - Requests `FSMComponent` transitions (`working -> hungry -> eating / resting / exhausted`) and debuffs at thresholds.
- **`ResourceNodeSystem` (`ryuis-gamecore/data`)**:
  - Harvestable resource nodes (`maxHp`, `currentHp`, `toolTier`, `dropTableId`, `respawnMs`).
  - Emits `DropTable` loot at 0 HP and schedules respawn via `DeterministicTaskScheduler`.
  - Exposes headless placement validation helpers (`SpatialHashGrid`/`3D` overlap & base radius checks).

---

## 3. Phased Roadmap & Verification Checklist

| Phase | Modules | Outcome |
|---|---|---|
| **P0 (Foundation)** | `TypeChart` / `ElementalDamageCalculator`, `RosterComponent` / `PartyBoxStorage`, `RecipeRegistry` / `WorkstationQueueSystem`, `CodexTracker` | Core data, combat-multiplier, and crafting contracts at minimal core footprint |
| **P1 (Core Loop)** | `CapturePipeline`, `JobBoard` (+ BT helpers), `NeedsComponent` / `NeedsSystem` | Complete wild capture → party/box transfer → automated base-worker loop |
| **P2 (Depth)** | `SimultaneousTurnResolver`, `FieldConditionSystem`, `EvolutionEngine`, `BreedingEngine`, `ResourceNodeSystem` | Competitive simultaneous-turn depth and long-running sandbox/offline base loops |

### Acceptance Criteria
1. **Dependencies & Entrypoints**: Keep `package.json` `dependencies` empty; pass `pnpm run smoke` (non-React isolation, dual ESM/CJS `.d.ts`/`.d.cts`, NodeNext compatibility).
2. **Determinism & Restore**: Implement `exportState()`/`importState()` and `createStateCodec()` for every new system; pass 3-way `SimulationSession` parity (continuous vs. split checkpoint vs. patch stream).
3. **Static Validation**: Extend `DataValidator` to catch unknown types, missing recipe inputs/outputs, and cyclic evolution rules at boot.
4. **Recommended v1.5 Browser Samples**:
   - `07 · Tamer Arena`: simultaneous turn resolution + dual-type chart + capture shakes + party/box swap.
   - `08 · Outpost Loop`: `JobBoard` + `NeedsComponent` + `WorkstationQueue` + `ResourceNode` automated base loop.
