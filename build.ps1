# Builds the Studio GPT installer and portable exe into .\dist
#
#   .\build.ps1                                       plain build, no update address, unsigned
#   .\build.ps1 -UpdateUrl https://example.com/aperture/   installed copies look for updates in that web folder
#   .\build.ps1 -GithubRepo owner/repo                installed copies look at that repository's GitHub releases
#   .\build.ps1 -Sign ...                             code-sign the app, installer and portable exe (README: "Code signing")
#
# Signing choices (use one):
#   $env:CSC_LINK = 'C:\keys\cert.pfx'; $env:CSC_KEY_PASSWORD = '...'      a certificate file
#   -CertSubject 'Your Company Ltd'  or  -CertThumbprint 'AB12...'         a certificate in the Windows store (also hardware tokens)
#   -AzureEndpoint https://eus.codesigning.azure.net -AzureAccount name -AzureProfile name     Azure Trusted Signing
#       (needs AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET in the environment)
param(
  [string]$UpdateUrl = '', [string]$GithubRepo = '',
  [switch]$Sign, [string]$Publisher = '', [string]$CertSubject = '', [string]$CertThumbprint = '',
  [string]$AzureEndpoint = '', [string]$AzureAccount = '', [string]$AzureProfile = '',
  [string]$TimestampUrl = 'http://timestamp.digicert.com'
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host 'Install Node.js LTS from https://nodejs.org first.'; exit 1 }
if (-not (Get-ChildItem runtimes -Recurse -Filter llama-server.exe -ErrorAction SilentlyContinue)) {
  Write-Host 'Note: no llama-server.exe found in .\runtimes (gpu or cpu). The app will build; on first start Studio GPT offers to download an engine (Settings > Engine manager).' -ForegroundColor Yellow
}
$extra = @()
if ($UpdateUrl -and $GithubRepo) { Write-Host 'Use either -UpdateUrl or -GithubRepo, not both.'; exit 1 }
if ($UpdateUrl)  { $extra += '-c.publish.provider=generic'; $extra += "-c.publish.url=$UpdateUrl" }
if ($GithubRepo) { $o, $r = $GithubRepo.Split('/'); $extra += '-c.publish.provider=github'; $extra += "-c.publish.owner=$o"; $extra += "-c.publish.repo=$r" }
if (-not ($UpdateUrl -or $GithubRepo)) { Write-Host 'No update address given: this build will not check for updates (see README, "Updates").' -ForegroundColor Yellow }

if ($Sign) {
  $hasPfx = [bool]$env:CSC_LINK; $hasStore = [bool]($CertSubject -or $CertThumbprint); $hasAzure = [bool]($AzureEndpoint -and $AzureAccount -and $AzureProfile)
  if (-not ($hasPfx -or $hasStore -or $hasAzure)) { Write-Host 'Signing needs a certificate: set CSC_LINK + CSC_KEY_PASSWORD, or pass -CertSubject / -CertThumbprint, or the -Azure* options. See README, "Code signing".'; exit 1 }
  $extra += '-c.win.signAndEditExecutable=true'                 # turns on signing (and lets electron-builder set the icon itself)
  $extra += '-c.win.forceCodeSigning=true'                      # fail the build instead of producing an unsigned file
  $extra += "-c.win.signtoolOptions.rfc3161TimeStampServer=$TimestampUrl"
  $extra += '-c.win.signtoolOptions.signingHashAlgorithms=sha256'
  if ($Publisher)      { $extra += "-c.win.signtoolOptions.publisherName=$Publisher" }   # the updater checks that updates are signed by this name
  if ($CertSubject)    { $extra += "-c.win.signtoolOptions.certificateSubjectName=$CertSubject" }
  if ($CertThumbprint) { $extra += "-c.win.signtoolOptions.certificateSha1=$CertThumbprint" }
  if ($hasAzure)       { $extra += "-c.win.azureSignOptions.endpoint=$AzureEndpoint"; $extra += "-c.win.azureSignOptions.codeSigningAccountName=$AzureAccount"; $extra += "-c.win.azureSignOptions.certificateProfileName=$AzureProfile" }
  if (-not $Publisher) { Write-Host 'Tip: add -Publisher "Your certificate name" so installed copies only accept updates signed by you.' -ForegroundColor Yellow }
  Write-Host 'Signing is on. If the build stops while unpacking "winCodeSign" (symbolic link error), turn on Windows Developer Mode or run this once from an Administrator PowerShell.' -ForegroundColor Yellow
}

npm install
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx electron-builder --win nsis portable @extra
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`nDone. Files in $PSScriptRoot\dist :" -ForegroundColor Green
Get-ChildItem dist -File | Where-Object { $_.Extension -in '.exe', '.yml', '.blockmap' } | Select-Object Name, @{n='MB';e={[math]::Round($_.Length/1MB,1)}}
$bad = 0
Get-ChildItem dist -Filter *.exe | ForEach-Object {
  $s = Get-AuthenticodeSignature $_.FullName
  $ok = $s.Status -eq 'Valid'; if ($Sign -and -not $ok) { $bad++ }
  Write-Host ("{0,-40} signature: {1}{2}" -f $_.Name, $s.Status, $(if ($s.SignerCertificate) { '  (' + $s.SignerCertificate.Subject + ')' } else { '' })) -ForegroundColor $(if ($ok) { 'Green' } elseif ($Sign) { 'Red' } else { 'DarkGray' })
}
if ($bad) { Write-Host "$bad file(s) are not signed correctly." -ForegroundColor Red; exit 1 }
if ($UpdateUrl -or $GithubRepo) { Write-Host "`nTo publish an update: upload the installer (Studio GPT Setup x.y.z.exe), its .blockmap and latest.yml to your update location. Installed copies pick it up from there." -ForegroundColor Cyan }
