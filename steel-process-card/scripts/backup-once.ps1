param([switch]$Fresh)
$ErrorActionPreference = 'Stop'
$root = 'D:\steel-process-card-backups'
$mutex = New-Object System.Threading.Mutex($false, 'Local\SteelProcessCardBackupOnce')
$locked = $false
try {
  $locked = $mutex.WaitOne(0)
  if (-not $locked) { exit 0 }
  if ($Fresh) {
    & "$env:WINDIR\System32\OpenSSH\ssh.exe" -i "$env:USERPROFILE\.ssh\steel_process_card_backup" -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=20 xh@192.168.1.161 '/bin/bash /home/xh/apps/steel-process-card/deploy/backup-postgres.sh' >> "$root\logs\manual.log" 2>&1
    if ($LASTEXITCODE -ne 0) { throw 'Server backup failed.' }
  }
  & "$root\scripts\pull-backup.ps1"
  if (-not $?) { throw 'Backup sync failed.' }
} catch {
  Add-Content "$root\logs\manual.log" "$(Get-Date -Format s) ERROR: $_"
  exit 1
} finally {
  if ($locked) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
