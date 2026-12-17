<#
  Registra o painel web do NVR como Tarefa Agendada (inicia com o Windows/login)
  e substitui as tarefas antigas baseadas em .cmd (CameraRecorder/CameraCleanup),
  que passam a ser feitas pelo proprio servidor Node.

  Modo usuario (padrao, NAO precisa admin) - roda enquanto voce estiver logado:
      powershell -ExecutionPolicy Bypass -File .\install-web.ps1

  Modo SYSTEM (PowerShell como Administrador) - roda 24/7, antes do login:
      powershell -ExecutionPolicy Bypass -File .\install-web.ps1 -System
#>
param([switch]$System)
$ErrorActionPreference = 'Stop'

$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { throw "node.exe nao encontrado no PATH. Instale o Node.js (https://nodejs.org)." }

$server = Join-Path $PSScriptRoot 'server.js'
if (-not (Test-Path $server)) { throw "server.js nao encontrado em $PSScriptRoot" }
# A tela e a pasta painel/, ao lado desta (como no repositorio): sem ela o
# gravador grava, mas nao ha o que abrir no navegador.
$painel = Join-Path (Split-Path $PSScriptRoot -Parent) 'painel\index.html'
if (-not (Test-Path $painel)) { throw "Pasta do painel nao encontrada ($painel). Copie a pasta painel\ para o lado da pasta web\." }

# Desativa as tarefas antigas (o Node passa a gravar e limpar).
foreach ($t in 'CameraRecorder', 'CameraCleanup') {
    $old = Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
    if ($old) { Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
                Unregister-ScheduledTask -TaskName $t -Confirm:$false }
}
Get-Process ffmpeg -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$server`"" -WorkingDirectory $PSScriptRoot
$set = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

if ($System) {
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $trigger   = New-ScheduledTaskTrigger -AtStartup
    Register-ScheduledTask -Force -TaskName 'CameraNVR' -Action $action -Trigger $trigger -Principal $principal -Settings $set | Out-Null
} else {
    $u       = "$env:USERDOMAIN\$env:USERNAME"
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $u
    Register-ScheduledTask -Force -TaskName 'CameraNVR' -Action $action -Trigger $trigger -User $u -Settings $set | Out-Null
}

Start-ScheduledTask -TaskName 'CameraNVR'
Start-Sleep -Seconds 2
$cfg = Get-Content (Join-Path $PSScriptRoot 'nvr.config.json') -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
$port = if ($cfg.port) { $cfg.port } else { 8080 }
Write-Host "OK: tarefa 'CameraNVR' instalada e iniciada." -ForegroundColor Green
Write-Host "Abra o painel em: http://localhost:$port" -ForegroundColor Cyan
