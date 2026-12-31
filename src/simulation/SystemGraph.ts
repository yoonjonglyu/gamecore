/**
 * @module simulation/SystemGraph
 * 시뮬레이션 세션의 시스템 단계(Phase), 의존성(requires/after), 읽기·쓰기 충돌을
 * 실행 전 정적으로 컴파일 및 검증하는 의존 그래프 컴파일러.
 */

import { compareCodePoint } from '../serialization/CanonicalCodec';

export type Phase = 'decision' | 'resolve' | 'movement' | 'index';

export const PHASE_ORDER: readonly Phase[] = Object.freeze(['decision', 'resolve', 'movement', 'index'] as const);

const PHASE_RANK: Readonly<Record<Phase, number>> = {
  decision: 0,
  resolve: 1,
  movement: 2,
  index: 3,
};

export type SystemStateKind = 'stateless' | 'derived' | { readonly codec: string };

export interface SystemSpec {
  readonly id: string;
  readonly phase: Phase;
  readonly requires: readonly string[];
  readonly after: readonly string[];
  readonly reads: readonly string[];
  readonly writes: readonly string[];
  readonly state: SystemStateKind;
}

export type GraphCompileErrorCode =
  | 'invalid_id'
  | 'duplicate_id'
  | 'invalid_phase'
  | 'missing_dependency'
  | 'cross_phase_violation'
  | 'cycle'
  | 'resource_conflict';

export interface CompiledSystemGraph {
  readonly ordered: readonly SystemSpec[];
  readonly byPhase: Readonly<Record<Phase, readonly SystemSpec[]>>;
  readonly orderIds: readonly string[];
}

export type GraphCompileResult =
  | { ok: true; graph: CompiledSystemGraph }
  | { ok: false; code: GraphCompileErrorCode; path: string[]; message: string };

/**
 * 시스템 명세 목록을 검증하고 단계별 결정론적 실행 순서를 컴파일한다.
 * - ID 유일성, 단계 유효성, 필수 서비스/시스템 존재 여부 확인
 * - 단계 역방향 의존(after가 더 나중 phase를 가리키는 경우) 거절
 * - 단계 내 위상 정렬 (동률은 UTF-16 코드 단위순 ID 오름차순)
 * - 순환 의존(cycle) 감지 및 의존 경로 보고
 * - 같은 단계 내 순서 관계가 없는 read-write / write-write 자원 충돌 감지 및 거절
 */
export function compileSystemGraph(
  specs: readonly SystemSpec[],
  availableServices: readonly string[] = [],
): GraphCompileResult {
  const byId = new Map<string, SystemSpec>();
  const serviceSet = new Set<string>(availableServices);

  // 1. ID 유일성 및 단계 유효성 검증
  for (const spec of specs) {
    if (typeof spec.id !== 'string' || spec.id.trim().length === 0 || ['__proto__', 'constructor', 'prototype'].includes(spec.id)) {
      return {
        ok: false,
        code: 'invalid_id',
        path: [String(spec.id)],
        message: 'SystemSpec.id must be a non-empty string',
      };
    }
    if (byId.has(spec.id)) {
      return {
        ok: false,
        code: 'duplicate_id',
        path: [spec.id],
        message: `Duplicate system ID '${spec.id}'`,
      };
    }
    if (!Object.prototype.hasOwnProperty.call(PHASE_RANK, spec.phase)) {
      return {
        ok: false,
        code: 'invalid_phase',
        path: [spec.id],
        message: `Invalid phase '${String(spec.phase)}' on system '${spec.id}'`,
      };
    }
    byId.set(spec.id, spec);
  }

  // 2. requires 및 after 존재 여부·단계 방향 검증
  for (const spec of specs) {
    for (const req of spec.requires) {
      if (!byId.has(req) && !serviceSet.has(req)) {
        return {
          ok: false,
          code: 'missing_dependency',
          path: [spec.id, req],
          message: `System '${spec.id}' requires missing dependency '${req}'`,
        };
      }
      if (byId.has(req)) {
        const target = byId.get(req)!;
        if (PHASE_RANK[target.phase] > PHASE_RANK[spec.phase]) {
          return {
            ok: false,
            code: 'cross_phase_violation',
            path: [spec.id, req],
            message: `System '${spec.id}' (${spec.phase}) cannot require later-phase system '${req}' (${target.phase})`,
          };
        }
      }
    }

    for (const dep of spec.after) {
      const target = byId.get(dep);
      if (!target) {
        return {
          ok: false,
          code: 'missing_dependency',
          path: [spec.id, dep],
          message: `System '${spec.id}' declares after '${dep}', which is not registered`,
        };
      }
      if (dep === spec.id) {
        return {
          ok: false,
          code: 'cycle',
          path: [spec.id, spec.id],
          message: `System '${spec.id}' cannot depend on itself`,
        };
      }
      if (PHASE_RANK[target.phase] > PHASE_RANK[spec.phase]) {
        return {
          ok: false,
          code: 'cross_phase_violation',
          path: [spec.id, dep],
          message: `System '${spec.id}' (${spec.phase}) cannot run after later-phase system '${dep}' (${target.phase})`,
        };
      }
    }
  }

  // 3. 단계별 위상 정렬 및 같은 단계 내 read-write / write-write 충돌 검사
  const ordered: SystemSpec[] = [];
  const byPhase: Record<Phase, SystemSpec[]> = {
    decision: [],
    resolve: [],
    movement: [],
    index: [],
  };

  for (const phase of PHASE_ORDER) {
    const phaseSpecs = specs
      .filter((s) => s.phase === phase)
      .sort((a, b) => compareCodePoint(a.id, b.id));

    if (phaseSpecs.length === 0) continue;

    const phaseIds = new Set(phaseSpecs.map((s) => s.id));
    // edges: u -> v means u must run before v
    const adj = new Map<string, Set<string>>();
    const inDegree = new Map<string, number>();

    for (const s of phaseSpecs) {
      adj.set(s.id, new Set());
      inDegree.set(s.id, 0);
    }

    for (const s of phaseSpecs) {
      const samePhaseDeps = new Set<string>();
      for (const dep of s.after) {
        if (phaseIds.has(dep)) samePhaseDeps.add(dep);
      }
      for (const req of s.requires) {
        if (phaseIds.has(req)) samePhaseDeps.add(req);
      }

      for (const dep of samePhaseDeps) {
        if (!adj.get(dep)!.has(s.id)) {
          adj.get(dep)!.add(s.id);
          inDegree.set(s.id, (inDegree.get(s.id) ?? 0) + 1);
        }
      }
    }

    // 결정론적 Kahn 위상 정렬 (항상 가장 작은 ID 선택)
    const ready: string[] = [];
    for (const s of phaseSpecs) {
      if ((inDegree.get(s.id) ?? 0) === 0) {
        ready.push(s.id);
      }
    }
    ready.sort(compareCodePoint);

    const phaseOrdered: SystemSpec[] = [];
    while (ready.length > 0) {
      const id = ready.shift()!;
      phaseOrdered.push(byId.get(id)!);
      const nexts = Array.from(adj.get(id)!).sort(compareCodePoint);
      for (const nxt of nexts) {
        const deg = (inDegree.get(nxt) ?? 1) - 1;
        inDegree.set(nxt, deg);
        if (deg === 0) {
          ready.push(nxt);
          ready.sort(compareCodePoint);
        }
      }
    }

    if (phaseOrdered.length < phaseSpecs.length) {
      const cyclePath = findCyclePath(phaseSpecs.map((s) => s.id), adj);
      return {
        ok: false,
        code: 'cycle',
        path: cyclePath,
        message: `Cycle detected in phase '${phase}': ${cyclePath.join(' -> ')}`,
      };
    }

    // 단계 내 도달 가능성 계산 (순서 강제 여부 판별)
    const reachable = new Map<string, Set<string>>();
    for (let i = phaseOrdered.length - 1; i >= 0; i--) {
      const id = phaseOrdered[i].id;
      const reach = new Set<string>();
      for (const nxt of adj.get(id)!) {
        reach.add(nxt);
        const sub = reachable.get(nxt);
        if (sub) {
          for (const r of sub) reach.add(r);
        }
      }
      reachable.set(id, reach);
    }

    // 같은 단계 내 순서가 없는 두 시스템 간 write-write 또는 read-write 충돌 검사
    for (let i = 0; i < phaseOrdered.length; i++) {
      for (let j = i + 1; j < phaseOrdered.length; j++) {
        const a = phaseOrdered[i];
        const b = phaseOrdered[j];
        const aBeforeB = reachable.get(a.id)?.has(b.id) ?? false;
        const bBeforeA = reachable.get(b.id)?.has(a.id) ?? false;
        if (aBeforeB || bBeforeA) continue;

        const aWrites = new Set(a.writes);
        const bWrites = new Set(b.writes);
        const aReads = new Set(a.reads);
        const bReads = new Set(b.reads);

        // write-write conflict
        for (const w of aWrites) {
          if (bWrites.has(w)) {
            return {
              ok: false,
              code: 'resource_conflict',
              path: [a.id, b.id, w],
              message: `Unordered write-write conflict on '${w}' between '${a.id}' and '${b.id}' in phase '${phase}'. Declare an explicit 'after' edge.`,
            };
          }
        }

        // read-write conflict (a writes, b reads)
        for (const w of aWrites) {
          if (bReads.has(w)) {
            return {
              ok: false,
              code: 'resource_conflict',
              path: [a.id, b.id, w],
              message: `Unordered read-write conflict on '${w}' between '${a.id}' (writes) and '${b.id}' (reads) in phase '${phase}'. Declare an explicit 'after' edge.`,
            };
          }
        }

        // read-write conflict (b writes, a reads)
        for (const w of bWrites) {
          if (aReads.has(w)) {
            return {
              ok: false,
              code: 'resource_conflict',
              path: [b.id, a.id, w],
              message: `Unordered read-write conflict on '${w}' between '${b.id}' (writes) and '${a.id}' (reads) in phase '${phase}'. Declare an explicit 'after' edge.`,
            };
          }
        }
      }
    }

    byPhase[phase] = phaseOrdered;
    ordered.push(...phaseOrdered);
  }

  return {
    ok: true,
    graph: {
      ordered,
      byPhase,
      orderIds: ordered.map((s) => s.id),
    },
  };
}

function findCyclePath(nodes: readonly string[], adj: Map<string, Set<string>>): string[] {
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];

  const dfs = (u: string): string[] | null => {
    state.set(u, 1);
    stack.push(u);
    const nexts = Array.from(adj.get(u) ?? []).sort(compareCodePoint);
    for (const v of nexts) {
      const st = state.get(v) ?? 0;
      if (st === 1) {
        const idx = stack.indexOf(v);
        return [...stack.slice(idx), v];
      }
      if (st === 0) {
        const found = dfs(v);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(u, 2);
    return null;
  };

  for (const n of [...nodes].sort(compareCodePoint)) {
    if ((state.get(n) ?? 0) === 0) {
      const found = dfs(n);
      if (found) return found;
    }
  }
  return [];
}
