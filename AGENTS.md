# Forge One Studio — Agent Memory (AGENTS.md)

## Project Identity
- **Name:** Forge One Studio
- **Version:** v0.9.2 → v0.9.3 in progress
- **Path:** `/data/data/com.termux/files/home/my-project/forge-one-studio/forge-one-studio-v0.9.2/`
- **Type:** Android-first, one-stop development studio (Termux + Node.js)
- **Architecture:** Forge Bridge (private localhost control plane) + Forge Node (public HTTPS host via Caddy)
- **Git:** Initialized, 3 commits on branch `master`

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
| `app.js` | Frontend SPA (dashboard, builder, terminal, builds, deployments, agent, settings) |
| `index.html` | Main PWA HTML shell |
| `styles.css` | All styling |
| `manifest.webmanifest` | PWA manifest |
| `service-worker.js` | Offline cache |
| `bridge/server.mjs` | HTTP server, all `/bridge/*` API routes, auth, static serving — **has rate limiting + CSRF + CSP + security headers + error sanitization + body caps** |
| `bridge/forge.mjs` | CLI wrapper (`forge doctor`, `forge studio`, `forge bridge`, `forge node`, `forge android`, etc.) |
| `bridge/ai.mjs` | AI provider client + Agentic Workbench agent loop |
| `bridge/backend.mjs` | Supabase Auth/Storage/Functions client |
| `bridge/release.mjs` | Android build/release status, APK publish, release checks, Vercel/Netlify dry-run |
| `bridge/forge-host.mjs` | Forge Host static/PWA/APK server (port 4080) |
| `bridge/forge-node.mjs` | Forge Node config: domain, Caddyfile, systemd, deploy plan |
| `bridge/generators.mjs` | API spec → OpenAPI/SDK (JS/TS/Py/Kotlin/Dart/Swift) + server (FastAPI/Express/Supabase Edge) |
| `bridge/skills.mjs` | Skill catalog + profiles + specialist routing |
| `bridge/setup-termux.sh` | First-run config, env file, `forge` CLI install, token generation |
| `bridge/forge-daemon.sh` | Background daemon start/stop/restart/status/logs |
| `bridge/forge-autostart.sh` | Termux:Boot entry install/remove/status |
| `bridge/start-termux.sh` | Simple daemon starter |
| `bridge/test-bridge.mjs` | 68 integration checks (64 original + 4 security middleware) |
| `bridge/test-daemon.mjs` | 9 daemon/autostart checks |
| `bridge/test-generators.mjs` | 10 generator target checks |
| `README.md` | User documentation |
| `TEST_RESULTS.md` | 73/73 checks passing evidence (v0.9.2 baseline) |
| `SKILL_STACK.md` | Agentic Workbench skill architecture |
| `Handover of forge v0.9.2.txt` | Full project handover (1862 lines) |
| `forge-android.json` | Android app config (appId, SDK versions, signing) |
| `android/build.gradle` | Gradle project config (top-level) |
| `android/app/build.gradle` | App module Gradle config |
| `android/AndroidManifest.xml` | App manifest |
| `android/build-apk.sh` | Real APK build script (aapt + javac + d8 + apksigner + zipalign, no Gradle required) |
| `android/app/src/main/` | Android source (Java, res, assets) |

## Android Build Pipeline (Real Tools)
**Available tools:** Node, Java (javac), keytool, apksigner, zipalign, aapt, d8 (dex compiler), android-36 platform

**Build commands:**
```bash
# Debug APK
cd android && bash build-apk.sh debug

# Release APK (requires FORGE_ALLOW_RELEASE_BUILD=true)
cd android && FORGE_ALLOW_RELEASE_BUILD=true bash build-apk.sh release

# Output: android/app/build/outputs/apk/{debug,release}/app-{debug,release}.apk
```

**Signing:**
- Debug keystore: `android/app/forge-debug.keystore` (auto-generated)
- Release keystore: `android/app/forge-release.keystore` (alias: forgeone, 10000-day validity)
- Release cert SHA-256: `DF98FC23C43C1F8F0C2A1DBF77C8E7B3EAD0CB313C07A2F89299B1A055A8C1D3`

**Published release APK:** `/downloads/20261129203302-f69dfc-Forge-One-Studio-release.apk` (SHA-256: `e50f64576d8a33ff7f4e1f41d0f4c3ddd59204e0fd2c316aca8a3033425b7d34`)

## Security Defaults (Do Not Weaken)
- Forge Bridge binds to `127.0.0.1` only
- Local session: HTTP-only `SameSite=Strict` cookie or bearer token fallback
- Path isolation: all file ops restricted to `FORGE_WORKSPACE_ROOT`
- `FORGE_ALLOW_DANGEROUS=false` — destructive shell blocked
- `FORGE_ALLOW_DATABASE_WRITES=false` / `FORGE_ALLOW_DATABASE_DESTRUCTIVE=false`
- `FORGE_AGENT_ALLOW_WRITES=false` — agent write tools blocked by default
- `FORGE_ALLOW_RELEASE_BUILD=false` — unsigned APK publication blocked (set true only after owner-controlled signing)
- `FORGE_ALLOW_REMOTE_DEPLOY=false` — remote production deployment blocked
- Secrets omitted from status APIs

### Phase 1 Security Hardening (Applied)
**Rate Limiting** (`bridge/server.mjs`):
- Non-auth API endpoints: 60 requests per 60-second window per IP
- Auth endpoints (signup/signin): 10 requests per 60-second window per IP
- Separate counters for auth vs API endpoints
- 429 Too Many Responses with `retryAfter` when limit exceeded
- Configurable via `FORGE_RATE_LIMIT_WINDOW_MS`, `FORGE_RATE_LIMIT_MAX`, `FORGE_AUTH_RATE_LIMIT_MAX`

**CSRF Protection** (`bridge/server.mjs`):
- CSRF token generated on session establishment (`POST /bridge/session`) and via `GET /bridge/csrf-token`
- Token stored in `forge_csrf` HttpOnly SameSite=Strict cookie
- Required for all state-changing (POST/PUT/PATCH/DELETE) API requests that use cookie-based session auth
- Bearer token-authenticated requests are exempt
- Auth endpoints exempt (they establish the session)
- `GET /bridge/csrf-token` does not require same-origin (token retrieval only)

### Phase 2 Security Hardening (Applied)
**Security Headers** (all JSON API + static responses):
- `X-Content-Type-Options: nosniff` — prevents MIME-type sniffing
- `X-Frame-Options: DENY` — prevents clickjacking
- `Content-Security-Policy` — restrictive policy for API (`default-src 'none'`) and static (`default-src 'self'`)

**Error Response Sanitization**:
- Internal file paths, stack traces, and workspace references stripped
- Path traversal → 403 "Access denied"
- Not found → 404 "Resource not found"
- Other internal errors → 500 "Internal server error"

**Global Request Body Size Cap**:
- Default 1MB maximum request body for all API endpoints
- Configurable via `FORGE_MAX_REQUEST_BODY_BYTES` environment variable
- Returns 413 "Request body too large" when exceeded

### v0.9.3 Phase 1 Additions
- **Forge Host health endpoint:** `GET /bridge/forge-host/health` — lightweight health check for load balancers
- **Security middleware tests:** 4 new tests in test-bridge.mjs (CSRF endpoint, CSRF enforcement, rate limiting)
- **77/77 tests passing** (68 bridge + 9 daemon + 10 generator)

## Test Status
- **77/77 checks passing** (68 bridge/integration + 9 daemon/autostart + 10 generator targets)
- Run tests: `cd bridge && npm test` (runs test-generators + test-bridge + test-daemon)

## Quick Start (Termux)
```bash
cd ~/forge-workspace/forge-one-studio-v0.9.2
pkg install nodejs -y
bash bridge/setup-termux.sh
forge doctor
forge studio
# Opens http://127.0.0.1:38791/
```

## Where We Left Off
- **Status:** v0.9.3 Phase 1 in progress — security hardening complete
- **All 77 tests passing**
- **Next:** Build script robustness improvements, then commit, then plan v0.9.3 Phase 2

## Open Questions / Follow-ups
- Build script: add APK verification step after signing?
- Forge Host: add gzip compression for static responses?
- v0.9.3 Phase 2: what features to prioritize?
