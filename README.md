# Forge One Studio v0.9.2

Forge One is an Android-first, one-stop development studio for code, live preview, terminal execution, backend/API work, Android builds, Agentic Workbench orchestration, self-hosted websites and direct signed-APK distribution.

## v0.9.2 milestone: autonomous Termux bridge + Forge Node

v0.9.2 adds an autonomous background runner for Forge Bridge while retaining the Forge Node self-hosted public deployment layer.

Forge Node does not replace the private Forge Bridge. It generates and manages the files needed to run Forge Host behind HTTPS on a Linux server you control.


### Autonomous Termux bridge

After the first setup, Forge can run the bridge as a background daemon instead of requiring an open foreground Termux session.

```bash
forge bridge status
forge bridge start
forge bridge restart
forge bridge stop
forge bridge logs
```

`forge studio` now starts or reuses the background daemon and, when available, asks Termux to open the Studio URL. Re-running `setup-termux.sh` preserves the existing bridge token by default, preventing the token mismatch seen in earlier builds.

Setup also installs `~/.termux/boot/forge-one-studio.sh`. For automatic startup after an Android device reboot, Android still needs a boot integration such as the Termux:Boot companion (or a rooted/system-equivalent boot hook). This is an Android OS boundary, not a Forge credential requirement.

Autostart commands:

```bash
forge autostart status
forge autostart install
forge autostart remove
```

### What Forge Node adds

- public-domain configuration
- Caddy reverse-proxy configuration with automatic HTTPS
- systemd service definition for Forge Host
- canonical `FORGE_HOST_PUBLIC_URL`
- primary-site routing so a published site can live at `/`
- `/forge/` management index
- `/.well-known/forge-app.json` APK update feed
- SSH/rsync production deployment plan
- remote deployment disabled by default

## Architecture

```text
Forge One Studio / PWA
        |
        v
Forge Bridge (private localhost control plane)
        |
        +-- files / terminal / Git
        +-- database / Supabase
        +-- Agentic Workbench + specialist skills
        +-- Android build + signing verification
        |
        +------ publish releases ------+
                                      |
                                      v
                         Forge Host (public content process)
                                      |
                         127.0.0.1:4080 on server
                                      |
                                      v
                              Caddy / HTTPS
                                      |
                                      v
                           https://your-domain
                         + website at /
                         + APKs at /downloads/
                         + app feed at /.well-known/forge-app.json
```

Forge Bridge must remain private. Only Forge Host belongs behind the public HTTPS proxy.

## Termux quick start

```bash
cd ~/ForgeOne/forge-one-studio-v0.9.2
pkg install nodejs -y
bash bridge/setup-termux.sh
forge doctor
forge studio
```

Open:

```text
http://127.0.0.1:38791/
```

Forge One starts/reuses the background bridge and creates its local session automatically. The fallback token is not part of the normal user workflow.

## Publish locally first

Build and publish the current site:

```bash
forge build
forge deploy forge publish my-app
forge host start
```

Local Forge Host:

```text
http://127.0.0.1:4080/
```

## Prepare your own public server

Generate the server configuration:

```bash
forge node prepare app.example.com my-app
```

This creates:

```text
.forge/node/Caddyfile
.forge/node/forge-host.env
.forge/node/forge-host.service
.forge/node/node.json
.forge/node/README.md
```

Inspect status:

```bash
forge node status
```

Check DNS:

```bash
forge node domain-check app.example.com
```

Generate the remote deployment plan:

```bash
forge node deploy-plan forge@your-server
```

Forge prints the SSH/rsync steps but does not execute production deployment by default.

To enable actual remote deployment on your own device, deliberately set:

```bash
export FORGE_ALLOW_REMOTE_DEPLOY=true
```

Then:

```bash
forge node deploy forge@your-server
```

Production deployment is intentionally opt-in.

## Public infrastructure requirements

To obtain publicly trusted HTTPS for a normal public domain, the server must have:

- a domain you control
- DNS A and/or AAAA records pointing to the server
- inbound ports 80 and 443 reachable
- persistent storage
- Node.js
- Caddy

A phone behind mobile carrier NAT/CGNAT normally cannot act as a reliable public production server without additional networking infrastructure. Forge One can still develop, build and publish locally from Termux while the public Forge Node runs on a server you control.

## Direct Android distribution

Configure owner-controlled Android release signing first, then enable release building locally:

```bash
export FORGE_ALLOW_RELEASE_BUILD=true
```

Build and publish:

```bash
forge android release-status
forge android build release-apk
forge android publish-apk android/app/build/outputs/apk/release/app-release.apk
```

Forge verifies the APK signature before publication, records SHA-256, and exposes the artifact under:

```text
https://your-domain/downloads/...
```

Latest APK metadata is also available at:

```text
https://your-domain/.well-known/forge-app.json
```

This can later power in-app update checks.

Direct APK distribution does not disable Android's installation protections. Users installing outside an app store may need to allow installs from the browser/file source they are using.

## Existing independent-host features

Forge Host retains:

- versioned static/PWA releases
- rollback
- APK/artifact registry
- SHA-256 checksums
- hardened static headers
- separate public process from Forge Bridge

## Optional compatibility providers

Vercel and Netlify are still supported only as optional compatibility/dry-run targets. They are not required by Forge One's primary deployment architecture.

```bash
forge deploy status
forge deploy dry-run vercel
forge deploy dry-run netlify
```

## Security defaults

- Forge Bridge binds to localhost.
- Forge Host is a separate process.
- Forge Node proxies only to Forge Host.
- Forge Bridge APIs are never intentionally exposed through the public proxy.
- local Studio auth uses an HTTP-only same-origin session.
- filesystem operations remain restricted to `FORGE_WORKSPACE_ROOT`.
- dangerous terminal/database actions remain gated.
- AI write tools remain disabled by default.
- database/Supabase/AI secrets remain bridge-side.
- unsigned APK publication is blocked.
- Android release builds are disabled by default.
- remote production deployment is disabled by default.

See `TEST_RESULTS.md` for verification evidence.
