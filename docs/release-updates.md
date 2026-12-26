# Check and install updates

Open **System settings → Updates** to check the latest stable release of `zhigege666/Lingshu-Gate`. The Console shows the running version, latest tag, release date, notes and link. You can repeat the check at any time.

## Use a proxy for release checks

Create an HTTP or HTTPS proxy profile under **System settings → Network and dependencies**. In **Updates**, choose the enabled profile and select **Save and check**. The check uses that profile revision. Select **Direct to GitHub** and save to return to direct access. Proxy credentials stay in Gate's encrypted credential store. Git imports, package registries and MCP requests keep their own network settings.

Agents with the `system_settings.manage` permission can read the current revision with `GET /v1/system-settings/updates`, save `expected_revision`, `proxy_profile_id` and `proxy_profile_version` with `PUT` on that path, and check with `POST /v1/system-settings/updates/check`. For direct access, send null for both proxy fields.

## Enable native updates on startup

Back up the database, configuration and credential keys together. Install GitHub CLI (tested with `gh 2.103.3`) on the launcher account's PATH. The launcher downloads public GitHub assets anonymously, then uses `gh attestation verify` to verify the signed workflow, source commit and timestamp. Host requests use the host proxy environment. The Console proxy only handles the version check made by Gate.

Stop the old Gate process and change the service's startup command to the following. Run it from the original installation directory or use the absolute executable path.

```sh
./lingshu-gate native-update update-start
```

On Windows use `.\lingshu-gate.exe native-update update-start`. Each startup checks the stable GitHub release, verifies the platform asset's size, SHA-256 and GitHub Actions provenance, then starts the selected binary. Keep using this launcher for later starts. The original installation's data, configuration and workspace paths continue to apply.

| Action after `native-update` | Effect |
|---|---|
| `update` | Check and stage the verified release for the next managed start. Suitable for a host scheduled task. |
| `start` | Start the selected local version without contacting GitHub, including after a failed network check. |
| `rollback` | Select the previous binary for the next managed start. Stop Gate first. If the database migrated, restore the matching backup before starting that binary. |

For an existing 0.5.10 installation, verify and extract 0.5.11 in a separate directory. Run the new binary with `native-update update-start --install-dir "/path/to/old-package"` after stopping the old process. Keep the new launcher's path in your service configuration. After starting Gate, check `/readyz` and the running version in the Console.

## Online and automatic updates on Docker and Unraid

In **System settings → Updates**, an administrator can confirm **Update now** for a newer stable release or enable **Automatic updates**. Both controls require the one-time host setup below. Checking for a release never installs it. Automatic updates default to off. After opt-in Gate checks roughly every 24 hours, even with the Console closed. A missed check runs after Gate starts. Turning the switch off prevents future requests. It cannot recall a request already handed off.

![Updates tab with Update now available and Automatic updates switched off](images/console/en-US/v0.5.18-updates.png)

*The screenshot uses a simulated `0.5.18-rc.1` runtime to show an available stable release. For a one-time update, select **Update now** and confirm. Enable **Automatic updates** separately to follow future stable releases.*

### One-time setup

1. Back up the database, data directory, keys, configuration and host definition together. Keep a known-good image digest for rollback. Continue using manual upgrades for digest-pinned, version-pinned, offline or local images. To opt in, take the publisher from the official release’s `Docker Hub mirror` line and replace `exampleteam` below. Use the short reference `exampleteam/lingshu-gate:latest`. This floating tag follows stable releases and can change between the check and the pull.
2. Use one dedicated [Watchtower 1.26.0](https://github.com/nicholas-fedor/watchtower/releases/tag/v1.26.0) per Gate. Give only this trusted updater access to the Docker socket. It has host-level privileges. Restrict it to the exact Core container name. Keep its HTTP API on a private user-defined Docker network shared only with Core, with the alias `gate-updater` and no published port. Do not use linked containers or share Core’s network namespace with other containers.
3. Create a private random token file outside version control. Mount the same file read-only in both containers at `/run/secrets/lingshu_gate_update_token`. Use owner UID 10001 and mode 0400 on the host. Enable only the [update endpoint](https://github.com/nicholas-fedor/watchtower/blob/v1.26.0/docs/content/http-api/endpoints/update/index.md). Leave Watchtower periodic polls disabled so the Console switch controls scheduling.

Merge this example into the existing online Compose configuration. Keep Core’s security settings, persistent mounts, ports and original networks intact. If the base configuration requires `LINGSHU_GATE_IMAGE`, supply the same image there. Use your exact Core name in all three places.

```yaml
services:
  core:
    container_name: lingshu-gate
    image: exampleteam/lingshu-gate:latest
    environment:
      LINGSHU_GATE_UPDATE_CONTAINER: lingshu-gate
    volumes:
      - ./secrets/update-token:/run/secrets/lingshu_gate_update_token:ro
    networks:
      - edge
      - update
  gate-updater:
    image: nickfedor/watchtower:1.26.0
    restart: unless-stopped
    command: ["--http-api-endpoints", "update", "lingshu-gate"]
    environment:
      WATCHTOWER_HTTP_API_TOKEN: /run/secrets/lingshu_gate_update_token
    volumes:
      - ./secrets/update-token:/run/secrets/lingshu_gate_update_token:ro
      - /var/run/docker.sock:/var/run/docker.sock
    networks:
      - update
networks:
  update: {}
```

For **Unraid**, set the Repository, the container name variable and the token mount in the persistent Gate template. Put Watchtower on the same private user-defined network, with name or alias `gate-updater`. Copy its token mount, socket mount, environment and command from the example, substituting the actual Gate name. Keep the existing data and configuration paths, port mappings and isolation settings. Avoid other scheduled updaters for this container. Image pulls use the host Docker daemon’s network settings.

### Check the outcome

Gate rechecks the immutable stable release, then asks Watchtower to update the configured container and image asynchronously. The Console checks `/readyz` for up to one minute. It reports success only for HTTP 200 with the target version. If the request is interrupted or the old version remains, check the running version, updater logs and Docker Hub tag before retrying. Gate suppresses repeat requests for up to ten minutes in the same process after acceptance or an ambiguous transport failure. Pulling and restarting cause downtime. There is no automatic database rollback. Stop Core and restore the old image or template with its matching backup if necessary.

`GET /v1/system-settings/updates` includes `container_update` and the next check time in Unix seconds. Both `POST /v1/system-settings/updates/apply` and `PUT /v1/system-settings/updates/automatic` require a same-origin signed-in administrator with `system_settings.manage`, the current `expected_revision` and `confirmed: true`. Supply `expected_version` without the initial v for a manual update, or boolean `enabled` for the automatic setting. HTTP 202 means the updater accepted a request.
