/**
 * @module serialization/SessionPatch
 * P1 / ADR 03 — 세션별 변경 추적, 소비자 커서 관리, 최소 패치 생성·병합 및 원자적 패치 적용기.
 * 난수·타이머·시스템 코덱 상태만 변경된 델타도 `tail`을 통해 수렴시키며,
 * 보존 창 만료 또는 패치가 전체 체크포인트보다 큰 경우 전체 체크포인트 동기화로 자동 전환한다.
 */

import {
  Json,
  CanonicalLimits,
  canonicalizeJson,
  canonicalStringify,
  canonicalHash,
  compareCodePoint,
  utf8ByteLength,
} from './CanonicalCodec';
import type {
  Checkpoint,
  SessionState,
  SimulationSession,
} from '../simulation/SimulationSession';
import type { SerializedWorld, SerializedEntity, SerializedComponent } from './WorldSerializer';

export type PatchOpType =
  | 'spawn'
  | 'remove'
  | 'put'
  | 'drop'
  | 'tags'
  | 'boardSet'
  | 'boardDelete';

export interface PatchOp {
  readonly op: PatchOpType;
  readonly key: string;
  readonly value?: Json;
}

export type PatchTail = Omit<SessionState, 'world'> & {
  nextEntityId: number;
};

export interface SessionPatch {
  readonly session: string;
  readonly manifestId: string;
  readonly hashSchema: 1;
  readonly baseTick: number;
  readonly baseHash: string;
  readonly tick: number;
  readonly hash: string;
  readonly ops: readonly PatchOp[];
  readonly tail: PatchTail;
}

export type SyncPayload =
  | { readonly kind: 'up_to_date'; readonly tick: number; readonly hash: string }
  | { readonly kind: 'patch'; readonly patch: SessionPatch }
  | {
      readonly kind: 'checkpoint';
      readonly checkpoint: Checkpoint;
      readonly reason: 'unknown_consumer' | 'cursor_expired' | 'base_hash_mismatch' | 'patch_larger_than_checkpoint';
    };

export type ApplyPatchErrorCode =
  | 'invalid_patch'
  | 'session_mismatch'
  | 'manifest_mismatch'
  | 'out_of_order_patch'
  | 'base_mismatch'
  | 'missing_target'
  | 'duplicate_spawn'
  | 'hash_mismatch'
  | 'restore_failed';

export type ApplyPatchResult =
  | { readonly ok: true; readonly status: 'applied' | 'already_at_target'; readonly tick: number; readonly hash: string }
  | { readonly ok: false; readonly code: ApplyPatchErrorCode; readonly needsCheckpoint: boolean; readonly message: string };

interface HistoryEntry {
  tick: number;
  hash: string;
  state: SessionState;
  checkpoint: Checkpoint;
  byteSize: number;
  entityMap: Map<number, SerializedEntity>;
  entitySignatures: Map<number, string>;
}

interface ConsumerCursor {
  tick: number;
  hash: string;
}

export interface SessionPatchLogOptions {
  /** 세션 식별자 (기본값: 'default') */
  sessionId?: string;
  /** 보존할 최대 틱 스냅샷 수 (기본값: 64) */
  maxHistoryTicks?: number;
  /** 보존할 최대 이력 바이트 크기 (기본값: 4MB) */
  maxHistoryBytes?: number;
  /** 정규 코덱 제한 */
  limits?: CanonicalLimits;
}

/**
 * 두 정규 SessionState 간의 최소 PatchOp 목록을 계산한다.
 * 반복 쓰기는 최종 상태로 합쳐지고, 원상복귀된 변경은 생략된다.
 * 사전 계산된 엔티티 맵·시그니처가 주어지면 미변경 엔티티 비교를 O(1)로 건너뛴다.
 */
export function computePatchOps(
  baseState: SessionState,
  targetState: SessionState,
  baseCache?: { entityMap: Map<number, SerializedEntity>; entitySignatures: Map<number, string> },
  targetCache?: { entityMap: Map<number, SerializedEntity>; entitySignatures: Map<number, string> },
): PatchOp[] {
  const baseWorld = baseState.world as unknown as SerializedWorld;
  const targetWorld = targetState.world as unknown as SerializedWorld;

  const baseEntities = baseCache?.entityMap ?? new Map<number, SerializedEntity>();
  if (!baseCache) {
    for (const e of baseWorld.entities ?? []) {
      baseEntities.set(e.id, e);
    }
  }
  const targetEntities = targetCache?.entityMap ?? new Map<number, SerializedEntity>();
  if (!targetCache) {
    for (const e of targetWorld.entities ?? []) {
      targetEntities.set(e.id, e);
    }
  }

  const baseSigs = baseCache?.entitySignatures;
  const targetSigs = targetCache?.entitySignatures;

  const ops: PatchOp[] = [];

  // 1. 삭제된 엔티티 (ID 오름차순)
  const removedIds: number[] = [];
  for (const id of baseEntities.keys()) {
    if (!targetEntities.has(id)) removedIds.push(id);
  }
  if (removedIds.length > 1) removedIds.sort((a, b) => a - b);
  for (const id of removedIds) {
    ops.push({ op: 'remove', key: String(id) });
  }

  // 2. 신규 엔티티 및 기존 엔티티 변경 (ID 오름차순)
  const targetIds = Array.from(targetEntities.keys());
  if (targetIds.length > 1) targetIds.sort((a, b) => a - b);
  for (const id of targetIds) {
    const nextEnt = targetEntities.get(id)!;
    const prevEnt = baseEntities.get(id);

    if (!prevEnt) {
      ops.push({
        op: 'spawn',
        key: String(id),
        value: JSON.parse(JSON.stringify(nextEnt)) as Json,
      });
      continue;
    }

    // 사전 계산된 엔티티 참조 또는 시그니처가 같으면 태그/컴포넌트 비교를 완전히 건너뛴다.
    if (prevEnt === nextEnt) {
      continue;
    }
    if (baseSigs && targetSigs && baseSigs.get(id) === targetSigs.get(id)) {
      continue;
    }

    // 태그 변경 확인 (정렬 배열 비교)
    const prevTags = [...prevEnt.tags].sort(compareCodePoint);
    const nextTags = [...nextEnt.tags].sort(compareCodePoint);
    if (prevTags.length !== nextTags.length || prevTags.some((t, idx) => t !== nextTags[idx])) {
      ops.push({
        op: 'tags',
        key: String(id),
        value: nextTags,
      });
    }

    // 컴포넌트 차분
    const prevComps = new Map<string, SerializedComponent>();
    for (const c of prevEnt.components) prevComps.set(c.type, c);
    const nextComps = new Map<string, SerializedComponent>();
    for (const c of nextEnt.components) nextComps.set(c.type, c);

    // 삭제된 컴포넌트
    const droppedTypes: string[] = [];
    for (const t of prevComps.keys()) {
      if (!nextComps.has(t)) droppedTypes.push(t);
    }
    if (droppedTypes.length > 1) droppedTypes.sort(compareCodePoint);
    for (const compType of droppedTypes) {
      ops.push({ op: 'drop', key: `${id}:${compType}` });
    }

    // 추가/변경된 컴포넌트
    const nextTypes = Array.from(nextComps.keys());
    if (nextTypes.length > 1) nextTypes.sort(compareCodePoint);
    for (const compType of nextTypes) {
      const nextComp = nextComps.get(compType)!;
      const prevComp = prevComps.get(compType);
      if (!prevComp || JSON.stringify(prevComp.data) !== JSON.stringify(nextComp.data)) {
        ops.push({
          op: 'put',
          key: `${id}:${compType}`,
          value: JSON.parse(JSON.stringify(nextComp.data)) as Json,
        });
      }
    }
  }

  // 3. 블랙보드 차분
  const prevBoard = (baseWorld.blackboard ?? {}) as Record<string, Json>;
  const nextBoard = (targetWorld.blackboard ?? {}) as Record<string, Json>;

  const deletedBoardKeys = Object.keys(prevBoard)
    .filter((k) => !Object.prototype.hasOwnProperty.call(nextBoard, k))
    .sort(compareCodePoint);
  for (const k of deletedBoardKeys) {
    ops.push({ op: 'boardDelete', key: k });
  }

  const nextBoardKeys = Object.keys(nextBoard).sort(compareCodePoint);
  for (const k of nextBoardKeys) {
    if (!Object.prototype.hasOwnProperty.call(prevBoard, k) || JSON.stringify(prevBoard[k]) !== JSON.stringify(nextBoard[k])) {
      ops.push({
        op: 'boardSet',
        key: k,
        value: JSON.parse(JSON.stringify(nextBoard[k])) as Json,
      });
    }
  }

  return ops;
}

/**
 * 세션의 틱별 변경 이력과 소비자별 확인 커서를 관리하는 패치 로그.
 */
export class SessionPatchLog {
  readonly sessionId: string;
  readonly maxHistoryTicks: number;
  readonly maxHistoryBytes: number;

  private readonly _limits?: CanonicalLimits;
  private _history: Map<number, HistoryEntry> = new Map();
  private _totalBytes = 0;
  private _latestTick = -1;
  private _consumers: Map<string, ConsumerCursor> = new Map();

  constructor(options: SessionPatchLogOptions = {}) {
    this.sessionId = options.sessionId ?? 'default';
    this.maxHistoryTicks =
      Number.isInteger(options.maxHistoryTicks) && options.maxHistoryTicks! >= 1
        ? options.maxHistoryTicks!
        : 64;
    this.maxHistoryBytes =
      Number.isInteger(options.maxHistoryBytes) && options.maxHistoryBytes! >= 1024
        ? options.maxHistoryBytes!
        : 4 * 1024 * 1024;
    this._limits = options.limits;
  }

  get historySize(): number {
    return this._history.size;
  }

  get totalBytes(): number {
    return this._totalBytes;
  }

  get latestTick(): number {
    return this._latestTick;
  }

  /**
   * 세션의 현재 확정 체크포인트를 이력에 기록하고 보존 상한(틱·바이트)을 적용한다.
   */
  record(session: SimulationSession<any, any>): Checkpoint {
    if (typeof (session as any)._captureIncrementalPatchEntry === 'function') {
      const inc = (session as any)._captureIncrementalPatchEntry() as
        | {
            tick: number;
            stateHash: string;
            checkpoint: Checkpoint;
            byteSize: number;
            entityMap: Map<number, SerializedEntity>;
            entitySignatures: Map<number, string>;
          }
        | undefined;
      if (inc) {
        for (const t of Array.from(this._history.keys())) {
          if (t >= inc.tick) {
            const old = this._history.get(t)!;
            this._totalBytes -= old.byteSize;
            this._history.delete(t);
          }
        }
        this._history.set(inc.tick, {
          tick: inc.tick,
          hash: inc.stateHash,
          state: inc.checkpoint.state,
          checkpoint: inc.checkpoint,
          byteSize: inc.byteSize,
          entityMap: inc.entityMap,
          entitySignatures: inc.entitySignatures,
        });
        this._totalBytes += inc.byteSize;
        this._latestTick = inc.tick;
        this._enforceRetention();
        return inc.checkpoint;
      }
    }

    let checkpoint: Checkpoint;
    let byteSize: number;

    if (typeof (session as any)._captureCheckpointWithMeta === 'function' && !this._limits) {
      const meta = (session as any)._captureCheckpointWithMeta() as {
        checkpoint: Checkpoint;
        byteSize: number;
      };
      checkpoint = meta.checkpoint;
      byteSize = meta.byteSize;
    } else {
      checkpoint = session.captureCheckpoint();
      const serialized = canonicalStringify(checkpoint, this._limits);
      if (!serialized.ok) throw new Error(serialized.message);
      byteSize = utf8ByteLength(serialized.value);
    }

    // 롤백 등으로 이전 틱으로 되돌아간 경우 이후 이력 정리
    for (const t of Array.from(this._history.keys())) {
      if (t >= checkpoint.state.tick) {
        const old = this._history.get(t)!;
        this._totalBytes -= old.byteSize;
        this._history.delete(t);
      }
    }

    const worldData = checkpoint.state.world as unknown as SerializedWorld;
    const entityMap = new Map<number, SerializedEntity>();
    const entitySignatures = new Map<number, string>();
    for (const ent of worldData.entities ?? []) {
      entityMap.set(ent.id, ent);
      entitySignatures.set(ent.id, JSON.stringify(ent));
    }

    this._history.set(checkpoint.state.tick, {
      tick: checkpoint.state.tick,
      hash: checkpoint.stateHash,
      state: checkpoint.state,
      checkpoint,
      byteSize,
      entityMap,
      entitySignatures,
    });
    this._totalBytes += byteSize;
    this._latestTick = checkpoint.state.tick;

    this._enforceRetention();
    return JSON.parse(JSON.stringify(checkpoint)) as Checkpoint;
  }

  /**
   * 소비자가 특정 (tick, hash) 상태를 확인·수렴했음을 기록한다.
   */
  ackConsumer(consumerId: string, tick: number, hash: string): void {
    this._consumers.set(consumerId, { tick, hash });
  }

  getConsumerCursor(consumerId: string): ConsumerCursor | undefined {
    const cur = this._consumers.get(consumerId);
    return cur ? { ...cur } : undefined;
  }

  removeConsumer(consumerId: string): boolean {
    return this._consumers.delete(consumerId);
  }

  clear(): void {
    this._history.clear();
    this._consumers.clear();
    this._totalBytes = 0;
    this._latestTick = -1;
  }

  /**
   * 두 보존된 틱 사이의 병합 패치를 생성한다.
   */
  createPatch(baseTick: number, targetTick: number): SessionPatch | undefined {
    const base = this._history.get(baseTick);
    const target = this._history.get(targetTick);
    if (!base || !target || targetTick <= baseTick) return undefined;

    const ops = computePatchOps(base.state, target.state, base, target);
    const targetWorld = target.state.world as unknown as SerializedWorld;

    const tail: PatchTail = {
      tick: target.state.tick,
      nextTaskId: target.state.nextTaskId,
      nextInternalSeq: target.state.nextInternalSeq,
      disabledSystems: [...target.state.disabledSystems],
      tasks: JSON.parse(JSON.stringify(target.state.tasks)),
      rng: JSON.parse(JSON.stringify(target.state.rng)),
      systems: JSON.parse(JSON.stringify(target.state.systems)),
      internalInputs: JSON.parse(JSON.stringify(target.state.internalInputs)),
      nextEntityId: targetWorld.nextEntityId ?? 0,
    };

    return {
      session: this.sessionId,
      manifestId: target.checkpoint.manifestId,
      hashSchema: 1,
      baseTick: base.tick,
      baseHash: base.hash,
      tick: target.tick,
      hash: target.hash,
      ops,
      tail,
    };
  }

  /**
   * 소비자의 현재 커서를 기준으로 패치 또는 전체 체크포인트 동기화 페이로드를 반환한다.
   * - 최신 상태면 `up_to_date`
   * - 미등록 소비자·커서 만료·기준 해시 불일치·패치가 전체 체크포인트보다 큰 경우 `checkpoint` 자동 전환
   */
  pullSync(consumerId: string): SyncPayload | undefined {
    if (this._latestTick < 0) return undefined;
    const latest = this._history.get(this._latestTick);
    if (!latest) return undefined;

    const cursor = this._consumers.get(consumerId);
    if (!cursor) {
      return {
        kind: 'checkpoint',
        checkpoint: JSON.parse(JSON.stringify(latest.checkpoint)) as Checkpoint,
        reason: 'unknown_consumer',
      };
    }

    if (cursor.tick === latest.tick && cursor.hash === latest.hash) {
      return {
        kind: 'up_to_date',
        tick: latest.tick,
        hash: latest.hash,
      };
    }

    const base = this._history.get(cursor.tick);
    if (!base) {
      return {
        kind: 'checkpoint',
        checkpoint: JSON.parse(JSON.stringify(latest.checkpoint)) as Checkpoint,
        reason: 'cursor_expired',
      };
    }

    if (base.hash !== cursor.hash) {
      return {
        kind: 'checkpoint',
        checkpoint: JSON.parse(JSON.stringify(latest.checkpoint)) as Checkpoint,
        reason: 'base_hash_mismatch',
      };
    }

    const patch = this.createPatch(base.tick, latest.tick);
    if (!patch) {
      return {
        kind: 'checkpoint',
        checkpoint: JSON.parse(JSON.stringify(latest.checkpoint)) as Checkpoint,
        reason: 'cursor_expired',
      };
    }

    // 패치 직렬화 크기가 전체 체크포인트 이상이면 전체 체크포인트로 전환
    const patchStr = canonicalStringify(patch, this._limits);
    if (!patchStr.ok || utf8ByteLength(patchStr.value) >= latest.byteSize) {
      return {
        kind: 'checkpoint',
        checkpoint: JSON.parse(JSON.stringify(latest.checkpoint)) as Checkpoint,
        reason: 'patch_larger_than_checkpoint',
      };
    }

    return { kind: 'patch', patch };
  }

  private _enforceRetention(): void {
    const ticks = Array.from(this._history.keys()).sort((a, b) => a - b);
    // 최신 1개는 항상 보존
    while (
      ticks.length > 1 &&
      (this._history.size > this.maxHistoryTicks || this._totalBytes > this.maxHistoryBytes)
    ) {
      const oldest = ticks.shift()!;
      const entry = this._history.get(oldest);
      if (entry) {
        this._totalBytes -= entry.byteSize;
        this._history.delete(oldest);
      }
    }
  }
}

/**
 * 수신한 SessionPatch를 세션에 검증·임시 적용·해시 대조 후 원자적으로 반영한다.
 * - 이미 목표 상태면 중복 무시(`already_at_target`)
 * - 기준 불일치·대상 누락·해시 불일치 시 기존 상태를 보존하고 `needsCheckpoint: true`를 반환한다.
 */
export function applySessionPatch(
  session: SimulationSession<any, any>,
  patch: SessionPatch,
  options?: { expectedSessionId?: string; limits?: CanonicalLimits },
): ApplyPatchResult {
  try {
    const encoded = canonicalStringify(patch, options?.limits);
    if (!encoded.ok) return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: encoded.message };
    return applyValidatedPatch(session, JSON.parse(encoded.value), options);
  } catch (error) {
    return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: String(error) };
  }
}

function applyValidatedPatch(
  session: SimulationSession<any, any>,
  patch: SessionPatch,
  options?: { expectedSessionId?: string; limits?: CanonicalLimits },
): ApplyPatchResult {
  if (!patch || typeof patch !== 'object' || typeof patch.session !== 'string') {
    return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: 'Patch must be an object' };
  }

  if (options?.expectedSessionId !== undefined && patch.session !== options.expectedSessionId) {
    return {
      ok: false,
      code: 'session_mismatch',
      needsCheckpoint: true,
      message: `Session ID mismatch: expected '${options.expectedSessionId}', got '${String(patch.session)}'`,
    };
  }

  if (patch.manifestId !== session.manifestId) {
    return {
      ok: false,
      code: 'manifest_mismatch',
      needsCheckpoint: true,
      message: `Manifest mismatch: expected '${session.manifestId}', got '${String(patch.manifestId)}'`,
    };
  }

  if (patch.hashSchema !== 1) {
    return {
      ok: false,
      code: 'invalid_patch',
      needsCheckpoint: true,
      message: `Unsupported patch hashSchema '${String(patch.hashSchema)}'`,
    };
  }

  // O(K) 외과적 패치 적용 지원 세션이면 전용 경로 사용 (중복 체크포인트 직렬화 제거)
  if (typeof (session as any)._applyVerifiedPatch === 'function') {
    return (session as any)._applyVerifiedPatch(patch, options);
  }

  const currentCp = session.captureCheckpoint();
  const applied = applyPatchToCheckpoint(currentCp, patch, options);
  if (!applied.ok) return applied;

  const currentTick = currentCp.state.tick;
  const currentHash = currentCp.stateHash;
  if (currentTick === patch.tick && currentHash === patch.hash) {
    return {
      ok: true,
      status: 'already_at_target',
      tick: currentTick,
      hash: currentHash,
    };
  }

  const restored = session.restoreCheckpoint(applied.checkpoint, { restoreHostResume: false });
  if (!restored.ok) {
    return {
      ok: false,
      code: 'restore_failed',
      needsCheckpoint: true,
      message: restored.message,
    };
  }

  return {
    ok: true,
    status: 'applied',
    tick: patch.tick,
    hash: applied.checkpoint.stateHash,
  };
}

/**
 * 기준 체크포인트에 SessionPatch를 순수 적용·검증해 차기 체크포인트를 반환한다.
 * 라이브 세션을 건드리지 않으므로 SessionReconciler의 확정 상태 전진에 사용된다.
 */
export function applyPatchToCheckpoint(
  base: Checkpoint,
  patch: SessionPatch,
  options?: {
    expectedSessionId?: string;
    limits?: CanonicalLimits;
    computeStateHash?: (manifestId: string, clock: Checkpoint['clock'], state: SessionState) => { ok: true; value: string } | { ok: false; message: string };
  },
):
  | { readonly ok: true; readonly checkpoint: Checkpoint }
  | { readonly ok: false; readonly code: ApplyPatchErrorCode; readonly needsCheckpoint: boolean; readonly message: string } {
  if (!patch || typeof patch !== 'object' || typeof patch.session !== 'string') {
    return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: 'Patch must be an object' };
  }
  if (options?.expectedSessionId !== undefined && patch.session !== options.expectedSessionId) {
    return {
      ok: false,
      code: 'session_mismatch',
      needsCheckpoint: true,
      message: `Session ID mismatch: expected '${options.expectedSessionId}', got '${String(patch.session)}'`,
    };
  }
  if (patch.manifestId !== base.manifestId) {
    return {
      ok: false,
      code: 'manifest_mismatch',
      needsCheckpoint: true,
      message: `Manifest mismatch: expected '${base.manifestId}', got '${String(patch.manifestId)}'`,
    };
  }
  if (patch.hashSchema !== 1) {
    return {
      ok: false,
      code: 'invalid_patch',
      needsCheckpoint: true,
      message: `Unsupported patch hashSchema '${String(patch.hashSchema)}'`,
    };
  }

  const currentCp = base;
  const currentTick = currentCp.state.tick;
  const currentHash = currentCp.stateHash;

  if (currentTick === patch.tick && currentHash === patch.hash) {
    return { ok: true, checkpoint: JSON.parse(JSON.stringify(currentCp)) as Checkpoint };
  }

  if (!Number.isSafeInteger(patch.tick) || patch.tick <= currentTick) {
    return {
      ok: false,
      code: 'out_of_order_patch',
      needsCheckpoint: false,
      message: `Patch tick ${patch.tick} is not greater than current tick ${currentTick}`,
    };
  }

  if (patch.baseTick !== currentTick || patch.baseHash !== currentHash) {
    return {
      ok: false,
      code: 'base_mismatch',
      needsCheckpoint: true,
      message: `Base mismatch: session is at (tick=${currentTick}, hash=${currentHash.slice(0, 8)}), patch expects (tick=${patch.baseTick}, hash=${String(patch.baseHash).slice(0, 8)})`,
    };
  }

  if (!Array.isArray(patch.ops) || !patch.tail || patch.tail.tick !== patch.tick ||
      !Number.isSafeInteger(patch.tail.nextEntityId) || patch.tail.nextEntityId < (stagedWorldNextId(currentCp.state.world) ?? 0) ||
      !Array.isArray(patch.tail.tasks) || !Array.isArray(patch.tail.internalInputs) ||
      !patch.tail.rng || !patch.tail.systems) {
    return {
      ok: false,
      code: 'invalid_patch',
      needsCheckpoint: true,
      message: 'Patch ops or tail is missing',
    };
  }

  // 임시 월드 스냅샷 복제 후 순차 적용: remove -> spawn -> put/drop/tags -> boardSet/boardDelete
  const stagedWorld = JSON.parse(JSON.stringify(currentCp.state.world)) as SerializedWorld;
  const entityMap = new Map<number, SerializedEntity>();
  for (const e of stagedWorld.entities ?? []) {
    entityMap.set(e.id, e);
  }
  const board: Record<string, Json> = { ...((stagedWorld.blackboard ?? {}) as Record<string, Json>) };

  for (const op of patch.ops) {
    if (!op || typeof op !== 'object' || typeof op.key !== 'string') {
      return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: 'Invalid patch op entry' };
    }

    if (op.op === 'boardSet' || op.op === 'boardDelete') {
      if (['__proto__', 'constructor', 'prototype'].includes(op.key)) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: 'Reserved board key' };
      }
    } else {
      const key = op.op === 'put' || op.op === 'drop' ? op.key.split(':', 1)[0] : op.key;
      if (!Number.isSafeInteger(Number(key)) || Number(key) < 0 || String(Number(key)) !== key) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: 'Invalid entity key' };
      }
    }
    if (op.op === 'remove') {
      const id = Number(op.key);
      if (!entityMap.has(id)) {
        return {
          ok: false,
          code: 'missing_target',
          needsCheckpoint: true,
          message: `Cannot remove missing entity ${op.key}`,
        };
      }
      entityMap.delete(id);
    } else if (op.op === 'spawn') {
      const id = Number(op.key);
      if (entityMap.has(id)) {
        return {
          ok: false,
          code: 'duplicate_spawn',
          needsCheckpoint: true,
          message: `Cannot spawn already-existing entity ${op.key}`,
        };
      }
      const ent = op.value as unknown as SerializedEntity;
      if (!ent || typeof ent !== 'object' || ent.id !== id || !Array.isArray(ent.tags) || ent.tags.some(t => typeof t !== 'string') ||
          !Array.isArray(ent.components) || ent.components.some(c => !c || typeof c.type !== 'string' || !c.type || !c.data || typeof c.data !== 'object' || Array.isArray(c.data))) {
        return {
          ok: false,
          code: 'invalid_patch',
          needsCheckpoint: true,
          message: `Invalid spawn payload for entity ${op.key}`,
        };
      }
      entityMap.set(id, JSON.parse(JSON.stringify(ent)));
    } else if (op.op === 'tags') {
      const id = Number(op.key);
      const ent = entityMap.get(id);
      if (!ent) {
        return {
          ok: false,
          code: 'missing_target',
          needsCheckpoint: true,
          message: `Cannot update tags on missing entity ${op.key}`,
        };
      }
      if (!Array.isArray(op.value) || !op.value.every((t: unknown) => typeof t === 'string')) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: `Invalid tags payload for entity ${op.key}` };
      }
      ent.tags = [...(op.value as string[])].sort(compareCodePoint);
    } else if (op.op === 'put') {
      const sep = op.key.indexOf(':');
      if (sep <= 0) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: `Invalid put key '${op.key}'` };
      }
      const id = Number(op.key.slice(0, sep));
      const compType = op.key.slice(sep + 1);
      const ent = entityMap.get(id);
      if (!ent) {
        return {
          ok: false,
          code: 'missing_target',
          needsCheckpoint: true,
          message: `Cannot put component '${compType}' on missing entity ${id}`,
        };
      }
      if (!compType || !op.value || typeof op.value !== 'object' || Array.isArray(op.value)) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: 'Invalid component payload' };
      }
      const compData = JSON.parse(JSON.stringify(op.value)) as Record<string, unknown>;
      const existingIdx = ent.components.findIndex((c) => c.type === compType);
      if (existingIdx >= 0) {
        ent.components[existingIdx] = { type: compType, data: compData };
      } else {
        ent.components.push({ type: compType, data: compData });
        ent.components.sort((a, b) => compareCodePoint(a.type, b.type));
      }
    } else if (op.op === 'drop') {
      const sep = op.key.indexOf(':');
      if (sep <= 0) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: `Invalid drop key '${op.key}'` };
      }
      const id = Number(op.key.slice(0, sep));
      const compType = op.key.slice(sep + 1);
      const ent = entityMap.get(id);
      if (!ent) {
        return {
          ok: false,
          code: 'missing_target',
          needsCheckpoint: true,
          message: `Cannot drop component '${compType}' on missing entity ${id}`,
        };
      }
      const existingIdx = ent.components.findIndex((c) => c.type === compType);
      if (existingIdx < 0) {
        return {
          ok: false,
          code: 'missing_target',
          needsCheckpoint: true,
          message: `Component '${compType}' not found on entity ${id}`,
        };
      }
      ent.components.splice(existingIdx, 1);
    } else if (op.op === 'boardSet') {
      if (op.value === undefined) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: `Missing value for boardSet '${op.key}'` };
      }
      board[op.key] = JSON.parse(JSON.stringify(op.value)) as Json;
    } else if (op.op === 'boardDelete') {
      delete board[op.key];
    } else {
      return {
        ok: false,
        code: 'invalid_patch',
        needsCheckpoint: true,
        message: `Unknown patch op '${String((op as any).op)}'`,
      };
    }
  }

  const nextWorld: SerializedWorld = {
    ...stagedWorld,
    timestamp: 0,
    nextEntityId: patch.tail.nextEntityId,
    blackboard: board,
    entities: Array.from(entityMap.values())
      .sort((a, b) => a.id - b.id)
      .map((e) => ({
        id: e.id,
        tags: [...e.tags].sort(compareCodePoint),
        components: [...e.components].sort((a, b) => compareCodePoint(a.type, b.type)),
      })),
  };

  const canonWorld = canonicalizeJson(nextWorld, options?.limits);
  if (!canonWorld.ok) {
    return {
      ok: false,
      code: 'invalid_patch',
      needsCheckpoint: true,
      message: canonWorld.message,
    };
  }

  const nextState: SessionState = {
    tick: patch.tail.tick,
    world: canonWorld.value,
    nextTaskId: patch.tail.nextTaskId,
    nextInternalSeq: patch.tail.nextInternalSeq,
    disabledSystems: patch.tail.disabledSystems,
    tasks: JSON.parse(JSON.stringify(patch.tail.tasks)),
    rng: JSON.parse(JSON.stringify(patch.tail.rng)),
    systems: JSON.parse(JSON.stringify(patch.tail.systems)),
    internalInputs: JSON.parse(JSON.stringify(patch.tail.internalInputs)),
  };

  const hashRes = options?.computeStateHash
    ? options.computeStateHash(currentCp.manifestId, currentCp.clock, nextState)
    : canonicalHash(
        {
          hashSchema: 1,
          manifestId: currentCp.manifestId,
          clock: currentCp.clock,
          state: nextState,
        },
        options?.limits,
      );
  if (!hashRes.ok) {
    return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: hashRes.message };
  }

  if (hashRes.value !== patch.hash) {
    return {
      ok: false,
      code: 'hash_mismatch',
      needsCheckpoint: true,
      message: `Resulting state hash '${hashRes.value}' does not match patch hash '${patch.hash}'`,
    };
  }

  const syntheticCheckpoint: Checkpoint = {
    format: 1,
    hashSchema: 1,
    manifestId: currentCp.manifestId,
    clock: currentCp.clock,
    state: nextState,
    stateHash: hashRes.value,
    ingress: {
      receiptWindow: currentCp.ingress.receiptWindow,
      future: currentCp.ingress.future.filter(input => input.tick > patch.tick),
    },
    hostResume: currentCp.hostResume,
  };

  return { ok: true, checkpoint: syntheticCheckpoint };
}

function stagedWorldNextId(world: Json): number | undefined {
  const rec = world as unknown as SerializedWorld;
  return rec && typeof rec.nextEntityId === 'number' ? rec.nextEntityId : undefined;
}
