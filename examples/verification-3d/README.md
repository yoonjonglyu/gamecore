# Relay Yard · RyuisGameCore 3D verification

[한국어](./README.ko.md) · [Raw measurements](../../docs/relay-yard.json) · [Session review](../../docs/SESSION_REVIEW.md)

![Relay Yard, Edge, tick 5](../../docs/relay-yard.png)

## Run the packaged example

Use Node ≥22.12 and a WebGL 2 browser. Run these from the consumer directory with a build containing this example. The maintained example is included with 1.3.0.

```sh
node node_modules/ryuis-gamecore/examples/verification-3d/verify.mjs
node node_modules/ryuis-gamecore/examples/verification-3d/serve.mjs
```

Open [127.0.0.1:4173](http://127.0.0.1:4173/) while running. Append another port to the server command if needed. Stop with Ctrl+C. Only the page, its three client modules and the build's ESM root and chunks are served. No renderer install, remote assets or outbound API calls are needed.

**Controls** — Scripted motion starts automatically. WASD/arrows switch to manual control. Pause or press Space. Hold a key and click Step for one tick. Save pauses at a tick boundary and stores a checkpoint in this tab. Resume save restores paused with keys released. Press Run to continue. Reset restores the script. Camera switches between follow and overview. Verify 10k and Profile pause gameplay and use fresh fixtures. The trace runs synchronously and may temporarily block the tab.

## Repository regression commands

```sh
pnpm run build
pnpm run smoke
pnpm exec vitest run --no-cache --maxWorkers=1 --no-file-parallelism
pnpm run verify:3d
node examples/verification-3d/browser.mjs
npm pack --dry-run --json --offline --ignore-scripts
pnpm run demo:3d
```

The browser runner uses Edge at its Windows default path. Set BROWSER_BIN to a Chromium-family executable elsewhere. For example, in PowerShell use `$env:BROWSER_BIN = 'C:\Program Files\Google\Chrome\Application\chrome.exe'`. The runner uses an isolated temporary profile, a loopback debugging port and a short-lived loopback app server. Supply an optional output prefix to write PNG and JSON. The recorded run used `node examples/verification-3d/browser.mjs docs/relay-yard`. Omit the prefix to preserve the evidence.

## What was verified

Both hosts import the package's built root. [world.mjs](./world.mjs) registers the pose codec and moves a courier by 16 cm per 50 ms tick in integer XZ coordinates. A swept solver is unnecessary at this fixed displacement with five 160 cm boxes. The axis-aligned courier has a 32 cm half-width. Contact is allowed and overlap is blocked. Camera and procedural body motion consume only captureRenderSnapshot3D and sampleRenderFrame3D poses in metres, including quaternion yaw and clip phase. Static scenery shares the collision definitions. WebGL 2 draws instanced boxes. No third-party physics, VR device, skeletal rig or production renderer was exercised.

Each host compared continuous and resumed state hashes on **all 10,000 ticks**. Commands arrive B then A and must execute A then B, with actor sequence equal to tick. B draws from a named stream. The 2,461-byte JSON save after tick 5,000 includes both commands for tick 5,001. A new session consumes them once. Node and Edge matched the final hash, newline-joined hash trace digest, 20,000-entry command trace digest and 1,538 blocked moves in [trace.json](./trace.json). The command-line checks enforce the recorded fixture. The page button compares the two runs and displays results.

The browser runner sent the D key, stepped via UI buttons and confirmed follow-camera motion and walking phase changes. It saved tick 6 at X = −2.24 m, hit the center block at −1.12 m, toggled the camera, restored tick 6 and reproduced tick 7 including the hash and animation. The screenshot shows scripted tick 5. Node tests and public build checks also passed, with 306 tests in 36 files and eight ESM/CJS entrypoints.

## Measured cost

Windows 10.0.26300 · i5-9300H · 23.85 GiB · Node 22.17.1 · headless Edge 159.0.4402.78 · ANGLE reported NVIDIA GeForce GTX 1050 / D3D11 · WebGL 2 AA · 960 × 600 · DPR 1.

| Objects | Frame ms | Tick ms | Capture ms | Sample ms | Draw ms | Sync ms | Pipeline ms | JS heap MiB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 16.6 | 3.1 | 4.2 | 0.2 | 0.2 | 1.7 | 9.4 | 17.40 |
| 1,000 | 72.7 | 28.1 | 39.7 | 1.6 | 0.3 | 2.2 | 71.7 | 17.24 |
| 10,000 | 301.4 | 117.8 | 174.7 | 5.3 | 0.8 | 2.9 | 300.7 | 41.94 |

Two warm-ups then seven samples per scale in ascending order. Independent column medians need not add up. Each frame updates one courier, keeps N−1 beacons static, hashes state, captures the full checkpoint, samples all N poses at alpha 0.5 and submits N+181 boxes in one instanced draw. Frame includes waiting for the next animation callback. Pipeline ends at synchronous one-pixel readback. Sync includes driver stalls and readback, not isolated GPU time. JS heap is the tab estimate after each sample with precise memory enabled, subject to garbage collection. No forced collection, VRAM, RSS, thermal control or sustained throughput claim. Larger fixtures explicitly raise canonical limits to 500,000 items and 16,000,000 bytes.

**Finding.** The initial camera clipped the deck edge. Wider framing and reduced follow offset fixed the captured view. The first profile stopped at readback. A separate animation-frame interval now exposes pacing. At 1,000 and 10,000 objects, full projection plus tick hashing exceeded the 50 ms simulation budget. First prototype a reusable committed projection or incremental pose path with parity tests. Increasing draw throughput alone would leave the main cost intact.

## Packaging check and repeatability

The offline npm pack dry-run included all ten example files, the screenshot and raw report. A real local tarball was installed in a fresh temporary directory with no peer packages or install scripts. The installed Node fixture, Edge checks and server startup passed. The page, app and ESM root responded 200. Requests for package.json and the automation runner returned 404. To repeat, pack from the repository, then run the following from a fresh directory using the actual tarball path.

```sh
npm pack --offline --ignore-scripts
# From a separate empty directory
npm install --offline --ignore-scripts --legacy-peer-deps --no-audit --no-fund /path/to/ryuis-gamecore-1.3.0.tgz
node node_modules/ryuis-gamecore/examples/verification-3d/browser.mjs
```

The installed run produced the same traces and frame medians of 16.5 / 64.4 / 652.7 ms. At 10,000 poses its median tick and capture costs reached 299.7 and 402.3 ms. The raw report above covers the first recorded checkout run. Host load was uncontrolled and the short runs varied widely. Do not attribute that difference to packaging or use either run as a release threshold.

## Maintenance

The original procedural geometry, shaders and example code follow the package [Apache-2.0 license](../../LICENSE). No asset downloads. Change the room/schema version when simulation semantics change, include changed rules in contentDigest and increment asset revision on visual replacements. Regenerate the golden trace only after reviewing expected differences and independently checking both hosts. Preserve prior evidence when comparing builds. Include this whole directory in the package files allowlist without exporting it from any core entrypoint.
