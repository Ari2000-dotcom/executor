# Run once in an Administrator PowerShell on the VPS. Starts Executor at boot, hidden, and restarts it if it stops.
$dir = $PSScriptRoot
if (-not (Test-Path "$dir\.env")) { Write-Host "Create .env first (run start.bat once)."; exit 1 }
$action  = New-ScheduledTaskAction -Execute "$dir\Executor.exe" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtStartup
$set     = New-ScheduledTaskSettingsSet -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
Register-ScheduledTask -TaskName "Executor" -Action $action -Trigger $trigger -Settings $set -User "SYSTEM" -RunLevel Highest -Force | Out-Null
Start-ScheduledTask -TaskName "Executor"
Write-Host "Executor will start with the VPS. Open http://127.0.0.1:8787 on the VPS, or use the SSH tunnel from your PC."
