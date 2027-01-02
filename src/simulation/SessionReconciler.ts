/**
 * @module simulation/SessionReconciler
 * SimulationSession 전용 클라이언트 예측 · 확정 해시 분리 · 롤백/재실행 보정기.
 * - 확정 상태(`confirmedCheckpoint`)와 로컬 예측 상태(`session`)를 분리한다.
 * - 서버 패치/체크포인트 도착 시 예측 해시가 일치하면 롤백을 건너뛰는 fast-path를 제공한다.
 * - 불일치 시 확정 상태로 원자적 롤백 후 미확인 입력만 중복 없이 재적용하고 예측 틱까지 재실행한다.
 * - `onConfirmedFacts` 콜백을 통해 확정 틱 구간의 Fact만 중복 없이 1회 전달한다.
 */

import type { EventMap } from '../core/EventBus';
import type { CoreEvents } from '../events';
import type { CanonicalLimits } from '../serialization/CanonicalCodec';
import { compareCodePoint } from '../serialization/CanonicalCodec';
import {
  applyPatchToCheckpoint,
  type ApplyPatchErrorCode,
  type SessionPatch,
} from '../serialization/SessionPatch';
import type {
  ActionPayloadMap,
  Checkpoint,
  Input,
  SessionAdvanceResult,
  SessionErrorCode,
  SessionFact,
  SessionResult,
  SessionStepOutcome,
  SimulationSession,
} from './SimulationSession';

export interface SessionReconcilerOptions {
  /** 수신 패치의 예상 세션 ID (선택) */
  expectedSessionId?: string;
  /** 보존할 최대 예측 틱 해시 이력 수 (기본값: 128) */
  maxPredictedHistory?: number;
  /** 정규 코덱 제한 */
  limits?: CanonicalLimits;
  /** 확정 틱 전진 시 해당 구간의 Fact만 1회 전달하는 콜백 (선택) */
  onConfirmedFacts?: (facts: readonly SessionFact[]) => void;
}

export type SessionReconcileResult =
  | {
      readonly ok: true;
      readonly matched: boolean;
      readonly rollbackPerformed: boolean;
      readonly confirmedTick: number;
      readonly confirmedHash: string;
      readonly predictedTick: number;
      readonly predictedHash: string;
      readonly replayedTicks: number;
      readonly replayedInputs: number;
    }
  | {
      readonly ok: false;
      readonly code: ApplyPatchErrorCode | SessionErrorCode;
      readonly needsCheckpoint: boolean;
      readonly message: string;
    };

function compareInputOrder(a: Input<ActionPayloadMap>, b: Input<ActionPayloadMap>): number {
  if (a.tick !== b.tick) return a.tick - b.tick;
  const actorCmp = compareCodePoint(a.actor, b.actor);
  if (actorCmp !== 0) return actorCmp;
  return a.seq - b.seq;
}

function inputKey(input: { actor: string; seq: number }): string {
  return `${input.actor}\0${input.seq}`;
}

export class SessionReconciler<
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
> {
  readonly session: SimulationSession<C, Events>;
  readonly maxPredictedHistory: number;

  private readonly _expectedSessionId?: string;
  private readonly _limits?: CanonicalLimits;
  private readonly _onConfirmedFacts?: (facts: readonly SessionFact[]) => void;

  private _confirmedCheckpoint: Checkpoint;
  private _confirmedTick: number;
  private _confirmedHash: string;

  private _predictedHashes: Map<number, string> = new Map();
  private _unackedInputs: Map<string, Input<C>> = new Map();
  private _pendingFactsByTick: Map<number, SessionFact[]> = new Map();
  private _factUnsub?: () => void;

  constructor(session: SimulationSession<C, Events>, options: SessionReconcilerOptions = {}) {
    this.session = session;
    this._expectedSessionId = options.expectedSessionId;
    this._limits = options.limits;
    this._onConfirmedFacts = options.onConfirmedFacts;
    this.maxPredictedHistory =
      Number.isInteger(options.maxPredictedHistory) && options.maxPredictedHistory! >= 1
        ? options.maxPredictedHistory!
        : 128;

    const initial = session.captureCheckpoint();
    this._confirmedCheckpoint = initial;
    this._confirmedTick = initial.state.tick;
    this._confirmedHash = initial.stateHash;
    this._recordPredictedHash(initial.state.tick, initial.stateHash);

    if (this._onConfirmedFacts) {
      this._factUnsub = session.subscribeFacts((facts) => {
        for (const fact of facts) {
          if (fact.tick <= this._confirmedTick) continue;
          let bucket = this._pendingFactsByTick.get(fact.tick);
          if (!bucket) {
            bucket = [];
            this._pendingFactsByTick.set(fact.tick, bucket);
          }
          bucket.push(fact);
        }
      });
    }
  }

  get confirmedTick(): number {
    return this._confirmedTick;
  }

  get confirmedHash(): string {
    return this._confirmedHash;
  }

  get predictedTick(): number {
    return this.session.tick;
  }

  get unackedInputCount(): number {
    return this._unackedInputs.size;
  }

  getConfirmedCheckpoint(): Checkpoint {
    return JSON.parse(JSON.stringify(this._confirmedCheckpoint)) as Checkpoint;
  }

  dispose(): void {
    this._factUnsub?.();
    this._factUnsub = undefined;
  }

  /**
   * 예측 입력을 제출하고 미확인 입력 목록에 중복 없이 기록한다.
   */
  predictInput(input: Input<C>): SessionResult {
    const res = this.session.submit(input);
    if (!res.ok) return res;
    const key = inputKey(input);
    if (!this._unackedInputs.has(key)) {
      this._unackedInputs.set(key, JSON.parse(JSON.stringify(input)) as Input<C>);
    }
    return res;
  }

  /**
   * 로컬 예측 틱을 진행하고 각 틱의 예측 해시를 기록한다.
   */
  stepPrediction(count = 1): SessionResult<SessionStepOutcome[]> {
    const res = this.session.step(count);
    if (!res.ok) return res;
    for (const outcome of res.value) {
      this._recordPredictedHash(outcome.tick, outcome.stateHash);
    }
    return res;
  }

  /**
   * 실시간 모드에서 프레임 델타만큼 예측을 진행하고 현재 틱 해시를 기록한다.
   */
  advancePrediction(frameDeltaMs: number): SessionAdvanceResult {
    const prevTick = this.session.tick;
    const res = this.session.advance(frameDeltaMs);
    if (!res.ok) return res;
    if (this.session.tick !== prevTick) {
      this._recordPredictedHash(this.session.tick, this.session.computeStateHash());
    }
    return res;
  }

  /**
   * 서버 패치를 확정 기준본에 검증·적용한 뒤 로컬 예측과 대조한다.
   * 예측 해시가 일치하면 롤백 없이 확정 기준만 전진시킨다(fast-path).
   */
  reconcileWithPatch(patch: SessionPatch): SessionReconcileResult {
    if (
      patch &&
      patch.tick === this._confirmedTick &&
      patch.hash === this._confirmedHash
    ) {
      return {
        ok: true,
        matched: true,
        rollbackPerformed: false,
        confirmedTick: this._confirmedTick,
        confirmedHash: this._confirmedHash,
        predictedTick: this.session.tick,
        predictedHash: this.session.computeStateHash(),
        replayedTicks: 0,
        replayedInputs: 0,
      };
    }

    const nextConfirmedRes = applyPatchToCheckpoint(this._confirmedCheckpoint, patch, {
      expectedSessionId: this._expectedSessionId,
      limits: this._limits,
      computeStateHash: this.session.isIncrementalHashing
        ? (manifestId, clock, state) => this.session._hashStateObject(manifestId, clock, state, this._limits)
        : undefined,
    });
    if (!nextConfirmedRes.ok) {
      return nextConfirmedRes;
    }

    return this._reconcileToCheckpoint(nextConfirmedRes.checkpoint);
  }

  /**
   * 서버 확정 체크포인트와 로컬 예측 상태를 대조하고, 불일치 시 롤백 후 미확인 입력을 재실행한다.
   */
  reconcileWithCheckpoint(checkpoint: Checkpoint): SessionReconcileResult {
    if (!checkpoint || typeof checkpoint !== 'object' || checkpoint.format !== 1 || checkpoint.hashSchema !== 1 ||
        !checkpoint.state || !Number.isSafeInteger(checkpoint.state.tick) || checkpoint.state.tick < 0 ||
        !checkpoint.clock || typeof checkpoint.stateHash !== 'string') {
      return {
        ok: false,
        code: 'invalid_checkpoint',
        needsCheckpoint: true,
        message: 'Checkpoint must be a valid object',
      };
    }
    if (checkpoint.manifestId !== this.session.manifestId) {
      return {
        ok: false,
        code: 'manifest_mismatch',
        needsCheckpoint: true,
        message: `Manifest mismatch: expected '${this.session.manifestId}', got '${String(checkpoint.manifestId)}'`,
      };
    }

    // A claimed matching hash does not validate the supplied state. Verify before
    // storing a new confirmed checkpoint, including the prediction fast path.
    try {
      const verified = this.session._hashStateObject(checkpoint.manifestId, checkpoint.clock, checkpoint.state, this._limits);
      if (!verified.ok || verified.value !== checkpoint.stateHash) {
        return { ok: false, code: 'hash_mismatch', needsCheckpoint: true, message: 'Checkpoint state hash mismatch' };
      }
    } catch {
      return { ok: false, code: 'invalid_checkpoint', needsCheckpoint: true, message: 'Malformed checkpoint state' };
    }

    // 이미 확정된 과거 틱 이하의 중복 체크포인트는 무시
    if (checkpoint.state.tick === this._confirmedTick && checkpoint.stateHash === this._confirmedHash) {
      return {
        ok: true,
        matched: true,
        rollbackPerformed: false,
        confirmedTick: this._confirmedTick,
        confirmedHash: this._confirmedHash,
        predictedTick: this.session.tick,
        predictedHash: this.session.computeStateHash(),
        replayedTicks: 0,
        replayedInputs: 0,
      };
    }

    if (checkpoint.state.tick < this._confirmedTick) {
      return {
        ok: false,
        code: 'out_of_order_patch',
        needsCheckpoint: false,
        message: `Checkpoint tick ${checkpoint.state.tick} precedes confirmed tick ${this._confirmedTick}`,
      };
    }

    return this._reconcileToCheckpoint(checkpoint);
  }

  private _reconcileToCheckpoint(targetCheckpoint: Checkpoint): SessionReconcileResult {
    const serverTick = targetCheckpoint.state.tick;
    const serverHash = targetCheckpoint.stateHash;
    const prevConfirmedTick = this._confirmedTick;

    // Fast-path: 예측 해시와 확정 해시가 정확히 일치하면 라이브 롤백 생략
    if (serverTick <= this.session.tick && this._predictedHashes.get(serverTick) === serverHash) {
      this._confirmedCheckpoint = JSON.parse(JSON.stringify(targetCheckpoint)) as Checkpoint;
      this._confirmedTick = serverTick;
      this._confirmedHash = serverHash;
      this._pruneAckedInputs(serverTick);
      this._emitConfirmedFacts(prevConfirmedTick + 1, serverTick);
      return {
        ok: true,
        matched: true,
        rollbackPerformed: false,
        confirmedTick: this._confirmedTick,
        confirmedHash: this._confirmedHash,
        predictedTick: this.session.tick,
        predictedHash: this.session.computeStateHash(),
        replayedTicks: 0,
        replayedInputs: 0,
      };
    }

    // Rollback + Replay
    const targetPredictedTick = Math.max(this.session.tick, serverTick);
    const restored = this.session.restoreCheckpoint(targetCheckpoint, { restoreHostResume: false });
    if (!restored.ok) {
      return {
        ok: false,
        code: restored.code,
        needsCheckpoint: true,
        message: restored.message,
      };
    }

    this._confirmedCheckpoint = JSON.parse(JSON.stringify(targetCheckpoint)) as Checkpoint;
    this._confirmedTick = serverTick;
    this._confirmedHash = serverHash;

    // 롤백 이전의 예측 해시 및 미확정 Fact 정리
    for (const t of Array.from(this._predictedHashes.keys())) {
      if (t >= serverTick) this._predictedHashes.delete(t);
    }
    this._recordPredictedHash(serverTick, serverHash);

    for (const t of Array.from(this._pendingFactsByTick.keys())) {
      if (t > serverTick) this._pendingFactsByTick.delete(t);
    }

    // 확정 틱 이하의 미확인 입력 제거 후 나머지 정규 정렬 재제출
    this._pruneAckedInputs(serverTick);
    const remaining = Array.from(this._unackedInputs.values()).sort(compareInputOrder);
    let replayedInputs = 0;
    for (const inp of remaining) {
      const submitted = this.session.submit(inp);
      if (submitted.ok && inp.tick <= targetPredictedTick) {
        replayedInputs++;
      }
    }

    const replayedTicks = Math.max(0, targetPredictedTick - serverTick);
    for (let t = serverTick + 1; t <= targetPredictedTick; t++) {
      const stepped = this.session.step(1);
      if (!stepped.ok) {
        return {
          ok: false,
          code: stepped.code,
          needsCheckpoint: true,
          message: `Replay failed at tick ${t}: ${stepped.message}`,
        };
      }
      this._recordPredictedHash(stepped.value[0].tick, stepped.value[0].stateHash);
    }

    this._emitConfirmedFacts(prevConfirmedTick + 1, serverTick);

    return {
      ok: true,
      matched: false,
      rollbackPerformed: true,
      confirmedTick: this._confirmedTick,
      confirmedHash: this._confirmedHash,
      predictedTick: this.session.tick,
      predictedHash: this.session.computeStateHash(),
      replayedTicks,
      replayedInputs,
    };
  }

  private _pruneAckedInputs(confirmedTick: number): void {
    for (const [k, inp] of Array.from(this._unackedInputs.entries())) {
      if (inp.tick <= confirmedTick) {
        this._unackedInputs.delete(k);
      }
    }
  }

  private _emitConfirmedFacts(fromTick: number, toTick: number): void {
    if (!this._onConfirmedFacts || toTick < fromTick) return;
    const collected: SessionFact[] = [];
    for (let t = fromTick; t <= toTick; t++) {
      const bucket = this._pendingFactsByTick.get(t);
      if (bucket) {
        bucket.sort((a, b) => a.seq - b.seq);
        collected.push(...bucket);
        this._pendingFactsByTick.delete(t);
      }
    }
    if (collected.length > 0) {
      try {
        this._onConfirmedFacts(Object.freeze(collected));
      } catch {
        // 옵저버 예외 격리
      }
    }
  }

  private _recordPredictedHash(tick: number, hash: string): void {
    if (this._predictedHashes.has(tick)) {
      this._predictedHashes.delete(tick);
    }
    this._predictedHashes.set(tick, hash);
    while (this._predictedHashes.size > this.maxPredictedHistory) {
      const oldest = this._predictedHashes.keys().next().value;
      if (oldest === undefined) break;
      this._predictedHashes.delete(oldest);
    }
  }
}
