function Get-BorrowedStarsOrigin {
  $address = if ($env:STARS_ORIGIN) { $env:STARS_ORIGIN } else { 'http://127.0.0.1:41367' }
  $uri = [Uri]$address
  if (!$uri.IsAbsoluteUri -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/' -or
      !($uri.Scheme -eq 'https' -or ($uri.Scheme -eq 'http' -and $uri.IsLoopback))) {
    throw 'STARS_ORIGIN must be a bare HTTPS origin or a local HTTP origin.'
  }
  return $uri.GetLeftPart([UriPartial]::Authority)
}
