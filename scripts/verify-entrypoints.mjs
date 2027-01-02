/**
 * P1 / ADR 04 — 8개 패키지 진입점(ESM/CJS + .d.ts/.d.cts) 무결성, 생성자 동일성 및 번들 크기 검증 스크립트.
 * React 없는 환경에서 비-React 8개 진입점이 정상 로드되는지 확인한다.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as moduleApi from 'node:module';
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'));
const require = createRequire(import.meta.url);

const nonReactChecks = [
  { subpath: '.', symbols: ['World', 'GameWorldManager', 'SimulationSession', 'SessionPatchLog'] },
  { subpath: './core', symbols: ['World', 'CommandBus', 'FixedStepRunner', 'SimulationSession', 'compileSystemGraph'] },
  { subpath: './combat', symbols: ['CombatSystem', 'StatPipeline', 'TurnSystem', 'CueQueue'] },
  { subpath: './spatial', symbols: ['SpatialHashGrid', 'SpatialHashGrid3D', 'captureRenderSnapshot3D', 'sampleRenderFrame3D', 'GridMap', 'FieldOfView', 'HierarchySystem'] },
  { subpath: './serialization', symbols: ['SnapshotBuffer', 'SaveManager', 'canonicalHash', 'SessionPatchLog'] },
  { subpath: './ai', symbols: ['BehaviorTreeRunner', 'DialogueSession', 'FSMSystem'] },
  { subpath: './data', symbols: ['DataManager', 'DataValidator', 'EntityFactory', 'GachaEngine'] },
  { subpath: './net', symbols: ['AuthoritativeRoom', 'ClientSessionAgent', 'SimulatedNetworkLink', 'encodeWireMessage', 'decodeWireMessage'] },
];

const allEntryKeys = Object.keys(pkg.exports);
if (allEntryKeys.length < 9) {
  throw new Error(`Expected at least 9 package exports, found ${allEntryKeys.length}`);
}

const report = [];

// 1. 모든 9개 진입점의 dist 산출물(.js, .cjs, .d.ts, .d.cts) 존재 및 크기 확인
for (const key of allEntryKeys) {
  const entry = pkg.exports[key];
  const files = {
    esm: entry.import?.default,
    esmDts: entry.import?.types,
    cjs: entry.require?.default,
    cjsDts: entry.require?.types,
  };
  for (const [label, relPath] of Object.entries(files)) {
    if (!relPath) throw new Error(`Missing ${label} mapping for export '${key}'`);
    const abs = resolve(rootDir, relPath);
    if (!existsSync(abs)) {
      throw new Error(`Missing built file for export '${key}' (${label}): ${relPath}`);
    }
  }
  report.push({
    entry: key,
    esmBytes: statSync(resolve(rootDir, files.esm)).size,
    cjsBytes: statSync(resolve(rootDir, files.cjs)).size,
  });
}

// 2. 비-React 7개 진입점 ESM & CJS 동시 로드 및 심볼 확인
const esmModules = {};
const cjsModules = {};

// Node versions with synchronous resolution hooks can enforce optional-peer isolation.
const blocker = moduleApi.registerHooks?.({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react' || specifier.startsWith('react/')) throw new Error('Unexpected React dependency');
    return nextResolve(specifier, context);
  },
});
for (const check of nonReactChecks) {
  const name = check.subpath === '.' ? pkg.name : pkg.name + check.subpath.slice(1);
  const esmMod = await import(name);
  const cjsMod = require(name);

  for (const sym of check.symbols) {
    if (!esmMod[sym]) throw new Error(`ESM export '${check.subpath}' missing symbol '${sym}'`);
    if (!cjsMod[sym]) throw new Error(`CJS export '${check.subpath}' missing symbol '${sym}'`);
  }

  esmModules[check.subpath] = esmMod;
  cjsModules[check.subpath] = cjsMod;
}

// 3. 루트와 하위 진입점 간 핵심 생성자 동일성 검증 (ESM & CJS)
blocker?.deregister();
assert(!require.cache[require.resolve('react')], 'React eagerly loaded from non-React entrypoints');
const reactName = pkg.name + '/react';
for (const hooks of [await import(reactName), require(reactName)]) {
  for (const key of ['useWorld', 'useEntity', 'useComponent', 'useWorldEntities']) {
    assert.equal(typeof hooks[key], 'function', key);
  }
}

// Exercise public constructors, component identity and render projection in both formats.
for (const modules of [esmModules, cjsModules]) {
  const core = modules['./core'];
  const spatial = modules['./spatial'];
  const { WorldSerializer, SessionPatchLog, applySessionPatch } = modules['./serialization'];
  const { StatsComponent } = modules['./combat'];
  const defaults = modules['.'].createSimulationSession({ seed: 'root', clock: { mode: 'turn' } });
  defaults.world.createEntity().add(new StatsComponent({ hp: 3, maxHp: 4 }));
  assert.equal(defaults.captureCheckpoint().state.world.entities[0].components[0].data.hp, 3);
  const make = () => core.createSimulationSession({
    seed: 'smoke', clock: { mode: 'turn' }, serializer: new WorldSerializer(),
  });
  const live = make(), replica = make();
  const log = new SessionPatchLog();
  log.record(live);
  live.world.createEntity().add(new StatsComponent({ hp: 3, maxHp: 4 }));
  assert(live.step().ok);
  log.record(live);
  assert(applySessionPatch(replica, log.createPatch(0, 1)).ok);
  assert.equal(replica.world.getEntity(0).get(modules['.'].StatsComponent).hp, 3);
  const snap = spatial.captureRenderSnapshot3D(replica, 'demo', () => ({
    asset: 'unit', revision: '1', position: [1, 2, 3], rotation: [0, 0, 0, 1],
  }));
  assert.deepEqual(spatial.sampleRenderFrame3D(undefined, snap, 1)[0].position, [1, 2, 3]);
}

const identityChecks = [
  ['./spatial', 'captureRenderSnapshot3D'],
  ['./spatial', 'sampleRenderFrame3D'],
  ['./core', 'World'],
  ['./core', 'SimulationSession'],
  ['./core', 'SessionReconciler'],
  ['./core', 'SessionReplayRecorder'],
  ['./core', 'createStateCodec'],
  ['./combat', 'CombatSystem'],
  ['./spatial', 'SpatialHashGrid'],
  ['./serialization', 'SnapshotBuffer'],
  ['./serialization', 'SessionPatchLog'],
  ['./serialization', 'SessionReconciler'],
  ['./serialization', 'applyPatchToCheckpoint'],
  ['./ai', 'BehaviorTreeRunner'],
  ['./ai', 'BehaviorTreeMemory'],
  ['./data', 'DataValidator'],
  ['./net', 'AuthoritativeRoom'],
  ['./net', 'ClientSessionAgent'],
  ['./net', 'SimulatedNetworkLink'],
];

for (const [subpath, sym] of identityChecks) {
  if (esmModules['.'][sym] !== esmModules[subpath][sym]) {
    throw new Error(`ESM constructor identity mismatch for '${sym}' between '.' and '${subpath}'`);
  }
  if (cjsModules['.'][sym] !== cjsModules[subpath][sym]) {
    throw new Error(`CJS constructor identity mismatch for '${sym}' between '.' and '${subpath}'`);
  }
}

console.log('React isolation:', blocker ? 'resolution blocked for eight non-React imports' : 'cache check only');
console.log('Entrypoint smoke test passed (9 exports, ESM/CJS, d.ts/d.cts, constructor identity):');
for (const row of report) {
  console.log(`  ${row.entry.padEnd(16)} ESM: ${String(row.esmBytes).padStart(7)} B | CJS: ${String(row.cjsBytes).padStart(7)} B`);
}
