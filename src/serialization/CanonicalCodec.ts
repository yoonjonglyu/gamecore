/**
 * @module serialization/CanonicalCodec
 * 해시·체크포인트·차분이 공유하는 정규 JSON 코덱 및 입력 경계 검증기.
 * 순환 참조, 함수, undefined, 비유한 수, 프로토타입 오염 키를 거절하고,
 * 음의 0(-0)을 0으로 정규화하며, 레코드 키를 UTF-16 코드 단위순으로 정렬한다.
 */

import { sha256 } from './crypto';

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export type CodecErrorCode =
  | 'forbidden_key'
  | 'non_finite_number'
  | 'unsupported_type'
  | 'circular_reference'
  | 'max_depth_exceeded'
  | 'max_items_exceeded'
  | 'max_string_length_exceeded'
  | 'max_bytes_exceeded'
  | 'invalid_json';

export type CodecResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: CodecErrorCode; path: string; message: string };

export interface CanonicalLimits {
  /** 최대 UTF-8 바이트 크기 (기본값: 8MB) */
  maxBytes?: number;
  /** 최대 중첩 깊이 (기본값: 32) */
  maxDepth?: number;
  /** 최대 전체 노드/항목 수 (기본값: 200_000) */
  maxItems?: number;
  /** 단일 문자열 최대 길이 (기본값: 262_144) */
  maxStringLength?: number;
  /** BigInt를 10진 문자열로 변환 허용 여부 (기본값: false) */
  allowBigInt?: boolean;
}

export const DEFAULT_CANONICAL_LIMITS: Required<CanonicalLimits> = {
  maxBytes: 8 * 1024 * 1024,
  maxDepth: 32,
  maxItems: 200_000,
  maxStringLength: 262_144,
  allowBigInt: false,
};

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * UTF-16 코드 단위순 문자열 비교 (로케일 비의존적 결정론 정렬)
 */
export function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * UTF-8 인코딩 기준 바이트 길이 계산 (Node/Browser 무의존 순수 TS)
 */
export function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * 임의의 값을 정규 Json 트리로 검증·정규화한다.
 */
export function canonicalizeJson(
  value: unknown,
  limits: CanonicalLimits = {},
): CodecResult<Json> {
  const maxDepth = limits.maxDepth ?? DEFAULT_CANONICAL_LIMITS.maxDepth;
  const maxItems = limits.maxItems ?? DEFAULT_CANONICAL_LIMITS.maxItems;
  const maxStringLength = limits.maxStringLength ?? DEFAULT_CANONICAL_LIMITS.maxStringLength;
  const allowBigInt = limits.allowBigInt ?? DEFAULT_CANONICAL_LIMITS.allowBigInt;

  let itemCount = 0;
  const ancestors = new Set<object>();

  const visit = (val: unknown, depth: number, path: string): CodecResult<Json> => {
    itemCount += 1;
    if (itemCount > maxItems) {
      return {
        ok: false,
        code: 'max_items_exceeded',
        path,
        message: `Canonical item limit exceeded (${maxItems}) at '${path}'`,
      };
    }

    if (depth > maxDepth) {
      return {
        ok: false,
        code: 'max_depth_exceeded',
        path,
        message: `Canonical nesting depth limit exceeded (${maxDepth}) at '${path}'`,
      };
    }

    if (val === null) {
      return { ok: true, value: null };
    }

    const t = typeof val;
    if (t === 'boolean') {
      return { ok: true, value: val as boolean };
    }

    if (t === 'number') {
      const num = val as number;
      if (!Number.isFinite(num)) {
        return {
          ok: false,
          code: 'non_finite_number',
          path,
          message: `Non-finite number (${String(num)}) is not allowed at '${path}'`,
        };
      }
      // 음의 0 정규화 (-0 -> 0)
      return { ok: true, value: Object.is(num, -0) ? 0 : num };
    }

    if (t === 'string') {
      const str = val as string;
      if (str.length > maxStringLength) {
        return {
          ok: false,
          code: 'max_string_length_exceeded',
          path,
          message: `String length (${str.length}) exceeds limit (${maxStringLength}) at '${path}'`,
        };
      }
      return { ok: true, value: str };
    }

    if (t === 'bigint') {
      if (!allowBigInt) {
        return {
          ok: false,
          code: 'unsupported_type',
          path,
          message: `BigInt is not allowed without allowBigInt at '${path}'`,
        };
      }
      return { ok: true, value: (val as bigint).toString(10) };
    }

    if (t !== 'object') {
      return {
        ok: false,
        code: 'unsupported_type',
        path,
        message: `Unsupported value type '${t}' at '${path}'`,
      };
    }

    const obj = val as object;
    if (ancestors.has(obj)) {
      return {
        ok: false,
        code: 'circular_reference',
        path,
        message: `Circular reference detected at '${path}'`,
      };
    }

    ancestors.add(obj);
    try {
      if (Array.isArray(obj)) {
        const result: Json[] = new Array(obj.length);
        for (let i = 0; i < obj.length; i++) {
          const itemPath = `${path}[${i}]`;
          const child = visit(obj[i], depth + 1, itemPath);
          if (!child.ok) return child;
          result[i] = child.value;
        }
        return { ok: true, value: result };
      }

      if (obj instanceof Set) {
        const items: Json[] = [];
        let idx = 0;
        for (const entry of obj.values()) {
          const child = visit(entry, depth + 1, `${path}<set>[${idx++}]`);
          if (!child.ok) return child;
          items.push(child.value);
        }
        items.sort((a, b) => compareCodePoint(JSON.stringify(a), JSON.stringify(b)));
        return { ok: true, value: items };
      }

      if (obj instanceof Map) {
        const entries: [string, Json][] = [];
        for (const [k, v] of obj.entries()) {
          if (typeof k !== 'string' && typeof k !== 'number') {
            return {
              ok: false,
              code: 'unsupported_type',
              path: `${path}<map>`,
              message: `Map keys must be string or number at '${path}'`,
            };
          }
          const keyStr = String(k);
          if (FORBIDDEN_KEYS.has(keyStr)) {
            return {
              ok: false,
              code: 'forbidden_key',
              path: `${path}.${keyStr}`,
              message: `Forbidden key '${keyStr}' at '${path}'`,
            };
          }
          const child = visit(v, depth + 1, `${path}<map>.${keyStr}`);
          if (!child.ok) return child;
          entries.push([keyStr, child.value]);
        }
        entries.sort((a, b) => compareCodePoint(a[0], b[0]));
        return { ok: true, value: entries as unknown as Json };
      }

      const record = obj as Record<string, unknown>;
      const keys = Object.keys(record).sort(compareCodePoint);
      const sorted: { [key: string]: Json } = Object.create(null);

      for (const key of keys) {
        const childPath = path === '$' ? `$.${key}` : `${path}.${key}`;
        if (FORBIDDEN_KEYS.has(key)) {
          return {
            ok: false,
            code: 'forbidden_key',
            path: childPath,
            message: `Forbidden prototype key '${key}' at '${childPath}'`,
          };
        }
        const child = visit(record[key], depth + 1, childPath);
        if (!child.ok) return child;
        sorted[key] = child.value;
      }

      // 일반 plain object로 복사 (JSON.stringify 호환 및 프로토타입 안전 유지)
      const plain: { [key: string]: Json } = {};
      for (const key of keys) {
        plain[key] = sorted[key];
      }
      return { ok: true, value: plain };
    } finally {
      ancestors.delete(obj);
    }
  };

  return visit(value, 0, '$');
}

/**
 * JSON 문자열을 크기 제한과 금지 키 검증을 거쳐 파싱 및 정규화한다.
 */
export function parseCanonicalJson(
  raw: string,
  limits: CanonicalLimits = {},
): CodecResult<Json> {
  const maxBytes = limits.maxBytes ?? DEFAULT_CANONICAL_LIMITS.maxBytes;
  const byteLen = utf8ByteLength(raw);
  if (byteLen > maxBytes) {
    return {
      ok: false,
      code: 'max_bytes_exceeded',
      path: '$',
      message: `Input byte size (${byteLen}) exceeds limit (${maxBytes})`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw, (key, val) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`FORBIDDEN_KEY:${key}`);
      }
      return val;
    });
  } catch (err: any) {
    const msg = String(err?.message ?? err);
    if (msg.startsWith('FORBIDDEN_KEY:')) {
      const key = msg.slice('FORBIDDEN_KEY:'.length);
      return {
        ok: false,
        code: 'forbidden_key',
        path: `$.${key}`,
        message: `Forbidden prototype key '${key}' in JSON input`,
      };
    }
    return {
      ok: false,
      code: 'invalid_json',
      path: '$',
      message: `Failed to parse JSON: ${msg}`,
    };
  }

  return canonicalizeJson(parsed, limits);
}

/**
 * 값을 정규 JSON 문자열로 직렬화하고 바이트 크기 상한을 검증한다.
 */
export function canonicalStringify(
  value: unknown,
  limits: CanonicalLimits = {},
): CodecResult<string> {
  const normalized = canonicalizeJson(value, limits);
  if (!normalized.ok) return normalized;

  const str = JSON.stringify(normalized.value);
  const maxBytes = limits.maxBytes ?? DEFAULT_CANONICAL_LIMITS.maxBytes;
  const byteLen = utf8ByteLength(str);
  if (byteLen > maxBytes) {
    return {
      ok: false,
      code: 'max_bytes_exceeded',
      path: '$',
      message: `Serialized byte size (${byteLen}) exceeds limit (${maxBytes})`,
    };
  }

  return { ok: true, value: str };
}

/**
 * 정규 JSON 문자열의 SHA-256 해시를 계산한다.
 */
export function canonicalHash(
  value: unknown,
  limits: CanonicalLimits = {},
): CodecResult<string> {
  const serialized = canonicalStringify(value, limits);
  if (!serialized.ok) return serialized;
  return { ok: true, value: sha256(serialized.value) };
}
