# RyuisGameCore | v1.5.0 크리처 수집 & 거점 자동화 확장 설계

[English](./CREATURE_SANDBOX_DESIGN.md) · [README](../README.ko.md) · [Architecture](./ARCHITECTURE.md) · [Systems](./SYSTEMS.md) · [Simulation Design](./SIMULATION_DESIGN.ko.md)

> 기준 버전 **ryuis-gamecore 1.4.0** · `0befc75` 이후 차기 버전 설계 문서. 본 문서의 신규 클래스·인터페이스·서브패스 배치는 모두 **설계 초안(스케치)**이며 구현 전 API 시그니처가 조정될 수 있다.
>
> **공통 설계 제약**: `0-Dependency` 순수 TypeScript, 결정론적 PCG32 PRNG(`SeededRandom` / `RngStreamManager`), `CanonicalCodec` 호환 직렬화 및 가역적 `exportState()`/`importState()`, 기존 9개 진입점 트리셰이킹 및 비-React 격리, 렌더링·3D 물리·네트워크 전송 계층의 헤드리스 분리.

---

## 1. v1.4.0 현행 커버리지 vs 장르별 공백

| 영역 | v1.4.0에서 이미 지원되는 모듈 | v1.5.0에서 보강할 핵심 공백 |
|---|---|---|
| **전투 · 스탯 · 상태이상** | `CombatPipeline`, `DefaultDamageCalculator`, `StatPipeline`, `ExtendedStatsComponent`, `StatusEffectSystem`, `StatusReactionRegistry`, `SkillSystem` | 이중 속성 상성 매트릭스(`0×..4×`) 및 자속 보정(STAB), `-6..+6` 랭크 보정, 동시 선택 턴 우선도 해석기, 필드 날씨/지형/진입 장판(`onSwitchIn`) |
| **수집 · 육성 · 보관** | `EntityFactory`, `ProgressionSystem`, `InventoryComponent`, `EquipmentSystem`, `DropTable`, `AffixGenerator`, `GachaEngine` | 포획률·다단 흔들림 판정 및 소유권 전환, 고유 개체 전용 **파티 + 멀티 페이지 박스** 보관함, 진화/폼 체인지 엔진, 교배/알 부화 유전, 도감(`seen`/`caught`/마일스톤) |
| **거점 자동화 · 서바이벌** | `BehaviorTreeRunner`, `FSMComponent`, `SpatialHashGrid`/`3D`, `HierarchySystem`, `Blackboard`, `OfflineProgressEngine`, `DeterministicTaskScheduler` | 레시피 검증 & 다중 작업자 생산 큐(`WorkstationQueue`), 작업 적성 기반 **JobBoard**(게시·선점·해제), 욕구/컨디션(`hunger`/`stamina`/`sanity`/`sleep`), 채굴 가능 자원 노드 & 리스폰 타이머 |
| **동기화 · 재현** | `SimulationSession`, `SessionReconciler`, `SessionReplayRecorder`, `incrementalHashing`, `ryuis-gamecore/net` | 신규 시스템별 `createStateCodec()` 등록 및 `SimulationSession` 체크포인트/패치/리플레이 3-way 동등성 |

---

## 2. v1.5.0 제안 모듈 설계 (API 스케치)

### 2.1 `TypeChart` & `ElementalDamageCalculator` (`ryuis-gamecore/combat`)

이중(또는 다중) 방어 속성 상성과 자속 보정을 `CombatPipeline`의 플러거블 `DamageCalculator` 전략으로 연결한다. `StatusReactionRegistry`(상태이상 조합 반응)와 역할을 분리한다.

```ts
export interface TypeChartConfig {
  types: readonly string[];
  /** multiplier[attackType][defendType] — 미지정 시 1.0 */
  matrix: Record<string, Record<string, number>>;
  stabMultiplier?: number; // 기본: 1.5
}

export class TypeChart {
  constructor(config: TypeChartConfig);
  getEffectiveness(attackType: string, defenderTypes: readonly string[]): number; // 0 | 0.25 | 0.5 | 1 | 2 | 4 ...
  hasStab(attackType: string, attackerTypes: readonly string[]): boolean;
  exportState(): TypeChartConfig;
}
```

- **결합 지점**: `AttackRequest.custom` 또는 확장 필드로 `attackType`, `defenderTypes`, `attackerTypes`를 받아 `ElementalDamageCalculator.calculate(ctx)`가 `DefaultDamageCalculator` 결과에 상성 배율 × STAB을 적용하고 `applyRounding()`으로 반올림한다.
- **검증 포인트**: `DataValidator`에 미등록 속성명 참조 검사 추가.

### 2.2 `CapturePipeline` (`CaptureFormula` / `CaptureSystem`, `ryuis-gamecore/combat`)

야생 개체 포획 시도를 결정론적으로 판정하고, 다단 흔들림(예: 0~3회) 시퀀스와 연출 큐(`CueQueue`)를 생성한 뒤 성공 시 소유권을 이전한다.

```ts
export interface CaptureAttemptRequest {
  throwerId: number;
  targetId: number;
  toolId: string;
  toolMultiplier: number;      // 도구 등급 배율
  statusBonus?: number;        // 상태이상 보정 (예: 수면/마비/빙결)
  backStrikeBonus?: number;    // 기습/배후 보정 (기본 1.0)
  shakeCount?: number;         // 기본 3
}

export interface CaptureResult {
  success: boolean;
  probability: number;         // 0..1 정규화 포획률
  shakesPassed: number;        // 0..shakeCount
  reason?: 'already_owned' | 'uncapturable' | 'escaped';
}
```

- **처리 순서**:
  1. 대상이 야생 상태(`wild`)이며 포획 불가 플래그가 없는지 검증
  2. HP 비율·종족 포획 계수·도구 배율·상태이상·배후 보정으로 최종 확률 산출 (명시적 `SeededRandom` 사용)
  3. `shakeCount`회 독립 판정을 거쳐 중간 실패 시 `shakesPassed` 기록 및 탈출 이벤트 발행
  4. 성공 시 `wild` 태그 제거 → `tamed` 태그 및 `ownerId` 부여 → `PartyBoxStorage`로 자동 편입(파티 만석 시 박스로 이동)
- **연출 훅**: `cue:triggered` (`capture:throw`, `capture:shake`, `capture:success`, `capture:break`).

### 2.3 `RosterComponent` & `PartyBoxStorage` (`ryuis-gamecore/data`)

아이템 스택 중심인 `InventoryComponent`와 별개로, **개별 스탯·스킬·개체값·패시브·컨디션을 가진 고유 엔티티/개체 레코드**를 파티와 대용량 박스로 관리한다.

```ts
export interface PartyBoxOptions {
  partyLimit?: number;         // 기본: 6
  boxCount?: number;           // 기본: 16
  boxCapacity?: number;        // 기본: 30
}

export class RosterComponent extends Component {
  party: Array<number | null>; // 활성 파티 엔티티 ID 슬롯
  boxes: Array<Array<number | null>>; // 멀티 페이지 보관함
  depositToBox(entityId: number, preferredBox?: number): { ok: boolean; box?: number; slot?: number };
  withdrawToParty(entityId: number, preferredSlot?: number): { ok: boolean; slot?: number };
  swapSlots(a: RosterRef, b: RosterRef): boolean;
  hasUsableMember(isUsable: (entityId: number) => boolean): boolean; // 전멸 판정
  exportState(): RosterSerializedState;
  importState(state: RosterSerializedState): void;
}
```

- **확장 훅**:
  - 전투 종료 시 활성 멤버 외 파티원에게 경험치를 분배하는 **EXP 공유 콜백**(`onPartyExp`)
  - `WorldSerializer` 및 `ComponentRegistry` 등록, 슬롯 인덱스 결정론 정렬 보장
  - `SimulationSession`용 `createStateCodec()` 호환

### 2.4 `SimultaneousTurnResolver` & `FieldConditionSystem` (`ryuis-gamecore/combat`)

기존 `TurnSystem`(순차 행동 큐)과 병행할 수 있는 **동시 선언형 라운드 해석기** 및 **필드 상태/랭크 시스템**.

- **선언형 명령 우선도 정렬 규칙** (결정론 보장):
  1. 액션 티어: `escape` > `switch` > `item` > `move`
  2. 기술 고유 우선도 (`priority`: 정수, 내림차순)
  3. 유효 속도 (`speed` × 랭크 배율 × 필드 반전 플래그 `invertSpeedOrder`)
  4. 동률 해소: 주입된 `SeededRandom` 또는 고정 `(actorId, seq)` 타이브레이크
- **스탯 랭크(`-6..+6`)**: `StatPipeline`과 연동되는 표준 배율 테이블(`stageMultiplier(stage)`) 제공 및 교체 시 자동 초기화 옵션.
- **필드 상태(`FieldConditionSystem`)**:
  - `weather` / `terrain` / `room` / `hazards[]` 지속 턴 카운트 및 만료 이벤트 발행
  - `onSwitchIn` 훅으로 교체 진입 시 설치형 장판 피해/상태이상 자동 적용
  - 전체 상태를 `exportState()`/`importState()`로 보존

### 2.5 `EvolutionEngine`, `BreedingEngine` & `CodexTracker` (`ryuis-gamecore/data`)

- **`EvolutionEngine`**: 기존 `ConstraintChecker`를 재사용해 레벨·아이템·친밀도·시간대·교환 조건을 검증하고, 충족 시 `speciesId` 교체·성장률 재계산·신규 스킬 습득 제안을 수행한다. (취소 플래그 및 다중 분기 지원)
- **`BreedingEngine`**:
  - 부모 2개체의 IV/패시브/유전 기술을 명시적 `SeededRandom`으로 조합·변이해 **알 레코드/엔티티** 생성
  - 부화 타이머는 `DeterministicTaskScheduler` 또는 걸음 수 카운터에 연결해 체크포인트 이후에도 동일 틱에 부화 보장
- **`CodexTracker`**:
  - 종별 `seen`, `caught`, `captureCount`, `defeatedCount` 집계
  - 마일스톤 달성 시 `codex:milestone` 이벤트 발행 (도감 보상/경험치 보너스 연동)
  - `exportState()`/`importState()`로 코드포인트 정렬 직렬화

### 2.6 `RecipeRegistry` & `WorkstationQueueSystem` (`ryuis-gamecore/data`)

제작·요리·제련·건설 등 시간 기반 변환 작업을 단일 규격으로 처리한다.

```ts
export interface RecipeDef {
  id: string;
  stationTag?: string;
  inputs: ReadonlyArray<{ itemId: string; quantity: number }>;
  outputs: ReadonlyArray<{ itemId: string; quantity: number }>;
  workRequired: number;        // 누적 필요 작업량 (work units)
  category?: string;
}

export interface CraftOrder {
  orderId: number;             // 단조 증가 결정론 ID
  recipeId: string;
  remainingQty: number;
  progressWork: number;        // 현재 단건 진행량
  reserved: boolean;
}
```

- **원자적 재료 예약/환불**: 주문 등록 시 `InventoryComponent`에서 재료를 선차감하고, 취소 시 미완료 수량분 재료를 전액 환불한다.
- **다중 작업자 가속**: `workRate = sum(workerSuitabilitySpeed)`로 매 틱 `progressWork += workRate * (dtMs / 1000)` 진행하여 `workRequired` 도달마다 산출물을 지급한다.
- **결정론 체크포인트**: `nextOrderId`와 모든 `orders`를 `exportState()`/`importState()`로 보존한다.

### 2.7 `JobBoard`, `NeedsComponent` & `ResourceNodeSystem` (`ryuis-gamecore/ai` & `/data`)

거점 자동화(채굴·벌목·운반·요리·발전)를 기존 `BehaviorTreeRunner`, `SpatialHashGrid`/`3D`와 연결한다.

- **`JobBoard` (`ryuis-gamecore/ai`)**:
  - 작업 게시(`postJob({ type, requiredSuitability, minLevel, targetId, position, priority })`)
  - 작업 선점(`claimJob(workerId, capabilities, origin)`): 적성 레벨 충족 → 우선순위 → 거리 → `jobId` 순으로 1건 원자적 예약 (중복 배정 방지)
  - 작업 해제/완료/재시도(`releaseJob`, `completeJob`), 워커 제거/기절 시 자동 해제
  - `BehaviorTreeRunner`용 경량 액션/조건 헬퍼(`HasClaimedJob`, `ClaimBestJob`) 제공 가능
- **`NeedsComponent` & `NeedsSystem` (`ryuis-gamecore/data`)**:
  - 정규화 게이지(`hunger`, `stamina`, `sanity`, `sleep` 등 `0..100`)와 시간/작업 강도 기반 감쇠율
  - 임계치 도달 시 `FSMComponent` 상태 전환 요청(`working -> hungry -> eating / resting / exhausted`) 및 디버프 연동
- **`ResourceNodeSystem` (`ryuis-gamecore/data`)**:
  - 채굴 가능 자원 노드(`maxHp`, `currentHp`, `toolTier`, `dropTableId`, `respawnMs`)
  - HP 0 도달 시 `DropTable` 전리품 발행 + `DeterministicTaskScheduler` 기반 리스폰 예약
  - 구조물 배치 유효성(`SpatialHashGrid`/`3D` 충돌 검사 및 거점 반경 체크)은 헤드리스 검증 함수로 제공

---

## 3. 단계별 로드맵 및 검증 기준

| 단계 | 포함 모듈 | 기대 효과 |
|---|---|---|
| **P0 (기반 계층)** | `TypeChart` / `ElementalDamageCalculator`, `RosterComponent` / `PartyBoxStorage`, `RecipeRegistry` / `WorkstationQueueSystem`, `CodexTracker` | 두 장르의 핵심 데이터·전투·제작 계약을 최소 코어 비용으로 확보 |
| **P1 (핵심 루프)** | `CapturePipeline`, `JobBoard` (+ BT 연동), `NeedsComponent` / `NeedsSystem` | 야생 포획 → 파티/박스 편입 → 거점 자동 배치·작업 루프 완성 |
| **P2 (심화 시스템)** | `SimultaneousTurnResolver`, `FieldConditionSystem`, `EvolutionEngine`, `BreedingEngine`, `ResourceNodeSystem` | 대전형 턴제 전략 깊이 및 장시간 샌드박스/오프라인 거점 루프 완성 |

### 완료 판정 체크리스트
1. **의존성 & 진입점**: `package.json` `dependencies` 빈 객체 유지, `pnpm run smoke`(비-React 격리, ESM/CJS `.d.ts`/`.d.cts`, NodeNext 호환) 통과.
2. **결정론 & 복원**: 모든 신규 시스템이 `exportState()`/`importState()` 및 `createStateCodec()`을 구현하고, `SimulationSession` 연속 실행 vs 중간 체크포인트 복원 vs 패치 복제 3-way 해시 동등성 테스트 통과.
3. **데이터 정적 검증**: `DataValidator`가 잘못된 속성명, 존재하지 않는 레시피 재료/산출물, 진화 조건 순환 참조를 부팅 시 검출.
4. **권장 차기 브라우저 샘플 (v1.5)**:
   - `07 · Tamer Arena`: 동시 선택 턴 + 이중 속성 상성 + 포획 + 파티/박스 교체 검증
   - `08 · Outpost Loop`: `JobBoard` + `NeedsComponent` + `WorkstationQueue` + `ResourceNode` 거점 자동화 루프 검증
