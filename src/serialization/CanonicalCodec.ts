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
const _keyQuoteCache = new Map<string, string>();
const KEY_QUOTE_CACHE_LIMIT = 2048;

function quoteKey(key: string): string {
  const cached = _keyQuoteCache.get(key);
  if (cached !== undefined) return cached;
  const quoted = JSON.stringify(key);
  if (_keyQuoteCache.size < KEY_QUOTE_CACHE_LIMIT) {
    _keyQuoteCache.set(key, quoted);
  }
  return quoted;
}

function buildPath(segments: string[]): string {
  let out = '$';
  for (let i = 0; i < segments.length; i++) {
    out += segments[i];
  }
  return out;
}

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
  const len = str.length;
  let bytes = 0;
  for (let i = 0; i < len; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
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
 * 임의의 값을 정규 Json 트리로 검증·정규화한다 (정상 경로 무할당·지연 경로 생성).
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
  const pathStack: string[] = [];
  let err: { ok: false; code: CodecErrorCode; path: string; message: string } | undefined;

  const fail = (code: CodecErrorCode, message: string): undefined => {
    const path = buildPath(pathStack);
    err = { ok: false, code, path, message: message.replace('{path}', path) };
    return undefined;
  };

  const visit = (val: unknown, depth: number): Json | undefined => {
    itemCount += 1;
    if (itemCount > maxItems) {
      return fail('max_items_exceeded', `Canonical item limit exceeded (${maxItems}) at '{path}'`);
    }

    if (depth > maxDepth) {
      return fail('max_depth_exceeded', `Canonical nesting depth limit exceeded (${maxDepth}) at '{path}'`);
    }

    if (val === null) return null;

    const t = typeof val;
    if (t === 'boolean') return val as boolean;

    if (t === 'number') {
      const num = val as number;
      if (!Number.isFinite(num)) {
        return fail('non_finite_number', `Non-finite number (${String(num)}) is not allowed at '{path}'`);
      }
      return Object.is(num, -0) ? 0 : num;
    }

    if (t === 'string') {
      const str = val as string;
      if (str.length > maxStringLength) {
        return fail('max_string_length_exceeded', `String length (${str.length}) exceeds limit (${maxStringLength}) at '{path}'`);
      }
      return str;
    }

    if (t === 'bigint') {
      if (!allowBigInt) {
        return fail('unsupported_type', `BigInt is not allowed without allowBigInt at '{path}'`);
      }
      return (val as bigint).toString(10);
    }

    if (t !== 'object') {
      return fail('unsupported_type', `Unsupported value type '${t}' at '{path}'`);
    }

    const obj = val as object;
    if (ancestors.has(obj)) {
      return fail('circular_reference', `Circular reference detected at '{path}'`);
    }

    ancestors.add(obj);
    try {
      if (Array.isArray(obj)) {
        const len = obj.length;
        const result: Json[] = new Array(len);
        for (let i = 0; i < len; i++) {
          pathStack.push(`[${i}]`);
          const child = visit(obj[i], depth + 1);
          pathStack.pop();
          if (err) return undefined;
          result[i] = child as Json;
        }
        return result;
      }

      if (obj instanceof Set) {
        const items: Json[] = [];
        let idx = 0;
        for (const entry of obj.values()) {
          pathStack.push(`<set>[${idx++}]`);
          const child = visit(entry, depth + 1);
          pathStack.pop();
          if (err) return undefined;
          items.push(child as Json);
        }
        items.sort((a, b) => compareCodePoint(JSON.stringify(a), JSON.stringify(b)));
        return items;
      }

      if (obj instanceof Map) {
        const entries: [string, Json][] = [];
        for (const [k, v] of obj.entries()) {
          if (typeof k !== 'string' && typeof k !== 'number') {
            pathStack.push('<map>');
            fail('unsupported_type', `Map keys must be string or number at '${buildPath(pathStack.slice(0, -1))}'`);
            pathStack.pop();
            return undefined;
          }
          const keyStr = String(k);
          if (FORBIDDEN_KEYS.has(keyStr)) {
            pathStack.push(`.${keyStr}`);
            fail('forbidden_key', `Forbidden key '${keyStr}' at '${buildPath(pathStack.slice(0, -1))}'`);
            pathStack.pop();
            return undefined;
          }
          pathStack.push(`<map>.${keyStr}`);
          const child = visit(v, depth + 1);
          pathStack.pop();
          if (err) return undefined;
          entries.push([keyStr, child as Json]);
        }
        entries.sort((a, b) => compareCodePoint(a[0], b[0]));
        return entries as unknown as Json;
      }

      const record = obj as Record<string, unknown>;
      const keys = Object.keys(record);
      if (keys.length > 1) keys.sort(compareCodePoint);
      const plain: { [key: string]: Json } = {};

      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (FORBIDDEN_KEYS.has(key)) {
          pathStack.push(`.${key}`);
          fail('forbidden_key', `Forbidden prototype key '${key}' at '{path}'`);
          pathStack.pop();
          return undefined;
        }
        pathStack.push(`.${key}`);
        const child = visit(record[key], depth + 1);
        pathStack.pop();
        if (err) return undefined;
        plain[key] = child as Json;
      }

      return plain;
    } finally {
      ancestors.delete(obj);
    }
  };

  const result = visit(value, 0);
  if (err) return err;
  return { ok: true, value: result as Json };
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
 * 단일 패스 정규 JSON 검증·직렬화 (정상 경로 무할당·지연 경로 생성·반복 키 쿼팅 캐시).
 * `JSON.stringify(canonicalizeJson(value, limits).value)`와 문자 단위로 동일한 출력을 보장한다.
 */
function stringifyCanonical(
  value: unknown,
  limits: CanonicalLimits = {},
): CodecResult<string> {
  const maxDepth = limits.maxDepth ?? DEFAULT_CANONICAL_LIMITS.maxDepth;
  const maxItems = limits.maxItems ?? DEFAULT_CANONICAL_LIMITS.maxItems;
  const maxStringLength = limits.maxStringLength ?? DEFAULT_CANONICAL_LIMITS.maxStringLength;
  const maxBytes = limits.maxBytes ?? DEFAULT_CANONICAL_LIMITS.maxBytes;
  const allowBigInt = limits.allowBigInt ?? DEFAULT_CANONICAL_LIMITS.allowBigInt;

  let itemCount = 0;
  const ancestors = new Set<object>();
  const pathStack: string[] = [];
  let err: { ok: false; code: CodecErrorCode; path: string; message: string } | undefined;

  const fail = (code: CodecErrorCode, message: string): string => {
    const path = buildPath(pathStack);
    err = { ok: false, code, path, message: message.replace('{path}', path) };
    return '';
  };

  const encode = (val: unknown, depth: number): string => {
    itemCount += 1;
    if (itemCount > maxItems) {
      return fail('max_items_exceeded', `Canonical item limit exceeded (${maxItems}) at '{path}'`);
    }

    if (depth > maxDepth) {
      return fail('max_depth_exceeded', `Canonical nesting depth limit exceeded (${maxDepth}) at '{path}'`);
    }

    if (val === null) return 'null';

    const t = typeof val;
    if (t === 'boolean') return val ? 'true' : 'false';

    if (t === 'number') {
      const num = val as number;
      if (!Number.isFinite(num)) {
        return fail('non_finite_number', `Non-finite number (${String(num)}) is not allowed at '{path}'`);
      }
      return Object.is(num, -0) ? '0' : String(num);
    }

    if (t === 'string') {
      const str = val as string;
      if (str.length > maxStringLength) {
        return fail('max_string_length_exceeded', `String length (${str.length}) exceeds limit (${maxStringLength}) at '{path}'`);
      }
      return JSON.stringify(str);
    }

    if (t === 'bigint') {
      if (!allowBigInt) {
        return fail('unsupported_type', `BigInt is not allowed without allowBigInt at '{path}'`);
      }
      return JSON.stringify((val as bigint).toString(10));
    }

    if (t !== 'object') {
      return fail('unsupported_type', `Unsupported value type '${t}' at '{path}'`);
    }

    const obj = val as object;
    if (ancestors.has(obj)) {
      return fail('circular_reference', `Circular reference detected at '{path}'`);
    }

    ancestors.add(obj);
    try {
      if (Array.isArray(obj)) {
        const len = obj.length;
        if (len === 0) return '[]';
        let out = '[';
        for (let i = 0; i < len; i++) {
          if (i > 0) out += ',';
          pathStack.push(`[${i}]`);
          out += encode(obj[i], depth + 1);
          pathStack.pop();
          if (err) return '';
        }
        return out + ']';
      }

      if (obj instanceof Set) {
        const parts: string[] = [];
        let idx = 0;
        for (const entry of obj.values()) {
          pathStack.push(`<set>[${idx++}]`);
          const child = encode(entry, depth + 1);
          pathStack.pop();
          if (err) return '';
          parts.push(child);
        }
        if (parts.length > 1) parts.sort(compareCodePoint);
        return '[' + parts.join(',') + ']';
      }

      if (obj instanceof Map) {
        const entries: Array<[string, string]> = [];
        for (const [k, v] of obj.entries()) {
          if (typeof k !== 'string' && typeof k !== 'number') {
            pathStack.push('<map>');
            fail('unsupported_type', `Map keys must be string or number at '${buildPath(pathStack.slice(0, -1))}'`);
            pathStack.pop();
            return '';
          }
          const keyStr = String(k);
          if (FORBIDDEN_KEYS.has(keyStr)) {
            pathStack.push(`.${keyStr}`);
            fail('forbidden_key', `Forbidden key '${keyStr}' at '${buildPath(pathStack.slice(0, -1))}'`);
            pathStack.pop();
            return '';
          }
          pathStack.push(`<map>.${keyStr}`);
          const child = encode(v, depth + 1);
          pathStack.pop();
          if (err) return '';
          entries.push([keyStr, child]);
        }
        if (entries.length > 1) entries.sort((a, b) => compareCodePoint(a[0], b[0]));
        let out = '[';
        for (let i = 0; i < entries.length; i++) {
          if (i > 0) out += ',';
          out += '[' + quoteKey(entries[i][0]) + ',' + entries[i][1] + ']';
        }
        return out + ']';
      }

      const record = obj as Record<string, unknown>;
      const keys = Object.keys(record);
      const len = keys.length;
      if (len === 0) return '{}';
      if (len > 1) keys.sort(compareCodePoint);
      let out = '{';
      for (let i = 0; i < len; i++) {
        const key = keys[i];
        if (FORBIDDEN_KEYS.has(key)) {
          pathStack.push(`.${key}`);
          fail('forbidden_key', `Forbidden prototype key '${key}' at '{path}'`);
          pathStack.pop();
          return '';
        }
        if (i > 0) out += ',';
        pathStack.push(`.${key}`);
        const child = encode(record[key], depth + 1);
        pathStack.pop();
        if (err) return '';
        out += quoteKey(key) + ':' + child;
      }
      return out + '}';
    } finally {
      ancestors.delete(obj);
    }
  };

  const encoded = encode(value, 0);
  if (err) return err;

  const byteLen = utf8ByteLength(encoded);
  if (byteLen > maxBytes) {
    return {
      ok: false,
      code: 'max_bytes_exceeded',
      path: '$',
      message: `Serialized byte size (${byteLen}) exceeds limit (${maxBytes})`,
    };
  }

  return { ok: true, value: encoded };
}

/**
 * 값을 정규 JSON 문자열로 직렬화하고 바이트 크기 상한을 검증한다.
 */
export function canonicalStringify(
  value: unknown,
  limits: CanonicalLimits = {},
): CodecResult<string> {
  return stringifyCanonical(value, limits);
}

/**
 * 정규 JSON 문자열의 SHA-256 해시를 계산한다.
 */
export function canonicalHash(
  value: unknown,
  limits: CanonicalLimits = {},
): CodecResult<string> {
  const serialized = stringifyCanonical(value, limits);
  if (!serialized.ok) return serialized;
  return { ok: true, value: sha256(serialized.value) };
}
