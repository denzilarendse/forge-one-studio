# Forge One Studio — Agent Memory (AGENTS.md)

## Project Identity
- **Name:** Forge One Studio
- **Version:** v0.9.3 (tagged)
- **Tag:** v0.9.3 — Forge One Studio release (102/102 checks passing)
- **Phase 4:** Observability & Reliability — structured JSON logging, request ID tracing, health endpoint disk/memory/uptime fields, graceful shutdown on SIGTERM/SIGINT
- **Path:** `/data/data/com.termux/files/home/my-project/forge-one-studio/forge-one-studio-v0.9.2/`
- **Type:** Android-first, one-stop development studio (Termux + Node.js)
- **Architecture:** Forge Bridge (private localhost control plane) + Forge Node (public HTTPS host via Caddy)
- **Git:** Initialized, 8 commits on branch `master` (Phase 4 commit pending)

## What Forge One Does
- Local IDE/PWA studio (file editor, preview, terminal, API/SDK generation)
- Android debug/release APK builds (Capacitor), APK signing verification, direct APK distribution
- Supabase Auth/Storage/Edge Functions integration (local bridge-side)
- AI provider + Agentic Workbench with specialist skill routing (agent writes disabled by default)
- Self-hosted public deployment: Forge Node generates Caddy auto-HTTPS + systemd config, SSH/rsync deploy plan (remote deploy disabled by default)
- Versioned Forge Host publication, rollback, APK registry, SHA-256 checksums, `/.well-known/forge-app.json` app feed

## Key Files & Roles
| File | Role |
|------|------|
| `app.js` | Frontend SPA |
| `index.html` | Main PWA HTML shell |
| `styles.css` | All styling |
| `manifest.webmanifest` | PWA manifest |
| `service-worker.js` | Offline cache |
| `bridge/server.mjs` | HTTP server, all `/bridge/*` API routes, auth, static serving — rate limiting + CSRF + CSP + security headers + error sanitization + body caps |
| `bridge/forge.mjs` | CLI wrapper |
| `bridge/ai.mjs` | AI provider client + Agentic Workbench agent loop |
| `bridge/backend.mjs` | Supabase Auth/Storage/Functions client |
| `bridge/release.mjs` | Android build/release status, APK publish, release checks |
| `bridge/forge-host.mjs` | Forge Host static/PWA/APK server (port 4080) — gzip + access logging + IP allow/deny + custom error pages + request timeout |
| `bridge/forge-node.mjs` | Forge Node config: domain, Caddyfile, systemd, deploy plan |
| `bridge/generators.mjs` | API spec → OpenAPI/SDK + server generation |
| `bridge/skills.mjs` | Skill catalog + profiles + specialist routing — 25 skills (skill-01…skill-25), Skill 25 = master orchestrator |
| `bridge/setup-termux.sh` | First-run config, env file, `forge` CLI install |
| `bridge/forge-daemon.sh` | Background daemon start/stop/restart/status/logs |
| `bridge/forge-autostart.sh` | Termux:Boot entry install/remove/status |
| `bridge/start-termux.sh` | Simple daemon starter |
| `bridge/test-bridge.mjs` | 78 integration checks |
| `bridge/test-daemon.mjs` | 9 daemon/autostart checks |
| `bridge/test-generators.mjs` | 10 generator target checks |
| `android/build-apk.sh` | Real APK build script (aapt + javac + d8 + apksigner + zipalign, no Gradle required) |
| `android/app/src/main/` | Android source (Java, res, assets) |
| `forge-android.json` | Android app config |
| `README.md`, `TEST_RESULTS.md`, `SKILL_STACK.md`, `Handover of forge v0.9.2.txt` | Documentation |

## Android Build Pipeline (Real Tools)
**Tools:** aapt, javac, d8, apksigner, zipalign, keytool, zip, android-36 platform

**Build commands:**
```bash
cd android && bash build-apk.sh debug          # Debug APK
cd android && FORGE_ALLOW_RELEASE_BUILD=true bash build-apk.sh release  # Release APK
```

**Output:** `android/app/build/outputs/apk/{debug,release}/` — includes `.apk`, `.apk.sha256`, `build-info.json`, `.apk.idsig`

**Release APK published:** `/downloads/20261129211724-e19251-Forge-One-Studio-release.apk` (SHA-256: `c206b815d61207d99b5988ea5a3e8d3473df492b68cb8a79e04a0a71efa21f74`)

**Release cert SHA-256:** `DF98FC23C43C1F8F0C2A1DBF77C8E7B3EAD0CB313C07A2F89299B1A055A8C1D3`

## Skill Pack (25 skills)
Rebuilt from `25 skills.docx`: Skills 01–18 are specialist engineering departments (architecture, full-stack, frontend, backend, Android, UI/UX, database, AI integration, API integration, application security, debugging/root-cause, automated testing, Android compatibility, performance, DevOps/build, Google Play compliance, release engineering, technical documentation); Skills 19–24 are intelligence/orchestration/QC capabilities (engineering orchestrator, codebase intelligence, dependency intelligence, autonomous problem-solving, regression testing intelligence, independent QA auditor); Skill 25 is the Master Coding Engineer — master orchestrator that delegates, coordinates and verifies rather than executing every task itself. Router: `resolveSkills(prompt, profile, requestedSkills)`, profiles `auto/workbench/coding/design/backend/mobile/release`, `skillPrompt()` builds system context.

## Security Defaults
- Forge Bridge binds to `127.0.0.1` only
- Local session: HTTP-only `SameSite=Strict` cookie or bearer token fallback
- Path isolation: all file ops restricted to `FORGE_WORKSPACE_ROOT`
- `FORGE_ALLOW_DANGEROUS=false`, `FORGE_ALLOW_DATABASE_WRITES=false`, `FORGE_ALLOW_DATABASE_DESTRUCTIVE=false`
- `FORGE_AGENT_ALLOW_WRITES=false`, `FORGE_ALLOW_RELEASE_BUILD=false`, `FORGE_ALLOW_REMOTE_DEPLOY=false`
- Secrets omitted from status APIs

### Security Hardening
**Rate Limiting:** 60 req/min API, 10 req/min auth, per IP, separate counters
**CSRF Protection:** Token via `GET /bridge/csrf-token`, required for cookie-auth state-changing requests
**CSP Headers:** API (`default-src 'none'`), Static (`default-src 'self'`)
**Security Headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`
**Error Sanitization:** No path/stack trace leakage
**Body Size Cap:** 1MB default, configurable via `FORGE_MAX_REQUEST_BODY_BYTES`
**Forge Host Health:** `GET /bridge/forge-host/health`
**Forge Host Gzip:** Compression for compressible content types
**Forge Host Access Log:** `.forge/host/access.log` with timestamp, method, path, status, duration, client IP
**Forge Host IP Access Control:** `FORGE_HOST_ALLOW_IPS` / `FORGE_HOST_DENY_IPS` env vars (exact IP, CIDR, wildcard)
**Forge Host Request Timeout:** `FORGE_HOST_TIMEOUT_MS` (default 30000ms)
**Forge Host Custom Error Pages:** `.forge/host/error-pages/{status}.html`

## Test Status
- **102/102 checks passing** (83 bridge + 9 daemon + 10 generator)
- Run tests: `cd bridge && npm test`

## Quick Start (Termux)
```bash
cd ~/forge-workspace/forge-one-studio-v0.9.2
pkg install nodejs -y
bash bridge/setup-termux.sh
forge doctor
forge studio
```

## Where We Left Off
- **Status:** v0.9.3 (tagged) — Phase 4 complete + 25-skill pack rebuilt; Phase 5 in progress
- **Tag:** v0.9.3 — Forge One Studio release (102/102 checks passing)
- **Phase 4:** Observability & Reliability — structured JSON logging, request ID tracing, health endpoint disk/memory/uptime fields, graceful shutdown on SIGTERM/SIGINT
- **Phase 5 (complete):** CI/CD + real integration testing
  - .github/workflows/ci.yml — GitHub Actions: Node setup, npm test, Android debug APK build
  - bridge/test-integration.mjs — 11/11 end-to-end checks (Android plan/release-status, Forge Host publish/rollback/artifact, Forge Node prepare/domain-check/deploy-plan, Forge Host health)
  - bridge/package.json — test script runs integration → generators → bridge → daemon
  - 103/103 checks passing
- **Phase 6 (complete):** Real Android Release Build & Google Play Readiness
  - android/build-apk.sh: dynamic tool detection (no hardcoded proot paths), env overrides (FORGE_ANDROID_TOOL_*), fallbacks
  - bridge/release.mjs androidBuild: build-apk.sh no-Gradle pipeline wired in (Termux-first), Gradle fallback
  - bridge/test-integration.mjs: release build + Google Play readiness checks (release check decision, targetSdk API-36, Forge Node evidence)
  - Existing Forge Host tests cover: signed APK verification + publication, direct APK download, appcast + checksum
  - 106/106 checks passing (14 integration + 83 bridge + 9 daemon + generator)
- **Phase 7 (complete):** Security Audit & Penetration Testing
  - bridge/test-security.mjs: 20 penetration tests covering rate limiting (429 on burst), CSRF (missing/wrong token, bearer bypass), path traversal (.., encoded slashes, null byte, absolute path), secret exposure (health/backend status), body cap (413 on oversized), auth bypass (forged/missing token), error leakage (no stack traces/path disclosure)
  - bridge/server.mjs: FIXED rate limiter bug — window expiry now resets the counter in the map (previously rate limiting stopped working after first window expired)
  - 126/126 checks passing (20 security + 14 integration + 83 bridge + 9 daemon)
- **Phase 8 (complete):** v0.9.4 Release + Performance + Forge Node + Full System Regression
  - Performance: /bridge/monitor endpoint (duration/memory/disk stats), slow request logging with configurable threshold (FORGE_SLOW_REQUEST_THRESHOLD_MS)
  - Forge Node: forgeNodeInstall — real Caddy auto-HTTPS with Let's Encrypt, systemd service with security hardening (NoNewPrivileges, ProtectSystem, PrivateTmp), /bridge/forge-node/install endpoint
  - bridge/server.mjs: performance tracking (request count, avg duration, slow requests), fixed import of forgeNodeInstall
  - bridge/forge-node.mjs: forgeNodeInstall with auto-HTTPS Caddyfile + systemd unit + env file
  - Tests: 131/131 passing (20 security + 19 integration + 83 bridge + 9 daemon)
  - Ready for v0.9.4 tag
- **Phase 9 (complete):** Observation & Deep Security Regression
  - Ran full test suite 3x — 143/143 passing every run, zero flakiness
  - Deep penetration security: 32 tests (CSRF reuse/wrong-session, path traversal backslash/mixed-case/double-encoded/middle, auth bypass empty/Bearer-only/basic/lowercase, error leakage malformed-JSON/deep-path, body cap 5MB)
  - All root causes resolved: rate limiter window-expiry bug fixed, rate limit test uses dedicated server instance (max=3) to avoid counter exhaustion
  - 143/131 → 143/143 checks passing (32 security + 19 integration + 83 bridge + 9 daemon)