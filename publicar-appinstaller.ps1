# Compila Tanque do Claude como .appx assinado, gera TanqueDoClaude.appinstaller e publica no Cloudflare R2
$ErrorActionPreference = 'Stop'
$raiz = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $raiz

$bucket = 'tanque-do-claude'
$baseUrl = 'https://pub-f5fa0369a2b14b9e8971093029150aed.r2.dev'
$certDir = 'C:\fokus\Desktop\fokusstudios\_security\tanque-cert'
$pfxPath = Join-Path $certDir 'FokusStudios.pfx'
$cerPath = Join-Path $certDir 'FokusStudios.cer'
$pwdPath = Join-Path $certDir 'cert-pass.txt'

if (-not (Test-Path $pfxPath)) { throw "Certificado nao encontrado em $pfxPath" }

$pkg = Get-Content (Join-Path $raiz 'package.json') -Raw | ConvertFrom-Json
$ver = $pkg.version
$ver4 = if ($ver -match '^\d+\.\d+\.\d+\.\d+$') { $ver } else { "$ver.0" }
$appxName = "TanqueDoClaude-$ver.appx"
$appxPath = Join-Path $raiz "dist\$appxName"
$installerPath = Join-Path $raiz 'dist\TanqueDoClaude.appinstaller'

Write-Host "1/4 Compilando e assinando $appxName..." -ForegroundColor Cyan
$env:CSC_LINK = $pfxPath
$env:CSC_KEY_PASSWORD = (Get-Content $pwdPath -Raw).Trim()
npx.cmd electron-builder --win appx
if ($LASTEXITCODE -ne 0) { throw "Falha no build appx (exit $LASTEXITCODE)" }
if (-not (Test-Path $appxPath)) { throw "Arquivo nao gerado: $appxPath" }

Write-Host '2/4 Gerando TanqueDoClaude.appinstaller...' -ForegroundColor Cyan
$xml = @"
<?xml version="1.0" encoding="utf-8"?>
<AppInstaller
  xmlns="http://schemas.microsoft.com/appx/appinstaller/2018"
  Version="$ver4"
  Uri="$baseUrl/TanqueDoClaude.appinstaller">
  <MainPackage
    Name="FokusStudios.TanqueDoClaude"
    Publisher="CN=FokusStudios"
    Version="$ver4"
    ProcessorArchitecture="x64"
    Uri="$baseUrl/$appxName" />
  <UpdateSettings>
    <OnLaunch HoursBetweenUpdateChecks="0" />
  </UpdateSettings>
</AppInstaller>
"@
[System.IO.File]::WriteAllText($installerPath, $xml, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "3/4 Enviando para Cloudflare R2 ($bucket)..." -ForegroundColor Cyan
wrangler.cmd r2 object put "$bucket/$appxName" --file "$appxPath" --content-type "application/appx" --remote
if ($LASTEXITCODE -ne 0) { throw "Falha no upload do .appx" }
wrangler.cmd r2 object put "$bucket/TanqueDoClaude.appinstaller" --file "$installerPath" --content-type "application/appinstaller" --remote
if ($LASTEXITCODE -ne 0) { throw "Falha no upload do .appinstaller" }
wrangler.cmd r2 object put "$bucket/FokusStudios.cer" --file "$cerPath" --content-type "application/pkix-cert" --remote
if ($LASTEXITCODE -ne 0) { throw "Falha no upload do .cer" }

Write-Host '4/5 Criando/atualizando Release no GitHub (luizxvk/claude-tank)...' -ForegroundColor Cyan
$tag = "v$ver"
cmd /c "gh release view $tag --repo luizxvk/claude-tank >nul 2>&1"
if ($LASTEXITCODE -eq 0) {
    gh release upload $tag $installerPath $appxPath $cerPath --repo luizxvk/claude-tank --clobber
} else {
    gh release create $tag $installerPath $appxPath $cerPath --repo luizxvk/claude-tank --title "Tanque do Claude $ver" --generate-notes --latest
}
if ($LASTEXITCODE -ne 0) { throw "Falha ao publicar release $tag no GitHub" }

Write-Host '5/5 Publicado no Cloudflare R2 e GitHub Releases com sucesso!' -ForegroundColor Green
Write-Host "AppInstaller URL: $baseUrl/TanqueDoClaude.appinstaller" -ForegroundColor Yellow
Write-Host "GitHub Release: https://github.com/luizxvk/claude-tank/releases/tag/$tag" -ForegroundColor Yellow
Write-Host "Certificado (.cer): $baseUrl/FokusStudios.cer" -ForegroundColor DarkGray
