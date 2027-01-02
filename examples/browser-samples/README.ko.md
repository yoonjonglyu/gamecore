# GameCore 브라우저 예제 01 / 02 / 04
[English](README.md)

기존 헤드리스 던전과 권위 서버 예제를 Relay Yard(03)와 같은 조작 가능한 Canvas/DOM 검증 월드로 만들었습니다. 코어 런타임 의존성은 추가되지 않습니다.

## 실행
```sh
pnpm run build
pnpm run demo:examples
pnpm run verify:examples
pnpm run verify:examples:browser
```
[01 Rune Vault](http://127.0.0.1:4174/dungeon), [02 Authority Lab](http://127.0.0.1:4174/arena), [04 Net Sync Lab](http://127.0.0.1:4174/net-sync). 기본 포트 4174는 serve.mjs 인자로 변경할 수 있습니다. Windows Edge를 기본 사용하며 다른 OS는 BROWSER_BIN으로 Chromium 실행 파일을 지정합니다. browser.mjs에 캡처 파일 접두사를 전달하면 캡처를 남깁니다.

설치 패키지 실행:
```sh
node node_modules/ryuis-gamecore/examples/browser-samples/serve.mjs
node node_modules/ryuis-gamecore/examples/browser-samples/verify.mjs
```

## 01 Rune Vault
룬검 장착, 이동(WASD/방향키 또는 버튼), 턴 종료, 공격·스킬·물약을 지원합니다. ECS 전투, 스킬, 인벤토리, 이동, 경험치 및 전리품 시스템을 활용하며 저장·복원은 실제 월드·PRNG·턴 상태를 이용합니다. 저장은 브라우저 메모리 한정입니다. 적의 의사결정과 물약 회복은 예제 규칙입니다.

## 02 Authority Lab
장비, 이동, 서버 공격 지연, 예측 명령, 복원·재실행을 단계별로 검증합니다. 독립 GameWorldManager 2개가 명령을 처리하고 WorldDiffer가 델타를 생성하며 SnapshotBuffer가 틱 3으로 롤백 후 틱 4 명령을 재실행합니다. WorldInspector와 최종 해시가 일치합니다. 로컬 모의 통신이며 실제 멀티플레이 서버는 아닙니다.

## 체크포인트 수정
인벤토리 슬롯 ID, 분할 스택, 다음 슬롯 ID 할당기를 정확하게 보존합니다. 구형 저장본은 남은 슬롯 ID를 이용해 다음 ID를 추정합니다. 이미 삭제된 더 큰 ID까지 복구할 수는 없습니다. 슬롯 ID가 없으면 기존 수량 복구를 유지합니다.

## 04 Net Sync Lab
`AuthoritativeRoom`, 2개의 `ClientSessionAgent` (`playerA`, `playerB`), `SimulatedNetworkLink` (`wireEncode: true`, `incrementalHashing: true`)로 구성된 실시간 멀티플레이어 동기화 데모입니다. 30% 패킷 유실·지터·순서 역전·중복을 토글하며 동시 이동/공격 후 `Flush & converge` 시 세 세션(Server, Client A, Client B)의 해시가 100% 수렴하는지 검증합니다.

[Relay Yard (03 local)](http://127.0.0.1:4174/relay-yard) · [Relay Yard guide](../verification-3d/README.ko.md)