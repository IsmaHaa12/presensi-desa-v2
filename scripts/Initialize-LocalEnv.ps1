$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$path = Join-Path $root '.env'
if (Test-Path $path) { throw '.env already exists; refusing to overwrite.' }
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
$password = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
[System.IO.File]::WriteAllText($path, "POSTGRES_PASSWORD=$password`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Host 'Local .env created. Keep it private.'
