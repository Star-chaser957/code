$ErrorActionPreference = 'Stop'
try {
  $action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\wscript.exe" -Argument '"D:\steel-process-card-backups\scripts\backup-scheduled.vbs"'
  $triggers = @((New-ScheduledTaskTrigger -Daily -At '03:00'), (New-ScheduledTaskTrigger -AtLogOn))
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 15)
  $principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType S4U -RunLevel Limited
  Register-ScheduledTask -TaskName SteelProcessCardBackupDaily -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Force | Out-Null
  $startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\SteelProcessCardBackupSync.cmd'
  if (Test-Path -LiteralPath $startup) { Move-Item -LiteralPath $startup -Destination 'D:\steel-process-card-backups\scripts\old-startup.cmd.disabled' -Force }
  Start-ScheduledTask -TaskName SteelProcessCardBackupDaily
  'Installed successfully' | Out-File D:\steel-process-card-backups\logs\task-install.log
} catch {
  $_ | Out-File D:\steel-process-card-backups\logs\task-install.log
  exit 1
}
