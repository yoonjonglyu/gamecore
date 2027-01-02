/**
 * Offline tarball packaging smoke check:
 * Packs `ryuis-gamecore` into a temporary directory, extracts it into an isolated
 * `node_modules/ryuis-gamecore` layout (no network required), and verifies non-React package imports plus core v1.4 runtime APIs.
 * All nine ESM/CJS entrypoints and declarations are covered by verify-entrypoints.mjs.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const tempRoot = mkdtempSync(join(tmpdir(), 'ryuis-gamecore-tarball-'));

try {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const packOut = execFileSync(npmCmd, ['pack', '--pack-destination', tempRoot, '--json'], {
    cwd: rootDir,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  const packInfo = JSON.parse(packOut);
  const tarballName = Array.isArray(packInfo) ? packInfo[0].filename : packInfo.filename;
  if (!tarballName) {
    throw new Error('Failed to determine packed tarball filename');
  }
  const tarballPath = join(tempRoot, tarballName);

  const installDir = join(tempRoot, 'consumer');
  const pkgTarget = join(installDir, 'node_modules', 'ryuis-gamecore');
  mkdirSync(pkgTarget, { recursive: true });
  writeFileSync(join(installDir, 'package.json'), JSON.stringify({ name: 'tarball-consumer', type: 'module' }));

  execFileSync('tar', ['-xzf', tarballPath, '-C', pkgTarget, '--strip-components=1'], {
    stdio: 'inherit',
  });

  // Verify installed package.json metadata and core exports in ESM & CJS
  const pkg = JSON.parse(readFileSync(join(pkgTarget, 'package.json'), 'utf8'));
  const checkScript = `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);

    const esmCore = await import('ryuis-gamecore/core');
    const esmSer = await import('ryuis-gamecore/serialization');
    const esmAi = await import('ryuis-gamecore/ai');
    const esmData = await import('ryuis-gamecore/data');
    const esmCombat = await import('ryuis-gamecore/combat');
    const esmSpatial = await import('ryuis-gamecore/spatial');
    const esmNet = await import('ryuis-gamecore/net');
    const esmRoot = await import('ryuis-gamecore');

    const cjsCore = require('ryuis-gamecore/core');
    const cjsNet = require('ryuis-gamecore/net');
    const cjsRoot = require('ryuis-gamecore');

    assert.equal(typeof esmCore.SessionReconciler, 'function');
    assert.equal(typeof esmCore.SessionReplayRecorder, 'function');
    assert.equal(typeof esmCore.createStateCodec, 'function');
    assert.equal(typeof esmAi.BehaviorTreeMemory, 'function');
    assert.equal(typeof esmSer.applyPatchToCheckpoint, 'function');
    assert.equal(typeof esmData.GachaEngine, 'function');
    assert.equal(typeof esmCombat.CombatSystem, 'function');
    assert.equal(typeof esmSpatial.captureRenderSnapshot3D, 'function');
    assert.equal(typeof esmNet.AuthoritativeRoom, 'function');
    assert.equal(typeof esmNet.ClientSessionAgent, 'function');
    assert.equal(typeof esmNet.SimulatedNetworkLink, 'function');
    assert.equal(esmRoot.SessionReconciler, esmCore.SessionReconciler);
    assert.equal(esmRoot.AuthoritativeRoom, esmNet.AuthoritativeRoom);
    assert.equal(cjsRoot.SessionReconciler, cjsCore.SessionReconciler);
    assert.equal(cjsRoot.AuthoritativeRoom, cjsNet.AuthoritativeRoom);

    const session = esmCore.createSimulationSession({
      seed: 'tarball-check',
      clock: { mode: 'turn' },
      serializer: new esmSer.WorldSerializer(),
      incrementalHashing: true,
    });
    const reconciler = new esmCore.SessionReconciler(session);
    const e = session.world.createEntity();
    e.add(new esmCombat.StatsComponent({ hp: 10, maxHp: 10 }));
    assert(reconciler.stepPrediction(1).ok);
    const snap = esmSpatial.captureRenderSnapshot3D(session, 'tarball', () => ({
      asset: 'unit', revision: '1', position: [0, 0, 0], rotation: [0, 0, 0, 1],
    }));
    assert.equal(snap.poses.length, 1);

    console.log('Tarball verification passed for ryuis-gamecore@' + ${JSON.stringify(pkg.version)});
  `;
  const checkFile = join(installDir, 'check.mjs');
  writeFileSync(checkFile, checkScript);
  execFileSync(process.execPath, [checkFile], { cwd: installDir, stdio: 'inherit' });
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
