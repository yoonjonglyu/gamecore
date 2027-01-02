/**
 * @module net/SyncProtocol
 * 플랫폼 독립적 권위 멀티플레이어 와이어 프로토콜 메시지 정의 및 엄격 코덱.
 * 모든 메시지는 `CanonicalCodec`을 통해 프로토타입 오염 키, 비유한 수, 바이트 상한을 검증한다.
 */

import {
  CanonicalLimits,
  CodecResult,
  canonicalizeJson,
  canonicalStringify,
  parseCanonicalJson,
} from '../serialization/CanonicalCodec';
import type { SyncPayload } from '../serialization/SessionPatch';
import type {
  ActionPayloadMap,
  Input,
  SessionErrorCode,
} from '../simulation/SimulationSession';

export const SYNC_PROTOCOL_VERSION = 1 as const;

export type SyncProtocolVersion = typeof SYNC_PROTOCOL_VERSION;

export type ClientJoinMessage = {
  readonly v: SyncProtocolVersion;
  readonly kind: 'join';
  readonly clientId: string;
  readonly actor: string;
  readonly manifestId?: string;
  readonly resumeTick?: number;
  readonly resumeHash?: string;
};

export type ClientInputMessage<C extends ActionPayloadMap = ActionPayloadMap> = {
  readonly v: SyncProtocolVersion;
  readonly kind: 'input';
  readonly clientId: string;
  readonly input: Input<C>;
};

export type ClientAckMessage = {
  readonly v: SyncProtocolVersion;
  readonly kind: 'ack';
  readonly clientId: string;
  readonly tick: number;
  readonly hash: string;
};

export type ClientSyncRequestMessage = {
  readonly v: SyncProtocolVersion;
  readonly kind: 'sync_request';
  readonly clientId: string;
  readonly reason: 'initial' | 'desync' | 'expired';
};

export type ClientLeaveMessage = {
  readonly v: SyncProtocolVersion;
  readonly kind: 'leave';
  readonly clientId: string;
};

export type ClientMessage<C extends ActionPayloadMap = ActionPayloadMap> =
  | ClientJoinMessage
  | ClientInputMessage<C>
  | ClientAckMessage
  | ClientSyncRequestMessage
  | ClientLeaveMessage;

export type ServerWelcomeMessage = {
  readonly v: SyncProtocolVersion;
  readonly kind: 'welcome';
  readonly sessionId: string;
  readonly manifestId: string;
  readonly clientId: string;
  readonly actor: string;
  readonly tick: number;
  readonly hash: string;
};

export type ServerInputAckMessage = {
  readonly v: SyncProtocolVersion;
  readonly kind: 'input_ack';
  readonly clientId: string;
  readonly actor: string;
  readonly seq: number;
  readonly tick: number;
  readonly accepted: boolean;
  readonly code?: SessionErrorCode;
  readonly message?: string;
};

export type ServerSyncMessage = {
  readonly v: SyncProtocolVersion;
  readonly kind: 'sync';
  readonly sessionId: string;
  readonly payload: SyncPayload;
};

export type ServerErrorMessage = {
  readonly v: SyncProtocolVersion;
  readonly kind: 'error';
  readonly code: string;
  readonly message: string;
};

export type ServerMessage =
  | ServerWelcomeMessage
  | ServerInputAckMessage
  | ServerSyncMessage
  | ServerErrorMessage;

export type WireMessage<C extends ActionPayloadMap = ActionPayloadMap> =
  | ClientMessage<C>
  | ServerMessage;

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isNonEmptySafeId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !RESERVED_KEYS.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isTick(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isValidWireShape(msg: unknown): msg is WireMessage {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return false;
  const m = msg as Record<string, unknown>;
  if (m.v !== SYNC_PROTOCOL_VERSION || typeof m.kind !== 'string') return false;

  switch (m.kind) {
    case 'join':
      return (
        isNonEmptySafeId(m.clientId) &&
        isNonEmptySafeId(m.actor) &&
        (m.manifestId === undefined || typeof m.manifestId === 'string') &&
        (m.resumeTick === undefined || (Number.isSafeInteger(m.resumeTick) && (m.resumeTick as number) >= 0)) &&
        (m.resumeHash === undefined || typeof m.resumeHash === 'string')
      );
    case 'input': {
      if (!isNonEmptySafeId(m.clientId)) return false;
      const inp = m.input as Record<string, unknown> | undefined;
      return Boolean(
        inp &&
          typeof inp === 'object' &&
          !Array.isArray(inp) &&
          typeof inp.type === 'string' &&
          inp.type.length > 0 &&
          isNonEmptySafeId(inp.actor) &&
          Number.isSafeInteger(inp.seq) &&
          (inp.seq as number) >= 0 &&
          Number.isSafeInteger(inp.tick) &&
          (inp.tick as number) >= 1 &&
          'payload' in inp,
      );
    }
    case 'ack':
      return (
        isNonEmptySafeId(m.clientId) &&
        Number.isSafeInteger(m.tick) &&
        (m.tick as number) >= 0 &&
        typeof m.hash === 'string' &&
        m.hash.length > 0
      );
    case 'sync_request':
      return (
        isNonEmptySafeId(m.clientId) &&
        (m.reason === 'initial' || m.reason === 'desync' || m.reason === 'expired')
      );
    case 'leave':
      return isNonEmptySafeId(m.clientId);
    case 'welcome':
      return (
        isNonEmptySafeId(m.sessionId) &&
        typeof m.manifestId === 'string' &&
        isNonEmptySafeId(m.clientId) &&
        isNonEmptySafeId(m.actor) &&
        Number.isSafeInteger(m.tick) &&
        (m.tick as number) >= 0 &&
        typeof m.hash === 'string'
      );
    case 'input_ack':
      return (
        isNonEmptySafeId(m.clientId) &&
        isNonEmptySafeId(m.actor) &&
        Number.isSafeInteger(m.seq) &&
        (m.seq as number) >= 0 &&
        Number.isSafeInteger(m.tick) &&
        (m.tick as number) >= 1 &&
        typeof m.accepted === 'boolean'
      );
    case 'sync': {
      if (!isNonEmptySafeId(m.sessionId)) return false;
      const payload = m.payload as Record<string, unknown> | undefined;
      if (!isRecord(payload)) return false;
      if (payload.kind === 'up_to_date') return isTick(payload.tick) && typeof payload.hash === 'string';
      if (payload.kind === 'patch') {
        const patch = payload.patch;
        return isRecord(patch) && patch.session === m.sessionId && typeof patch.manifestId === 'string' &&
          patch.hashSchema === 1 && isTick(patch.tick) && isTick(patch.baseTick) &&
          typeof patch.hash === 'string' && typeof patch.baseHash === 'string' &&
          Array.isArray(patch.ops) && isRecord(patch.tail);
      }
      if (payload.kind === 'checkpoint') {
        const cp = payload.checkpoint;
        return isRecord(cp) && cp.format === 1 && cp.hashSchema === 1 &&
          typeof cp.manifestId === 'string' && typeof cp.stateHash === 'string' &&
          isRecord(cp.clock) && isRecord(cp.state) && isTick(cp.state.tick) && isRecord(cp.ingress);
      }
      return false;
    }
    case 'error':
      return typeof m.code === 'string' && typeof m.message === 'string';
    default:
      return false;
  }
}

/**
 * 와이어 메시지를 정규 JSON 문자열로 검증·직렬화한다.
 */
export function encodeWireMessage(
  msg: WireMessage<any>,
  limits?: CanonicalLimits,
): CodecResult<string> {
  if (!isValidWireShape(msg)) {
    return {
      ok: false,
      code: 'invalid_json',
      path: '$',
      message: 'Invalid wire message shape or unsupported protocol version',
    };
  }
  return canonicalStringify(msg, limits);
}

/**
 * 수신한 와이어 메시지(문자열 또는 객체)를 엄격 검증·정규화하여 디코딩한다.
 */
export function decodeWireMessage<T extends WireMessage<any> = WireMessage<any>>(
  raw: string | unknown,
  limits?: CanonicalLimits,
): CodecResult<T> {
  const parsed =
    typeof raw === 'string'
      ? parseCanonicalJson(raw, limits)
      : canonicalizeJson(raw, limits);

  if (!parsed.ok) return parsed;
  if (!isValidWireShape(parsed.value)) {
    return {
      ok: false,
      code: 'invalid_json',
      path: '$',
      message: 'Invalid wire message shape or unsupported protocol version',
    };
  }
  return { ok: true, value: parsed.value as unknown as T };
}
