# spec 01 P0: 起動時間とメモリを測る (Windows)。
#   t_window: 台本がプロセスを起動してから、そのプロセスの窓のハンドルが得られるまで
#   t_ready : 台本がプロセスを起動してから、画面が「入力できる」を知らせた時刻まで (自分のアプリだけ)
# 各種類 $Runs 回。1 回目は WebView2 のデータフォルダ (VS Code は使い捨てのユーザーデータ) を消した直後。
# 自分のアプリは知らせた後に自分で終わる。台本がプロセスを止めるのは時間切れのときだけで、
# そのときも Start-Process で得た Process オブジェクトだけを止める (PID の一覧で止めない — PID の使い回しで別のプロセスを止めうる)。
# 使い方: pwsh -File measure.ps1 [-Variants blank,cm6] [-Runs 11] [-Baselines]
param(
  [string[]]$Variants = @('blank', 'vue', 'react', 'monaco', 'monaco-min', 'cm6'),
  [int]$Runs = 11,
  [switch]$Baselines,
  [string]$BinDir = (Join-Path $env:LOCALAPPDATA 'pugillares-p0\bin'),
  [string]$OutDir = (Join-Path $PSScriptRoot ('results\' + (Get-Date -Format 'yyyyMMdd-HHmm')))
)
$ErrorActionPreference = 'Stop'
# pwsh -File で渡すと 'a,b' が 1 つの文字列になるので分ける
$Variants = @($Variants | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
New-Item -ItemType Directory -Force $OutDir | Out-Null
$jsonl = Join-Path $OutDir 'ready.jsonl'
$csv = Join-Path $OutDir 'runs.csv'
$rows = [System.Collections.Generic.List[object]]::new()
$timeoutMs = 30000

function Get-UnixMs { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }

# 窓のハンドルが出るまで回る。$Find はハンドルが出たら $true を返すスクリプト。終わるか時間切れで抜ける。
function Wait-Window([System.Diagnostics.Stopwatch]$sw, [scriptblock]$Find, [scriptblock]$Done) {
  $tWindow = $null
  while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
    if ($null -eq $tWindow -and (& $Find)) { $tWindow = $sw.Elapsed.TotalMilliseconds }
    if (& $Done) { break }
    [System.Threading.Thread]::Yield() | Out-Null
  }
  return $tWindow
}

function Stop-Ours([System.Diagnostics.Process]$p) {
  if ($p.HasExited) { return }
  $null = $p.CloseMainWindow()
  if (-not $p.WaitForExit(10000)) { $p.Kill() }   # その Process オブジェクトだけ (木ごとではない)
}

# --- 自分のアプリ ---
foreach ($v in $Variants) {
  $exe = Join-Path $BinDir "p0-$v.exe"
  if (-not (Test-Path $exe)) { Write-Warning "無い: $exe"; continue }
  $size = (Get-Item $exe).Length
  $dataDir = Join-Path $env:LOCALAPPDATA "jp.outcasts.pugillares.p0.$v"
  for ($i = 1; $i -le $Runs; $i++) {
    if ($i -eq 1 -and (Test-Path $dataDir)) { Remove-Item -Recurse -Force $dataDir }
    $runId = "$v-$i"
    $env:PUGI_P0_OUT = $jsonl; $env:PUGI_P0_RUN = $runId; $env:PUGI_P0_EXIT = '1'
    $t0 = Get-UnixMs
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath $exe -PassThru
    $tWindow = Wait-Window $sw { $p.Refresh(); $p.MainWindowHandle -ne 0 } { $p.HasExited }
    $timedOut = -not $p.HasExited
    Stop-Ours $p
    Remove-Item Env:PUGI_P0_OUT, Env:PUGI_P0_RUN, Env:PUGI_P0_EXIT
    $line = if (Test-Path $jsonl) { Get-Content $jsonl | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object run -eq $runId | Select-Object -Last 1 }
    $rows.Add([pscustomobject]@{
        app = $v; run = $i; cold = ($i -eq 1); timed_out = $timedOut
        t_window_ms = if ($null -ne $tWindow) { [math]::Round($tWindow, 1) } else { $null }
        t_main_ms = if ($line) { $line.main_unix_ms - $t0 } else { $null }
        t_ready_ms = if ($line) { $line.ready_unix_ms - $t0 } else { $null }
        mem_mb = if ($line) { [math]::Round($line.mem_tree_bytes / 1MB, 1) } else { $null }
        procs = if ($line) { $line.proc_count } else { $null }
        exe_bytes = $size
      })
    Write-Host ("{0,-11} #{1,-2} window={2,7} ready={3,7} mem={4,6}MB{5}" -f $v, $i, $rows[-1].t_window_ms, $rows[-1].t_ready_ms, $rows[-1].mem_mb, $(if ($timedOut) { ' 時間切れ' } else { '' }))
    Start-Sleep -Milliseconds 1500
  }
}

# --- 比較の基準 (t_window だけ) ---
if ($Baselines) {
  # VS Code: 使い捨てのユーザーデータと拡張機能のフォルダで、利用者の VS Code とは別のインスタンスとして起動する
  $code = Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\Code.exe'
  if (Test-Path $code) {
    $ud = Join-Path $env:LOCALAPPDATA 'pugillares-p0\vscode-user-data'
    $ext = Join-Path $env:LOCALAPPDATA 'pugillares-p0\vscode-extensions'
    $size = (Get-Item $code).Length
    for ($i = 1; $i -le $Runs; $i++) {
      if ($i -eq 1) { foreach ($d in $ud, $ext) { if (Test-Path $d) { Remove-Item -Recurse -Force $d } } }
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $p = Start-Process -FilePath $code -ArgumentList @('--user-data-dir', "`"$ud`"", '--extensions-dir', "`"$ext`"", '--disable-extensions', '--new-window', '--skip-release-notes', '--disable-workspace-trust') -PassThru
      $tWindow = Wait-Window $sw { $p.Refresh(); $p.MainWindowHandle -ne 0 } { $p.Refresh(); $p.MainWindowHandle -ne 0 }
      Start-Sleep -Milliseconds 1500   # 窓が出た直後に閉じると終わりの処理が詰まることがあるので、少し待ってから閉じる
      Stop-Ours $p
      $rows.Add([pscustomobject]@{ app = 'vscode'; run = $i; cold = ($i -eq 1); timed_out = ($null -eq $tWindow)
          t_window_ms = if ($null -ne $tWindow) { [math]::Round($tWindow, 1) } else { $null }
          t_main_ms = $null; t_ready_ms = $null; mem_mb = $null; procs = $null; exe_bytes = $size })
      Write-Host ("{0,-11} #{1,-2} window={2,7}" -f 'vscode', $i, $rows[-1].t_window_ms)
      Start-Sleep -Milliseconds 2000
    }
  } else { Write-Warning "VS Code が見つからない: $code" }

  # メモ帳: 起動した notepad.exe が別のプロセスへ引き継ぐことがある。測る前にメモ帳が 1 つも動いていないことを確かめ、
  # 動いていれば利用者のものなので触らずに飛ばす。動いていなければ、起動後に現れたメモ帳はすべて台本が起動したもの。
  $np = Join-Path $env:WINDIR 'System32\notepad.exe'
  for ($i = 1; $i -le $Runs; $i++) {
      # 毎回確かめる: 測っている間に利用者がメモ帳を開いたら、そこで打ち切る
      if (Get-Process -Name notepad -ErrorAction SilentlyContinue) {
        Write-Warning 'メモ帳が動いているので、ここで打ち切る (利用者の窓を閉じないため)'
        break
      }
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $p = Start-Process -FilePath $np -PassThru
      $found = $null
      $tWindow = Wait-Window $sw {
        $script:found = Get-Process -Name notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
        $null -ne $script:found
      } { $null -ne $script:found }
      $handoff = ($null -ne $script:found -and $script:found.Id -ne $p.Id)
      Start-Sleep -Milliseconds 1000
      foreach ($q in @(Get-Process -Name notepad -ErrorAction SilentlyContinue)) { Stop-Ours $q }
      $rows.Add([pscustomobject]@{ app = 'notepad'; run = $i; cold = ($i -eq 1); timed_out = ($null -eq $tWindow)
          t_window_ms = if ($null -ne $tWindow) { [math]::Round($tWindow, 1) } else { $null }
          t_main_ms = $null; t_ready_ms = $null; mem_mb = $null; procs = $(if ($handoff) { 'handoff' } else { $null }); exe_bytes = $null })
      Write-Host ("{0,-11} #{1,-2} window={2,7}{3}" -f 'notepad', $i, $rows[-1].t_window_ms, $(if ($handoff) { ' (別プロセスへ引き継いだ)' } else { '' }))
      Start-Sleep -Milliseconds 2000
  }
}

$rows | Export-Csv -Encoding utf8 $csv

# --- 要約: 1 回目 (冷) と 2 回目以降の中央値 (温) ---
function Get-Median([double[]]$xs) {
  if (-not $xs -or $xs.Count -eq 0) { return $null }
  $s = $xs | Sort-Object; $n = $s.Count
  if ($n % 2) { return $s[($n - 1) / 2] } else { return ($s[$n / 2 - 1] + $s[$n / 2]) / 2 }
}
$summary = foreach ($g in ($rows | Group-Object app)) {
  $cold = $g.Group | Where-Object cold | Select-Object -First 1
  $warm = $g.Group | Where-Object { -not $_.cold -and -not $_.timed_out }
  [pscustomobject]@{
    app = $g.Name
    cold_window = $cold.t_window_ms; cold_ready = $cold.t_ready_ms
    warm_window_med = Get-Median ($warm | Where-Object { $null -ne $_.t_window_ms } | ForEach-Object t_window_ms)
    warm_ready_med = Get-Median ($warm | Where-Object { $null -ne $_.t_ready_ms } | ForEach-Object t_ready_ms)
    warm_ready_min = ($warm | Where-Object { $null -ne $_.t_ready_ms } | Measure-Object t_ready_ms -Minimum).Minimum
    warm_ready_max = ($warm | Where-Object { $null -ne $_.t_ready_ms } | Measure-Object t_ready_ms -Maximum).Maximum
    mem_mb_med = Get-Median ($warm | Where-Object { $null -ne $_.mem_mb } | ForEach-Object mem_mb)
    exe_mb = if ($g.Group[0].exe_bytes) { [math]::Round($g.Group[0].exe_bytes / 1MB, 2) } else { $null }
    timed_out = ($g.Group | Where-Object timed_out).Count
  }
}
$summary | Export-Csv -Encoding utf8 (Join-Path $OutDir 'summary.csv')
$summary | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
Write-Host "結果: $OutDir"
