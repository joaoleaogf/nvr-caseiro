<#
  Reinicia o NVR (tarefa CameraNVR). PRECISA de PowerShell como Administrador:
  a tarefa roda como SYSTEM e so o administrador pode parar/matar os processos dela.

      powershell -ExecutionPolicy Bypass -File C:\CameraGravacoes\web\restart-nvr.ps1

  Mata tambem os ffmpeg/go2rtc/cloudflared orfaos: um ffmpeg pendurado (conexao
  RTSP que morreu sem avisar) sobrevive ao fim da tarefa e seguraria a camera.
#>
$ErrorActionPreference = 'Continue'

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    ).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "Abra o PowerShell como Administrador e rode de novo." -ForegroundColor Yellow
    exit 1
}

Write-Host "Parando CameraNVR..." -ForegroundColor Cyan
Stop-ScheduledTask -TaskName CameraNVR -ErrorAction SilentlyContinue
Get-Process ffmpeg, go2rtc, cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2

Write-Host "Subindo CameraNVR..." -ForegroundColor Cyan
Start-ScheduledTask -TaskName CameraNVR
Start-Sleep -Seconds 6

Get-Process node, ffmpeg, go2rtc, cloudflared -ErrorAction SilentlyContinue |
    Select-Object Id, ProcessName, StartTime | Format-Table -AutoSize

$cfg  = Get-Content 'C:\CameraGravacoes\web\nvr.config.json' -Raw | ConvertFrom-Json
$base = if ($cfg.outBase) { $cfg.outBase } else { 'C:\CameraGravacoes' }
Write-Host "Ultimo arquivo gravado por camera:" -ForegroundColor Cyan
foreach ($c in $cfg.cameras) {
    $f = Get-ChildItem (Join-Path $base $c.id) -Filter *.mkv -ErrorAction SilentlyContinue |
         Sort-Object LastWriteTime -Descending | Select-Object -First 1
    "{0,-12} {1}" -f $c.id, $(if ($f) { "$($f.LastWriteTime)  $($f.Name)" } else { '(nada ainda)' })
}
