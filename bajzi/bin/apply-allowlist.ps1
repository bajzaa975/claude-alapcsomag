# Append the manifest's permissions.allow entries that settings.json lacks. Owner-run: a session cannot
# edit its own permissions. Windows PowerShell 5.1 and 7. -DryRun prints only. BAJZI_HOME overrides the home dir.
# Exit 2 = settings.json is not valid JSON (nothing written).
param([switch]$DryRun, [Parameter(ValueFromRemainingArguments = $true)]$Rest)
if (@($Rest) -contains '--dry-run') { $DryRun = $true }
$ErrorActionPreference = 'Stop'
$manifest = Join-Path $PSScriptRoot '..\skills\setup\manifest.json'
$home_ = if ($env:BAJZI_HOME) { $env:BAJZI_HOME } else { $env:USERPROFILE }
$settings = Join-Path $home_ '.claude\settings.json'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$want = @(([System.IO.File]::ReadAllText($manifest, $utf8) | ConvertFrom-Json).settings_merge.permissions.allow)
$exists = Test-Path -LiteralPath $settings
if ($exists) {
  try { $data = [System.IO.File]::ReadAllText($settings, $utf8) | ConvertFrom-Json } catch { $data = $null }
  if ($null -eq $data -or $data -isnot [System.Management.Automation.PSCustomObject]) {
    [Console]::Error.WriteLine("settings.json is not valid JSON, nothing written: $settings"); exit 2
  }
} else { $data = [pscustomobject]@{} }
if ($null -eq $data.PSObject.Properties['permissions']) { $data | Add-Member -NotePropertyName permissions -NotePropertyValue ([pscustomobject]@{}) }
if ($data.permissions -isnot [System.Management.Automation.PSCustomObject]) {
  [Console]::Error.WriteLine('settings.json permissions is not an object, nothing written'); exit 2
}
if ($null -eq $data.permissions.PSObject.Properties['allow']) { $data.permissions | Add-Member -NotePropertyName allow -NotePropertyValue @() }
$have = @($data.permissions.allow)
$added = @($want | Where-Object { $have -cnotcontains $_ })
foreach ($a in $added) { Write-Output $a }
if ($added.Count -gt 0 -and -not $DryRun) {
  New-Item -ItemType Directory -Force -Path (Split-Path $settings) | Out-Null
  if ($exists) { Copy-Item -LiteralPath $settings -Destination ($settings + '.bak-' + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
  $data.permissions.allow = @($have + $added)
  $json = ConvertTo-Json -InputObject $data -Depth 100
  $tmp = $settings + '.tmp-' + $PID
  [System.IO.File]::WriteAllText($tmp, $json + "`n", $utf8)
  $null = [System.IO.File]::ReadAllText($tmp, $utf8) | ConvertFrom-Json
  Move-Item -LiteralPath $tmp -Destination $settings -Force
}
Write-Output ("added: " + $added.Count)
