# Qwen4 로컬 모델 · 제어센터 · Qwen Code 커스텀 하네스 (`qwen4-local-setup`)

**Qwen4-35B-A3B Unbound v1.3 Q8_0** 본체와 `DFlash2` 투기적 디코딩 초안 모델, `mmproj` 비전 프로젝터, 커스텀 학습 LoRA 어댑터(`q4adapter`), Radeon 8060S(`gfx1151`) 최적화 **Gufo 104만 토큰(1,048,576 context) 엔진**, **Qwen4 제어센터(`QwenHub.exe`)**, 로컬 웹 채팅, 그리고 **Qwen Code 0.29.9 전용 로컬 하네스(`local-harness`) + MCP 도구 세트**를 다른 Windows 기기에 그대로 설치하기 위한 저장소입니다.

![Qwen4 제어센터](docs/Layout-0.png)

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
