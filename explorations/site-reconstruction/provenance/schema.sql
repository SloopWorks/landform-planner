-- Local reference catalog v1. One database per private profile and study.
-- Enable foreign keys on every connection. Create once in an empty database.
PRAGMA foreign_keys = ON;
BEGIN;
PRAGMA user_version = 1;

-- One visit, provider release or processing run can produce many assets.
CREATE TABLE origin (
    id INTEGER PRIMARY KEY,
    revision TEXT NOT NULL UNIQUE CHECK (length(revision) > 0),
    kind TEXT NOT NULL CHECK (kind IN ('visit', 'release', 'run', 'proposal', 'synthetic')),
    agent TEXT NOT NULL,             -- publisher, local source class or producer
    version TEXT,                    -- release, algorithm or model version
    rights_ref TEXT,
    parameters_ref TEXT
) STRICT;

-- Local ids are compact join keys. Revision keys survive an index rebuild.
-- Different revisions may have identical bytes and different histories.
CREATE TABLE asset (
    id INTEGER PRIMARY KEY,
    revision TEXT NOT NULL UNIQUE CHECK (length(revision) > 0),
    origin_id INTEGER NOT NULL REFERENCES origin,
    kind TEXT NOT NULL CHECK (length(kind) > 0),
    format_version INTEGER NOT NULL CHECK (format_version > 0),
    digest TEXT CHECK (length(digest) > 0), -- nullable for sets or unavailable sources
    source_item TEXT                 -- provider item key or private media reference
) STRICT;
CREATE INDEX asset_origin ON asset(origin_id, kind);
CREATE INDEX asset_bytes ON asset(digest) WHERE digest IS NOT NULL;
CREATE TRIGGER preserve_asset BEFORE UPDATE ON asset
BEGIN
    SELECT RAISE(ABORT, 'Append a new asset revision instead');
END;

-- A relative clock has no civil epoch. Keep exact ticks and rational seconds per tick.
CREATE TABLE frame_clock (
    frame_id INTEGER PRIMARY KEY REFERENCES asset,
    recording_id INTEGER NOT NULL REFERENCES asset,
    track TEXT NOT NULL CHECK (length(track) > 0),
    ticks INTEGER NOT NULL,
    seconds_num INTEGER NOT NULL CHECK (seconds_num > 0),
    seconds_den INTEGER NOT NULL CHECK (seconds_den > 0),
    CHECK (recording_id < frame_id)
) STRICT;
CREATE INDEX frames_by_recording ON frame_clock(recording_id, track, ticks);

-- Separate events and possibly conflicting claims. UTC bounds are inclusive
-- Unix microseconds. Equal bounds denote an instant. Keep the original
-- date-only or unzoned clock text even when no UTC conversion is justified.
CREATE TABLE time_claim (
    id INTEGER PRIMARY KEY,
    revision TEXT NOT NULL UNIQUE CHECK (length(revision) > 0),
    asset_id INTEGER NOT NULL REFERENCES asset,
    event TEXT NOT NULL CHECK (event IN
        ('acquired', 'nominal', 'published', 'retrieved', 'imported', 'generated')),
    basis TEXT NOT NULL CHECK (length(basis) > 0),
    source_text TEXT,
    precision TEXT NOT NULL CHECK (precision IN
        ('unknown', 'year', 'month', 'day', 'hour', 'minute', 'second', 'subsecond', 'interval')),
    start_us INTEGER,
    end_us INTEGER,
    first_day TEXT,                  -- civil search bounds without a UTC offset
    last_day TEXT,
    uncertainty_us INTEGER CHECK (uncertainty_us >= 0),
    supersedes INTEGER,
    CHECK (precision = 'unknown' OR length(trim(coalesce(source_text, ''))) > 0),
    CHECK (
        (precision = 'unknown' AND start_us IS NULL AND end_us IS NULL
            AND first_day IS NULL AND last_day IS NULL AND uncertainty_us IS NULL)
        OR (precision <> 'unknown' AND start_us IS NOT NULL AND end_us IS NOT NULL
            AND start_us <= end_us AND first_day IS NULL AND last_day IS NULL)
        OR (precision <> 'unknown' AND start_us IS NULL AND end_us IS NULL
            AND first_day IS NOT NULL AND last_day IS NOT NULL AND first_day <= last_day
            AND date(first_day, '+0 days') IS first_day AND date(last_day, '+0 days') IS last_day)
    ),
    CHECK (supersedes < id),
    UNIQUE (asset_id, event, id),
    FOREIGN KEY (asset_id, event, supersedes) REFERENCES time_claim(asset_id, event, id)
) STRICT;
CREATE INDEX claim_clock ON time_claim(event, start_us, end_us) WHERE start_us IS NOT NULL;
CREATE INDEX claim_calendar ON time_claim(event, first_day, last_day) WHERE first_day IS NOT NULL;
CREATE INDEX claim_previous ON time_claim(supersedes) WHERE supersedes IS NOT NULL;

CREATE TRIGGER preserve_claim BEFORE UPDATE ON time_claim
BEGIN
    SELECT RAISE(ABORT, 'Append a new date claim instead');
END;

CREATE TRIGGER acquisition_is_source_only BEFORE INSERT ON time_claim
WHEN NEW.event = 'acquired' AND EXISTS (
    SELECT 1 FROM asset a JOIN origin o ON a.origin_id = o.id
    WHERE a.id = NEW.asset_id AND o.kind NOT IN ('visit', 'release')
)
BEGIN
    SELECT RAISE(ABORT, 'Acquisition requires a source observation');
END;

-- Keep competing claims. A correction explicitly replaces only its predecessor.
CREATE VIEW current_claim AS
SELECT c.* FROM time_claim c
WHERE NOT EXISTS (SELECT 1 FROM time_claim later WHERE later.supersedes = c.id);

-- Insert inputs first. Strictly decreasing ids along every path rule out cycles.
-- A reusable set is an asset with member edges. Keep training, support,
-- validation and registration roles separate.
CREATE TABLE dependency (
    output_id INTEGER NOT NULL REFERENCES asset,
    role TEXT NOT NULL CHECK (length(role) > 0),
    input_id INTEGER NOT NULL REFERENCES asset,
    PRIMARY KEY (output_id, role, input_id),
    CHECK (input_id < output_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX dependency_reverse ON dependency(input_id, role, output_id);

-- Only computations that actually read a date pin that particular assertion.
CREATE TABLE time_input (
    output_id INTEGER NOT NULL REFERENCES asset,
    claim_id INTEGER NOT NULL REFERENCES time_claim,
    PRIMARY KEY (output_id, claim_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX outputs_by_claim ON time_input(claim_id);

-- Many immutable revisions may cover the same cell. The grid revision fixes
-- the survey frame, origin and cell addressing scheme, including 3D if needed.
CREATE TABLE tile (
    asset_id INTEGER PRIMARY KEY REFERENCES asset,
    grid_revision TEXT NOT NULL,
    level INTEGER NOT NULL CHECK (level >= 0),
    cell TEXT NOT NULL
) STRICT;
CREATE INDEX tile_location ON tile(grid_revision, level, cell, asset_id);

-- Optional external pixel mask or splat-index buffer. Each nonzero slot
-- selects a set of observations. Slot zero is reserved for unknown support.
-- A new map can be attached later without touching the target or other maps.
CREATE TABLE support_map (
    map_id INTEGER PRIMARY KEY REFERENCES asset,
    target_id INTEGER NOT NULL REFERENCES asset,
    CHECK (target_id < map_id)
) STRICT;
CREATE INDEX maps_by_target ON support_map(target_id);
CREATE TRIGGER map_requires_bytes BEFORE INSERT ON support_map
WHEN (SELECT digest FROM asset WHERE id = NEW.map_id) IS NULL
  OR (SELECT digest FROM asset WHERE id = NEW.target_id) IS NULL
BEGIN
    SELECT RAISE(ABORT, 'Identify the exact map and target bytes');
END;
CREATE TABLE support_slot (
    map_id INTEGER NOT NULL REFERENCES support_map,
    slot INTEGER NOT NULL CHECK (slot > 0),
    set_id INTEGER NOT NULL REFERENCES asset,
    PRIMARY KEY (map_id, slot),
    CHECK (set_id < map_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX slots_by_set ON support_slot(set_id, map_id);
COMMIT;
