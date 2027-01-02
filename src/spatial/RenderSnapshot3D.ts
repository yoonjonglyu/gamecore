import type { Checkpoint } from '../simulation/SimulationSession';
import type { SerializedEntity, SerializedWorld } from '../serialization/WorldSerializer';
import type { CoordinateSystem3D } from './SpatialHashGrid3D';

type Vec3 = readonly [number, number, number];
type Quaternion = readonly [number, number, number, number];

/** Authoritative world-space transform in metres, right-handed Y-up, XYZW. */
export interface RenderPose3D {
  readonly asset: string;
  readonly revision: string;
  readonly position: Vec3;
  readonly rotation: Quaternion;
  readonly animation?: {
    readonly clip: string;
    readonly startTick: number;
    readonly durationTicks: number;
    readonly loop: boolean;
  };
}

export interface RenderSnapshot3D {
  readonly sessionId: string;
  readonly manifestId: string;
  readonly generation: number;
  readonly tick: number;
  readonly stateHash: string;
  readonly poses: readonly (RenderPose3D & { readonly id: number })[];
}

export interface RenderSpace3D {
  readonly coordinateSystem: CoordinateSystem3D;
  readonly unit: 'meter' | 'centimeter';
}

export interface RenderInstance3D {
  readonly id: number;
  readonly asset: string;
  readonly revision: string;
  readonly position: Vec3;
  readonly rotation: Quaternion;
  readonly animation?: { readonly clip: string; readonly progress: number };
}

function check(condition: boolean, message: string): void {
  if (!condition) throw new RangeError(message);
}

function normalize(q: Quaternion): Quaternion {
  const n = Math.hypot(...q);
  check(q.length === 4 && Number.isFinite(n) && n > 0, 'Invalid rotation');
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** Project a trusted, detached checkpoint. No Entity, loader or renderer crosses this boundary. */
export function captureRenderSnapshot3D(
  source: {
    readonly generation: number;
    captureCheckpoint(): Checkpoint;
    _captureCommittedRenderInput?: () => {
      manifestId: string;
      generation: number;
      tick: number;
      stateHash: string;
      entities: readonly SerializedEntity[];
    };
  },
  sessionId: string,
  project: (entity: Readonly<SerializedEntity>) => RenderPose3D | undefined,
): RenderSnapshot3D {
  check(sessionId.trim().length > 0, 'Missing session ID');
  let manifestId: string;
  let generation: number;
  let tick: number;
  let stateHash: string;
  let entities: readonly SerializedEntity[];

  if (typeof source._captureCommittedRenderInput === 'function') {
    const light = source._captureCommittedRenderInput();
    manifestId = light.manifestId;
    generation = light.generation;
    tick = light.tick;
    stateHash = light.stateHash;
    entities = light.entities;
  } else {
    generation = source.generation;
    const cp = source.captureCheckpoint();
    manifestId = cp.manifestId;
    tick = cp.state.tick;
    stateHash = cp.stateHash;
    entities = (cp.state.world as unknown as SerializedWorld).entities;
  }

  const poses: Array<RenderPose3D & { id: number }> = [];
  for (const entity of entities) {
    const id = entity.id;
    const pose = project(entity);
    if (!pose) continue;
    const { asset, revision, position, rotation, animation } = pose;
    check(asset.trim().length > 0 && revision.trim().length > 0, 'Missing asset identity');
    check(position.length === 3 && position.every(Number.isFinite), 'Invalid position');
    if (animation) {
      check(animation.clip.trim().length > 0 && Number.isSafeInteger(animation.startTick) &&
        animation.startTick >= 0 && animation.startTick <= tick && Number.isSafeInteger(animation.durationTicks) &&
        animation.durationTicks > 0 && typeof animation.loop === 'boolean', 'Invalid animation');
    }
    poses.push(Object.freeze({
      id, asset, revision, position: Object.freeze([...position] as const),
      rotation: Object.freeze(normalize(rotation)),
      ...(animation ? { animation: Object.freeze({
        clip: animation.clip, startTick: animation.startTick,
        durationTicks: animation.durationTicks, loop: animation.loop,
      }) } : {}),
    }));
  }
  return Object.freeze({ sessionId, generation, tick, manifestId,
    stateHash, poses: Object.freeze(poses) });
}

/** Shortest-arc normalized linear interpolation for consecutive presentation poses. */
function blend(a: Quaternion, b: Quaternion, t: number): Quaternion {
  const dot = a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3];
  const k = dot < 0 ? -t : t;
  return normalize([a[0]*(1-t) + b[0]*k, a[1]*(1-t) + b[1]*k,
    a[2]*(1-t) + b[2]*k, a[3]*(1-t) + b[3]*k]);
}

/** Full replacement list. Stale generations, tick gaps and asset revisions snap to current. */
export function sampleRenderFrame3D(
  previous: RenderSnapshot3D | undefined,
  current: RenderSnapshot3D,
  alpha: number,
  space: RenderSpace3D = { coordinateSystem: 'right-handed-y-up', unit: 'meter' },
): RenderInstance3D[] {
  check(Number.isFinite(alpha) && alpha >= 0 && alpha <= 1, 'Expected alpha in [0, 1]');
  check(space.unit === 'meter' || space.unit === 'centimeter', 'Unsupported length unit');
  const zUp = space.coordinateSystem === 'right-handed-z-up';
  const reflect = space.coordinateSystem === 'left-handed-y-up';
  check(zUp || reflect || space.coordinateSystem === 'right-handed-y-up', 'Unsupported coordinate system');
  const scale = space.unit === 'meter' ? 1 : 100;
  const continuous = previous && previous.sessionId === current.sessionId &&
    previous.manifestId === current.manifestId && previous.generation === current.generation &&
    previous.tick + 1 === current.tick;
  const byId = new Map(continuous ? previous.poses.map(p => [p.id, p] as const) : []);
  return current.poses.map(p => {
    const old = byId.get(p.id);
    const from = old && old.asset === p.asset && old.revision === p.revision ? old : p;
    const component = (i: number) => (from.position[i]*(1-alpha) + p.position[i]*alpha) * scale;
    const x = component(0), y = component(1), z = component(2);
    check([x, y, z].every(Number.isFinite), 'Position conversion overflow');
    const [a, b, c, w] = blend(from.rotation, p.rotation, alpha);
    const position: Vec3 = zUp ? [x, -z, y] : reflect ? [x, y, -z] : [x, y, z];
    const rotation: Quaternion = zUp ? [a, -c, b, w] : reflect ? [-a, -b, c, w] : [a, b, c, w];
    const anim = p.animation;
    let animation: RenderInstance3D['animation'];
    if (anim) {
      const elapsed = Math.max(0, current.tick - anim.startTick - (from === p ? 0 : 1 - alpha));
      const progress = anim.loop ? (elapsed % anim.durationTicks) / anim.durationTicks
        : Math.min(1, elapsed / anim.durationTicks);
      animation = { clip: anim.clip, progress };
    }
    return { id: p.id, asset: p.asset, revision: p.revision, position, rotation,
      ...(animation ? { animation } : {}) };
  });
}
