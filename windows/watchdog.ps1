# Watchdog: starts any service (bridge, connector, tunnel) whose supervisor
# has disappeared. The supervisors restart a crashed service themselves; this
# covers the case they cannot: the supervisor itself being ended (on 5 Dec the
# connector and its supervisor vanished together, without a log line, and
# nothing brought them back for two days).
#
# It never stops or restarts anything that is running, and it does nothing
# after windows\stop.ps1 (until windows\start.ps1), so a deliberate stop stays
# stopped. A service must be down on two checks (WA_WATCHDOG_CONFIRM_SECONDS
# apart, default 60) before it acts, so the few seconds a script needs to
# restart the connector never trigger it.
#
#   windows\watchdog.ps1              one check (what the scheduled task runs)
#   windows\watchdog.ps1 -Install     check every 5 minutes and at login (no admin rights needed)
#   windows\watchdog.ps1 -Uninstall   remove the scheduled check
#   windows\watchdog.ps1 -Status      is the scheduled check installed, and when did it last run
param([switch]$Install, [switch]$Uninstall, [switch]$Status)
. "$PSScriptRoot\common.ps1"

$TaskName = Get-Setting 'WA_WATCHDOG_TASK' 'wa-connector watchdog'
$Hidden   = Join-Path $PSScriptRoot 'run-hidden.vbs'

function Write-WatchdogLog([string]$Line) {
    New-Item -ItemType Directory -Force -Path $Logs | Out-Null
    Add-Content -LiteralPath (Join-Path $Logs 'watchdog.log') -Value "$(Get-Date -Format s) $Line"
}

if ($Install) {
    # wscript runs PowerShell with no window at all (powershell -WindowStyle
    # Hidden would still flash a console every 5 minutes).
    $action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') `
              -Argument "//B //Nologo `"$Hidden`" `"$(Join-Path $PSScriptRoot 'watchdog.ps1')`"" -WorkingDirectory $Repo
    $every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
    $logon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
                -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($every, $logon) -Settings $settings `
        -Principal $principal -Description 'Starts the WhatsApp-Claude connector services if they stopped.' -Force | Out-Null
    if (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) { Fail "could not register '$TaskName'" }
    Write-Output "Watchdog installed: checks every 5 minutes and at login (task '$TaskName')."
    exit 0
}

if ($Uninstall) {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    }
    Write-Output 'Watchdog removed.'
    exit 0
}

if ($Status) {
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $t) { Write-Output 'watchdog: NOT installed (windows\watchdog.ps1 -Install)'; exit 0 }
    $i = Get-ScheduledTaskInfo -TaskName $TaskName
    Write-Output "watchdog: installed ($($t.State)); last run $($i.LastRunTime), next $($i.NextRunTime)"
    if (Test-Path -LiteralPath $StopMarker) { Write-Output 'watchdog: paused (windows\stop.ps1 was run; windows\start.ps1 resumes)' }
    exit 0
}

# ---- one check ------------------------------------------------------------------
if (Test-Path -LiteralPath $StopMarker) { exit 0 }    # stopped on purpose
$down = @($Services | Where-Object { -not (Test-ServiceRunning $_) })
if ($down.Count -eq 0) { exit 0 }

Start-Sleep -Seconds ([int](Get-Setting 'WA_WATCHDOG_CONFIRM_SECONDS' '60'))
if (Test-Path -LiteralPath $StopMarker) { exit 0 }    # stop.ps1 ran meanwhile
foreach ($s in $Services) {
    if (Test-ServiceRunning $s) { continue }
    try {
        Start-WaService $s
        Write-WatchdogLog "started $s (its supervisor was gone)"
    } catch {
        Write-WatchdogLog "could not start ${s}: $($_.Exception.Message)"
    }
}
if (($Services -contains 'connector') -and (Test-ServiceRunning 'connector')) {
    if ((Invoke-Native $Py @($Verify, 'wait-healthy', '--timeout', [string](Get-RestartTimeout))) -eq 0) {
        Write-WatchdogLog 'connector healthy'
    } else {
        Write-WatchdogLog "connector started but not healthy yet; see $Logs\connector.log"
    }
}
