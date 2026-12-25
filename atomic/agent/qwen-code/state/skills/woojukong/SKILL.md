---
name: woojukong
description: 우주콩 에뮬레이터에서 화면 캡처 없이 터치·스와이프와 크래시를 검사합니다.
disable-model-invocation: true
user-invocable: true
---

Run the installed Woojukong smoke test once using the PowerShell tool and the current approval policy:

```powershell
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\AtomicChat-Qwen4\agent\woojukong\Test-Woojukong.ps1" -Summary
```

Use the compact JSON from stdout. In Korean, report completed cycles, taps, swipes, new crash or ANR evidence, and the saved report path. If the test is incomplete, report its status and diagnostics. Refer to raw_log for the local Android log. Open the raw log only for diagnosis and read a bounded excerpt. If Woojukong is at the title screen, tell the user to enter gameplay on the Galaxy_S26_Ultra emulator and retry. Use no screenshots and issue no additional input commands.

If the test reports that Galaxy_S26_Ultra is offline, stop the test and report the offline state. Use the installed `Start-WoojukongEmulator.ps1` from a normal Windows PowerShell session to start the AVD on the host, then retry the existing test. Starting the AVD from the restricted agent shell can fail on Android state file locks. Reuse the existing online AVD. Inspect only bounded log tails when diagnosing startup.
