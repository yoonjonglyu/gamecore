/**
 * @module net/SyncTransport
 * 플랫폼 독립적 전송 어댑터 인터페이스(`ClientTransport` / `ServerTransport`) 및
 * 결정론적 패킷 지연·지터·드롭·중복·순서 역전 시뮬레이터(`SimulatedNetworkLink`).
 */

import { SeededRandom } from '../math/SeededRandom';
import type { CanonicalLimits } from '../serialization/CanonicalCodec';
import {
  ClientMessage,
  ServerMessage,
  encodeWireMessage,
} from './SyncProtocol';

export interface ClientTransport {
  readonly clientId: string;
  send(msg: ClientMessage<any> | string): void;
  onMessage(handler: (msg: ServerMessage | string) => void): () => void;
  close(): void;
}

export interface ServerTransport {
  sendTo(clientId: string, msg: ServerMessage | string): void;
  broadcast(msg: ServerMessage | string, excludeClientId?: string): void;
  onMessage(handler: (clientId: string, msg: ClientMessage<any> | string) => void): () => void;
  onDisconnect?(handler: (clientId: string) => void): () => void;
  close(): void;
}

export interface NetworkCondition {
  /** 기본 편도 지연 시간 (ms, 기본값: 0) */
  latencyMs?: number;
  /** 추가 무작위 지터 범위 (ms, 기본값: 0) */
  jitterMs?: number;
  /** 패킷 유실률 (0~1, 기본값: 0) */
  dropRate?: number;
  /** 패킷 중복 전송률 (0~1, 기본값: 0) */
  duplicateRate?: number;
  /** 패킷 순서 역전률 (0~1, 기본값: 0) */
  reorderRate?: number;
  /** 전송 시 실제 정규 JSON 문자열로 인코딩할지 여부 (기본값: false) */
  wireEncode?: boolean;
  /** 결정론적 네트워크 시뮬레이션 시드 */
  seed?: number | string;
  /** 직렬화 제한 (wireEncode: true 시 적용) */
  limits?: CanonicalLimits;
}

export interface NetworkLinkStats {
  readonly sentPackets: number;
  readonly deliveredPackets: number;
  readonly droppedPackets: number;
  readonly duplicatedPackets: number;
  readonly sentBytes: number;
  readonly inFlightPackets: number;
}

export interface NetworkTickResult {
  readonly deliveredToServer: number;
  readonly deliveredToClients: number;
  readonly dropped: number;
  readonly duplicated: number;
}

interface InFlightPacket {
  direction: 'c2s' | 's2c';
  clientId: string;
  payload: ClientMessage<any> | ServerMessage | string;
  deliverAtMs: number;
  orderSeq: number;
}

function clampUnit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function clampNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

/**
 * WebSocket 없이 인메모리에서 지연·지터·드롭·중복·순서 역전을
 * `SeededRandom` 기반으로 재현하는 결정론적 네트워크 링크.
 */
export class SimulatedNetworkLink {
  readonly serverTransport: ServerTransport;

  private readonly _rng: SeededRandom;
  private readonly _limits?: CanonicalLimits;
  private _latencyMs: number;
  private _jitterMs: number;
  private _dropRate: number;
  private _duplicateRate: number;
  private _reorderRate: number;
  private _wireEncode: boolean;

  private _nowMs = 0;
  private _orderSeq = 1;
  private _queue: InFlightPacket[] = [];

  private _serverMessageHandlers: Set<(clientId: string, msg: ClientMessage<any> | string) => void> = new Set();
  private _serverDisconnectHandlers: Set<(clientId: string) => void> = new Set();
  private _clientHandlers: Map<string, Set<(msg: ServerMessage | string) => void>> = new Map();

  private _sentPackets = 0;
  private _deliveredPackets = 0;
  private _droppedPackets = 0;
  private _duplicatedPackets = 0;
  private _sentBytes = 0;
  private _pendingDropped = 0;
  private _pendingDuplicated = 0;
  private _closed = false;

  constructor(condition: NetworkCondition = {}) {
    this._rng = new SeededRandom(condition.seed ?? 'sim-net-default');
    this._limits = condition.limits;
    this._latencyMs = clampNonNegative(condition.latencyMs, 0);
    this._jitterMs = clampNonNegative(condition.jitterMs, 0);
    this._dropRate = clampUnit(condition.dropRate, 0);
    this._duplicateRate = clampUnit(condition.duplicateRate, 0);
    this._reorderRate = clampUnit(condition.reorderRate, 0);
    this._wireEncode = Boolean(condition.wireEncode);

    this.serverTransport = {
      sendTo: (clientId, msg) => {
        if (this._closed || !this._clientHandlers.has(clientId)) return;
        this._enqueue('s2c', clientId, msg);
      },
      broadcast: (msg, excludeClientId) => {
        if (this._closed) return;
        for (const clientId of this._clientHandlers.keys()) {
          if (clientId === excludeClientId) continue;
          this._enqueue('s2c', clientId, msg);
        }
      },
      onMessage: (handler) => {
        this._serverMessageHandlers.add(handler);
        return () => {
          this._serverMessageHandlers.delete(handler);
        };
      },
      onDisconnect: (handler) => {
        this._serverDisconnectHandlers.add(handler);
        return () => {
          this._serverDisconnectHandlers.delete(handler);
        };
      },
      close: () => {
        this._closed = true;
        this._queue = [];
        this._serverMessageHandlers.clear();
        this._serverDisconnectHandlers.clear();
        this._clientHandlers.clear();
      },
    };
  }

  createClientTransport(clientId: string): ClientTransport {
    if (!this._clientHandlers.has(clientId)) {
      this._clientHandlers.set(clientId, new Set());
    }
    let closed = false;

    return {
      clientId,
      send: (msg) => {
        if (this._closed || closed) return;
        this._enqueue('c2s', clientId, msg);
      },
      onMessage: (handler) => {
        let set = this._clientHandlers.get(clientId);
        if (!set) {
          set = new Set();
          this._clientHandlers.set(clientId, set);
        }
        set.add(handler);
        return () => {
          set?.delete(handler);
        };
      },
      close: () => {
        if (closed) return;
        closed = true;
        this._clientHandlers.delete(clientId);
        for (const handler of Array.from(this._serverDisconnectHandlers)) {
          try {
            handler(clientId);
          } catch {
            // 전송 계층 콜백 예외 격리
          }
        }
      },
    };
  }

  setCondition(partial: Partial<NetworkCondition>): void {
    if (partial.latencyMs !== undefined) this._latencyMs = clampNonNegative(partial.latencyMs, this._latencyMs);
    if (partial.jitterMs !== undefined) this._jitterMs = clampNonNegative(partial.jitterMs, this._jitterMs);
    if (partial.dropRate !== undefined) this._dropRate = clampUnit(partial.dropRate, this._dropRate);
    if (partial.duplicateRate !== undefined) this._duplicateRate = clampUnit(partial.duplicateRate, this._duplicateRate);
    if (partial.reorderRate !== undefined) this._reorderRate = clampUnit(partial.reorderRate, this._reorderRate);
    if (partial.wireEncode !== undefined) this._wireEncode = Boolean(partial.wireEncode);
  }

  getCondition(): Required<Omit<NetworkCondition, 'seed' | 'limits'>> {
    return {
      latencyMs: this._latencyMs,
      jitterMs: this._jitterMs,
      dropRate: this._dropRate,
      duplicateRate: this._duplicateRate,
      reorderRate: this._reorderRate,
      wireEncode: this._wireEncode,
    };
  }

  /**
   * 네트워크 시뮬레이션 시간을 `deltaMs`만큼 진행시키고 도착한 패킷을 전달한다.
   */
  tick(deltaMs: number): NetworkTickResult {
    const safeDelta = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    this._nowMs += safeDelta;

    const due: InFlightPacket[] = [];
    const remaining: InFlightPacket[] = [];
    for (const pkt of this._queue) {
      if (pkt.deliverAtMs <= this._nowMs) due.push(pkt);
      else remaining.push(pkt);
    }
    this._queue = remaining;
    due.sort((a, b) => (a.deliverAtMs !== b.deliverAtMs ? a.deliverAtMs - b.deliverAtMs : a.orderSeq - b.orderSeq));

    let deliveredToServer = 0;
    let deliveredToClients = 0;
    for (const pkt of due) {
      if (pkt.direction === 'c2s') {
        this._deliverToServer(pkt.clientId, pkt.payload as ClientMessage<any> | string);
        deliveredToServer++;
      } else {
        this._deliverToClient(pkt.clientId, pkt.payload as ServerMessage | string);
        deliveredToClients++;
      }
      this._deliveredPackets++;
    }

    const dropped = this._pendingDropped;
    const duplicated = this._pendingDuplicated;
    this._pendingDropped = 0;
    this._pendingDuplicated = 0;

    return { deliveredToServer, deliveredToClients, dropped, duplicated };
  }

  /**
   * 드롭되지 않고 대기 중인 모든 패킷을 즉시 전달한다 (최대 5회 연쇄 전달 허용).
   */
  flushAll(maxRounds = 16): NetworkTickResult {
    let deliveredToServer = 0;
    let deliveredToClients = 0;
    let dropped = 0;
    let duplicated = 0;

    for (let round = 0; round < maxRounds; round++) {
      if (this._queue.length === 0) break;
      let maxDue = this._nowMs;
      for (const pkt of this._queue) {
        if (pkt.deliverAtMs > maxDue) maxDue = pkt.deliverAtMs;
      }
      const step = this.tick(Math.max(1, maxDue - this._nowMs));
      deliveredToServer += step.deliveredToServer;
      deliveredToClients += step.deliveredToClients;
      dropped += step.dropped;
      duplicated += step.duplicated;
    }

    return { deliveredToServer, deliveredToClients, dropped, duplicated };
  }

  getStats(): NetworkLinkStats {
    return {
      sentPackets: this._sentPackets,
      deliveredPackets: this._deliveredPackets,
      droppedPackets: this._droppedPackets,
      duplicatedPackets: this._duplicatedPackets,
      sentBytes: this._sentBytes,
      inFlightPackets: this._queue.length,
    };
  }

  resetStats(): void {
    this._sentPackets = 0;
    this._deliveredPackets = 0;
    this._droppedPackets = 0;
    this._duplicatedPackets = 0;
    this._sentBytes = 0;
    this._pendingDropped = 0;
    this._pendingDuplicated = 0;
  }

  private _enqueue(
    direction: 'c2s' | 's2c',
    clientId: string,
    raw: ClientMessage<any> | ServerMessage | string,
  ): void {
    this._sentPackets++;

    let payload: ClientMessage<any> | ServerMessage | string;
    if (typeof raw === 'string') {
      payload = raw;
      this._sentBytes += raw.length;
    } else if (this._wireEncode) {
      const encoded = encodeWireMessage(raw, this._limits);
      if (!encoded.ok) return;
      payload = encoded.value;
      this._sentBytes += encoded.value.length;
    } else {
      const serialized = JSON.stringify(raw);
      payload = JSON.parse(serialized);
      this._sentBytes += serialized.length;
    }

    if (this._dropRate > 0 && this._rng.chance(this._dropRate)) {
      this._droppedPackets++;
      this._pendingDropped++;
      return;
    }

    const jitter = this._jitterMs > 0 ? this._rng.next() * this._jitterMs : 0;
    let deliverAtMs = this._nowMs + this._latencyMs + jitter;
    if (this._reorderRate > 0 && this._rng.chance(this._reorderRate)) {
      deliverAtMs += Math.max(10, this._latencyMs * 0.75 + this._jitterMs);
    }

    this._queue.push({
      direction,
      clientId,
      payload,
      deliverAtMs,
      orderSeq: this._orderSeq++,
    });

    if (this._duplicateRate > 0 && this._rng.chance(this._duplicateRate)) {
      this._duplicatedPackets++;
      this._pendingDuplicated++;
      const dupPayload = typeof payload === 'string' ? payload : JSON.parse(JSON.stringify(payload));
      this._queue.push({
        direction,
        clientId,
        payload: dupPayload,
        deliverAtMs: deliverAtMs + 1,
        orderSeq: this._orderSeq++,
      });
    }
  }

  private _deliverToServer(clientId: string, msg: ClientMessage<any> | string): void {
    for (const handler of Array.from(this._serverMessageHandlers)) {
      try {
        handler(clientId, msg);
      } catch {
        // 전송 계층 핸들러 예외 격리
      }
    }
  }

  private _deliverToClient(clientId: string, msg: ServerMessage | string): void {
    const set = this._clientHandlers.get(clientId);
    if (!set) return;
    for (const handler of Array.from(set)) {
      try {
        handler(msg);
      } catch {
        // 전송 계층 핸들러 예외 격리
      }
    }
  }
}
