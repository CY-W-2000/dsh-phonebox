#requires -Version 5.1
<#
  Forward the dashboard port over USB so the tablet can open it at
  127.0.0.1:8799, exactly like PhoneBox does for its own agent port.
  Run it again after reconnecting the cable (adb reverse does not survive it).
#>
param(
  [int]$Port = 8799,
  [string]$Adb = 'C:\platform-tools\adb.exe'
)

if (-not (Test-Path $Adb)) {
  $found = Get-Command adb -ErrorAction SilentlyContinue
  if ($found) { $Adb = $found.Source } else {
    Write-Error "adb not found. Install platform-tools or pass -Adb <path>."
    exit 1
  }
}

& $Adb reverse "tcp:$Port" "tcp:$Port" | Out-Host
& $Adb reverse --list | Out-Host
