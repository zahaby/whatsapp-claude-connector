# Stop everything. Remote access is off until windows\start.ps1.
. "$PSScriptRoot\common.ps1"
New-Item -ItemType Directory -Force -Path $Logs | Out-Null
Set-Content -LiteralPath $StopMarker -Value "$(Get-Date -Format s)"   # first, so the watchdog cannot restart anything
foreach ($s in $Services) { Stop-WaService $s }
Write-Output "Stopped: $($Services -join ', ') (the watchdog stays paused until windows\start.ps1)"
