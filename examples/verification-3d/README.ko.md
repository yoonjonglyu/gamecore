# Relay Yard · RyuisGameCore 3D 검증 월드

[English](./README.md) · [원시 측정값](../../docs/relay-yard.json) · [세션 검토 기록](../../docs/SESSION_REVIEW.ko.md)

![Relay Yard, Edge, tick 5](../../docs/relay-yard.png)

## 설치한 패키지에서 실행

Node 22.12 이상과 WebGL 2 브라우저가 필요합니다. 1.3.0 패키지에 포함된 예제를 설치한 뒤 소비 프로젝트 루트에서 아래 명령을 실행합니다.

```sh
node node_modules/ryuis-gamecore/examples/verification-3d/verify.mjs
node node_modules/ryuis-gamecore/examples/verification-3d/serve.mjs
```

실행 중 [127.0.0.1:4173](http://127.0.0.1:4173/)을 연다. 포트가 사용 중이면 서버 명령 끝에 다른 번호를 지정한다. Ctrl+C로 종료한다. 페이지, 클라이언트 모듈 3개, ESM 루트와 청크만 로컬로 제공한다. 렌더러 설치, 외부 자산, 외부 API 호출은 필요 없다.

**조작** — 처음에는 정해진 경로로 움직인다. WASD 또는 방향키로 직접 조작한다. Pause 또는 스페이스로 정지한다. 키를 누른 채 Step을 클릭하면 한 틱 진행한다. Save는 틱 경계에서 멈추고 현재 탭에 저장한다. Resume save는 키 입력이 풀린 정지 상태로 복원한다. Run으로 이어가고 Reset으로 자동 이동에 복귀한다. Camera는 추적과 전체 보기를 전환한다. Verify 10k와 Profile은 진행을 멈추고 새 월드를 사용한다. 동기식 검증 중 탭 반응이 잠시 지연될 수 있다.

## 저장소 회귀 검증 명령

```sh
pnpm run build
pnpm run smoke
pnpm exec vitest run --no-cache --maxWorkers=1 --no-file-parallelism
pnpm run verify:3d
node examples/verification-3d/browser.mjs
npm pack --dry-run --json --offline --ignore-scripts
pnpm run demo:3d
```

자동 검증기는 Windows 기본 경로의 Edge를 사용한다. 다른 Chromium 계열 브라우저를 쓰려면 PowerShell에서 예를 들어 `$env:BROWSER_BIN = 'C:\Program Files\Google\Chrome\Application\chrome.exe'`로 지정한다. 임시 프로필과 루프백 디버깅 포트, 검증 중에만 열리는 로컬 서버를 사용한다. 출력 접두어를 주면 PNG와 JSON을 기록한다. 이번 기록은 `node examples/verification-3d/browser.mjs docs/relay-yard`로 생성했다. 기존 증거를 보존하려면 접두어를 생략한다.

## 검증 범위

두 호스트가 같은 빌드 루트를 사용한다. [world.mjs](./world.mjs)는 자세 코덱을 등록한다. 정수 XZ 좌표에서 로봇은 50ms마다 16cm 움직인다. 고정 장애물은 폭 160cm인 상자 5개다. 로봇 충돌 범위는 축 정렬 반폭 32cm다. 접촉은 허용하고 겹침은 막는다. 이 고정 변위에 맞춘 판정이다. 카메라와 절차적 신체 움직임은 captureRenderSnapshot3D와 sampleRenderFrame3D에서 얻은 미터 단위 자세, 쿼터니언 방향, 클립 진행률을 사용한다. 고정 배경은 충돌 정의를 공유한다. WebGL 2로 상자를 인스턴싱한다. 외부 물리 엔진, VR 기기, 골격 리그, 상용 렌더러는 검증하지 않았다.

각 환경에서 연속 실행과 재개 실행의 상태 해시를 **10,000틱 전부** 비교했다. 명령은 B 다음 A 순으로 제출하지만 A 다음 B 순서, 틱과 같은 행위자 순번으로 실행해야 한다. B는 이름 있는 스트림의 난수를 사용한다. 5,000틱 직후 2,461바이트 JSON에 5,001틱 명령 2개를 포함해 새 세션에서 한 번씩 처리했다. Node와 Edge는 [trace.json](./trace.json)의 최종 해시, 줄바꿈으로 결합한 틱별 해시의 다이제스트, 20,000건 명령열 다이제스트, 이동 차단 1,538회가 일치했다. 명령줄 검증은 기준 파일까지 검사한다. 페이지 버튼은 두 실행을 비교하고 결과를 출력한다.

브라우저 검증기는 D 키를 보내고 화면 버튼으로 진행해 추적 카메라와 걷기 진행률 변화를 검사했다. 6틱 X = −2.24m에서 저장하고 −1.12m에서 중앙 장애물에 막힌 뒤 카메라를 전환했다. 6틱을 복원해 7틱의 해시와 애니메이션까지 재현했다. 캡처는 자동 이동 5틱이다. 36개 파일 306개 테스트, 빌드와 ESM/CJS 진입점 8개 검사도 통과했다.

## 측정 비용

Windows 10.0.26300 · i5-9300H · 23.85 GiB · Node 22.17.1 · headless Edge 159.0.4402.78 · ANGLE reported NVIDIA GeForce GTX 1050 / D3D11 · WebGL 2 AA · 960 × 600 · DPR 1.

| 객체 | 프레임 ms | 틱 ms | 캡처 ms | 보간 ms | 그리기 ms | 동기화 ms | 처리 합계 ms | JS 힙 MiB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 16.6 | 3.1 | 4.2 | 0.2 | 0.2 | 1.7 | 9.4 | 17.40 |
| 1,000 | 72.7 | 28.1 | 39.7 | 1.6 | 0.3 | 2.2 | 71.7 | 17.24 |
| 10,000 | 301.4 | 117.8 | 174.7 | 5.3 | 0.8 | 2.9 | 300.7 | 41.94 |

규모를 오름차순으로 실행하고 각각 준비 2회 후 7회 측정했다. 열별 중앙값이므로 각 단계의 합과 총계가 다를 수 있다. 프레임마다 로봇 한 대만 움직이고 N−1개 표식은 고정한다. 상태 해시, 전체 체크포인트 캡처, N개 자세 보간(alpha 0.5)을 거쳐 N+181개 상자를 한 번에 그린다. 프레임은 다음 애니메이션 콜백 대기를 포함한다. 처리 합계는 한 픽셀 동기 읽기까지다. 동기화에는 드라이버 대기와 읽기가 포함돼 GPU 단독 시간으로 볼 수 없다. JS 힙은 정밀 메모리 옵션을 켠 탭의 각 샘플 후 추정치이고 가비지 수집에 따라 달라진다. 강제 수집, VRAM, RSS, 온도 통제, 지속 처리량은 검증하지 않았다. 예제는 대규모 입력을 위해 정규화 제한을 500,000항목과 16,000,000바이트로 명시했다.

**결론.** 최초 카메라는 바닥 끝을 잘라 보여 시야를 넓히고 추적 오프셋을 줄였다. 첫 계측은 픽셀 읽기까지만 측정해 다음 프레임 간격을 추가했다. 1,000개와 10,000개에서는 전체 투영과 틱 해시만으로 50ms 예산을 넘었다. 다음 단계는 확정 데이터를 재사용하거나 변경된 자세만 투영하는 경로를 만들고 동등성을 검증하는 것이다. 그리기 처리량만 늘리면 주된 비용이 남는다.

## 패키징 검증과 재현성

npm pack 오프라인 dry-run에서 예제 파일 10개와 캡처·원시 기록이 포함됨을 확인했다. 실제 tarball을 새 임시 폴더에 피어 패키지와 설치 스크립트 없이 설치했다. 설치본의 Node 기준 검사, Edge 검증, 서버 시작이 통과했다. 페이지·앱·ESM 루트는 200, package.json과 자동화 스크립트 요청은 404였다. 저장소에서 패키징한 다음 별도 빈 디렉터리에서 실제 tarball 경로를 사용한다.

```sh
npm pack --offline --ignore-scripts
# 별도 빈 디렉터리에서 실행
npm install --offline --ignore-scripts --legacy-peer-deps --no-audit --no-fund /path/to/ryuis-gamecore-1.3.0.tgz
node node_modules/ryuis-gamecore/examples/verification-3d/browser.mjs
```

설치본 재실행의 결정론 기록은 동일했고 프레임 중앙값은 16.5 / 64.4 / 652.7ms였다. 10,000개에서 틱과 캡처 중앙값은 각각 299.7ms, 402.3ms였다. 위 원시 기록은 저장소 측정본이다. PC의 다른 부하를 통제하지 않았고 짧은 실행 사이의 편차가 컸다. 이 차이를 패키징의 영향으로 단정하거나 한 실행의 값을 출시 기준으로 사용하지 않는다.

## 유지 관리

직접 작성한 절차적 모델, 셰이더와 예제 코드는 패키지의 [Apache-2.0 라이선스](../../LICENSE)를 따른다. 자산 다운로드는 없다. 시뮬레이션 의미가 달라지면 월드·스키마 버전을 바꾸고 contentDigest에 변경 규칙을 포함한다. 시각 자산을 교체할 때는 revision을 올린다. 예상 차이를 검토하고 두 환경을 독립적으로 검증한 후에만 기준 기록을 갱신한다. 빌드 비교 시 이전 증거를 보존한다. 패키지 files에 예제 디렉터리 전체를 유지하며 코어 진입점에서는 내보내지 않는다.
