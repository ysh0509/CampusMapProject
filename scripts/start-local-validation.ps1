param(
    [string]$ContainerName = "campus-flow-local-db",
    [int]$WebPort = 4174
)

$ErrorActionPreference = "Stop"

$containerState = docker inspect --format "{{.State.Running}}" $ContainerName 2>$null
if ($LASTEXITCODE -ne 0 -or $containerState.Trim() -ne "true") {
    throw "Docker container '$ContainerName' is not running. Start it with: docker compose -f database/local/compose.yaml up -d"
}

$containerEnvironment = docker inspect --format "{{range .Config.Env}}{{println .}}{{end}}" $ContainerName
$passwordEntry = $containerEnvironment | Where-Object { $_ -like "POSTGRES_PASSWORD=*" } | Select-Object -First 1
if (-not $passwordEntry) {
    throw "POSTGRES_PASSWORD was not found in container '$ContainerName'."
}

$env:LOCAL_DB_HOST = "127.0.0.1"
$hostBinding = docker port $ContainerName 5432/tcp | Where-Object { $_ -match '^127\.0\.0\.1:(\d+)$' } | Select-Object -First 1
if (-not $hostBinding) { throw "Expected loopback-only PostgreSQL port binding" }
$env:LOCAL_DB_PORT = ($hostBinding -split ':')[-1]
$env:LOCAL_DB_NAME = "campus_flow"
$env:LOCAL_DB_USER = "campus_flow"
$env:LOCAL_DB_PASSWORD = $passwordEntry.Substring("POSTGRES_PASSWORD=".Length)
$env:LOCAL_ADMIN_AUTH = "required"
$env:LOCAL_VALIDATION_HOST = "127.0.0.1"
$env:LOCAL_VALIDATION_PORT = $WebPort.ToString()

Write-Host "Starting CAMPUS FLOW local validation console at http://127.0.0.1:$WebPort"
node server/local-validation-server.mjs
