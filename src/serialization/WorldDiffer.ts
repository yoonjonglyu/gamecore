/**
 * @module serialization/WorldDiffer
 * 멀티플레이어, WebSocket 게임 서버 및 클라이언트 간의 네트워크 대역폭을 최적화하기 위한
 * 월드 증분 패치(Delta Patch) 생성기 및 적용기.
 *
 * 매 틱 전체 월드(수 KB)를 보내는 대신, 직전 스냅샷 대비 변경된 내용(수 바이트~수십 바이트)만
 * 컴팩트하게 추출하고 클라이언트에 즉시 반영한다.
 */

import { World } from '../core/World';
import { WorldSerializer, SerializedEntity, SerializedComponent, defaultWorldSerializer } from './WorldSerializer';

export interface ComponentPatch {
  entityId: number;
  component: SerializedComponent;
}

export interface ComponentRemovalPatch {
  entityId: number;
  componentType: string;
}

export interface TagSyncPatch {
  entityId: number;
  tags: string[];
}

export interface WorldDelta {
  /** 델타 생성 시점 타임스탬프 또는 틱 번호 */
  timestamp: number;
  /** Authoritative allocator watermark, optional for legacy deltas. */
  nextEntityId?: number;
  /** 새로 스폰된 엔티티 목록 */
  created: SerializedEntity[];
  /** 파괴/삭제된 엔티티 ID 목록 */
  destroyed: number[];
  /** 추가되거나 수정된 컴포넌트 목록 */
  updatedComponents: ComponentPatch[];
  /** 엔티티에서 제거된 컴포넌트 목록 */
  removedComponents: ComponentRemovalPatch[];
  /** 태그가 변경된 엔티티 목록 */
  updatedTags?: TagSyncPatch[];
  /** 변경된 전역 블랙보드 키-값 쌍 (선택) */
  blackboard?: Record<string, any>;
  /** 삭제된 전역 블랙보드 키 목록 (선택) */
  removedBlackboardKeys?: string[];
}

export class WorldDiffer {
  private static _defaultInstance: WorldDiffer = new WorldDiffer();

  private _serializer: WorldSerializer;
  private _lastEntityMap: Map<number, SerializedEntity> = new Map();
  private _lastEntitySignatures: Map<number, string> = new Map();
  private _lastCompSignatures: Map<number, Map<string, string>> = new Map();
  private _lastBlackboard: Record<string, any> = {};
  private _lastBlackboardJson: Map<string, string> = new Map();

  constructor(serializer: WorldSerializer = defaultWorldSerializer) {
    this._serializer = serializer;
  }

  /**
   * 기준 스냅샷을 캡처하여 반환합니다.
   * 반환된 스냅샷은 WorldDiffer.createDelta(prev, currentWorld)에 전달할 수 있습니다.
   */
  static captureSnapshot(
    world: World<any>,
    serializer: WorldSerializer = defaultWorldSerializer,
  ): import('./WorldSerializer').SerializedWorld {
    const differ = serializer === defaultWorldSerializer ? WorldDiffer._defaultInstance : new WorldDiffer(serializer);
    return differ.captureSnapshot(world);
  }

  /**
   * 직전 스냅샷과 현재 월드(또는 단일 월드) 간의 델타 패치를 생성합니다.
   * - 2개 인자: WorldDiffer.createDelta(prevSnapshot, currentWorld)
   * - 1개 인자: WorldDiffer.createDelta(currentWorld) (정적 싱글톤 기준)
   */
  static createDelta(
    prevOrCurrent: import('./WorldSerializer').SerializedWorld | World<any>,
    currentWorld?: World<any>,
    serializer: WorldSerializer = defaultWorldSerializer,
  ): WorldDelta {
    if (currentWorld) {
      const prevSnapshot = prevOrCurrent as import('./WorldSerializer').SerializedWorld;
      const differ = new WorldDiffer(serializer);
      differ._lastEntityMap.clear();
      differ._lastEntitySignatures.clear();
      differ._lastCompSignatures.clear();
      for (const ent of prevSnapshot.entities) {
        differ._recordEntityCache(ent);
      }
      differ._resetBlackboardCache(prevSnapshot.blackboard);
      return differ.createDelta(currentWorld);
    } else {
      return WorldDiffer._defaultInstance.createDelta(prevOrCurrent as World<any>);
    }
  }

  /**
   * 델타 패치를 대상 월드에 즉시 적용(동기화)합니다.
   */
  static applyDelta(
    world: World<any>,
    delta: WorldDelta,
    serializer: WorldSerializer = defaultWorldSerializer,
  ): void {
    const differ = new WorldDiffer(serializer);
    differ.applyDelta(world, delta);
  }

  /**
   * 기준 스냅샷을 캡처하고 직렬화된 스냅샷 객체를 반환합니다.
   */
  captureSnapshot(world: World<any>): import('./WorldSerializer').SerializedWorld {
    const serialized = this._serializer.serialize(world);
    this._lastEntityMap.clear();
    this._lastEntitySignatures.clear();
    this._lastCompSignatures.clear();
    for (const ent of serialized.entities) {
      this._recordEntityCache(ent);
    }
    this._resetBlackboardCache(serialized.blackboard);
    return serialized;
  }

  /**
   * 직전 스냅샷 대비 현재 월드의 차이점(Delta)을 추출합니다.
   * 추출 후 내부 스냅샷을 현재 상태로 자동 갱신합니다.
   */
  createDelta(world: World<any>): WorldDelta {
    const currentSerialized = this._serializer.serialize(world);
    const currentEntityMap = new Map<number, SerializedEntity>();
    const currentEntitySignatures = new Map<number, string>();
    const currentCompSignatures = new Map<number, Map<string, string>>();

    const created: SerializedEntity[] = [];
    const destroyed: number[] = [];
    const updatedComponents: ComponentPatch[] = [];
    const removedComponents: ComponentRemovalPatch[] = [];
    const updatedTags: TagSyncPatch[] = [];

    // 1. 신규 엔티티 및 수정된 컴포넌트/태그 감지 (시그니처 캐시 활용)
    for (const curEnt of currentSerialized.entities) {
      const id = curEnt.id;
      currentEntityMap.set(id, curEnt);

      const compMap = new Map<string, string>();
      const compSigParts: string[] = new Array(curEnt.components.length);
      for (let i = 0; i < curEnt.components.length; i++) {
        const c = curEnt.components[i];
        const cj = JSON.stringify(c.data);
        compMap.set(c.type, cj);
        compSigParts[i] = `${c.type}=${cj}`;
      }
      const tagsKey = curEnt.tags.length > 1 ? [...curEnt.tags].sort().join('\0') : (curEnt.tags[0] ?? '');
      const entitySig = `${tagsKey}\n${compSigParts.join('\n')}`;

      currentEntitySignatures.set(id, entitySig);
      currentCompSignatures.set(id, compMap);

      const prevEnt = this._lastEntityMap.get(id);
      if (!prevEnt) {
        created.push(curEnt);
        continue;
      }

      // 엔티티 전체 시그니처가 동일하면 태그/컴포넌트 비교를 완전히 건너뛴다.
      if (this._lastEntitySignatures.get(id) === entitySig) {
        continue;
      }

      // 태그 변경 비교
      const prevTagsSorted = prevEnt.tags.length > 1 ? [...prevEnt.tags].sort() : prevEnt.tags;
      const curTagsSorted = curEnt.tags.length > 1 ? [...curEnt.tags].sort() : curEnt.tags;
      if (prevTagsSorted.length !== curTagsSorted.length || prevTagsSorted.some((t, idx) => t !== curTagsSorted[idx])) {
        updatedTags.push({ entityId: id, tags: [...curEnt.tags] });
      }

      // 컴포넌트 변화 비교 (캐시된 JSON 재사용)
      const prevCompMap = this._lastCompSignatures.get(id) ?? new Map<string, string>();
      for (const c of curEnt.components) {
        const curJson = compMap.get(c.type)!;
        const prevJson = prevCompMap.get(c.type);
        if (prevJson === undefined || prevJson !== curJson) {
          updatedComponents.push({
            entityId: id,
            component: c,
          });
        }
      }

      for (const prevC of prevEnt.components) {
        if (!compMap.has(prevC.type)) {
          removedComponents.push({
            entityId: id,
            componentType: prevC.type,
          });
        }
      }
    }

    // 2. 파괴된 엔티티 감지
    for (const [id] of this._lastEntityMap) {
      if (!currentEntityMap.has(id)) {
        destroyed.push(id);
      }
    }

    // 3. 블랙보드 변화(추가/수정/삭제) 감지 (키별 JSON 캐시 재사용)
    const blackboardPatch: Record<string, any> = {};
    const removedBlackboardKeys: string[] = [];
    let bbChanged = false;
    const currentBB = currentSerialized.blackboard ?? {};
    const nextBlackboardJson = new Map<string, string>();
    const nextBlackboardCopy: Record<string, any> = {};

    for (const [k, v] of Object.entries(currentBB)) {
      const jsonStr = JSON.stringify(v);
      nextBlackboardJson.set(k, jsonStr);
      const prevJson = this._lastBlackboardJson.get(k);
      if (prevJson === undefined || prevJson !== jsonStr) {
        blackboardPatch[k] = v;
        nextBlackboardCopy[k] = jsonStr === undefined ? undefined : JSON.parse(jsonStr);
        bbChanged = true;
      } else {
        nextBlackboardCopy[k] = this._lastBlackboard[k];
      }
    }
    for (const k of this._lastBlackboardJson.keys()) {
      if (!nextBlackboardJson.has(k)) {
        removedBlackboardKeys.push(k);
      }
    }

    // 스냅샷 갱신
    this._lastEntityMap = currentEntityMap;
    this._lastEntitySignatures = currentEntitySignatures;
    this._lastCompSignatures = currentCompSignatures;
    this._lastBlackboard = nextBlackboardCopy;
    this._lastBlackboardJson = nextBlackboardJson;

    return {
      timestamp: Date.now(),
      nextEntityId: currentSerialized.nextEntityId,
      created,
      destroyed,
      updatedComponents,
      removedComponents,
      updatedTags: updatedTags.length > 0 ? updatedTags : undefined,
      blackboard: bbChanged ? blackboardPatch : undefined,
      removedBlackboardKeys: removedBlackboardKeys.length > 0 ? removedBlackboardKeys : undefined,
    };
  }

  private _recordEntityCache(ent: SerializedEntity): void {
    this._lastEntityMap.set(ent.id, ent);
    const compMap = new Map<string, string>();
    const compSigParts: string[] = new Array(ent.components.length);
    for (let i = 0; i < ent.components.length; i++) {
      const c = ent.components[i];
      const cj = JSON.stringify(c.data);
      compMap.set(c.type, cj);
      compSigParts[i] = `${c.type}=${cj}`;
    }
    const tagsKey = ent.tags.length > 1 ? [...ent.tags].sort().join('\0') : (ent.tags[0] ?? '');
    this._lastEntitySignatures.set(ent.id, `${tagsKey}\n${compSigParts.join('\n')}`);
    this._lastCompSignatures.set(ent.id, compMap);
  }

  private _resetBlackboardCache(bb?: Record<string, any>): void {
    this._lastBlackboard = {};
    this._lastBlackboardJson.clear();
    if (!bb) return;
    for (const [k, v] of Object.entries(bb)) {
      const jsonStr = JSON.stringify(v);
      this._lastBlackboardJson.set(k, jsonStr);
      this._lastBlackboard[k] = jsonStr === undefined ? undefined : JSON.parse(jsonStr);
    }
  }

  /**
   * 수신한 델타 패치를 대상 월드에 즉시 적용(동기화)합니다.
   * 주로 클라이언트 측에서 서버로부터 받은 패킷을 반영할 때 사용합니다.
   */
  applyDelta(world: World<any>, delta: WorldDelta): void {
    // 1. 파괴된 엔티티 제거
    for (const id of delta.destroyed) {
      const ent = world.getEntity(id);
      if (ent) {
        world.destroyEntity(ent);
      }
    }
    world.flushRemovals();

    // 2. 새로 생성된 엔티티 복원 (기존 클라이언트 blackboard는 보존)
    if (delta.created.length > 0) {
      this._serializer.deserialize(
        {
          version: '1',
          timestamp: Date.now(),
          entities: delta.created,
        },
        world,
      );
    }

    // 2-1. 태그 동기화 적용
    if (delta.updatedTags) {
      for (const tagPatch of delta.updatedTags) {
        const ent = world.getEntity(tagPatch.entityId);
        if (ent) {
          ent.clearTags();
          for (const tag of tagPatch.tags) {
            ent.addTag(tag);
          }
        }
      }
    }

    // 3. 컴포넌트 추가 및 갱신 적용
    for (const patch of delta.updatedComponents) {
      let ent = world.getEntity(patch.entityId);
      if (!ent) {
        ent = world.createEntityWithId(patch.entityId);
      }

      const comp = this._serializer.registry.deserializeComponent(
        patch.component.type,
        patch.component.data,
      );
      if (comp) {
        ent.add(comp);
      }
    }

    // 4. 컴포넌트 제거 적용
    for (const removal of delta.removedComponents) {
      const ent = world.getEntity(removal.entityId);
      if (ent) {
        const compType = this._serializer.registry.getType(removal.componentType);
        if (compType) {
          ent.remove(compType);
        }
      }
    }

    // 5. 블랙보드 갱신 및 삭제 적용
    if (delta.blackboard) {
      for (const [k, v] of Object.entries(delta.blackboard)) {
        world.blackboard.set(k, v);
      }
    }
    if (delta.nextEntityId !== undefined) world.restoreNextEntityId(delta.nextEntityId);
    if (delta.removedBlackboardKeys) {
      for (const k of delta.removedBlackboardKeys) {
        world.blackboard.delete(k);
      }
    }
  }
}
