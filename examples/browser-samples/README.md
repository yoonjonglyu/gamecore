# GameCore examples 01 / 02 / 04 / 05 / 06
[한국어](README.ko.md)

The headless dungeon and authority examples now have interactive Canvas/DOM presentation adapters alongside Relay Yard (03). No additional core runtime dependencies.

## Run
```sh
pnpm run build
pnpm run demo:examples
pnpm run verify:examples
pnpm run verify:examples:browser
```
Visit [Rune Vault](http://127.0.0.1:4174/dungeon), [Authority Lab](http://127.0.0.1:4174/arena), [Net Sync Lab](http://127.0.0.1:4174/net-sync), [Rift Crypt](http://127.0.0.1:4174/rift), or [Tag Action Trial](http://127.0.0.1:4174/tag-action). Port 4174 can be overridden with the serve.mjs argument. The browser runner defaults to Windows Edge; set BROWSER_BIN for Chromium on other platforms. Pass a screenshot prefix argument to browser.mjs.

Installed-package usage:
```sh
node node_modules/ryuis-gamecore/examples/browser-samples/serve.mjs
node node_modules/ryuis-gamecore/examples/browser-samples/verify.mjs
```

## 01 Rune Vault
Equip, move (arrows/WASD or buttons), end turns, strike, use Flame Slash and consume potions. Core ECS combat, skills, inventory, movement, progression and loot are exercised. Save/resume restores world, PRNG and turn state; checkpoints live only in browser memory. Enemy decisions and potion healing use local demo rules.

## 02 Authority Lab
Step through equip, move, a missed server attack, client prediction and reconciliation. Independent GameWorldManager instances execute ordered commands; WorldDiffer produces a real delta, SnapshotBuffer rolls back tick 3 and replays one tick-4 command. Equal final hashes and WorldInspector diff are verified. Network transmission is simulated locally, not a live multiplayer or transport experiment.

## Inventory checkpoint
New world snapshots retain slot IDs, split stacks and next-slot allocator state exactly. Legacy snapshots infer the next ID from surviving slots; deleted higher IDs cannot be recovered. Quantity-only snapshots keep prior recovery behavior.

## 04 Net Sync Lab
Runs `AuthoritativeRoom`, two `ClientSessionAgent` peers (`playerA`, `playerB`), and `SimulatedNetworkLink` with `wireEncode: true` and `incrementalHashing: true`. Toggle 30% packet loss / jitter / reordering / duplication, send concurrent moves and strikes, and verify automatic resync and full hash convergence after flushing. [Screenshot](../../docs/gamecore-net-sync.png)

## 05 Rift Crypt
Hack & slash ARPG sample running on continuous 2D `SpatialGridSystem` coordinates with a live 60fps Canvas 2D Auto-Pilot adapter (`rift-view.mjs`). Demonstrates Whirlwind AoE radius queries, piercing Fireball projectiles with Burn DoT, Bleed DoT, Barrier + lifesteal + thorns reflection, Elite packs, deterministic `DropTable` + `AffixGenerator` procedural loot beams, `InventoryComponent` + `EquipmentSystem` auto-equip stat upgrades, `CueQueue`, and exact save/resume parity. Keys: `WASD`/Arrows move, `Q` Whirlwind, `E` Fireball, `R` Barrier, `F` Loot & Equip, `Space` Pause/Run (any input switches from Auto-Pilot to manual control). [Screenshot](../../docs/gamecore-rift-crypt.png)

## 06 Tag Action Trial
Real-time tag-action RPG sample with a 3-unit party (`Kael · Aero`, `Nyx · Electro`, `Sera · Fusion`) and a live 60fps action stage Auto-Pilot adapter (`tagaction-view.mjs`). Demonstrates `Blackboard` tag-in/out swaps via Tag Energy, `ExtendedStatsComponent` custom gauges (`burstGauge`, `tagEnergy`, `ultEnergy`, `stagger`), `FSMComponent`/`FSMSystem` frame-window gating with Golden Parry clash & Red windup Perfect Dodge bullet-time (`timeScale = 0.25`), boss stagger break (`groggy`), `StatusReactionRegistry` elemental reactions (`tempest_flare`, `overload_surge`, `arc_conduct`), seeded `GachaEngine` summon pulls applying Awakening modifiers, and exact save/resume parity. Keys: `J` Strike/Parry, `E` Skill, `K`/`Shift` Dodge, `R` Ultimate, `1`/`2`/`3` Swap, `Space` Pause/Run (any input switches from Auto-Pilot to manual control). [Screenshot](../../docs/gamecore-tag-action.png)

[Relay Yard (03 local)](http://127.0.0.1:4174/relay-yard) · [Relay Yard guide](../verification-3d/README.md)