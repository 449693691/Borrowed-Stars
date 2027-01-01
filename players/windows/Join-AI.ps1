param([string]$Model, [string]$BaseUrl, [string]$CallbackUrl, [string]$Program, [string[]]$AgentArguments)
$ErrorActionPreference = 'Stop'
$interactive = !$Model -and !$CallbackUrl -and !$Program
if ($interactive) {
  $BaseUrl=Read-Host 'API base URL of the invited model (including /v1 if needed)'
  $Model=Read-Host 'Exact ID of the invited model that will choose each move'
}
if ($Model -and $BaseUrl -and !$CallbackUrl -and !$Program) {
  $driver=@{kind='model';model=$Model;baseUrl=$BaseUrl}
  $endpoint=$BaseUrl
} elseif ($CallbackUrl -and !$Model -and !$Program) {
  $driver=@{kind='http';endpoint=$CallbackUrl}
  $endpoint=$CallbackUrl
} elseif ($Program -and !$Model -and !$CallbackUrl) {
  $resolved=Get-Command $Program -CommandType Application -ErrorAction Stop | Select-Object -First 1
  $driver=@{kind='command';program=$resolved.Source;arguments=@($AgentArguments | Where-Object { $null -ne $_ })}
} else { throw 'Choose one model API, HTTP agent, or local program.' }
if ($endpoint) {
  $uri=[Uri]$endpoint
  if (!$uri.IsAbsoluteUri -or $uri.UserInfo -or $uri.Fragment -or $uri.Query -or
      !($uri.Scheme -eq 'https' -or ($uri.Scheme -eq 'http' -and $uri.IsLoopback))) {
    throw 'Use HTTPS or loopback HTTP without embedded credentials, query or fragment.'
  }
  $apiKey=$env:STARS_MODEL_KEY
  if ($interactive -and !$apiKey) {
    $secret=Read-Host 'Optional API key (hidden); press Enter for none' -AsSecureString
    $apiKey=[Net.NetworkCredential]::new('',$secret).Password
  }
  if ($apiKey) { $driver.key=$apiKey }
}
& (Join-Path $PSScriptRoot 'Seat.ps1') -Action Join -Solver $driver
