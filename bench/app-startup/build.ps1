# spec 01 P1: 製品 (app/) を計測用の identifier でビルドし、C: (NVMe) にコピーする。
# identifier を変えるのは、計測が利用者の本物のメモ (jp.outcasts.pugillares) に触らないため。
# 使い方: pwsh -File build.ps1 [-Variants visible,hidden]
param(
  [string[]]$Variants = @('visible', 'hidden'),
  [string]$BinDir = (Join-Path $env:LOCALAPPDATA 'pugillares-p0\bin')
)
$ErrorActionPreference = 'Stop'
$Variants = @($Variants | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$app = Join-Path $PSScriptRoot '..\..\app' | Resolve-Path
New-Item -ItemType Directory -Force $BinDir | Out-Null
Push-Location $app
try {
  foreach ($v in $Variants) {
    $conf = Join-Path $PSScriptRoot "conf\$v.json"
    npx tauri build --no-bundle --config $conf
    if ($LASTEXITCODE -ne 0) { throw "ビルドに失敗: $v" }
    Copy-Item (Join-Path $app 'src-tauri\target\release\pugillares.exe') (Join-Path $BinDir "app-$v.exe") -Force
    Write-Host "app-$v.exe"
  }
} finally { Pop-Location }
