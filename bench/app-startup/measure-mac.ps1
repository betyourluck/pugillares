# spec 01 D5: 製品の起動時間を Mac (GitHub Actions の macOS ランナー) で測る。値は参考 (Windows の実機の値と並べて比べない)。
#   t_ready: 台本がプロセスを起動してから、画面が「入力できる」を知らせた時刻まで (BenchHook。measure.ps1 と同じ物差し)
#   t_window は測らない: measure.ps1 は Windows の窓のクラス (`Tauri Window`) で見ているので、Mac には同じ物差しが無い
# 測るのは「すぐ出す」形 (conf/visible.json) だけ。conf/hidden.json は windows の配列を丸ごと置き換えるので、Mac の設定
# (tauri.macos.conf.json の titleBarStyle など) まで消えて製品と違う窓になる。
# 1 回目はデータフォルダ (メモと WebKit) を消した直後。止めるのは Start-Process で得た Process オブジェクトだけ。
# 使い方: pwsh -File measure-mac.ps1 -Exe <計測用の identifier で作った pugillares> [-Runs 11] [-OutDir <dir>]
param(
  [Parameter(Mandatory)][string]$Exe,
  [int]$Runs = 11,
  [string]$OutDir = (Join-Path $PSScriptRoot ('results/' + (Get-Date -Format 'yyyyMMdd-HHmm') + '-mac'))
)
$ErrorActionPreference = 'Stop'
if (-not $IsMacOS) { throw 'Mac で流す台本です (Windows は measure.ps1)' }
if (-not (Test-Path $Exe)) { throw "無い: $Exe" }
New-Item -ItemType Directory -Force $OutDir | Out-Null
$jsonl = Join-Path $OutDir 'ready.jsonl'
$rows = [System.Collections.Generic.List[object]]::new()
$timeoutMs = 30000
$id = 'dev.pugillares.bench.visible'
$lib = Join-Path $HOME 'Library'
# bundle にしない実行ファイルなので、WebKit が identifier ではなく実行ファイルの名前で置くこともある。どちらも消す
$dataDirs = foreach ($n in @($id, 'pugillares')) {
  Join-Path $lib "Application Support/$n"; Join-Path $lib "Caches/$n"; Join-Path $lib "WebKit/$n"
}

function Get-UnixMs { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
function Get-Median([double[]]$xs) {
  if (-not $xs -or $xs.Count -eq 0) { return $null }
  $s = $xs | Sort-Object; $n = $s.Count
  if ($n % 2) { return $s[($n - 1) / 2] } else { return ($s[$n / 2 - 1] + $s[$n / 2]) / 2 }
}

# 機械の記録 (ランナーは毎回違う機械に当たりうる)
@(
  "os: $(sw_vers -productName) $(sw_vers -productVersion) ($(sw_vers -buildVersion))"
  "cpu: $(sysctl -n machdep.cpu.brand_string)"
  "memory_gb: $([math]::Round([double](sysctl -n hw.memsize) / 1GB, 1))"
  "runner: $env:ImageOS $env:ImageVersion"
) | Set-Content -Encoding utf8 (Join-Path $OutDir 'machine.txt')

$size = (Get-Item $Exe).Length
for ($i = 1; $i -le $Runs; $i++) {
  if ($i -eq 1) { foreach ($d in $dataDirs) { if (Test-Path $d) { Remove-Item -Recurse -Force $d } } }
  $runId = "app-$i"
  $env:PUGI_BENCH_OUT = $jsonl; $env:PUGI_BENCH_RUN = $runId; $env:PUGI_BENCH_EXIT = '1'
  $t0 = Get-UnixMs
  $p = Start-Process -FilePath $Exe -PassThru
  $timedOut = -not $p.WaitForExit($timeoutMs)
  if ($timedOut) { $p.Kill() }
  Remove-Item Env:PUGI_BENCH_OUT, Env:PUGI_BENCH_RUN, Env:PUGI_BENCH_EXIT
  $line = if (Test-Path $jsonl) { Get-Content $jsonl | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object run -eq $runId | Select-Object -Last 1 }
  $rows.Add([pscustomobject]@{
      app = 'app-visible'; run = $i; cold = ($i -eq 1); timed_out = $timedOut
      t_window_ms = $null
      t_main_ms = if ($line) { $line.main_unix_ms - $t0 } else { $null }
      t_ready_ms = if ($line) { $line.ready_unix_ms - $t0 } else { $null }
      exe_bytes = $size
    })
  Write-Host ("app-visible  #{0,-2} ready={1,7}{2}" -f $i, $rows[-1].t_ready_ms, $(if ($timedOut) { ' 時間切れ' } else { '' }))
  Start-Sleep -Milliseconds 1500
}

$rows | Export-Csv -Encoding utf8 (Join-Path $OutDir 'runs.csv')
$cold = $rows | Where-Object cold | Select-Object -First 1
$warm = @($rows | Where-Object { -not $_.cold -and -not $_.timed_out -and $null -ne $_.t_ready_ms })
$summary = [pscustomobject]@{
  app = 'app-visible'
  cold_ready = $cold.t_ready_ms
  warm_ready_med = Get-Median ($warm | ForEach-Object t_ready_ms)
  warm_ready_min = ($warm | Measure-Object t_ready_ms -Minimum).Minimum
  warm_ready_max = ($warm | Measure-Object t_ready_ms -Maximum).Maximum
  exe_mb = [math]::Round($size / 1MB, 2)
  timed_out = @($rows | Where-Object timed_out).Count
}
$summary | Export-Csv -Encoding utf8 (Join-Path $OutDir 'summary.csv')
$summary | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
Write-Host "結果: $OutDir"
# 1 回も知らせが来なければ失敗にする (ワークフローで気づけるように)
if ($warm.Count -eq 0) { throw '入力できるの知らせが 1 回も来なかった' }
