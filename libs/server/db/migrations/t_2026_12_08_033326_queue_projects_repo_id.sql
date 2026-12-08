-- https://github.com/spy4x/issuemill/issues/1073: a project is keyed by its repository's GitHub id,
-- which a rename keeps, so refs under GitHub's new name come under the registered project's name
-- (libs/server/engine-queue/aliases.ts, docs/engine-queue.md "Renamed repositories"). The tick
-- fills the id on its first read; NULL until then.
ALTER TABLE queue_projects
    ADD COLUMN repo_id BIGINT;

-- `ringmaster-next` was a second registration of the `ringmaster` repository. Its row goes; a
-- mirrored `engine_projects` row keeps it registered as a shadow project, an alias of `ringmaster`.
DELETE FROM queue_projects WHERE project = 'ringmaster-next';
