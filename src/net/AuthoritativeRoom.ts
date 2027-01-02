/**
 * @module net/AuthoritativeRoom
 * SimulationSession + SessionPatchLog + SessionReplayRecorder + ServerTransport를
 * 하나로 묶는 턴키 권위 멀티플레이어 룸 오케스트레이터.
 * - `join` 시 manifestId 검증 및 초기 체크포인트 즉시 동기화
 * - `input` 시 행위자 사칭 차단(`authorizeInput`) 및 틱당 할당량(`maxInputsPerClientPerTick`) 강제
 * - `ack` 기반 소비자 커서 갱신 및 `sync_request` 자동 전체 체크포인트 복구
 */

import type { EventMap } from '../core/EventBus';
import type { CoreEvents } from '../events';
import type { CanonicalLimits } from '../serialization/CanonicalCodec';
import { SessionPatchLog, type SyncPayload } from '../serialization/SessionPatch';
import {
  SessionReplayRecorder,
  type SessionReplayData,
} from '../simulation/SessionReplay';
import type {
  ActionPayloadMap,
  Input,
  SessionAdvanceResult,
  SessionResult,
  SessionStepOutcome,
  SimulationSession,
} from '../simulation/SimulationSession';
import {
  SYNC_PROTOCOL_VERSION,
  decodeWireMessage,
  type ClientMessage,
  type ServerMessage,
} from './SyncProtocol';
import type { ServerTransport } from './SyncTransport';

export interface AuthoritativeRoomOptions<
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
> {
  sessionId: string;
  session: SimulationSession<C, Events>;
  transport: ServerTransport;
  patchLog?: SessionPatchLog;
  limits?: CanonicalLimits;
  /** Host admission check: bind the authenticated transport identity to the claimed actor. Required for untrusted networks. */
  authorizeJoin?: (clientId: string, actor: string) => true | string;
  /** 입력 권한 검사기 (기본값: `input.actor === actor` 강제) */
  authorizeInput?: (clientId: string, actor: string, input: Input<C>) => true | string;
  /** 틱당 클라이언트당 허용 최대 입력 수 (기본값: 32) */
  maxInputsPerClientPerTick?: number;
  /** 룸 진행 내역 자동 리플레이 녹화 여부 (기본값: false) */
  recordReplay?: boolean;
  /** 몇 틱마다 피어 동기화를 푸시할지 (기본값: 1) */
  syncEveryTicks?: number;
}

export interface RoomPeerInfo {
  readonly clientId: string;
  readonly actor: string;
  readonly joinedAtTick: number;
  readonly ackedTick: number;
  readonly ackedHash?: string;
}

interface InternalPeer {
  clientId: string;
  actor: string;
  joinedAtTick: number;
  ackedTick: number;
  ackedHash?: string;
  inputsThisTick: number;
}

export class AuthoritativeRoom<
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
> {
  readonly sessionId: string;
  readonly session: SimulationSession<C, Events>;
  readonly patchLog: SessionPatchLog;

  private readonly _transport: ServerTransport;
  private readonly _limits?: CanonicalLimits;
  private readonly _authorizeJoin?: (clientId: string, actor: string) => true | string;
  private readonly _authorizeInput: (clientId: string, actor: string, input: Input<C>) => true | string;
  private readonly _maxInputsPerClientPerTick: number;
  private readonly _syncEveryTicks: number;
  private readonly _recorder?: SessionReplayRecorder<C>;

  private _peers: Map<string, InternalPeer> = new Map();
  private _unsubMessage?: () => void;
  private _unsubDisconnect?: () => void;
  private _closed = false;

  constructor(options: AuthoritativeRoomOptions<C, Events>) {
    this.sessionId = options.sessionId;
    this.session = options.session;
    this._transport = options.transport;
    this._limits = options.limits;
    this._authorizeJoin = options.authorizeJoin;
    this._authorizeInput =
      options.authorizeInput ??
      ((_clientId, actor, input) =>
        input.actor === actor ? true : `Actor spoofing denied: expected '${actor}', got '${input.actor}'`);
    this._maxInputsPerClientPerTick =
      Number.isSafeInteger(options.maxInputsPerClientPerTick) && options.maxInputsPerClientPerTick! >= 1
        ? options.maxInputsPerClientPerTick!
        : 32;
    this._syncEveryTicks =
      Number.isSafeInteger(options.syncEveryTicks) && options.syncEveryTicks! >= 1
        ? options.syncEveryTicks!
        : 1;

    this.patchLog = options.patchLog ?? new SessionPatchLog({ sessionId: options.sessionId, limits: options.limits });
    if (this.patchLog.latestTick < 0) {
      this.patchLog.record(this.session);
    }

    if (options.recordReplay) {
      this._recorder = new SessionReplayRecorder<C>({ checkpointInterval: 1, limits: options.limits });
      this._recorder.start(this.session);
    }

    this._unsubMessage = this._transport.onMessage((clientId, raw) => {
      if (this._closed) return;
      this._handleClientMessage(clientId, raw);
    });

    if (this._transport.onDisconnect) {
      this._unsubDisconnect = this._transport.onDisconnect((clientId) => {
        this._removePeer(clientId);
      });
    }
  }

  get peerCount(): number {
    return this._peers.size;
  }

  getPeers(): RoomPeerInfo[] {
    return Array.from(this._peers.values()).map((p) => ({
      clientId: p.clientId,
      actor: p.actor,
      joinedAtTick: p.joinedAtTick,
      ackedTick: p.ackedTick,
      ackedHash: p.ackedHash,
    }));
  }

  /**
   * 권위 틱을 `count`회 진행하고 이력 기록·리플레이 수집·피어 동기화를 수행한다.
   */
  step(count = 1): SessionResult<SessionStepOutcome[]> {
    if (this._closed) {
      return { ok: false, code: 'session_paused', message: 'AuthoritativeRoom is closed' };
    }
    this._resetInputQuotas();
    const res = this.session.step(count);
    if (!res.ok) return res;

    this.patchLog.record(this.session);
    this._recorder?.captureStep(this.session, true);

    if (this.session.tick % this._syncEveryTicks === 0) {
      this.syncAllPeers();
    }
    return res;
  }

  /**
   * 실시간 모드 프레임 진행 후 변경이 발생하면 이력 기록 및 피어 동기화를 수행한다.
   */
  advance(frameDeltaMs: number): SessionAdvanceResult {
    if (this._closed) {
      return { ok: false, code: 'system_error', message: 'AuthoritativeRoom is closed' };
    }
    const prevTick = this.session.tick;
    const res = this.session.advance(frameDeltaMs);
    if (!res.ok) return res;

    if (this.session.tick !== prevTick) {
      this._resetInputQuotas();
      this.patchLog.record(this.session);
      this._recorder?.captureStep(this.session, true);
      if (this.session.tick % this._syncEveryTicks === 0) {
        this.syncAllPeers();
      }
    }
    return res;
  }

  /**
   * 특정 피어에게 패치 또는 전체 체크포인트 동기화 메시지를 전송한다.
   */
  syncPeer(clientId: string, forceCheckpoint = false): SyncPayload | undefined {
    const peer = this._peers.get(clientId);
    if (!peer) return undefined;

    if (this.patchLog.latestTick < this.session.tick) {
      this.patchLog.record(this.session);
    }

    let payload: SyncPayload | undefined;
    if (forceCheckpoint) {
      const cp = this.session.captureCheckpoint();
      payload = {
        kind: 'checkpoint',
        checkpoint: cp,
        reason: peer.ackedHash === undefined ? 'unknown_consumer' : 'cursor_expired',
      };
    } else {
      payload = this.patchLog.pullSync(clientId);
      if (!payload || payload.kind === 'up_to_date') {
        return payload;
      }
    }

    this._send(clientId, {
      v: SYNC_PROTOCOL_VERSION,
      kind: 'sync',
      sessionId: this.sessionId,
      payload,
    });
    return payload;
  }

  /**
   * 모든 연결된 피어에게 동기화를 푸시하고 실제 전송된 피어 수를 반환한다.
   */
  syncAllPeers(): number {
    let sent = 0;
    for (const clientId of this._peers.keys()) {
      const payload = this.syncPeer(clientId, false);
      if (payload && payload.kind !== 'up_to_date') {
        sent++;
      }
    }
    return sent;
  }

  /**
   * `recordReplay: true`로 생성된 경우 현재까지의 리플레이 데이터를 반환한다.
   */
  exportReplay(): SessionReplayData<C> | undefined {
    if (!this._recorder) return undefined;
    return this._recorder.finalize(this.session.tick);
  }

  close(): void {
    if (this._closed) return;
    this._closed = true;
    this._unsubMessage?.();
    this._unsubDisconnect?.();
    this._unsubMessage = undefined;
    this._unsubDisconnect = undefined;
    this._peers.clear();
  }

  private _handleClientMessage(transportClientId: string, raw: ClientMessage<any> | string): void {
    const decoded = decodeWireMessage<ClientMessage<C>>(raw, this._limits);
    if (!decoded.ok) {
      this._send(transportClientId, {
        v: SYNC_PROTOCOL_VERSION,
        kind: 'error',
        code: 'invalid_message',
        message: decoded.message,
      });
      return;
    }

    const msg = decoded.value;
    // 전송 계층 clientId와 메시지 clientId 불일치 차단
    if ('clientId' in msg && msg.clientId !== transportClientId) {
      this._send(transportClientId, {
        v: SYNC_PROTOCOL_VERSION,
        kind: 'error',
        code: 'client_id_mismatch',
        message: `Expected clientId '${transportClientId}', got '${msg.clientId}'`,
      });
      return;
    }

    switch (msg.kind) {
      case 'join': {
        if (msg.manifestId !== this.session.manifestId) {
          this._send(transportClientId, {
            v: SYNC_PROTOCOL_VERSION,
            kind: 'error',
            code: 'manifest_mismatch',
            message: `Manifest mismatch: expected '${this.session.manifestId}', got '${msg.manifestId}'`,
          });
          return;
        }
        const existing = this._peers.get(transportClientId);
        let admission: true | string = true;
        if (this._authorizeJoin) {
          try {
            const decision = this._authorizeJoin(transportClientId, msg.actor);
            admission = decision === true ? true : typeof decision === 'string' ? decision : 'Join authorization denied';
          } catch {
            admission = 'Join authorization failed';
          }
        }
        if (admission !== true || (existing && existing.actor !== msg.actor)) {
          this._send(transportClientId, {
            v: SYNC_PROTOCOL_VERSION, kind: 'error', code: 'join_denied',
            message: admission !== true ? admission : 'Actor cannot change on an existing peer',
          });
          return;
        }
        const currentHash = this.session.computeStateHash();
        // Duplicate/retried join refreshes the snapshot, not identity or per-tick quota.
        const peer: InternalPeer = existing ?? {
          clientId: transportClientId,
          actor: msg.actor,
          joinedAtTick: this.session.tick,
          ackedTick: -1,
          ackedHash: undefined,
          inputsThisTick: 0,
        };
        this._peers.set(transportClientId, peer);
        if (!existing) this.patchLog.removeConsumer(transportClientId);

        this._send(transportClientId, {
          v: SYNC_PROTOCOL_VERSION,
          kind: 'welcome',
          sessionId: this.sessionId,
          manifestId: this.session.manifestId,
          clientId: transportClientId,
          actor: msg.actor,
          tick: this.session.tick,
          hash: currentHash,
        });
        // 초기(또는 중도 합류) 피어에게 즉시 전체 체크포인트 전송
        this.syncPeer(transportClientId, true);
        break;
      }
      case 'input': {
        const peer = this._peers.get(transportClientId);
        if (!peer) {
          this._send(transportClientId, {
            v: SYNC_PROTOCOL_VERSION,
            kind: 'error',
            code: 'not_joined',
            message: `Client '${transportClientId}' must join before submitting inputs`,
          });
          return;
        }
        const auth = this._authorizeInput(peer.clientId, peer.actor, msg.input);
        if (auth !== true) {
          this._send(transportClientId, {
            v: SYNC_PROTOCOL_VERSION,
            kind: 'input_ack',
            clientId: peer.clientId,
            actor: msg.input.actor,
            seq: msg.input.seq,
            tick: msg.input.tick,
            accepted: false,
            code: 'validation_failed',
            message: auth,
          });
          return;
        }
        if (peer.inputsThisTick >= this._maxInputsPerClientPerTick) {
          this._send(transportClientId, {
            v: SYNC_PROTOCOL_VERSION,
            kind: 'input_ack',
            clientId: peer.clientId,
            actor: msg.input.actor,
            seq: msg.input.seq,
            tick: msg.input.tick,
            accepted: false,
            code: 'validation_failed',
            message: `Rate limit exceeded (max ${this._maxInputsPerClientPerTick} inputs/tick)`,
          });
          return;
        }
        peer.inputsThisTick++;
        const submitted = this.session.submit(msg.input);
        if (submitted.ok) {
          this._recorder?.recordInput(msg.input);
          this._send(transportClientId, {
            v: SYNC_PROTOCOL_VERSION,
            kind: 'input_ack',
            clientId: peer.clientId,
            actor: msg.input.actor,
            seq: msg.input.seq,
            tick: msg.input.tick,
            accepted: true,
          });
        } else {
          this._send(transportClientId, {
            v: SYNC_PROTOCOL_VERSION,
            kind: 'input_ack',
            clientId: peer.clientId,
            actor: msg.input.actor,
            seq: msg.input.seq,
            tick: msg.input.tick,
            accepted: false,
            code: submitted.code,
            message: submitted.message,
          });
        }
        break;
      }
      case 'ack': {
        const peer = this._peers.get(transportClientId);
        if (!peer) return;
        if (msg.tick >= peer.ackedTick && msg.tick <= this.session.tick) {
          peer.ackedTick = msg.tick;
          peer.ackedHash = msg.hash;
          this.patchLog.ackConsumer(transportClientId, msg.tick, msg.hash);
        }
        break;
      }
      case 'sync_request': {
        if (!this._peers.has(transportClientId)) return;
        this.syncPeer(transportClientId, true);
        break;
      }
      case 'leave': {
        this._removePeer(transportClientId);
        break;
      }
    }
  }

  private _resetInputQuotas(): void {
    for (const peer of this._peers.values()) {
      peer.inputsThisTick = 0;
    }
  }

  private _removePeer(clientId: string): void {
    this._peers.delete(clientId);
    this.patchLog.removeConsumer(clientId);
  }

  private _send(clientId: string, msg: ServerMessage): void {
    this._transport.sendTo(clientId, msg);
  }
}
