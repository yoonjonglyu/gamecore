# RyuisGameCore 1.3 프리뷰 검토 및 변경 기록

[English](./SESSION_REVIEW.md) · [기존 설계](./SIMULATION_DESIGN.ko.md) · [변경 이력](../CHANGELOG.md)

**기준** — 시작 시 `849a28f`, 작업 트리 변경 없음, 로컬 origin/master 참조보다 세 커밋 앞선 상태였다. README의 1.3 프리뷰에 해당한다. 패키지 버전은 1.2.0을 유지했다. 기존 설계서는 이전 버전을 기준으로 작성됐으며 이번 검토는 프리뷰 위에 적용한 로컬 변경을 다룬다.

## 1. 확인한 문제와 결정

| 설계 기준 | 프리뷰 동작과 개선 |
|---|---|
| §3 시계·단계 순서 | 기존 러너는 턴당 1을 소비하고 세션은 턴과 실시간을 분리한다. 프레임마다 반올림해 작은 델타가 사라졌다. 이제 마이크로초 미만 오차를 hostResume에 이월한다. 안전 범위 초과, 재진입, 동일 시스템 중복 등록을 막고 실행 순서를 고정했다. |
| §4 이후 동작 | 내부 순번 1을 소비한 뒤 복원하면 연속 실행이 발급할 2 대신 1이 재사용됐다. 체크포인트와 패치에 nextInternalSeq와 disabledSystems를 보존한다. 서로 다른 루트 시드는 새 난수 스트림을 처음 사용할 때 차이를 일으킬 수 있다. 명세에 시드, 초기 스트림, 명령·예약 키, 수신·예약 정책을 반영했다. |
| §4 복원 | 기존에는 실제 월드에 두 번째 역직렬화와 코덱 적용을 수행했다. 격리 상태에서 한 번 복원하고 정규 데이터 재출력을 확인한다. ECS와 블랙보드를 알림 없이 교체하고 코덱 적용 결과를 검사한다. 실패하면 원래 객체를 복구하고 코덱을 역순으로 되돌린다. 성공 시에만 세대가 증가하고 snapshot_restored를 발행한다. 성공 후 엔티티 참조는 다시 조회한다. |
| §4 검증 | 기본 난수 스트림, 범위 내 십진 상태와 홀수 증가값을 요구한다. ID, 작업 기한, 내부 명령, 보존 중인 수신 이력의 미래 입력 다이제스트, 호스트 필드를 검사한다. 미등록 컴포넌트 유실과 월드 콜백 타이머를 거절한다. 예약 인자는 호출자 및 반복 처리기와 분리했다. 세션 직렬화의 엄격한 JSON 검사는 기존 저장 기본값에 영향을 주지 않는다. |
| §5 복제 | record 반환값 변경이 보존 이력까지 바꿀 수 있었다. 복사본을 반환하고 직렬화 제한 초과 시 기록 전에 중단한다. 패치 바이트 제한, 목표 틱과 내부 틱의 일치, 연산 필드와 블랙보드 예약 키를 검사한다. 확정 틱으로 이동할 때 그보다 뒤인 로컬 입력만 유지한다. |
| §7 패키지 | WorldInspector가 /core로 도메인 코덱을 가져오고 있었다. 월드와 주입된 직렬화기에서 코덱을 조회한다. 기존 스모크 검사는 파일 7개를 직접 불러왔다. 실제 패키지 이름으로 ESM·CommonJS, React 격리와 훅, 생성자 동일성, 패치와 렌더링 데이터 생성, 엄격한 NodeNext 선언 해석을 검증한다. |
| §8 공간 | SpatialHashGrid3D는 이미 존재했다. 안전 정수 범위를 벗어난 셀은 증가 연산이 멈출 수 있다. 희소하거나 안전하지 않은 범위에서는 등록 객체만 순회하고 동일한 기하 필터와 결정적 정렬을 적용한다. 반경 질의는 객체 중심 기준이다. |

## 2. 호환성과 복구

**프리뷰 이행** — 명세에 새 런타임 식별자 `session-2`를 반영했다. 이전 프리뷰 체크포인트와 패치는 거절된다. 소진한 순번과 시스템 활성 상태를 정확히 복구할 정보가 부족하다. 원본을 보존하고 해당 프리뷰에서 도메인 데이터를 내보낸 뒤 새 세션을 시작하거나, 알려진 초기 상태와 신뢰 가능한 명령 기록에서 새 체크포인트를 재구성한다. 해시를 임의 변경해 통과시키지 않는다. 기존 WorldSerializer, SaveManager, 리플레이 형식은 별도 경로다.

양쪽에서 schemaVersion, contentDigest, 시스템 정의와 코덱을 일치시킨다. 처리기 동작·공식·반올림이 달라지면 schemaVersion을 올린다. 이름만으로 코드 변경을 구분할 수 없다. /core 단독 사용 시 ECS 컴포넌트를 위한 직렬화기를 주입한다. WorldChangeEvent를 빠짐없이 분기하는 코드에 새 이벤트를 추가한다. 이름 있는 세션 작업을 사용한다. 직전 정상 체크포인트를 세션 외부에 둔다. 틱 실패 시 일부 쓰기가 남을 수 있어 캡처를 차단한다. 정상 체크포인트를 복원한 뒤 진행한다.

## 3. 렌더링 어댑터 예제

```ts
import { createSimulationSession } from 'ryuis-gamecore/core'
import { WorldSerializer } from 'ryuis-gamecore/serialization'
import { PositionComponent, captureRenderSnapshot3D, sampleRenderFrame3D } from 'ryuis-gamecore/spatial'

const session = createSimulationSession({
  clock: { mode: 'realtime', stepUs: 16000 },
  seed: 'demo', serializer: new WorldSerializer(),
})
const entity = session.world.createEntity().add(new PositionComponent(2, 4))
const capture = () => captureRenderSnapshot3D(session, 'room-1', entity => {
  const p = entity.components.find(c => c.type === 'PositionComponent')?.data
  if (!p) return undefined
  return {
    asset: 'unit', revision: '1',
    position: [Number(p.x), 0, Number(p.y)],
    rotation: [0, 0, 0, 1],
    animation: { clip: 'idle', startTick: 0, durationTicks: 60, loop: true },
  }
})
const previous = capture()
entity.get(PositionComponent)?.set(4, 4)
const frame = session.advance(24)
if (!frame.ok) throw Error(frame.message)
const instances = sampleRenderFrame3D(previous, capture(), frame.alpha)
// instances[0].position = [3, 0, 4]
```

- 분리된 확정 데이터를 틱당 한 번 투영하고 표시 주기에 맞춰 샘플링한다. 예제는 XY를 XZ 지면에 매핑한다. 실제 3D 모델은 별도 컴포넌트를 등록할 수 있다. 입력은 월드 공간 미터, 오른손 Y축 위, 정규화한 XYZW 쿼터니언이다. Z축 위 변환은 (x, −z, y), 왼손 Y축 위 변환은 Z 반전과 쿼터니언 (a,b,c,w) → (−a,−b,c,w)이다. 센티미터는 위치에 100을 곱한다.
- 세션·명세·세대·엔티티·자산 버전이 같은 연속 자세만 보간한다. 회전은 짧은 호의 정규화 선형 보간을 사용한다. 틱 누락, 복원, 패치, 생성, 자산 교체에는 현재 자세를 바로 사용한다. 사라진 ID는 전체 교체 목록에서 빠진다. 재시작 시 호스트가 새 세션 ID를 부여한다. 애니메이션은 시작 틱과 길이로 진행률을 계산하고 렌더링 속도와 독립적으로 반복 또는 제한한다.
- 호스트는 자산 ID와 버전으로 허용 목록에서 자원을 찾는다. 비동기 결과를 연결하기 전에 세션·세대·ID·버전을 다시 확인한다. 자원 해제, 대체 모델 선택, 클립 탐색은 호스트가 담당한다. 장치, 헤드셋 추적, 카메라, 골격 계산, 오디오, 메시 로드, 렌더링, 물리와 통신은 외부에 둔다. 외부 충돌 판정이 필요하면 검증한 명령으로 기록한다.

## 4. 로컬 검증과 후속 작업

Windows, Node 22.17.1, 설치된 의존성 기준이다. 수정 전 **34개 파일 289개 테스트**가 통과했다. 최초 경계 테스트 8개는 수정 전 모두 실패했다. 최종 **36개 파일 306개 테스트**가 단일 워커에서 통과했다. 타입 검사·빌드·스모크도 통과했다. 선언 파일 96쌍을 생성했다. React 모듈 해석을 차단한 채 비React 경로 7개를 불러왔고 이후 차단을 풀어 훅을 확인했다. 패키지 자체 참조로 로컬 빌드를 검사했다.

```sh
pnpm exec vitest run --no-cache --maxWorkers=1 --no-file-parallelism --reporter=dot
pnpm run typecheck
pnpm run build
pnpm run smoke
```

[경계 테스트](../tests/session_boundaries.test.ts) · [3D 테스트](../tests/render_snapshot_3d.test.ts) · [실제 3틱 분할 후 6틱까지 재개](../tests/p1_p2_decoupling_and_3d.test.ts) · [런타임 검사](../scripts/verify-entrypoints.mjs) · [선언 검사](../scripts/check-exports.mts)

1. **신뢰 경계.** 상태 해시는 수신 이력과 호스트 시간을 제외한다. 만료된 수신 이력으로 과거 대기 입력을 인증할 수 없다. 외부에서 전체 봉투를 인증하고 expectedSessionId 지정, 행위자 권한·입력 스키마·할당량 검증을 수행한다. 코덱은 동기식이고 가역적이어야 하며 외부 부작용을 만들면 안 된다. 되돌리기 실패 시 세션은 오류 상태가 된다. 오염된 인스턴스를 폐기하고 신뢰할 수 있는 상태로 재생성한다.
2. **남은 설계 차이.** 시스템은 ECS를 직접 변경하고 동기 이벤트를 보낼 수 있다. 완전한 단계별 구조 변경 격리, 자동 파생 캐시 재구성, 세션 전용 재생 로그와 확정 후 결과 발행은 후속 과제다. 체크포인트는 명시된 코덱 범위만 다룬다. 도메인 캐시와 외부 효과는 호스트가 명시적으로 관리한다. 실제 AI 기억과 지연 전투 큐를 함께 복원하는 테스트를 우선한다.
## 5. 1.3.0 이후 후속 개선 및 검증 기록

1. **핵심 모듈 버그 수정 및 가드 강화.** `DefaultPostHitMiddleware`가 `ctx.rounding`(`applyRounding`)을 존중하도록 수정하고, `CombatSystem`은 리스너 내부에서 추가된 공격 요청을 보존하며 자해 시 `stats:died` 중복 발행을 차단했습니다. `StatPipeline`은 동적 의존성 구 간선 정리·`sourceId` 정렬 합산·`invalidateAll()`을 추가했고, `StatusEffectSystem`은 비양수/비유한 `delta`를 무시합니다. `SaveManager.serialize()`는 커스텀 `serializer` 옵션을 지원하며 `deserialize()`는 프로토타입 오염 키 및 선택적 `maxBytes` 상한을 검사합니다. `Entity.notifyUpdated()`는 `isStructural = false`를 전달해 단순 필드 수정 시 `World.structureVersion` 및 쿼리 캐시가 불필요하게 무효화되지 않도록 개선했습니다.
2. **세션 런타임 확장 및 통합 복원 테스트.** 선택형 `phaseStructuralIsolation`(단계 경계 구조 변경 격리), 틱 커밋 성공 시에만 일괄 발행되는 `SessionFact`(`emitFact` / `subscribeFacts`), 복원·외과적 패치 후 `state: 'derived'` 자동 재구성(`SpatialGridSystem.rebuildDerivedState` / `SessionSystemEntry.rebuildDerived`), 빈 틱 재생 및 최초 분기 진단(`firstDiffPath`, `rngUsageCounts`)을 지원하는 세션 전용 재생 로그(`SessionReplayRecorder` / `verifySessionReplay`)를 추가했습니다. [tests/session_advanced_runtime.test.ts](../tests/session_advanced_runtime.test.ts)에서 공유 불변 `BehaviorTree` 에이전트 메모리 + 지연 전투 큐 + `TurnSystem` + 파생 `SpatialGridSystem`의 매 틱 분할 체크포인트·패치 정합성을 검증했습니다.
3. **핫패스 성능 최적화.** `crypto.ts`(`TextEncoder` 고속 경로, `W` 스케줄 재사용, 직접 빅엔디언 읽기, 16진수 룩업 테이블), `CanonicalCodec`(정상 경로 무할당·지연 경로 생성·단일 패스 `stringifyCanonical`·키 쿼팅 캐시), `WorldSerializer`(단일 패스 `detachJsonValue`), `SimulationSession`(`computeStateHash`/`_applyVerifiedPatch` 중복 정규화 제거, `structureVersion` 기반 쿼리 캐시, `_captureCommittedRenderInput` 경량 투영, O(K) 외과적 패치 적용 및 무알림 롤백), `SessionPatchLog`(엔티티 시그니처 캐시)를 최적화했습니다.
4. **로컬 검증 결과 (Windows, Node 22.17.1).** `pnpm run typecheck` 통과, **38개 테스트 파일 / 318개 테스트** 통과, `pnpm run build` 선언 파일 97쌍 생성, `pnpm run smoke` 8개 진입점(ESM/CJS, React 격리, 생성자 동일성, NodeNext 선언) 모두 통과했습니다. `benchmarks/simulation_matrix.bench.ts` 최적화 전/후:
   - `100` 엔티티 (`0%` / `1%` 변경): `step p50` `3.34 → 1.29 ms` / `3.06 → 1.13 ms`, `patch p50` `16.29 → 2.44 ms` / `15.90 → 2.15 ms` (**6.7×–7.4×** 단축).
   - `1,000` 엔티티 (`0%` / `1%` / `10%` 변경): `step p50` `33.92 → 17.66 ms` / `33.40 → 11.73 ms` / `26.37 → 12.84 ms`, `patch p50` `149.37 → 31.07 ms` / `148.90 → 22.46 ms` / `124.79 → 26.06 ms` (**4.8×–6.6×** 단축).
   - `10,000` 엔티티 (`0%` / `1%` / `10%` / `100%` 변경): 벤치마크에서 `limits`·`maxHistoryBytes` 지정 후 전체 패치 왕복 완주(`Patch KB` `0.5 / 12.4 / 120.5 / 1210.4 KB`, `Checkpoint KB` `2146–2166 KB`).
   - `benchmarks/core.bench.ts`: `queryEntities` `26,615 ops/s`, `SpatialHashGrid.queryRadius` `62,275 ops/s`, `World.hash()` `701 ops/s`, `WorldDiffer.createDelta()` `1,925 ops/s`, `CommandBus + FixedStepRunner.step(1)` `62,698 ops/s`.

## 6. v1.4.0 요약 (2027-01-02)

- `SessionReconciler` 및 `applyPatchToCheckpoint`를 추가해 확정·예측 해시 분리, fast-path 예측 일치, 오예측 시 롤백·미확인 입력 재적용, 확정 Fact 1회 전달을 구현했습니다.
- `createStateCodec()` 헬퍼와 `BehaviorTreeMemory`(에이전트별 `RepeatNode` 카운터 분리), `DialogueSession`(복원 시 `onEnter` 미재실행), `GachaEngine`, `CombatSystem`, `SkillSystem`, `MovementSystem`의 표준 `exportState()`/`importState()`를 추가했습니다.
- 옵트인 `incrementalHashing: true`(버킷 머클 루트 해싱 + `ctx.edit()` + `SessionPatchLog` 캐시 재사용 + O(K + B) 외과적 패치 검증)를 구현해 10,000 엔티티 기준 `0%` 변경 `step p50`가 `182.77 → 0.04 ms` (**4,458×**), `1%` 변경 `step p50` / `patch p50`가 `172.03 → 2.46 ms` (**70×**) / `347.68 → 2.71 ms` (**128×**)로 단축되었습니다.
- `WorldDiffer` 시그니처/블랙보드 캐싱으로 처리량을 `2,238 ops/s`로 끌어올렸습니다.
- 턴키 권위 멀티플레이어 계층(`ryuis-gamecore/net`: `SyncProtocol`, `SimulatedNetworkLink`, `AuthoritativeRoom`, `ClientSessionAgent`)과 `04 · Net Sync Lab` (`/net-sync`)을 추가하고 `ClientSessionAgent`의 유실 `sync_request` 고정 버그를 수정했으며, **40개 테스트 파일 / 332개 테스트**, 9개 진입점·NodeNext 선언, 10,000틱 3D 골든 트레이스, 패킷 유실 Net Sync Lab 수렴, tarball 설치 검증을 모두 통과했습니다.

- 최종 릴리즈 검토: 동기화 메시지·계정/세션 범위·체크포인트 상태 무결성을 보강하고 회귀 테스트 5개를 추가했습니다. **40개 테스트 파일 / 337개 테스트**, 타입/빌드, 9개 진입점·선언, 6개 예제, Edge 모바일·탐색, 격리 패키지 검증을 통과했습니다. [릴리즈 가이드](./RELEASE_1_4.ko.md) 참고.
