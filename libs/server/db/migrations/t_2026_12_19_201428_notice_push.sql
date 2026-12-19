ALTER TABLE pushes
    DROP CONSTRAINT pushes_kind_check,
    ADD CONSTRAINT pushes_kind_check CHECK (kind BETWEEN 1 AND 6),
    ADD COLUMN notice_title_hash TEXT;
