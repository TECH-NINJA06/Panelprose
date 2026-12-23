from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import queue as stdlib_queue
import re
import tempfile
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import (
    FastAPI,
    File,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from .ask import AskAnswerProvider, GroqAskProvider, ask_story, build_previously
from .attribution.providers import (
    FallbackProviderChain,
    GeminiProvider,
    GroqProvider,
    OllamaProvider,
    get_api_key,
)
from .corrections import (
    capture_anchor,
    list_corrections,
    save_correction,
)
from .db import apply_migrations, connect
from .ingest import ArchiveSecurityError
from .memory import cast_at
from .models import LayoutType, SourceKind, SpanType
from .queue import enqueue_job, recover_expired_leases, schedule_lookahead
from .service import get_or_compile_chapter, import_novel_file
from .worker import EventBroker, compile_and_patch_chapter, run_one_job

log = logging.getLogger("panelprose")

DEFAULT_DB_PATH = Path(os.environ.get("PANELPROSE_DB", "panelprose.db"))


def _env_flag(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() not in ("0", "false", "no", "off", "")


def configured_providers(local_only: bool) -> list:
    """Providers in fallback order: Groq, then Gemini (cloud), then Ollama (local, opt-in)."""
    providers: list = []
    if not local_only:
        if get_api_key("groq"):
            providers.append(GroqProvider())
        if get_api_key("gemini"):
            providers.append(GeminiProvider())
    ollama_model = os.environ.get("PANELPROSE_OLLAMA_MODEL")
    if ollama_model:
        providers.append(OllamaProvider(default_model=ollama_model))
    return providers


def build_provider_chain(local_only: bool) -> FallbackProviderChain | None:
    providers = configured_providers(local_only)
    if not providers:
        return None
    return FallbackProviderChain(providers, local_only=local_only)


class EnrichmentWorker:
    """One background thread that drains the SQLite job queue (rules-only when no model)."""

    def __init__(self, app: FastAPI, poll_s: float = 0.5) -> None:
        self._app = app
        self._poll_s = poll_s
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self) -> None:
        if self.running:
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="panelprose-worker", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5)

    def _loop(self) -> None:
        conn = connect(self._app.state.db_path)
        try:
            while not self._stop.is_set():
                try:
                    with conn:
                        recover_expired_leases(conn)
                    job = run_one_job(
                        conn,
                        provider_chain=build_provider_chain(self._app.state.local_only),
                        broker=self._app.state.broker,
                    )
                except Exception:  # a failed job is re-queued by fail_job; keep draining
                    log.exception("enrichment job failed")
                    job = None
                if job is None:
                    self._stop.wait(self._poll_s)
        finally:
            conn.close()


def _env_list(name: str) -> set[str]:
    return {v.strip().rstrip("/") for v in os.environ.get(name, "").split(",") if v.strip()}


# Local defaults; a deployment adds its own domains through environment variables:
#   PANELPROSE_ALLOWED_HOSTS=panelprose-engine.onrender.com   ("*" disables the Host check)
#   PANELPROSE_ALLOWED_ORIGINS=https://panelprose.vercel.app
#   PANELPROSE_ALLOWED_ORIGIN_REGEX=https://panelprose-.*\.vercel\.app   (preview deploys)
ALLOWED_HOSTS = {
    "127.0.0.1:8000",
    "localhost:8000",
    "127.0.0.1",
    "localhost",
    "testserver",
} | _env_list("PANELPROSE_ALLOWED_HOSTS") | _env_list("RENDER_EXTERNAL_HOSTNAME")
ALLOWED_ORIGINS = {
    "http://127.0.0.1:3000",
    "http://localhost:3000",
} | _env_list("PANELPROSE_ALLOWED_ORIGINS")
ALLOWED_ORIGIN_REGEX = os.environ.get("PANELPROSE_ALLOWED_ORIGIN_REGEX") or None
# Paths a load balancer may call without the access token or a matching Host header
_PUBLIC_PATHS = {"/health"}


class SpanDTO(BaseModel):
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    type: SpanType
    speaker: int | None = None
    explicit_name: str | None = None
    continues_previous: bool = False
    score: float
    source: SourceKind


class BlockDTO(BaseModel):
    block_id: int
    ordinal: int
    text: str
    layout: LayoutType
    display_breaks: list[int]
    spans: list[SpanDTO]


class SceneDTO(BaseModel):
    first_block: int
    last_block: int
    mood: str
    place_quote: str


class CompiledChapterDTO(BaseModel):
    novel_id: int
    chapter_id: int
    ordinal: int
    total_chapters: int
    title: str
    version: int
    enrichment_tier: Literal["rules", "provisional", "model"]
    text_sha256: str
    scenes: list[SceneDTO]
    blocks: list[BlockDTO]


class NovelSummaryDTO(BaseModel):
    id: int
    title: str
    author: str
    source_format: str
    chapter_count: int
    position: int = 0
    furthest_finished: int = 0


class ImportNovelResponseDTO(BaseModel):
    id: int
    title: str
    author: str
    source_format: str
    chapter_count: int
    deduplicated: bool


class ChapterMetaDTO(BaseModel):
    id: int
    ordinal: int
    title: str


class ProgressUpdateDTO(BaseModel):
    position: int = Field(ge=0)
    finished_chapter: int | None = Field(default=None, ge=0)


class ProgressDTO(BaseModel):
    novel_id: int
    position: int
    furthest_finished: int


class SpanInspectDTO(BaseModel):
    q_id: int
    block_id: int
    block_ordinal: int
    span_index: int
    quote_text: str
    speaker: int | None = None
    explicit_name: str | None = None
    score: float
    source: SourceKind
    reason: str


class ChapterInspectDTO(BaseModel):
    chapter_id: int
    novel_id: int
    ordinal: int
    enrichment_tier: Literal["rules", "provisional", "model"]
    items: list[SpanInspectDTO]


class GoldLabelInputDTO(BaseModel):
    q_id: int = Field(ge=1)
    block_id: int
    span_index: int = Field(ge=0)
    quote_text: str
    gold_speaker: str | None = None
    cue: Literal["explicit", "pronoun", "none"]


class GoldLabelSavedDTO(BaseModel):
    saved: bool
    total_labeled: int


class RevealEvidenceDTO(BaseModel):
    from_character_id: int
    to_character_id: int
    evidence_block: int
    evidence_text: str
    known_at: int
    source: str


class CastMemberDTO(BaseModel):
    canonical_id: int
    member_ids: list[int]
    display_name: str
    initials: str
    hue_slot: int
    aliases: list[str]
    traits: list[str]
    relations: list[str]
    reveals: list[RevealEvidenceDTO]
    first_seen_at: int
    last_seen_at: int


class CastResponseDTO(BaseModel):
    novel_id: int
    at: int
    members: list[CastMemberDTO]


class CorrectionInputDTO(BaseModel):
    chapter_id: int
    block_id: int
    utf16_start: int = Field(ge=0)
    utf16_end: int = Field(gt=0)
    field: Literal["speaker", "span_type"]
    value: str


class CorrectionDTO(BaseModel):
    id: int
    novel_id: int
    field: str
    value: str
    exact: str
    prefix: str
    suffix: str
    status: str


class ChapterPatchDTO(BaseModel):
    type: Literal["chapter_patch"]
    novel_id: int
    chapter_id: int
    ordinal: int
    base: int
    version: int
    enrichment_tier: Literal["rules", "provisional", "model"]
    scenes: list[SceneDTO]
    changed_blocks: list[BlockDTO]


class CorrectionSavedDTO(BaseModel):
    correction: CorrectionDTO
    patch: ChapterPatchDTO

class AskRequestDTO(BaseModel):
    question: str = Field(min_length=1, max_length=400)
    at: int = Field(ge=0)
    local_only: bool = False


class CitedSentenceDTO(BaseModel):
    text: str
    block_ids: list[int]


class RetrievedPassageDTO(BaseModel):
    block_id: int
    chapter_ordinal: int
    block_ordinal: int
    position: int
    text: str
    score: float


class AskResponseDTO(BaseModel):
    novel_id: int
    at: int
    sentences: list[CitedSentenceDTO]
    passages: list[RetrievedPassageDTO]
    passages_only: bool
    dropped_sentences: int


class ProviderInfoDTO(BaseModel):
    name: str
    locality: Literal["cloud", "local", "replay"]


class EngineStatusDTO(BaseModel):
    worker_running: bool
    local_only: bool
    providers: list[ProviderInfoDTO]
    queued_jobs: int
    running_jobs: int


class SettingsUpdateDTO(BaseModel):
    local_only: bool


def _utf16_to_codepoint_index(text: str, utf16_offset: int) -> int:
    u16 = 0
    for i, ch in enumerate(text):
        if u16 >= utf16_offset:
            return i
        u16 += 2 if ord(ch) > 0xFFFF else 1
    return len(text)


def create_app(
    db_path: Path | None = None,
    ask_provider: AskAnswerProvider | None = None,
    *,
    start_worker: bool = False,
    local_only: bool | None = None,
    access_token: str | None = None,
) -> FastAPI:
    resolved_db = db_path or DEFAULT_DB_PATH

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if start_worker:
            app.state.worker.start()
        try:
            yield
        finally:
            app.state.worker.stop()

    app = FastAPI(title="PanelProse Engine", version="0.6.0", lifespan=lifespan)
    app.state.db_path = resolved_db
    app.state.broker = EventBroker()
    app.state.ask_provider = ask_provider
    app.state.local_only = (
        _env_flag("PANELPROSE_LOCAL_ONLY", False) if local_only is None else local_only
    )
    app.state.worker = EnrichmentWorker(app)
    # When set, every request must carry it (Authorization: Bearer, or ?token= for SSE)
    app.state.access_token = access_token if access_token is not None else (
        os.environ.get("PANELPROSE_ACCESS_TOKEN") or None
    )


    conn = connect(resolved_db)
    apply_migrations(conn)
    conn.close()


    @app.middleware("http")
    async def verify_local_host_and_origin(request: Request, call_next):
        if request.url.path in _PUBLIC_PATHS:
            return await call_next(request)
        host = request.headers.get("host", "")
        if "*" not in ALLOWED_HOSTS and host not in ALLOWED_HOSTS:
            return JSONResponse({"detail": "Forbidden host"}, status_code=403)
        origin = request.headers.get("origin")
        if origin and origin not in ALLOWED_ORIGINS and not (
            ALLOWED_ORIGIN_REGEX and re.fullmatch(ALLOWED_ORIGIN_REGEX, origin)
        ):
            return JSONResponse({"detail": "Forbidden origin"}, status_code=403)
        token = app.state.access_token
        if token and request.method != "OPTIONS":
            auth = request.headers.get("authorization", "")
            supplied = auth[7:] if auth.lower().startswith("bearer ") else request.query_params.get("token", "")
            if not hmac.compare_digest(supplied.encode(), token.encode()):
                return JSONResponse({"detail": "Access token required"}, status_code=401)
        return await call_next(request)

    # Added last so it wraps the checks above: refusals still carry CORS headers,
    # letting the reader tell "wrong key" apart from "engine unreachable".
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(ALLOWED_ORIGINS),
        allow_origin_regex=ALLOWED_ORIGIN_REGEX,
        allow_methods=["GET", "POST", "PUT", "OPTIONS"],
        allow_headers=["Content-Type", "If-None-Match", "Authorization"],
        expose_headers=["ETag"],
    )

    def get_db():
        return connect(app.state.db_path)

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    def _status() -> EngineStatusDTO:
        conn = get_db()
        try:
            counts = {
                str(r["state"]): int(r["c"])
                for r in conn.execute("SELECT state, COUNT(*) AS c FROM job GROUP BY state")
            }
        finally:
            conn.close()
        return EngineStatusDTO(
            worker_running=app.state.worker.running,
            local_only=app.state.local_only,
            providers=[
                ProviderInfoDTO(name=p.name, locality=p.locality)
                for p in configured_providers(app.state.local_only)
            ],
            queued_jobs=counts.get("queued", 0),
            running_jobs=counts.get("running", 0),
        )

    @app.get("/status", response_model=EngineStatusDTO)
    def engine_status() -> EngineStatusDTO:
        return _status()

    @app.put("/settings", response_model=EngineStatusDTO)
    def update_settings(body: SettingsUpdateDTO) -> EngineStatusDTO:
        app.state.local_only = body.local_only
        return _status()

    @app.get("/novels", response_model=list[NovelSummaryDTO])
    def list_novels() -> list[NovelSummaryDTO]:
        conn = get_db()
        try:
            rows = conn.execute(
                """
                SELECT
                    n.id, n.title, n.author, n.source_format,
                    COUNT(c.id) AS chapter_count,
                    COALESCE(p.position, 0) AS position,
                    COALESCE(p.furthest_finished, 0) AS furthest_finished
                FROM novel n
                LEFT JOIN chapter c ON c.novel_id = n.id
                LEFT JOIN progress p ON p.novel_id = n.id
                GROUP BY n.id
                ORDER BY n.created_at DESC
                """
            ).fetchall()
            return [NovelSummaryDTO(**dict(r)) for r in rows]
        finally:
            conn.close()

    @app.post("/novels", response_model=ImportNovelResponseDTO, status_code=201)
    async def upload_novel(file: UploadFile = File(...)) -> ImportNovelResponseDTO:
        filename = file.filename or "upload.txt"
        suffix = Path(filename).suffix.lower()
        if suffix not in (".epub", ".txt"):
            raise HTTPException(status_code=400, detail="Only .epub and .txt files are supported")

        tmp_path: Path | None = None
        conn = get_db()
        try:
            content = await file.read()
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
                tmp.write(content)
                tmp_path = Path(tmp.name)
            result = import_novel_file(conn, tmp_path, filename, index_now=False)
            if not result["deduplicated"]:
                # Search indexing is the slow part of an import: run it in the worker,
                # ahead of enrichment (Ask indexes on demand if it is asked first)
                enqueue_job(
                    conn,
                    dedupe_key=f"index:{result['id']}",
                    kind="index",
                    payload={"novel_id": result["id"]},
                    priority=-1,
                    requeue_done=True,
                )
            return ImportNovelResponseDTO(**result)
        except (ArchiveSecurityError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        finally:
            conn.close()
            if tmp_path and tmp_path.exists():
                tmp_path.unlink(missing_ok=True)

    @app.get("/novels/{novel_id}/chapters", response_model=list[ChapterMetaDTO])
    def list_chapters(novel_id: int) -> list[ChapterMetaDTO]:
        conn = get_db()
        try:
            rows = conn.execute(
                "SELECT id, ordinal, title FROM chapter WHERE novel_id = ? ORDER BY ordinal ASC",
                (novel_id,),
            ).fetchall()
            if not rows:
                raise HTTPException(status_code=404, detail="Novel not found or has no chapters")
            return [ChapterMetaDTO(**dict(r)) for r in rows]
        finally:
            conn.close()

    @app.get("/novels/{novel_id}/chapters/{ordinal}", response_model=CompiledChapterDTO)
    def read_chapter(
        novel_id: int,
        ordinal: int,
        response: Response,
        lookahead: bool = Query(default=True),
        if_none_match: str | None = Header(default=None),
    ):
        conn = get_db()
        try:
            doc, etag = get_or_compile_chapter(conn, novel_id, ordinal)
            if lookahead:
                schedule_lookahead(
                    conn,
                    novel_id=novel_id,
                    current_ordinal=ordinal,
                    total_chapters=int(doc["total_chapters"]),
                )
                # A model became available after this chapter was enriched by rules only:
                # run it again so the reader gets the upgrade.
                if doc.get("enrichment_tier") == "rules" and configured_providers(app.state.local_only):
                    enqueue_job(
                        conn,
                        dedupe_key=f"enrich:{novel_id}:{ordinal}",
                        kind="enrich",
                        payload={"novel_id": novel_id, "ordinal": ordinal},
                        priority=0,
                        requeue_done=True,
                    )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        finally:
            conn.close()

        response.headers["ETag"] = etag
        response.headers["Cache-Control"] = "no-cache"
        if if_none_match == etag:
            return Response(status_code=304, headers={"ETag": etag})
        return doc

    @app.get("/novels/{novel_id}/cast", response_model=CastResponseDTO)
    def get_cast(novel_id: int, at: int = Query(ge=0)) -> CastResponseDTO:
        conn = get_db()
        try:
            exists = conn.execute("SELECT 1 FROM novel WHERE id = ?", (novel_id,)).fetchone()
            if exists is None:
                raise HTTPException(status_code=404, detail="Novel not found")
            members = cast_at(conn, novel_id, at)
            return CastResponseDTO(
                novel_id=novel_id,
                at=at,
                members=[
                    CastMemberDTO(
                        canonical_id=m.canonical_id,
                        member_ids=list(m.member_ids),
                        display_name=m.display_name,
                        initials=m.initials,
                        hue_slot=m.hue_slot,
                        aliases=list(m.aliases),
                        traits=list(m.traits),
                        relations=list(m.relations),
                        reveals=[
                            RevealEvidenceDTO(
                                from_character_id=rv.from_character_id,
                                to_character_id=rv.to_character_id,
                                evidence_block=rv.evidence_block,
                                evidence_text=rv.evidence_text,
                                known_at=rv.known_at,
                                source=rv.source,
                            )
                            for rv in m.reveals
                        ],
                        first_seen_at=m.first_seen_at,
                        last_seen_at=m.last_seen_at,
                    )
                    for m in members
                ],
            )
        finally:
            conn.close()

    @app.get("/novels/{novel_id}/corrections", response_model=list[CorrectionDTO])
    def get_corrections(novel_id: int) -> list[CorrectionDTO]:
        conn = get_db()
        try:
            return [
                CorrectionDTO(
                    id=c.id,
                    novel_id=c.novel_id,
                    field=c.field,
                    value=c.value,
                    exact=c.exact,
                    prefix=c.prefix,
                    suffix=c.suffix,
                    status=c.status,
                )
                for c in list_corrections(conn, novel_id)
            ]
        finally:
            conn.close()

    @app.put("/novels/{novel_id}/corrections", response_model=CorrectionSavedDTO)
    def put_correction(novel_id: int, body: CorrectionInputDTO) -> CorrectionSavedDTO:
        conn = get_db()
        try:
            ch_row = conn.execute(
                "SELECT id, ordinal, canonical_text FROM chapter WHERE id = ? AND novel_id = ?",
                (body.chapter_id, novel_id),
            ).fetchone()
            if ch_row is None:
                raise HTTPException(status_code=404, detail="Chapter not found for novel")
            blk_row = conn.execute(
                "SELECT start, end FROM block WHERE id = ? AND chapter_id = ?",
                (body.block_id, body.chapter_id),
            ).fetchone()
            if blk_row is None:
                raise HTTPException(status_code=404, detail="Block not found in chapter")

            canonical = str(ch_row["canonical_text"])
            bs, be = int(blk_row["start"]), int(blk_row["end"])
            blk_text = canonical[bs:be]
            cp_start = _utf16_to_codepoint_index(blk_text, body.utf16_start)
            cp_end = _utf16_to_codepoint_index(blk_text, body.utf16_end)
            if cp_end <= cp_start:
                raise HTTPException(status_code=400, detail="Invalid correction span offsets")

            exact, prefix, suffix = capture_anchor(canonical, bs + cp_start, bs + cp_end)
            corr = save_correction(
                conn,
                novel_id=novel_id,
                field=body.field,
                value=body.value,
                exact=exact,
                prefix=prefix,
                suffix=suffix,
                status="attached",
            )
            result = compile_and_patch_chapter(
                conn,
                novel_id=novel_id,
                ordinal=int(ch_row["ordinal"]),
                provider_chain=None,
                broker=app.state.broker,
                force_recompile=True,
            )
            assert result.patch is not None
            return CorrectionSavedDTO(
                correction=CorrectionDTO(
                    id=corr.id,
                    novel_id=corr.novel_id,
                    field=corr.field,
                    value=corr.value,
                    exact=corr.exact,
                    prefix=corr.prefix,
                    suffix=corr.suffix,
                    status=corr.status,
                ),
                patch=ChapterPatchDTO(**result.patch),
            )
        finally:
            conn.close()

    @app.get("/novels/{novel_id}/events")
    async def stream_events(novel_id: int, request: Request):
        sub = app.state.broker.subscribe(novel_id)

        async def event_gen():
            try:
                yield ": connected\n\n"
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        event = sub.get_nowait()
                        yield f"event: {event.get('type', 'message')}\ndata: {json.dumps(event)}\n\n"
                    except stdlib_queue.Empty:
                        yield ": keepalive\n\n"
                        await asyncio.sleep(0.5)
            finally:
                app.state.broker.unsubscribe(novel_id, sub)

        return StreamingResponse(
            event_gen(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.put("/novels/{novel_id}/progress", response_model=ProgressDTO)
    def update_progress(novel_id: int, body: ProgressUpdateDTO) -> ProgressDTO:
        conn = get_db()
        try:
            row = conn.execute(
                "SELECT furthest_finished FROM progress WHERE novel_id = ?",
                (novel_id,),
            ).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Novel not found")

            current_furthest = int(row["furthest_finished"])
            new_furthest = current_furthest
            if body.finished_chapter is not None:
                finished_pos = (body.finished_chapter + 1) * 100_000 - 1
                new_furthest = max(current_furthest, finished_pos)

            with conn:
                conn.execute(
                    """
                    UPDATE progress
                    SET position = ?, furthest_finished = ?, updated_at = datetime('now')
                    WHERE novel_id = ?
                    """,
                    (body.position, new_furthest, novel_id),
                )
            return ProgressDTO(
                novel_id=novel_id,
                position=body.position,
                furthest_finished=new_furthest,
            )
        finally:
            conn.close()

    @app.get("/chapters/{chapter_id}/inspect", response_model=ChapterInspectDTO)
    def inspect_chapter(chapter_id: int) -> ChapterInspectDTO:
        conn = get_db()
        try:
            row = conn.execute(
                "SELECT novel_id, ordinal FROM chapter WHERE id = ?",
                (chapter_id,),
            ).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Chapter not found")
            doc, _ = get_or_compile_chapter(conn, int(row["novel_id"]), int(row["ordinal"]))
        finally:
            conn.close()

        items: list[SpanInspectDTO] = []
        q_id = 1
        for blk in doc["blocks"]:
            text = blk["text"]
            for s_idx, sp in enumerate(blk["spans"]):
                if sp["type"] != "speech":
                    continue
                if sp["source"] == "user":
                    reason = "User correction override"
                elif sp.get("continues_previous"):
                    reason = "Multi-paragraph quote continuation"
                elif sp.get("explicit_name"):
                    reason = f"{sp['source']} attribution ({sp['explicit_name']})"
                else:
                    reason = "Unattributed speech span (below threshold or no tag)"

                raw_u16 = text.encode("utf-16-le")
                quote_text = raw_u16[sp["start"] * 2 : sp["end"] * 2].decode("utf-16-le")
                items.append(
                    SpanInspectDTO(
                        q_id=q_id,
                        block_id=int(blk["block_id"]),
                        block_ordinal=int(blk["ordinal"]),
                        span_index=s_idx,
                        quote_text=quote_text,
                        speaker=sp.get("speaker"),
                        explicit_name=sp.get("explicit_name"),
                        score=float(sp["score"]),
                        source=sp["source"],
                        reason=reason,
                    )
                )
                q_id += 1

        return ChapterInspectDTO(
            chapter_id=chapter_id,
            novel_id=int(doc["novel_id"]),
            ordinal=int(doc["ordinal"]),
            enrichment_tier=doc["enrichment_tier"],
            items=items,
        )

    @app.post("/chapters/{chapter_id}/gold-labels", response_model=GoldLabelSavedDTO)
    def save_gold_label(chapter_id: int, body: GoldLabelInputDTO) -> GoldLabelSavedDTO:
        conn = get_db()
        try:
            row = conn.execute(
                "SELECT novel_id, ordinal FROM chapter WHERE id = ?",
                (chapter_id,),
            ).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Chapter not found")
        finally:
            conn.close()

        labels_file = Path(app.state.db_path).with_name("gold_labels.jsonl")
        record = {
            "novel_id": int(row["novel_id"]),
            "chapter_id": chapter_id,
            "ordinal": int(row["ordinal"]),
            **body.model_dump(),
        }
        with labels_file.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")

        total = sum(1 for _ in labels_file.open("r", encoding="utf-8"))
        return GoldLabelSavedDTO(saved=True, total_labeled=total)

    def _resolve_ask_provider(local_only: bool) -> AskAnswerProvider | None:
        if app.state.ask_provider is not None:
            return app.state.ask_provider
        if local_only:
            return None
        if get_api_key("groq"):
            return GroqAskProvider()
        return None

    @app.post("/novels/{novel_id}/ask", response_model=AskResponseDTO)
    def post_ask(novel_id: int, body: AskRequestDTO) -> AskResponseDTO:
        conn = get_db()
        try:
            exists = conn.execute("SELECT 1 FROM novel WHERE id = ?", (novel_id,)).fetchone()
            if exists is None:
                raise HTTPException(status_code=404, detail="Novel not found")
            result = ask_story(
                conn,
                novel_id=novel_id,
                question=body.question,
                at_position=body.at,
                provider=_resolve_ask_provider(body.local_only),
            )
            return AskResponseDTO(
                novel_id=novel_id,
                at=result.at,
                sentences=[
                    CitedSentenceDTO(text=s.text, block_ids=s.block_ids)
                    for s in result.sentences
                ],
                passages=[
                    RetrievedPassageDTO(
                        block_id=p.block_id,
                        chapter_ordinal=p.chapter_ordinal,
                        block_ordinal=p.block_ordinal,
                        position=p.position,
                        text=p.text,
                        score=p.score,
                    )
                    for p in result.passages
                ],
                passages_only=result.passages_only,
                dropped_sentences=result.dropped_sentences,
            )
        finally:
            conn.close()

    @app.get("/novels/{novel_id}/previously", response_model=AskResponseDTO)
    def get_previously(
        novel_id: int,
        at: int = Query(ge=0),
        local_only: bool = Query(default=False),
    ) -> AskResponseDTO:
        conn = get_db()
        try:
            exists = conn.execute("SELECT 1 FROM novel WHERE id = ?", (novel_id,)).fetchone()
            if exists is None:
                raise HTTPException(status_code=404, detail="Novel not found")
            result = build_previously(
                conn,
                novel_id=novel_id,
                at_position=at,
                provider=_resolve_ask_provider(local_only),
            )
            return AskResponseDTO(
                novel_id=novel_id,
                at=result.at,
                sentences=[
                    CitedSentenceDTO(text=s.text, block_ids=s.block_ids)
                    for s in result.sentences
                ],
                passages=[
                    RetrievedPassageDTO(
                        block_id=p.block_id,
                        chapter_ordinal=p.chapter_ordinal,
                        block_ordinal=p.block_ordinal,
                        position=p.position,
                        text=p.text,
                        score=p.score,
                    )
                    for p in result.passages
                ],
                passages_only=result.passages_only,
                dropped_sentences=result.dropped_sentences,
            )
        finally:
            conn.close()

    return app

app = create_app(start_worker=_env_flag("PANELPROSE_WORKER", True))
