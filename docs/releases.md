# Publish a release

> Also on the website: [seedsaas.com/docs/releases](https://seedsaas.com/docs/releases).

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

1. Switch to `main` and pull. The tag must point at a commit on `main`:

   ```sh
   git switch main && git pull --ff-only
   ```

2. Tag the release:

   ```sh
   git tag v1.2.3
   ```

3. Push the tag:

   ```sh
   git push origin v1.2.3
   ```

The pipeline refuses a tag whose commit is not on `main`. It publishes `<IMAGE_PREFIX>-base`,
`-api`, `-api-node`, `-api-bun`, `-spa`, `-mpa`, `-mpa-node` and `-mpa-bun`. The worker runs the
API image of its runtime. The release omits the admin image because the deploy host builds it
locally with [Compose](../infra/compose/compose.shared.yml).

A tag such as `v1.2.3-rc.1` publishes that tag only, never `latest`.

## Next

- [Deploy an update](deploy-updates.md)
- [The CI guide](woodpecker-ci-setup.md)
