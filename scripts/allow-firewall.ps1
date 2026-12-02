#requires -Version 5.1
<#
  Allow the PhoneBox dashboard port (8799) through Windows Firewall.

  DSH's own Windows Firewall rule covers the "Public" profile only; a home
  Wi-Fi network is normally "Private", so inbound connections to the plugin's
  listener are dropped and the tablet times out. This adds a narrow rule for
  DeepSeek Harness.exe on the Private profile, TCP 8799 only.

  Requires administrator rights; the script asks for them (UAC) by itself.
#>
param(
  [int]$Port = 8799,
  [string]$Exe = '',
  [string]$Name = 'DeepSeek Harness - PhoneBox dashboard'
)

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Requesting administrator rights (UAC)...'
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'powershell.exe'
  $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
  $psi.Verb = 'runas'
  $psi.UseShellExecute = $true
  [System.Diagnostics.Process]::Start($psi) | Out-Null
  exit 0
}

if (-not $Exe) {
  $proc = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($proc -and $proc.Path -and (Test-Path $proc.Path)) { $Exe = $proc.Path }
}
if (-not $Exe -or -not (Test-Path $Exe)) {
  Write-Error 'Could not find DeepSeek Harness.exe. Start DSH first, or pass -Exe <path>.'
  exit 1
}

Get-NetFirewallRule -DisplayName $Name -ErrorAction SilentlyContinue | Remove-NetFirewallRule | Out-Null
New-NetFirewallRule -DisplayName $Name -Direction Inbound -Action Allow -Protocol TCP `
  -LocalPort $Port -Program $Exe -Profile Private | Out-Null

$check = Get-NetFirewallRule -DisplayName $Name
Write-Host "Added: $($check.DisplayName) | $($check.Direction) | $($check.Action) | profile=$($check.Profile)"
Write-Host "Program: $Exe"
Write-Host "Test from the tablet: http://<this-pc-ip>:$Port/api/health"
