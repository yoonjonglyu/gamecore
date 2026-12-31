/**
 * @module simulation/SimulationSession
 * P0 실행 계약(시계·단계·의존 그래프·입력 마감·직렬화 작업·이름별 난수·완전 체크포인트·격리 복원)을
 * 제공하는 선택형 결정론 시뮬레이션 세션 런타임.
 * 기존 World / GameWorldManager API와 독립적으로 공존하며 0-Dependency 순수 TS로 동작한다.
 */

import { World, type ComponentSerializerLookup } from '../core/World';
import { Entity } from '../core/Entity';
import { EventBus, EventMap } from '../core/EventBus';
import { System } from '../core/System';
import { SeededRandom } from '../math/SeededRandom';
import { CoreEvents } from '../events';
import type { SerializedWorld, SerializeOptions, DeserializeOptions } from '../serialization/WorldSerializer';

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
import {
  Json,
  CanonicalLimits,
  canonicalizeJson,
  canonicalStringify,
  parseCanonicalJson,
  canonicalHash,
  compareCodePoint,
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

export interface SessionSystemEntry<Events extends EventMap = CoreEvents> {
  readonly spec: SystemSpec;
  readonly system: System<Events>;
  readonly codec?: SystemStateCodec<any>;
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
    const state = this._buildStateSnapshot();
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
   * 월드, 예약 작업, 이름별 난수, 시스템 코덱 상태, 수신 이력, 미래 입력, 호스트 재개 상태를
   * 모두 포함한 완전 체크포인트를 캡처한다.
   */
  captureCheckpoint(): Checkpoint {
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

    const cp: Checkpoint = {
      format: 1,
      hashSchema: 1,
      manifestId: this.manifestId,
      clock: this.clock.mode === 'realtime' ? { mode: 'realtime', stepUs: this.clock.stepUs } : { mode: 'turn' },
      state,
      stateHash: hashRes.value,
      ingress: {
        receiptWindow,
        future,
      },
      hostResume: {
        roundingErrorUs: this._roundingErrorUs,
        remainderUs: this._remainderUs,
        paused: this._paused,
        speed: this._speed,
      },
    };
    const encoded = canonicalStringify(cp, this._limits);
    if (!encoded.ok) throw new Error(encoded.message);
    return cp;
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
    const expectedHashRes = canonicalHash(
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
    const staged = canonicalHash({
      hashSchema: cp.hashSchema, manifestId: this.manifestId, clock: this.clock,
      state: {
        tick: cp.state.tick, world: this._serializeWorld(scratchWorld), ...tasks,
        rng: scratchRng.exportState(), systems: systemsState, disabledSystems: disabled, nextInternalSeq: nextSeq,
        internalInputs: [...cp.state.internalInputs].sort(compareInputs),
      },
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
        for (const spec of phaseSpecs) {
          const entry = this._systemsById.get(spec.id)!;
          if (!entry.system.enabled) continue;
          const entities = this._queryEntitiesSorted(entry.system);
          entry.system.update(entities, delta, mode);
        }
        // 구조 변경은 단계 경계에서 반영
        this.world.flushRemovals();
      }

      const stateHash = this.computeStateHash();
      return {
        ok: true,
        value: {
          tick: nextTick,
          stateHash,
          executedInputs,
          rejectedInputs,
          executedTasks: taskRes.executedCount,
        },
      };
    } catch (err: any) {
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

  private _queryEntitiesSorted(system: System<Events>): Entity[] {
    const list: Entity[] = [];
    for (const ent of this.world.entities) {
      if (this.world.isPendingRemoval(ent.id)) continue;
      if (system.query.length === 0 || ent.hasAll(system.query)) {
        list.push(ent);
      }
    }
    list.sort((a, b) => a.id - b.id);
    return list;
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
    };
  }

  private _serializeWorld(world: World<Events>): Json {
    if (world.scheduler.activeCount) throw new Error('Use session tasks instead of world callbacks');
    const board = canonicalizeJson(world.blackboard.toRecord(), this._limits);
    if (!board.ok) throw new Error(board.message);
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
      blackboard: board.value as Record<string, Json>,
      entities: [...serializedWorld.entities]
        .sort((a, b) => a.id - b.id)
        .map((e) => ({
          id: e.id,
          tags: [...e.tags].sort(compareCodePoint),
          components: [...e.components].sort((a, b) => compareCodePoint(a.type, b.type)),
        })),
    };

    const canonWorld = canonicalizeJson(deterministicWorld, this._limits);
    if (!canonWorld.ok) {
      throw new Error(`[SimulationSession] Failed to canonicalize world: ${canonWorld.message}`);
    }

    return canonWorld.value;
  }

  private _buildStateSnapshot(): SessionState {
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
      world: this._serializeWorld(this.world),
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
