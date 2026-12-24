from __future__ import annotations

import math
import threading
import time
from collections import deque

from fastapi import HTTPException, Request
from vazhi.config import settings


def get_client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        first_ip = forwarded.split(",", 1)[0].strip()
        if first_ip:
            return first_ip
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


class SlidingWindowRateLimiter:
    """Thread-safe, memory-bounded in-process sliding-window rate limiter.

    Designed for single-container free-tier deployments so rate limiting avoids
    consuming external Redis command quotas.
    """

    def __init__(self, *, max_keys: int = 2048) -> None:
        self._max_keys = max_keys
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = {}

    def _prune(self, now: float, max_window_seconds: float) -> None:
        stale = [k for k, dq in self._buckets.items() if not dq or now - dq[-1] > max_window_seconds]
        for k in stale:
            self._buckets.pop(k, None)
        while len(self._buckets) > self._max_keys:
            oldest_key = next(iter(self._buckets))
            self._buckets.pop(oldest_key, None)

    def check(self, key: str, *, limit: int, window_seconds: int) -> None:
        if limit <= 0 or window_seconds <= 0:
            return
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            if len(self._buckets) >= self._max_keys:
                self._prune(now, float(window_seconds))
            bucket = self._buckets.get(key)
            if bucket is None:
                bucket = deque()
                self._buckets[key] = bucket
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= limit:
                retry_after = max(1, math.ceil(bucket[0] + window_seconds - now))
                raise HTTPException(
                    status_code=429,
                    detail=f"Rate limit exceeded ({limit} requests per {window_seconds}s). Try again in {retry_after}s.",
                    headers={"Retry-After": str(retry_after)},
                )
            bucket.append(now)

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


rate_limiter = SlidingWindowRateLimiter()


def enforce_rate_limit(scope: str, identifier: str, *, limit: int, window_seconds: int) -> None:
    if not settings.rate_limit_enabled:
        return
    rate_limiter.check(f"{scope}:{identifier}", limit=limit, window_seconds=window_seconds)
