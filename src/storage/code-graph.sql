-- DevLoop CodeGraph SQLite Schema (v2)
-- Integrated into devloop.sqlite with WAL, FTS5, partial indexes, unique edge identity, and cascade foreign keys.

CREATE TABLE IF NOT EXISTS code_files (
    path TEXT PRIMARY KEY,
    content_hash TEXT NOT NULL,
    language TEXT NOT NULL,
    size INTEGER NOT NULL,
    modified_at INTEGER NOT NULL,
    indexed_at INTEGER NOT NULL,
    node_count INTEGER NOT NULL DEFAULT 0,
    errors TEXT,
    generated INTEGER NOT NULL DEFAULT 0,
    facts_json TEXT
);

CREATE TABLE IF NOT EXISTS code_nodes (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    qualified_name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    language TEXT NOT NULL,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    start_column INTEGER NOT NULL,
    end_column INTEGER NOT NULL,
    docstring TEXT,
    signature TEXT,
    visibility TEXT,
    is_exported INTEGER NOT NULL DEFAULT 0,
    is_async INTEGER NOT NULL DEFAULT 0,
    is_static INTEGER NOT NULL DEFAULT 0,
    is_abstract INTEGER NOT NULL DEFAULT 0,
    decorators TEXT,
    type_parameters TEXT,
    return_type TEXT,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (file_path) REFERENCES code_files(path) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS code_edges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    target TEXT NOT NULL,
    kind TEXT NOT NULL,
    metadata TEXT,
    line INTEGER,
    col INTEGER,
    provenance TEXT DEFAULT NULL,
    FOREIGN KEY (source) REFERENCES code_nodes(id) ON DELETE CASCADE,
    FOREIGN KEY (target) REFERENCES code_nodes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS unresolved_refs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_node_id TEXT NOT NULL,
    reference_name TEXT NOT NULL,
    reference_kind TEXT NOT NULL,
    line INTEGER NOT NULL,
    col INTEGER NOT NULL,
    candidates TEXT,
    file_path TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT 'unknown',
    status TEXT NOT NULL DEFAULT 'pending',
    name_tail TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (from_node_id) REFERENCES code_nodes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS object_members (
    id INTEGER PRIMARY KEY,
    owner TEXT NOT NULL UNIQUE,
    lines TEXT NOT NULL,
    names TEXT NOT NULL,
    FOREIGN KEY (owner) REFERENCES code_nodes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS name_segment_vocab (
    segment TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (segment, name)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS code_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

-- =============================================================================
-- Query Indexes
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_code_files_language ON code_files(language);
CREATE INDEX IF NOT EXISTS idx_code_files_modified_at ON code_files(modified_at);
CREATE INDEX IF NOT EXISTS idx_code_files_generated ON code_files(path) WHERE generated = 1;

CREATE INDEX IF NOT EXISTS idx_code_nodes_kind ON code_nodes(kind, file_path, start_line, id);
CREATE INDEX IF NOT EXISTS idx_code_nodes_name ON code_nodes(name);
CREATE INDEX IF NOT EXISTS idx_code_nodes_qualified_name ON code_nodes(qualified_name);
CREATE INDEX IF NOT EXISTS idx_code_nodes_file_path ON code_nodes(file_path);
CREATE INDEX IF NOT EXISTS idx_code_nodes_language ON code_nodes(language);
CREATE INDEX IF NOT EXISTS idx_code_nodes_file_line ON code_nodes(file_path, start_line);
CREATE INDEX IF NOT EXISTS idx_code_nodes_lower_name ON code_nodes(lower(name));

CREATE INDEX IF NOT EXISTS idx_code_edges_kind ON code_edges(kind);
CREATE INDEX IF NOT EXISTS idx_code_edges_source_kind ON code_edges(source, kind);
CREATE INDEX IF NOT EXISTS idx_code_edges_target_kind ON code_edges(target, kind);
CREATE INDEX IF NOT EXISTS idx_code_edges_provenance ON code_edges(provenance);
CREATE UNIQUE INDEX IF NOT EXISTS idx_edges_identity
    ON code_edges(source, target, kind, IFNULL(line, -1), IFNULL(col, -1));

CREATE INDEX IF NOT EXISTS idx_unresolved_from_node ON unresolved_refs(from_node_id);
CREATE INDEX IF NOT EXISTS idx_unresolved_name ON unresolved_refs(reference_name);
CREATE INDEX IF NOT EXISTS idx_unresolved_file_path ON unresolved_refs(file_path);
CREATE INDEX IF NOT EXISTS idx_unresolved_from_name ON unresolved_refs(from_node_id, reference_name);
CREATE INDEX IF NOT EXISTS idx_unresolved_status ON unresolved_refs(status);
CREATE INDEX IF NOT EXISTS idx_unresolved_failed_tail ON unresolved_refs(name_tail) WHERE status = 'failed';
CREATE INDEX IF NOT EXISTS idx_unresolved_failed_import_tail
    ON unresolved_refs(reference_kind, name_tail) WHERE status = 'failed' AND reference_kind = 'imports';
CREATE INDEX IF NOT EXISTS idx_unresolved_failed_import_name
    ON unresolved_refs(reference_kind, reference_name) WHERE status = 'failed' AND reference_kind = 'imports';
CREATE INDEX IF NOT EXISTS idx_unresolved_failed_module_name
    ON unresolved_refs(status, reference_name) WHERE status = 'failed' AND name_tail GLOB 'module:*';
CREATE INDEX IF NOT EXISTS idx_unresolved_failed_module_member
    ON unresolved_refs(status, substr(reference_name, length(rtrim(reference_name, replace(reference_name, '.', ''))) + 1))
    WHERE status = 'failed' AND name_tail GLOB 'module:*';

-- =============================================================================
-- FTS5 Dual-Track Indexes + Triggers
-- =============================================================================

CREATE VIRTUAL TABLE IF NOT EXISTS code_nodes_fts USING fts5(
    id,
    name,
    qualified_name,
    docstring,
    signature,
    content='code_nodes',
    content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS code_nodes_ai AFTER INSERT ON code_nodes BEGIN
    INSERT INTO code_nodes_fts(rowid, id, name, qualified_name, docstring, signature)
    VALUES (NEW.rowid, NEW.id, NEW.name, NEW.qualified_name, NEW.docstring, NEW.signature);
END;

CREATE TRIGGER IF NOT EXISTS code_nodes_ad AFTER DELETE ON code_nodes BEGIN
    INSERT INTO code_nodes_fts(code_nodes_fts, rowid, id, name, qualified_name, docstring, signature)
    VALUES ('delete', OLD.rowid, OLD.id, OLD.name, OLD.qualified_name, OLD.docstring, OLD.signature);
END;

CREATE TRIGGER IF NOT EXISTS code_nodes_au AFTER UPDATE ON code_nodes BEGIN
    INSERT INTO code_nodes_fts(code_nodes_fts, rowid, id, name, qualified_name, docstring, signature)
    VALUES ('delete', OLD.rowid, OLD.id, OLD.name, OLD.qualified_name, OLD.docstring, OLD.signature);
    INSERT INTO code_nodes_fts(rowid, id, name, qualified_name, docstring, signature)
    VALUES (NEW.rowid, NEW.id, NEW.name, NEW.qualified_name, NEW.docstring, NEW.signature);
END;

CREATE VIRTUAL TABLE IF NOT EXISTS object_members_fts USING fts5(
    names,
    content='object_members',
    content_rowid='id',
    detail=none,
    columnsize=0
);

CREATE TRIGGER IF NOT EXISTS object_members_ai AFTER INSERT ON object_members BEGIN
    INSERT INTO object_members_fts(rowid, names) VALUES (NEW.id, NEW.names);
END;

CREATE TRIGGER IF NOT EXISTS object_members_ad AFTER DELETE ON object_members BEGIN
    INSERT INTO object_members_fts(object_members_fts, rowid, names) VALUES ('delete', OLD.id, OLD.names);
END;
