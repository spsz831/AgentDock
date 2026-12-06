# Release Guide

This project follows a simple semver process:

- `1.x.y` PATCH: backward-compatible bug fixes only.
- `1.x.0` MINOR: a completed feature batch (new adapters, semantic capabilities, probes).
- `2.0.0` once a breaking change to the CLI surface or package format is unavoidable.

Feature work accumulates under `CHANGELOG.md` → `[Unreleased]` and ships as one MINOR release; do not cut `1.x.y` PATCH releases just for documentation or verification updates.

## Pre-release Checklist

1. Ensure the working tree is clean and CI is green on `master`.
2. Run:
   - `npm run build`
   - `npm test`
3. Verify key smoke paths:
   - `npm run cli -- validate --help`
   - `npm run cli -- scan --agent claude --root ~ --out ./scan-out`
   - `npm run cli -- doctor --from-scan ./scan-out/agentdock.scan.yml`
4. Update `CHANGELOG.md`: move `[Unreleased]` entries under the target version with the release date.
5. Confirm the three version sources agree: git tag `vX.Y.Z`、`package.json`、`CHANGELOG.md`.

## Cut a Minor Release (example: 1.6.0)

1. Bump version and create the tag:
   - `npm version minor -m "chore(release): v%s"`
2. Push commits and tag:
   - `git push`
   - `git push --tags`
3. The `Publish` workflow verifies tag ↔ `package.json`, runs tests, and publishes with provenance.
4. Create the GitHub Release manually for the tag and mark it Latest; keep release notes aligned with the CHANGELOG section.
5. Verify npm: `npm view agentdock-cli version`.

## Release Notes Template

- Summary:
  - What changed for users.
- Compatibility:
  - Manifest compatibility impact.
  - JSON protocol compatibility impact.
- Validation:
  - `build` / `test` result.
  - Optional smoke command output summary.

## Commit Grouping Script

Command:

- `npm run release:commits -- --from <from-ref> --to <to-ref> --file <draft-file>`

Notes:

- `--from` is required and is treated as exclusive boundary in `from..to`.
- `--to` defaults to `HEAD`.
- Commit grouping is based on conventional prefixes (`feat`, `fix`, `refactor`, `test`, `docs`, `chore`).
- The target draft file must contain:
  - `<!-- commits:auto:start -->`
  - `<!-- commits:auto:end -->`
