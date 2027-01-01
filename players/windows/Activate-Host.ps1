param([ValidatePattern('^[a-f0-9]{24}$')][string]$Room)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Origin.ps1')
$address=(Get-BorrowedStarsOrigin)+'/'
$secret=Read-Host 'Paste the owner grant for this deployment (input hidden)' -AsSecureString
$grant=[Net.NetworkCredential]::new('',$secret).Password
if($grant -notmatch '^[a-f0-9]{64}$'){throw 'Invalid Borrowed Stars setup invitation.'}
if($Room){$address+='?room='+$Room}
Start-Process -FilePath ($address+'#referee='+$grant)
