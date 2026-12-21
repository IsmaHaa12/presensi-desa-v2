[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$LanIPv4,
    [Parameter(Mandatory)][switch]$ConfirmSynthetic
)

$ErrorActionPreference = 'Stop'
$parsed = $null
if (![Net.IPAddress]::TryParse($LanIPv4, [ref]$parsed) -or $parsed.ToString() -ne $LanIPv4 -or
    $LanIPv4 -notmatch '^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)' -or !$ConfirmSynthetic) {
    throw 'Use a private LAN IPv4 and explicitly confirm the database contains synthetic data only.'
}
if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 3000) {
    throw 'Stop the existing SIPDES API normally before starting the device-test API.'
}

$workspace = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $workspace 'apps\api\dist\main.js'
$protectedFile = Join-Path $env:LOCALAPPDATA 'SIPDES\local-auth\mfa-key.dpapi'
if (!(Test-Path -LiteralPath $entry -PathType Leaf) -or !(Test-Path -LiteralPath $protectedFile -PathType Leaf)) {
    throw 'The API build or the existing Windows-protected MFA key is missing.'
}

function Read-PrivateText([Security.SecureString]$value) {
    $buffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($value)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($buffer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($buffer) }
}

$databaseInput = Read-Host 'Enter the existing loopback synthetic runtime DATABASE_URL privately' -AsSecureString
$key = $null
$random = $null
$info = $null
$bytes = New-Object byte[] 32
try {
    $database = Read-PrivateText $databaseInput
    $url = $null
    if (![Uri]::TryCreate($database, [UriKind]::Absolute, [ref]$url) -or
        $url.Scheme -notin @('postgres', 'postgresql') -or $url.Host -ne '127.0.0.1' -or
        $url.Port -ne 55432 -or $url.AbsolutePath -ne '/sipdes' -or
        $url.Query -notin @('', '?schema=public') -or $url.Fragment) {
        throw 'The database URL must target the local synthetic SIPDES public schema.'
    }
    $key = ConvertTo-SecureString ([IO.File]::ReadAllText($protectedFile))
    $keyText = Read-PrivateText $key
    if ($keyText -cnotmatch '^[A-Za-z0-9_-]{43}$') { throw 'Invalid protected MFA key format.' }
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    $random.GetBytes($bytes)
    $csrf = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')

    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = (Get-Command node.exe -ErrorAction Stop).Source
    $info.Arguments = '"' + $entry + '"'
    $info.WorkingDirectory = $workspace
    $info.UseShellExecute = $false
    $info.EnvironmentVariables['NODE_ENV'] = 'production'
    $info.EnvironmentVariables['AUTH_ALLOW_INSECURE_LOCAL_HTTP'] = 'false'
    $info.EnvironmentVariables['AUTH_ORIGIN'] = "https://${LanIPv4}:8443"
    $info.EnvironmentVariables['DATABASE_URL'] = $database
    $info.EnvironmentVariables['AUTH_MFA_KEY'] = $keyText
    $info.EnvironmentVariables['AUTH_CSRF_SECRET'] = $csrf
    $child = [Diagnostics.Process]::Start($info)
    foreach ($name in @('DATABASE_URL', 'AUTH_MFA_KEY', 'AUTH_CSRF_SECRET')) { $info.EnvironmentVariables.Remove($name) }
    $database = $keyText = $csrf = $url = $null
    try { $child.WaitForExit(); exit $child.ExitCode }
    finally { $child.Dispose() }
} finally {
    if ($info) {
        foreach ($name in @('DATABASE_URL', 'AUTH_MFA_KEY', 'AUTH_CSRF_SECRET')) { $info.EnvironmentVariables.Remove($name) }
    }
    $database = $keyText = $csrf = $url = $null
    [Array]::Clear($bytes, 0, $bytes.Length)
    if ($random) { $random.Dispose() }
    if ($key) { $key.Dispose() }
    $databaseInput.Dispose()
}
