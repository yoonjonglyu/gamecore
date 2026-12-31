/**
 * @module simulation/RngStreamManager
 * 모듈 등록 순서에 독립적인 이름별 결정론적 난수 스트림 관리자.
 * 각 스트림은 `sha256(rootSeed :: stream :: streamName)`에서 독립적으로 파생되며,
 * 소비 횟수를 추적해 디싱크 최초 불일치 진단을 지원한다.
 */

import { SeededRandom, PRNGState } from '../math/SeededRandom';
import { sha256 } from '../serialization/crypto';
import { compareCodePoint } from '../serialization/CanonicalCodec';

export type RngStreamsSnapshot = Record<string, PRNGState>;

function validWord(value: string): boolean {
  return /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) <= 0xffffffffffffffffn;
}

interface TrackedStream {
  rng: SeededRandom;
  consumptions: number;
}

/**
 * SeededRandom의 nextUint32 호출 횟수를 투명하게 계수하는 경량 래퍼.
 * 기존 SeededRandom API를 100% 유지하면서 스트림 소비량 진단을 지원한다.
 */
class TrackedSeededRandom extends SeededRandom {
  private _onConsume: () => void;

  constructor(seed: number | string, onConsume: () => void) {
    super(seed);
    this._onConsume = onConsume;
  }

  override nextUint32(): number {
    this._onConsume();
    return super.nextUint32();
  }
}

export class RngStreamManager {
  readonly rootSeed: string;
  private _streams: Map<string, TrackedStream> = new Map();

  constructor(rootSeed: number | string, initialStreamNames: readonly string[] = ['default']) {
    this.rootSeed = String(rootSeed);
    for (const name of initialStreamNames) {
      this.stream(name);
    }
  }

  /**
   * 등록 순서에 독립적인 이름별 PRNG 스트림을 반환한다.
   */
  stream(name: string): SeededRandom {
    if (!name || ['__proto__', 'constructor', 'prototype'].includes(name)) throw new Error('Invalid stream name');
    const existing = this._streams.get(name);
    if (existing) return existing.rng;

    const derivedSeed = sha256(`${this.rootSeed}::stream::${name}`);
    const entry: TrackedStream = {
      rng: undefined as unknown as SeededRandom,
      consumptions: 0,
    };
    entry.rng = new TrackedSeededRandom(derivedSeed, () => {
      entry.consumptions += 1;
    });
    this._streams.set(name, entry);
    return entry.rng;
  }

  hasStream(name: string): boolean {
    return this._streams.has(name);
  }

  streamNames(): string[] {
    return Array.from(this._streams.keys()).sort(compareCodePoint);
  }

  /**
   * 디싱크 진단용: 스트림별 난수 소비 횟수 스냅샷 반환.
   */
  getUsageCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const name of this.streamNames()) {
      counts[name] = this._streams.get(name)!.consumptions;
    }
    return counts;
  }

  /**
   * 모든 스트림의 PRNG 상태를 UTF-16 키 정렬 순서로 추출한다.
   */
  exportState(): RngStreamsSnapshot {
    const snapshot: RngStreamsSnapshot = {};
    for (const name of this.streamNames()) {
      snapshot[name] = this._streams.get(name)!.rng.exportState();
    }
    return snapshot;
  }

  /**
   * 직렬화된 스트림 상태를 검증 후 원자적으로 복원한다.
   */
  importState(snapshot: RngStreamsSnapshot): { ok: true } | { ok: false; path: string; message: string } {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      return { ok: false, path: '$.rng', message: 'RNG snapshot must be a record' };
    }

    const keys = Object.keys(snapshot).sort(compareCodePoint);
    const parsedEntries: Array<{ name: string; state: PRNGState }> = [];

    for (const name of keys) {
      const st = snapshot[name];
      if (
        !st ||
        typeof st !== 'object' ||
        typeof st.state !== 'string' ||
        typeof st.inc !== 'string' ||
        !name || ['__proto__', 'constructor', 'prototype'].includes(name) ||
        !validWord(st.state) || !validWord(st.inc) || (BigInt(st.inc) & 1n) !== 1n
      ) {
        return {
          ok: false,
          path: `$.rng.${name}`,
          message: `Invalid PRNG state for stream '${name}'`,
        };
      }
      parsedEntries.push({ name, state: st });
    }

    // 모든 항목 검증 완료 후 기존 스트림 인스턴스 참조를 유지하며 원자적으로 갱신
    const nextKeys = new Set(keys);
    for (const existingName of Array.from(this._streams.keys())) {
      if (!nextKeys.has(existingName)) {
        this._streams.delete(existingName);
      }
    }

    for (const { name, state } of parsedEntries) {
      const existing = this._streams.get(name);
      if (existing) {
        existing.rng.importState(state);
        existing.consumptions = 0;
      } else {
        const entry: TrackedStream = {
          rng: undefined as unknown as SeededRandom,
          consumptions: 0,
        };
        const rng = new TrackedSeededRandom(0, () => {
          entry.consumptions += 1;
        });
        rng.importState(state);
        entry.rng = rng;
        this._streams.set(name, entry);
      }
    }

    return { ok: true };
  }
}
