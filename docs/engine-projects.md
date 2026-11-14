# Add a project

"Add project" registers one of the owner's GitHub repositories as a project in this instance. A
new project starts with lead limit 0, so the lead plans and starts nothing there until its limit
is raised.

**You need:** an account with the operator role or higher, its second factor, and a checkout of
the repository in the homelab's code folder that the [engine mirror](engine-mirror.md#checkouts)
has seen.

## Where it is

| Where                                  | What                                                                |
| -------------------------------------- | ------------------------------------------------------------------- |
| SPA, `/projects/new`                   | The page: one field, the repository name.                           |
| [Projects](projects-page.md)           | "Add project", its primary action; `c` opens it too.                |
| Command palette                        | "Add project", also found by `register`, `new project` and `repo`.  |
| `GET /api/engine/projects/:name/check` | The page's check as you type: `{ name, state }`.                    |
| `POST /api/engine/projects`            | The add, with `{ "name": "financy" }`: 201 `{ name, repo }`.        |

Anyone below operator gets 404 from both routes, and the page sends them home. The add takes the
same-origin check every signed-in write takes: a request from another site, or without the
session cookie, is refused and writes nothing.

## What it checks

The name is the repository's name only, the owner `spy4x` is fixed: letters, digits, dots, dashes
and underscores, up to 100 characters, not starting with a dot or a dash. The answers, in order:

| Answer                                   | Code                  | When                                               |
| ---------------------------------------- | --------------------- | -------------------------------------------------- |
| 400                                      | `PROJECT_NAME_INVALID` | The body is not exactly `{ name }` with such a name. |
| 409                                      | `PROJECT_EXISTS`       | The old engine's registry or this one has it.      |
| 400                                      | `PROJECT_NO_CHECKOUT`  | The mirror's last pass saw no checkout of it.      |
| 201                                      |                        | Added.                                             |

The page says an invalid name at once, as it is typed, and a name that is a project already once
typing pauses. It says a missing checkout only on submit.

## What it writes

One transaction writes the row in `projects_added` (`name`, `repo` as `spy4x/<name>`, who added
it and when), an `audit_events` row of kind `project.added` with the name and the repository in
`details`, and an engine change notification, so open dashboards read their data again
([engine-mirror.md](engine-mirror.md#change-notifications)). Two adds of the same name take one
lock, and the second answers 409.

It never writes the mirrored `engine_projects` or `engine_project_limits`, which the mirror
overwrites, nor the old engine's file. A project with no row in `engine_project_limits` has lead
limit 0. The dispatcher, the queue mirror and the waiting list read only `engine_projects`, so they
do nothing for an added project; Now and the project's page list it, since they read
`projects_added` too.

A demo server has no checkouts, so it refuses every name there ([demo.md](demo.md)).

## Next

- [Now and a project's page](engine-overview.md): where the new project shows.
- [Mirror the old engine's data](engine-mirror.md#checkouts): how the checkouts are recorded.
