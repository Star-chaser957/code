Set shell = CreateObject("WScript.Shell")
result = shell.Run("powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File ""D:\steel-process-card-backups\scripts\backup-once.ps1"" -Fresh", 0, True)
WScript.Quit result
