# SIPDES V2 developer environment preflight
$ErrorActionPreference = 'Stop'
Write-Host 'SIPDES V2 - read-only developer preflight'
foreach ($name in @('php','composer','node','npm.cmd','git','mysql','mariadb')) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) {
    Write-Host ("--- " + $name)
    & $cmd.Source --version
  } else { Write-Host ("MISSING: " + $name) }
}
if (Get-Command php -ErrorAction SilentlyContinue) {
  php -r 'foreach (["ctype","curl","dom","fileinfo","filter","hash","mbstring","openssl","pcre","pdo","pdo_mysql","session","tokenizer","xml","zip","gd"] as $e) { echo $e, ": ", extension_loaded($e) ? "OK" : "MISSING", PHP_EOL; } echo "Argon2id: ", defined("PASSWORD_ARGON2ID") ? "OK" : "MISSING", PHP_EOL;'
}
Write-Host 'No packages installed and no configuration changed.'
