# Changesets

Every pull request that changes the published package adds a changeset: run `npm run changeset`,
pick the bump (patch, minor or major) and describe the change for the changelog. Commit the
generated file with the change.

On `main`, the Release workflow (`.github/workflows/release.yml`) collects the changesets into a
"Version Packages" pull request that bumps `package.json` and writes `CHANGELOG.md`. Merging that
pull request is the release: once CI passes on `main`, `.github/workflows/publish.yml` publishes
the new version to npm, tags it and creates the GitHub release.

See https://changesets.dev for the full documentation.
