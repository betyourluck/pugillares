# spec 01 P0: 6 種類を release でビルドし、実行ファイルを C: (NVMe) の計測用フォルダへコピーする。
# 使い方: pwsh -File build-all.ps1 [-Variants blank,cm6] [-BinDir <dir>]
param(
  [string[]]$Variants = @('blank', 'vue', 'react', 'monaco', 'monaco-min', 'cm6'),
  [string]$BinDir = (Join-Path $env:LOCALAPPDATA 'pugillares-p0\bin')
)
$ErrorActionPreference = 'Stop'
# pwsh -File で渡すと 'a,b' が 1 つの文字列になるので分ける
$Variants = @($Variants | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force $BinDir | Out-Null
$exeName = if ($IsWindows -or $env:OS -eq 'Windows_NT') { 'p0-startup.exe' } else { 'p0-startup' }
foreach ($v in $Variants) {
  Write-Host "== $v"
  $env:P0_VARIANT = $v
  npx tauri build --no-bundle --config "conf/$v.json"
  if ($LASTEXITCODE -ne 0) { throw "ビルド失敗: $v" }
  $src = Join-Path $PSScriptRoot "src-tauri/target/release/$exeName"
  $ext = [IO.Path]::GetExtension($exeName)
  $dst = Join-Path $BinDir "p0-$v$ext"
  Copy-Item $src $dst -Force
  Write-Host ("   {0} ({1:N0} bytes)" -f $dst, (Get-Item $dst).Length)
}
