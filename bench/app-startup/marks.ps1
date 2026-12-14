# spec 01 D5 の内訳: ready.jsonl の起動の各段 (data_contract BenchHook.marks、P0 の nav_start・script) を、温まった起動の中央値で並べる。
# 時刻は main (Rust の main に入った時刻) からの経過で出す。プロセスを起こしてから main までは runs.csv の t_main_ms。
#   from_main: main からその段までの中央値 / step: 前の段からの差を回ごとに取った中央値 (段は data_contract の順。前後が入れ替わることもある)
# 1 回目 (run の名前が -1 で終わる) は冷えた起動なので外す。Mac でも Windows でも動く。
# 使い方: pwsh -File marks.ps1 -Dir <結果のフォルダ>  (summary は <Dir>/marks.csv にも書く)
param([Parameter(Mandatory)][string]$Dir)
$ErrorActionPreference = 'Stop'
$order = @('setup_start', 'window_built', 'setup_end', 'nav_start', 'script', 'main_eval', 'app_effect', 'host_created', 'list_notes_call', 'list_notes_in', 'list_notes_out', 'list_notes_idle', 'notes_listed', 'opened', 'window_ready_call', 'window_ready_in', 'window_ready_shown', 'window_ready_idle', 'window_ready', 'first_paint', 'first_contentful_paint', 'ready')

function Get-Median([double[]]$xs) {
  if (-not $xs -or $xs.Count -eq 0) { return $null }
  $s = $xs | Sort-Object; $n = $s.Count
  if ($n % 2) { return $s[($n - 1) / 2] } else { return ($s[$n / 2 - 1] + $s[$n / 2]) / 2 }
}

# 段の時刻を持つ行だけ (同じフォルダに、足す前の版の時刻の無い行が混ざることがある)
$lines = Get-Content (Join-Path $Dir 'ready.jsonl') | ForEach-Object { $_ | ConvertFrom-Json } |
  Where-Object { $_.run -and $_.run -notmatch '-1$' -and ($_.marks -or $_.nav_start_unix_ms) }
$runs = if (Test-Path (Join-Path $Dir 'runs.csv')) { @(Import-Csv (Join-Path $Dir 'runs.csv')) } else { @() }

# 1 行を「段 → main からの ms」に直す。製品は marks、P0 は nav_start_unix_ms・script_unix_ms
function ConvertTo-Offsets($l) {
  $h = [ordered]@{}
  if ($l.marks) { foreach ($p in $l.marks.PSObject.Properties) { $h[$p.Name] = [double]$p.Value - $l.main_unix_ms } }
  if ($l.nav_start_unix_ms) { $h['nav_start'] = [double]$l.nav_start_unix_ms - $l.main_unix_ms }
  if ($l.script_unix_ms) { $h['script'] = [double]$l.script_unix_ms - $l.main_unix_ms }
  $h['ready'] = [double]$l.ready_unix_ms - $l.main_unix_ms
  $h
}

# 版ごとに分ける。同じ variant ('app') の版が 2 つ混ざることがある (足す前と後を交互に測ったとき) ので、回の名前から番号を外したもので分ける
$out = foreach ($g in ($lines | Group-Object { $_.run -replace '-\d+$', '' })) {
  $name = $g.Name
  $offs = @($g.Group | ForEach-Object { ConvertTo-Offsets $_ })
  $stages = @($order | Where-Object { $s = $_; @($offs | Where-Object { $_.Contains($s) }).Count -gt 0 })
  # runs.csv の行と回の名前で突き合わせる。回の名前は台本で違う: Mac と P0 は「<app>-<回>」、Windows の製品は「<形>-<回>」で app は「app-<形>」
  $ids = @($g.Group | ForEach-Object { $_.run; "app-$($_.run)" })
  $tMain = Get-Median (@($runs | Where-Object { $ids -contains "$($_.app)-$($_.run)" -and $_.t_main_ms } | ForEach-Object { [double]$_.t_main_ms }))
  [pscustomobject]@{ app = $name; stage = 'main'; from_main = 0; step = $tMain; n = $offs.Count }
  $prev = $null
  foreach ($s in $stages) {
    $here = @($offs | Where-Object { $_.Contains($s) })
    $steps = if ($prev) { @($here | Where-Object { $_.Contains($prev) } | ForEach-Object { $_[$s] - $_[$prev] }) } else { @($here | ForEach-Object { $_[$s] }) }
    [pscustomobject]@{ app = $name; stage = $s; from_main = Get-Median ($here | ForEach-Object { $_[$s] }); step = Get-Median $steps; n = $here.Count }
    $prev = $s
  }
}
$out | Export-Csv -Encoding utf8 (Join-Path $Dir 'marks.csv')
$out | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
Write-Host 'main の行の step は、プロセスを起こしてから main までの中央値 (runs.csv の t_main_ms)'
