/**
 * @module simulation/SimulationSession
 * P0 실행 계약(시계·단계·의존 그래프·입력 마감·직렬화 작업·이름별 난수·완전 체크포인트·격리 복원)을
 * 제공하는 선택형 결정론 시뮬레이션 세션 런타임.
 * 기존 World / GameWorldManager API와 독립적으로 공존하며 0-Dependency 순수 TS로 동작한다.
 */

import { World, type ComponentSerializerLookup } from '../core/World';
import { Component, type ComponentType } from '../core/Component';
import { Entity } from '../core/Entity';
import { EventBus, EventMap } from '../core/EventBus';
import { System } from '../core/System';
import { SeededRandom } from '../math/SeededRandom';
import { CoreEvents } from '../events';
import type { SerializedWorld, SerializedEntity, SerializeOptions, DeserializeOptions } from '../serialization/WorldSerializer';

/**
 * SimulationSession이 WorldSerializer/ComponentRegistry에 직접 정적 의존하지 않도록 분리한 최소 직렬화기 인터페이스.
 */
export interface SessionWorldSerializer {
  readonly registry?: ComponentSerializerLookup;
  serialize(world: World<any>, options?: SerializeOptions): SerializedWorld;
  deserialize(data: SerializedWorld | string, targetWorld: World<any>, options?: DeserializeOptions): Entity[];
}

const fallbackWorldSerializer: SessionWorldSerializer = {
  serialize(world: World<any>): SerializedWorld {
    const entities = world.entities
      .filter((e) => !world.isPendingRemoval(e.id))
      .map((e) => ({
        id: e.id,
        tags: Array.from(e.tags),
        components: [],
      }));
    return JSON.parse(
      JSON.stringify({
        version: '1.0',
        timestamp: 0,
        entities,
        nextEntityId: world.nextEntityId,
        blackboard: world.blackboard ? world.blackboard.toJSON() : undefined,
      }),
    );
  },
  deserialize(data: SerializedWorld | string, targetWorld: World<any>, options?: DeserializeOptions): Entity[] {
    const parsed: SerializedWorld = typeof data === 'string' ? JSON.parse(data) : JSON.parse(JSON.stringify(data));
    if (options?.clearWorld) {
      targetWorld.clearEntities();
      if (parsed.blackboard === undefined && targetWorld.blackboard) {
        targetWorld.blackboard.clear();
      }
    }
    if (parsed.blackboard && targetWorld.blackboard) {
      targetWorld.blackboard.fromJSON(parsed.blackboard);
    }
    const created: Entity[] = [];
    for (const ent of parsed.entities) {
      created.push(targetWorld.createEntityWithId(ent.id, ...ent.tags));
    }
    if (parsed.nextEntityId !== undefined) {
      targetWorld.restoreNextEntityId(
        options?.clearWorld ? parsed.nextEntityId : Math.max(targetWorld.nextEntityId, parsed.nextEntityId),
      );
    }
    return created;
  },
};
import { sha256 } from '../serialization/crypto';
import {
  Json,
  CanonicalLimits,
  canonicalizeJson,
  canonicalStringify,
  parseCanonicalJson,
  canonicalHash,
  compareCodePoint,
  utf8ByteLength,
  DEFAULT_CANONICAL_LIMITS,
} from '../serialization/CanonicalCodec';
import {
  PHASE_ORDER,
  SystemSpec,
  CompiledSystemGraph,
  compileSystemGraph,
} from './SystemGraph';
import {
  DeterministicTask,
  DeterministicTaskScheduler,
} from './DeterministicTaskScheduler';
import { RngStreamManager, RngStreamsSnapshot } from './RngStreamManager';

export type Clock =
  | { readonly mode: 'realtime'; readonly stepUs: number }
  | { readonly mode: 'turn' };

export type ActionPayloadMap = Record<string, Json>;

export type Input<C extends ActionPayloadMap = ActionPayloadMap> = {
  [K in keyof C & string]: Readonly<{
    type: K;
    payload: C[K];
    actor: string;
    seq: number;
    tick: number;
  }>;
}[keyof C & string];

export interface SystemStateCodec<T = Json> {
  readonly id: string;
  exportState: () => T;
  importState: (state: T) => void;
  /** 복원 전 격리 검증 (선택). false 또는 오류 메시지를 반환하면 기존 상태를 보존한 채 복원 거절 */
  validateState?: (state: Json) => true | string;
}

export interface SessionFact<T extends Json = Json> {
  readonly sessionId: string;
  readonly tick: number;
  readonly seq: number;
  readonly type: string;
  readonly payload: T;
}

export interface SessionSystemEntry<Events extends EventMap = CoreEvents> {
  readonly spec: SystemSpec;
  readonly system: System<Events>;
  readonly codec?: SystemStateCodec<any>;
  /** 체크포인트 복원 및 패치 적용 후 파생 캐시 재구성 훅 (선택) */
  readonly rebuildDerived?: (world: World<Events>, entities: Entity[]) => void;
}

export interface CommandContext<C extends ActionPayloadMap = ActionPayloadMap, Events extends EventMap = CoreEvents> {
  readonly world: World<Events>;
  readonly tick: number;
  readonly actor: string;
  readonly seq: number;
  readonly clock: Clock;
  rng(streamName?: string): SeededRandom;
  scheduleTicks(
    delayTicks: number,
    handler: string,
    args?: Json,
    options?: { everyTicks?: number; remaining?: number },
  ): SessionResult<DeterministicTask>;
  scheduleDelayUs(
    delayUs: number,
    handler: string,
    args?: Json,
    options?: { everyUs?: number; remaining?: number },
  ): SessionResult<DeterministicTask>;
  enqueueInternal<K extends keyof C & string>(
    type: K,
    payload: C[K],
    targetTick?: number,
    actor?: string,
  ): SessionResult;
  /** 현재 틱 커밋 성공 시에만 일괄 발행될 불변 결과(Fact)를 적재한다. */
  emitFact(type: string, payload?: Json): SessionResult;
  /** 컴포넌트를 명시적으로 수정하고 증분 해시 더티 집합에 등록한다. */
  edit<T extends Component>(
    entityId: number,
    type: ComponentType<T>,
    mutator: (component: T, entity: Entity) => void,
  ): boolean;
}

export type SessionCommandValidator<
  P extends Json = Json,
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
> = (payload: P, ctx: CommandContext<C, Events>) => true | { ok: false; code?: string; message: string };

export type SessionCommandHandler<
  P extends Json = Json,
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
> = (payload: P, ctx: CommandContext<C, Events>) => void;

export interface SessionCommandDef<
  P extends Json = Json,
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
> {
  validator?: SessionCommandValidator<P, C, Events>;
  handler: SessionCommandHandler<P, C, Events>;
}

export type SessionErrorCode =
  | 'invalid_input'
  | 'unknown_command'
  | 'late_input'
  | 'future_tick_out_of_range'
  | 'duplicate_input'
  | 'conflicting_duplicate'
  | 'expired_sequence'
  | 'validation_failed'
  | 'command_handler_error'
  | 'turn_mode_rejects_advance'
  | 'turn_mode_rejects_delay_us'
  | 'invalid_delta'
  | 'session_paused'
  | 'session_faulted'
  | 'task_error'
  | 'system_error'
  | 'invalid_checkpoint'
  | 'manifest_mismatch'
  | 'clock_mismatch'
  | 'hash_mismatch'
  | 'codec_error';

export type SessionResult<T = undefined> =
  | (T extends undefined | void ? { ok: true } : { ok: true; value: T })
  | { ok: false; code: SessionErrorCode; path?: string; message: string };

export interface ReceiptEntry {
  seq: number;
  digest: string;
}

export interface ActorReceiptState {
  minSeq: number;
  entries: ReceiptEntry[];
}

export type ReceiptWindowState = Record<string, ActorReceiptState>;

export interface SessionState {
  tick: number;
  world: Json;
  nextTaskId: number;
  tasks: DeterministicTask[];
  rng: RngStreamsSnapshot;
  systems: Record<string, Json>;
  disabledSystems: string[];
  nextInternalSeq: number;
  internalInputs: Input<ActionPayloadMap>[];
}

export interface HostResumeState {
  roundingErrorUs?: number;
  remainderUs: number;
  paused: boolean;
  speed: number;
}

export interface Checkpoint {
  format: 1;
  hashSchema: 1;
  manifestId: string;
  clock: Clock;
  state: SessionState;
  stateHash: string;
  ingress: {
    receiptWindow: ReceiptWindowState;
    future: Input<ActionPayloadMap>[];
  };
  hostResume?: HostResumeState;
}

export interface SessionStepOutcome {
  tick: number;
  stateHash: string;
  executedInputs: number;
  rejectedInputs: number;
  executedTasks: number;
  /** 이번 틱 커밋으로 발행된 불변 결과(Fact) 목록 (발행 시에만 포함) */
  facts?: readonly SessionFact[];
}

export type SessionAdvanceResult =
  | {
      ok: true;
      stepsExecuted: number;
      currentTick: number;
      remainderUs: number;
      alpha: number;
      droppedSteps: number;
      clampedUs: number;
    }
  | {
      ok: false;
      code: 'turn_mode_rejects_advance' | 'invalid_delta' | 'session_faulted' | 'task_error' | 'system_error';
      message: string;
    };

export interface SimulationSessionOptions<
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
> {
  /** 명시적 시드 (결정론 필수) */
  seed: number | string;
  /** 시계 계약: 실시간(stepUs 정수 마이크로초) 또는 턴제 */
  clock: Clock;
  /** 등록할 시스템 목록 (생성 시 의존 그래프 정적 컴파일) */
  systems?: readonly SessionSystemEntry<Events>[];
  /** 시스템 requires 검증 시 허용할 외부 서비스 ID 목록 */
  services?: readonly string[];
  /** 커맨드 핸들러/검증기 맵 */
  commands?: { [K in keyof C & string]?: SessionCommandDef<C[K], C, Events> };
  /** 예약 작업 핸들러 맵 */
  taskHandlers?: Record<string, (args: Json, task: Readonly<DeterministicTask>, ctx: CommandContext<C, Events>) => void>;
  /** 초기 난수 스트림 이름 목록 (기본: ['default']) */
  rngStreams?: readonly string[];
  /** 직렬화기 (생략 시 등록된 기본 WorldSerializer 또는 경량 코어 직렬화기 사용) */
  serializer?: SessionWorldSerializer;
  /** 커스텀 EventBus (선택) */
  bus?: EventBus<Events>;
  /** 명세 해시에 포함할 콘텐츠/스키마 버전 식별자 */
  schemaVersion?: string;
  /** 명세 해시에 포함할 마스터 데이터 다이제스트 (선택) */
  contentDigest?: string;
  /** 프레임당 최대 실행 스텝 수 (기본값: 10) */
  maxStepsPerFrame?: number;
  /** 프레임 입력 상한 마이크로초 (기본값: stepUs * maxStepsPerFrame) */
  maxFrameDeltaUs?: number;
  /** 미래 입력 허용 최대 틱 오프셋 (기본값: 1024) */
  maxFutureTicks?: number;
  /** 행위자당 수신 이력 보존 상한 (기본값: 256) */
  maxReceiptsPerActor?: number;
  /** 틱당 작업 실행 상한 (기본값: 1024) */
  maxTasksPerTick?: number;
  /** 직렬화·파싱 경계 제한 */
  limits?: CanonicalLimits;
  /** 세션 식별자 (Fact 발행 시 포함, 기본값: 'default') */
  sessionId?: string;
  /** 단계 경계 구조 변경 격리 활성화 여부 (기본값: false) */
  phaseStructuralIsolation?: boolean;
  /** 틱 커밋 완료 후 일괄 발행되는 Fact 리스너 (선택) */
  onCommitFacts?: (facts: readonly SessionFact[]) => void;
  /** 옵트인 엔티티 더티 트래킹 + 버킷 머클 해싱 모드 (기본값: false) */
  incrementalHashing?: boolean;
  /** 증분 해싱 버킷 크기 (기본값: 64, 양의 정수) */
  hashBucketSize?: number;
}

function stripUndefinedStrict(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Map || value instanceof Set) return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedStrict(item));
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src)) {
    const v = src[k];
    if (v === undefined) continue;
    out[k] = stripUndefinedStrict(v);
  }
  return out;
}

function validActor(actor: unknown): actor is string {
  return typeof actor === 'string' && actor.trim().length > 0 &&
    !['__proto__', 'constructor', 'prototype'].includes(actor);
}

function compareInputs(a: Input<ActionPayloadMap>, b: Input<ActionPayloadMap>): number {
  if (a.tick !== b.tick) return a.tick - b.tick;
  const actorCmp = compareCodePoint(a.actor, b.actor);
  if (actorCmp !== 0) return actorCmp;
  return a.seq - b.seq;
}

function clocksEqual(a: Clock, b: Clock): boolean {
  if (a.mode !== b.mode) return false;
  if (a.mode === 'realtime' && b.mode === 'realtime') {
    return a.stepUs === b.stepUs;
  }
  return true;
}

function validateClock(clock: Clock): void {
  if (!clock || (clock.mode !== 'realtime' && clock.mode !== 'turn')) {
    throw new Error('Clock mode must be "realtime" or "turn"');
  }
  if (clock.mode === 'realtime') {
    if (!Number.isSafeInteger(clock.stepUs) || clock.stepUs <= 0) {
      throw new Error(`Realtime clock stepUs must be a positive safe integer, got ${clock.stepUs}`);
    }
  }
}

export class SimulationSession<
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
> {
  private static _defaultWorldSerializer?: SessionWorldSerializer;

  /**
   * 선택적으로 기본 WorldSerializer를 등록한다.
   * serialization 모듈이 로드될 때 자동 연결되며, core 단독 사용 시 도메인 컴포넌트를 끌어오지 않는다.
   */
  static setDefaultWorldSerializer(serializer?: SessionWorldSerializer): void {
    SimulationSession._defaultWorldSerializer = serializer;
  }

  readonly world: World<Events>;
  readonly clock: Clock;
  readonly manifestId: string;
  readonly graph: CompiledSystemGraph;
  readonly rng: RngStreamManager;
  readonly sessionId: string;

  private readonly _serializer: SessionWorldSerializer;
  private readonly _tasks: DeterministicTaskScheduler;
  private readonly _systemsById: Map<string, SessionSystemEntry<Events>> = new Map();
  private readonly _codecsBySystemId: Map<string, SystemStateCodec<any>> = new Map();
  private readonly _commands: Map<string, SessionCommandDef<any, C, Events>> = new Map();
  private readonly _maxStepsPerFrame: number;
  private readonly _maxFrameDeltaUs: number;
  private readonly _maxFutureTicks: number;
  private readonly _maxReceiptsPerActor: number;
  private readonly _limits?: CanonicalLimits;
  private readonly _phaseStructuralIsolation: boolean;
  private readonly _incrementalHashing: boolean;
  private readonly _hashBucketSize: number;
  private readonly _factListeners: Set<(facts: readonly SessionFact[]) => void> = new Set();

  // 증분 버킷 머클 해시 캐시 (incrementalHashing: true 전용)
  private _entityCache: Map<number, { entity: SerializedEntity; json: string; hash: string }> = new Map();
  private _bucketHashes: Map<number, string> = new Map();
  private _dirtyEntityIds: Set<number> = new Set();
  private _removedSinceFlush: Set<number> = new Set();
  private _dirtyAllEntities = true;
  private _dirtyBlackboard = true;
  private _cachedBlackboardJson = '{}';
  private _cachedBlackboardObj: Record<string, Json> = {};
  private _cachedWorldRootHash = '';
  private _lastFlushedNextEntityId = -1;
  private _suppressDirtyTracking = false;

  private _tick = 0;
  private _generation = 0;
  private _remainderUs = 0;
  private _roundingErrorUs = 0;
  private _busy = false;
  private _paused = false;
  private _speed = 1;
  private _faulted = false;
  private _lastError?: string;

  private _futureInputs: Input<ActionPayloadMap>[] = [];
  private _internalInputs: Input<ActionPayloadMap>[] = [];
  private _internalSeq = 1;
  private _receiptWindow: Map<string, { minSeq: number; entries: Map<number, string> }> = new Map();
  private _stagedFacts: SessionFact[] = [];
  private _systemQueryCache: Map<string, Entity[]> = new Map();
  private _queryStructureVersion = -1;

  constructor(options: SimulationSessionOptions<C, Events>) {
    validateClock(options.clock);
    this.clock =
      options.clock.mode === 'realtime'
        ? { mode: 'realtime', stepUs: options.clock.stepUs }
        : { mode: 'turn' };

    Object.freeze(this.clock);
    if (typeof options.seed !== 'string' && !Number.isFinite(options.seed)) throw new Error('Explicit seed required');
    this._serializer = options.serializer ?? SimulationSession._defaultWorldSerializer ?? fallbackWorldSerializer;
    this._limits = Object.freeze({ ...options.limits });
    this.sessionId = options.sessionId ?? 'default';
    this._phaseStructuralIsolation = Boolean(options.phaseStructuralIsolation);
    this._incrementalHashing = Boolean(options.incrementalHashing);
    this._hashBucketSize =
      Number.isSafeInteger(options.hashBucketSize) && options.hashBucketSize! >= 1
        ? options.hashBucketSize!
        : 64;
    if (options.onCommitFacts) {
      this._factListeners.add(options.onCommitFacts);
    }
    if (options.systems && new Set(options.systems.map(entry => entry.system)).size !== options.systems.length) {
      throw new Error('Each system instance must be registered once');
    }
    this._maxStepsPerFrame =
      Number.isInteger(options.maxStepsPerFrame) && options.maxStepsPerFrame! >= 1
        ? options.maxStepsPerFrame!
        : 10;
    const defaultStepUs = this.clock.mode === 'realtime' ? this.clock.stepUs : 16_000;
    this._maxFrameDeltaUs =
      Number.isSafeInteger(options.maxFrameDeltaUs) && options.maxFrameDeltaUs! > 0
        ? options.maxFrameDeltaUs!
        : defaultStepUs * this._maxStepsPerFrame;
    this._maxFutureTicks =
      Number.isSafeInteger(options.maxFutureTicks) && options.maxFutureTicks! >= 1
        ? options.maxFutureTicks!
        : 1024;
    this._maxReceiptsPerActor =
      Number.isSafeInteger(options.maxReceiptsPerActor) && options.maxReceiptsPerActor! >= 1
        ? options.maxReceiptsPerActor!
        : 256;

    // 1. 시스템 의존 그래프 정적 컴파일
    const entries = options.systems ?? [];
    const compiled = compileSystemGraph(
      entries.map(({ spec }) => Object.freeze({
        ...spec, state: typeof spec.state === 'object' ? Object.freeze({ ...spec.state }) : spec.state,
        requires: Object.freeze([...spec.requires]), after: Object.freeze([...spec.after]),
        reads: Object.freeze([...spec.reads]), writes: Object.freeze([...spec.writes]),
      })),
      options.services ?? [],
    );
    if (!compiled.ok) {
      const err = new Error(`[SimulationSession] Graph compile failed (${compiled.code}): ${compiled.message}`);
      (err as any).code = compiled.code;
      (err as any).path = compiled.path;
      throw err;
    }
    for (const phase of PHASE_ORDER) Object.freeze(compiled.graph.byPhase[phase]);
    Object.freeze(compiled.graph.byPhase);
    Object.freeze(compiled.graph.ordered);
    Object.freeze(compiled.graph.orderIds);
    this.graph = Object.freeze(compiled.graph);

    // 코덱 선언 검증
    for (const entry of entries) {
      this._systemsById.set(entry.spec.id, entry);
      if (typeof entry.spec.state === 'object' && 'codec' in entry.spec.state) {
        if (!entry.codec || entry.codec.id !== entry.spec.state.codec) {
          throw new Error(
            `[SimulationSession] System '${entry.spec.id}' declares codec '${entry.spec.state.codec}' but no matching codec was supplied`,
          );
        }
        this._codecsBySystemId.set(entry.spec.id, entry.codec);
      }
    }

    // 2. 이름별 난수 스트림 및 월드 구성
    this.rng = new RngStreamManager(options.seed, options.rngStreams ?? ['default']);
    this.world = new World<Events>({
      bus: options.bus ?? new EventBus<Events>(),
      random: this.rng.stream('default'),
      componentRegistry: this._serializer.registry,
    });

    if (this._incrementalHashing) {
      this.world.subscribe((_w, ev) => {
        if (this._suppressDirtyTracking) return;
        if (ev.type === 'entities_cleared' || ev.type === 'snapshot_restored') {
          this._dirtyAllEntities = true;
          this._dirtyBlackboard = true;
        } else if (ev.type === 'entity_removed' && ev.entity) {
          this._removedSinceFlush.add(ev.entity.id);
          this._dirtyEntityIds.add(ev.entity.id);
        } else if (ev.entity) {
          this._dirtyEntityIds.add(ev.entity.id);
        }
      });
      this.world.blackboard.subscribe(() => {
        if (!this._suppressDirtyTracking) {
          this._dirtyBlackboard = true;
        }
      });
    }

    // 시스템 초기화 (컴파일된 순서대로 bus 주입)
    for (const spec of this.graph.ordered) {
      const entry = this._systemsById.get(spec.id)!;
      entry.system._init(this.world.bus);
    }

    // 3. 커맨드 및 작업 핸들러 등록
    if (options.commands) {
      for (const [key, def] of Object.entries(options.commands)) {
        if (def) {
          this._commands.set(key, def as SessionCommandDef<any, C, Events>);
        }
      }
    }

    this._tasks = new DeterministicTaskScheduler({
      maxTasksPerTick: options.maxTasksPerTick,
      limits: this._limits,
    });

    if (options.taskHandlers) {
      for (const [name, fn] of Object.entries(options.taskHandlers)) {
        this._tasks.registerHandler(name, (args, task) => {
          const ctx = this._createCommandContext('__task__', task.id);
          fn(args, task, ctx);
        });
      }
    }

    // 4. 명세 ID 계산 (시계, 스키마 버전, 콘텐츠 요약, 시스템 순서, 코덱 ID)
    const manifestBasis = {
      runtime: 'session-2',
      rootSeed: this.rng.rootSeed,
      commands: [...this._commands.keys()].sort(compareCodePoint),
      handlers: this._tasks.handlerNames().sort(compareCodePoint),
      streams: this.rng.streamNames(),
      maxTasksPerTick: this._tasks.maxTasksPerTick,
      maxFutureTicks: this._maxFutureTicks,
      maxReceiptsPerActor: this._maxReceiptsPerActor,
      schemaVersion: options.schemaVersion ?? '1.0',
      contentDigest: options.contentDigest ?? '',
      clock: this.clock,
      systems: this.graph.ordered.map((s) => ({
        id: s.id,
        phase: s.phase,
        state: s.state,
      })),
      rngAlgorithm: 'pcg32-v1',
      ...(this._phaseStructuralIsolation ? { phaseStructuralIsolation: true } : {}),
      ...(this._incrementalHashing
        ? { incrementalHashing: true, hashBucketSize: this._hashBucketSize }
        : {}),
    };
    const manifestHash = canonicalHash(manifestBasis, this._limits);
    if (!manifestHash.ok) {
      throw new Error(`[SimulationSession] Failed to compute manifestId: ${manifestHash.message}`);
    }
    this.manifestId = manifestHash.value;
  }

  get tick(): number {
    return this._tick;
  }

  get generation(): number {
    return this._generation;
  }

  get remainderUs(): number {
    return this._remainderUs;
  }

  get alpha(): number {
    if (this.clock.mode !== 'realtime') return 0;
    return Math.min(1, Math.max(0, this._remainderUs / this.clock.stepUs));
  }

  get isPaused(): boolean {
    return this._paused;
  }

  get speed(): number {
    return this._speed;
  }

  get isFaulted(): boolean {
    return this._faulted;
  }

  get lastError(): string | undefined {
    return this._lastError;
  }

  get pendingInputCount(): number {
    return this._futureInputs.length;
  }

  get activeTaskCount(): number {
    return this._tasks.activeCount;
  }

  setPaused(paused: boolean): this {
    this._paused = paused;
    return this;
  }

  setSpeed(speed: number): this {
    if (Number.isFinite(speed) && speed >= 0) {
      this._speed = speed;
    }
    return this;
  }

  /**
   * 틱 커밋 성공 시에만 일괄 발행되는 불변 Fact 리스너를 구독한다.
   */
  subscribeFacts(listener: (facts: readonly SessionFact[]) => void): () => void {
    this._factListeners.add(listener);
    return () => {
      this._factListeners.delete(listener);
    };
  }

  get isIncrementalHashing(): boolean {
    return this._incrementalHashing;
  }

  /**
   * 컴포넌트를 명시적으로 수정하고 증분 해싱 더티 집합에 등록한다 (구조 캐시 무효화 없음).
   */
  edit<T extends Component>(
    entityId: number,
    type: ComponentType<T>,
    mutator: (component: T, entity: Entity) => void,
  ): boolean {
    const entity = this.world.getEntity(entityId);
    if (!entity || this.world.isPendingRemoval(entityId)) return false;
    const comp = entity.get(type);
    if (!comp) return false;
    mutator(comp, entity);
    if (this._incrementalHashing) {
      this._dirtyEntityIds.add(entityId);
    } else {
      entity.notifyUpdated(type);
    }
    return true;
  }

  /**
   * 직접 필드 수정 후 수동으로 엔티티를 증분 해싱 더티 집합에 등록한다.
   */
  markEntityDirty(entityId: number): void {
    this._dirtyEntityIds.add(entityId);
  }

  /**
   * 증분 해싱 캐시 전체를 무효화한다.
   */
  markAllDirty(): void {
    this._dirtyAllEntities = true;
    this._dirtyBlackboard = true;
  }

  /**
   * 현재 진행 중인 틱에 불변 결과(Fact)를 적재한다. 커밋 시에만 외부에 일괄 발행된다.
   */
  emitFact(type: string, payload: Json = null): SessionResult {
    if (this._faulted) {
      return { ok: false, code: 'session_faulted', message: 'Cannot emit fact on a faulted session' };
    }
    if (typeof type !== 'string' || type.trim().length === 0) {
      return { ok: false, code: 'invalid_input', path: '$.type', message: 'Fact type must be a non-empty string' };
    }
    const canon = canonicalizeJson(payload, this._limits);
    if (!canon.ok) {
      return { ok: false, code: 'invalid_input', path: canon.path, message: canon.message };
    }
    const fact: SessionFact = Object.freeze({
      sessionId: this.sessionId,
      tick: this._tick,
      seq: this._stagedFacts.length,
      type,
      payload: canon.value,
    });
    this._stagedFacts.push(fact);
    return { ok: true };
  }

  /**
   * 틱 지연 기반 결정론적 작업 예약.
   */
  scheduleTicks(
    delayTicks: number,
    handler: string,
    args: Json = null,
    options?: { everyTicks?: number; remaining?: number },
  ): SessionResult<DeterministicTask> {
    const res = this._tasks.scheduleTicks(this._tick, delayTicks, handler, args, options);
    if (!res.ok) {
      return { ok: false, code: 'task_error', path: res.path, message: res.message };
    }
    return { ok: true, value: res.value };
  }

  /**
   * 실시간 모드 전용 마이크로초 지연 작업 예약 (올림 나눗셈으로 틱 변환).
   */
  scheduleDelayUs(
    delayUs: number,
    handler: string,
    args: Json = null,
    options?: { everyUs?: number; remaining?: number },
  ): SessionResult<DeterministicTask> {
    if (this.clock.mode !== 'realtime') {
      return {
        ok: false,
        code: 'turn_mode_rejects_delay_us',
        path: '$.delayUs',
        message: 'scheduleDelayUs is only allowed in realtime clock mode',
      };
    }
    const res = this._tasks.scheduleDelayUs(
      this._tick,
      delayUs,
      this.clock.stepUs,
      handler,
      args,
      options,
    );
    if (!res.ok) {
      return { ok: false, code: 'task_error', path: res.path, message: res.message };
    }
    return { ok: true, value: res.value };
  }

  cancelTask(taskId: number): boolean {
    return this._tasks.cancel(taskId);
  }

  /**
   * 외부 입력을 검증·복사·중복 검사 후 다음 또는 미래 틱 큐에 제출한다.
   */
  submit(input: Input<C>): SessionResult {
    if (this._faulted) {
      return {
        ok: false,
        code: 'session_faulted',
        message: `Session is faulted (${this._lastError ?? 'unknown error'}). Restore a checkpoint first.`,
      };
    }

    if (!input || typeof input !== 'object') {
      return { ok: false, code: 'invalid_input', path: '$', message: 'Input must be an object' };
    }

    const type = (input as any).type;
    if (typeof type !== 'string' || !this._commands.has(type)) {
      return {
        ok: false,
        code: 'unknown_command',
        path: '$.type',
        message: `Unknown command type '${String(type)}'`,
      };
    }

    const actor = (input as any).actor;
    if (!validActor(actor)) {
      return {
        ok: false,
        code: 'invalid_input',
        path: '$.actor',
        message: 'Input.actor must be a non-empty, non-reserved key',
      };
    }

    const seq = (input as any).seq;
    if (!Number.isSafeInteger(seq) || seq < 0) {
      return {
        ok: false,
        code: 'invalid_input',
        path: '$.seq',
        message: `Input.seq must be a non-negative safe integer, got ${String(seq)}`,
      };
    }

    const tick = (input as any).tick;
    if (!Number.isSafeInteger(tick) || tick < 1) {
      return {
        ok: false,
        code: 'invalid_input',
        path: '$.tick',
        message: `Input.tick must be a positive safe integer, got ${String(tick)}`,
      };
    }

    if (tick <= this._tick) {
      return {
        ok: false,
        code: 'late_input',
        path: '$.tick',
        message: `Late input for tick ${tick} (current tick is ${this._tick})`,
      };
    }

    if (tick > this._tick + this._maxFutureTicks) {
      return {
        ok: false,
        code: 'future_tick_out_of_range',
        path: '$.tick',
        message: `Input tick ${tick} exceeds maxFutureTicks (${this._tick + this._maxFutureTicks})`,
      };
    }

    const canonPayload = canonicalizeJson((input as any).payload, this._limits);
    if (!canonPayload.ok) {
      return {
        ok: false,
        code: 'invalid_input',
        path: canonPayload.path.replace(/^\$/, '$.payload'),
        message: canonPayload.message,
      };
    }

    const normalizedInput: Input<ActionPayloadMap> = {
      type,
      payload: canonPayload.value,
      actor,
      seq,
      tick,
    };

    const digestRes = canonicalHash(normalizedInput, this._limits);
    if (!digestRes.ok) {
      return {
        ok: false,
        code: 'invalid_input',
        path: digestRes.path,
        message: digestRes.message,
      };
    }
    const digest = digestRes.value;

    // 행위자·순번 기반 수신 이력(Receipt Window) 중복·충돌·만료 검사
    let actorWindow = this._receiptWindow.get(actor);
    if (!actorWindow) {
      actorWindow = { minSeq: 0, entries: new Map() };
      this._receiptWindow.set(actor, actorWindow);
    }

    if (seq < actorWindow.minSeq) {
      return {
        ok: false,
        code: 'expired_sequence',
        path: '$.seq',
        message: `Sequence ${seq} for actor '${actor}' is older than retained window (minSeq=${actorWindow.minSeq})`,
      };
    }

    const existingDigest = actorWindow.entries.get(seq);
    if (existingDigest !== undefined) {
      if (existingDigest === digest) {
        return {
          ok: false,
          code: 'duplicate_input',
          path: '$.seq',
          message: `Duplicate input (actor='${actor}', seq=${seq})`,
        };
      }
      return {
        ok: false,
        code: 'conflicting_duplicate',
        path: '$.seq',
        message: `Conflicting payload for already-received (actor='${actor}', seq=${seq})`,
      };
    }

    actorWindow.entries.set(seq, digest);
    if (actorWindow.entries.size > this._maxReceiptsPerActor) {
      const sortedSeqs = Array.from(actorWindow.entries.keys()).sort((a, b) => a - b);
      const excess = actorWindow.entries.size - this._maxReceiptsPerActor;
      for (let i = 0; i < excess; i++) {
        actorWindow.entries.delete(sortedSeqs[i]);
      }
      actorWindow.minSeq = sortedSeqs[excess];
    }

    this._futureInputs.push(normalizedInput);
    return { ok: true };
  }

  /**
   * 고정 틱을 정확히 `count`회 실행한다.
   * 일시정지 상태에서는 실행하지 않고 `session_paused`를 반환한다.
   */
  step(count = 1): SessionResult<SessionStepOutcome[]> {
    if (this._faulted) {
      return {
        ok: false,
        code: 'session_faulted',
        message: `Session is faulted (${this._lastError ?? 'unknown error'})`,
      };
    }
    if (this._paused) {
      return {
        ok: false,
        code: 'session_paused',
        message: 'Session is paused; resume or use debugStep() to advance',
      };
    }
    if (!Number.isSafeInteger(count) || count < 1) {
      return {
        ok: false,
        code: 'invalid_delta',
        message: `step count must be a positive integer, got ${count}`,
      };
    }

    const outcomes: SessionStepOutcome[] = [];
    for (let i = 0; i < count; i++) {
      if (this._paused) break;
      const single = this._executeSingleTick();
      if (!single.ok) return single;
      outcomes.push(single.value);
    }

    return { ok: true, value: outcomes };
  }

  /**
   * 일시정지 여부와 무관하게 디버그용 단일 틱을 1회 진행한다.
   */
  debugStep(): SessionResult<SessionStepOutcome> {
    if (this._faulted) {
      return {
        ok: false,
        code: 'session_faulted',
        message: `Session is faulted (${this._lastError ?? 'unknown error'})`,
      };
    }
    return this._executeSingleTick();
  }

  /**
   * 실시간 모드 전용: 가변 프레임 델타(ms)를 정수 마이크로초로 변환해 고정 틱을 진행한다.
   * 턴 모드에서는 호출을 거절한다.
   */
  advance(frameDeltaMs: number): SessionAdvanceResult {
    if (this._faulted) {
      return {
        ok: false,
        code: 'session_faulted',
        message: `Session is faulted (${this._lastError ?? 'unknown error'})`,
      };
    }

    if (this.clock.mode === 'turn') {
      return {
        ok: false,
        code: 'turn_mode_rejects_advance',
        message: 'advance() is rejected in turn clock mode; use step() instead',
      };
    }

    if (!Number.isFinite(frameDeltaMs) || frameDeltaMs < 0) {
      return {
        ok: false,
        code: 'invalid_delta',
        message: `frameDeltaMs must be a non-negative finite number, got ${frameDeltaMs}`,
      };
    }

    if (this._paused || this._speed <= 0 || frameDeltaMs === 0) {
      return {
        ok: true,
        stepsExecuted: 0,
        currentTick: this._tick,
        remainderUs: this._remainderUs,
        alpha: this.alpha,
        droppedSteps: 0,
        clampedUs: 0,
      };
    }

    // 경과 시간 정수 마이크로초 변환 + 배속 1회 적용 + 프레임 상한 클램프
    if (this._busy) return { ok: false, code: 'system_error', message: 'Reentrant advance' };
    const exactUs = frameDeltaMs * 1000 * this._speed + this._roundingErrorUs;
    const scaledUs = Math.round(exactUs);
    if (!Number.isSafeInteger(scaledUs) || !Number.isSafeInteger(this._remainderUs + Math.min(scaledUs, this._maxFrameDeltaUs))) {
      return { ok: false, code: 'invalid_delta', message: 'Unsafe elapsed time' };
    }
    this._roundingErrorUs = exactUs - scaledUs;
    let clampedUs = 0;
    let deltaUs = scaledUs;
    if (deltaUs > this._maxFrameDeltaUs) {
      clampedUs = deltaUs - this._maxFrameDeltaUs;
      deltaUs = this._maxFrameDeltaUs;
    }

    this._remainderUs += deltaUs;
    const stepUs = this.clock.stepUs;
    let stepsExecuted = 0;

    while (this._remainderUs >= stepUs && stepsExecuted < this._maxStepsPerFrame) {
      if (this._paused) break;
      this._remainderUs -= stepUs;
      const res = this._executeSingleTick();
      if (!res.ok) {
        return {
          ok: false,
          code: res.code === 'task_error' ? 'task_error' : 'system_error',
          message: res.message,
        };
      }
      stepsExecuted++;
    }

    // 최대 스텝 초과 시 남은 정수 스텝만 버리고 한 스텝 미만 잔여량은 유지
    let droppedSteps = 0;
    if (this._remainderUs >= stepUs && !this._paused) {
      droppedSteps = Math.floor(this._remainderUs / stepUs);
      this._remainderUs = this._remainderUs % stepUs;
    }

    return {
      ok: true,
      stepsExecuted,
      currentTick: this._tick,
      remainderUs: this._remainderUs,
      alpha: this.alpha,
      droppedSteps,
      clampedUs,
    };
  }

  /**
   * 현재 권위 상태의 정규 상태 해시를 계산한다.
   * 외부 미래 입력과 프레임 잔여량은 비교 해시에서 제외된다.
   */
  computeStateHash(): string {
    if (this._incrementalHashing) {
      return this._computeIncrementalStateHash();
    }
    const state = this._buildStateSnapshot(false);
    const res = canonicalHash(
      {
        hashSchema: 1,
        manifestId: this.manifestId,
        clock: this.clock,
        state,
      },
      this._limits,
    );
    if (!res.ok) {
      throw new Error(`[SimulationSession] Failed to hash state: ${res.message}`);
    }
    return res.value;
  }

  /**
   * @internal SessionReconciler가 표준/증분 해싱 모드 양쪽에서 동일한 해시 규칙을 쓰도록 제공한다.
   */
  _hashStateObject(manifestId: string, clock: Clock, state: SessionState, limits?: CanonicalLimits): { ok: true; value: string } | { ok: false; code: 'invalid_json'; path: string; message: string } {
    if (this._incrementalHashing) {
      const worldObj = state.world as unknown as SerializedWorld;
      const rootRes = this._computeWorldRootFromSerialized(worldObj, limits ?? this._limits);
      if (!rootRes.ok) {
        return { ok: false, code: 'invalid_json', path: '$.state.world', message: rootRes.message };
      }
      const h = this._hashIncrementalBasis(manifestId, clock, state, rootRes.value, limits ?? this._limits);
      if (!h.ok) return { ok: false, code: 'invalid_json', path: h.path, message: h.message };
      return { ok: true, value: h.value };
    }
    const h = canonicalHash({ hashSchema: 1, manifestId, clock, state }, limits ?? this._limits);
    if (!h.ok) return { ok: false, code: 'invalid_json', path: h.path, message: h.message };
    return { ok: true, value: h.value };
  }

  /**
   * 월드, 예약 작업, 이름별 난수, 시스템 코덱 상태, 수신 이력, 미래 입력, 호스트 재개 상태를
   * 모두 포함한 완전 체크포인트를 캡처한다.
   */
  captureCheckpoint(): Checkpoint {
    return this._captureCheckpointWithMeta().checkpoint;
  }

  /**
   * @internal SessionPatchLog가 중복 직렬화 없이 바이트 크기와 해시를 재사용할 수 있게 한다.
   */
  _captureCheckpointWithMeta(): { checkpoint: Checkpoint; byteSize: number; stateHash: string } {
    if (this._faulted || this._busy) throw new Error('Checkpoint requires a committed session');

    if (this._incrementalHashing) {
      const { stateHash, worldObj } = this._captureIncrementalStateAndHash();
      const state = this._buildNonWorldState();
      const fullState: SessionState = {
        ...state,
        world: worldObj as unknown as Json,
      };
      const receiptWindow = this._exportReceiptWindow();
      const future = [...this._futureInputs]
        .sort(compareInputs)
        .map((inp) => JSON.parse(JSON.stringify(inp)) as Input<ActionPayloadMap>);
      const hostResume: HostResumeState = {
        roundingErrorUs: this._roundingErrorUs,
        remainderUs: this._remainderUs,
        paused: this._paused,
        speed: this._speed,
      };
      const ingress = { receiptWindow, future };
      const maxBytes = this._limits?.maxBytes ?? DEFAULT_CANONICAL_LIMITS.maxBytes;
      // Approximate exact size via cached entity json lengths + tail/ingress
      let entitiesBytes = 0;
      for (const entry of this._entityCache.values()) {
        entitiesBytes += utf8ByteLength(entry.json) + 1;
      }
      const tailStr = canonicalStringify(
        {
          tick: fullState.tick,
          nextTaskId: fullState.nextTaskId,
          tasks: fullState.tasks,
          rng: fullState.rng,
          systems: fullState.systems,
          disabledSystems: fullState.disabledSystems,
          nextInternalSeq: fullState.nextInternalSeq,
          internalInputs: fullState.internalInputs,
          ingress,
          hostResume,
        },
        this._limits,
      );
      if (!tailStr.ok) throw new Error(tailStr.message);
      const totalBytes = entitiesBytes + utf8ByteLength(this._cachedBlackboardJson) + utf8ByteLength(tailStr.value) + 256;
      if (totalBytes > maxBytes) {
        throw new Error(`Serialized byte size (${totalBytes}) exceeds limit (${maxBytes})`);
      }
      const cp: Checkpoint = {
        format: 1,
        hashSchema: 1,
        manifestId: this.manifestId,
        clock: this.clock.mode === 'realtime' ? { mode: 'realtime', stepUs: this.clock.stepUs } : { mode: 'turn' },
        state: fullState,
        stateHash,
        ingress,
        hostResume,
      };
      return { checkpoint: cp, byteSize: totalBytes, stateHash };
    }

    const state = this._buildStateSnapshot();
    const stateBasisStr = canonicalStringify(
      {
        hashSchema: 1,
        manifestId: this.manifestId,
        clock: this.clock,
        state,
      },
      this._limits,
    );
    if (!stateBasisStr.ok) {
      throw new Error(`[SimulationSession] Failed to hash checkpoint: ${stateBasisStr.message}`);
    }
    const stateHash = sha256(stateBasisStr.value);

    const receiptWindow: ReceiptWindowState = {};
    for (const actor of Array.from(this._receiptWindow.keys()).sort(compareCodePoint)) {
      const win = this._receiptWindow.get(actor)!;
      const entries: ReceiptEntry[] = Array.from(win.entries.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([seq, digest]) => ({ seq, digest }));
      receiptWindow[actor] = {
        minSeq: win.minSeq,
        entries,
      };
    }

    const future = [...this._futureInputs]
      .sort(compareInputs)
      .map((inp) => JSON.parse(JSON.stringify(inp)) as Input<ActionPayloadMap>);

    const hostResume: HostResumeState = {
      roundingErrorUs: this._roundingErrorUs,
      remainderUs: this._remainderUs,
      paused: this._paused,
      speed: this._speed,
    };

    const ingress = { receiptWindow, future };
    const ingressStr = canonicalStringify(ingress, this._limits);
    if (!ingressStr.ok) {
      throw new Error(ingressStr.message);
    }
    const hostResumeStr = canonicalStringify(hostResume, this._limits);
    if (!hostResumeStr.ok) {
      throw new Error(hostResumeStr.message);
    }

    // 전체 체크포인트 직렬화 바이트 상한 검증 (state 트리를 재순회하지 않고 구성 요소 길이 합산)
    const maxBytes = this._limits?.maxBytes ?? DEFAULT_CANONICAL_LIMITS.maxBytes;
    const overhead = `{"format":1,"hostResume":,"ingress":,"stateHash":"${stateHash}",}`.length;
    const totalBytes =
      utf8ByteLength(stateBasisStr.value) - 2 +
      utf8ByteLength(ingressStr.value) +
      utf8ByteLength(hostResumeStr.value) +
      overhead;
    if (totalBytes > maxBytes) {
      throw new Error(`Serialized byte size (${totalBytes}) exceeds limit (${maxBytes})`);
    }

    const cp: Checkpoint = {
      format: 1,
      hashSchema: 1,
      manifestId: this.manifestId,
      clock: this.clock.mode === 'realtime' ? { mode: 'realtime', stepUs: this.clock.stepUs } : { mode: 'turn' },
      state,
      stateHash,
      ingress,
      hostResume,
    };
    return { checkpoint: cp, byteSize: totalBytes, stateHash };
  }

  /**
   * @internal SessionPatchLog가 증분 모드에서 미변경 엔티티 재직렬화 없이 이력을 기록하도록 제공한다.
   */
  _captureIncrementalPatchEntry():
    | {
        tick: number;
        stateHash: string;
        checkpoint: Checkpoint;
        byteSize: number;
        entityMap: Map<number, SerializedEntity>;
        entitySignatures: Map<number, string>;
      }
    | undefined {
    if (!this._incrementalHashing) return undefined;
    if (this._faulted || this._busy) throw new Error('Checkpoint requires a committed session');
    this._flushIncrementalCache();
    const nonWorld = this._buildNonWorldState();
    const hashRes = this._hashIncrementalBasis(
      this.manifestId,
      this.clock,
      nonWorld,
      this._cachedWorldRootHash,
      this._limits,
    );
    if (!hashRes.ok) throw new Error(`[SimulationSession] Failed to hash state: ${hashRes.message}`);
    const stateHash = hashRes.value;

    const entityMap = new Map<number, SerializedEntity>();
    const entitySignatures = new Map<number, string>();
    const sortedIds = Array.from(this._entityCache.keys()).sort((a, b) => a - b);
    const entities = new Array<SerializedEntity>(sortedIds.length);
    let entitiesBytes = 0;
    for (let i = 0; i < sortedIds.length; i++) {
      const id = sortedIds[i];
      const entry = this._entityCache.get(id)!;
      entities[i] = entry.entity;
      entityMap.set(id, entry.entity);
      entitySignatures.set(id, entry.hash);
      entitiesBytes += entry.json.length + 1;
    }

    const fullState: SessionState = {
      ...nonWorld,
      world: {
        version: '1.0',
        timestamp: 0,
        nextEntityId: this.world.nextEntityId,
        blackboard: this._cachedBlackboardObj,
        entities,
      } as unknown as Json,
    };

    const receiptWindow = this._exportReceiptWindow();
    const future = [...this._futureInputs]
      .sort(compareInputs)
      .map((inp) => JSON.parse(JSON.stringify(inp)) as Input<ActionPayloadMap>);
    const hostResume: HostResumeState = {
      roundingErrorUs: this._roundingErrorUs,
      remainderUs: this._remainderUs,
      paused: this._paused,
      speed: this._speed,
    };
    const byteSize = entitiesBytes + this._cachedBlackboardJson.length + 512;
    const cp: Checkpoint = {
      format: 1,
      hashSchema: 1,
      manifestId: this.manifestId,
      clock: this.clock.mode === 'realtime' ? { mode: 'realtime', stepUs: this.clock.stepUs } : { mode: 'turn' },
      state: fullState,
      stateHash,
      ingress: { receiptWindow, future },
      hostResume,
    };
    return { tick: this._tick, stateHash, checkpoint: cp, byteSize, entityMap, entitySignatures };
  }

  /**
   * @internal RenderSnapshot3D 전용 경량 확정 상태 투영 입력 (ingress·전체 체크포인트 검증 생략).
   */
  _captureCommittedRenderInput(): {
    manifestId: string;
    generation: number;
    tick: number;
    stateHash: string;
    entities: readonly SerializedEntity[];
  } {
    if (this._faulted || this._busy) throw new Error('Checkpoint requires a committed session');
    const state = this._buildStateSnapshot();
    const hashRes = canonicalHash(
      {
        hashSchema: 1,
        manifestId: this.manifestId,
        clock: this.clock,
        state,
      },
      this._limits,
    );
    if (!hashRes.ok) {
      throw new Error(`[SimulationSession] Failed to hash checkpoint: ${hashRes.message}`);
    }
    const worldData = state.world as unknown as SerializedWorld;
    return {
      manifestId: this.manifestId,
      generation: this._generation,
      tick: this._tick,
      stateHash: hashRes.value,
      entities: worldData.entities,
    };
  }

  /**
   * @internal O(K) 외과적 패치 적용기.
   * 변경된 엔티티가 전체의 50% 이하이고 레지스트리가 컴포넌트 코덱 조회를 지원하면
   * 변경분만 스테이징·라운드트립 검증·무알림 반영하고, 그렇지 않으면 전체 격리 복원으로 폴백한다.
   */
  _applyVerifiedPatch(
    patch: {
      session: string;
      manifestId: string;
      hashSchema: 1;
      baseTick: number;
      baseHash: string;
      tick: number;
      hash: string;
      ops: readonly { op: string; key: string; value?: Json }[];
      tail: Omit<SessionState, 'world'> & { nextEntityId: number };
    },
    options?: { expectedSessionId?: string; limits?: CanonicalLimits },
  ):
    | { readonly ok: true; readonly status: 'applied' | 'already_at_target'; readonly tick: number; readonly hash: string }
    | { readonly ok: false; readonly code: 'invalid_patch' | 'session_mismatch' | 'manifest_mismatch' | 'out_of_order_patch' | 'base_mismatch' | 'missing_target' | 'duplicate_spawn' | 'hash_mismatch' | 'restore_failed'; readonly needsCheckpoint: boolean; readonly message: string } {
    if (this._busy) {
      return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: 'Patch apply requires a tick boundary' };
    }
    const activeLimits = options?.limits ?? this._limits;
    let currentTick: number;
    let currentHash: string;
    let baseEntityCount: number;
    let lookupBaseEntity: (id: number) => SerializedEntity | undefined;
    let baseBoardObj: Record<string, Json>;

    if (this._incrementalHashing) {
      this._flushIncrementalCache();
      currentTick = this._tick;
      const nonWorld = this._buildNonWorldState();
      const currentHashRes = this._hashIncrementalBasis(
        this.manifestId,
        this.clock,
        nonWorld,
        this._cachedWorldRootHash,
        activeLimits,
      );
      if (!currentHashRes.ok) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: currentHashRes.message };
      }
      currentHash = currentHashRes.value;
      baseEntityCount = this._entityCache.size;
      lookupBaseEntity = (id) => this._entityCache.get(id)?.entity;
      baseBoardObj = { ...this._cachedBlackboardObj };
    } else {
      const currentState = this._buildStateSnapshot(false);
      currentTick = currentState.tick;
      const currentHashRes = canonicalHash(
        { hashSchema: 1, manifestId: this.manifestId, clock: this.clock, state: currentState },
        activeLimits,
      );
      if (!currentHashRes.ok) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: currentHashRes.message };
      }
      currentHash = currentHashRes.value;
      const bw = currentState.world as unknown as SerializedWorld;
      const tempMap = new Map<number, SerializedEntity>();
      for (const e of bw.entities ?? []) tempMap.set(e.id, e);
      baseEntityCount = tempMap.size;
      lookupBaseEntity = (id) => tempMap.get(id);
      baseBoardObj = { ...((bw.blackboard ?? {}) as Record<string, Json>) };
    }

    if (currentTick === patch.tick && currentHash === patch.hash) {
      return { ok: true, status: 'already_at_target', tick: currentTick, hash: currentHash };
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

    if (
      !Array.isArray(patch.ops) ||
      !patch.tail ||
      patch.tail.tick !== patch.tick ||
      !Number.isSafeInteger(patch.tail.nextEntityId) ||
      patch.tail.nextEntityId < this.world.nextEntityId ||
      !Array.isArray(patch.tail.tasks) ||
      !Array.isArray(patch.tail.internalInputs) ||
      !patch.tail.rng ||
      !patch.tail.systems
    ) {
      return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: 'Patch ops or tail is missing' };
    }

    const entityMap = new Map<number, SerializedEntity>();
    const board: Record<string, Json> = baseBoardObj;
    const touchedIds = new Set<number>();
    const removedIds = new Set<number>();
    const boardSetMap = new Map<string, Json>();
    const boardDeleteSet = new Set<string>();

    const getExisting = (id: number): SerializedEntity | undefined => {
      if (removedIds.has(id)) return undefined;
      const local = entityMap.get(id);
      if (local) return local;
      return lookupBaseEntity(id);
    };

    const cloneEntity = (id: number): SerializedEntity | undefined => {
      const existing = getExisting(id);
      if (!existing) return undefined;
      if (!touchedIds.has(id)) {
        const cloned: SerializedEntity = {
          id: existing.id,
          tags: [...existing.tags],
          components: existing.components.map((c) => ({
            type: c.type,
            data: JSON.parse(JSON.stringify(c.data)),
          })),
        };
        entityMap.set(id, cloned);
        touchedIds.add(id);
        return cloned;
      }
      return existing;
    };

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
        if (!getExisting(id)) {
          return { ok: false, code: 'missing_target', needsCheckpoint: true, message: `Cannot remove missing entity ${op.key}` };
        }
        entityMap.delete(id);
        touchedIds.delete(id);
        removedIds.add(id);
      } else if (op.op === 'spawn') {
        const id = Number(op.key);
        if (getExisting(id)) {
          return { ok: false, code: 'duplicate_spawn', needsCheckpoint: true, message: `Cannot spawn already-existing entity ${op.key}` };
        }
        if (id >= patch.tail.nextEntityId) {
          return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: `Spawned entity ${id} exceeds nextEntityId` };
        }
        const ent = op.value as unknown as SerializedEntity;
        if (
          !ent ||
          typeof ent !== 'object' ||
          ent.id !== id ||
          !Array.isArray(ent.tags) ||
          ent.tags.some((t) => typeof t !== 'string') ||
          !Array.isArray(ent.components) ||
          ent.components.some((c) => !c || typeof c.type !== 'string' || !c.type || !c.data || typeof c.data !== 'object' || Array.isArray(c.data))
        ) {
          return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: `Invalid spawn payload for entity ${op.key}` };
        }
        const cloned: SerializedEntity = {
          id,
          tags: [...ent.tags].sort(compareCodePoint),
          components: ent.components
            .map((c) => ({ type: c.type, data: JSON.parse(JSON.stringify(c.data)) as Record<string, unknown> }))
            .sort((a, b) => compareCodePoint(a.type, b.type)),
        };
        entityMap.set(id, cloned);
        touchedIds.add(id);
        removedIds.delete(id);
      } else if (op.op === 'tags') {
        const id = Number(op.key);
        const ent = cloneEntity(id);
        if (!ent) {
          return { ok: false, code: 'missing_target', needsCheckpoint: true, message: `Cannot update tags on missing entity ${op.key}` };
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
        const ent = cloneEntity(id);
        if (!ent) {
          return { ok: false, code: 'missing_target', needsCheckpoint: true, message: `Cannot put component '${compType}' on missing entity ${id}` };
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
        const ent = cloneEntity(id);
        if (!ent) {
          return { ok: false, code: 'missing_target', needsCheckpoint: true, message: `Cannot drop component '${compType}' on missing entity ${id}` };
        }
        const existingIdx = ent.components.findIndex((c) => c.type === compType);
        if (existingIdx < 0) {
          return { ok: false, code: 'missing_target', needsCheckpoint: true, message: `Component '${compType}' not found on entity ${id}` };
        }
        ent.components.splice(existingIdx, 1);
      } else if (op.op === 'boardSet') {
        if (op.value === undefined) {
          return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: `Missing value for boardSet '${op.key}'` };
        }
        const clonedVal = JSON.parse(JSON.stringify(op.value)) as Json;
        board[op.key] = clonedVal;
        boardSetMap.set(op.key, clonedVal);
        boardDeleteSet.delete(op.key);
      } else if (op.op === 'boardDelete') {
        delete board[op.key];
        boardDeleteSet.add(op.key);
        boardSetMap.delete(op.key);
      } else {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: `Unknown patch op '${String((op as any).op)}'` };
      }
    }

    const nonWorldNext: Omit<SessionState, 'world'> = {
      tick: patch.tail.tick,
      nextTaskId: patch.tail.nextTaskId,
      nextInternalSeq: patch.tail.nextInternalSeq,
      disabledSystems: patch.tail.disabledSystems,
      tasks: JSON.parse(JSON.stringify(patch.tail.tasks)),
      rng: JSON.parse(JSON.stringify(patch.tail.rng)),
      systems: JSON.parse(JSON.stringify(patch.tail.systems)),
      internalInputs: JSON.parse(JSON.stringify(patch.tail.internalInputs)),
    };

    let computedNextHash: string;
    let stagedDigests: Map<number, { entity: SerializedEntity; json: string; hash: string }> | undefined;
    let stagedBucketHashes: Map<number, string> | undefined;
    let stagedBoardObj: Record<string, Json> | undefined;
    let stagedBoardJson: string | undefined;
    let stagedWorldRootHash: string | undefined;

    const buildFullNextState = (): SessionState => {
      const merged = new Map<number, SerializedEntity>();
      if (this._incrementalHashing) {
        for (const [id, entry] of this._entityCache.entries()) {
          if (!removedIds.has(id)) merged.set(id, entry.entity);
        }
      } else {
        for (const ent of this.world.entities) {
          if (!this.world.isPendingRemoval(ent.id) && !removedIds.has(ent.id)) {
            merged.set(ent.id, lookupBaseEntity(ent.id)!);
          }
        }
      }
      for (const [id, ent] of entityMap.entries()) {
        merged.set(id, ent);
      }
      return {
        ...nonWorldNext,
        world: {
          version: '1.0',
          timestamp: 0,
          nextEntityId: patch.tail.nextEntityId,
          blackboard: board,
          entities: Array.from(merged.values()).sort((a, b) => a.id - b.id),
        } as unknown as Json,
      };
    };

    if (this._incrementalHashing) {
      try {
        stagedDigests = new Map();
        const dirtyBuckets = new Set<number>();
        for (const id of removedIds) {
          dirtyBuckets.add(Math.floor(id / this._hashBucketSize));
        }
        for (const id of touchedIds) {
          const digest = this._digestSerializedEntity(entityMap.get(id)!, activeLimits);
          stagedDigests.set(id, digest);
          dirtyBuckets.add(Math.floor(id / this._hashBucketSize));
        }
        const overlayLookup = (id: number): { hash: string } | undefined => {
          if (removedIds.has(id)) return undefined;
          const sd = stagedDigests!.get(id);
          if (sd) return sd;
          return this._entityCache.get(id);
        };
        stagedBucketHashes = new Map(this._bucketHashes);
        for (const bId of dirtyBuckets) {
          const baseId = bId * this._hashBucketSize;
          const endId = baseId + this._hashBucketSize;
          let payload = '';
          let count = 0;
          for (let id = baseId; id < endId; id++) {
            const entry = overlayLookup(id);
            if (!entry) continue;
            if (count > 0) payload += '\n';
            payload += id + ':' + entry.hash;
            count++;
          }
          if (count === 0) stagedBucketHashes.delete(bId);
          else stagedBucketHashes.set(bId, sha256(payload));
        }
        const boardChanged = boardSetMap.size > 0 || boardDeleteSet.size > 0;
        if (boardChanged) {
          const cb = canonicalizeJson(board, activeLimits);
          if (!cb.ok) return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: cb.message };
          const bs = canonicalStringify(cb.value, activeLimits);
          if (!bs.ok) return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: bs.message };
          stagedBoardObj = cb.value as Record<string, Json>;
          stagedBoardJson = bs.value;
        } else {
          stagedBoardObj = this._cachedBlackboardObj;
          stagedBoardJson = this._cachedBlackboardJson;
        }
        stagedWorldRootHash = this._combineBucketRoot(
          stagedBucketHashes,
          patch.tail.nextEntityId,
          stagedBoardJson,
        );
        const hr = this._hashIncrementalBasis(
          this.manifestId,
          this.clock,
          nonWorldNext,
          stagedWorldRootHash,
          activeLimits,
        );
        if (!hr.ok) return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: hr.message };
        computedNextHash = hr.value;
      } catch (err: any) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: String(err?.message ?? err) };
      }
    } else {
      const nextState = buildFullNextState();
      const hashRes = canonicalHash(
        { hashSchema: 1, manifestId: this.manifestId, clock: this.clock, state: nextState },
        activeLimits,
      );
      if (!hashRes.ok) {
        return { ok: false, code: 'invalid_patch', needsCheckpoint: true, message: hashRes.message };
      }
      computedNextHash = hashRes.value;
    }

    if (computedNextHash !== patch.hash) {
      return {
        ok: false,
        code: 'hash_mismatch',
        needsCheckpoint: true,
        message: `Resulting state hash '${computedNextHash}' does not match patch hash '${patch.hash}'`,
      };
    }

    const nextState = nonWorldNext as SessionState;
    const hashRes = { ok: true as const, value: computedNextHash };

    // 외과적 경로 가능 여부 판별 (변경 엔티티 비율 <= 50% && registry가 deserializeComponent 지원)
    const reg = this._serializer.registry as
      | (ComponentSerializerLookup & { deserializeComponent?: (type: string, data: Record<string, unknown>) => any })
      | undefined;
    const totalChanged = touchedIds.size + removedIds.size;
    const canSurgical =
      (totalChanged === 0 || (reg !== undefined && typeof reg.deserializeComponent === 'function')) &&
      totalChanged <= Math.max(8, Math.floor(baseEntityCount * 0.5));

    if (!canSurgical) {
      const fullNextState = buildFullNextState();
      const syntheticCheckpoint: Checkpoint = {
        format: 1,
        hashSchema: 1,
        manifestId: this.manifestId,
        clock: this.clock,
        state: fullNextState,
        stateHash: hashRes.value,
        ingress: {
          receiptWindow: this._exportReceiptWindow(),
          future: this._futureInputs.filter((input) => input.tick > patch.tick).sort(compareInputs),
        },
        hostResume: {
          roundingErrorUs: this._roundingErrorUs,
          remainderUs: this._remainderUs,
          paused: this._paused,
          speed: this._speed,
        },
      };
      const restored = this.restoreCheckpoint(syntheticCheckpoint, { restoreHostResume: false });
      if (!restored.ok) {
        return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: restored.message };
      }
      return { ok: true, status: 'applied', tick: patch.tick, hash: hashRes.value };
    }

    // ── 외과적 패치 스테이징 & 원자적 적용 ──
    this._busy = true;
    try {
      // 1. tasks / rng / disabled / codecs / internalInputs 검증
      const scratchTasks = new DeterministicTaskScheduler({ limits: activeLimits });
      for (const name of this._getRegisteredTaskHandlers()) scratchTasks.registerHandler(name, () => {});
      const taskStage = scratchTasks.importState({ nextTaskId: nextState.nextTaskId, tasks: nextState.tasks });
      if (!taskStage.ok) {
        return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: taskStage.message };
      }
      const scratchRng = new RngStreamManager(this.rng.rootSeed, []);
      const rngStage = scratchRng.importState(nextState.rng);
      if (!rngStage.ok) {
        return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: rngStage.message };
      }
      if (!nextState.rng.default || nextState.tasks.some((t) => t.dueTick <= nextState.tick)) {
        return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: 'Missing default stream or expired task' };
      }
      const disabled = nextState.disabledSystems;
      if (!Array.isArray(disabled) || disabled.some((id, idx) => !this._systemsById.has(id) || (idx > 0 && compareCodePoint(disabled[idx - 1], id) >= 0))) {
        return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: 'Invalid disabled system IDs' };
      }
      const systemsState = nextState.systems;
      if (!systemsState || typeof systemsState !== 'object' || Array.isArray(systemsState) || Object.keys(systemsState).length !== this._codecsBySystemId.size) {
        return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: 'Invalid systems codec state' };
      }
      for (const [sysId, codec] of this._codecsBySystemId.entries()) {
        if (!Object.prototype.hasOwnProperty.call(systemsState, sysId)) {
          return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: `Missing codec state for '${sysId}'` };
        }
        if (codec.validateState) {
          const verdict = codec.validateState(JSON.parse(JSON.stringify(systemsState[sysId])));
          if (verdict !== true) {
            return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: typeof verdict === 'string' ? verdict : `Codec validation failed for '${sysId}'` };
          }
        }
      }
      const nextSeq = nextState.nextInternalSeq;
      if (!Number.isSafeInteger(nextSeq) || nextSeq < 1) {
        return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: 'Invalid internal sequence counter' };
      }
      const internalSeqs = new Set<number>();
      for (const i of nextState.internalInputs) {
        if (!i || !validActor(i.actor) || !this._commands.has(i.type) || !Number.isSafeInteger(i.seq) || i.seq < 1 || i.seq >= nextSeq || !Number.isSafeInteger(i.tick) || i.tick <= nextState.tick || i.payload === undefined || internalSeqs.has(i.seq)) {
          return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: 'Invalid internal input' };
        }
        internalSeqs.add(i.seq);
      }

      // 2. 변경된 K개 엔티티만 역직렬화 + 라운드트립 일치 검증
      const replacedEntities: Entity[] = [];
      for (const id of touchedIds) {
        const spec = entityMap.get(id)!;
        const ent = new Entity(spec.tags, id);
        for (const compData of spec.components) {
          const comp = reg!.deserializeComponent!(compData.type, compData.data);
          if (!comp) {
            return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: `Unknown component '${compData.type}' on entity ${id}` };
          }
          const roundTrip = reg!.serializeComponent(comp);
          if (!roundTrip || roundTrip.type !== compData.type) {
            return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: `Lossy component '${compData.type}' on entity ${id}` };
          }
          const normalizedRoundTrip = stripUndefinedStrict(roundTrip.data);
          const expectedJson = canonicalStringify(compData.data, activeLimits);
          const actualJson = canonicalStringify(normalizedRoundTrip, activeLimits);
          if (!expectedJson.ok || !actualJson.ok || expectedJson.value !== actualJson.value) {
            return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: `Component round-trip mismatch for '${compData.type}' on entity ${id}` };
          }
          ent.add(comp);
        }
        replacedEntities.push(ent);
      }

      // 3. 코덱 백업 후 무알림 외과적 월드 변경 + 코덱 임포트 + 파생 캐시 재구성
      const previous = new Map<string, Json>();
      for (const [id, codec] of this._codecsBySystemId) {
        const backup = canonicalizeJson(codec.exportState(), activeLimits);
        if (!backup.ok) {
          return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: backup.message };
        }
        previous.set(id, backup.value);
      }

      const revertWorld = this.world._applySurgicalChanges({
        removedIds: Array.from(removedIds),
        replacedEntities,
        boardSet: Array.from(boardSetMap.entries()),
        boardDelete: Array.from(boardDeleteSet),
        nextEntityId: patch.tail.nextEntityId,
      });

      const undo: Array<() => void> = [];
      try {
        for (const [id, codec] of this._codecsBySystemId) {
          undo.push(() => codec.importState(previous.get(id)));
          codec.importState(JSON.parse(JSON.stringify(systemsState[id])));
        }
        for (const [id, codec] of this._codecsBySystemId) {
          const val = canonicalizeJson(codec.exportState(), activeLimits);
          if (!val.ok || JSON.stringify(val.value) !== JSON.stringify(systemsState[id])) {
            throw new Error('Lossy codec: ' + id);
          }
        }
        this._rebuildDerivedSystems();
      } catch (error) {
        revertWorld();
        for (const rollback of undo.reverse()) {
          try { rollback(); } catch (failure) {
            this._faulted = true;
            this._lastError = 'Codec rollback failed: ' + String(failure);
          }
        }
        return { ok: false, code: 'restore_failed', needsCheckpoint: true, message: String(error) };
      }

      const disabledSet = new Set(disabled);
      for (const [id, entry] of this._systemsById) entry.system.enabled = !disabledSet.has(id);
      this._tasks.importState(scratchTasks.exportState());
      this.rng.importState(nextState.rng);
      this._tick = nextState.tick;
      this._futureInputs = this._futureInputs.filter((input) => input.tick > patch.tick).sort(compareInputs);
      this._internalInputs = nextState.internalInputs;
      this._internalSeq = nextSeq;
      this.world.scheduler.clear();
      this._systemQueryCache.clear();
      this._queryStructureVersion = -1;
      if (this._incrementalHashing && stagedDigests && stagedBucketHashes && stagedWorldRootHash !== undefined) {
        for (const id of removedIds) this._entityCache.delete(id);
        for (const [id, digest] of stagedDigests.entries()) this._entityCache.set(id, digest);
        this._bucketHashes = stagedBucketHashes;
        this._cachedBlackboardObj = stagedBoardObj!;
        this._cachedBlackboardJson = stagedBoardJson!;
        this._cachedWorldRootHash = stagedWorldRootHash;
        this._lastFlushedNextEntityId = patch.tail.nextEntityId;
        this._dirtyEntityIds.clear();
        this._removedSinceFlush.clear();
        this._dirtyAllEntities = false;
        this._dirtyBlackboard = false;
      }
      this._faulted = false;
      this._lastError = undefined;
      this._generation += 1;
      this._suppressDirtyTracking = true;
      try { this.world.notifyChange({ type: 'snapshot_restored' }); } catch {
        // Observer failure cannot roll back an already committed restore.
      } finally {
        this._suppressDirtyTracking = false;
      }
      return { ok: true, status: 'applied', tick: patch.tick, hash: hashRes.value };
    } finally {
      this._busy = false;
    }
  }

  /**
   * 체크포인트(객체 또는 JSON 문자열)를 검증·격리 스테이징한 뒤 원자적으로 복원한다.
   * 어떤 단계에서든 실패하면 기존 세션 상태, 월드, 리스너를 단 하나도 변경하지 않는다.
   */
  restoreCheckpoint(
    checkpointOrJson: Checkpoint | string,
    options?: { restoreHostResume?: boolean },
  ): SessionResult {
    if (this._busy) return { ok: false, code: 'invalid_checkpoint', message: 'Restore requires a tick boundary' };
    this._busy = true;
    try {
      return this._restoreCheckpoint(checkpointOrJson, options);
    } catch (error) {
      return { ok: false, code: 'invalid_checkpoint', message: String(error) };
    } finally {
      this._busy = false;
    }
  }

  private _restoreCheckpoint(
    checkpointOrJson: Checkpoint | string,
    options?: { restoreHostResume?: boolean },
  ): SessionResult {
    // 1. 파싱 및 경계·금지 키 검증
    const parsedRes =
      typeof checkpointOrJson === 'string'
        ? parseCanonicalJson(checkpointOrJson, this._limits)
        : canonicalizeJson(checkpointOrJson, this._limits);

    if (!parsedRes.ok) {
      return {
        ok: false,
        code: 'invalid_checkpoint',
        path: parsedRes.path,
        message: parsedRes.message,
      };
    }

    const cp = parsedRes.value as unknown as Checkpoint;
    const encoded = canonicalStringify(cp, this._limits);
    if (!encoded.ok) return { ok: false, code: 'invalid_checkpoint', message: encoded.message };
    if (!cp || typeof cp !== 'object' || Array.isArray(cp)) {
      return { ok: false, code: 'invalid_checkpoint', path: '$', message: 'Checkpoint must be an object' };
    }

    if (cp.format !== 1) {
      return {
        ok: false,
        code: 'invalid_checkpoint',
        path: '$.format',
        message: `Unsupported checkpoint format '${String(cp.format)}'`,
      };
    }

    if (cp.hashSchema !== 1) {
      return {
        ok: false,
        code: 'invalid_checkpoint',
        path: '$.hashSchema',
        message: `Unsupported hashSchema '${String(cp.hashSchema)}'`,
      };
    }

    if (cp.manifestId !== this.manifestId) {
      return {
        ok: false,
        code: 'manifest_mismatch',
        path: '$.manifestId',
        message: `Manifest mismatch: expected '${this.manifestId}', got '${String(cp.manifestId)}'`,
      };
    }

    if (!cp.clock || !clocksEqual(cp.clock, this.clock)) {
      return {
        ok: false,
        code: 'clock_mismatch',
        path: '$.clock',
        message: 'Checkpoint clock does not match session clock',
      };
    }

    if (!cp.state || typeof cp.state !== 'object' || Array.isArray(cp.state)) {
      return { ok: false, code: 'invalid_checkpoint', path: '$.state', message: 'Checkpoint state must be an object' };
    }

    if (!Number.isSafeInteger(cp.state.tick) || cp.state.tick < 0) {
      return { ok: false, code: 'invalid_checkpoint', path: '$.state.tick', message: 'Invalid state.tick' };
    }

    // 2. 해시 무결성 검증 (mutation 전!)
    const expectedHashRes = this._incrementalHashing
      ? this._hashStateObject(cp.manifestId, cp.clock, cp.state, this._limits)
      : canonicalHash(
          {
            hashSchema: cp.hashSchema,
            manifestId: cp.manifestId,
            clock: cp.clock,
            state: cp.state,
          },
          this._limits,
        );
    if (!expectedHashRes.ok) {
      return {
        ok: false,
        code: 'invalid_checkpoint',
        path: expectedHashRes.path,
        message: expectedHashRes.message,
      };
    }
    if (typeof cp.stateHash !== 'string' || expectedHashRes.value !== cp.stateHash) {
      return {
        ok: false,
        code: 'hash_mismatch',
        path: '$.stateHash',
        message: `Checkpoint stateHash mismatch: expected '${expectedHashRes.value}', got '${String(cp.stateHash)}'`,
      };
    }

    // 3. 격리 스테이징: World, Tasks, RNG, System Codecs, Ingress 검증
    const invalid = (message: string): SessionResult => ({ ok: false, code: 'invalid_checkpoint', message });
    const raw = cp.state.world as unknown as SerializedWorld;
    if (!Array.isArray(raw?.entities) || !Number.isSafeInteger(raw.nextEntityId) ||
        raw.entities.some(e => !Number.isSafeInteger(e.id) || e.id < 0 || e.id >= raw.nextEntityId! ||
          !Array.isArray(e.tags) || e.tags.some(t => typeof t !== 'string') || !Array.isArray(e.components))) {
      return invalid('Invalid entity or allocator');
    }
    const scratchWorld = new World<Events>({ random: new SeededRandom(0), componentRegistry: this._serializer.registry });
    try {
      this._serializer.deserialize(cp.state.world as unknown as SerializedWorld, scratchWorld, {
        clearWorld: true,
      });
    } catch (err: any) {
      return {
        ok: false,
        code: 'invalid_checkpoint',
        path: '$.state.world',
        message: `Failed to stage world deserialization: ${err?.message ?? String(err)}`,
      };
    }

    const scratchTasks = new DeterministicTaskScheduler({ limits: this._limits });
    for (const name of this._getRegisteredTaskHandlers()) {
      scratchTasks.registerHandler(name, () => {});
    }
    const taskStage = scratchTasks.importState({
      nextTaskId: cp.state.nextTaskId,
      tasks: cp.state.tasks,
    });
    if (!taskStage.ok) {
      return {
        ok: false,
        code: 'invalid_checkpoint',
        path: taskStage.path,
        message: taskStage.message,
      };
    }

    const scratchRng = new RngStreamManager(this.rng.rootSeed, []);
    const rngStage = scratchRng.importState(cp.state.rng);
    if (!rngStage.ok) {
      return {
        ok: false,
        code: 'invalid_checkpoint',
        path: rngStage.path,
        message: rngStage.message,
      };
    }

    // 시스템 코덱 사전 검증
    if (!cp.state.rng.default || cp.state.tasks.some(task => task.dueTick <= cp.state.tick)) {
      return invalid('Missing default stream or expired task');
    }
    const disabled = cp.state.disabledSystems;
    if (!Array.isArray(disabled) || disabled.some((id, index) => !this._systemsById.has(id) ||
        (index > 0 && compareCodePoint(disabled[index - 1], id) >= 0))) return invalid('Invalid disabled system IDs');
    const systemsState = cp.state.systems;
    if (!systemsState || typeof systemsState !== 'object' || Array.isArray(systemsState)) {
      return { ok: false, code: 'codec_error', path: '$.state.systems', message: 'state.systems must be a record' };
    }
    for (const [sysId, codec] of this._codecsBySystemId.entries()) {
      if (!Object.prototype.hasOwnProperty.call(systemsState, sysId)) {
        return {
          ok: false,
          code: 'codec_error',
          path: `$.state.systems.${sysId}`,
          message: `Missing codec state for system '${sysId}'`,
        };
      }
      if (codec.validateState) {
        let verdict: true | string;
        try {
          verdict = codec.validateState(JSON.parse(JSON.stringify(systemsState[sysId])));
        } catch (error) {
          return { ok: false, code: 'codec_error', message: String(error) };
        }
        if (verdict !== true) {
          return {
            ok: false,
            code: 'codec_error',
            path: `$.state.systems.${sysId}`,
            message: typeof verdict === 'string' ? verdict : `Codec validation failed for '${sysId}'`,
          };
        }
      }
    }

    // Ingress 검증
    if (!cp.ingress || typeof cp.ingress !== 'object' || !Array.isArray(cp.ingress.future)) {
      return { ok: false, code: 'invalid_checkpoint', path: '$.ingress', message: 'Invalid ingress structure' };
    }

    const stagedReceiptWindow = new Map<string, { minSeq: number; entries: Map<number, string> }>();
    const rawWin = cp.ingress.receiptWindow;
    if (!rawWin || typeof rawWin !== 'object' || Array.isArray(rawWin)) {
      return { ok: false, code: 'invalid_checkpoint', path: '$.ingress.receiptWindow', message: 'Invalid receiptWindow' };
    }
    for (const [actor, rec] of Object.entries(rawWin)) {
      if (!rec || typeof rec !== 'object' || !validActor(actor) || !Number.isSafeInteger(rec.minSeq) || rec.minSeq < 0 ||
          !Array.isArray(rec.entries) || rec.entries.length > this._maxReceiptsPerActor) {
        return {
          ok: false,
          code: 'invalid_checkpoint',
          path: `$.ingress.receiptWindow.${actor}`,
          message: `Invalid receiptWindow entry for actor '${actor}'`,
        };
      }
      const map = new Map<number, string>();
      for (const e of rec.entries) {
        if (!e || !Number.isSafeInteger(e.seq) || e.seq < rec.minSeq || map.has(e.seq) ||
            typeof e.digest !== 'string' || !/^[a-f0-9]{64}$/.test(e.digest)) {
          return {
            ok: false,
            code: 'invalid_checkpoint',
            path: `$.ingress.receiptWindow.${actor}`,
            message: `Invalid receipt entry for actor '${actor}'`,
          };
        }
        map.set(e.seq, e.digest);
      }
      stagedReceiptWindow.set(actor, { minSeq: rec.minSeq, entries: map });
    }

    if (!Array.isArray(cp.state.internalInputs)) {
      return {
        ok: false,
        code: 'invalid_checkpoint',
        path: '$.state.internalInputs',
        message: 'state.internalInputs must be an array',
      };
    }

    const resume = cp.hostResume;
    if (resume !== undefined && (!resume || !Number.isSafeInteger(resume.remainderUs) || resume.remainderUs < 0 ||
        !Number.isFinite(resume.speed) || resume.speed < 0 || typeof resume.paused !== 'boolean' ||
        (resume.roundingErrorUs !== undefined && (!Number.isFinite(resume.roundingErrorUs) ||
          Math.abs(resume.roundingErrorUs) > 0.5)))) return invalid('Invalid host resume state');

    const validInput = (i: Input) => i && validActor(i.actor) && this._commands.has(i.type) &&
      Number.isSafeInteger(i.seq) && i.seq >= 0 && Number.isSafeInteger(i.tick) && i.tick > cp.state.tick &&
      i.payload !== undefined;
    const externalKeys = new Set<string>();
    for (const i of cp.ingress.future) {
      if (!validInput(i) || i.tick - cp.state.tick > this._maxFutureTicks) return invalid('Invalid future input');
      const key = JSON.stringify([i.actor, i.seq]);
      const win = stagedReceiptWindow.get(i.actor);
      const digest = canonicalHash(i, this._limits);
      // A far-future command can outlive its receipt in a small rolling window.
      if (externalKeys.has(key) || !win || !digest.ok ||
          (i.seq >= win.minSeq && win.entries.get(i.seq) !== digest.value)) return invalid('Invalid future receipt');
      externalKeys.add(key);
    }
    const internalSeqs = new Set<number>();
    const nextSeq = cp.state.nextInternalSeq;
    if (!Number.isSafeInteger(nextSeq) || nextSeq < 1) return invalid('Invalid internal sequence counter');
    for (const i of cp.state.internalInputs) {
      if (!validInput(i) || i.seq < 1 || i.seq >= nextSeq || internalSeqs.has(i.seq)) return invalid('Invalid internal input');
      internalSeqs.add(i.seq);
    }

    // Round-trip the staged data before binding any live objects. A matching wire hash
    // alone cannot detect an unknown component silently skipped by a reader.
    const tasks = scratchTasks.exportState();
    const stagedState: SessionState = {
      tick: cp.state.tick,
      world: this._serializeWorld(scratchWorld),
      ...tasks,
      rng: scratchRng.exportState(),
      systems: systemsState,
      disabledSystems: disabled,
      nextInternalSeq: nextSeq,
      internalInputs: [...cp.state.internalInputs].sort(compareInputs),
    };
    const staged = this._incrementalHashing
      ? this._hashStateObject(this.manifestId, this.clock, stagedState, this._limits)
      : canonicalHash({
          hashSchema: cp.hashSchema, manifestId: this.manifestId, clock: this.clock,
          state: stagedState,
        }, this._limits);
    if (!staged.ok || staged.value !== cp.stateHash || Object.keys(systemsState).length !== this._codecsBySystemId.size) {
      return invalid('Checkpoint failed staged round trip');
    }

    // Codecs such as TurnSystem resolve entity IDs via the existing World reference.
    // Bind the staged data silently, restoring the original objects on failure.
    const undo: Array<() => void> = [];
    const previous = new Map<string, Json>();
    for (const [id, codec] of this._codecsBySystemId) {
      const backup = canonicalizeJson(codec.exportState(), this._limits);
      if (!backup.ok) return { ok: false, code: 'codec_error', message: backup.message };
      previous.set(id, backup.value);
    }
    this.world._swapSnapshot(scratchWorld);
    try {
      for (const [id, codec] of this._codecsBySystemId) {
        undo.push(() => codec.importState(previous.get(id)));
        codec.importState(JSON.parse(JSON.stringify(systemsState[id])));
      }
      for (const [id, codec] of this._codecsBySystemId) {
        const value = canonicalizeJson(codec.exportState(), this._limits);
        if (!value.ok || JSON.stringify(value.value) !== JSON.stringify(systemsState[id])) {
          throw new Error('Lossy codec: ' + id);
        }
      }
      this._rebuildDerivedSystems();
    } catch (error) {
      this.world._swapSnapshot(scratchWorld);
      for (const rollback of undo.reverse()) {
        try { rollback(); } catch (failure) {
          this._faulted = true;
          this._lastError = 'Codec rollback failed: ' + String(failure);
        }
      }
      return { ok: false, code: 'codec_error', message: String(error) };
    }

    const disabledSet = new Set(disabled);
    for (const [id, entry] of this._systemsById) entry.system.enabled = !disabledSet.has(id);
    this._tasks.importState(tasks);
    this.rng.importState(cp.state.rng);
    this._tick = cp.state.tick;
    this._receiptWindow = stagedReceiptWindow;
    this._futureInputs = cp.ingress.future;
    this._internalInputs = cp.state.internalInputs;
    this._internalSeq = nextSeq;
    if (options?.restoreHostResume !== false && resume) {
      this._roundingErrorUs = resume.roundingErrorUs ?? 0;
      this._remainderUs = resume.remainderUs;
      this._paused = resume.paused;
      this._speed = resume.speed;
    }
    scratchWorld.destroy();
    this.world.scheduler.clear();
    this._systemQueryCache.clear();
    this._queryStructureVersion = -1;
    if (this._incrementalHashing) {
      this._dirtyAllEntities = true;
      this._dirtyBlackboard = true;
      this._dirtyEntityIds.clear();
      this._removedSinceFlush.clear();
      this._entityCache.clear();
      this._bucketHashes.clear();
      this._lastFlushedNextEntityId = -1;
    }
    this._faulted = false;
    this._lastError = undefined;
    this._generation += 1;
    try { this.world.notifyChange({ type: 'snapshot_restored' }); } catch {
      // Observer failure cannot roll back an already committed restore.
    }

    return { ok: true };
  }

  private _executeSingleTick(): SessionResult<SessionStepOutcome> {
    if (this._busy || this._tick >= Number.MAX_SAFE_INTEGER) {
      return { ok: false, code: 'system_error', message: 'Reentrant step or exhausted tick counter' };
    }
    this._busy = true;
    try {
      return this._runTick();
    } finally {
      this._busy = false;
    }
  }

  private _runTick(): SessionResult<SessionStepOutcome> {
    const nextTick = this._tick + 1;
    const prevTick = this._tick;

    // 1. Seal(t+1): 이번 틱에 실행할 외부/내부 입력 분리 및 결정론적 정렬
    const dueExternal: Input<ActionPayloadMap>[] = [];
    const remainingExternal: Input<ActionPayloadMap>[] = [];
    for (const inp of this._futureInputs) {
      if (inp.tick === nextTick) {
        dueExternal.push(inp);
      } else {
        remainingExternal.push(inp);
      }
    }
    this._futureInputs = remainingExternal;

    const dueInternal: Input<ActionPayloadMap>[] = [];
    const remainingInternal: Input<ActionPayloadMap>[] = [];
    for (const inp of this._internalInputs) {
      if (inp.tick === nextTick) {
        dueInternal.push(inp);
      } else {
        remainingInternal.push(inp);
      }
    }
    this._internalInputs = remainingInternal;

    const sealed = [...dueExternal, ...dueInternal].sort(compareInputs);

    // 임시 틱 진입 (실패 시 faulted 전환)
    this._tick = nextTick;
    this._stagedFacts = [];
    let executedInputs = 0;
    let rejectedInputs = 0;

    try {
      this.world.flushRemovals();

      // 2. Commands
      for (const inp of sealed) {
        const def = this._commands.get(inp.type);
        if (!def) {
          rejectedInputs++;
          continue;
        }
        const ctx = this._createCommandContext(inp.actor, inp.seq);
        if (def.validator) {
          const valid = def.validator(inp.payload, ctx);
          if (valid !== true) {
            rejectedInputs++;
            continue;
          }
        }
        def.handler(inp.payload, ctx);
        executedInputs++;
      }

      this.world.flushRemovals();

      // 3. Timers (DeterministicTaskScheduler)
      const taskRes = this._tasks.runDueTasks(nextTick);
      if (!taskRes.ok) {
        this._stagedFacts = [];
        this._faulted = true;
        this._lastError = taskRes.message;
        this._tick = prevTick;
        return {
          ok: false,
          code: 'task_error',
          message: taskRes.message,
        };
      }

      this.world.flushRemovals();

      // 4. Phases: decision -> resolve -> movement -> index
      const delta = this.clock.mode === 'realtime' ? this.clock.stepUs / 1000 : 1;
      const mode = this.clock.mode;

      for (const phase of PHASE_ORDER) {
        const phaseSpecs = this.graph.byPhase[phase];
        if (phaseSpecs.length > 0) {
          const allowedIds = this._phaseStructuralIsolation
            ? new Set(
                this.world.entities
                  .filter((ent) => !this.world.isPendingRemoval(ent.id))
                  .map((ent) => ent.id),
              )
            : undefined;
          for (const spec of phaseSpecs) {
            const entry = this._systemsById.get(spec.id)!;
            if (!entry.system.enabled) continue;
            const entities = this._queryEntitiesSorted(spec.id, entry.system, allowedIds);
            entry.system.update(entities, delta, mode);
          }
        }
        // 구조 변경은 단계 경계에서 반영
        this.world.flushRemovals();
      }

      const stateHash = this.computeStateHash();
      const committedFacts = this._stagedFacts.length > 0 ? Object.freeze([...this._stagedFacts]) : undefined;
      this._stagedFacts = [];

      if (committedFacts && this._factListeners.size > 0) {
        for (const listener of Array.from(this._factListeners)) {
          try {
            listener(committedFacts);
          } catch {
            // 옵저버 예외는 이미 확정된 시뮬레이션에 영향을 주지 않는다.
          }
        }
      }

      const outcome: SessionStepOutcome = {
        tick: nextTick,
        stateHash,
        executedInputs,
        rejectedInputs,
        executedTasks: taskRes.executedCount,
        ...(committedFacts ? { facts: committedFacts } : {}),
      };
      return {
        ok: true,
        value: outcome,
      };
    } catch (err: any) {
      this._stagedFacts = [];
      this._faulted = true;
      this._lastError = err?.message ?? String(err);
      this._tick = prevTick;
      return {
        ok: false,
        code: 'system_error',
        message: this._lastError ?? 'Unhandled simulation error',
      };
    }
  }

  private _queryEntitiesSorted(
    systemId: string,
    system: System<Events>,
    allowedIds?: Set<number>,
  ): Entity[] {
    if (allowedIds) {
      const list: Entity[] = [];
      for (const ent of this.world.entities) {
        if (!allowedIds.has(ent.id) || this.world.isPendingRemoval(ent.id)) continue;
        if (system.query.length === 0 || ent.hasAll(system.query)) {
          list.push(ent);
        }
      }
      list.sort((a, b) => a.id - b.id);
      return list;
    }

    const ver = this.world.structureVersion;
    if (this._queryStructureVersion !== ver) {
      this._systemQueryCache.clear();
      this._queryStructureVersion = ver;
    }

    let cached = this._systemQueryCache.get(systemId);
    if (!cached) {
      cached = [];
      for (const ent of this.world.entities) {
        if (this.world.isPendingRemoval(ent.id)) continue;
        if (system.query.length === 0 || ent.hasAll(system.query)) {
          cached.push(ent);
        }
      }
      cached.sort((a, b) => a.id - b.id);
      this._systemQueryCache.set(systemId, cached);
    }

    // 삭제 대기 엔티티는 즉시 표적에서 제외
    const pendingSize = (this.world as any)._pendingRemove?.size ?? 0;
    if (pendingSize === 0) return cached;
    return cached.filter((ent) => !this.world.isPendingRemoval(ent.id));
  }

  private _exportReceiptWindow(): ReceiptWindowState {
    const receiptWindow: ReceiptWindowState = {};
    for (const actor of Array.from(this._receiptWindow.keys()).sort(compareCodePoint)) {
      const win = this._receiptWindow.get(actor)!;
      const entries: ReceiptEntry[] = Array.from(win.entries.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([seq, digest]) => ({ seq, digest }));
      receiptWindow[actor] = {
        minSeq: win.minSeq,
        entries,
      };
    }
    return receiptWindow;
  }

  private _rebuildDerivedSystems(): void {
    for (const spec of this.graph.ordered) {
      const entry = this._systemsById.get(spec.id)!;
      const hasDerivedHook =
        typeof entry.rebuildDerived === 'function' ||
        typeof (entry.system as any).rebuildDerivedState === 'function';
      if (spec.state !== 'derived' && !hasDerivedHook) continue;
      const entities = this._queryEntitiesSorted(spec.id, entry.system);
      if (typeof entry.rebuildDerived === 'function') {
        entry.rebuildDerived(this.world, entities);
      } else if (typeof (entry.system as any).rebuildDerivedState === 'function') {
        (entry.system as any).rebuildDerivedState(entities);
      }
    }
  }

  private _createCommandContext(actor: string, seq: number): CommandContext<C, Events> {
    return {
      world: this.world,
      tick: this._tick,
      actor,
      seq,
      clock: this.clock,
      rng: (streamName = 'default') => this.rng.stream(streamName),
      scheduleTicks: (delayTicks, handler, args = null, options) =>
        this.scheduleTicks(delayTicks, handler, args, options),
      scheduleDelayUs: (delayUs, handler, args = null, options) =>
        this.scheduleDelayUs(delayUs, handler, args, options),
      enqueueInternal: (type, payload, targetTick, internalActor = '__internal__') => {
        const scheduledTick = targetTick ?? this._tick + 1;
        if (!Number.isSafeInteger(scheduledTick) || !validActor(internalActor) ||
            !this._commands.has(type) || this._internalSeq >= Number.MAX_SAFE_INTEGER) {
          return { ok: false, code: 'invalid_input', message: 'Invalid internal command or sequence' };
        }
        if (scheduledTick <= this._tick) {
          return {
            ok: false,
            code: 'late_input',
            path: '$.tick',
            message: `Internal input must target a future tick (> ${this._tick}), got ${scheduledTick}`,
          };
        }
        const canonPayload = canonicalizeJson(payload, this._limits);
        if (!canonPayload.ok) {
          return {
            ok: false,
            code: 'invalid_input',
            path: canonPayload.path,
            message: canonPayload.message,
          };
        }
        this._internalInputs.push({
          type,
          payload: canonPayload.value,
          actor: internalActor,
          seq: this._internalSeq++,
          tick: scheduledTick,
        });
        return { ok: true };
      },
      emitFact: (type, payload = null) => this.emitFact(type, payload),
      edit: (entityId, type, mutator) => this.edit(entityId, type, mutator),
    };
  }

  private _serializeWorld(world: World<Events>, canonicalize: boolean = true): Json {
    if (world.scheduler.activeCount) throw new Error('Use session tasks instead of world callbacks');
    const boardRaw = world.blackboard.toRecord();
    let boardValue: Json;
    if (canonicalize) {
      const board = canonicalizeJson(boardRaw, this._limits);
      if (!board.ok) throw new Error(board.message);
      boardValue = board.value;
    } else {
      boardValue = boardRaw as Json;
    }
    const serializedWorld = this._serializer.serialize(world, { includePrngState: false, strictJson: true });
    const live = new Set(world.entities.filter(e => !world.isPendingRemoval(e.id)).map(e => e.id));
    if (!Number.isSafeInteger(world.nextEntityId) || serializedWorld.nextEntityId !== world.nextEntityId ||
        live.size !== serializedWorld.entities.length) throw new Error('Incomplete world or exhausted entity IDs');
    for (const e of serializedWorld.entities) {
      if (!Number.isSafeInteger(e.id) || e.id < 0 || e.id >= world.nextEntityId || !live.delete(e.id)) {
        throw new Error('Invalid or duplicate entity ID');
      }
      if (e.components.length !== world.getEntity(e.id)?.allComponents.length ||
          new Set(e.components.map(c => c.type)).size !== e.components.length) {
        throw new Error('Missing component codec for entity ' + e.id + '. Supply a complete session serializer.');
      }
    }
    // 비결정론적 wall-clock timestamp를 0으로 고정하여 체크포인트 해시 동일성 보장
    const deterministicWorld: SerializedWorld = {
      ...serializedWorld,
      timestamp: 0,
      blackboard: boardValue as Record<string, Json>,
      entities: [...serializedWorld.entities]
        .sort((a, b) => a.id - b.id)
        .map((e) => ({
          id: e.id,
          tags: [...e.tags].sort(compareCodePoint),
          components: [...e.components].sort((a, b) => compareCodePoint(a.type, b.type)),
        })),
    };

    if (!canonicalize) {
      return deterministicWorld as unknown as Json;
    }

    const canonWorld = canonicalizeJson(deterministicWorld, this._limits);
    if (!canonWorld.ok) {
      throw new Error(`[SimulationSession] Failed to canonicalize world: ${canonWorld.message}`);
    }

    return canonWorld.value;
  }

  private _buildStateSnapshot(canonicalizeWorld: boolean = true): SessionState {
    const taskState = this._tasks.exportState();
    const systems: Record<string, Json> = {};
    for (const sysId of Array.from(this._codecsBySystemId.keys()).sort(compareCodePoint)) {
      const codec = this._codecsBySystemId.get(sysId)!;
      const exported = canonicalizeJson(codec.exportState(), this._limits);
      if (!exported.ok) {
        throw new Error(`[SimulationSession] Codec '${codec.id}' exported non-canonical data: ${exported.message}`);
      }
      systems[sysId] = exported.value;
    }

    return {
      tick: this._tick,
      world: this._serializeWorld(this.world, canonicalizeWorld),
      nextTaskId: taskState.nextTaskId,
      tasks: taskState.tasks,
      rng: this.rng.exportState(),
      systems,
      disabledSystems: [...this._systemsById.keys()].filter(id => !this._systemsById.get(id)!.system.enabled).sort(compareCodePoint),
      nextInternalSeq: this._internalSeq,
      internalInputs: [...this._internalInputs]
        .sort(compareInputs)
        .map((i) => JSON.parse(JSON.stringify(i)) as Input<ActionPayloadMap>),
    };
  }

  private _getRegisteredTaskHandlers(): string[] {
    return this._tasks.handlerNames();
  }

  // ──────────────────────────────────────────────
  // 증분 버킷 머클 해싱 (incrementalHashing: true 전용)
  // ──────────────────────────────────────────────

  private _buildNonWorldState(): Omit<SessionState, 'world'> {
    const taskState = this._tasks.exportState();
    const systems: Record<string, Json> = {};
    for (const sysId of Array.from(this._codecsBySystemId.keys()).sort(compareCodePoint)) {
      const codec = this._codecsBySystemId.get(sysId)!;
      const exported = canonicalizeJson(codec.exportState(), this._limits);
      if (!exported.ok) {
        throw new Error(`[SimulationSession] Codec '${codec.id}' exported non-canonical data: ${exported.message}`);
      }
      systems[sysId] = exported.value;
    }
    return {
      tick: this._tick,
      nextTaskId: taskState.nextTaskId,
      tasks: taskState.tasks,
      rng: this.rng.exportState(),
      systems,
      disabledSystems: [...this._systemsById.keys()]
        .filter((id) => !this._systemsById.get(id)!.system.enabled)
        .sort(compareCodePoint),
      nextInternalSeq: this._internalSeq,
      internalInputs: [...this._internalInputs]
        .sort(compareInputs)
        .map((i) => JSON.parse(JSON.stringify(i)) as Input<ActionPayloadMap>),
    };
  }

  private _serializeSingleEntity(ent: Entity): SerializedEntity {
    const components: SerializedEntity['components'] = [];
    const reg = this._serializer.registry;
    for (const comp of ent.allComponents) {
      const serialized = reg?.serializeComponent(comp);
      if (!serialized) {
        throw new Error('Missing component codec for entity ' + ent.id + '. Supply a complete session serializer.');
      }
      components.push({
        type: serialized.type,
        data: stripUndefinedStrict(serialized.data) as Record<string, unknown>,
      });
    }
    if (components.length !== ent.allComponents.length) {
      throw new Error('Missing component codec for entity ' + ent.id + '. Supply a complete session serializer.');
    }
    components.sort((a, b) => compareCodePoint(a.type, b.type));
    const tags = Array.from(ent.tags).sort(compareCodePoint);
    return { id: ent.id, tags, components };
  }

  private _digestSerializedEntity(
    ent: SerializedEntity,
    limits?: CanonicalLimits,
  ): { entity: SerializedEntity; json: string; hash: string } {
    const normalized: SerializedEntity = {
      id: ent.id,
      tags: [...ent.tags].sort(compareCodePoint),
      components: [...ent.components].sort((a, b) => compareCodePoint(a.type, b.type)),
    };
    const jsonRes = canonicalStringify(normalized, limits ?? this._limits);
    if (!jsonRes.ok) {
      throw new Error(`[SimulationSession] Failed to canonicalize entity ${ent.id}: ${jsonRes.message}`);
    }
    const json = jsonRes.value;
    return {
      entity: Object.freeze(normalized) as SerializedEntity,
      json,
      hash: sha256(json),
    };
  }

  private _recomputeBucketHash(
    bucketId: number,
    cache: Map<number, { hash: string }>,
  ): string | undefined {
    const baseId = bucketId * this._hashBucketSize;
    const endId = baseId + this._hashBucketSize;
    // Scan only IDs inside the bucket range when cache is large? Better: collect matching keys cleanly.
    const items: Array<[number, string]> = [];
    if (cache.size <= this._hashBucketSize * 2) {
      for (const [id, entry] of cache.entries()) {
        if (id >= baseId && id < endId) items.push([id, entry.hash]);
      }
      items.sort((a, b) => a[0] - b[0]);
    } else {
      for (let id = baseId; id < endId; id++) {
        const entry = cache.get(id);
        if (entry) items.push([id, entry.hash]);
      }
    }
    if (items.length === 0) return undefined;
    let payload = '';
    for (let i = 0; i < items.length; i++) {
      if (i > 0) payload += '\n';
      payload += items[i][0] + ':' + items[i][1];
    }
    return sha256(payload);
  }

  private _combineBucketRoot(
    bucketHashes: Map<number, string>,
    nextEntityId: number,
    blackboardJson: string,
  ): string {
    const bucketIds = Array.from(bucketHashes.keys()).sort((a, b) => a - b);
    let payload = '';
    for (let i = 0; i < bucketIds.length; i++) {
      const bId = bucketIds[i];
      payload += 'b' + bId + ':' + bucketHashes.get(bId)! + '\n';
    }
    payload += 'next:' + nextEntityId + '\nbb:' + blackboardJson;
    return sha256(payload);
  }

  private _flushIncrementalCache(): void {
    if (this.world.scheduler.activeCount) {
      throw new Error('Use session tasks instead of world callbacks');
    }
    const dirtyBuckets = new Set<number>();
    let structureChanged = false;

    if (this._dirtyAllEntities) {
      this._entityCache.clear();
      this._bucketHashes.clear();
      const buckets = new Map<number, Array<[number, string]>>();
      for (const ent of this.world.entities) {
        if (this.world.isPendingRemoval(ent.id)) continue;
        const ser = this._serializeSingleEntity(ent);
        const digest = this._digestSerializedEntity(ser);
        this._entityCache.set(ent.id, digest);
        const bId = Math.floor(ent.id / this._hashBucketSize);
        let arr = buckets.get(bId);
        if (!arr) {
          arr = [];
          buckets.set(bId, arr);
        }
        arr.push([ent.id, digest.hash]);
      }
      for (const [bId, arr] of buckets.entries()) {
        arr.sort((a, b) => a[0] - b[0]);
        let payload = '';
        for (let i = 0; i < arr.length; i++) {
          if (i > 0) payload += '\n';
          payload += arr[i][0] + ':' + arr[i][1];
        }
        this._bucketHashes.set(bId, sha256(payload));
      }
      this._dirtyAllEntities = false;
      this._dirtyEntityIds.clear();
      this._removedSinceFlush.clear();
      structureChanged = true;
    } else if (this._dirtyEntityIds.size > 0 || this._removedSinceFlush.size > 0) {
      for (const id of this._removedSinceFlush) {
        this._dirtyEntityIds.add(id);
      }
      for (const id of this._dirtyEntityIds) {
        const bId = Math.floor(id / this._hashBucketSize);
        const ent = this.world.getEntity(id);
        if (!ent || this.world.isPendingRemoval(id)) {
          if (this._entityCache.delete(id)) {
            dirtyBuckets.add(bId);
            structureChanged = true;
          }
          continue;
        }
        const ser = this._serializeSingleEntity(ent);
        const digest = this._digestSerializedEntity(ser);
        const prev = this._entityCache.get(id);
        if (!prev || prev.hash !== digest.hash) {
          this._entityCache.set(id, digest);
          dirtyBuckets.add(bId);
          structureChanged = true;
        }
      }
      this._dirtyEntityIds.clear();
      this._removedSinceFlush.clear();

      for (const bId of dirtyBuckets) {
        const bh = this._recomputeBucketHash(bId, this._entityCache);
        if (bh === undefined) {
          this._bucketHashes.delete(bId);
        } else {
          this._bucketHashes.set(bId, bh);
        }
      }
    }

    if (this._dirtyBlackboard) {
      const rawBoard = this.world.blackboard.toRecord();
      const canonBoard = canonicalizeJson(rawBoard, this._limits);
      if (!canonBoard.ok) throw new Error(canonBoard.message);
      const boardJsonRes = canonicalStringify(canonBoard.value, this._limits);
      if (!boardJsonRes.ok) throw new Error(boardJsonRes.message);
      this._cachedBlackboardObj = canonBoard.value as Record<string, Json>;
      this._cachedBlackboardJson = boardJsonRes.value;
      this._dirtyBlackboard = false;
      structureChanged = true;
    }

    if (structureChanged || this._lastFlushedNextEntityId !== this.world.nextEntityId || !this._cachedWorldRootHash) {
      this._lastFlushedNextEntityId = this.world.nextEntityId;
      this._cachedWorldRootHash = this._combineBucketRoot(
        this._bucketHashes,
        this.world.nextEntityId,
        this._cachedBlackboardJson,
      );
    }
  }

  private _computeWorldRootFromSerialized(
    worldObj: SerializedWorld,
    limits?: CanonicalLimits,
  ): { ok: true; value: string } | { ok: false; message: string } {
    try {
      const buckets = new Map<number, Array<[number, string]>>();
      for (const ent of worldObj.entities ?? []) {
        const digest = this._digestSerializedEntity(ent, limits);
        const bId = Math.floor(ent.id / this._hashBucketSize);
        let arr = buckets.get(bId);
        if (!arr) {
          arr = [];
          buckets.set(bId, arr);
        }
        arr.push([ent.id, digest.hash]);
      }
      const bucketHashes = new Map<number, string>();
      for (const [bId, arr] of buckets.entries()) {
        arr.sort((a, b) => a[0] - b[0]);
        let payload = '';
        for (let i = 0; i < arr.length; i++) {
          if (i > 0) payload += '\n';
          payload += arr[i][0] + ':' + arr[i][1];
        }
        bucketHashes.set(bId, sha256(payload));
      }
      const boardRes = canonicalStringify(worldObj.blackboard ?? {}, limits);
      if (!boardRes.ok) return { ok: false, message: boardRes.message };
      const root = this._combineBucketRoot(bucketHashes, worldObj.nextEntityId ?? 0, boardRes.value);
      return { ok: true, value: root };
    } catch (err: any) {
      return { ok: false, message: String(err?.message ?? err) };
    }
  }

  private _hashIncrementalBasis(
    manifestId: string,
    clock: Clock,
    nonWorld: Omit<SessionState, 'world'>,
    worldRootHash: string,
    limits?: CanonicalLimits,
  ) {
    return canonicalHash(
      {
        hashSchema: 1,
        manifestId,
        clock,
        worldRootHash,
        tick: nonWorld.tick,
        nextTaskId: nonWorld.nextTaskId,
        tasks: nonWorld.tasks,
        rng: nonWorld.rng,
        systems: nonWorld.systems,
        disabledSystems: nonWorld.disabledSystems,
        nextInternalSeq: nonWorld.nextInternalSeq,
        internalInputs: nonWorld.internalInputs,
      },
      limits ?? this._limits,
    );
  }

  private _computeIncrementalStateHash(): string {
    this._flushIncrementalCache();
    const nonWorld = this._buildNonWorldState();
    const res = this._hashIncrementalBasis(
      this.manifestId,
      this.clock,
      nonWorld,
      this._cachedWorldRootHash,
      this._limits,
    );
    if (!res.ok) {
      throw new Error(`[SimulationSession] Failed to hash state: ${res.message}`);
    }
    return res.value;
  }

  private _captureIncrementalStateAndHash(): { stateHash: string; worldObj: SerializedWorld } {
    const stateHash = this._computeIncrementalStateHash();
    const sortedIds = Array.from(this._entityCache.keys()).sort((a, b) => a - b);
    const entities = new Array<SerializedEntity>(sortedIds.length);
    for (let i = 0; i < sortedIds.length; i++) {
      entities[i] = JSON.parse(this._entityCache.get(sortedIds[i])!.json) as SerializedEntity;
    }
    return {
      stateHash,
      worldObj: {
        version: '1.0',
        timestamp: 0,
        nextEntityId: this.world.nextEntityId,
        blackboard: JSON.parse(this._cachedBlackboardJson) as Record<string, Json>,
        entities,
      },
    };
  }
}

/**
 * `exportState()` / `importState()` 쌍을 가진 서브시스템을 `SystemStateCodec`으로 감싸는 1줄 헬퍼.
 */
export function createStateCodec<S>(
  id: string,
  target: { exportState(): S; importState(state: S): void },
  validateState?: (state: Json) => true | string,
): SystemStateCodec<Json> {
  return {
    id,
    exportState: () => target.exportState() as unknown as Json,
    importState: (state: Json) => target.importState(state as unknown as S),
    ...(validateState ? { validateState } : {}),
  };
}

/**
 * SimulationSession 생성 헬퍼 팩토리.
 */
export function createSimulationSession<
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
>(options: SimulationSessionOptions<C, Events>): SimulationSession<C, Events> {
  return new SimulationSession<C, Events>(options);
}
