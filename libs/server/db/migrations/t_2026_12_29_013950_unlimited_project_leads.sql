-- A zero or absent cap used to prevent starts. Keep those projects inactive until the owner
-- explicitly turns Live on under the new rules. Positive caps and existing stops stay intact.
UPDATE queue_projects q SET shadow = TRUE, updated_at = now()
WHERE NOT q.shadow AND NOT EXISTS (
    SELECT 1 FROM v_lead_limits l WHERE l.project = q.project AND l.max_leads > 0
);
