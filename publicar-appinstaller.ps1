# Compila Tanque do Claude NATIVO (WebView2 + Node.js, ~1 MB), empacota .appx assinado, gera .appinstaller e publica no Cloudflare R2 + GitHub Releases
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

$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "csc.exe nao encontrado em $csc" }

$makeappx = (Get-ChildItem "$env:LOCALAPPDATA\electron-builder\Cache" -Recurse -Filter 'makeappx.exe' -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\x64\\' } | Select-Object -First 1).FullName
$signtool = (Get-ChildItem "$env:LOCALAPPDATA\electron-builder\Cache" -Recurse -Filter 'signtool.exe' -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\x64\\' } | Select-Object -First 1).FullName
if (-not $makeappx -or -not $signtool) { throw "makeappx.exe ou signtool.exe nao encontrado no cache" }

$pkg = Get-Content (Join-Path $raiz 'package.json') -Raw | ConvertFrom-Json
$ver = $pkg.version
$ver4 = if ($ver -match '^\d+\.\d+\.\d+\.\d+$') { $ver } else { "$ver.0" }
$appxName = "TanqueDoClaude-$ver.appx"
$appxPath = Join-Path $raiz "dist\$appxName"
$installerPath = Join-Path $raiz 'dist\TanqueDoClaude.appinstaller'
$stage = Join-Path $raiz 'dist\appx-staging'
$libDir = Join-Path $raiz 'monitor-app\native\lib'

Write-Host "1/6 Preparando staging nativo ($ver)..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path (Join-Path $raiz 'dist') | Out-Null
if (Test-Path $stage) { Remove-Item -Path $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage, (Join-Path $stage 'monitor-app'), (Join-Path $stage 'Assets') | Out-Null

node monitor-app\gerar-icone.js | Out-Null

Write-Host '2/6 Compilando Tanque do Claude.exe (WebView2 nativo)...' -ForegroundColor Cyan
$exeOut = Join-Path $stage 'Tanque do Claude.exe'
$icoPath = Join-Path $raiz 'monitor-app\clawd.ico'
$srcCs = Join-Path $raiz 'monitor-app\native\TanqueHost.cs'
& $csc /nologo /target:winexe /platform:x64 /optimize+ `
  "/out:$exeOut" `
  "/win32icon:$icoPath" `
  "/r:System.dll" `
  "/r:System.Drawing.dll" `
  "/r:System.Windows.Forms.dll" `
  "/r:$(Join-Path $libDir 'Microsoft.Web.WebView2.Core.dll')" `
  "/r:$(Join-Path $libDir 'Microsoft.Web.WebView2.WinForms.dll')" `
  $srcCs
if ($LASTEXITCODE -ne 0) { throw "Falha ao compilar TanqueHost.cs" }

Copy-Item (Join-Path $libDir '*') $stage -Force
foreach ($f in @('context-monitor.html', 'context-alert.js', 'clawd.js', 'renovou.js', 'renovou.ps1', 'toast.ps1', 'package.json')) {
    Copy-Item (Join-Path $raiz $f) $stage -Force
}
foreach ($f in @('server.js', 'instalar.js', 'clawd.ico', 'clawd.png')) {
    Copy-Item (Join-Path $raiz "monitor-app\$f") (Join-Path $stage 'monitor-app') -Force
}
Copy-Item (Join-Path $raiz 'build\appx\*.png') (Join-Path $stage 'Assets') -Force

$manifest = @"
<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">
  <Identity Name="FokusStudios.TanqueDoClaude" Publisher="CN=FokusStudios" Version="$ver4" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>Tanque do Claude</DisplayName>
    <PublisherDisplayName>Fokus Studios</PublisherDisplayName>
    <Logo>Assets\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources>
    <Resource Language="pt-BR" />
  </Resources>
  <Applications>
    <Application Id="TanqueDoClaude" Executable="Tanque do Claude.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements
        DisplayName="Tanque do Claude"
        Description="Monitor leve de contexto e limites do Claude Code e GitHub Copilot"
        BackgroundColor="#262624"
        Square150x150Logo="Assets\Square150x150Logo.png"
        Square44x44Logo="Assets\Square44x44Logo.png">
        <uap:DefaultTile Wide310x150Logo="Assets\Wide310x150Logo.png" />
      </uap:VisualElements>
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
"@
[System.IO.File]::WriteAllText((Join-Path $stage 'AppxManifest.xml'), $manifest, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "3/6 Empacotando e assinando $appxName..." -ForegroundColor Cyan
if (Test-Path $appxPath) { Remove-Item $appxPath -Force }
& $makeappx pack /d $stage /p $appxPath /o | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Falha no makeappx" }

$pass = (Get-Content $pwdPath -Raw).Trim()
& $signtool sign /fd SHA256 /a /f $pfxPath /p $pass $appxPath | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Falha ao assinar $appxName" }

$szMb = [math]::Round((Get-Item $appxPath).Length / 1MB, 2)
Write-Host "Pacote gerado: $appxName ($szMb MB)" -ForegroundColor Green

Write-Host '4/6 Gerando TanqueDoClaude.appinstaller...' -ForegroundColor Cyan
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

Write-Host "5/6 Enviando para Cloudflare R2 ($bucket)..." -ForegroundColor Cyan
wrangler.cmd r2 object put "$bucket/$appxName" --file "$appxPath" --content-type "application/appx" --remote
if ($LASTEXITCODE -ne 0) { throw "Falha no upload do .appx" }
wrangler.cmd r2 object put "$bucket/TanqueDoClaude.appinstaller" --file "$installerPath" --content-type "application/appinstaller" --remote
if ($LASTEXITCODE -ne 0) { throw "Falha no upload do .appinstaller" }
wrangler.cmd r2 object put "$bucket/FokusStudios.cer" --file "$cerPath" --content-type "application/pkix-cert" --remote
if ($LASTEXITCODE -ne 0) { throw "Falha no upload do .cer" }

Write-Host '6/6 Criando/atualizando Release no GitHub (luizxvk/claude-tank)...' -ForegroundColor Cyan
$tag = "v$ver"
cmd /c "gh release view $tag --repo luizxvk/claude-tank >nul 2>&1"
if ($LASTEXITCODE -eq 0) {
    gh release upload $tag $installerPath $appxPath $cerPath --repo luizxvk/claude-tank --clobber
} else {
    gh release create $tag $installerPath $appxPath $cerPath --repo luizxvk/claude-tank --title "Tanque do Claude $ver" --generate-notes --latest
}
if ($LASTEXITCODE -ne 0) { throw "Falha ao publicar release $tag no GitHub" }

Write-Host "Publicado com sucesso! ($szMb MB)" -ForegroundColor Green
Write-Host "AppInstaller URL: $baseUrl/TanqueDoClaude.appinstaller" -ForegroundColor Yellow
Write-Host "GitHub Release: https://github.com/luizxvk/claude-tank/releases/tag/$tag" -ForegroundColor Yellow
