# Vazhi

Self-hosted **agentic knowledge platform** combining **hybrid RAG** (Milvus dense vectors + native BM25), **cross-encoder reranking** (BGE), **GraphRAG** (Neo4j + Personalized PageRank), **automated RAG evaluation**, and **streaming LangGraph agent chat** with clickable source citations.

> *Vazhi* (வழி) means "path" in Tamil — a clear path from raw documents to cited, evaluated answers.

## Demo

Full end-to-end walkthrough (live markdown upload → Milvus chunk inspector, hybrid RAG + BGE reranking toggle, Neo4j knowledge graph, official `ragas==0.4.4` evaluation dashboard, streaming Agent chat with `kb_search` tool trace & clickable source citations modal, usage metrics, platform health, and dark mode):

- **[Watch `docs/demo/vazhi_interview_demo.mp4`](docs/demo/vazhi_interview_demo.mp4)** *(112s · 1280×720 H.264 · smooth cursor walkthrough)*
- [Watch `docs/demo/vazhi_full_demo.mp4`](docs/demo/vazhi_full_demo.mp4) *(73s · 1440×900 H.264)*

---

## Key Features

- **Hybrid RAG & Reranking** — Milvus `vazhi_kb` stores dense embeddings (`all-minilm`, 384-dim) alongside native BM25 sparse vectors fused via `WeightedRanker(0.7, 0.3)`, with optional `BAAI/bge-reranker-base` cross-encoder reranking via Hugging Face TEI.
- **GraphRAG with Personalized PageRank** — Background workers extract entities and relations into Neo4j (`MENTIONS` and `RELATION` edges) and store entity embeddings in Milvus (`vazhi_kb_entities`). At query time, `query_graph` runs NetworkX Personalized PageRank (`alpha=0.85`) seeded from matched entities for multi-hop retrieval.
- **Full KB & Document Lifecycle** — Create, rename, delete, edit, inspect chunks, and re-index knowledge bases and documents across **5 chunking presets** (`general`, `qa`, `book`, `semantic`, `separator`). Deletions and re-indexes clean external stores first (**Neo4j → Milvus → PostgreSQL**) so failures never orphan metadata.
- **Streaming Agent Chat & Citations** — Async FastAPI + Redis/`arq` worker architecture running LangGraph with PostgreSQL checkpointed memory, live SSE token streaming, collapsible tool-call traces, `ToolErrorGuardMiddleware`, message feedback, copy/regenerate actions, and **clickable source citations** (grouped file chips + inline `[source=...]` chips opening a chunk inspector modal).
- **Automated RAG Evaluation** — Generates benchmark QA items directly from stored chunks, measures `recall@k`, `f1@k`, `MRR`, and `ndcg@k`, runs official `ragas` metrics (`Faithfulness`, `AnswerRelevancy`, `ContextPrecisionWithReference`, `ContextRecall`, toggleable per run via `use_ragas`), and grades answers with a binary LLM-as-a-judge plus readable reasoning.
- **Observability & Modern UI** — React + Ant Design frontend with an electric cobalt Light/Dark theme, interactive `@antv/g6` knowledge graph viewer (live-synced to theme toggles), usage dashboard (`7d`/`14d`/`30d` token volume and run outcomes), live Platform Health popover, and optional Langfuse tracing.

---

## Architecture

```mermaid
flowchart LR
    UI["React Web UI\n(Vite · :5173)"] -->|/api proxy| API["FastAPI Server\n(:8000)"]
    API --> PG["PostgreSQL 16\n(Metadata, Chat, Eval,\nLangGraph Checkpoints)"]
    API --> Redis["Redis 7\n(ARQ Queue & SSE Streams)"]
    Redis --> Worker["ARQ Worker\n(Agent Runs & Graph Indexing)"]
    Worker --> PG
    Worker --> LLM["Ollama / Groq\n(OpenAI-Compatible LLM)"]
    API --> Milvus["Milvus 2.5\n(Dense + BM25 Hybrid Search)"]
    Worker --> Milvus
    API --> TEI["Hugging Face TEI\n(BAAI/bge-reranker-base)"]
    Worker --> Neo4j["Neo4j 5\n(Entities & Relations)"]
    API --> Neo4j
    Milvus --> Etcd["etcd"]
    Milvus --> RustFS["RustFS\n(S3-Compatible Storage)"]
```

### Data Stores

| Store | Purpose |
| --- | --- |
| **Milvus (`:19530`)** | `vazhi_kb` (chunk text, dense vectors, BM25 sparse vectors) and `vazhi_kb_entities` (entity vectors for GraphRAG seeding) |
| **Neo4j (`:7474` / `:7687`)** | Per-KB isolated subgraphs with `Chunk` and `Entity` nodes linked by `MENTIONS` and `RELATION` edges |
| **PostgreSQL (`:15432`)** | Knowledge bases, document records, conversations, feedback, eval runs, and LangGraph checkpoints |
| **Redis (`:6379`)** | `arq` background job queue, worker heartbeats, and Redis Streams for SSE token/tool delivery |
| **RustFS (`:9000` / `:9001`)** | S3-compatible object storage backing Milvus and attachments |

---

## Quick Start (Local Stack with Docker)

### 1. Configure Environment

Copy the template and adjust values as needed:

```bash
cp backend/.env.example backend/.env
```

For a **zero-cost fully local CPU-only setup** using `llama.cpp` (`llama-embed` + `llama-chat` sharing one `1.25 GB` image instead of `8.64 GB` Ollama), set these values in `backend/.env`:

```env
JWT_SECRET_KEY=change-me-to-a-long-random-secret
DEMO_USER_EMAIL=demo@vazhi.ai
DEMO_USER_PASSWORD=vazhi-demo-1234
DEMO_USER_UID=dev-user

GROQ_API_KEY=local
GROQ_MODEL=qwen2.5:1.5b
CHAT_BASE_URL=http://llama-chat:8080/v1

EMBED_MODEL=all-minilm
EMBED_BASE_URL=http://llama-embed:8080/v1/embeddings
EMBED_API_KEY=local
EMBED_DIMENSION=384
RERANK_BASE_URL=http://reranker:80/rerank
```

To use a hosted OpenAI-compatible provider (e.g. Groq) instead, leave `CHAT_BASE_URL=https://api.groq.com/openai/v1` and provide your real `GROQ_API_KEY` and `GROQ_MODEL` (you can also pass `LLAMA_PULL_CHAT=false` to skip downloading the local chat GGUF).

### 2. Start Services

```bash
docker compose up -d --build
```

The one-shot `storage-migrator` service runs schema migrations automatically before `backend` and `worker` start (sharing the single multi-stage `uv` `vazhi-app:latest` image), and `llama-init` automatically downloads the quantized GGUF models (`all-MiniLM-L6-v2-Q8_0.gguf` and `qwen2.5-1.5b-instruct-q4_k_m.gguf`) into the persistent `llama_models` volume.

For hosted chat APIs (skipping the local chat GGUF download), start with:

```bash
LLAMA_PULL_CHAT=false docker compose up -d --build
```

Verify readiness:

```bash
curl http://localhost:8000/api/system/ready
```

### 3. Start the Web UI

```bash
cd web
npm install
npm run dev
```

Open `http://localhost:5173`, create an account, or click **Continue as Demo User** (`demo@vazhi.ai` / `vazhi-demo-1234`). Vite proxies `/api` requests to `http://localhost:8000`.

### 4. Run Tests

```bash
cd backend
pytest
```

---

## Deploy to Render (100% Online Free Stack, No Credit Card)

Vazhi ships with a [render.yaml](render.yaml) Blueprint that runs both the FastAPI server and an **embedded `arq` worker** inside one single Docker web service (`EMBEDDED_WORKER=true`, `RUN_MIGRATIONS=true`, `SEED_DEMO_KB=true`), paired with a static Vite frontend and free no-card services:

1. Create free accounts (no credit card required) and copy credentials into [backend/.env.cloud.example](backend/.env.cloud.example):
   - **Postgres + Object Storage:** Neon Free (**1 GB** Postgres + **5 GB** S3-compatible Object Storage in one account; `sslmode=require` is auto-normalized for `asyncpg` and `psycopg`; leave `MINIO_*` blank to disable chat attachments gracefully)
   - **Redis:** Redis Cloud Free (30 MB, no command cap) or Aiven Valkey Free (1 GB)
   - **Vector DB:** Zilliz Cloud Free (managed Milvus, 5 GB, 2.5M vCUs/mo)
   - **Graph DB:** Neo4j AuraDB Free (`neo4j+s://...` — pauses after 72h without writes; set `GRAPH_ENABLED=false` or resume from the Aura console — ingestion and chat keep working gracefully if paused)
   - **Chat LLM:** Groq Free (or Gemini OpenAI-compatible API)
   - **Embeddings + Rerank:** Jina AI Free (10M tokens), or set `RERANK_PROVIDER=none`
2. On Render, choose **New → Blueprint** and select this repo (`render.yaml` creates `vazhi-api` and `vazhi-web`).
3. Fill in the `sync: false` secrets on `vazhi-api`, set `VITE_API_BASE_URL=https://<vazhi-api>.onrender.com/api` on `vazhi-web`, and set `CORS_ORIGINS=https://<vazhi-web>.onrender.com` on `vazhi-api`.
4. Built-in free-tier protections: `ragas` is lazy-loaded only when running an eval with `use_ragas=true` (keeping idle RAM lower inside Render Free's 512 MB limit), and lightweight in-process rate limits guard `/api/auth/register`, chat runs, and eval runs without using Redis commands.
5. Note: Render Free web services spin down after ~15 minutes idle (first request takes ~15–60s to wake). Ping `/api/system/health` (not `/ready`) if keeping warm during a demo window.

---

## Chunking Presets

| Preset | Strategy | Best For |
| --- | --- | --- |
| `general` | Delimiter and length-based merging | Plain documents (default) |
| `qa` | Question-answer pair extraction | FAQs and Q&A sheets |
| `book` | Chapter/heading structure detection | Manuals and long structured docs |
| `semantic` | Currently delegates to markdown-aware `general` splitting (embedding-based clustering planned) | Technical notes and essays |
| `separator` | Strict delimiter splitting (sub-splits only oversized chunks) | Pre-delimited structured records |

---

## API Surface

All `/api/knowledge/*`, `/api/graph/*`, and `/api/agent/*` endpoints require a valid `Authorization: Bearer <token>` JWT from `/api/auth/login` or `/api/auth/register`.

| Area | Endpoints |
| --- | --- |
| **Auth** | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me` |
| **System** | `GET /api/system/ready`, `GET /api/system/info` |
| **Knowledge Bases** | `GET /POST /api/knowledge/databases`, `PUT /DELETE /api/knowledge/databases/{kb_id}` |
| **Documents & Chunks** | `GET /POST /api/knowledge/databases/{kb_id}/documents`, `POST .../documents/upload`, `PUT /DELETE .../documents/{doc_id}`, `POST .../documents/{doc_id}/reindex`, `GET .../documents/{doc_id}/chunks`, `GET .../chunks/{chunk_id}` |
| **Retrieval** | `POST /api/knowledge/databases/{kb_id}/query` (`mode`: `hybrid` \| `vector`, `rerank`: `bool`) |
| **Knowledge Graph** | `GET /api/graph/{kb_id}/subgraph` |
| **Evaluation** | `GET /POST /api/knowledge/databases/{kb_id}/eval`, `GET .../eval/{run_id}` |
| **Agent & Usage** | `POST /api/agent/runs`, `GET /api/agent/runs/{run_id}/events` (SSE), `GET /api/agent/threads`, `GET /api/agent/thread/{thread_id}/history`, `POST /api/agent/message/{id}/feedback`, `GET /api/agent/stats` |

---

## Project Layout

```text
vazhi/
├── backend/
│   ├── package/vazhi/
│   │   ├── agents/          # LangGraph middlewares, context, state, KB/graph toolkits
│   │   ├── auth/            # scrypt password hashing and PyJWT access tokens
│   │   ├── knowledge/       # Milvus store, 5 chunking presets, PDF parser, Neo4j GraphRAG & PPR
│   │   ├── models/          # Provider-agnostic chat, embedding, and reranker clients
│   │   ├── repositories/    # SQLAlchemy data-access layer
│   │   ├── services/        # Queue intake, ARQ worker, KB CRUD, eval runner, chat history
│   │   └── storage/         # Postgres models/migrations, Redis streams, Neo4j driver
│   ├── server/              # FastAPI app, JWT auth dependency, and HTTP routers
│   ├── tests/               # Offline pytest unit test suite
│   └── .env.example
├── web/
│   └── src/
│       ├── components/      # BrandMark, SourceCitations (chips & chunk inspector modal)
│       ├── layouts/         # AppLayout sidebar, Platform Health popover, Light/Dark switcher
│       ├── pages/           # Login, KBList, KBDetail, GraphPanel, EvalPanel, Chat, Usage
│       ├── store/           # Zustand stores (app & chat)
│       └── styles/          # Cobalt editorial Light/Dark design tokens
├── docker-compose.yml       # Full 12-service local stack
└── features.md              # Feature status checklist
```
