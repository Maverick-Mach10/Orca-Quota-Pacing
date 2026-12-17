param([switch]$Json)

$readingsPath = "$env:APPDATA\orca\orca-usage-readings.json"
if (-not (Test-Path -LiteralPath $readingsPath)) {
  Write-Warning "Orca usage readings file not found: $readingsPath"
  exit 1
}

$nowSec = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$u = Get-Content -LiteralPath $readingsPath -Raw -Encoding UTF8 | ConvertFrom-Json

$rows = foreach ($prop in $u.series.PSObject.Properties) {
  $pts = $prop.Value.points
  if (-not $pts -or $pts.Count -eq 0) { continue }
  $last      = $pts[-1]
  $used      = [int]$last[1]
  $rem       = [Math]::Max(0, 100 - $used)
  $winMin    = [int]$prop.Value.windowMinutes
  $winSec    = $winMin * 60
  $winLabel  = if ($winMin -ge 40000) { "30d" } elseif ($winMin -ge 10000) { "7d" } elseif ($winMin -ge 60) { "$([Math]::Round($winMin/60))h" } else { "${winMin}m" }
  $resetUnix = if ($last[2]) { [long]$last[2] } else { 0 }

  if ($resetUnix -gt $nowSec -and $winSec -gt 0) {
      $secLeft     = $resetUnix - $nowSec
      $timeLeftPct = [Math]::Min(100, [Math]::Round(($secLeft / $winSec) * 100, 0))
      $ts          = [TimeSpan]::FromSeconds($secLeft)
      $timeLeftStr = if ($ts.Days -gt 0) { "{0}d {1}h" -f $ts.Days, $ts.Hours } else { "{0}h {1}m" -f $ts.Hours, $ts.Minutes }
      $resetStr    = [DateTimeOffset]::FromUnixTimeSeconds($resetUnix).ToLocalTime().ToString('MM-dd h:mm tt')

      $delta = $rem - $timeLeftPct
      $pace  = if ($rem -le 5) { "WAIT RESET" }
               elseif ($delta -ge 10) { "SURPLUS (+$delta%)" }
               elseif ($delta -ge -10) { "ON PACE ($delta%)" }
               else { "THROTTLE ($delta%)" }
  } elseif ($resetUnix -gt 0 -and $resetUnix -le $nowSec) {
      $timeLeftPct = 100
      $timeLeftStr = "Resetting"
      $resetStr    = "Due now"
      $pace        = "SURPLUS"
  } else {
      $timeLeftPct = $null
      $timeLeftStr = "Idle"
      $resetStr    = "N/A"
      $pace        = if ($rem -le 5) { "WAIT RESET" } else { "READY" }
  }

  [pscustomobject]@{
      Provider     = ($prop.Name -replace '^local\|', '')
      Window       = $winLabel
      UsedPct      = "$used%"
      RemainingPct = "$rem%"
      TimeLeft     = $timeLeftStr
      TimeLeftPct  = if ($null -ne $timeLeftPct) { "$timeLeftPct%" } else { "N/A" }
      Pace         = $pace
      ResetLocal   = $resetStr
  }
}

if ($Json) {
  $rows | ConvertTo-Json -Depth 3
} else {
  $rows | Format-Table -AutoSize
}
