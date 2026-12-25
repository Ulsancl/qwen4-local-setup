# Qwen4에서 GitHub 사용하기

2026년 12월 24일 · 계정 Ulsancl · GitHub CLI 2.108.0 · HTTPS

바탕화면 **Qwen4 제어센터**에서 작업 폴더를 선택하고 **터미널 시작**을 누르세요. 열려 있던 터미널은 저장한 뒤 새로 시작해야 합니다. 서버를 다시 켜거나 모델을 내려받을 필요는 없습니다. 웹 채팅에는 GitHub 권한을 추가하지 않았습니다.

## 자연어 요청 예시

- 내 깃허브 계정과 저장소 개수만 확인해 줘.
- 내 비공개 저장소 목록과 각 기본 브랜치를 알려줘.
- 내 깃허브에서 지정한 저장소의 열린 PR과 이슈를 읽고 우선순위를 정리해 줘.
- 현재 폴더가 대상 저장소인지 확인하고, 변경한 파일과 테스트 결과만 보여줘.
- 이 작업을 새 브랜치에 커밋하고 푸시한 뒤 기본 브랜치로 초안 PR을 만들어 줘. PR 주소를 알려줘.

원격 변경에는 저장소와 대상 브랜치, 포함할 변경을 지정하세요. 현재 터미널은 전체 자동 승인 모드입니다. 신뢰하는 프로젝트에서 사용하세요. 게시 전에 검토하고 싶다면 조회나 로컬 수정까지만 요청하세요.

## 연결 정보

Qwen4는 읽기 전용 MCP 도구 `mcp__q4_github__github_read`로 Ulsancl의 계정 상태와 소유 저장소, 브랜치, 이슈, PR, 파일을 조회합니다. 푸시와 PR 작성에는 터미널의 Git과 공식 GitHub CLI를 사용합니다. GitHub 계정 권한과 저장소별 브랜치 보호가 적용됩니다.

현재 GitHub CLI 로그인 권한은 `repo`, `read:org`, `gist`입니다. Windows 자격 증명 저장소를 사용합니다. 세션용 설정은 Qwen4에서 시작한 터미널과 하위 프로세스에 적용됩니다. 토큰은 모델의 프롬프트, Qwen 설정, Git 설정에 복사하지 않았습니다. 셸을 실행할 수 있는 프로세스가 인증된 명령을 이용할 수 있으므로, 계정과 권한 범위를 확인하세요.

계정 소유의 GitHub 원격 주소에서 작성자 설정이 없으면 Ulsancl과 GitHub의 ID 기반 비공개 이메일을 사용합니다. 기존 저장소의 작성자 설정이 우선합니다. [GitHub 이메일 형식](https://docs.github.com/en/account-and-profile/reference/email-addresses-reference) · [GitHub CLI 로그인](https://cli.github.com/manual/gh_auth_login)

## 검증

비공개 저장소의 Git HEAD, 브랜치, PR 목록을 실제로 조회했습니다. 임시 작업 폴더에서 Git 푸시 모의 실행을 확인했고, 원격 시험 브랜치는 생성되지 않았습니다. 시험용 Git 폴더는 Windows 휴지통으로 옮겼습니다. 실제 원격 푸시, 이슈 작성, PR 생성은 하지 않았습니다.

[GitHub 조회 점검](./results/github-check.json) · [실제 Qwen4 도구 호출](./results/cli-live.json) · [셸 인증 결과](./results/shell-live.json) · [연결 파일 목록](./profile.json)

## 연결을 해제하려면

로컬에서 로그인도 종료하려면 **먼저 새 Qwen4 터미널**에서 아래 명령을 직접 실행하세요. 이 PC에서 해당 GitHub CLI 자격 증명을 함께 사용하는 다른 프로그램에도 영향을 줄 수 있습니다.

```powershell
gh auth logout --hostname github.com --user Ulsancl
```

그다음 Qwen4 터미널을 닫고 이 문서가 있는 폴더의 PowerShell에서 아래 명령을 실행하면 Qwen4의 GitHub 연동 파일만 연결 전으로 되돌립니다. 기존 서버와 모델은 유지합니다.

```powershell
& ".\Profile.ps1" -Mode Revert
```

GitHub의 앱 승인을 취소하려면 [승인된 OAuth 앱 관리](https://github.com/settings/applications)에서 GitHub CLI의 접근 권한을 직접 확인하세요.
