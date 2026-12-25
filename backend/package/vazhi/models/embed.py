from abc import ABC, abstractmethod

import httpx
import requests

from vazhi.errors import UpstreamError

_TOO_LARGE_MARKERS = (
    "too large",
    "batch size",
    "physical batch",
    "context length",
    "maximum context",
    "max tokens",
    "token limit",
    "input length",
    "exceeds the maximum",
)


class EmbeddingError(UpstreamError):
    """Raised when an embedding request fails with an upstream HTTP or payload error."""

    def __init__(self, message: str, *, status_code: int | None = None, is_input_too_large: bool = False) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.is_input_too_large = is_input_too_large


def _extract_error_message(response: requests.Response | httpx.Response) -> str:
    try:
        body = response.json()
        if isinstance(body, dict):
            err = body.get("error")
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])
            if isinstance(err, str) and err.strip():
                return err.strip()
            if body.get("detail"):
                return str(body["detail"])
    except Exception:  # noqa: BLE001
        pass
    text = (getattr(response, "text", "") or "").strip()
    return text[:400] if text else f"HTTP {response.status_code}"


def _is_too_large_error(status_code: int | None, message: str) -> bool:
    if status_code not in (400, 413, 500):
        return False
    lowered = (message or "").lower()
    return any(marker in lowered for marker in _TOO_LARGE_MARKERS)


class BaseEmbeddingModel(ABC):
    def __init__(self, model: str, base_url: str, api_key: str, dimension: int, max_tokens: int = 256, batch_size: int = 16):
        self.model = model
        self.base_url = base_url
        self.api_key = api_key
        self.dimension = dimension
        self.max_tokens = max_tokens
        self.batch_size = max(1, int(batch_size or 16))

    @abstractmethod
    def encode(self, message: list[str] | str) -> list[list[float]]:
        raise NotImplementedError("Subclasses must implement this method")

    @abstractmethod
    async def aencode(self, message: list[str] | str) -> list[list[float]]:
        raise NotImplementedError("Subclasses must implement this method")


class OtherEmbedding(BaseEmbeddingModel):
    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self.headers = {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"}

    def build_payload(self, message: list[str] | str) -> dict:
        return {"model": self.model, "input": message}

    def _encode_single_batch(self, batch: list[str] | str) -> list[list[float]]:
        payload = self.build_payload(batch)
        try:
            response = requests.post(self.base_url, json=payload, headers=self.headers, timeout=60)
        except requests.RequestException as exc:
            raise EmbeddingError(f"Embedding service unreachable: {exc}") from exc
        if response.status_code >= 400:
            detail = _extract_error_message(response)
            raise EmbeddingError(
                f"Embedding request failed ({response.status_code}): {detail}",
                status_code=response.status_code,
                is_input_too_large=_is_too_large_error(response.status_code, detail),
            )
        return self._extract_embeddings(response.json())

    async def _aencode_single_batch(self, client: httpx.AsyncClient, batch: list[str] | str) -> list[list[float]]:
        payload = self.build_payload(batch)
        try:
            response = await client.post(self.base_url, json=payload, headers=self.headers, timeout=60)
        except httpx.HTTPError as exc:
            raise EmbeddingError(f"Embedding service unreachable: {exc}") from exc
        if response.status_code >= 400:
            detail = _extract_error_message(response)
            raise EmbeddingError(
                f"Embedding request failed ({response.status_code}): {detail}",
                status_code=response.status_code,
                is_input_too_large=_is_too_large_error(response.status_code, detail),
            )
        return self._extract_embeddings(response.json())

    def encode(self, message: list[str] | str) -> list[list[float]]:
        if isinstance(message, str):
            return self._encode_single_batch(message)
        if not message:
            return []
        vectors: list[list[float]] = []
        for i in range(0, len(message), self.batch_size):
            vectors.extend(self._encode_single_batch(message[i : i + self.batch_size]))
        return vectors

    async def aencode(self, message: list[str] | str) -> list[list[float]]:
        if isinstance(message, str):
            async with httpx.AsyncClient() as client:
                return await self._aencode_single_batch(client, message)
        if not message:
            return []
        vectors: list[list[float]] = []
        async with httpx.AsyncClient() as client:
            for i in range(0, len(message), self.batch_size):
                vectors.extend(await self._aencode_single_batch(client, message[i : i + self.batch_size]))
        return vectors

    @staticmethod
    def _extract_embeddings(result: dict) -> list[list[float]]:
        if not isinstance(result, dict) or "data" not in result:
            raise EmbeddingError(f"Embedding failed: invalid response format {result}")
        data = result["data"]
        if not isinstance(data, list):
            raise EmbeddingError(f"Embedding failed: invalid data list {result}")
        # Preserve index ordering if the server returns out-of-order entries.
        if data and all(isinstance(item, dict) and isinstance(item.get("index"), int) for item in data):
            data = sorted(data, key=lambda item: item["index"])
        return [item["embedding"] for item in data]


def get_embedding_model() -> OtherEmbedding:
    from vazhi.config import settings

    return OtherEmbedding(
        model=settings.embed_model,
        base_url=settings.embed_base_url,
        api_key=settings.embed_api_key,
        dimension=settings.embed_dimension,
        max_tokens=settings.embed_max_tokens,
        batch_size=settings.embed_batch_size,
    )
