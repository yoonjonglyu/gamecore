/**
 * @module spatial/SpatialHashGrid3D
 * P2 / ADR 05 — 명시적 단위(unit), 좌표계(coordinateSystem), 안정적 충돌 ID 및
 * (distanceSq, id) 결정론적 동률 정렬을 보장하는 0-Dependency 3D 공간 해시 그리드.
 * 기존 2D XY SpatialHashGrid는 그대로 유지하면서 3D 공간 질의가 필요한 프로젝트에서 선택적으로 사용한다.
 */

export type SpatialUnit = 'meter' | 'centimeter' | 'unit';
export type CoordinateSystem3D = 'right-handed-y-up' | 'right-handed-z-up' | 'left-handed-y-up';

export interface SpatialObject3D {
  readonly id: number;
  x: number;
  y: number;
  z: number;
  /** 선택적 충돌 반경 (기본값: 0) */
  radius?: number;
}

export interface SpatialNeighbor3D {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly distanceSq: number;
  readonly distance: number;
}

export interface SpatialHashGrid3DOptions {
  /** 3D 셀 크기 (양의 유한수, 기본값: 16) */
  cellSize?: number;
  /** 좌표 단위 (기본값: 'meter') */
  unit?: SpatialUnit;
  /** 좌표계 규약 (기본값: 'right-handed-y-up') */
  coordinateSystem?: CoordinateSystem3D;
}

function compareNeighbor3D(a: SpatialNeighbor3D, b: SpatialNeighbor3D): number {
  if (a.distanceSq !== b.distanceSq) return a.distanceSq - b.distanceSq;
  if (a.distance !== b.distance) return a.distance - b.distance;
  return a.id - b.id;
}

export class SpatialHashGrid3D {
  readonly cellSize: number;
  readonly unit: SpatialUnit;
  readonly coordinateSystem: CoordinateSystem3D;

  private _cells: Map<string, Set<number>> = new Map();
  private _objects: Map<number, { x: number; y: number; z: number; radius: number; cellKey: string }> = new Map();

  constructor(options: SpatialHashGrid3DOptions = {}) {
    const cs = options.cellSize ?? 16;
    if (!Number.isFinite(cs) || cs <= 0) {
      throw new Error(`SpatialHashGrid3D cellSize must be a positive finite number, got ${cs}`);
    }
    this.cellSize = cs;
    this.unit = options.unit ?? 'meter';
    this.coordinateSystem = options.coordinateSystem ?? 'right-handed-y-up';
  }

  get size(): number {
    return this._objects.size;
  }

  private _cellCoord(v: number): number {
    return Math.floor(v / this.cellSize);
  }

  private _cellKey(cx: number, cy: number, cz: number): string {
    return `${cx},${cy},${cz}`;
  }

  // At unsafe integer magnitudes, incrementing a cell coordinate may never advance.
  // Scanning the objects also bounds work for sparse, very large queries.
  private *_candidates(
    minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number,
  ): IterableIterator<number> {
    const count = (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
    if (![minX, maxX, minY, maxY, minZ, maxZ].every(Number.isSafeInteger) ||
        count > Math.max(64, this.size)) {
      yield* this._objects.keys();
      return;
    }
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          const bucket = this._cells.get(this._cellKey(x, y, z));
          if (bucket) yield* bucket;
        }
      }
    }
  }

  insert(obj: SpatialObject3D): void {
    if (
      !Number.isSafeInteger(obj.id) ||
      !Number.isFinite(obj.x) ||
      !Number.isFinite(obj.y) ||
      !Number.isFinite(obj.z)
    ) {
      return;
    }

    const radius = obj.radius !== undefined && Number.isFinite(obj.radius) && obj.radius > 0 ? obj.radius : 0;
    const cx = this._cellCoord(obj.x);
    const cy = this._cellCoord(obj.y);
    const cz = this._cellCoord(obj.z);
    const key = this._cellKey(cx, cy, cz);

    const existing = this._objects.get(obj.id);
    if (existing) {
      if (existing.cellKey !== key) {
        const oldBucket = this._cells.get(existing.cellKey);
        if (oldBucket) {
          oldBucket.delete(obj.id);
          if (oldBucket.size === 0) this._cells.delete(existing.cellKey);
        }
        let newBucket = this._cells.get(key);
        if (!newBucket) {
          newBucket = new Set();
          this._cells.set(key, newBucket);
        }
        newBucket.add(obj.id);
      }
      existing.x = obj.x;
      existing.y = obj.y;
      existing.z = obj.z;
      existing.radius = radius;
      existing.cellKey = key;
      return;
    }

    let bucket = this._cells.get(key);
    if (!bucket) {
      bucket = new Set();
      this._cells.set(key, bucket);
    }
    bucket.add(obj.id);
    this._objects.set(obj.id, { x: obj.x, y: obj.y, z: obj.z, radius, cellKey: key });
  }

  update(id: number, x: number, y: number, z: number, radius?: number): void {
    this.insert({ id, x, y, z, radius });
  }

  remove(id: number): boolean {
    const entry = this._objects.get(id);
    if (!entry) return false;
    const bucket = this._cells.get(entry.cellKey);
    if (bucket) {
      bucket.delete(id);
      if (bucket.size === 0) this._cells.delete(entry.cellKey);
    }
    this._objects.delete(id);
    return true;
  }

  has(id: number): boolean {
    return this._objects.has(id);
  }

  clear(): void {
    this._cells.clear();
    this._objects.clear();
  }

  /**
   * 중심 좌표 (x, y, z)에서 반경 radius 이하에 있는 모든 객체를 (distanceSq, id) 오름차순으로 반환한다.
   */
  queryRadius(
    x: number,
    y: number,
    z: number,
    radius: number,
    excludeId?: number,
  ): SpatialNeighbor3D[] {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(radius) || radius < 0) {
      return [];
    }

    const rSq = radius * radius;
    const minCx = this._cellCoord(x - radius);
    const maxCx = this._cellCoord(x + radius);
    const minCy = this._cellCoord(y - radius);
    const maxCy = this._cellCoord(y + radius);
    const minCz = this._cellCoord(z - radius);
    const maxCz = this._cellCoord(z + radius);

    const results: SpatialNeighbor3D[] = [];

    for (const id of this._candidates(minCx, maxCx, minCy, maxCy, minCz, maxCz)) {
      if (id === excludeId) continue;
      const obj = this._objects.get(id)!;
      const dx = obj.x - x;
      const dy = obj.y - y;
      const dz = obj.z - z;
      const distanceSq = dx * dx + dy * dy + dz * dz;
      const distance = distanceSq === 0 || !Number.isFinite(distanceSq)
        ? Math.hypot(dx, dy, dz) : Math.sqrt(distanceSq);
      if (rSq === 0 || !Number.isFinite(rSq) ? distance <= radius : distanceSq <= rSq) {
        results.push({ id, x: obj.x, y: obj.y, z: obj.z, distanceSq, distance });
      }
    }
    results.sort(compareNeighbor3D);
    return results;
  }

  /**
   * 축 정렬 경계 상자(AABB) 내부의 모든 객체를 ID 오름차순으로 반환한다.
   */
  queryAABB(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    excludeId?: number,
  ): SpatialObject3D[] {
    if (
      !Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ) ||
      !Number.isFinite(maxX) || !Number.isFinite(maxY) || !Number.isFinite(maxZ)
    ) {
      return [];
    }

    const loX = Math.min(minX, maxX);
    const hiX = Math.max(minX, maxX);
    const loY = Math.min(minY, maxY);
    const hiY = Math.max(minY, maxY);
    const loZ = Math.min(minZ, maxZ);
    const hiZ = Math.max(minZ, maxZ);

    const minCx = this._cellCoord(loX);
    const maxCx = this._cellCoord(hiX);
    const minCy = this._cellCoord(loY);
    const maxCy = this._cellCoord(hiY);
    const minCz = this._cellCoord(loZ);
    const maxCz = this._cellCoord(hiZ);

    const results: SpatialObject3D[] = [];
    for (const id of this._candidates(minCx, maxCx, minCy, maxCy, minCz, maxCz)) {
      if (id === excludeId) continue;
      const obj = this._objects.get(id)!;
      if (obj.x >= loX && obj.x <= hiX && obj.y >= loY && obj.y <= hiY && obj.z >= loZ && obj.z <= hiZ) {
        results.push({ id, x: obj.x, y: obj.y, z: obj.z, radius: obj.radius });
      }
    }
    results.sort((a, b) => a.id - b.id);
    return results;
  }

  /**
   * 가장 가까운 객체 1개를 (distanceSq, id) 결정론적 동률 규칙으로 반환한다.
   */
  findNearest(
    x: number,
    y: number,
    z: number,
    maxRadius = Infinity,
    excludeId?: number,
  ): SpatialNeighbor3D | undefined {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined;

    if (Number.isNaN(maxRadius) || maxRadius < 0) return undefined;
    if (Number.isFinite(maxRadius)) {
      return this.queryRadius(x, y, z, maxRadius, excludeId)[0];
    }

    let best: SpatialNeighbor3D | undefined;
    for (const [id, obj] of this._objects.entries()) {
      if (id === excludeId) continue;
      const dx = obj.x - x;
      const dy = obj.y - y;
      const dz = obj.z - z;
      const distSq = dx * dx + dy * dy + dz * dz;
      const candidate = {
        id, x: obj.x, y: obj.y, z: obj.z, distanceSq: distSq,
        distance: distSq === 0 || !Number.isFinite(distSq) ? Math.hypot(dx, dy, dz) : Math.sqrt(distSq),
      };
      if (!best || compareNeighbor3D(candidate, best) < 0) best = candidate;
    }
    return best;
  }
}
