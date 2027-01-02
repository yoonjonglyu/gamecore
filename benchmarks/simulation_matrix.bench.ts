/**
 * Section 9 Workload Benchmark Matrix
 * 엔티티 수(100 / 1,000 / 10,000) × 변경률(0% / 1% / 10% / 100%) 조합에 대해
 * SimulationSession.step(), captureCheckpoint(), SessionPatchLog.createPatch(), applySessionPatch()
 * 의 p50/p95/p99 지연 및 체크포인트·패치 바이트 크기를 측정한다.
 */

import { performance } from 'node:perf_hooks';
import {
  StatsComponent,
  PositionComponent,
  createSimulationSession,
  SessionPatchLog,
  applySessionPatch,
  canonicalStringify,
  utf8ByteLength,
} from '../src/index';

type MatrixActions = {
  mutate_batch: { ids: number[]; deltaHp: number };
};

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function measureWorkload(
  entityCount: number,
  mutationRate: number,
  iterations: number,
  incrementalHashing: boolean,
) {
  const limits =
    !incrementalHashing && entityCount >= 10000
      ? { maxItems: 1_000_000, maxBytes: 32 * 1024 * 1024 }
      : undefined;

  const server = createSimulationSession<MatrixActions>({
    seed: `matrix-${entityCount}-${mutationRate}-${incrementalHashing}`,
    clock: { mode: 'turn' },
    incrementalHashing,
    limits,
    commands: {
      mutate_batch: {
        handler: (payload, ctx) => {
          for (const id of payload.ids) {
            ctx.edit(id, StatsComponent, (stats) => {
              stats.hp = ((stats.hp + payload.deltaHp - 1) % stats.maxHp) + 1;
            });
          }
        },
      },
    },
  });

  const client = createSimulationSession<MatrixActions>({
    seed: `matrix-${entityCount}-${mutationRate}-${incrementalHashing}`,
    clock: { mode: 'turn' },
    incrementalHashing,
    limits,
    commands: {
      mutate_batch: { handler: () => {} },
    },
  });

  for (let i = 0; i < entityCount; i++) {
    const ent = server.world.createEntity('unit');
    ent.add(new StatsComponent({ hp: 100, maxHp: 100, atk: 10, def: 2, speed: 10 }));
    ent.add(new PositionComponent(i % 100, Math.floor(i / 100)));
  }

  const log = new SessionPatchLog({
    sessionId: 'bench',
    maxHistoryTicks: 16,
    maxHistoryBytes: entityCount >= 10000 ? 16 * 1024 * 1024 : undefined,
    limits,
  });
  const cp0 = log.record(server);
  client.restoreCheckpoint(cp0);
  log.ackConsumer('c1', client.tick, client.computeStateHash());

  const mutateCount = Math.floor(entityCount * mutationRate);
  const mutateIds = Array.from({ length: mutateCount }, (_, idx) => idx);

  const stepSamples: number[] = [];
  const recordSamples: number[] = [];
  const patchSamples: number[] = [];
  let lastCheckpointBytes = 0;
  let lastPatchBytes = 0;

  for (let i = 1; i <= iterations; i++) {
    if (mutateIds.length > 0) {
      server.submit({
        type: 'mutate_batch',
        actor: 'bench',
        seq: i,
        tick: i,
        payload: { ids: mutateIds, deltaHp: 1 },
      });
    }

    const t0 = performance.now();
    server.step(1);
    const t1 = performance.now();
    stepSamples.push(t1 - t0);

    const r0 = performance.now();
    const cp = log.record(server);
    const r1 = performance.now();
    recordSamples.push(r1 - r0);
    if (i === iterations) {
      if (incrementalHashing) {
        lastCheckpointBytes = cp.state.world ? JSON.stringify(cp.state.world).length : 0;
      } else {
        const cpStr = canonicalStringify(cp, limits);
        if (cpStr.ok) lastCheckpointBytes = utf8ByteLength(cpStr.value);
      }
    }

    const p0 = performance.now();
    const patch = log.createPatch(i - 1, i);
    if (patch) {
      if (i === iterations) {
        const pStr = canonicalStringify(patch, limits);
        if (pStr.ok) lastPatchBytes = utf8ByteLength(pStr.value);
      }
      applySessionPatch(client, patch, { limits });
    }
    const p1 = performance.now();
    patchSamples.push(p1 - p0);
  }

  stepSamples.sort((a, b) => a - b);
  recordSamples.sort((a, b) => a - b);
  patchSamples.sort((a, b) => a - b);

  return {
    entityCount,
    mutationPct: `${Math.round(mutationRate * 100)}%`,
    stepP50Ms: percentile(stepSamples, 50).toFixed(3),
    stepP95Ms: percentile(stepSamples, 95).toFixed(3),
    stepP99Ms: percentile(stepSamples, 99).toFixed(3),
    recordP50Ms: percentile(recordSamples, 50).toFixed(3),
    patchP50Ms: percentile(patchSamples, 50).toFixed(3),
    checkpointKB: (lastCheckpointBytes / 1024).toFixed(1),
    patchKB: (lastPatchBytes / 1024).toFixed(1),
  };
}

const entityCounts = [100, 1000, 10000];
const rates = [0, 0.01, 0.1, 1.0];

for (const mode of [false, true]) {
  console.log(`\nRyuisGameCore Simulation Matrix Benchmark — ${mode ? 'incrementalHashing: true (Bucket Merkle)' : 'Standard Canonical'}`);
  console.log('Entities | MutRate | step p50/p95/p99 (ms) | record p50 (ms) | patch p50 (ms) | Checkpoint KB | Patch KB');
  console.log('-'.repeat(104));

  for (const count of entityCounts) {
    const iters = count >= 10000 ? 3 : count >= 1000 ? 10 : 25;
    for (const rate of rates) {
      const r = measureWorkload(count, rate, iters, mode);
      console.log(
        `${String(r.entityCount).padStart(8)} | ${r.mutationPct.padStart(7)} | ` +
          `${r.stepP50Ms} / ${r.stepP95Ms} / ${r.stepP99Ms}`.padStart(21) +
          ` | ${r.recordP50Ms.padStart(15)} | ${r.patchP50Ms.padStart(14)} | ${r.checkpointKB.padStart(13)} | ${r.patchKB.padStart(8)}`,
      );
    }
  }
}
