# spec 01 P1: 製品の起動時間を P0 と同じ物差しで測る (D9)。
#   t_window: 台本がプロセスを起動してから、そのプロセスの `Tauri Window` クラスの窓が見えるようになるまで。
#             Process.MainWindowHandle は使わない — Tauri は起動直後に見える扱いの内部の窓 (`Tao Thread Event Target`) を作り、
#             MainWindowHandle はそれを拾う (failures #2)。
#   t_ready : 台本がプロセスを起動してから、画面が「入力できる」を知らせた時刻まで (BenchHook)
# 1 回目はデータフォルダ (メモと WebView2) を消した直後。止めるのは Start-Process で得た Process オブジェクトだけ。
# メモリは測らない (製品は知らせた直後に終わるため。P0 の計測は bench/p0-startup)。
# 使い方: pwsh -File measure.ps1 [-Variants visible,hidden] [-Runs 11]
param(
  [string[]]$Variants = @('visible', 'hidden'),
  [int]$Runs = 11,
  [string]$BinDir = (Join-Path $env:LOCALAPPDATA 'pugillares-p0\bin'),
  [string]$OutDir = (Join-Path $PSScriptRoot ('results\' + (Get-Date -Format 'yyyyMMdd-HHmm')))
)
$ErrorActionPreference = 'Stop'
$Variants = @($Variants | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
New-Item -ItemType Directory -Force $OutDir | Out-Null
$jsonl = Join-Path $OutDir 'ready.jsonl'
$rows = [System.Collections.Generic.List[object]]::new()
$timeoutMs = 30000

function Get-UnixMs { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class PugiWin {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  // そのプロセスに、見えている指定クラスの窓があるか
  public static bool HasVisible(uint pid, string cls) {
    bool found = false;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h)) { var c = new StringBuilder(256); GetClassName(h, c, 256); if (c.ToString() == cls) { found = true; return false; } }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
function Stop-Ours([System.Diagnostics.Process]$p) {
  if ($p.HasExited) { return }
  $null = $p.CloseMainWindow()
  if (-not $p.WaitForExit(10000)) { $p.Kill() }
}
function Get-Median([double[]]$xs) {
  if (-not $xs -or $xs.Count -eq 0) { return $null }
  $s = $xs | Sort-Object; $n = $s.Count
  if ($n % 2) { return $s[($n - 1) / 2] } else { return ($s[$n / 2 - 1] + $s[$n / 2]) / 2 }
}

foreach ($v in $Variants) {
  $exe = Join-Path $BinDir "app-$v.exe"
  if (-not (Test-Path $exe)) { Write-Warning "無い: $exe (先に build.ps1)"; continue }
  $size = (Get-Item $exe).Length
  $id = "jp.outcasts.pugillares.bench.$v"
  $dataDirs = @((Join-Path $env:APPDATA $id), (Join-Path $env:LOCALAPPDATA $id))
  for ($i = 1; $i -le $Runs; $i++) {
    if ($i -eq 1) { foreach ($d in $dataDirs) { if (Test-Path $d) { Remove-Item -Recurse -Force $d } } }
    $runId = "$v-$i"
    $env:PUGI_BENCH_OUT = $jsonl; $env:PUGI_BENCH_RUN = $runId; $env:PUGI_BENCH_EXIT = '1'
    $t0 = Get-UnixMs
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath $exe -PassThru
    $tWindow = $null
    while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
      if ($null -eq $tWindow -and [PugiWin]::HasVisible([uint32]$p.Id, 'Tauri Window')) { $tWindow = $sw.Elapsed.TotalMilliseconds }
      if ($p.HasExited) { break }
      [System.Threading.Thread]::Yield() | Out-Null
    }
    $timedOut = -not $p.HasExited
    Stop-Ours $p
    Remove-Item Env:PUGI_BENCH_OUT, Env:PUGI_BENCH_RUN, Env:PUGI_BENCH_EXIT
    $line = if (Test-Path $jsonl) { Get-Content $jsonl | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object run -eq $runId | Select-Object -Last 1 }
    $rows.Add([pscustomobject]@{
        app = "app-$v"; run = $i; cold = ($i -eq 1); timed_out = $timedOut
        t_window_ms = if ($null -ne $tWindow) { [math]::Round($tWindow, 1) } else { $null }
        t_main_ms = if ($line) { $line.main_unix_ms - $t0 } else { $null }
        t_ready_ms = if ($line) { $line.ready_unix_ms - $t0 } else { $null }
        exe_bytes = $size
      })
    Write-Host ("{0,-12} #{1,-2} window={2,7} ready={3,7}{4}" -f "app-$v", $i, $rows[-1].t_window_ms, $rows[-1].t_ready_ms, $(if ($timedOut) { ' 時間切れ' } else { '' }))
    Start-Sleep -Milliseconds 1500
  }
}

$rows | Export-Csv -Encoding utf8 (Join-Path $OutDir 'runs.csv')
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
    exe_mb = [math]::Round($g.Group[0].exe_bytes / 1MB, 2)
    timed_out = ($g.Group | Where-Object timed_out).Count
  }
}
$summary | Export-Csv -Encoding utf8 (Join-Path $OutDir 'summary.csv')
$summary | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
Write-Host "結果: $OutDir"
