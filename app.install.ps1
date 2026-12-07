# Compila o Tanque do Claude (win-unpacked) e instala/atualiza localmente sem instalador .exe
$ErrorActionPreference = 'Stop'
$raiz = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $raiz

Write-Host '1/4 Compilando Tanque do Claude...' -ForegroundColor Cyan
npx.cmd electron-builder --win dir
if ($LASTEXITCODE -ne 0) { throw "Falha no build (exit $LASTEXITCODE)" }

Write-Host '2/4 Fechando instancias abertas...' -ForegroundColor Cyan
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq 'Tanque do Claude' } | ForEach-Object {
    Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 2

Write-Host '3/4 Instalando em AppData\Local\Programs\TanqueDoClaude...' -ForegroundColor Cyan
$src = Join-Path $raiz 'dist\win-unpacked'
$dst = Join-Path $env:LOCALAPPDATA 'Programs\TanqueDoClaude'
New-Item -ItemType Directory -Force -Path $dst | Out-Null
Copy-Item -Path (Join-Path $src '*') -Destination $dst -Recurse -Force

# Atalho no Menu Iniciar
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Tanque do Claude.lnk'
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($startMenu)
$lnk.TargetPath = Join-Path $dst 'Tanque do Claude.exe'
$lnk.WorkingDirectory = $dst
$lnk.IconLocation = Join-Path $dst 'Tanque do Claude.exe'
$lnk.Save()

Write-Host '4/4 Atualizando hooks (Claude + Copilot) e abrindo o app...' -ForegroundColor Cyan
node monitor-app\instalar.js --copiar | Out-Null
Start-Process -FilePath (Join-Path $dst 'Tanque do Claude.exe')
Write-Host 'Pronto! Tanque do Claude atualizado e aberto.' -ForegroundColor Green
