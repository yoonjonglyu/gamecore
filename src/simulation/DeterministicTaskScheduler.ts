/**
 * @module simulation/DeterministicTaskScheduler
 * 체크포인트 직렬화 및 결정론적 재생이 가능한 틱 기반 예약 작업 스케줄러.
 * 불투명한 클로저 대신 등록된 handler 이름과 정규 JSON 인자만 허용하며,
 * (dueTick, id) 오름차순으로 실행하고 틱당 실행 상한을 강제한다.
 */

import { Json, canonicalizeJson, CanonicalLimits } from '../serialization/CanonicalCodec';

export interface DeterministicTask {
  readonly id: number;
  readonly dueTick: number;
  readonly handler: string;
  readonly args: Json;
  readonly everyTicks?: number;
  readonly remaining?: number;
}

export interface TaskSchedulerState {
  nextTaskId: number;
  tasks: DeterministicTask[];
}

export type TaskHandler = (args: Json, task: Readonly<DeterministicTask>) => void;

export type TaskScheduleErrorCode =
  | 'unregistered_handler'
  | 'invalid_delay'
  | 'invalid_interval'
  | 'invalid_remaining'
  | 'invalid_args'
  | 'task_limit_exceeded'
  | 'handler_error'
  | 'invalid_state';

export type TaskScheduleResult<T = DeterministicTask> =
  | { ok: true; value: T }
  | { ok: false; code: TaskScheduleErrorCode; path?: string; message: string };

export type RunTasksResult =
  | { ok: true; executedCount: number }
  | { ok: false; code: 'unregistered_handler' | 'task_limit_exceeded' | 'handler_error'; taskId?: number; message: string };

function compareTaskOrder(a: DeterministicTask, b: DeterministicTask): number {
  if (a.dueTick !== b.dueTick) return a.dueTick - b.dueTick;
  return a.id - b.id;
}

export class DeterministicTaskScheduler {
  private _nextTaskId = 1;
  private _tasks: Map<number, DeterministicTask> = new Map();
  private _handlers: Map<string, TaskHandler> = new Map();
  private readonly _maxTasksPerTick: number;
  private readonly _limits?: CanonicalLimits;

  constructor(options?: { maxTasksPerTick?: number; limits?: CanonicalLimits }) {
    this._maxTasksPerTick =
      Number.isInteger(options?.maxTasksPerTick) && options!.maxTasksPerTick! >= 1
        ? options!.maxTasksPerTick!
        : 1024;
    this._limits = options?.limits;
  }

  get maxTasksPerTick(): number {
    return this._maxTasksPerTick;
  }

  get nextTaskId(): number {
    return this._nextTaskId;
  }

  get activeCount(): number {
    return this._tasks.size;
  }

  registerHandler(name: string, handler: TaskHandler): this {
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error('Task handler name must be a non-empty string');
    }
    this._handlers.set(name, handler);
    return this;
  }

  unregisterHandler(name: string): this {
    this._handlers.delete(name);
    return this;
  }

  hasHandler(name: string): boolean {
    return this._handlers.has(name);
  }

  handlerNames(): string[] {
    return Array.from(this._handlers.keys());
  }

  /**
   * 틱 지연 기반 작업 예약.
   * delayTicks가 0이어도 현재 틱이 아닌 다음 틱(currentTick + 1)에 실행된다.
   */
  scheduleTicks(
    currentTick: number,
    delayTicks: number,
    handler: string,
    args: unknown = null,
    options?: { everyTicks?: number; remaining?: number },
  ): TaskScheduleResult<DeterministicTask> {
    if (!this._handlers.has(handler)) {
      return {
        ok: false,
        code: 'unregistered_handler',
        path: '$.handler',
        message: `Task handler '${handler}' is not registered`,
      };
    }

    if (!Number.isSafeInteger(currentTick) || currentTick < 0) {
      return {
        ok: false,
        code: 'invalid_delay',
        path: '$.currentTick',
        message: `Invalid currentTick: ${currentTick}`,
      };
    }

    if (!Number.isSafeInteger(delayTicks) || delayTicks < 0) {
      return {
        ok: false,
        code: 'invalid_delay',
        path: '$.delayTicks',
        message: `delayTicks must be a non-negative safe integer, got ${delayTicks}`,
      };
    }

    let everyTicks: number | undefined;
    if (options?.everyTicks !== undefined) {
      if (!Number.isSafeInteger(options.everyTicks) || options.everyTicks <= 0) {
        return {
          ok: false,
          code: 'invalid_interval',
          path: '$.everyTicks',
          message: `everyTicks must be a positive safe integer, got ${options.everyTicks}`,
        };
      }
      everyTicks = options.everyTicks;
    }

    let remaining: number | undefined;
    if (options?.remaining !== undefined) {
      if (!Number.isSafeInteger(options.remaining) || options.remaining <= 0) {
        return {
          ok: false,
          code: 'invalid_remaining',
          path: '$.remaining',
          message: `remaining must be a positive safe integer, got ${options.remaining}`,
        };
      }
      remaining = options.remaining;
    }

    const canonArgs = canonicalizeJson(args, this._limits);
    if (!canonArgs.ok) {
      return {
        ok: false,
        code: 'invalid_args',
        path: canonArgs.path,
        message: canonArgs.message,
      };
    }

    // 지연 0 작업도 다음 틱부터 실행
    const effectiveDelay = Math.max(1, delayTicks);
    if (!Number.isSafeInteger(currentTick + effectiveDelay) || this._nextTaskId >= Number.MAX_SAFE_INTEGER) {
      return { ok: false, code: 'invalid_delay', path: '$.delayTicks', message: 'Unsafe due tick or exhausted task IDs' };
    }
    const id = this._nextTaskId++;
    const task: DeterministicTask = {
      id,
      dueTick: currentTick + effectiveDelay,
      handler,
      args: canonArgs.value,
      ...(everyTicks !== undefined ? { everyTicks } : {}),
      ...(remaining !== undefined ? { remaining } : {}),
    };

    this._tasks.set(id, task);
    return { ok: true, value: JSON.parse(JSON.stringify(task)) };
  }

  /**
   * 실시간 모드 전용: 마이크로초 지연을 올림 나눗셈으로 틱 변환해 예약한다.
   */
  scheduleDelayUs(
    currentTick: number,
    delayUs: number,
    stepUs: number,
    handler: string,
    args: unknown = null,
    options?: { everyUs?: number; remaining?: number },
  ): TaskScheduleResult<DeterministicTask> {
    if (!Number.isFinite(delayUs) || delayUs < 0 || !Number.isSafeInteger(stepUs) || stepUs <= 0) {
      return {
        ok: false,
        code: 'invalid_delay',
        path: '$.delayUs',
        message: `Invalid delayUs (${delayUs}) or stepUs (${stepUs})`,
      };
    }
    const delayTicks = Math.max(1, Math.ceil(delayUs / stepUs));
    let everyTicks: number | undefined;
    if (options?.everyUs !== undefined) {
      if (!Number.isFinite(options.everyUs) || options.everyUs <= 0) {
        return {
          ok: false,
          code: 'invalid_interval',
          path: '$.everyUs',
          message: `everyUs must be positive, got ${options.everyUs}`,
        };
      }
      everyTicks = Math.max(1, Math.ceil(options.everyUs / stepUs));
    }
    return this.scheduleTicks(currentTick, delayTicks, handler, args, {
      everyTicks,
      remaining: options?.remaining,
    });
  }

  cancel(id: number): boolean {
    return this._tasks.delete(id);
  }

  clear(): void {
    this._tasks.clear();
  }

  /**
   * 해당 틱 이하로 만료된 작업들을 (dueTick, id) 오름차순으로 실행한다.
   * 실행 중 새로 예약된 작업은 다음 틱 이후로만 배정되므로 현재 틱에 실행되지 않는다.
   */
  runDueTasks(tick: number): RunTasksResult {
    const due = Array.from(this._tasks.values())
      .filter((t) => t.dueTick <= tick)
      .sort(compareTaskOrder);

    let executedCount = 0;

    for (const task of due) {
      if (!this._tasks.has(task.id)) continue;

      if (executedCount >= this._maxTasksPerTick) {
        return {
          ok: false,
          code: 'task_limit_exceeded',
          taskId: task.id,
          message: `Exceeded maxTasksPerTick (${this._maxTasksPerTick}) at tick ${tick}`,
        };
      }

      const fn = this._handlers.get(task.handler);
      if (!fn) {
        return {
          ok: false,
          code: 'unregistered_handler',
          taskId: task.id,
          message: `Handler '${task.handler}' for task #${task.id} is not registered`,
        };
      }

      // 실행 전 제거 후 반복 작업이면 다음 틱으로 재예약
      this._tasks.delete(task.id);
      if (task.everyTicks !== undefined) {
        const nextRemaining = task.remaining !== undefined ? task.remaining - 1 : undefined;
        if (nextRemaining === undefined || nextRemaining > 0) {
          if (!Number.isSafeInteger(tick + task.everyTicks)) {
            return { ok: false, code: 'handler_error', taskId: task.id, message: 'Unsafe repeat tick' };
          }
          this._tasks.set(task.id, {
            id: task.id,
            dueTick: tick + task.everyTicks,
            handler: task.handler,
            args: JSON.parse(JSON.stringify(task.args)) as Json,
            everyTicks: task.everyTicks,
            ...(nextRemaining !== undefined ? { remaining: nextRemaining } : {}),
          });
        }
      }

      try {
        fn(task.args, task);
      } catch (err: any) {
        return {
          ok: false,
          code: 'handler_error',
          taskId: task.id,
          message: `Task #${task.id} ('${task.handler}') threw: ${err?.message ?? String(err)}`,
        };
      }

      executedCount++;
    }

    return { ok: true, executedCount };
  }

  exportState(): TaskSchedulerState {
    const tasks = Array.from(this._tasks.values())
      .sort(compareTaskOrder)
      .map((t) => ({
        id: t.id,
        dueTick: t.dueTick,
        handler: t.handler,
        args: JSON.parse(JSON.stringify(t.args)) as Json,
        ...(t.everyTicks !== undefined ? { everyTicks: t.everyTicks } : {}),
        ...(t.remaining !== undefined ? { remaining: t.remaining } : {}),
      }));

    return {
      nextTaskId: this._nextTaskId,
      tasks,
    };
  }

  /**
   * 직렬화된 작업 상태를 검증한 뒤 원자적으로 복원한다.
   * 실패 시 기존 상태를 변경하지 않는다.
   */
  importState(state: TaskSchedulerState): TaskScheduleResult<void> {
    if (!state || typeof state !== 'object') {
      return { ok: false, code: 'invalid_state', path: '$.tasks', message: 'TaskSchedulerState must be an object' };
    }
    if (!Number.isSafeInteger(state.nextTaskId) || state.nextTaskId < 1) {
      return {
        ok: false,
        code: 'invalid_state',
        path: '$.nextTaskId',
        message: `Invalid nextTaskId: ${state.nextTaskId}`,
      };
    }
    if (!Array.isArray(state.tasks)) {
      return { ok: false, code: 'invalid_state', path: '$.tasks', message: 'tasks must be an array' };
    }

    const staged = new Map<number, DeterministicTask>();
    for (let i = 0; i < state.tasks.length; i++) {
      const raw = state.tasks[i];
      const basePath = `$.tasks[${i}]`;
      if (!raw || typeof raw !== 'object') {
        return { ok: false, code: 'invalid_state', path: basePath, message: 'Task entry must be an object' };
      }
      if (!Number.isSafeInteger(raw.id) || raw.id < 1 || raw.id >= state.nextTaskId) {
        return {
          ok: false,
          code: 'invalid_state',
          path: `${basePath}.id`,
          message: `Invalid task id ${raw.id} (nextTaskId=${state.nextTaskId})`,
        };
      }
      if (staged.has(raw.id)) {
        return {
          ok: false,
          code: 'invalid_state',
          path: `${basePath}.id`,
          message: `Duplicate task id ${raw.id}`,
        };
      }
      if (!Number.isSafeInteger(raw.dueTick) || raw.dueTick < 0) {
        return {
          ok: false,
          code: 'invalid_state',
          path: `${basePath}.dueTick`,
          message: `Invalid dueTick ${raw.dueTick}`,
        };
      }
      if (typeof raw.handler !== 'string' || !this._handlers.has(raw.handler)) {
        return {
          ok: false,
          code: 'unregistered_handler',
          path: `${basePath}.handler`,
          message: `Task handler '${String(raw.handler)}' is not registered`,
        };
      }
      if (raw.everyTicks !== undefined && (!Number.isSafeInteger(raw.everyTicks) || raw.everyTicks <= 0)) {
        return {
          ok: false,
          code: 'invalid_interval',
          path: `${basePath}.everyTicks`,
          message: `Invalid everyTicks ${raw.everyTicks}`,
        };
      }
      if (raw.remaining !== undefined && (!Number.isSafeInteger(raw.remaining) || raw.remaining <= 0)) {
        return {
          ok: false,
          code: 'invalid_remaining',
          path: `${basePath}.remaining`,
          message: `Invalid remaining ${raw.remaining}`,
        };
      }
      const canonArgs = canonicalizeJson(raw.args, this._limits);
      if (!canonArgs.ok) {
        return {
          ok: false,
          code: 'invalid_args',
          path: `${basePath}.args`,
          message: canonArgs.message,
        };
      }

      staged.set(raw.id, {
        id: raw.id,
        dueTick: raw.dueTick,
        handler: raw.handler,
        args: canonArgs.value,
        ...(raw.everyTicks !== undefined ? { everyTicks: raw.everyTicks } : {}),
        ...(raw.remaining !== undefined ? { remaining: raw.remaining } : {}),
      });
    }

    this._nextTaskId = state.nextTaskId;
    this._tasks = staged;
    return { ok: true, value: undefined };
  }
}
