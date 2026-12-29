-- Fictional dates and identifiers. Digest labels stand in for actual file digests.
BEGIN;
INSERT INTO origin (id, revision, kind, agent, version, rights_ref, parameters_ref) VALUES
    (1, 'spring', 'visit', 'local camera', NULL, 'private', NULL),
    (2, 'autumn', 'visit', 'local camera', NULL, 'private', NULL),
    (3, 'release-7', 'release', 'fictional aerial survey', '7', 'example-terms', NULL),
    (4, 'solve-1', 'run', 'example reconstruction', '1.2', 'private', 'settings-1'),
    (5, 'mosaic-1', 'run', 'example mosaic', '2.0', 'private', 'settings-2'),
    (6, 'visibility-1', 'run', 'example attribution', '1.0', 'private', 'settings-3');

INSERT INTO asset (id, revision, origin_id, kind, format_version, digest, source_item) VALUES
    (1, 'photo-a', 1, 'photo', 1, 'bytes-a', 'item-a'),
    (2, 'clip-b', 2, 'video', 1, 'bytes-b', 'item-b'),
    (3, 'frame-b', 2, 'frame', 1, 'bytes-frame', NULL),
    (4, 'photo-c', 2, 'photo', 1, 'bytes-c', 'item-c'),
    (5, 'aerial', 3, 'orthophoto', 1, 'bytes-d', 'strip-14'),
    (6, 'training-views', 4, 'set', 1, NULL, NULL),
    (7, 'splat-v1', 4, 'gaussian-tile', 1, 'bytes-model', NULL),
    (8, 'west-views', 6, 'set', 1, NULL, NULL),
    (9, 'map-v1', 5, 'image-tile', 1, 'bytes-map', NULL),
    (10, 'splat-support', 6, 'splat-index-map', 1, 'bytes-index', NULL),
    (11, 'pixel-support', 6, 'pixel-mask', 1, 'bytes-mask', NULL);
INSERT INTO frame_clock VALUES (3, 2, 'video-0', 135000, 1, 90000);

INSERT INTO time_claim
    (revision, asset_id, event, basis, source_text, precision, start_us, end_us) VALUES
    ('a-exif', 1, 'acquired', 'camera with offset', '2025-04-01T08:00:00-04:00',
        'second', 1743508800000000, 1743508800000000),
    ('b-clock', 3, 'acquired', 'checked clock tie + PTS', '2025-10-01T12:00:01.5Z',
        'subsecond', 1759320001500000, 1759320001500000),
    ('c-unknown', 4, 'acquired', 'no camera date', NULL, 'unknown', NULL, NULL),
    ('train-end', 7, 'generated', 'trainer', '2026-01-01T00:00:00Z',
        'second', 1767225600000000, 1767225600000000);
INSERT INTO time_claim
    (revision, asset_id, event, basis, source_text, precision, first_day, last_day) VALUES
    ('flight', 5, 'acquired', 'flight log', '2023-05', 'month', '2023-05-01', '2023-05-31'),
    ('published', 5, 'published', 'release notes', '2024', 'year', '2024-01-01', '2024-12-31'),
    ('retrieved', 5, 'retrieved', 'local log', '2025-11-15', 'day', '2025-11-15', '2025-11-15');

INSERT INTO dependency VALUES
    (6, 'member', 1), (6, 'member', 3), (6, 'member', 4),
    (7, 'training', 6), (7, 'registration', 5),
    (8, 'member', 1), (8, 'member', 3),
    (9, 'pixels', 5), (9, 'pixels', 8);
INSERT INTO tile VALUES (7, 'fixed-grid-1', 2, '4/7'), (9, 'fixed-grid-1', 2, '4/7');
INSERT INTO support_map VALUES (10, 7), (11, 9);
INSERT INTO support_slot VALUES (10, 1, 8), (11, 1, 8);
COMMIT;
