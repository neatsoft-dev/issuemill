-- The daily product review (docs/engine-review.md): the projects whose review is switched on. A
-- project with a row gets one read-only review run a day; switching it off deletes the row. What
-- the review reads is set in the project's own checkout, not here.
CREATE TABLE project_reviews (
    project TEXT PRIMARY KEY,
    -- The id of the account that switched it on: switching needs a person.
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
