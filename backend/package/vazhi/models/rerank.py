import httpx


class BaseReranker:
    def __init__(self, base_url: str, api_key: str = "", model: str = ""):
        self.base_url = base_url
        self.api_key = api_key
        self.model = model

    async def acompute_score(self, sentence_pairs: list) -> list[float]:
        raise NotImplementedError


class TEIReranker(BaseReranker):
    async def acompute_score(self, sentence_pairs: list) -> list[float]:
        query, documents = sentence_pairs[0], sentence_pairs[1]
        documents = [documents] if isinstance(documents, str) else list(documents)
        if not documents:
            return []

        headers = {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}
        async with httpx.AsyncClient() as client:
            response = await client.post(
                self.base_url,
                json={"query": query, "texts": documents},
                headers=headers,
                timeout=30,
            )
            response.raise_for_status()
            result = response.json()

        scores_by_index = {item["index"]: item["score"] for item in result}
        return [scores_by_index[i] for i in range(len(documents))]


class HostedAPIReranker(BaseReranker):
    """Adapter for Jina, Voyage, and Cohere /rerank APIs."""

    async def acompute_score(self, sentence_pairs: list) -> list[float]:
        query, documents = sentence_pairs[0], sentence_pairs[1]
        documents = [documents] if isinstance(documents, str) else list(documents)
        if not documents:
            return []

        headers = {
            "Content-Type": "application/json",
            **({"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}),
        }
        payload: dict = {
            "query": query,
            "documents": documents,
            "top_n": len(documents),
        }
        if self.model:
            payload["model"] = self.model

        async with httpx.AsyncClient() as client:
            response = await client.post(self.base_url, json=payload, headers=headers, timeout=30)
            response.raise_for_status()
            data = response.json()

        items = data.get("results") or data.get("data") or []
        scores_by_index = {
            int(item["index"]): float(item.get("relevance_score", item.get("score", 0.0)))
            for item in items
        }
        return [scores_by_index.get(i, 0.0) for i in range(len(documents))]


def _resolve_rerank_provider(base_url: str, configured: str) -> str:
    provider = (configured or "auto").strip().lower()
    if provider != "auto":
        return provider
    url = base_url.lower()
    if any(host in url for host in ("jina.ai", "cohere.com", "cohere.ai", "voyageai.com")):
        return "hosted"
    return "tei"


def get_reranker() -> BaseReranker | None:
    from vazhi.config import settings

    base_url = (settings.rerank_base_url or "").strip()
    provider = _resolve_rerank_provider(base_url, settings.rerank_provider)
    if provider == "none" or not base_url:
        return None
    if provider in ("jina", "cohere", "voyage", "hosted", "openai"):
        return HostedAPIReranker(
            base_url=base_url,
            api_key=settings.rerank_api_key,
            model=settings.rerank_model,
        )
    return TEIReranker(base_url=base_url, api_key=settings.rerank_api_key, model=settings.rerank_model)
