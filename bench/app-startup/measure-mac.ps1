# spec 01 D5: 製品の起動時間を Mac (GitHub Actions の macOS ランナー) で測る。値は参考 (Windows の実機の値と並べて比べない)。
#   t_ready: 台本がプロセスを起動してから、画面が「入力できる」を知らせた時刻まで (BenchHook。measure.ps1 と同じ物差し)
#   t_window は測らない: measure.ps1 は Windows の窓のクラス (`Tauri Window`) で見ているので、Mac には同じ物差しが無い
# 測るのは「すぐ出す」形 (conf/visible.json) だけ。conf/hidden.json は windows の配列を丸ごと置き換えるので、Mac の設定
# (tauri.macos.conf.json の titleBarStyle など) まで消えて製品と違う窓になる (failures #14)。
# -Blank を渡すと P0 の `blank` (bench/p0-startup、何も載せない Tauri) も同じ回の中で交互に測る。ランナーは run ごとに
# 速さが約 1.2 秒ずれる (2026-12-13) ので、製品の値は同じ機械の blank との差で読む (spec 01 D9「別の機械に移ったら blank を測り直す」)。
# 交互の順は回ごとに入れ替える (先に起動した方だけが温まり方で得をしないように)。
# 1 回目は両方のデータフォルダ (メモと WebKit) を消した直後。止めるのは Start-Process で得た Process オブジェクトだけ。
# 使い方: pwsh -File measure-mac.ps1 -Exe <計測用の identifier で作った pugillares> [-Blank <p0-blank>] [-Runs 11] [-OutDir <dir>]
param(
  [Parameter(Mandatory)][string]$Exe,
  [string]$Blank,
  [int]$Runs = 11,
  [string]$OutDir = (Join-Path $PSScriptRoot ('results/' + (Get-Date -Format 'yyyyMMdd-HHmm') + '-mac'))
)
$ErrorActionPreference = 'Stop'
if (-not $IsMacOS) { throw 'Mac で流す台本です (Windows は measure.ps1)' }
New-Item -ItemType Directory -Force $OutDir | Out-Null
$jsonl = Join-Path $OutDir 'ready.jsonl'
$rows = [System.Collections.Generic.List[object]]::new()
$timeoutMs = 30000
$lib = Join-Path $HOME 'Library'

# 測る相手。知らせの環境変数は製品 (BenchHook) と P0 (p0_ready) で名前が違う。
# bundle にしない実行ファイルなので、WebKit が identifier ではなく実行ファイルの名前で置くこともある。データフォルダはどちらも消す
$apps = @([pscustomobject]@{ name = 'app-visible'; exe = $Exe; env = 'PUGI_BENCH'; ids = @('jp.outcasts.pugillares.bench.visible', (Split-Path $Exe -Leaf)) })
if ($Blank) { $apps += [pscustomobject]@{ name = 'p0-blank'; exe = $Blank; env = 'PUGI_P0'; ids = @('jp.outcasts.pugillares.p0.blank', (Split-Path $Blank -Leaf)) } }
foreach ($a in $apps) { if (-not (Test-Path $a.exe)) { throw "無い: $($a.exe)" } }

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

function Measure-Once($a, [int]$i) {
  if ($i -eq 1) {
    foreach ($n in $a.ids) {
      foreach ($d in @("Application Support/$n", "Caches/$n", "WebKit/$n")) {
        $path = Join-Path $lib $d
        if (Test-Path $path) { Remove-Item -Recurse -Force $path }
      }
    }
  }
  $runId = "$($a.name)-$i"
  $vars = @("$($a.env)_OUT", "$($a.env)_RUN", "$($a.env)_EXIT")
  Set-Item "Env:$($vars[0])" $jsonl; Set-Item "Env:$($vars[1])" $runId; Set-Item "Env:$($vars[2])" '1'
  $t0 = Get-UnixMs
  $p = Start-Process -FilePath $a.exe -PassThru
  $timedOut = -not $p.WaitForExit($timeoutMs)
  if ($timedOut) { $p.Kill() }
  foreach ($v in $vars) { Remove-Item "Env:$v" }
  $line = if (Test-Path $jsonl) { Get-Content $jsonl | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object run -eq $runId | Select-Object -Last 1 }
  $rows.Add([pscustomobject]@{
      app = $a.name; run = $i; cold = ($i -eq 1); timed_out = $timedOut
      t_window_ms = $null
      t_main_ms = if ($line) { $line.main_unix_ms - $t0 } else { $null }
      t_ready_ms = if ($line) { $line.ready_unix_ms - $t0 } else { $null }
      exe_bytes = (Get-Item $a.exe).Length
    })
  Write-Host ("{0,-12} #{1,-2} ready={2,7}{3}" -f $a.name, $i, $rows[-1].t_ready_ms, $(if ($timedOut) { ' 時間切れ' } else { '' }))
  Start-Sleep -Milliseconds 1500
}

for ($i = 1; $i -le $Runs; $i++) {
  $order = if ($i % 2) { $apps } else { @($apps)[($apps.Count - 1)..0] }
  foreach ($a in $order) { Measure-Once $a $i }
}

$rows | Export-Csv -Encoding utf8 (Join-Path $OutDir 'runs.csv')
$summary = foreach ($g in ($rows | Group-Object app)) {
  $cold = $g.Group | Where-Object cold | Select-Object -First 1
  $warm = @($g.Group | Where-Object { -not $_.cold -and -not $_.timed_out -and $null -ne $_.t_ready_ms })
  [pscustomobject]@{
    app = $g.Name
    cold_ready = $cold.t_ready_ms
    warm_ready_med = Get-Median ($warm | ForEach-Object t_ready_ms)
    warm_ready_min = ($warm | Measure-Object t_ready_ms -Minimum).Minimum
    warm_ready_max = ($warm | Measure-Object t_ready_ms -Maximum).Maximum
    warm_n = $warm.Count
    exe_mb = [math]::Round($g.Group[0].exe_bytes / 1MB, 2)
    timed_out = @($g.Group | Where-Object timed_out).Count
  }
}
$summary | Export-Csv -Encoding utf8 (Join-Path $OutDir 'summary.csv')
$summary | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
# 同じ回の中の差 (製品 − blank)。回ごとに並べて中央値を取る — 機械の揺れは両方に乗るので、差の方が run をまたいで読める
if ($Blank) {
  $diffs = foreach ($i in 2..$Runs) {
    $x = $rows | Where-Object { $_.app -eq 'app-visible' -and $_.run -eq $i -and -not $_.timed_out } | Select-Object -First 1
    $y = $rows | Where-Object { $_.app -eq 'p0-blank' -and $_.run -eq $i -and -not $_.timed_out } | Select-Object -First 1
    if ($x.t_ready_ms -and $y.t_ready_ms) { [double]($x.t_ready_ms - $y.t_ready_ms) }
  }
  $d = [pscustomobject]@{ pairs = @($diffs).Count; diff_med = Get-Median $diffs; diff_min = ($diffs | Measure-Object -Minimum).Minimum; diff_max = ($diffs | Measure-Object -Maximum).Maximum }
  $d | Export-Csv -Encoding utf8 (Join-Path $OutDir 'diff.csv')
  Write-Host "製品 − blank (温の回ごとの差): 中央値 $($d.diff_med) ms ($($d.diff_min)〜$($d.diff_max), $($d.pairs) 組)"
}
Write-Host "結果: $OutDir"
# 知らせが 1 回も来なかった相手があれば失敗にする (ワークフローで気づけるように)
foreach ($s in $summary) { if ($s.warm_n -eq 0) { throw "$($s.app): 入力できるの知らせが 1 回も来なかった" } }
