PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS novel (
    id              INTEGER PRIMARY KEY,
    title           TEXT NOT NULL,
    author          TEXT NOT NULL DEFAULT '',
    source_format   TEXT NOT NULL CHECK (source_format IN ('epub', 'txt')),
    source_sha256   TEXT NOT NULL UNIQUE,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS chapter (
    id                  INTEGER PRIMARY KEY,
    novel_id            INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
    ordinal             INTEGER NOT NULL,
    title               TEXT NOT NULL DEFAULT '',
    canonical_text      TEXT NOT NULL,
    text_sha256         TEXT NOT NULL,
    normaliser_version  INTEGER NOT NULL,
    UNIQUE (novel_id, ordinal)
);

CREATE TABLE IF NOT EXISTS block (
    id          INTEGER PRIMARY KEY,
    chapter_id  INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
    ordinal     INTEGER NOT NULL,
    start       INTEGER NOT NULL,
    end         INTEGER NOT NULL,
    is_italic   INTEGER NOT NULL DEFAULT 0 CHECK (is_italic IN (0, 1)),
    is_heading  INTEGER NOT NULL DEFAULT 0 CHECK (is_heading IN (0, 1)),
    is_hr       INTEGER NOT NULL DEFAULT 0 CHECK (is_hr IN (0, 1)),
    CHECK (start >= 0 AND end >= start),
    UNIQUE (chapter_id, ordinal)
);

CREATE TABLE IF NOT EXISTS character (
    id          INTEGER PRIMARY KEY,
    novel_id    INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
    hue_slot    INTEGER NOT NULL CHECK (hue_slot BETWEEN 0 AND 11),
    initials    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS character_fact (
    id                  INTEGER PRIMARY KEY,
    character_id        INTEGER NOT NULL REFERENCES character(id) ON DELETE CASCADE,
    kind                TEXT NOT NULL CHECK (kind IN ('name', 'alias', 'same_as', 'trait', 'relation')),
    value               TEXT NOT NULL,
    target_character_id INTEGER REFERENCES character(id) ON DELETE CASCADE,
    known_at            INTEGER NOT NULL, -- chapter_ordinal * 100000 + block_ordinal
    evidence_block      INTEGER NOT NULL REFERENCES block(id) ON DELETE CASCADE,
    evidence_text       TEXT NOT NULL,
    source              TEXT NOT NULL CHECK (source IN ('rule', 'model', 'user')),
    CHECK (
        (kind = 'same_as' AND target_character_id IS NOT NULL AND target_character_id != character_id)
        OR (kind != 'same_as' AND target_character_id IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS fact_by_position ON character_fact (character_id, known_at);
CREATE INDEX IF NOT EXISTS fact_by_known_at ON character_fact (known_at);

CREATE TABLE IF NOT EXISTS annotation_run (
    id              INTEGER PRIMARY KEY,
    chapter_id      INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
    model           TEXT NOT NULL,
    prompt_version  TEXT NOT NULL,
    registry_hash   TEXT NOT NULL,
    input_tokens    INTEGER NOT NULL DEFAULT 0,
    output_tokens   INTEGER NOT NULL DEFAULT 0,
    latency_ms      INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL CHECK (status IN ('ok', 'provisional', 'failed')),
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS span (
    id          INTEGER PRIMARY KEY,
    run_id      INTEGER NOT NULL REFERENCES annotation_run(id) ON DELETE CASCADE,
    block_id    INTEGER NOT NULL REFERENCES block(id) ON DELETE CASCADE,
    start       INTEGER NOT NULL,
    end         INTEGER NOT NULL,
    type        TEXT NOT NULL CHECK (type IN ('speech', 'thought', 'narration', 'system', 'document')),
    speaker_id  INTEGER REFERENCES character(id) ON DELETE SET NULL,
    score       REAL NOT NULL DEFAULT 1.0,
    source      TEXT NOT NULL CHECK (source IN ('rule', 'model', 'escalation', 'user')),
    CHECK (start >= 0 AND end > start)
);

CREATE INDEX IF NOT EXISTS span_by_run_block ON span (run_id, block_id, start);

CREATE TABLE IF NOT EXISTS scene (
    id          INTEGER PRIMARY KEY,
    run_id      INTEGER NOT NULL REFERENCES annotation_run(id) ON DELETE CASCADE,
    first_block INTEGER NOT NULL REFERENCES block(id) ON DELETE CASCADE,
    last_block  INTEGER NOT NULL REFERENCES block(id) ON DELETE CASCADE,
    mood        TEXT NOT NULL DEFAULT 'neutral',
    place_quote TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS correction (
    id          INTEGER PRIMARY KEY,
    novel_id    INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
    field       TEXT NOT NULL CHECK (field IN ('speaker', 'span_type')),
    value       TEXT NOT NULL,
    exact       TEXT NOT NULL,
    prefix      TEXT NOT NULL,
    suffix      TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'attached' CHECK (status IN ('attached', 'orphaned')),
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS compiled_chapter (
    chapter_id  INTEGER PRIMARY KEY REFERENCES chapter(id) ON DELETE CASCADE,
    version     INTEGER NOT NULL DEFAULT 1,
    doc_json    TEXT NOT NULL,
    etag        TEXT NOT NULL,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS job (
    id          INTEGER PRIMARY KEY,
    dedupe_key  TEXT NOT NULL UNIQUE,
    kind        TEXT NOT NULL,
    payload     TEXT NOT NULL,
    priority    INTEGER NOT NULL DEFAULT 10,
    state       TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    lease_until TEXT,
    attempts    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS progress (
    novel_id          INTEGER PRIMARY KEY REFERENCES novel(id) ON DELETE CASCADE,
    position          INTEGER NOT NULL DEFAULT 0,
    furthest_finished INTEGER NOT NULL DEFAULT 0,
    updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
