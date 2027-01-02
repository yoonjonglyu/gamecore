# GameCore 1.4.0 — 릴리즈 및 업그레이드 가이드

[English](./RELEASE_1_4.md) · [README](../README.ko.md) · [변경 이력](../CHANGELOG.md) · [이전 체크포인트 검토](./SESSION_REVIEW.ko.md)

1.4.0은 1.3.0의 플랫폼 독립적 결정론 시뮬레이션 코어를 확장합니다. 렌더링·OS API·물리 엔진·보안 네트워크 전송은 여전히 호스트의 책임입니다. 런타임 의존성은 추가되지 않았으며 React는 선택적 peer입니다.

## 주요 변경점

| 영역 |신규 기능 및 개선 | 활용 |
| --- | --- | --- |
| 시뮬레이션 | `phaseStructuralIsolation`, 트랜잭션 `SessionFact`, 파생 캐시 재구성, `SessionReplayRecorder` / `verifySessionReplay` | 결정론적 게임 진행, 체크포인트 복원, 리플레이 검증 |
| 예측 보정 | `SessionReconciler`, `applyPatchToCheckpoint` | 클라이언트 예측/롤백, 확정 상태 분리, 세션 범위 내 확정 Fact 중복 방지 |
| 네트워크 | `ryuis-gamecore/net`, `AuthoritativeRoom`, `ClientSessionAgent`, 와이어 코덱, `SimulatedNetworkLink` | 호스트가 관리하는 권위 룸 동기화, 네트워크 장애 재현 |
| 상태 코덱 | `createStateCodec()`, 행동트리 메모리·대화·가챠·전투·스킬·이동의 표준 상태 저장/복원 | 하위 시스템까지 체크포인트·리플레이에 포함 |
| 성능 | 선택형 버킷 머클 증분 해싱, `ctx.edit()`, 시그니처 캐싱, 제한된 부분 패치 검증 | 대규모 월드에서 일부 엔티티만 변경되는 경우 |
| 코어 안정성 | 저장 용량·키 검증, 결정론적 능력치 합산, 전투 큐·반올림 수정, 구조 버전 쿼리 캐시 | 네트워크·증분 API를 도입하지 않은 기존 프로젝트 |

세부 변경은 [CHANGELOG](../CHANGELOG.md)를 참고하세요. 기존 벤치마크 수치는 해당 실험 환경과 부하에 국한되며 일반적인 FPS를 보장하지 않습니다.

## 1.3에서 업그레이드할 때

- `ryuis-gamecore@1.4.0` 설치. Node.js 22.12 이상 필요. 기존 루트/서브패스와 신규 `/net` 포함 9개 진입점에서 ESM/CJS와 NodeNext 선언을 제공.
- 기본 해시 규격은 기존 정규 해싱 유지. `incrementalHashing: true`는 선택 사항이며 `ctx.edit()` 또는 적절한 ECS 변경 통지를 사용해야 한다. 서로 다른 해싱 모드나 호환되지 않는 manifest를 피어 간 혼용하지 말 것. 해싱 모드 변경 시 새 신뢰 기준 체크포인트에서 시작.
- 양쪽 피어에 결정론적 시스템, 명령 입력 스키마 및 가역적 코덱을 동일하게 등록. 기존 세이브 원본을 보존하고 실제 게임의 manifest·로드·이어하기·리플레이를 별도로 검증.
- 예측 상태와 확정된 효과를 구분. 롤백 시 중복 발동하면 안 되는 연출은 확정 Fact 사용. 외부 I/O는 결정론적 시스템 바깥에서 관리.
- `AuthoritativeRoom`은 전송 인터페이스를 받으며 실제 소켓 서버가 아니다. 호스트에서 전송 계층의 clientId를 인증하고 `authorizeJoin(clientId, actor)`로 가입 권한을 검증, `authorizeInput` 및 명령 핸들러에서 게임별 입력·권한을 검사하고 연결/요청 빈도/용량을 제한한다. 기본 actor 일치 검사는 **사용자 인증이 아니다**. 클라이언트에는 `expectedSessionId` 지정 권장. 잘못된 세션·동기화 메시지를 거절하도록 검증한다. welcome 유실 시 가입을 재요청하고 `disconnect()` 이후에는 새 에이전트를 생성한다. 상태 해시는 무결성 대조에 쓰이며 메시지 인증을 대신하지 않는다. TLS·접근 토큰·연결 수명·남용 방지·재연결 정책은 호스트에 남는다.

## 인터랙티브 예제 6종

| 샘플 | 검증하는 기능 |
| --- | --- |
| 01 Rune Vault | 턴제 ECS 전투, 장비·전리품·성장·복원 |
| 02 Authority Lab | 명령 큐, 델타 동기화, 롤백 |
| 03 Relay Yard | 3D 공간 투영, 호스트 WebGL2 렌더러, 결정론적 이어하기 |
| 04 Net Sync Lab | 두 예측 클라이언트와 권위 룸, 패킷 유실·지터·역전·중복 회복 |
| 05 Rift Crypt | 실시간 ARPG, 범위 탐색, 랜덤 접사 전리품과 장비 |
| 06 Tag Action Trial | 태그 액션 전투, 타이밍·원소 반응·가챠 상태 |

저장소에서 `pnpm run build && pnpm run demo:examples`, 설치된 패키지에서는 `node node_modules/ryuis-gamecore/examples/browser-samples/serve.mjs` 실행. 서버가 실행 중일 때만 [로컬 갤러리](http://127.0.0.1:4174/dungeon)로 접속할 수 있습니다. [예제 가이드](../examples/browser-samples/README.ko.md) 참고.

## 검증 및 다음 버전

릴리즈 검증(Windows, Node 22.17.1): 타입 검사, 40개 스위트 337/337 테스트, 9개 ESM/CJS 진입점 및 선언, 격리 tarball, 결정론 예제 및 10,000틱 3D 분할/복원 골든 트레이스 통과. Edge 실제 조작·저장/리플레이·해시 일치·390px 모바일 레이아웃·6종 메뉴 탐색 통과. CI는 Node 22/24를 검사합니다. 예제는 모의 전송을 사용하며 실제 운영 네트워크 또는 외부 엔진 전체의 호환성을 보증하지 않습니다.

[1.5 크리처 수집·거점 자동화 설계](./CREATURE_SANDBOX_DESIGN.ko.md)는 **차기 버전 초안**이며 1.4 런타임 API에 포함되지 않습니다. 포획·파티/보관함·진화·제작·작업 보드는 아직 구현 대상입니다.
