---
navTitle: Release guide
order: 6
---
# Releasing AIVEE

The `Build Flow` workflow validates pull requests targeting `dev` or `main` and
publishes package artifacts on pull requests, pushes to `dev`, and manual runs.
These preview artifacts go to npm and GitHub Packages. A push to `main` after
merging a release PR publishes the release versions and creates a GitHub Release
after both registries report success. Container publishing is disabled.

Development and CI use Bun 1.4.4 (`bun.lock`) and Biome. The `node-bun` profile
installs dependencies with `bun install --frozen-lockfile`, runs `bun run check`,
and runs `bun test` after FFmpeg is installed. That validate job is the required
test gate before merge. npm trusted publishing stays in place: the package job
still sets up Node.js and npm for the OIDC upload, packs with `bun pm pack` when
the package manager is Bun, and publishes the GitHub Packages copy with Bun.
`release-package-manager` is `bun`.

Build Flow Action v1.1.0 also validates the MDD documentation source on pull
requests and `dev` pushes, then publishes GitHub Pages from an eligible `main`
push. The site builds directly from the existing `docs/` directory through the
MDD `paths.contents` setting in `mdd/config.json`, so that Markdown remains the
canonical source. The reusable workflow call
grants `actions: write`, `pages: write`, and `id-token: write` for the Pages
artifact and deployment; existing release permissions remain for package
publishing. CodeQL and Gitleaks are disabled in this repository workflow, so
those scans are not part of its release evidence.

Build Flow's package step does not replace the validate job. Keep `bun test`
and `bun run check` as the CI gates, and use the real Chromium render-smoke
workflow for browser coverage.

## One-time setup

1. Configure npm trusted publishing for this GitHub repository and the
   `build-flow.yml` workflow. The workflow uses OIDC; no `NPM_TOKEN` secret is
   required.
2. Allow GitHub Actions to write packages. The workflow uses `GITHUB_TOKEN` to
   publish the GitHub Packages copy.

After setup, release promotion from `dev` to `main` runs the version, package,
and GitHub Release flow. Check both registries after the first automated release;
publishing to them is not atomic.
