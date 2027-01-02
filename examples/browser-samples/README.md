# GameCore examples 01 / 02 / 04
[한국어](README.ko.md)

The headless dungeon and authority examples now have interactive Canvas/DOM presentation adapters alongside Relay Yard (03). No additional core runtime dependencies.

## Run
```sh
pnpm run build
pnpm run demo:examples
pnpm run verify:examples
pnpm run verify:examples:browser
```
Visit [Rune Vault](http://127.0.0.1:4174/dungeon), [Authority Lab](http://127.0.0.1:4174/arena), or [Net Sync Lab](http://127.0.0.1:4174/net-sync). Port 4174 can be overridden with the serve.mjs argument. The browser runner defaults to Windows Edge; set BROWSER_BIN for Chromium on other platforms. Pass a screenshot prefix argument to browser.mjs.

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
Runs `AuthoritativeRoom`, two `ClientSessionAgent` peers (`playerA`, `playerB`), and `SimulatedNetworkLink` with `wireEncode: true` and `incrementalHashing: true`. Toggle 30% packet loss / jitter / reordering / duplication, send concurrent moves and strikes, and verify automatic resync and full hash convergence after flushing.

[Relay Yard (03 local)](http://127.0.0.1:4174/relay-yard) · [Relay Yard guide](../verification-3d/README.md)