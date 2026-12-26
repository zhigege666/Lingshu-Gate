# Release artifacts

[简体中文](zh-CN/releases.md) · [Documentation index](README.md)

Lingshu Gate release automation produces directly runnable native packages, a Docker Compose deployment bundle, and tagged-release offline Core images. Every published asset is covered by `SHA256SUMS` and a repository build-provenance attestation.

The current source version is `0.5.18`. This release adds optional [container updates](release-updates.md), refines the Console and updates the telemetry exporter. Runtime reporting, Python metadata, CLI and archive names use `src/lingshu_gate/_version.py`. See the [bilingual release notes](../packaging/release-notes.md) and [configuration](configuration.md).

## Upgrading to 0.5.18

Stop Gate and [back up](deployment.md#backup) the database, full data directory, configuration and keys together. Start a single Core. SQLite migration `0029_container_update` adds a nullable next check time to the update settings and preserves the existing proxy. Automatic updates start disabled. Verify `/readyz` and the account menu. Restore the previous image or binary with its matching backup if rollback is required. Complete any missing earlier migration steps below.

## Upgrading to 0.5.17

1. Check for conflicts with the reserved names `gate_skill_search` and `gate_skill_read` in the [MCP gateway](mcp-gateway.md). Stop Gate and take a [consistent backup](deployment.md#backup) of the SQLite database, complete data directory, configuration and keys. Record the previous version and image digest or native package. Protect backups as private data.
2. Start one Core. Migration `0028_skills` adds empty tables for skills, versions, files and assignments. Existing authorizations receive no skills. Uploaded files and old versions subsequently become part of the database and its backups.
3. Check readiness and the running version. With a sample skill and a dedicated business authorization, verify that the two skill tools appear only after assignment and that revocation blocks the next read. Cached descriptions may require a client refresh.
4. To roll back, stop Core, preserve the failed state and restore the previous application and its matching pre-upgrade backup together. Reconcile newer grants, revocations and uploads before reopening access. The older version lacks skill controls and the new log filtering.

Earlier pending migrations include `0027_node_links`, `0026_gate_token_recovery`, `0025_gate_release_updates` and `0024_business_credentials`. Upgrades from before 0.5.0 also apply `0022_tool_preferences` and `0023_tool_argument_policy`. Include `<data-dir>/api-token-recovery.key` in backups once recoverable tokens are created. Back up the database, configuration and all credential keys together. Business-account ciphertext is stored in the Gate database. Its key is `<data-dir>/business-credentials/credential.key` and must be included once business credentials are used. The remote browser vault has its own key and lifecycle. Binaries from before 0.5.0 do not enforce argument policies. Binaries from before 0.5.2 do not enforce managed-browser restrictions. See [business credentials](business-credentials.md) for dedicated-instance requirements, target compatibility checks and separate cleanup operations.

The source Console also includes the card-based tool catalog with deployment-specific MCP filtering, effective access badges, and direct selection in the invocation editor. Tool discovery adds the request-local `metadata.gate_access` display snapshot described in [operations](operations.md#tool-catalog). Policy, discovery-preference and business-account storage share the consistent-backup requirement above.

## Upgrading nodes for linking

Upgrade each participating Gate before pairing. Migration `0027_node_links` creates empty tables and leaves sharing off. Include the local `<data-dir>/node-identity.key` in backups after saving the node identity for the first time. Back up each node separately. Before rolling back, disable the links and restore the application, database, configuration and keys from a consistent pre-upgrade backup to keep authorization state in sync.

## Source publication reentry checks

The publication job prepares the title and bilingual notes from its checked-out source, including the exact container digest and Docker Hub mirror reference. Both an existing immutable release and a newly created release must match that title and complete body; only terminal line endings are normalized. The exact eleven-asset set and every asset's bytes remain required.

Every asset's provenance is verified before container promotion, mirroring, signing or release creation. Verification requires the repository, workflow certificate identity, exact signer and source revisions, source tag, hosted runner and a trusted timestamp; see the [GitHub CLI verification options](https://cli.github.com/manual/gh_attestation_verify). An existing immutable release is checked with its original attestations. Its publication job skips promotion, registry login, mirroring, signing, new attestations, release creation and the stable `latest` update.

These source changes are extracted from the reviewed historical recovery work without its fixed v0.4.5 source override. Those reentry checks do not modify a published tag or release. Synthetic regression tests exercise text mismatch, exact asset bytes, proof failure and timestamp rejection; they do not constitute a new formal publication.

## 0.3.1 security and release recovery

This source requires PyJWT 2.14.0 or later and locks PyJWT to 2.15.1, including the fix for CVE-2026-102268. The pip requirements export is regenerated from the same uv lock file. Existing RS256-only verification and default-disabled external authentication remain unchanged.

The failed `v0.3.0` tag is retained at its original revision. The corrected source uses a new `v0.3.1` tag; neither a version change nor tag creation alone means release assets have passed validation or been published.

## Artifact matrix

External HTTP tool calls retain their existing recovery: they recover an expired MCP session with one handshake and discovery attempt. Only published read-only calls with unchanged tool metadata are retried once; other calls receive actionable structured errors. Failed recovery is reflected in runtime health. This is request-driven recovery, not periodic monitoring or an external process restart; deploying the updated source is required.

| Target | Asset | Build architecture |
|---|---|---|
| Linux x86-64 | `lingshu-gate-v<version>-linux-x86_64.tar.gz` | Ubuntu x86-64 |
| Linux ARM64 | `lingshu-gate-v<version>-linux-aarch64.tar.gz` | Ubuntu ARM64 |
| Windows x86-64 | `lingshu-gate-v<version>-windows-x86_64.zip` | Windows x86-64 |
| macOS x86-64 | `lingshu-gate-v<version>-macos-x86_64.tar.gz` | macOS Intel |
| macOS ARM64 | `lingshu-gate-v<version>-macos-arm64.tar.gz` | macOS Apple silicon |
| Docker Compose | `lingshu-gate-v<version>-docker-compose.tar.gz` | Platform-neutral deployment files |
| Offline Core amd64 | `lingshu-gate-v<version>-docker-core-linux-amd64.tar.gz` | Tagged releases only |
| Offline Core arm64 | `lingshu-gate-v<version>-docker-core-linux-arm64.tar.gz` | Tagged releases only |
| Application SBOM | `lingshu-gate-v<version>-application-sbom.spdx.json` | Tagged releases only |
| Container image reference | `lingshu-gate-v<version>-container-image.txt` | Tagged releases only; exact published image digest |

Do not run an archive built for a different operating system or CPU architecture.

## MCP protocol compatibility

Gate supports `initialize` alongside `2026-07-28` discovery on the same `/mcp` endpoint. Client and downstream connections select their protocol versions independently. Existing bearer tokens, grants, and external data directories are retained. See the [connection contract](mcp-gateway.md#connection-contract).

Downstream HTTP and stdio negotiate automatically when `transport.protocol_version` is omitted or `auto`: prefer `2026-07-28`, then attempt initialization only after a recognized protocol rejection. Explicit `2025-03-26`, `2025-06-18`, `2025-11-25`, and `2026-07-28` values select the initial protocol without discovery fallback; initialization may negotiate another supported version. Downstream stdio also supports `2024-11-05`. These rules apply to every configured service without rewriting its manifest.

## Native package contents

Preserve the service environment, configuration directory, data directory, and credential keys when switching the executable. For an operator-built upgrade, verify the `BUILD-INFO.json` source revision, test both protocol paths, and retain the previous package for rollback. For uncommitted operator builds, record the dirty source inventory and its digest alongside the base revision; the revision alone does not identify the package.

The Console includes Ant Design and its icon library, resolved by `web/package-lock.json`. It remains a static client served by Gate; no additional frontend application server is required in a release package. Before packaging a Console update, verify the service directory, detail-section loading, dark/light themes, Chinese/English labels, and the existing authorization controls. Include the new frontend dependency licenses in the generated release inventory.

Each native archive contains one top-level directory and:

- the `lingshu-gate` executable (`lingshu-gate.exe` on Windows) with its bundled runtime files;
- `start.sh` or `start.cmd`;
- `lingshu-gate.env.example`;
- empty `data`, `config/mcp.d`, and `workspace` directories;
- paired READMEs, changelogs and security policies; public `docs/` and `examples/` trees, bilingual release notes and the Project Delivery Skill;
- `LICENSE`, `NOTICE` and `THIRD_PARTY_NOTICES.md`;
- `SBOM.spdx.json` using SPDX 2.3 and covering the bundled Python runtime plus the Console production dependency closure;
- `BUILD-INFO.json` with version, target, source revision, normalized build time, builder versions, and a file digest manifest.

The launcher selects package-local writable directories and then starts Gate. Direct executable use follows normal `LINGSHU_GATE_*` configuration.

The package includes Gate's application runtime, not every downstream project toolchain. Managed projects must find their required interpreters, package managers, and container engine on the host; run preflight before confirming execution.

The SBOM is an inventory, not a vulnerability verdict. Evaluate it against the policy and advisory data used by your deployment environment.

## Verify a download

Download the chosen asset and `SHA256SUMS` into the same directory before extraction.

Linux:

```bash
asset='lingshu-gate-v<version>-linux-x86_64.tar.gz'
awk -v asset="$asset" '$2 == asset {print; n++} END {if (n != 1) exit 1}' SHA256SUMS > SHA256SUMS.selected &&
sha256sum --check SHA256SUMS.selected
```

macOS:

```bash
asset='lingshu-gate-v<version>-macos-arm64.tar.gz'
awk -v asset="$asset" '$2 == asset {print; n++} END {if (n != 1) exit 1}' SHA256SUMS > SHA256SUMS.selected &&
shasum --algorithm 256 --check SHA256SUMS.selected
```

Windows PowerShell:

```powershell
$Asset = "lingshu-gate-v<version>-windows-x86_64.zip"
$Lines = @(Get-Content SHA256SUMS | Where-Object { $_ -match "  $([Regex]::Escape($Asset))$" })
if ($Lines.Count -ne 1) { throw "Expected exactly one checksum entry" }
$Expected = ($Lines[0] -split "\s+")[0].ToLowerInvariant()
$Actual = (Get-FileHash -Algorithm SHA256 $Asset).Hash.ToLowerInvariant()
if ($Actual -ne $Expected) { throw "Checksum mismatch" }
```

An exact file-name match prevents verifying the digest for a different asset. A missing, duplicated or mismatched line is a hard failure. Stop before extraction if verification fails.

As an additional source check, use a current GitHub CLI:

```bash
gh attestation verify <asset> --repo zhigege666/Lingshu-Gate
gh attestation verify SHA256SUMS --repo zhigege666/Lingshu-Gate
```

Checksum verification proves byte integrity against the release manifest. Attestation verification binds the asset to the repository workflow identity. Use both for production deployment.

## Start a native package

After successful verification:

```bash
tar -xzf lingshu-gate-v<version>-linux-x86_64.tar.gz
cd lingshu-gate-v<version>-linux-x86_64
./start.sh
```

Windows:

```powershell
$Destination = "release"
Expand-Archive -Path lingshu-gate-v<version>-windows-x86_64.zip -DestinationPath $Destination
Set-Location "$Destination\lingshu-gate-v<version>-windows-x86_64"
.\start.cmd
```

Open <http://127.0.0.1:8000/>, read the one-time credentials locally from `data/initial-admin-credentials.json`, change the password, and sign in again. The generated file is removed and the old session is invalidated. Each native archive has its own paired start pages; see [getting started](getting-started.md).

The workflow does not apply platform code signing or macOS notarization. Operating-system reputation prompts may therefore appear. Verify the checksum and attestation, inspect the release record, and follow your organization's approved execution policy; do not disable system-wide protections.

## Compose bundle

The archive includes package-specific English/Chinese READMEs. For a local released-image trial, copy `.env.quickstart.example` to `.env.quickstart` and explicitly select `-f compose.quickstart.yaml` with that env file. See [getting started](getting-started.md). This path uses independent trial volumes, authentication and loopback HTTP; it needs no source build or production bootstrap file.

For production, after verification and extraction:

1. read the bundled `DEPLOYMENT.md` or `DEPLOYMENT.zh-CN.md`;
2. copy `.env.example` to `.env`;
3. set a digest-pinned `LINGSHU_GATE_IMAGE`;
4. configure `LINGSHU_GATE_BOOTSTRAP_ADMIN_USERNAME` and a protected `LINGSHU_GATE_BOOTSTRAP_PASSWORD_FILE`;
5. review workspace and proxy values;
6. run `docker compose config --quiet`;
7. start the Core service and verify `/readyz`.

The Compose bundle contains `SBOM.spdx.json`, `BUILD-INFO.json`, and the legal/documentation files used for that release.

## Offline Core image

Tagged releases record the exact promoted registry image and digest in `lingshu-gate-v<version>-container-image.txt`. They can also be deployed without pulling the image from a registry:

```bash
gunzip -c lingshu-gate-v<version>-docker-core-linux-amd64.tar.gz | docker load
```

The loaded tag is:

```text
ghcr.io/zhigege666/lingshu-gate:<version>-amd64-offline
```

Use the `arm64` asset and tag on ARM64. Point `LINGSHU_GATE_IMAGE` at the loaded tag and keep the archive checksum and attestation result with the deployment record. Verify and retain `lingshu-gate-v<version>-application-sbom.spdx.json` as the Gate application dependency inventory. It covers the Python application runtime dependency closure and bundled Console production dependencies, not operating-system or container layers; the published container's image-level SBOM is provided through its container attestation.

## Automation behavior

All tag-only container, offline-image, and publication jobs explicitly install the pinned release Python runtime before executing release scripts. A failed release tag is retained; publish a corrected source revision under a new version instead of moving the old tag.

The `v0.2.1` tag points to the revision whose release failed the historical
identity check. The recovery source uses `0.2.2` so merging it to `main` starts
a new verified release. Retrying the old tag still checks its original source;
the tag is not moved or deleted. See the bounded historical exception in the
[development guide](local-development.md#identity-check).

Configure the Actions secret `RELEASE_SETTINGS_TOKEN` with a fine-grained GitHub token restricted to this repository and **Administration: read-only** permission. The immutability settings endpoint requires this permission, which the default `GITHUB_TOKEN` cannot provide. This token is used only to read that setting; tag creation and workflow dispatch continue to use `GITHUB_TOKEN`. Missing credentials, denied access, or disabled immutability stop publication before tag creation.

The release workflow runs on pull requests that affect versioning, dependencies, packaging, startup/runtime environment, identity policy, or the release workflow, on manual dispatch, and on `v*` tags. Ordinary UI and README edits use the shared CI checks without starting the native matrix. Packaging PRs run focused release tests alongside that CI; formal releases retain independent, complete source validation and fresh native builds on all five targets. The separate **Publish release** workflow is the repository-approved entry point for a formal release. It checks every push to `main` and also retains manual dispatch from `main` with an exact `v<version>` tag.

For a `main` push, it parses the sole version source, `src/lingshu_gate/_version.py`, at the push's `before` and `after` revisions. Only a changed version starts publication; ordinary commits and comment-only edits do not. For example, explicitly changing `0.2.0` to `0.2.1` creates `v0.2.1` at that push's exact `after` revision. The workflow does not increment versions. Merging the automation change without changing the source version does not backfill a `v0.2.0` release.

Both entry paths validate the source version, require the publication credentials and repository release immutability, create or verify a non-moving tag at the exact selected `main` revision, and explicitly dispatch `release.yml` at the verified tag. Invalid versions, an unavailable or unverifiable push baseline, a tag pointing to another revision, missing credentials, or disabled immutability stop publication. The tagged workflow still runs all existing packaging, testing, attestation, and registry publication checks.

After a failure, first rerun the original **Publish release** run to preserve its `before` revision and source SHA, or rerun the failed jobs of an existing **Release artifacts** run. Manual **Publish release** dispatch must still match the selected `main` revision and its source version: if the tag already exists and `main` has advanced, dispatching the old tag from the latest `main` is correctly rejected. Source fixes require a new version; later pushes with an unchanged version do not automatically retry a failed release. The same tag at the same commit may be processed again, subject to the existing immutable release and asset checks. This is not an exactly-once publication guarantee, and an existing tag is never moved for a retry.

The **Publish release** entry workflow and the registry publication job in `release.yml` each use `queue: max`. Each concurrency group permits up to 100 pending runs or jobs; GitHub cancels additional entries when the queue is full, so those releases need manual recovery. See [GitHub's concurrency limits](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).

The separate **Container images** workflow is validation-only. Pushes to `main`, pull requests, and manual runs may build and scan Core images, but this workflow does not authenticate to a registry or push any image. Registry publication is reserved for the verified tag path in `release.yml`.

- pull requests and branch-level manual runs build and smoke-test the native matrix and Compose bundle, then upload short-lived workflow artifacts;
- a tag must match the version in `src/lingshu_gate/_version.py` exactly;
- tagged runs additionally export offline Core images from the verified container payloads, build the application SPDX SBOM, assemble a collision-free asset directory, regenerate the aggregate `SHA256SUMS`, attest every asset, and create the GitHub Release;
- if a release already exists for the tag, the workflow requires an immutable, non-draft release with an exact asset-name set and byte-for-byte matching content, then leaves it unchanged; a mutable release or missing, stale, or different assets fail the run;
- a newly created release is immediately re-read and must be immutable, complete, and byte-for-byte identical to the verified local assets; enable **Settings > Releases > Enable release immutability** before creating a release tag;
- native packages are built on their target operating system and architecture with PyInstaller `6.22.3`;
- Console assets and frozen Python dependencies are built from lock files before packaging;
- archive paths, timestamps, modes, symlinks, required notices, checksums, SBOM structure, and startup behavior are verified before publication.

A successful build on a pull request is not a published release. Only a matching, verified tag produces the release record.

## Versioning and release checklist

Before merging a version change to `main` or manually starting publication:

1. update the single source version and user-facing release notes;
2. run backend, Console, identity, packaging, and container checks;
3. confirm `LICENSE`, `NOTICE`, and `THIRD_PARTY_NOTICES.md` are current;
4. confirm English and Simplified Chinese documentation match the artifact behavior;
5. enable GitHub release immutability for the repository before creating its first release;
6. merge the version change to `main` to start **Publish release** automatically; the workflow creates or verifies the tag without moving an existing ref, then starts the verified tagged release; if it fails, follow the recovery rules above;
7. wait for every matrix job and publication step;
8. independently download and verify at least one native archive, the Compose bundle, `SHA256SUMS`, and their attestations;
9. verify the published container digest and release links.

The workflow never updates or deletes an existing release or asset. If initial creation is interrupted and leaves a draft, or if release immutability was not enabled beforehand, resolve that failed release manually before retrying.

Release notes should describe current behavior and operational impact in neutral language.

## Docker Hub mirror

Tagged releases also publish the verified Core image to `docker.io/<DOCKERHUB_USERNAME>/lingshu-gate:<version>` for `linux/amd64` and `linux/arm64`. Buildx copies the digest-pinned GHCR index and its payloads without rebuilding. The mirror is verified against the complete platform and BuildKit attestation descriptor set. The existing 11 Release attachments remain unchanged; the container-image file continues to identify GHCR, and release notes include the Docker Hub version reference.

Before publication, create the Docker Hub repository and configure `DOCKERHUB_USERNAME` as a repository Actions variable (or secret), and `DOCKERHUB_TOKEN` as an Actions secret with read/write access. Credentials are checked for presence before tag creation; registry login and write access are verified during publication. Never put tokens in source files or logs.

The version mirror must succeed before GitHub Release creation. Existing version tags with different payloads or attestation descriptors are rejected. Configure Docker Hub immutable version tags where available, excluding `latest`, to also prevent writes by other clients. GitHub release immutability does not protect Docker Hub tags.

After Release assets and their attestations have been verified, stable releases update `docker.io/<DOCKERHUB_USERNAME>/lingshu-gate:latest` only when GitHub identifies that release as its latest stable release. Prereleases and reruns of older releases do not move `latest`. Publication jobs are serialized. A failure updating `latest` leaves the already published version and Release intact and fails the workflow. A rerun that finds an existing immutable release verifies it and skips `latest` promotion; recovery of a failed `latest` update therefore requires a separately reviewed mirror operation using the verified version digest. Registry publication is not an atomic transaction across GHCR, Docker Hub and GitHub Releases, so a failed run may leave a verified version image in one registry. Do not delete or replace published version tags to retry.

The Docker Hub mirror includes BuildKit SBOM/provenance manifests. GitHub asset attestations remain attached to the GitHub Release assets; optional Cosign signing still targets the GHCR digest, not a separate Docker Hub signature.

## 0.4.0 features and boundaries

This version integrates built-in OAuth and the Git/network control plane while retaining API-token and external-IdP verification. The paired READMEs provide complete navigation across the gateway, RBAC, tool governance, credentials, delivery, personal workspace, audit/retention and releases; bilingual screenshots come from synthetic instances of the same candidate code.

Built-in OAuth is off by default and reuses Gate users/RBAC. It provides confidential static clients, S256 PKCE, per-user tool consent, single-use codes, refresh rotation, encrypted RS256 private keys and live revocation checks. Independent public assets do not require exposing Console. The independent registrations for `0006_builtin_oauth`, `0007_auth_session_purpose` and `0008_oauth_interaction_capacity` remain intact. External IdP mode still performs resource verification rather than hosting the provider's authorization flow; neither mode creates tunnels. See [built-in OAuth](builtin-oauth.md) and [external resource access](external-connections.md).

System settings adds Network and dependencies: named encrypted/redacted proxy revisions, separate Git/install defaults, inherit/direct/profile project overrides, separate dependency sources, optimistic locking, reference protection, audit and independent permissions. Git plans join the existing upload/preflight/BuildPlan/build/deploy/start chain with exact commits and bounded snapshots. Node plans recognize explicit npm/pnpm/Yarn Classic versions and locks; unknown or conflicting declarations return actionable errors without silent fallback. `0004_gate_git_network` is retained alongside the OAuth migrations.

**The production safe network executor is not implemented. Real Git acquisition, proxy probes, tool preparation and configured network installs remain blocked.** Docker Core is not relaxed, no engine socket is mounted, and host global settings are not a fallback. Read-only manifest validation executes no version probes; authorized native startup uses only reviewed administrator registrations for pinned tools. Synthetic tests do not certify actual tool download/install or runtime isolation. See [design and support](git-import-network.md), [integration notes](git-network-integration.md) and [the executor gap](git-executor-decision.md).

Review fixes also preserve nested project roots, audit successful Git plans, bound expired-unused-plan cleanup and quotas, retain used-plan provenance, and preserve JSON-RPC reserved negative integer error codes while redacting OAuth secrets. Browser repairs keep the external connection guide reachable, load the project before historical-build deployment and preserve an editable role search. They do not bypass confirmation, expand permissions or replay writes blindly.

The [validation record](release-validation.md) distinguishes static checks, executed automation, synthetic browsers, unverified real networking and release-workflow results. PR native/Compose validation does not establish publication; tags, offline images, SBOM, checksums and GitHub Release must each be confirmed after the existing workflows complete. There is no production deployment, user Git/proxy/SSH, external account or real credential integration.

## Optional network and update features

- [Cloudflare Tunnel](cloudflare-tunnel.md)
- [Release update checks](release-updates.md)
