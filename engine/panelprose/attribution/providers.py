from __future__ import annotations

import hashlib
import json
import os
import random
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol

import httpx
import keyring

from .schemas import ATTRIBUTION_JSON_SCHEMA, ModelPassOutput

KEYRING_SERVICE = "panelprose"
Locality = Literal["cloud", "local", "replay"]


def get_api_key(provider: str) -> str | None:
    """Prefer OS keychain; fall back to env var only for headless CI/dev."""
    try:
        stored = keyring.get_password(KEYRING_SERVICE, provider)
        if stored:
            return stored
    except Exception:
        pass
    env_map = {
        "groq": "GROQ_API_KEY",
        "gemini": "GEMINI_API_KEY",
    }
    env_name = env_map.get(provider)
    return os.environ.get(env_name) if env_name else None


def set_api_key(provider: str, secret: str) -> None:
    keyring.set_password(KEYRING_SERVICE, provider, secret)


@dataclass(frozen=True)
class ProviderRequest:
    system_prompt: str
    user_prompt: str
    model: str
    reasoning_effort: Literal["low", "medium", "high"] = "low"
    max_completion_tokens: int = 3500
    timeout_s: float = 25.0

    def cache_key(self) -> str:
        blob = json.dumps(
            {
                "model": self.model,
                "reasoning_effort": self.reasoning_effort,
                "system": self.system_prompt,
                "user": self.user_prompt,
            },
            sort_keys=True,
            ensure_ascii=False,
        )
        return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:24]


@dataclass(frozen=True)
class ProviderResult:
    output: ModelPassOutput
    provider_name: str
    model: str
    locality: Locality
    input_tokens: int
    output_tokens: int
    latency_ms: int


class ProviderError(RuntimeError):
    """Raised on network, rate-limit, timeout, or schema parse failures."""


class AttributionProvider(Protocol):
    name: str
    locality: Locality

    def complete(self, req: ProviderRequest) -> ProviderResult: ...


class GroqProvider:
    name = "groq"
    locality: Locality = "cloud"

    def __init__(
        self,
        api_key: str | None = None,
        base_url: str = "https://api.groq.com/openai/v1",
        client: httpx.Client | None = None,
    ) -> None:
        self._api_key = api_key or get_api_key("groq")
        self._base_url = base_url.rstrip("/")
        self._client = client

    def complete(self, req: ProviderRequest) -> ProviderResult:
        if not self._api_key:
            raise ProviderError("Groq API key not configured")

        payload = {
            "model": req.model,
            "messages": [
                {"role": "system", "content": req.system_prompt},
                {"role": "user", "content": req.user_prompt},
            ],
            "temperature": 0.0,
            "max_completion_tokens": req.max_completion_tokens,
            "reasoning_effort": req.reasoning_effort,
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": "panelprose_attribution",
                    "strict": True,
                    "schema": ATTRIBUTION_JSON_SCHEMA,
                },
            },
        }

        t0 = time.perf_counter()
        try:
            if self._client is not None:
                resp = self._client.post(
                    f"{self._base_url}/chat/completions",
                    headers={"Authorization": f"Bearer {self._api_key}"},
                    json=payload,
                    timeout=req.timeout_s,
                )
            else:
                with httpx.Client(timeout=req.timeout_s) as client:
                    resp = client.post(
                        f"{self._base_url}/chat/completions",
                        headers={"Authorization": f"Bearer {self._api_key}"},
                        json=payload,
                    )
            resp.raise_for_status()
            data = resp.json()
            content = data["choices"][0]["message"]["content"]
            parsed = ModelPassOutput.model_validate_json(content)
        except Exception as exc:
            raise ProviderError(f"Groq call failed: {exc}") from exc

        usage = data.get("usage", {})
        return ProviderResult(
            output=parsed,
            provider_name=self.name,
            model=req.model,
            locality=self.locality,
            input_tokens=int(usage.get("prompt_tokens", 0)),
            output_tokens=int(usage.get("completion_tokens", 0)),
            latency_ms=int((time.perf_counter() - t0) * 1000),
        )


def _gemini_response_schema() -> dict:
    """Gemini structured output uses OpenAPI-style nullable flags instead of JSON Schema type unions."""
    return {
        "type": "OBJECT",
        "required": ["quotes", "scenes", "beats"],
        "properties": {
            "quotes": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "required": ["q", "speaker", "cue", "new_name"],
                    "properties": {
                        "q": {"type": "INTEGER"},
                        "speaker": {"type": "STRING"},
                        "cue": {"type": "STRING", "enum": ["explicit", "pronoun", "none"]},
                        "new_name": {"type": "STRING", "nullable": True},
                    },
                },
            },
            "scenes": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "required": ["first_block", "mood", "place_quote"],
                    "properties": {
                        "first_block": {"type": "INTEGER"},
                        "mood": {
                            "type": "STRING",
                            "enum": ["neutral", "calm", "mystery", "tense", "action", "somber"],
                        },
                        "place_quote": {"type": "STRING", "nullable": True},
                    },
                },
            },
            "beats": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "required": ["block", "strength"],
                    "properties": {
                        "block": {"type": "INTEGER"},
                        "strength": {"type": "INTEGER"},
                    },
                },
            },
        },
    }


class GeminiProvider:
    name = "gemini"
    locality: Locality = "cloud"

    def __init__(
        self,
        api_key: str | None = None,
        default_model: str = "gemini-2.5-flash",
        client: httpx.Client | None = None,
    ) -> None:
        self._api_key = api_key or get_api_key("gemini")
        self._default_model = default_model
        self._client = client

    def complete(self, req: ProviderRequest) -> ProviderResult:
        if not self._api_key:
            raise ProviderError("Gemini API key not configured")

        model = req.model if req.model.startswith("gemini-") else self._default_model
        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{model}:generateContent"
        )
        payload = {
            "systemInstruction": {"parts": [{"text": req.system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": req.user_prompt}]}],
            "generationConfig": {
                "temperature": 0.0,
                "maxOutputTokens": req.max_completion_tokens,
                "responseMimeType": "application/json",
                "responseSchema": _gemini_response_schema(),
            },
        }

        t0 = time.perf_counter()
        try:
            if self._client is not None:
                resp = self._client.post(
                    url,
                    headers={"x-goog-api-key": self._api_key},
                    json=payload,
                    timeout=req.timeout_s,
                )
            else:
                with httpx.Client(timeout=req.timeout_s) as client:
                    resp = client.post(
                        url,
                        headers={"x-goog-api-key": self._api_key},
                        json=payload,
                    )
            resp.raise_for_status()
            data = resp.json()
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            parsed = ModelPassOutput.model_validate_json(text)
        except Exception as exc:
            raise ProviderError(f"Gemini call failed: {exc}") from exc

        usage = data.get("usageMetadata", {})
        return ProviderResult(
            output=parsed,
            provider_name=self.name,
            model=model,
            locality=self.locality,
            input_tokens=int(usage.get("promptTokenCount", 0)),
            output_tokens=int(usage.get("candidatesTokenCount", 0)),
            latency_ms=int((time.perf_counter() - t0) * 1000),
        )


class OllamaProvider:
    name = "ollama"
    locality: Locality = "local"

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:11434",
        default_model: str = "llama3",
        client: httpx.Client | None = None,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._default_model = default_model
        self._client = client

    def complete(self, req: ProviderRequest) -> ProviderResult:
        model = req.model if ":" in req.model or req.model == self._default_model else self._default_model
        payload = {
            "model": model,
            "stream": False,
            "format": ATTRIBUTION_JSON_SCHEMA,
            "options": {
                "temperature": 0.0,
                "num_predict": req.max_completion_tokens,
            },
            "messages": [
                {"role": "system", "content": req.system_prompt},
                {"role": "user", "content": req.user_prompt},
            ],
        }

        t0 = time.perf_counter()
        try:
            # Local models get a generous timeout so weak laptops don't prematurely fail
            local_timeout = max(req.timeout_s, 120.0)
            if self._client is not None:
                resp = self._client.post(
                    f"{self._base_url}/api/chat",
                    json=payload,
                    timeout=local_timeout,
                )
            else:
                with httpx.Client(timeout=local_timeout) as client:
                    resp = client.post(f"{self._base_url}/api/chat", json=payload)
            resp.raise_for_status()
            data = resp.json()
            content = data["message"]["content"]
            parsed = ModelPassOutput.model_validate_json(content)
        except Exception as exc:
            raise ProviderError(f"Ollama call failed: {exc}") from exc

        return ProviderResult(
            output=parsed,
            provider_name=self.name,
            model=model,
            locality=self.locality,
            input_tokens=int(data.get("prompt_eval_count", 0)),
            output_tokens=int(data.get("eval_count", 0)),
            latency_ms=int((time.perf_counter() - t0) * 1000),
        )


class ReplayProvider:
    """
    Deterministic record/replay wrapper for zero-cost CI evaluation.
    - mode="replay": serves recorded JSON from cassette_dir, raises ProviderError on cache miss.
    - mode="record": delegates to inner provider and writes cassette files.
    """

    name = "replay"
    locality: Locality = "replay"

    def __init__(
        self,
        cassette_dir: Path,
        inner: AttributionProvider | None = None,
        mode: Literal["replay", "record"] = "replay",
    ) -> None:
        self._dir = cassette_dir
        self._inner = inner
        self._mode = mode

    def complete(self, req: ProviderRequest) -> ProviderResult:
        key = req.cache_key()
        path = self._dir / f"{key}.json"

        # Reuse existing cassette in both replay and record modes so repeated
        # rungs don't re-hit the API or overwrite earlier recordings.
        if path.exists():
            saved = json.loads(path.read_text(encoding="utf-8"))
            return ProviderResult(
                output=ModelPassOutput.model_validate(saved["output"]),
                provider_name=f"replay:{saved.get('provider_name', 'unknown')}",
                model=saved.get("model", req.model),
                locality="replay",
                input_tokens=int(saved.get("input_tokens", 0)),
                output_tokens=int(saved.get("output_tokens", 0)),
                latency_ms=0,
            )

        if self._mode == "replay":
            raise ProviderError(f"No recorded cassette for key {key} at {path}")

        if self._inner is None:
            raise ProviderError("Record mode requires an inner provider")
        result = self._inner.complete(req)
        if result is None:
            raise ProviderError("All inner providers failed during record mode")

        self._dir.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps(
                {
                    "provider_name": result.provider_name,
                    "model": result.model,
                    "input_tokens": result.input_tokens,
                    "output_tokens": result.output_tokens,
                    "output": result.output.model_dump(mode="json"),
                },
                indent=2,
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        return result



class FallbackProviderChain:
    """
    Retry each provider once with jitter, then fail over to the next provider.
    If local_only=True, blocks all cloud providers cleanly.
    """

    def __init__(
        self,
        providers: list[AttributionProvider],
        *,
        local_only: bool = False,
        base_backoff_s: float = 0.4,
    ) -> None:
        self._providers = [
            p for p in providers if (not local_only or p.locality != "cloud")
        ]
        self._base_backoff_s = base_backoff_s

    def complete(self, req: ProviderRequest) -> ProviderResult | None:
        for provider in self._providers:
            for attempt in range(2):  # initial call + 1 retry with jitter
                try:
                    return provider.complete(req)
                except ProviderError:
                    if attempt == 0 and self._base_backoff_s > 0:
                        jitter = random.uniform(0.5, 1.5)
                        time.sleep(self._base_backoff_s * jitter)
                    continue
        return None
