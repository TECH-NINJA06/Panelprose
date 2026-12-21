PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS block_search (
    block_id        INTEGER PRIMARY KEY REFERENCES block(id) ON DELETE CASCADE,
    novel_id        INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
    chapter_id      INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
    chapter_ordinal INTEGER NOT NULL,
    block_ordinal   INTEGER NOT NULL,
    position        INTEGER NOT NULL,
    text            TEXT NOT NULL,
    embedding       BLOB
);

CREATE INDEX IF NOT EXISTS idx_block_search_pos
    ON block_search (novel_id, position);

CREATE VIRTUAL TABLE IF NOT EXISTS block_fts USING fts5(
    text,
    content='block_search',
    content_rowid='block_id',
    tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS block_search_ai AFTER INSERT ON block_search BEGIN
    INSERT INTO block_fts(rowid, text) VALUES (new.block_id, new.text);
END;

CREATE TRIGGER IF NOT EXISTS block_search_ad AFTER DELETE ON block_search BEGIN
    INSERT INTO block_fts(block_fts, rowid, text)
    VALUES ('delete', old.block_id, old.text);
END;

CREATE TRIGGER IF NOT EXISTS block_search_au AFTER UPDATE OF text ON block_search BEGIN
    INSERT INTO block_fts(block_fts, rowid, text)
    VALUES ('delete', old.block_id, old.text);
    INSERT INTO block_fts(rowid, text) VALUES (new.block_id, new.text);
END;
