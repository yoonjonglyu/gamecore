/**
 * P1 / ADR 04 — 8개 패키지 진입점(ESM/CJS + .d.ts/.d.cts) 무결성, 생성자 동일성 및 번들 크기 검증 스크립트.
 * React 없는 환경에서 비-React 7개 진입점이 정상 로드되는지 확인한다.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'));
const require = createRequire(import.meta.url);

const nonReactChecks = [
  { subpath: '.', symbols: ['World', 'GameWorldManager', 'SimulationSession', 'SessionPatchLog'] },
  { subpath: './core', symbols: ['World', 'CommandBus', 'FixedStepRunner', 'SimulationSession', 'compileSystemGraph'] },
  { subpath: './combat', symbols: ['CombatSystem', 'StatPipeline', 'TurnSystem', 'CueQueue'] },
  { subpath: './spatial', symbols: ['SpatialHashGrid', 'SpatialHashGrid3D', 'GridMap', 'FieldOfView', 'HierarchySystem'] },
  { subpath: './serialization', symbols: ['SnapshotBuffer', 'SaveManager', 'canonicalHash', 'SessionPatchLog'] },
  { subpath: './ai', symbols: ['BehaviorTreeRunner', 'DialogueSession', 'FSMSystem'] },
  { subpath: './data', symbols: ['DataManager', 'DataValidator', 'EntityFactory', 'GachaEngine'] },
];

const allEntryKeys = Object.keys(pkg.exports);
if (allEntryKeys.length < 8) {
  throw new Error(`Expected at least 8 package exports, found ${allEntryKeys.length}`);
}

const report = [];

// 1. 모든 8개 진입점의 dist 산출물(.js, .cjs, .d.ts, .d.cts) 존재 및 크기 확인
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

for (const check of nonReactChecks) {
  const entry = pkg.exports[check.subpath];
  const esmUrl = pathToFileURL(resolve(rootDir, entry.import.default)).href;
  const cjsPath = resolve(rootDir, entry.require.default);

  const esmMod = await import(esmUrl);
  const cjsMod = require(cjsPath);

  for (const sym of check.symbols) {
    if (!esmMod[sym]) throw new Error(`ESM export '${check.subpath}' missing symbol '${sym}'`);
    if (!cjsMod[sym]) throw new Error(`CJS export '${check.subpath}' missing symbol '${sym}'`);
  }

  esmModules[check.subpath] = esmMod;
  cjsModules[check.subpath] = cjsMod;
}

// 3. 루트와 하위 진입점 간 핵심 생성자 동일성 검증 (ESM & CJS)
const identityChecks = [
  ['./core', 'World'],
  ['./core', 'SimulationSession'],
  ['./combat', 'CombatSystem'],
  ['./spatial', 'SpatialHashGrid'],
  ['./serialization', 'SnapshotBuffer'],
  ['./serialization', 'SessionPatchLog'],
  ['./ai', 'BehaviorTreeRunner'],
  ['./data', 'DataValidator'],
];

for (const [subpath, sym] of identityChecks) {
  if (esmModules['.'][sym] !== esmModules[subpath][sym]) {
    throw new Error(`ESM constructor identity mismatch for '${sym}' between '.' and '${subpath}'`);
  }
  if (cjsModules['.'][sym] !== cjsModules[subpath][sym]) {
    throw new Error(`CJS constructor identity mismatch for '${sym}' between '.' and '${subpath}'`);
  }
}

console.log('Entrypoint smoke test passed (8 exports, ESM/CJS, d.ts/d.cts, constructor identity):');
for (const row of report) {
  console.log(`  ${row.entry.padEnd(16)} ESM: ${String(row.esmBytes).padStart(7)} B | CJS: ${String(row.cjsBytes).padStart(7)} B`);
}
