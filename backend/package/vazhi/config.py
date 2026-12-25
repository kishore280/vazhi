from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    jwt_secret_key: str = "vazhi-change-me-in-production-jwt-secret-key"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 60 * 24 * 7
    demo_user_email: str = "demo@vazhi.ai"
    demo_user_password: str = "vazhi-demo-1234"
    demo_user_uid: str = "dev-user"
    demo_user_name: str = "Demo User"
    postgres_dsn: str = "postgresql+asyncpg://vazhi:vazhi_dev_password@postgres:5432/vazhi"
    redis_url: str = "redis://redis:6379"
    groq_api_key: str = ""
    groq_model: str = "openai/gpt-oss-20b"
    chat_base_url: str = "https://api.groq.com/openai/v1"
    run_lease_ttl_seconds: int = 60
    run_max_retries: int = 3
    langfuse_enabled: bool = True
    langfuse_public_key: str = ""
    langfuse_secret_key: str = ""
    langfuse_base_url: str = ""
    minio_endpoint: str = "rustfs:9000"
    minio_access_key: str = "vazhi"
    minio_secret_key: str = "vazhi_dev_password"
    minio_bucket: str = "vazhi-attachments"
    minio_region: str = ""
    minio_secure: bool = False
    cors_origins: str = "http://localhost:5173"
    run_migrations: bool = False
    embedded_worker: bool = False
    arq_poll_delay: float = 0.5
    seed_demo_kb: bool = False
    rate_limit_enabled: bool = True
    rate_limit_register_per_hour: int = 10
    rate_limit_chat_per_min: int = 15
    rate_limit_eval_per_min: int = 3
    vazhi_mcp_servers: str = ""
    embed_model: str = "all-minilm"
    embed_base_url: str = "http://llama-embed:8080/v1/embeddings"
    embed_api_key: str = "local"
    embed_dimension: int = 384
    embed_max_tokens: int = 256
    embed_batch_size: int = 16
    milvus_uri: str = "http://milvus:19530"
    milvus_token: str = ""
    rerank_base_url: str = "http://reranker:80/rerank"
    rerank_provider: str = "auto"
    rerank_api_key: str = ""
    rerank_model: str = "BAAI/bge-reranker-base"
    graph_enabled: bool = True
    graph_extraction_concurrency: int = 1
    neo4j_uri: str = "bolt://graph:7687"
    neo4j_username: str = "neo4j"
    neo4j_password: str = "vazhi_dev_password"
    ragas_subprocess_isolation: bool = True
    ragas_subprocess_timeout_seconds: float = 120.0


settings = Settings()
