# Local PostgreSQL/PostGIS

The local database binds only to `127.0.0.1` and initializes a fresh volume
from the ordered files in `database/schema`. It never connects to Supabase.

Recommended on-demand launch from the project root: `npm run local:setup:docker`. It checks an existing DB and prompts for a local-only password only for a new container, never deletes a volume, and stops only the DB started by this launcher when the web process ends. For a manually managed DB, set a local-only password in the current shell, then start the database:

```powershell
$env:CAMPUS_FLOW_DB_PASSWORD = Read-Host 'Local-only DB password'
docker compose -f database/local/compose.yaml up -d
```

For non-interactive tooling, provide `CAMPUS_FLOW_DB_PASSWORD` through an
ignored local environment file. Do not commit that file or reuse a production
credential. The default host port is `55432`; override it with
`CAMPUS_FLOW_DB_PORT` if needed.

Run the integration contract against the container:

```powershell
docker compose -f database/local/compose.yaml exec -T postgres `
  psql -v ON_ERROR_STOP=1 -U campus_flow -d campus_flow `
  -f /workspace/tests/phase1-integration.sql
```
