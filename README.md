# DocuMind

An enterprise document Q&A / knowledge assistant built on Google Cloud, developed as hands-on preparation for a **Forward Deployed Engineer III (Generative AI, Google Cloud)** role. The goal is a production-shaped RAG system: real infrastructure-as-code, a multi-agent orchestration layer, and the coding standards a customer-facing engineering team would expect — not a notebook demo.

## Architecture

```
┌─────────────────────────────┐
│  Data ingestion & storage    │
│  Cloud Storage + Document AI │
│  → AlloyDB-style pgvector    │  (Cloud SQL Postgres + pgvector)
└──────────────┬───────────────┘
               │
┌──────────────▼───────────────┐
│  Agent orchestration          │
│  LangGraph: router → retriever│
│  → synthesis → critic         │
└──────────────┬───────────────┘
               │
┌──────────────▼───────────────┐
│  Serving layer                 │
│  FastAPI on GKE Autopilot       │  (planned)
└──────────────┬───────────────┘
               │
┌──────────────▼───────────────┐
│  Observability & CI/CD          │
│  Cloud Trace, BigQuery evals,   │
│  GitHub Actions → Terraform     │  (planned)
└─────────────────────────────┘
```

## Tech stack

| Layer | Technology |
|---|---|
| Ingestion | Cloud Storage, Document AI (OCR/parsing), Vertex AI embeddings (`text-embedding-005`) |
| Storage | Cloud SQL for Postgres + pgvector (HNSW index, cosine similarity) |
| Agents | LangGraph (custom `StateGraph`: router, retriever, synthesis, critic), `google-genai` SDK, Gemini 2.5 Flash |
| Serving | FastAPI (planned), containerized, deployed to GKE Autopilot (planned) |
| Observability | OpenTelemetry → Cloud Trace, structured logs (`structlog`) → Cloud Logging, eval results → BigQuery (planned) |
| IaC | Terraform (VPC, Cloud SQL, Cloud Storage, Document AI processor, IAM, Secret Manager) |
| CI/CD | GitHub Actions with an automated eval gate (planned) |

## Repository layout

```
documind/
├── src/documind/
│   ├── config.py              # Pydantic Settings — all runtime config
│   ├── config_secrets.py      # Secret Manager client (DB password)
│   ├── db.py                  # pg8000 connection + write pipeline to pgvector
│   ├── ingestion/
│   │   ├── storage.py         # Cloud Storage upload
│   │   ├── parser.py          # Document AI parsing
│   │   ├── chunker.py         # Sliding-window chunking with overlap
│   │   └── embedder.py        # Vertex AI embeddings (ingestion side)
│   └── agents/
│       ├── state.py           # Shared LangGraph state schema
│       ├── router.py          # Routes a question: retrieve / clarify / reject
│       ├── retriever.py       # pgvector similarity search
│       └── synthesis.py       # Grounded answer generation (Gemini)
├── infra/
│   ├── terraform/
│   │   ├── modules/           # vpc, cloudsql, ingestion
│   │   └── environments/dev/  # the actual deployed environment
│   └── sql/schema.sql         # documents + chunks table definitions
├── scripts/                   # manual integration test scripts
└── tests/                     # pytest unit/integration tests (planned)
```

## Local development setup

**Prerequisites:** Python 3.12, Docker Desktop, Terraform, the `gcloud` CLI, and a GCP project with billing enabled.

```powershell
# Python environment
py install 3.12
py -3.12 -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -e ".[dev]"

# GCP auth
gcloud auth login
gcloud auth application-default login
gcloud config set project YOUR_PROJECT_ID
```

Copy `.env.example` to `.env` and fill in the values (see **Configuration** below).

## Infrastructure

```powershell
cd infra/terraform/environments/dev
terraform init
terraform apply -target=module.artifact_registry

# Build and publish the worker image Terraform uses to bootstrap Cloud Run.
$PROJECT_ID = "project-672c834c-460a-4d65-a9b"
$WORKER_IMAGE = "us-central1-docker.pkg.dev/$PROJECT_ID/documind/documind-worker:latest"
cd ..\..\..\..
gcloud auth configure-docker us-central1-docker.pkg.dev
docker build -f Dockerfile.worker -t $WORKER_IMAGE .
docker push $WORKER_IMAGE

# Create the remaining infrastructure, including the Cloud Run worker.
cd infra\terraform\environments\dev
terraform apply
```

The Artifact Registry image must exist before the full apply creates the Cloud Run worker. CI refreshes the `latest` bootstrap tag on pushes to `main`; normal worker deployments use an immutable commit-SHA tag. This provisions: a custom-mode VPC with a GKE-ready subnet and private services peering, a Cloud SQL Postgres instance (with `pgvector`), a Cloud Storage bucket for raw document uploads, and a Document AI OCR processor.

After every `terraform apply`, refresh generated values into `.env`:

```powershell
terraform output docai_processor_id   # → DOCAI_PROCESSOR_ID
terraform output public_ip_address    # → DB_HOST
```

Then apply the database schema (extensions and tables do **not** survive a destroy/recreate cycle):

```powershell
psql "host=<public_ip> port=5432 dbname=documind user=documind_admin sslmode=require" -f infra\sql\schema.sql
```

### ⚠️ Cost control

Cloud SQL bills continuously while running. This project is set up to be destroyed between working sessions:

```powershell
terraform destroy   # end of session
# At the next start, repeat the registry/image bootstrap steps above, then run terraform apply.
```

Because of this, several values are **not stable across sessions** and must be refreshed each time you resume: the Document AI processor ID, the Cloud SQL instance's public IP, and the database schema/data itself (wiped on every recreate). If your home IP has changed since the last session, also update `authorized_dev_ip` in `terraform.tfvars` before applying.

## Configuration

All runtime configuration is loaded via Pydantic Settings (`src/documind/config.py`) from environment variables / a local `.env` file. Required variables:

| Variable | Description |
|---|---|
| `GCP_PROJECT_ID` | GCP project ID |
| `RAW_DOCS_BUCKET` | Cloud Storage bucket for uploaded documents |
| `DOCAI_PROCESSOR_ID` | Document AI processor ID (changes on every Terraform recreate) |
| `DB_HOST` | Cloud SQL instance address (public IP for local dev, private IP once deployed inside the VPC) |
| `DB_PASSWORD_SECRET_ID` | Secret Manager secret name holding the DB password (the password itself is never stored in config) |

## Running the pipeline locally

```powershell
python scripts\test_ingestion.py        # upload → parse → chunk → embed → persist
python scripts\test_retrieval.py        # raw pgvector similarity search
python scripts\test_router.py           # router agent in isolation
python scripts\test_retriever_agent.py  # retriever agent in isolation
python scripts\test_synthesis_agent.py  # retriever + synthesis chained together
```

## Angular API playground

The Angular client in [frontend/](./frontend/) exercises the FastAPI `GET /health`
and authenticated `POST /ask` endpoints, and uploads tenant-scoped PDFs through
`POST /documents/upload`. Successful upload confirms the GCS write; bucket events
then queue the worker, so chunking may take longer. Uploads are limited to PDFs
up to 50 MiB and are stored directly as `<tenant>/<filename>.pdf`; an existing
filename is rejected rather than overwritten. Its development proxy forwards `/api/*`
to `http://127.0.0.1:8001`, so the browser does not need CORS access to FastAPI.

Start the API in one PowerShell terminal from the repository root:

```powershell
.venv\Scripts\Activate.ps1
$env:DOCUMIND_JWT_SECRET = (gcloud secrets versions access latest --secret=documind-jwt-secret --project project-672c834c-460a-4d65-a9b).Trim()
$env:DOCUMIND_ENABLE_DEV_TOKEN_ENDPOINT = "true"
uvicorn documind.api:app --reload --host 127.0.0.1 --port 8001
```

The `/dev/token` helper is disabled unless this flag is set, and only accepts
loopback requests. **Never enable it in a deployed API.** The token form is
hidden in production builds.

In another terminal, start the frontend:

```powershell
cd frontend
npm ci
npm start
```

Open the local URL printed by Angular, enter a tenant ID, and generate a one-hour
playground token. The token is kept in page memory only. To proxy to a different
FastAPI host, update the target in `frontend/proxy.conf.json`. The playground
currently supports health checks and question answering; document upload is not
exposed by this API.

The production frontend image and `LoadBalancer` Service are defined in
`infra/k8s/frontend.yaml`. Nginx forwards `/api/*` to the in-cluster
`documind-api` Service. This is a public HTTP demo only: do not enter real
access tokens, sensitive questions, or private documents. The API pod's
Workload Identity requires `roles/storage.objectCreator` on the raw-docs bucket;
that least-privilege grant is defined in the Terraform dev environment. For
local access, run:

```powershell
kubectl port-forward service/documind-frontend 8080:80 -n default
```

Then open `http://127.0.0.1:8080`.

The event-driven worker embeds at most 10 chunks per minute and commits each
10-chunk batch to the database. A document remains `processing` until every
chunk is stored; retrieval only includes documents marked `ready`. If a worker
retry resumes a partially processed document, it skips matching chunks already
stored for that generation.

## Project status

- [x] VPC networking + private Cloud SQL connectivity
- [x] Cloud SQL Postgres + pgvector, schema versioned in `infra/sql/schema.sql`
- [x] Ingestion pipeline: upload, parse, chunk, embed, persist — tested end-to-end
- [x] LangGraph agent state design
- [x] Router agent
- [x] Retriever agent
- [x] Synthesis agent
- [ ] Critic agent (grounding verification + bounded retry loop)
- [ ] Full `StateGraph` wiring all four agents with conditional edges
- [ ] MCP server exposing an internal tool
- [ ] FastAPI service wrapping the agent graph
- [ ] Containerization + GKE Autopilot deployment
- [ ] OpenTelemetry tracing + BigQuery eval pipeline
- [ ] GitHub Actions CI/CD with an automated eval gate

## Notable design decisions

- **`pg8000` over `psycopg2`** — pure-Python driver, avoids requiring a C compiler toolchain on Windows.
- **Cloud SQL over AlloyDB** — AlloyDB has no free tier; Cloud SQL + pgvector gives the same core capability (Postgres-compatible, vector search) at a fraction of the idle cost for a prep project, at the cost of AlloyDB's higher-end scaling/performance features.
- **Public IP + SSL + IP allowlist for local dev, private IP for production** — the database defaults to private-IP-only (correct for production); a tightly scoped, SSL-enforced public IP with an authorized-networks allowlist is layered on top purely so local development tooling can reach it without a VPN.
- **`google-genai` SDK for new agent code** — `src/documind/ingestion/embedder.py` (built earlier) still uses the older `vertexai.language_models` SDK, which is deprecated. All Step 5 agent code uses the current `google-genai` SDK instead; unifying the two is a known cleanup item.
- **Router biases toward `retrieve` over `clarify`** — an overly cautious router that interrupts the user unnecessarily is worse UX than an occasional imperfect answer, which the critic agent is designed to catch.
