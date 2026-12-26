# Qwen4 로컬 모델 · 제어센터 · Qwen Code 커스텀 하네스 (`qwen4-local-setup`)

**Qwen4-35B-A3B Unbound v1.3 Q8_0** 본체와 `DFlash2` 투기적 디코딩 초안 모델, `mmproj` 비전 프로젝터, 커스텀 학습 LoRA 어댑터(`q4adapter`), Radeon 8060S(`gfx1151`) 최적화 **Gufo 104만 토큰(1,048,576 context) 엔진**, **Qwen4 제어센터(`QwenHub.exe`)**, 로컬 웹 채팅, 그리고 **Qwen Code 0.29.9 전용 로컬 하네스(`local-harness`) + MCP 도구 세트**를 다른 Windows 기기에 그대로 설치하기 위한 저장소입니다.

![Qwen4 제어센터](docs/Layout-0.png)

## 제어센터와 Vulkan의 실행 설정 비교

저장소를 내려받은 뒤 [Profile.html](Profile.html)을 열거나 설치 계획에서 **실행 설정 비교**를 누르세요. 대화·입력과 응답에 쓸 토큰 수를 넣으면 Gufo와 Vulkan의 기본 문맥에서 여유 또는 초과분을 계산합니다. 설정 파일 두 개를 한 개씩 골라 기준값과 대조할 수도 있습니다. 서버에 접속하거나 모델을 전환하지 않습니다.

현재 [제어센터 소스](center/MarketDesk/control/Hub.cs)는 Q8 원본과 어댑터 강도 0을 확인합니다. `q4adapter/`의 포함 여부와 실행 모델을 구분하세요. 경로와 엔진 선택은 [실행 설정 안내](docs/모델선택-사용법.md)에 정리했습니다. 제어센터를 쓰려면 Windows의 기본 `%LOCALAPPDATA%` 위치를 유지하세요.

## 설치 전에 전송량 확인하기

[Plan.html](Plan.html)을 **저장소의 `plan/` 폴더와 함께** 내려받고 브라우저에서 여세요. 서버나 별도 패키지 없이 작동합니다. v1.0.0 기준 새 설치는 릴리스 파일 36개, 약 **57.63 GiB**를 받습니다. Qwen4 본체는 두 파일로 구성됩니다. 각 파일의 파트를 따로 병합합니다.

- 내려받기 속도를 입력하세요. `100 Mbps`와 `12.5 MB/s`는 같은 속도입니다. 이미 설치한 구성에 **보유 가정**을 체크하면 남은 전송량과 시간이 바뀝니다. 실제 설치 설정은 바뀌지 않습니다.
- 항목을 펼치면 설치 대상, 분할 파일명, 크기와 SHA-256 기준값이 나옵니다. **표 저장**은 필터와 관계없이 전체 파일의 수신 예상 바이트를 한글 TSV로 저장합니다.
- 표시한 시간은 전송만 계산합니다. 압축 해제, 병합, 검증과 설치 후 저장 공간은 별도입니다.

### Windows PC에서 실제 파일 확인

저장소 폴더의 PowerShell에서 실행하세요. `-PlanOnly`와 `-PlanJson`은 해당 기기의 설치 대상과 캐시를 읽고 설치 전에 종료합니다. 내려받기, 파일 복사, 바로가기 생성과 시스템 등록을 실행하지 않습니다. 대용량 가중치의 해시를 읽는 데 시간이 걸릴 수 있습니다.

```powershell
# 콘솔에서 확인
.\Setup.cmd -PlanOnly

# 경로를 변경한 설치의 예
.\Setup.cmd -PlanOnly -LocalAppDataRoot "D:\Local"

# 결과를 별도 파일에 저장
.\Setup.cmd -PlanJson | Set-Content -Encoding UTF8 .\plan-local.json
```

기본 모델과 도구 위치를 바꿨다면 `-LocalAppDataRoot`와 `-CodexIoRoot`에 설치할 때 쓴 경로를 지정하세요. `-PlanJson`에도 같은 경로 옵션을 줄 수 있습니다. 위 마지막 명령은 기존 `plan-local.json`을 덮어씁니다. 보관할 결과가 있으면 새 이름을 쓰세요.

`Plan.html`의 **점검 결과 불러오기**에서 JSON을 선택하거나 창에 끌어다 놓으세요. 결과에는 릴리스 파일 이름, 상태, 전송량과 검사 시각이 들어갑니다. 사용자 폴더의 절대 경로는 기록하지 않습니다. 페이지는 입력한 결과를 전송하거나 저장하지 않습니다. **새 설치 기준으로**를 누르면 결과와 보유 가정이 해제됩니다.

- **최종본 일치**와 **캐시 일치**는 크기와 SHA-256을 대조한 결과입니다. 런타임의 **설치 표식**은 설치기가 확인하는 대표 파일의 존재만 뜻합니다.
- **이어받기 예상**은 시스템 `curl.exe`가 있고 일부만 받은 경우입니다. 이어받기 지원 여부와 실제 설치 시점의 내용에 따라 전송량이 달라집니다. 완성된 단일 파일의 `.downloading`은 설치기에서 다시 받습니다.
- **불일치**와 **읽기 오류**가 있으면 해당 항목을 펼쳐 대상 파일과 경로를 확인하세요. 전송량이 0이어도 병합이나 압축 해제는 필요할 수 있습니다.

### 점검 도구 개발 및 테스트

`release-manifest.json`을 바꿨다면 `node plan/build.cjs`로 오프라인 목록을 갱신하고 `plan/profile.js`의 이름과 대상 순서를 대조하세요. 아래 테스트는 릴리스 파일을 내려받지 않습니다.

```powershell
node plan/build.cjs --check
node --test tests/plan.test.cjs tests/profiles.test.cjs
powershell -NoProfile -File .\tests\measure.ps1
```

## 포함 구성

- **Qwen4 제어센터 (`center/QwenHub.exe` 및 C#/WPF 원본 소스)**
  - 원클릭 **터미널 시작 (원본 · HIGH · YOLO 자동 승인)**, **로컬 웹 채팅 열기 (`127.0.0.1:18082`)**, 안전한 **서버 종료**
- **Qwen Code 0.29.9 커스텀 로컬 하네스 (`atomic/agent/qwen-code/local-harness/`)**
  - 1,048,576 토큰 단일 창, 24GiB VRAM KV 복원 캐시 + 16GiB 디스크 캐시, `q4text.node` 네이티브 가속
  - 반복 루프 감지·차단, 변경 파일 정적 검사 및 등록 테스트(`/qtest`) 자동 검증·1회 자동 수정, 역할 분리(`/qplan`, `/qreview`), 프로젝트 기억(`/qremember`, `/qmemory`, `/qresume`, `/qforget`), 속도 통계(`/qtps`)
  - **상시 연결 로컬 MCP 6종**: `q4_search` (`project_search`), `documents` (`document_lookup`), `arithmetic` (`exact_calc`), `chrome_io`, `computer_io`, `q4_github` (`github_read` + `gh` CLI 연동)
  - 상세 설명서: [`docs/Qwen4-하네스-사용안내.md`](docs/Qwen4-하네스-사용안내.md) · [`docs/모델선택-사용법.md`](docs/모델선택-사용법.md) · [`docs/GitHub-연동-안내.md`](docs/GitHub-연동-안내.md)
- **커스텀 학습 코딩 LoRA 어댑터 (`q4adapter/`)**: `r16`, `v2-r32`, `v3-main-r64`, `v3-focus-r64` 포함
- **GitHub Release (`v1.0.0`) 자동 다운로드 항목**
  - `qwen4-gufo-8060s-runtime.zip`: Radeon 8060S(`gfx1151`) 전용 Gufo 엔진(`q4-8060s-1224`) + ROCm/MIOpen 런타임 및 Vulkan `llama-server` 백업 런타임
  - `qwen4-agent-tools.zip`: `node.exe`, `gh.exe`, `Qwen Code 0.29.9` 앱 본체, `coding-tools` 포터블 Python/JS/TS 검증 도구
  - `codex-io-v1.0.0.zip`: `Chrome IO` 및 `Computer IO` 로컬 MCP 서버 패키지
  - `Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf` (229 MB) & `mmproj-Qwen4-35B-A3B-BF16.gguf` (861 MB)
  - `Qwen4-35B-A3B-Unbound-Q8_0-00001-of-00002.gguf` (35.61 GiB) & `00002-of-00002.gguf` (20.27 GiB) — `1.9 GiB` 분할 파트 자동 병합 및 SHA-256 검증

## 다른 기기에서 설치 및 실행 방법

1. 저장소를 클론하거나 내려받습니다.
   ```powershell
   git clone https://github.com/Ulsancl/qwen4-local-setup.git
   cd qwen4-local-setup
   ```
2. **`Setup.cmd`를 더블클릭**하거나 PowerShell에서 실행합니다. (Chrome IO 레지스트리까지 함께 등록하려면 `-RegisterChromeIo` 옵션을 추가하세요.)
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\Install.ps1 -RegisterChromeIo
   ```
   - 새 PC의 Windows 사용자 계정 경로(`%LOCALAPPDATA%`, `%USERPROFILE%`, `문서`)에 맞춰 모든 설정 파일(`settings.json`, `server.args`, `com.local.chrome_io.json`)을 자동 생성합니다.
   - 개인 대화 기록이나 기존 PC의 GitHub 로그인 토큰은 포함되지 않습니다. 새 기기에서 GitHub 연동이 필요하면 Qwen4 터미널에서 `gh auth login`을 1회 실행하세요.
