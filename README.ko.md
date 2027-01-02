# GameCore (`ryuis-gamecore`)

## 1.4.0 주요 변경점

- 권위 멀티플레이 동기화(`/net`), 클라이언트 예측·롤백 및 확정 Fact.
- 표준 하위 시스템 코덱, 결정론 리플레이, 선택형 증분 머클 해싱.
- 인터랙티브 예제 6종, 패키지 진입점 9개 및 릴리즈 검증 확대.

[**1.4.0 변경점 및 업그레이드 가이드**](docs/RELEASE_1_4.ko.md) · [변경 이력](CHANGELOG.md) · [1.5 설계 초안(미구현)](docs/CREATURE_SANDBOX_DESIGN.ko.md)

## 인터랙티브 샘플 월드

| 01 · Rune Vault | 02 · Authority Lab | 03 · Relay Yard |
| :---: | :---: | :---: |
| [![Rune Vault](docs/gamecore-rune-vault.png)](examples/browser-samples/README.ko.md) | [![Authority Lab](docs/gamecore-authority-lab.png)](examples/browser-samples/README.ko.md) | [![Relay Yard](docs/relay-yard.png)](examples/verification-3d/README.ko.md) |
| 턴제 RPG: ECS, 전투, 장비, 성장, 체크포인트. | 권위 상태: 명령 큐, 델타 동기화, 롤백 및 재실행. | WebGL 2: 공간 투영, 충돌, 카메라, 애니메이션, 결정론적 복원. |
| [예제 코드](examples/browser-samples/dungeon.mjs) · [로컬 실행](http://127.0.0.1:4174/dungeon) | [예제 코드](examples/browser-samples/arena.mjs) · [로컬 실행](http://127.0.0.1:4174/arena) | [예제 코드](examples/verification-3d/world.mjs) · [로컬 실행](http://127.0.0.1:4174/relay-yard) |

| 04 · Net Sync Lab | 05 · Rift Crypt | 06 · Tag Action Trial |
| :---: | :---: | :---: |
| [![Net Sync Lab](docs/gamecore-net-sync.png)](examples/browser-samples/README.ko.md) | [![Rift Crypt](docs/gamecore-rift-crypt.png)](examples/browser-samples/README.ko.md) | [![Tag Action Trial](docs/gamecore-tag-action.png)](examples/browser-samples/README.ko.md) |
| 권위 멀티플레이: `AuthoritativeRoom`, 패킷 유실·롤백, 버킷 머클 수렴. | 핵 앤 슬래시 ARPG: 라이브 60fps Auto-Pilot, `SpatialHashGrid` AoE, 접사 전리품 빔. | 태그 액션 RPG: 라이브 60fps Auto-Pilot, 패링·불릿타임, 원소 반응, `GachaEngine`. |
| [예제 코드](examples/browser-samples/netsync.mjs) · [로컬 실행](http://127.0.0.1:4174/net-sync) | [예제 코드](examples/browser-samples/rift.mjs) · [로컬 실행](http://127.0.0.1:4174/rift) | [예제 코드](examples/browser-samples/tagaction.mjs) · [로컬 실행](http://127.0.0.1:4174/tag-action) |

소스 저장소에서는 빌드 후 연동된 샘플 갤러리를 실행합니다.

```sh
pnpm run build
pnpm run demo:examples
```

설치 패키지에서는 다음과 같이 실행합니다.
```sh
node node_modules/ryuis-gamecore/examples/browser-samples/serve.mjs
```

로컬 주소는 서버가 실행 중인 PC에서만 작동하며 GitHub 자체에서 실행되는 링크가 아닙니다. 샘플 6개는 공통 탐색 메뉴로 이동할 수 있고, 렌더러는 선택적인 예제 어댑터로 코어 런타임 의존성이 아닙니다. [01/02/04/05/06 실행 가이드](examples/browser-samples/README.ko.md) · [03 실행 가이드](examples/verification-3d/README.ko.md).

[1.3 릴리즈 검토 및 1.4 후속 검증, 체크포인트 호환성과 3D 어댑터 예제](docs/SESSION_REVIEW.ko.md)

> **Headless, Deterministic, Universal Game Engine & State Framework**  
> 특정 실행 환경(Web Canvas, React, Node.js 서버, React Native, Godot/Wasm 브릿지 등)에 구애받지 않고 **게임의 상태, 수치 연산, 룰 검증, 시뮬레이션 및 연출 프로토콜**을 완벽히 캡슐화하는 범용 0-Dependency 게임 코어 엔진입니다.

[![npm version](https://img.shields.io/npm/v/ryuis-gamecore.svg)](https://www.npmjs.com/package/ryuis-gamecore)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-blue)](https://www.typescriptlang.org/)
[![0-Dependency](https://img.shields.io/badge/Dependencies-0-green)](package.json)
[![CI Status](https://github.com/yoonjonglyu/gamecore/actions/workflows/ci.yml/badge.svg)](https://github.com/yoonjonglyu/gamecore/actions)

[English Documentation](./README.md) | [한국어 문서](./README.ko.md)

---

## 🏛 아키텍처 다이어그램

```
┌────────────────────────────────────────────────────────────────────────┐
│                   External Game Project (Consumer)                     │
│  - items.json, skills.json, blueprints.json (마스터 데이터 주입)         │
│  - Custom Components & Systems (게임별 고유 룰/컨텐츠 구현)               │
│  - Interface Layer (React 19, Pixi.js, Three.js, Canvas, Godot, Wasm)  │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ Data Injection & Plugins
┌───────────────────────────────────▼────────────────────────────────────┐
│                        ryuis-gamecore (Engine v1.4)                    │
│                                                                        │
│  ┌─────────────────────────┐  ┌─────────────────────────────────────┐  │
│  │   GameWorldManager      │  │   SeededRandom (PCG32 PRNG)         │  │
│  │   (Facade Orchestrator) │  │   결정론적 난수 & 리플레이 검증 지원   │  │
│  └────────────┬────────────┘  └──────────────────┬──────────────────┘  │
│               │                                  │                     │
│  ┌────────────▼──────────────────────────────────▼──────────────────┐  │
│  │  World (ECS Core) & EventBus                                     │  │
│  │  - Blackboard (전역 상태 & 시나리오 플래그 저장소)                │  │
│  │  - TimerScheduler (시간 ms & 턴 단위 지연/반복 스케줄러)         │  │
│  │  - Reactive Component Events (`ecs:component:updated/removed`)   │  │
│  │  - `world.batchUpdates(fn)` (대량 연산 지연 및 Deduplication)    │  │
│  │  - Zero-dependency `subscribe()` Observer (React 19 훅 바인딩)   │  │
│  └────────────┬──────────────────────────────────┬──────────────────┘  │
│               │                                  │                     │
│  ┌────────────▼──────────────┐    ┌──────────────▼──────────────────┐  │
│  │  Pipelines & Systems      │    │  Spatial, AI, Quests & Gameplay │  │
│  │  - Custom Stat Pipeline   │    │  - SpatialHashGrid (2D 연속 공간)│  │
│  │  - Pluggable Combat Pipe  │    │  - FSM (유한 상태 머신 시스템)  │  │
│  │  - Precision Rounding     │    │  - QuestSystem (퀘스트/업적)    │  │
│  │  - High-Level Skill Pipe  │    │  - CueProtocol (SFX/VFX 큐)     │  │
│  │  - Status & Equipment     │    │  - SaveManager (HMAC-SHA256)    │  │
│  │  - Turn Queue & Grid Move │    │  - WorldDiffer (델타 동기화)    │  │
│  │  - HierarchySystem (부모자식)  │  - BehaviorTreeRunner & Gacha  │  │
│  └───────────────────────────┘    └─────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────────┘
```

---

## ⚡ 핵심 모듈 일람

| 모듈 | 핵심 클래스 및 유틸 | 상세 설명 |
|------|-------------------|-----------|
| **1) 전역 블랙보드** | `Blackboard`, `World.blackboard` | 엔티티에 종속되지 않는 전역 상태(스테이지, 날씨, 챕터 플래그) 관리. `increment`, `toggle`, 변경 감지 옵저버 및 세이브 일괄 직렬화. |
| **2) 타이머 스케줄러** | `TimerScheduler`, `world.schedule`, `world.scheduleEvery`, `world.scheduleTurns` | 실시간(ms) 및 턴(turn) 기반 지연/반복 스케줄러. World update 틱과 일원화되어 프레임/턴 단위 정밀 실행. |
| **3) 유한 상태 머신 (FSM)** | `FSMComponent`, `FSMSystem` | 엔티티 상태(Idle, Casting, Stunned, Dead 등) 전이 규칙 검증. `canMove`, `canCast`, `canAttack` 배타적 제어 및 지속시간 만료 시 자동 복귀. |
| **4) 2D 연속 공간 해시** | `SpatialHashGrid` | 실수 평면 `(x, y)` 상에서 대규모 엔티티의 반경 검색(`queryRadius`) 및 사각 영역 검색(`queryAABB`)을 O(1)로 수행. |
| **5) 퀘스트 & 업적 엔진** | `QuestsComponent`, `QuestSystem` | 몬스터 처치, 아이템 수집, 전역 플래그 달성 등 이벤트 기반 자동 집계, 자동 완료(`autoComplete`) 및 보상 지급(`autoReward`). |
| **6) 연출 큐 프로토콜** | `CueProtocol`, `CueQueue`, `createCue` | 게임 로직과 렌더러/오디오 엔진(Pixi, Phaser, Howler, Godot 등) 간의 SFX, VFX, 화면 흔들림(shake), 플래시 규격화 연동. |
| **7) 결정론적 PRNG 엔진** | `SeededRandom`, `GameWorldManager` | PCG32 알고리즘 기반. 시드 주입(`number \| string`), 전투/회피/크리티컬 판정 재현, 상태 직렬화(`exportState/importState`). |
| **8) 수치 정밀도 라운딩** | `CombatRoundingConfig`, `applyRounding` | 부동소수점 오차(`14.799999999999999`) 원천 차단. `round`, `floor`, `ceil`, `raw` 모드 및 소수점 자리수 제어. |
| **9) 세이브 무결성 & 마이그레이션** | `SaveManager`, `sha256`, `hmacSha256` | 0-Dependency 순수 TS HMAC-SHA256 전자 서명 체크섬. 변조 감지 시 복원 차단. 스키마 버전 마이그레이션 파이프라인. |
| **10) 반응형 ECS 이벤트 & 배치** | `World.batchUpdates()`, `Entity.notifyUpdated()` | 컴포넌트 추가/수정/삭제 시 `ecs:component:updated`, `ecs:component:removed` 자동 발행. 배치 연산 시 중복 제거 후 1회 발행. |
| **11) 전략형 전투 & 스탯 파이프라인** | `CombatPipeline`, `StatPipeline`, `BarrierComponent` | 4단계 전투 훅(onPreHit ➔ onDamageCalculate ➔ onShieldAbsorb ➔ onPostHit), 실드 흡수, DAG 의존 수식 스탯 파이프라인. |
| **12) React 19 바인딩** | `ryuis-gamecore/react` | React 19 `useSyncExternalStore` 기반 무누수, 무티어링 렌더링 훅 (`useEntity`, `useComponent`, `useWorldEntities`). |
| **13) 델타 동기화 엔진** | `WorldDiffer` | 이전 스냅샷과 비교하여 변경된 엔티티/컴포넌트만 경량 패치로 추출 및 1줄 동기화. 멀티플레이어 / 관전 모드 지원. |
| **14) 엔티티 계층 구조** | `HierarchyComponent`, `HierarchySystem` | 펫/소환수, 탈것, 멀티파트 보스의 상대 오프셋 좌표 자동 추종 및 연쇄 삭제(`cascadeDestroy`). |
| **15) 방치형 / 대화 / FOV / BT / 가챠** | `OfflineProgressEngine`, `DialogueSession`, `FieldOfView`, `BehaviorTreeRunner`, `GachaEngine` | 오프라인 누적 보상, 분기 대화, 타일맵 가시선/시야각, 복합 AI 판단 트리, 소프트/하드 천장 가챠. |

---

## 🚀 빠른 시작 (Quick Start)

### 1. 패키지 설치
Node.js 소비 환경 및 개발에는 **Node.js 22.12.0 이상**이 필요합니다. CI는 Node.js 22 및 24에서 검증합니다. 브라우저 등 지원되는 비 Node.js 환경의 헤드리스 구조는 유지됩니다.

```bash
npm install ryuis-gamecore
# 또는
pnpm add ryuis-gamecore
```

### 2. GameWorldManager를 통한 1줄 부트스트랩
```ts
import { GameWorldManager, StatsComponent, FSMComponent, QuestsComponent } from 'ryuis-gamecore';

// 시드 기반 결정론적 게임 월드 생성 (전투, 스킬, 퀘스트, FSM 시스템 자동 등록)
const manager = new GameWorldManager({
  seed: 'dungeon-run-seed-1234',
  rounding: { mode: 'round', decimals: 0 },
});

// 전역 플래그 설정
manager.world.blackboard.set('chapter', 1);
manager.world.blackboard.set('difficulty', 'heroic');

// 지연 작업 스케줄링 (3000ms 후 또는 5턴 후)
manager.world.schedule(3000, () => {
  console.log('3초 경과 이벤트 발동!');
});

// 플레이어 엔티티 생성
const player = manager.world.createEntity('player');
player.add(new StatsComponent({ hp: 100, maxHp: 100, attack: 35, defense: 10 }));
player.add(new FSMComponent({
  initialState: 'idle',
  states: {
    idle: { canMove: true, canCast: true, canAttack: true, allowedTransitions: ['casting'] },
    casting: { canMove: false, duration: 1500, autoTransitionTo: 'idle' },
  },
}));

// 게임 루프 틱 실행 (FSM 및 타이머 스케줄러 자동 갱신)
manager.update(16); // 16ms 틱
```

---

## 🌟 v1.1.0 신규 업데이트 및 개선점

### 1. 세이브 데이터 PRNG 상태 선택적 직렬화 (`includePrngState`)
```ts
const saveJson = manager.save(undefined, { includePrngState: true });
const newManager = new GameWorldManager();
newManager.load(saveJson);
```

### 2. 멀티플레이 & 서버-클라이언트 델타 패치 (`WorldDiffer`)
```ts
import { WorldDiffer } from 'ryuis-gamecore';

const prev = WorldDiffer.captureSnapshot(serverWorld);
// ... 시뮬레이션 진행 ...
const delta = WorldDiffer.createDelta(prev, serverWorld);

// 클라이언트 측에서 1줄로 패치 적용
WorldDiffer.applyDelta(clientWorld, delta);
```

### 3. 엔티티 부모-자식 계층 구조 (`HierarchyComponent`, `HierarchySystem`)
```ts
import { HierarchyComponent, HierarchySystem, PositionComponent } from 'ryuis-gamecore';

world.addSystem(new HierarchySystem());

const hero = world.createEntity();
hero.add(new PositionComponent(10, 20));

const pet = world.createEntity();
pet.add(new PositionComponent(0, 0));
pet.add(new HierarchyComponent({ parentId: hero.id, offsetX: 2, offsetY: -3, cascadeDestroy: true }));

world.update(16); // pet 좌표가 (12, 17)로 자동 동기화
```

### 4. 세이브 무결성: 변조 방지(HMAC) vs 손상 감지(SHA-256)
* **비밀키 지정 시**: 버전, 타임스탬프, 데이터, 메타데이터를 일괄 서명하는 **HMAC-SHA256 암호학적 서명**을 생성하여 버전 다운그레이드 및 리플레이 공격을 원천 차단합니다 (Tamper-Proof).
* **비밀키 미지정 시**: 단순 데이터 손상 감지(Corruption Detection)용 SHA-256 체크섬을 사용합니다.

```ts
import { SaveManager } from 'ryuis-gamecore';

const saveStr = SaveManager.serialize(world, 'secret-key-123', 1, {
  metadata: { gachaPity: 45 },
});

// 판별 유니온 (Discriminated Union)으로 안전하게 타입 좁히기
const result = SaveManager.deserialize(saveStr, newWorld, 'secret-key-123');
if (result.success && result.metadata) {
  console.log('로드 성공! 천장 카운트:', result.metadata.gachaPity);
} else if (!result.success) {
  console.error('로드 거부:', result.error, '변조 여부:', result.tampered);
}
```

### 5. 결정론적 월드 상태 해시 (`world.hash()`)
멀티플레이어 실시간 디싱크(Desync) 감지 및 리플레이 체크포인트 자동 검증:
```ts
// 정규화된 64자리 SHA-256 상태 해시 산출
const currentHash = world.hash();
if (serverHash !== clientHash) {
  console.warn('디싱크 감지! 델타 동기화 패치 요청 중...');
}
```

---

## 🚀 v1.2.0 결정론 시뮬레이션 런타임 (`CommandBus` & `FixedStepRunner`)
모든 입력과 액션을 단일 커맨드 버스로 통합하고, 프레임률(60Hz/120Hz/가변 델타)과 무관한 고정 타임스텝 시뮬레이션·자동 리플레이 녹화 및 체크포인트 검증을 바로 사용할 수 있습니다.
```ts
import { GameWorldManager, StatsComponent } from 'ryuis-gamecore';

const manager = new GameWorldManager({ seed: 'match-1', stepMs: 16 });
manager.startRecording({ checkpointInterval: 5 });

manager.enqueue('combat:attack', { attackerId: hero.id, targetId: monster.id }, { tick: 1 });
const { stepsExecuted, alpha } = manager.advance(24); // 16ms 스텝 1회 실행, 보간 계수 alpha = 0.5
const replayData = manager.stopRecording()!;

// 다른 월드에서 리플레이 재생 및 해시 체크포인트 무결성 검증
const verify = playbackManager.runner.replay(replayData);
console.log(verify.completed, verify.desynced); // true, false
```

### 데이터 검증 · 예측 롤백 동기화 · 인스펙터 & 서브패스 트리셰이킹
* **마스터 데이터 정적 검증 (`data.validate()` / `DataValidator`)**: 블루프린트 내 잘못된 `skillId`/`itemId`/장비 참조, `StatPipeline` 수식 순환 참조, 대화 트리 끊긴 노드·고립 노드, 가챠 확률·천장 오류를 부팅 시점에 검출합니다.
* **스냅샷 링 버퍼 & 예측 롤백 (`SnapshotBuffer`)**: `reconcile()`로 서버 권위 스냅샷과 로컬 예측을 대조하고, 불일치 시 롤백 후 미확인 커맨드를 결정론적으로 재실행합니다 ([examples/authoritative_arena.ts](https://github.com/yoonjonglyu/gamecore/blob/master/examples/authoritative_arena.ts) 참고).
* **디버그 인스펙터 (`WorldInspector`)**: 읽기 전용 JSON 월드 스냅샷(`inspectWorld`), 두 월드 차이 비교(`diffWorlds`), 이벤트 타임라인 추적을 지원합니다.
* **서브패스 엔트리 분리**: `ryuis-gamecore/core`, `/combat`, `/spatial`, `/serialization`, `/ai`, `/data`, `/net`, `/react` 서브패스로 필요한 기능만 경량 임포트할 수 있습니다.

### 벤치마크 (`pnpm run bench`, Node `v22.17.1` 실측)
| 워크로드 | 처리량 (ops/s) | 평균 지연 (ms/op) |
|---|---|---|
| `ECS queryEntities (1000 entities)` | `26,615 ops/s` | `0.0376 ms/op` |
| `SpatialHashGrid queryRadius (1000 entities)` | `62,275 ops/s` | `0.0161 ms/op` |
| `World.hash() (100 entities)` | `797 ops/s` | `1.2551 ms/op` |
| `WorldDiffer.createDelta() (100 entities)` | `2,238 ops/s` | `0.4469 ms/op` |
| `CommandBus + FixedStepRunner.step(1)` | `62,698 ops/s` | `0.0159 ms/op` |

### 시뮬레이션 세션 부하 매트릭스 (`pnpm run bench:matrix`)
Node `v22.17.1` 기준 (`benchmarks/simulation_matrix.bench.ts`, 환경 의존):

| 엔티티 수 | 변경률 | `step p50` | `record p50` | `patch p50` | Checkpoint KB | Patch KB |
|---:|---:|---:|---:|---:|---:|---:|
| `100` | `0%` / `1%` / `10%` / `100%` | `1.29` / `1.13` / `1.53` / `1.79 ms` | `2.50` / `2.07` / `2.62` / `2.89 ms` | `2.44` / `2.15` / `3.46` / `11.25 ms` | `22–24 KB` | `0.5–12.5 KB` |
| `1,000` | `0%` / `1%` / `10%` / `100%` | `17.66` / `11.73` / `12.84` / `16.93 ms` | `27.55` / `20.66` / `20.84` / `30.94 ms` | `31.07` / `22.46` / `26.06` / `116.05 ms` | `215–216 KB` | `0.5–121.5 KB` |
| `10,000` | `0%` / `1%` / `10%` / `100%` | `182.77` / `172.03` / `193.54` / `177.61 ms` | `439.15` / `428.56` / `481.26` / `385.98 ms` | `318.31` / `347.68` / `389.35` / `1153.04 ms` | `2146–2166 KB` | `0.5–1210.4 KB` |
| `10,000` (`incrementalHashing: true`) | `0%` / `1%` / `10%` / `100%` | **`0.04`** / **`2.46`** / **`21.76`** / `212.06 ms` | **`2.36`** / **`2.79`** / **`2.75`** / `1.73 ms` | **`1.31`** / **`2.71`** / **`18.83`** / `178.62 ms` | `2146–2165 KB` | `0.5–1210.4 KB` |

---

## 🆕 v1.1.4 주요 개선 및 안정화 사항
* **NodeNext ESM/CJS 듀얼 타입 선언 지원**: `exports`의 `"import"`(`.d.ts`/`.js`)와 `"require"`(`.d.cts`/`.cjs`) 조건을 분리하고, 상대 경로 확장자를 자동 보정하여 TypeScript `--moduleResolution NodeNext` 환경에서 즉시 동작합니다.
* **`World.hash()` 정규화 및 `ComponentRegistry` 확장**: 모든 키를 재귀 코드포인트 순으로 정렬하고 삭제 대기 엔티티를 제외하며, `StatusEffectsComponent`, `StatModsComponent`, `SkillsComponent`, `ItemDefComponent`, `InventoryComponent.maxWeight` 직렬화를 지원합니다.
* **`WorldDiffer` & `SaveManager` 보안/동기화 강화**: `WorldDiffer`가 엔티티 태그 변경(`updatedTags`)과 삭제된 블랙보드 키(`removedBlackboardKeys`)를 동기화하며, `SaveManager.deserialize()`는 기본적으로 v1.1.0/v1.1.1 레거시 서명을 차단(`allowLegacySignature: true` 시에만 허용)하고 다운그레이드 및 순환 마이그레이션을 방지합니다.
* **전투·스킬·장비·상태이상·공간·AI 결정론 및 누수 수정**: `DefaultDamageCalculator` 마법 관통력(`magicPen`) 적용, `SkillSystem` + `StatusEffectSystem` 중복 틱 방지, `ExtendedStatsComponent` 기본 생존 상태(`hp: 100`) 수정, `MovementSystem` `mapId` 충돌 격리, `QuestsComponent`/`InventoryComponent` 비결정론적 타임스탬프/ID 제거, 리스너/스케줄러 메모리 누수 차단이 반영되었습니다.

---

## 🛠️ v1.1.3 서브시스템 개선 및 동작 가이드

### 1. 주요 버그 수정 및 누락 기능 구현
* **React `useComponent` 리렌더링 버그 수정**: `notifyUpdated` 호출 시 내부 값 변경이 감지되도록 `entity.version` 기반 스냅샷 비교로 수정되었습니다.
* **연출(Cue) 프로토콜 실연동**: `CombatSystem(req.cue)` 피격 연출, `StatusEffectSystem(rule.cueEffect, onReaction.emitCue)`의 원소 반응 연출이 `cue:triggered` 이벤트 및 `CueQueue`와 실연동되었습니다.
* **A* 길찾기 한도 신호 (`maxStepsExceeded`)**: 기본 `maxSteps`가 10,000으로 상향되었으며, 탐색 한도 초과 시 `maxStepsExceeded: true`를 반환하여 "경로 없음(도달 불가)"과 "탐색 한도 초과"를 명확하게 구분할 수 있습니다.
* **가챠 천장 0 처리**: `hardPityCount: 0` 설정 시 항상 최고 등급이 나오는 버그를 방지하고 "천장 비활성화"로 처리하며, 미설정 시에도 기본 확률이 왜곡되지 않습니다.
* **커스텀 제약 fail-closed & 레벨 제약 일원화**: 오타로 인한 제약 해제를 방지하기 위해 미등록 custom 제약은 실패(`ok: false`)로 처리됩니다. 또한 레벨 제약 시 `ClassComponent`뿐만 아니라 `ProgressionComponent.level`도 자동 확인합니다.
* **EventBus 리스너 예외 격리**: 리스너 중 하나가 예외를 던져도 다른 리스너들이 중단되지 않도록 `try-catch` 격리가 적용되었습니다.
* **`TurnSystem.startRound(entities)` 즉시 캐싱**: `update()` 호출 전이라도 넘겨받은 엔티티 목록을 즉시 내부 캐시에 반영하여 `currentEntityId`가 항상 올바르게 설정됩니다.
* **전리품 자동 연동**: `CombatSystem`에서 적 처치 시 `stats:died` 이벤트에 `killerId`가 포함되어 `LootSystem`과 자동 연동(아이템 및 경험치 자동 지급)됩니다.

### 2. 알아두면 좋은 서브시스템 동작 특성
* **스킬 쿨다운 단위**: 스킬 쿨다운은 `update(delta)`의 `delta`와 동일한 단위를 사용하며, 실행 `mode('turn' | 'realtime')`는 쿨다운 감산에 영향을 주지 않습니다 (실시간이면 ms, 턴제면 턴 단위로 delta를 전달).
* **인벤토리 제거 처리**: 보유량을 초과하는 수량 제거나 인벤토리에 없는 아이템 제거 요청은 예외나 이벤트 없이 안전하게 무시됩니다 (슬롯 가득 참 시에는 `inventory:full` 발행).
* **접사 생성 (AffixGenerator)**: 테이블에 정의되지 않은 알 수 없는 희귀도(Rarity)로 생성을 요청할 경우 예외를 던지지 않고 접사 없는 원본 아이템을 안전하게 반환합니다.
* **계층 연쇄 삭제 (`cascadeDestroy`)**: 부모 엔티티 삭제 시 자식 엔티티들은 프레임 드랍을 방지하기 위해 단계당 한 틱(tick)씩 순차적으로 안전하게 삭제됩니다.

> **결정론 시뮬레이션 주의사항**:
> JavaScript의 부동소수점 연산(`Math.sin`, 나눗셈 등)은 하드웨어/V8 버전에 따라 미세한 비트 차이가 발생할 수 있습니다. 완벽한 크로스 플랫폼 결정론을 위해서는 정수 연산이나 GameCore의 `CombatRoundingConfig`(`applyRounding`)를 사용하여 소수점을 제어하는 것을 권장합니다.

---

## 🚀 선택형 결정론 시뮬레이션 런타임 (v1.3 – v1.4)

전체 아키텍처와 단계별 설계 기준은 [시뮬레이션 런타임 상세 설계](./docs/SIMULATION_DESIGN.ko.md)([English](./docs/SIMULATION_DESIGN.md))를 참고하세요.

* **시계·단계 계약 (`SimulationSession`, `compileSystemGraph`)**: 정수 마이크로초 기반 `realtime`(`clampedUs`/`droppedSteps` 분리 보고) 및 엄격한 `turn` 시계 계약, `decision` → `resolve` → `movement` → `index` 단계 의존 그래프 정적 컴파일(순환·미정렬 읽기/쓰기 충돌 거절), `(tick, actor, seq)` 입력 마감과 행위자별 수신 이력 중복/충돌/만료 검사를 제공합니다.
* **완전 체크포인트 & 격리 복원 (`DeterministicTaskScheduler`, `RngStreamManager`, `CanonicalCodec`)**: 등록 핸들러 기반 직렬화 작업 스케줄러, 등록 순서에 독립적인 이름별 PRNG 스트림, `TurnSystem.exportState()`/`importState()`, 복원 실패 시 기존 월드와 리스너를 전혀 건드리지 않는 격리 스테이징 원자적 복원을 지원합니다.
* **세션별 변경 추적 & 패치 수렴 (`SessionPatchLog`, `applySessionPatch`)**: 틱·바이트 상한이 있는 세션 이력과 소비자별 확인 커서(`ackConsumer`/`pullSync`), 반복 쓰기 병합 및 원상복귀 생략 패치, 난수/타이머만 바뀐 틱의 `tail` 수렴, 커서 만료 시 전체 체크포인트 자동 전환을 제공합니다.
* **9개 진입점 무결성 검증 & `/core` 코덱 분리 (`pnpm run smoke`)**: 9개 패키지 진입점의 ESM/CJS 및 `.d.ts`/`.d.cts` 선언, 비-React 경로 격리, 루트-하위 경로 생성자 동일성 및 번들 크기를 검증합니다. `World`와 `SimulationSession`은 `ComponentSerializerLookup` / `SessionWorldSerializer` 주입과 `ComponentRegistry.createEmpty()`를 통해 `ryuis-gamecore/core`에서 도메인 컴포넌트 정적 의존성을 분리합니다.
* **결정론적 3D 공간 그리드 & 부하 매트릭스 (`SpatialHashGrid3D`, `pnpm run bench:matrix`)**: 명시적 단위·좌표계와 `(distanceSq, id)` 동률 규칙을 갖춘 3D 공간 질의 모듈 및 엔티티 `100 / 1,000 / 10,000` × 변경률 `0%–100%` 부하 벤치마크(`benchmarks/simulation_matrix.bench.ts`)를 제공합니다.
* **턴키 권위 멀티플레이어 계층 (`ryuis-gamecore/net`)**: 9번째 패키지 진입점으로 `encodeWireMessage`/`decodeWireMessage`(엄격 정규 JSON 검증), `SimulatedNetworkLink`(결정론적 지연·지터·드롭·순서 역전·중복), `AuthoritativeRoom`(명세 검증·행위자 사칭 차단·할당량 제한·중도 합류 동기화·리플레이 녹화), `ClientSessionAgent`(예측·fast-path/롤백·유실 ACK 복구)를 제공합니다. **`04 · Net Sync Lab`** (`/net-sync`)에서 직접 조작할 수 있습니다.
* **세션 런타임 확장 (`v1.4.0`)**: 단계 경계 구조 격리(`phaseStructuralIsolation`), 커밋 성공 시 일괄 발행되는 `SessionFact`, `state: 'derived'` 자동 재구성(`SpatialGridSystem.rebuildDerivedState`), `SessionReplayRecorder` / `verifySessionReplay`, **`SessionReconciler`** (fast-path 예측 일치·롤백/미확인 재적용·확정 Fact 1회 전달), **`createStateCodec()`** 및 내장 코덱(`TurnSystem`, `BehaviorTreeMemory` + 에이전트별 `RepeatNode`, `DialogueSession`, `GachaEngine`, `CombatSystem`, `SkillSystem`, `MovementSystem`), 옵트인 **`incrementalHashing: true` (버킷 머클)** + `ctx.edit()`를 제공합니다.

### `GameWorldManager` vs `SimulationSession` 선택 가이드

| 기준 | `GameWorldManager` (표준 파사드) | `SimulationSession` (엄격 결정론 런타임) |
|---|---|---|
| **권장 시나리오** | 싱글플레이 RPG·방치형·로그라이크, 빠른 프로토타이핑, React/Canvas UI | 서버 권위 멀티플레이, 롤백·예측 보정, 리플레이 검증, 체크포인트 연속 실행 |
| **시스템 순서** | `System.priority` 내림차순 | `compileSystemGraph` 정적 컴파일(`decision → resolve → movement → index`), 순환·RW/WW 충돌 거절 |
| **시계·타이머** | `FixedStepRunner` (ms) + 클로저 기반 `TimerScheduler` | 엄격한 `realtime`(정수 `stepUs` + 반올림 오차 이월) / `turn` + 직렬화 `DeterministicTaskScheduler` |
| **난수(RNG)** | 단일 공유 `world.random` (PCG32) | 등록 순서 독립 이름별 `RngStreamManager` 스트림 및 소비 횟수 추적 |
| **동기화·복원** | `WorldDiffer` + `SnapshotBuffer` | 완전 `Checkpoint` 원자적 롤백, `SessionPatchLog` O(K) 외과적 패치, `SessionReplayRecorder` |
| **결과 발행** | 동기 `EventBus` | 커밋 완료 후 일괄 `SessionFact` 발행(`emitFact` / `subscribeFacts`) |

---

## 📄 라이선스
Apache License 2.0 © ISA (Yoonjong Ryu / 류윤종)

