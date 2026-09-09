param(
  [string]$ContainerName = 'campus-flow-local-db'
)

$ErrorActionPreference = 'Stop'

node database/tests/phase1-schema-contract.test.mjs
if ($LASTEXITCODE -ne 0) {
  throw 'Static schema contract failed.'
}

$containerState = docker inspect --format '{{.State.Status}}' $ContainerName
if ($LASTEXITCODE -ne 0 -or $containerState -ne 'running') {
  throw "Local database container '$ContainerName' is not running."
}

docker exec $ContainerName psql `
  -v ON_ERROR_STOP=1 `
  -U campus_flow `
  -d campus_flow `
  -f /workspace/tests/phase1-integration.sql

if ($LASTEXITCODE -ne 0) {
  throw 'PostgreSQL integration contract failed.'
}

Write-Output 'CAMPUS FLOW local database validation passed.'
