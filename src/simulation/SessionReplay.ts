/**
 * @module simulation/SessionReplay
 * SimulationSession 전용 결정론적 재생 로그 레코더 및 검증기.
 * 초기 체크포인트·명세 ID·마감 입력 로그·주기적 해시 체크포인트를 기록하고,
 * 빈 틱을 포함한 전 틱을 재생하며 최초 해시 불일치 시 민감 입력 본문 없이 분기 경로와 난수 소비량을 보고한다.
 */

import {
  ActionPayloadMap,
  Checkpoint,
  Clock,
  Input,
  SimulationSession,
} from './SimulationSession';
import {
  CanonicalLimits,
  canonicalizeJson,
  compareCodePoint,
} from '../serialization/CanonicalCodec';

export interface SessionReplayCheckpoint {
  readonly tick: number;
  readonly stateHash: string;
}

export interface SessionReplayData<C extends ActionPayloadMap = ActionPayloadMap> {
  readonly format: 1;
  readonly manifestId: string;
  readonly clock: Clock;
  readonly initialCheckpoint: Checkpoint;
  readonly endTick: number;
  readonly inputs: readonly Input<C>[];
  readonly checkpoints: readonly SessionReplayCheckpoint[];
}

export interface SessionReplayDivergence {
  readonly tick: number;
  readonly expectedHash: string;
  readonly actualHash: string;
  readonly firstDiffPath?: string;
  readonly rngUsageCounts: Record<string, number>;
}

export interface SessionReplayResult {
  readonly ok: boolean;
  readonly completedTick: number;
  readonly finalHash: string;
  readonly verifiedCheckpoints: number;
  readonly divergence?: SessionReplayDivergence;
  readonly error?: string;
}

export interface SessionReplayRecorderOptions {
  /** 해시 체크포인트 기록 간격 (기본값: 1 = 매 틱) */
  checkpointInterval?: number;
  limits?: CanonicalLimits;
}

function compareReplayInputs(a: Input<ActionPayloadMap>, b: Input<ActionPayloadMap>): number {
  if (a.tick !== b.tick) return a.tick - b.tick;
  const actorCmp = compareCodePoint(a.actor, b.actor);
  if (actorCmp !== 0) return actorCmp;
  return a.seq - b.seq;
}

function findFirstDiffPath(expected: unknown, actual: unknown, path = '$'): string | undefined {
  if (Object.is(expected, actual)) return undefined;
  if (
    expected === null ||
    actual === null ||
    typeof expected !== 'object' ||
    typeof actual !== 'object'
  ) {
    return path;
  }

  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) return path;
    const minLen = Math.min(expected.length, actual.length);
    for (let i = 0; i < minLen; i++) {
      const diff = findFirstDiffPath(expected[i], actual[i], `${path}[${i}]`);
      if (diff) return diff;
    }
    return expected.length !== actual.length ? `${path}.length` : undefined;
  }

  const expRec = expected as Record<string, unknown>;
  const actRec = actual as Record<string, unknown>;
  const keys = Array.from(new Set([...Object.keys(expRec), ...Object.keys(actRec)])).sort(compareCodePoint);
  for (const key of keys) {
    const childPath = path === '$' ? `$.${key}` : `${path}.${key}`;
    if (!Object.prototype.hasOwnProperty.call(expRec, key) || !Object.prototype.hasOwnProperty.call(actRec, key)) {
      return childPath;
    }
    const diff = findFirstDiffPath(expRec[key], actRec[key], childPath);
    if (diff) return diff;
  }
  return undefined;
}

/**
 * SimulationSession의 초기 체크포인트, 입력, 주기적 해시 체크포인트를 수집하는 레코더.
 */
export class SessionReplayRecorder<C extends ActionPayloadMap = ActionPayloadMap> {
  readonly checkpointInterval: number;
  private readonly _limits?: CanonicalLimits;
  private _initialCheckpoint?: Checkpoint;
  private _inputs: Input<C>[] = [];
  private _checkpoints: SessionReplayCheckpoint[] = [];
  private _checkpointMap: Map<number, string> = new Map();

  constructor(options: SessionReplayRecorderOptions = {}) {
    this.checkpointInterval =
      Number.isInteger(options.checkpointInterval) && options.checkpointInterval! >= 1
        ? options.checkpointInterval!
        : 1;
    this._limits = options.limits;
  }

  /**
   * 녹화 시작 기준이 되는 초기 체크포인트를 캡처한다.
   */
  start(session: SimulationSession<C, any>): this {
    const cp = session.captureCheckpoint();
    this._initialCheckpoint = cp;
    this._inputs = [];
    this._checkpoints = [];
    this._checkpointMap.clear();
    this._recordCheckpoint(cp.state.tick, cp.stateHash);
    return this;
  }

  /**
   * 세션에 제출된 유효 입력을 정규 복사하여 기록한다.
   */
  recordInput(input: Input<C>): this {
    const canon = canonicalizeJson(input, this._limits);
    if (!canon.ok) {
      throw new Error(`[SessionReplayRecorder] Invalid input: ${canon.message}`);
    }
    this._inputs.push(canon.value as unknown as Input<C>);
    return this;
  }

  /**
   * 현재 세션 틱의 해시가 체크포인트 간격에 해당하면 기록한다.
   */
  captureStep(session: SimulationSession<C, any>, force = false): this {
    if (!this._initialCheckpoint) {
      throw new Error('[SessionReplayRecorder] Call start(session) before captureStep()');
    }
    const baseTick = this._initialCheckpoint.state.tick;
    const tick = session.tick;
    if (force || (tick - baseTick) % this.checkpointInterval === 0) {
      this._recordCheckpoint(tick, session.computeStateHash());
    }
    return this;
  }

  /**
   * 녹화를 마무리하고 불변 리플레이 데이터를 반환한다.
   */
  finalize(endTick: number): SessionReplayData<C> {
    if (!this._initialCheckpoint) {
      throw new Error('[SessionReplayRecorder] Recorder was never started');
    }
    if (!Number.isSafeInteger(endTick) || endTick < this._initialCheckpoint.state.tick) {
      throw new Error(`[SessionReplayRecorder] Invalid endTick: ${endTick}`);
    }
    const sortedInputs = [...this._inputs].sort(compareReplayInputs);
    const sortedCheckpoints = [...this._checkpoints].sort((a, b) => a.tick - b.tick);
    return {
      format: 1,
      manifestId: this._initialCheckpoint.manifestId,
      clock:
        this._initialCheckpoint.clock.mode === 'realtime'
          ? { mode: 'realtime', stepUs: this._initialCheckpoint.clock.stepUs }
          : { mode: 'turn' },
      initialCheckpoint: JSON.parse(JSON.stringify(this._initialCheckpoint)) as Checkpoint,
      endTick,
      inputs: sortedInputs,
      checkpoints: sortedCheckpoints,
    };
  }

  private _recordCheckpoint(tick: number, stateHash: string): void {
    const existing = this._checkpointMap.get(tick);
    if (existing !== undefined) return;
    this._checkpointMap.set(tick, stateHash);
    this._checkpoints.push({ tick, stateHash });
  }
}

/**
 * 기록된 SessionReplayData를 빈 틱 포함 전 틱에 걸쳐 재생·검증한다.
 * 최초 불일치 시 즉시 중단하고 민감 입력 본문 없는 진단 정보를 반환한다.
 */
export function verifySessionReplay<C extends ActionPayloadMap = ActionPayloadMap>(
  session: SimulationSession<C, any>,
  replay: SessionReplayData<C>,
  options?: {
    /** 분기 시 diff 경로를 계산하기 위한 선택적 기준 체크포인트 맵 (tick -> Checkpoint) */
    referenceCheckpoints?: ReadonlyMap<number, Checkpoint>;
    /** 최대 재생 틱 수 제한 (기본값: 100_000) */
    maxTicks?: number;
  },
): SessionReplayResult {
  if (!replay || replay.format !== 1) {
    return {
      ok: false,
      completedTick: session.tick,
      finalHash: '',
      verifiedCheckpoints: 0,
      error: `Unsupported replay format '${String((replay as any)?.format)}'`,
    };
  }
  if (replay.manifestId !== session.manifestId) {
    return {
      ok: false,
      completedTick: session.tick,
      finalHash: '',
      verifiedCheckpoints: 0,
      error: `Replay manifest mismatch: expected '${session.manifestId}', got '${replay.manifestId}'`,
    };
  }

  const maxTicks = options?.maxTicks ?? 100_000;
  const startTick = replay.initialCheckpoint.state.tick;
  if (!Number.isSafeInteger(replay.endTick) || replay.endTick < startTick) {
    return {
      ok: false,
      completedTick: startTick,
      finalHash: '',
      verifiedCheckpoints: 0,
      error: `Invalid replay endTick ${replay.endTick} (startTick=${startTick})`,
    };
  }
  if (replay.endTick - startTick > maxTicks) {
    return {
      ok: false,
      completedTick: startTick,
      finalHash: '',
      verifiedCheckpoints: 0,
      error: `Replay tick span (${replay.endTick - startTick}) exceeds maxTicks (${maxTicks})`,
    };
  }

  const restored = session.restoreCheckpoint(replay.initialCheckpoint);
  if (!restored.ok) {
    return {
      ok: false,
      completedTick: session.tick,
      finalHash: '',
      verifiedCheckpoints: 0,
      error: `Failed to restore initialCheckpoint: ${restored.message}`,
    };
  }

  // 입력을 틱별로 그룹핑 (정규 정렬 유지)
  const inputsByTick = new Map<number, Input<C>[]>();
  const sortedInputs = [...replay.inputs].sort(compareReplayInputs);
  for (const inp of sortedInputs) {
    if (inp.tick <= startTick || inp.tick > replay.endTick) continue;
    let bucket = inputsByTick.get(inp.tick);
    if (!bucket) {
      bucket = [];
      inputsByTick.set(inp.tick, bucket);
    }
    bucket.push(inp);
  }

  const checkpointByTick = new Map<number, string>();
  for (const cp of replay.checkpoints) {
    checkpointByTick.set(cp.tick, cp.stateHash);
  }

  let verifiedCheckpoints = 0;
  const startExpected = checkpointByTick.get(startTick);
  const startHash = session.computeStateHash();
  if (startExpected !== undefined) {
    if (startHash !== startExpected) {
      return {
        ok: false,
        completedTick: startTick,
        finalHash: startHash,
        verifiedCheckpoints,
        divergence: {
          tick: startTick,
          expectedHash: startExpected,
          actualHash: startHash,
          firstDiffPath: options?.referenceCheckpoints?.has(startTick)
            ? findFirstDiffPath(
                options.referenceCheckpoints.get(startTick)!.state,
                session.captureCheckpoint().state,
              )
            : '$.state',
          rngUsageCounts: session.rng.getUsageCounts(),
        },
      };
    }
    verifiedCheckpoints++;
  }

  let currentHash = startHash;
  for (let tick = startTick + 1; tick <= replay.endTick; tick++) {
    const due = inputsByTick.get(tick);
    if (due) {
      for (const inp of due) {
        const submitted = session.submit(inp);
        if (!submitted.ok) {
          return {
            ok: false,
            completedTick: tick - 1,
            finalHash: currentHash,
            verifiedCheckpoints,
            error: `Replay failed to submit input at tick ${tick} (${submitted.code}): ${submitted.message}`,
          };
        }
      }
    }

    const stepped = session.step(1);
    if (!stepped.ok) {
      return {
        ok: false,
        completedTick: tick - 1,
        finalHash: currentHash,
        verifiedCheckpoints,
        error: `Replay step failed at tick ${tick} (${stepped.code}): ${stepped.message}`,
      };
    }
    currentHash = stepped.value[0].stateHash;

    const expected = checkpointByTick.get(tick);
    if (expected !== undefined) {
      if (currentHash !== expected) {
        const refCp = options?.referenceCheckpoints?.get(tick);
        const firstDiffPath = refCp
          ? findFirstDiffPath(refCp.state, session.captureCheckpoint().state)
          : '$.state';
        return {
          ok: false,
          completedTick: tick,
          finalHash: currentHash,
          verifiedCheckpoints,
          divergence: {
            tick,
            expectedHash: expected,
            actualHash: currentHash,
            firstDiffPath,
            rngUsageCounts: session.rng.getUsageCounts(),
          },
        };
      }
      verifiedCheckpoints++;
    }
  }

  return {
    ok: true,
    completedTick: replay.endTick,
    finalHash: currentHash,
    verifiedCheckpoints,
  };
}
