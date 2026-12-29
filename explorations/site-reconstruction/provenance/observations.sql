-- Bind :revision to a tile or a support set. Starting at a whole Gaussian
-- tile lists training sources only. It cannot localize a capture to a splat.
WITH RECURSIVE inputs(id) AS (
    SELECT id FROM asset WHERE revision = :revision
    UNION
    SELECT d.input_id FROM inputs i JOIN dependency d ON d.output_id = i.id
    WHERE d.role IN ('member', 'pixels', 'training')
)
SELECT a.revision AS source, o.revision AS origin, c.revision AS claim,
       c.basis, c.source_text, c.precision, c.start_us, c.end_us,
       c.first_day, c.last_day, c.uncertainty_us
FROM inputs i
JOIN asset a ON a.id = i.id
JOIN origin o ON o.id = a.origin_id
LEFT JOIN current_claim c ON c.asset_id = a.id AND c.event = 'acquired'
WHERE o.kind IN ('visit', 'release')
ORDER BY source, claim;
