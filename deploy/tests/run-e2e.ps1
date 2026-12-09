$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$node = if ($env:TEST_NODE_EXE) { $env:TEST_NODE_EXE } else { 'node' }

$selfSpawning = @(
  'api-qualification.mjs',
  'product-categories.mjs',
  'roles-permissions.mjs',
  'e2e-registration-approval.mjs',
  'ui-qualification.mjs',
  'ui-salesman-registration.mjs',
  'ui-order-no-payment.mjs',
  'ui-logistics-delete.mjs',
  'ui-promotion-slider.mjs',
  'ui-promotion-publish-sync.mjs',
  'ui-account-sync.mjs',
  'ui-visit-task.mjs',
  'ui-reminder-time-picker.mjs',
  'ui-navigation.mjs',
  'ui-quick-entries-all.mjs',
  'ui-salesman-role-gate.mjs',
  'ui-salesman-profile-identity.mjs',
  'ui-customer-switch-dropdown.mjs',
  'ui-roles.mjs',
  'ui-product-import.mjs',
  'ui-gift-image-upload.mjs',
  'ui-redemption-details.mjs',
  'ui-product-logistics-sync.mjs',
  'ui-points-rule-edit.mjs',
  'api-admin-crud.mjs'
)

foreach ($test in $selfSpawning) {
  Write-Host "`n=== $test ===" -ForegroundColor Cyan
  & $node (Join-Path $PSScriptRoot $test)
  if ($LASTEXITCODE -ne 0) { throw "E2E test failed: $test" }
}

& (Join-Path $PSScriptRoot 'run-browser-e2e.ps1')
if ($LASTEXITCODE -ne 0) { throw 'Browser E2E tests failed' }

Write-Host "`nAll E2E tests passed." -ForegroundColor Green
