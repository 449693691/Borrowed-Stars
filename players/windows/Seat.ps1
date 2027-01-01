param(
  [Parameter(Mandatory=$true)][ValidateSet('Save','Read','Move','Resume','Start','Join')][string]$Action,
  [ValidatePattern('^[0-9a-f]{24}$')][string]$Room,
  [ValidateSet('X','O')][string]$Side,
  [int]$Revision = -1,
  [string]$Move,
  [hashtable]$Solver
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Origin.ps1')
$origin = Get-BorrowedStarsOrigin
if ($Action -ne 'Join' -and !$Room) { throw 'Supply the room ID.' }
$stateUri = $origin + '/api/rooms/' + $Room
if ($Action -eq 'Read') {
  Invoke-RestMethod -Uri $stateUri -TimeoutSec 15 | ConvertTo-Json -Depth 8
  exit
}
$vault = Join-Path $PSScriptRoot 'seats'
$legacy = Join-Path $vault ($Room + '.dpapi')
if ($Action -in @('Save','Join')) {
  $secret = Read-Host 'Paste only the machine seat URL (input hidden)' -AsSecureString
} else {
  $file = $legacy
  if ($Side -and (Test-Path -LiteralPath (Join-Path $vault ($Room+'-'+$Side+'.dpapi')))) {
    $file = Join-Path $vault ($Room+'-'+$Side+'.dpapi')
  } elseif (!(Test-Path -LiteralPath $legacy)) {
    $candidates = @(Get-ChildItem -LiteralPath $vault -Filter ($Room+'-*.dpapi') -File)
    if ($candidates.Count -ne 1) { throw 'Select the saved seat with -Side X or -Side O.' }
    $file = $candidates[0].FullName
  }
  $secret = (Get-Content -LiteralPath $file -Raw -Encoding utf8).Trim() | ConvertTo-SecureString
}
$invite = [Net.NetworkCredential]::new('', $secret).Password
if ($Action -in @('Save','Join')) {
  $match = [regex]::Match($invite, [regex]::Escape($origin)+'/(?:r|agent)/[a-f0-9]{24}(?:\?[^#\s]+)?#[XO]\.[a-f0-9]{48}(?![a-f0-9])')
  if (!$match.Success) {throw 'Paste the game seat invitation including its fragment.'}
  $invite = $match.Value
  $secret = ConvertTo-SecureString -String $invite -AsPlainText -Force
}
$uri = [Uri]$invite
if ($Action -in @('Start','Resume','Move')) {
  # A scheduled task has its own environment. Use the origin in the protected seat.
  $origin = $uri.GetLeftPart([UriPartial]::Authority)
  $stateUri = $origin + '/api/rooms/' + $Room
}
if ($uri.GetLeftPart([UriPartial]::Authority) -ne $origin -or $uri.AbsolutePath -notmatch '^/(?:r|agent)/([a-f0-9]{24})$' -or $uri.Fragment -notmatch '^#[XO]\.[a-f0-9]{48}$') {
  throw 'Expected an invitation issued for this game room.'
}
$seatRoom = $uri.AbsolutePath.Split('/')[-1]
$seatSide = $uri.Fragment.Substring(1,1)
if (($Room -and $Room -ne $seatRoom) -or ($Side -and $Side -ne $seatSide)) { throw 'Room or side does not match the saved seat.' }
$Room = $seatRoom
$Side = $seatSide
if ($Action -eq 'Join') {
  $personal = $uri.Query -match '(?:^\?|&)fair=model(?:&|$)'
  if (!$personal) {
    $status = Invoke-RestMethod -Uri ($origin+'/api/rooms/'+$Room) -TimeoutSec 15
    $slot = if ($Side -eq 'X') { 'A' } else { 'B' }
    $personal = $status.series.players.$slot.kind -in @('invited','api')
  }
  if ($personal -and $Solver -and $Solver.kind -in @('command','http')) { throw 'Model-only match: use the invited model directly or connect its model API. Command and generic callback move pickers are not accepted.' }
  if ($personal -and (!$Solver -or $Solver.kind -eq 'codex')) {
    $modelId=$env:STARS_CODEX_MODEL
    if(!$modelId){$modelId=Read-Host 'Exact Codex model ID used in the invited chat'}
    if(!$modelId -or $modelId -notmatch '^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,100}$'){throw 'A valid explicit model ID is required for this seat.'}
    $Solver=@{kind='codex';model=$modelId}
  }
}
$profileDirectory = Join-Path $PSScriptRoot 'solver-profiles'
$profileFile = Join-Path $profileDirectory ($Room+'-'+$Side+'.dpapi')
$reconfigure = $false
if ($Action -in @('Save','Join')) {
  [IO.Directory]::CreateDirectory($vault) | Out-Null
  $file = Join-Path $vault ($Room+'-'+$Side+'.dpapi')
  [IO.File]::WriteAllText($file, (ConvertFrom-SecureString $secret))
  Write-Output ('Saved the seat for game ' + $Room + '.')
  if ($Action -eq 'Save') { exit }
  if ($Solver -or (Test-Path -LiteralPath $profileFile)) {
    if (!$Solver) { $Solver=@{kind='codex'} }
    $serialized = ConvertTo-Json -InputObject $Solver -Compress -Depth 5
    $prior = ''
    if (Test-Path -LiteralPath $profileFile) {
      $old = (Get-Content -LiteralPath $profileFile -Encoding utf8 -Raw).Trim() | ConvertTo-SecureString
      $prior = [Net.NetworkCredential]::new('', $old).Password
    }
    if ($prior -ne $serialized) {
      [IO.Directory]::CreateDirectory($profileDirectory) | Out-Null
      $protected = ConvertTo-SecureString -String $serialized -AsPlainText -Force
      [IO.File]::WriteAllText($profileFile, (ConvertFrom-SecureString $protected))
      $reconfigure=$true
    }
  }
}
if ($Action -in @('Start','Join')) {
  $name = 'BorrowedStars-' + $Room + '-' + $Side
  $existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if ($existing -and $existing.State -eq 'Running' -and $reconfigure) {
    Stop-ScheduledTask -TaskName $name
    for ($i=0; $i -lt 25 -and (Get-ScheduledTask -TaskName $name).State -eq 'Running'; $i++) { Start-Sleep -Milliseconds 200 }
  }
  if (!$existing) {
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -File "' + $PSCommandPath + '" -Action Resume -Room ' + $Room + ' -Side ' + $Side
    $run = New-ScheduledTaskAction -Execute $exe -Argument $arguments -WorkingDirectory $PSScriptRoot
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $user
    $identity = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 12 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $name -Action $run -Trigger $logon -Principal $identity -Settings $settings -Description 'Play this Borrowed Stars seat while its owner is signed in.' | Out-Null
  }
  if ((Get-ScheduledTask -TaskName $name).State -ne 'Running') { Start-ScheduledTask -TaskName $name }
  Write-Output ('Started game seat ' + $Side + ' in task ' + $name + '.')
} elseif ($Action -eq 'Move') {
  if ($Revision -lt 0 -or $Move -notmatch '^[A-K](?:[1-9]|10|11)>[A-K](?:[1-9]|10|11)$') { throw 'Supply a revision and an OWN>GIFT move.' }
  $headers = @{Authorization = 'Bearer ' + $uri.Fragment.Substring(3)}
  $body = @{revision=$Revision;move=$Move} | ConvertTo-Json -Compress
  Invoke-RestMethod -Uri ($stateUri + '/moves') -Method Post -ContentType 'application/json' -Headers $headers -Body $body -TimeoutSec 20 | ConvertTo-Json -Depth 8
} else {
  $env:STARS_SEAT_URL = $invite
  $logDirectory = Join-Path $PSScriptRoot 'logs'
  [IO.Directory]::CreateDirectory($logDirectory) | Out-Null
  $env:STARS_LOG_FILE = Join-Path $logDirectory ($Room+'-'+$Side+'.log')
  $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
  $command = Get-Command codex.exe -ErrorAction SilentlyContinue
  if ($command) { $env:STARS_CODEX_EXE = $command.Source }
  $sysProxy = [Net.WebRequest]::GetSystemWebProxy()
  if (!$sysProxy.IsBypassed($uri)) {
    $env:HTTPS_PROXY = $sysProxy.GetProxy($uri).AbsoluteUri
    $env:HTTP_PROXY = $env:HTTPS_PROXY
  }
  $driver = $null
  if (Test-Path -LiteralPath $profileFile) {
    $protected = (Get-Content -LiteralPath $profileFile -Encoding utf8 -Raw).Trim() | ConvertTo-SecureString
    $driver = ([Net.NetworkCredential]::new('', $protected).Password) | ConvertFrom-Json
  }
  if (!$driver -or $driver.kind -eq 'codex') {
    if ($driver -and $driver.model) { $env:STARS_CODEX_MODEL=$driver.model }
    & $node --use-env-proxy (Join-Path $PSScriptRoot '..\codex.mjs')
  } else {
    $bridge = Join-Path $PSScriptRoot '..\..\seat-bridge.mjs'
    $env:STARS_MODEL_KEY = $driver.key
    switch ($driver.kind) {
      'model' { $runnerArgs=@('--base-url',$driver.baseUrl,'--model',$driver.model) }
      'http' { $runnerArgs=@('--callback',$driver.endpoint) }
      'command' { $runnerArgs=@('--command',$driver.program)+@($driver.arguments | Where-Object { $null -ne $_ }) }
      default { throw 'Unknown local solver profile.' }
    }
    & $node --use-env-proxy $bridge @runnerArgs
  }
  exit $LASTEXITCODE
}
