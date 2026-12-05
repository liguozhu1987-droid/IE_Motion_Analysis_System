#requires -Version 5.1
#requires -RunAsAdministrator

$ErrorActionPreference = 'Stop'
$apiDir = $PSScriptRoot
$templatePath = Join-Path $apiDir '.env.example'
$envPath = Join-Path $apiDir '.env'

if (-not (Test-Path -LiteralPath $templatePath -PathType Leaf)) {
  throw "Missing configuration template: $templatePath"
}
if (Test-Path -LiteralPath $envPath) {
  throw ".env already exists. Refusing to overwrite server configuration."
}

$volumeRoot = [System.IO.Path]::GetPathRoot($apiDir)
$drive = New-Object System.IO.DriveInfo -ArgumentList $volumeRoot
$freeGb = [math]::Floor($drive.AvailableFreeSpace / 1GB)
$derivedCapGb = [math]::Floor(($freeGb * 0.5) / 10) * 10
if ($derivedCapGb -lt 10) {
  throw "Only $freeGb GB is free on $volumeRoot. At least 20 GB is required to configure a safe derived-video budget."
}

function New-RandomHex {
  param([int]$ByteCount)
  $bytes = New-Object byte[] $ByteCount
  $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
  try {
    $rng.GetBytes($bytes)
    return [System.BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
  } finally {
    $rng.Dispose()
    [Array]::Clear($bytes, 0, $bytes.Length)
  }
}

function Set-EnvValue {
  param(
    [string]$Content,
    [string]$Name,
    [string]$Value
  )

  $pattern = "(?m)^$([regex]::Escape($Name))=.*$"
  if ([regex]::Matches($Content, $pattern).Count -ne 1) {
    throw "Expected exactly one $Name entry in .env.example."
  }
  $replacement = "$Name=$Value"
  return [regex]::Replace($Content, $pattern, $replacement, 1)
}

$securePassword = Read-Host 'Enter the CN_AME publicUser database password' -AsSecureString
if ($securePassword.Length -eq 0) {
  $securePassword.Dispose()
  throw 'Database password cannot be empty.'
}

$pointer = [IntPtr]::Zero
$temporaryPath = Join-Path $apiDir ('.env.tmp-' + [guid]::NewGuid().ToString('N'))
try {
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
  $plainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  $passwordBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($plainPassword))
  $accessSecret = New-RandomHex -ByteCount 32
  $refreshSecret = New-RandomHex -ByteCount 32
  $metricsToken = New-RandomHex -ByteCount 32
  $configuringUserSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $content = [System.IO.File]::ReadAllText($templatePath)

  $values = [ordered]@{
    NODE_ENV = 'production'
    HOST = '127.0.0.1'
    PORT = '3001'
    ORIGIN = 'https://iame.ap.inalfa.local:8092'
    DB_TYPE = 'mssql'
    DB_HOST = 'IRSCNYTFINEREPORT.ap.inalfa.local'
    DB_PORT = '1433'
    DB_NAME = 'CN_AME'
    DB_USER = 'publicUser'
    DB_PASS = ''
    DB_PASS_BASE64 = $passwordBase64
    DB_ENCRYPT = 'false'
    JWT_ACCESS_SECRET = $accessSecret
    JWT_REFRESH_SECRET = $refreshSecret
    METRICS_TOKEN = $metricsToken
    AUTH_OIDC_ENABLED = 'false'
    AUTH_LOCAL_LOGIN_ENABLED = 'true'
    AUTH_REGISTRATION_ENABLED = 'false'
    SEED = 'false'
    VIDEO_SOURCE_MAX_GB = '5'
    VIDEO_MIN_FREE_GB = '5'
    VIDEO_DERIVED_MAX_GB = [string]$derivedCapGb
  }
  foreach ($name in $values.Keys) {
    $content = Set-EnvValue -Content $content -Name $name -Value ([string]$values[$name])
  }

  [System.IO.File]::WriteAllText($temporaryPath, $content, [System.Text.UTF8Encoding]::new($false))
  & "$env:SystemRoot\System32\icacls.exe" $temporaryPath '/inheritance:r' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not restrict .env file permissions.' }
  & "$env:SystemRoot\System32\icacls.exe" $temporaryPath '/grant:r' '*S-1-5-18:(F)' '*S-1-5-32-544:(F)' "*$($configuringUserSid):(F)" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not grant .env access to SYSTEM, Administrators, and the configuring account.' }

  Move-Item -LiteralPath $temporaryPath -Destination $envPath
  Write-Host "Created protected configuration: $envPath"
  Write-Host "Disk free at setup: $freeGb GB; VIDEO_DERIVED_MAX_GB=$derivedCapGb"
  Write-Host 'OIDC is disabled. No database connection, migration, seed, or production write was performed.'
  Write-Host 'The DB password is stored as Base64 in .env (encoding is not encryption); its ACL restricts access.'
} finally {
  if ($pointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  }
  $securePassword.Dispose()
  if (Test-Path -LiteralPath $temporaryPath) {
    Remove-Item -LiteralPath $temporaryPath -Force
  }
  Remove-Variable plainPassword, passwordBase64, accessSecret, refreshSecret, metricsToken -ErrorAction SilentlyContinue
}
