# Publish a release

How a version tag publishes your product's images to Docker Hub.

**You need** the release pipeline set up as [the CI guide](woodpecker-ci-setup.md#releases) says,
and `IMAGE_PREFIX` set in [`.woodpecker/release.yml`](../.woodpecker/release.yml).

## Before the first release

Keep `<IMAGE_PREFIX>-base` public: the release pipeline pulls it without a login, and it holds
Deno, the system packages and the installed dependencies, not the source tree. Create it as public
before the first tag, or leave the account's default visibility public: a base repository created
as private fails the builds that pull it.

The other images hold the built product or its source tree. Create `-api`, `-api-node`,
`-api-bun`, `-spa`, `-mpa`, `-mpa-node` and `-mpa-bun` as private before the first tag. The
pipeline's `check-private` step stops the release when one of them is missing or public. Remove
that step only when the product is open source.

## Releases

Before tagging a release, the release-preparation run checks `deno task i18n:pending --strict`,
runs the translation pass (one language per translator, `deno task i18n:stamp <language>`), merges
that translation pass as its own pull request to `main`, and only then creates and pushes the
version tag.

1. Switch to `main` and pull. The tag must point at a commit on `main`:

   ```sh
   git switch main && git pull --ff-only
   ```

2. Confirm no translations are pending:

   ```sh
   deno task i18n:pending --strict
   ```

3. Tag the release:

   ```sh
   git tag v1.2.3
   ```

4. Push the tag:

   ```sh
   git push origin v1.2.3
   ```

The pipeline refuses a tag whose commit is not on `main`. Its `translations` step also runs
`deno task i18n:pending --strict` on every version tag and refuses to publish while pending
translations remain.

For an urgent security or data-loss release, bypass the pending-translation gate with an annotated
tag whose body includes a `skip-translations: <reason>` line:

```sh
git tag -a v1.2.3 -m "skip-translations: fix #123"
git push origin v1.2.3
```

Broken translations (empty text, mismatched placeholders, tags, or plurals) still fail `check` even
when pending translations are skipped.

It publishes `<IMAGE_PREFIX>-base`,
`-api`, `-api-node`, `-api-bun`, `-spa`, `-mpa`, `-mpa-node` and `-mpa-bun`. The worker runs the
API image of its runtime. The release omits the admin image because the deploy host builds it
locally with [Compose](../infra/compose/compose.shared.yml).

A tag such as `v1.2.3-rc.1` publishes that tag only, never `latest`.

## Next

- [Deploy an update](deploy-updates.md)
- [The CI guide](woodpecker-ci-setup.md)
