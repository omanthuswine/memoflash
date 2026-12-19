# MemoFlash – cài / gỡ chương trình chặn app (server.js chạy file này với quyền admin, Windows hỏi 1 lần).
# Chép exe vào Program Files (chương trình thường không sửa được) và tạo tác vụ chạy quyền admin mỗi lần
# đăng nhập, nhờ vậy đóng được cả game chạy quyền admin (vd: Genshin Impact) mà không phải hỏi lại.
param(
  [Parameter(Mandatory = $true)][string]$BinDir,
  [Parameter(Mandatory = $true)][string]$TaskName,
  [string]$Src = '',
  [string]$ConfigDir = '',
  [string]$RunLevel = 'Highest',
  [string]$ErrFile = '',
  [switch]$NoTrigger,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$exe = Join-Path $BinDir 'MemoFlashAppBlock.exe'

try {
  # Dừng bản đang chạy từ đúng thư mục này (bản cũ, hoặc trước khi gỡ)
  Get-Process MemoFlashAppBlock -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | Stop-Process -Force
  Start-Sleep -Milliseconds 300

  if ($Remove) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $BinDir -Recurse -Force -ErrorAction SilentlyContinue
    exit 0
  }

  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  Copy-Item -LiteralPath $Src -Destination $exe -Force

  $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $action = New-ScheduledTaskAction -Execute $exe -Argument ('"' + $ConfigDir.TrimEnd('\') + '"')
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel $RunLevel
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  $task = @{ TaskName = $TaskName; Action = $action; Principal = $principal; Settings = $settings; Force = $true }
  if (-not $NoTrigger) { $task.Trigger = New-ScheduledTaskTrigger -AtLogOn -User $user }
  Register-ScheduledTask @task | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  exit 0
}
catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  if ($ErrFile) { Set-Content -LiteralPath $ErrFile -Value $_.Exception.Message -Encoding UTF8 }
  exit 1
}
