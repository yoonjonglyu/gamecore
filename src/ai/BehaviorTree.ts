/**
 * @module ai/BehaviorTree
 * 몬스터 패턴, 동료 NPC AI, 오토 배틀러를 위한 경량 비헤이비어 트리(Behavior Tree) 엔진.
 * 0-Dependency 순수 TS.
 *
 * 지원 노드:
 * - 상태: SUCCESS, FAILURE, RUNNING
 * - 합성: Selector (OR), Sequence (AND)
 * - 데코레이터: Inverter (반전), Repeat (반복)
 * - 리프: Condition (조건 검사), Action (액션 실행)
 */

import type { Json } from '../serialization/CanonicalCodec';

export type NodeStatus = 'SUCCESS' | 'FAILURE' | 'RUNNING';

export type BehaviorTreeMemoryState = Record<string, Record<string, Json>>;

/**
 * 불변 BehaviorTree 정의를 다중 에이전트가 공유할 때
 * 에이전트별 실행 메모리·반복 카운터를 분리·직렬화하는 메모리 저장소.
 */
export class BehaviorTreeMemory {
  private _agents: Map<string, Map<string, Json>> = new Map();

  private _key(agentId: number | string): string {
    return String(agentId);
  }

  get<T extends Json = Json>(agentId: number | string, key: string, defaultValue?: T): T | undefined {
    const store = this._agents.get(this._key(agentId));
    if (!store || !store.has(key)) return defaultValue;
    return store.get(key) as T;
  }

  set(agentId: number | string, key: string, value: Json): this {
    const ak = this._key(agentId);
    let store = this._agents.get(ak);
    if (!store) {
      store = new Map();
      this._agents.set(ak, store);
    }
    store.set(key, value);
    return this;
  }

  delete(agentId: number | string, key: string): boolean {
    const store = this._agents.get(this._key(agentId));
    if (!store) return false;
    const deleted = store.delete(key);
    if (store.size === 0) this._agents.delete(this._key(agentId));
    return deleted;
  }

  clearAgent(agentId: number | string): void {
    this._agents.delete(this._key(agentId));
  }

  clear(): void {
    this._agents.clear();
  }

  exportState(): BehaviorTreeMemoryState {
    const out: BehaviorTreeMemoryState = {};
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const agentIds = Array.from(this._agents.keys()).sort(cmp);
    for (const id of agentIds) {
      const store = this._agents.get(id)!;
      const entry: Record<string, Json> = {};
      const keys = Array.from(store.keys()).sort(cmp);
      for (const k of keys) {
        entry[k] = JSON.parse(JSON.stringify(store.get(k))) as Json;
      }
      out[id] = entry;
    }
    return out;
  }

  importState(state: BehaviorTreeMemoryState): void {
    this._agents.clear();
    if (!state || typeof state !== 'object') return;
    for (const [id, entry] of Object.entries(state)) {
      if (!entry || typeof entry !== 'object') continue;
      const store = new Map<string, Json>();
      for (const [k, v] of Object.entries(entry)) {
        store.set(k, JSON.parse(JSON.stringify(v)) as Json);
      }
      if (store.size > 0) this._agents.set(id, store);
    }
  }
}

export interface BTContext {
  blackboard?: any;
  delta?: number;
  agentId?: number | string;
  agentMemory?: BehaviorTreeMemory;
  [key: string]: any;
}

export abstract class BTNode {
  abstract execute(context: BTContext): NodeStatus;

  reset(): void {}
}

// ──────────────────────────────────────────────
// 합성 노드 (Composites)
// ──────────────────────────────────────────────

/**
 * Selector (Fallback):
 * 자식 중 하나라도 SUCCESS를 반환하면 즉시 SUCCESS 반환.
 * 모두 FAILURE일 때만 FAILURE 반환 (OR 로직).
 */
export class SelectorNode extends BTNode {
  readonly children: BTNode[];

  constructor(children: BTNode[] = []) {
    super();
    this.children = children;
  }

  execute(context: BTContext): NodeStatus {
    for (const child of this.children) {
      const status = child.execute(context);
      if (status !== 'FAILURE') {
        return status;
      }
    }
    return 'FAILURE';
  }
}

/**
 * Sequence:
 * 자식 중 하나라도 FAILURE를 반환하면 즉시 FAILURE 반환.
 * 모두 SUCCESS일 때만 SUCCESS 반환 (AND 로직).
 */
export class SequenceNode extends BTNode {
  readonly children: BTNode[];

  constructor(children: BTNode[] = []) {
    super();
    this.children = children;
  }

  execute(context: BTContext): NodeStatus {
    for (const child of this.children) {
      const status = child.execute(context);
      if (status !== 'SUCCESS') {
        return status;
      }
    }
    return 'SUCCESS';
  }
}

// ──────────────────────────────────────────────
// 데코레이터 노드 (Decorators)
// ──────────────────────────────────────────────

/**
 * Inverter:
 * SUCCESS는 FAILURE로, FAILURE는 SUCCESS로 반전. RUNNING은 유지.
 */
export class InverterNode extends BTNode {
  constructor(readonly child: BTNode) {
    super();
  }

  execute(context: BTContext): NodeStatus {
    const status = this.child.execute(context);
    if (status === 'SUCCESS') return 'FAILURE';
    if (status === 'FAILURE') return 'SUCCESS';
    return status;
  }
}

/**
 * Repeat:
 * 자식을 지정된 횟수(count)만큼 반복 실행.
 */
export class RepeatNode extends BTNode {
  private _currentIteration = 0;

  constructor(
    readonly child: BTNode,
    readonly count: number = 1,
    readonly nodeId?: string,
  ) {
    super();
  }

  get currentIteration(): number {
    return this._currentIteration;
  }

  execute(context: BTContext): NodeStatus {
    const targetCount = Math.max(0, Math.floor(this.count));
    const useAgentMem =
      Boolean(this.nodeId) &&
      context.agentId !== undefined &&
      context.agentMemory instanceof BehaviorTreeMemory;
    const memKey = `__repeat:${this.nodeId}`;

    let iter = useAgentMem
      ? Number(context.agentMemory!.get(context.agentId!, memKey, 0) ?? 0)
      : this._currentIteration;

    const save = (next: number) => {
      if (useAgentMem) {
        if (next === 0) context.agentMemory!.delete(context.agentId!, memKey);
        else context.agentMemory!.set(context.agentId!, memKey, next);
      } else {
        this._currentIteration = next;
      }
    };

    while (iter < targetCount) {
      const status = this.child.execute(context);
      if (status === 'FAILURE') {
        save(0);
        return 'FAILURE';
      }
      if (status === 'RUNNING') {
        save(iter);
        return 'RUNNING';
      }
      iter++;
    }
    save(0);
    return 'SUCCESS';
  }

  reset(): void {
    this._currentIteration = 0;
    this.child.reset();
  }
}

// ──────────────────────────────────────────────
// 리프 노드 (Leafs)
// ──────────────────────────────────────────────

export type BTConditionFn = (context: BTContext) => boolean;
export type BTActionFn = (context: BTContext) => NodeStatus | void;

/**
 * Condition:
 * 조건식이 true이면 SUCCESS, false이면 FAILURE를 반환.
 */
export class ConditionNode extends BTNode {
  constructor(private _predicate: BTConditionFn) {
    super();
  }

  execute(context: BTContext): NodeStatus {
    return this._predicate(context) ? 'SUCCESS' : 'FAILURE';
  }
}

/**
 * Action:
 * 실제 행동을 수행하고 상태를 반환 (void 반환 시 기본 SUCCESS).
 */
export class ActionNode extends BTNode {
  constructor(private _action: BTActionFn) {
    super();
  }

  execute(context: BTContext): NodeStatus {
    const res = this._action(context);
    return res ?? 'SUCCESS';
  }
}

// ──────────────────────────────────────────────
// 실행기 (Runner)
// ──────────────────────────────────────────────

export class BehaviorTreeRunner {
  constructor(readonly root: BTNode, readonly context: BTContext = {}) {}

  /**
   * 트리 틱을 1회 실행합니다.
   */
  tick(delta?: number): NodeStatus {
    if (delta !== undefined) {
      this.context.delta = delta;
    }
    return this.root.execute(this.context);
  }
}
