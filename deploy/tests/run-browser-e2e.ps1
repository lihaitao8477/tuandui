$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$node = if ($env:TEST_NODE_EXE) { $env:TEST_NODE_EXE } else { 'node' }
$temp = Join-Path $env:TEMP ('haotian-browser-e2e-' + [guid]::NewGuid().ToString('N'))
$server = $null

function Wait-Health {
  for ($i = 0; $i -lt 150; $i++) {
    & curl.exe -fsS --max-time 2 'http://127.0.0.1:8080/api/health' *> $null
    if ($LASTEXITCODE -eq 0) { return }
    Start-Sleep -Milliseconds 200
  }
  throw 'E2E server startup timed out'
}

try {
  New-Item -ItemType Directory -Path $temp | Out-Null
  Copy-Item -LiteralPath (Join-Path $root 'deploy\data\medical.sqlite') -Destination (Join-Path $temp 'medical.sqlite')

  $env:NODE_ENV = 'development'
  $env:PORT = '8080'
  $env:DATA_DIR = $temp
  $env:DB_FILE = Join-Path $temp 'medical.sqlite'
  $env:BACKUP_DIR = Join-Path $temp 'backups'
  $env:UPLOAD_DIR = Join-Path $temp 'uploads'
  $env:IMAGES_DB = Join-Path $temp 'images.json'
  $env:LICENSE_FILE_DIR = Join-Path $temp 'license-files'
  $env:TASK_FILE_DIR = Join-Path $temp 'task-files'
  $env:ADMIN_PASSWORD = '12345'
  $env:COOKIE_SECURE = '0'
  $env:NO_GZIP = '1'

  $server = Start-Process -FilePath $node -ArgumentList 'deploy/server.js' -WorkingDirectory $root -WindowStyle Hidden -PassThru
  Wait-Health

  $tests = @(
    'ui-order-records.mjs',
    'ui-order-export.mjs',
    'ui-registration-contact.mjs',
    'ui-product-categories.mjs',
    'ui-product-scan.mjs',
    'ui-admin-logout.mjs',
    'ui-all-routes.mjs'
  )
  foreach ($test in $tests) {
    Write-Host "`n=== $test ===" -ForegroundColor Cyan
    & $node (Join-Path $PSScriptRoot $test)
    if ($LASTEXITCODE -ne 0) { throw "Browser E2E test failed: $test" }
  }
  Write-Host "`nAll browser E2E tests passed." -ForegroundColor Green
} finally {
  if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
  $resolvedTemp = [System.IO.Path]::GetFullPath($temp)
  $resolvedRoot = [System.IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'
  if ($resolvedTemp.StartsWith($resolvedRoot) -and (Split-Path -Leaf $resolvedTemp).StartsWith('haotian-browser-e2e-')) {
    Remove-Item -LiteralPath $resolvedTemp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
