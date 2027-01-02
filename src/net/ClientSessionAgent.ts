/**
 * @module net/ClientSessionAgent
 * SimulationSession + SessionReconciler + ClientTransport를 결합한 클라이언트 예측·동기화 에이전트.
 * 패킷 유실이나 순서 역전으로 패치 적용에 실패하면 자동으로 `sync_request`를 발행해 권위 체크포인트로 복구한다.
 */

import type { EventMap } from '../core/EventBus';
import type { CoreEvents } from '../events';
import type { CanonicalLimits } from '../serialization/CanonicalCodec';
import {
  SessionReconciler,
  type SessionReconcileResult,
} from '../simulation/SessionReconciler';
import type {
  ActionPayloadMap,
  Input,
  SessionAdvanceResult,
  SessionFact,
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
import type { ClientTransport } from './SyncTransport';

export interface ClientSessionAgentOptions<
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
> {
  clientId: string;
  actor: string;
  session: SimulationSession<C, Events>;
  transport: ClientTransport;
  expectedSessionId?: string;
  limits?: CanonicalLimits;
  maxPredictedHistory?: number;
  onConfirmedFacts?: (facts: readonly SessionFact[]) => void;
  onReconcile?: (result: SessionReconcileResult) => void;
  onStatusChange?: (status: ClientAgentStatus) => void;
}

export interface ClientAgentStatus {
  readonly clientId: string;
  readonly actor: string;
  readonly connected: boolean;
  readonly sessionId?: string;
  readonly confirmedTick: number;
  readonly predictedTick: number;
  readonly confirmedHash: string;
  readonly predictedHash: string;
  readonly rollbacks: number;
  readonly fastPathMatches: number;
  readonly resyncRequests: number;
  readonly unackedInputs: number;
  readonly acceptedInputs: number;
  readonly rejectedInputs: number;
  readonly lastError?: string;
}

export class ClientSessionAgent<
  C extends ActionPayloadMap = ActionPayloadMap,
  Events extends EventMap = CoreEvents,
> {
  readonly clientId: string;
  readonly actor: string;
  readonly session: SimulationSession<C, Events>;
  readonly reconciler: SessionReconciler<C, Events>;

  private readonly _transport: ClientTransport;
  private readonly _limits?: CanonicalLimits;
  private readonly _onReconcile?: (result: SessionReconcileResult) => void;
  private readonly _onStatusChange?: (status: ClientAgentStatus) => void;

  private _unsubMessage?: () => void;
  private _connected = false;
  private _sessionId?: string;
  private _nextSeq = 1;
  private _rollbacks = 0;
  private _fastPathMatches = 0;
  private _resyncRequests = 0;
  private _acceptedInputs = 0;
  private _rejectedInputs = 0;
  private _lastError?: string;
  private _inSyncHandler = false;

  constructor(options: ClientSessionAgentOptions<C, Events>) {
    this.clientId = options.clientId;
    this.actor = options.actor;
    this.session = options.session;
    this._transport = options.transport;
    this._limits = options.limits;
    this._sessionId = options.expectedSessionId;
    this._onReconcile = options.onReconcile;
    this._onStatusChange = options.onStatusChange;

    this.reconciler = new SessionReconciler<C, Events>(options.session, {
      expectedSessionId: options.expectedSessionId,
      limits: options.limits,
      maxPredictedHistory: options.maxPredictedHistory,
      onConfirmedFacts: options.onConfirmedFacts,
    });

    this._unsubMessage = this._transport.onMessage((raw) => {
      this._handleServerMessage(raw);
    });
  }

  connect(): void {
    this._send({
      v: SYNC_PROTOCOL_VERSION,
      kind: 'join',
      clientId: this.clientId,
      actor: this.actor,
      manifestId: this.session.manifestId,
    });
  }

  disconnect(): void {
    if (this._connected) {
      this._send({
        v: SYNC_PROTOCOL_VERSION,
        kind: 'leave',
        clientId: this.clientId,
      });
    }
    this._connected = false;
    this._unsubMessage?.();
    this._unsubMessage = undefined;
    this.reconciler.dispose();
    this._emitStatus();
  }

  sendInput<K extends keyof C & string>(
    type: K,
    payload: C[K],
    targetTick?: number,
  ): SessionResult<Input<C>> {
    const seq = this._nextSeq++;
    const tick = targetTick ?? Math.max(this.session.tick + 1, this.reconciler.confirmedTick + 1);
    const input = {
      type,
      payload,
      actor: this.actor,
      seq,
      tick,
    } as Input<C>;

    const res = this.reconciler.predictInput(input);
    if (!res.ok) {
      return { ok: false, code: res.code, path: res.path, message: res.message };
    }

    this._send({
      v: SYNC_PROTOCOL_VERSION,
      kind: 'input',
      clientId: this.clientId,
      input,
    });
    this._emitStatus();
    return { ok: true, value: input } as SessionResult<Input<C>>;
  }

  stepPrediction(count = 1): SessionResult<SessionStepOutcome[]> {
    const res = this.reconciler.stepPrediction(count);
    if (res.ok) this._emitStatus();
    return res;
  }

  advancePrediction(frameDeltaMs: number): SessionAdvanceResult {
    const res = this.reconciler.advancePrediction(frameDeltaMs);
    if (res.ok) this._emitStatus();
    return res;
  }

  requestResync(reason: 'initial' | 'desync' | 'expired' = 'desync'): void {
    this._resyncRequests++;
    this._send({
      v: SYNC_PROTOCOL_VERSION,
      kind: 'sync_request',
      clientId: this.clientId,
      reason,
    });
    this._emitStatus();
  }

  getStatus(): ClientAgentStatus {
    return {
      clientId: this.clientId,
      actor: this.actor,
      connected: this._connected,
      sessionId: this._sessionId,
      confirmedTick: this.reconciler.confirmedTick,
      predictedTick: this.session.tick,
      confirmedHash: this.reconciler.confirmedHash,
      predictedHash: this.session.computeStateHash(),
      rollbacks: this._rollbacks,
      fastPathMatches: this._fastPathMatches,
      resyncRequests: this._resyncRequests,
      unackedInputs: this.reconciler.unackedInputCount,
      acceptedInputs: this._acceptedInputs,
      rejectedInputs: this._rejectedInputs,
      lastError: this._lastError,
    };
  }

  private _handleServerMessage(raw: ServerMessage | string): void {
    const decoded = decodeWireMessage<ServerMessage>(raw, this._limits);
    if (!decoded.ok) {
      this._lastError = decoded.message;
      this._emitStatus();
      return;
    }

    const msg = decoded.value;
    switch (msg.kind) {
      case 'welcome': {
        if (msg.clientId !== this.clientId || msg.actor !== this.actor ||
            msg.manifestId !== this.session.manifestId || (this._sessionId && msg.sessionId !== this._sessionId)) {
          this._lastError = 'Unexpected welcome identity, manifest or session';
          this._emitStatus();
          return;
        }
        this._connected = true;
        this._sessionId = msg.sessionId;
        this._lastError = undefined;
        this._emitStatus();
        break;
      }
      case 'input_ack': {
        if (msg.clientId !== this.clientId || msg.actor !== this.actor) {
          this._lastError = 'Unexpected input acknowledgement identity';
          this._emitStatus();
          return;
        }
        if (msg.accepted) this._acceptedInputs++;
        else this._rejectedInputs++;
        this._emitStatus();
        break;
      }
      case 'sync': {
        if (!this._sessionId || msg.sessionId !== this._sessionId) {
          this._lastError = 'Unexpected sync session; connect to the expected room first';
          this._emitStatus();
          return;
        }
        const { payload } = msg;
        if (payload.kind === 'up_to_date') {
          this._emitStatus();
          return;
        }
        if (payload.kind === 'checkpoint') {
          const result = this.reconciler.reconcileWithCheckpoint(payload.checkpoint);
          if (result.ok) {
            if (result.rollbackPerformed) this._rollbacks++;
            else this._fastPathMatches++;
            this._sendAck(result.confirmedTick, result.confirmedHash);
          } else {
            this._lastError = result.message;
          }
          this._onReconcile?.(result);
          this._emitStatus();
          return;
        }
        if (payload.kind === 'patch') {
          if (payload.patch.tick <= this.reconciler.confirmedTick) {
            // 중복/지각 패치 수신 시 현재 확정 커서를 서버에 재통지 (유실된 ACK 복구)
            this._sendAck(this.reconciler.confirmedTick, this.reconciler.confirmedHash);
            return;
          }
          const result = this.reconciler.reconcileWithPatch(payload.patch);
          if (result.ok) {
            if (result.rollbackPerformed) this._rollbacks++;
            else this._fastPathMatches++;
            this._sendAck(result.confirmedTick, result.confirmedHash);
          } else {
            this._lastError = result.message;
            if (result.needsCheckpoint && !this._inSyncHandler) {
              this._inSyncHandler = true;
              try {
                // 서버가 유실된 ACK를 알고 최신 커서 기준으로 패치/체크포인트를 보낼 수 있게 병행 전송
                this._sendAck(this.reconciler.confirmedTick, this.reconciler.confirmedHash);
                this.requestResync('desync');
              } finally {
                this._inSyncHandler = false;
              }
            }
          }
          this._onReconcile?.(result);
          this._emitStatus();
          return;
        }
        break;
      }
      case 'error': {
        this._lastError = `${msg.code}: ${msg.message}`;
        this._emitStatus();
        break;
      }
    }
  }

  private _sendAck(tick: number, hash: string): void {
    this._send({
      v: SYNC_PROTOCOL_VERSION,
      kind: 'ack',
      clientId: this.clientId,
      tick,
      hash,
    });
  }

  private _send(msg: ClientMessage<C>): void {
    this._transport.send(msg);
  }

  private _emitStatus(): void {
    if (this._onStatusChange) {
      this._onStatusChange(this.getStatus());
    }
  }
}
