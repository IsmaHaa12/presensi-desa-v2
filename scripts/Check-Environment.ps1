# SIPDES V2 TypeScript preflight
$ErrorActionPreference = 'Continue'
Write-Host 'SIPDES V2 - TypeScript developer preflight (read-only)'
foreach ($name in @('node','npm.cmd','pnpm.cmd','corepack.cmd','git','docker','psql')) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) { Write-Host ("--- " + $name); & $cmd.Source --version }
  else { Write-Host ("NOT FOUND: " + $name) }
}
Write-Host 'Docker and psql are optional if a suitable PostgreSQL instance is available.'
Write-Host 'No packages installed or configuration changed.'
