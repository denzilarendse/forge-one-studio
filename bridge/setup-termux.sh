#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
ROOT="${FORGE_WORKSPACE_ROOT:-$HOME/forge-workspace}"
ENV_FILE="$(cd "$(dirname "$0")" && pwd)/.forge-bridge.env"
mkdir -p "$ROOT"
if [ -z "$(find "$ROOT" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
  cat > "$ROOT/index.html" <<'HTML'
<main class="app">
  <h1>My First Forge App</h1>
  <p>Your real Termux workspace is connected.</p>
  <button id="hello">Try it</button>
</main>
HTML
  cat > "$ROOT/styles.css" <<'CSS'
body { margin: 0; font-family: system-ui, sans-serif; background: #0f172a; color: white; }
.app { min-height: 100vh; display: grid; place-content: center; text-align: center; padding: 24px; }
button { padding: 12px 16px; border: 0; border-radius: 10px; font-weight: 700; }
CSS
  cat > "$ROOT/app.js" <<'JS'
document.querySelector('#hello')?.addEventListener('click', () => {
  document.querySelector('p').textContent = 'Forge Bridge is writing real project files.';
});
JS
fi
TOKEN=""
if [ -f "$ENV_FILE" ] && [ "${FORGE_ROTATE_TOKEN:-false}" != "true" ]; then
  TOKEN="$(sed -n 's/^export FORGE_BRIDGE_TOKEN="\(.*\)"$/\1/p' "$ENV_FILE" | head -n 1)"
fi
if [ -z "$TOKEN" ]; then
  TOKEN="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
fi
cat > "$ENV_FILE" <<ENV
export FORGE_BRIDGE_HOST=127.0.0.1
export FORGE_BRIDGE_PORT=38791
export FORGE_WORKSPACE_ROOT="$ROOT"
export FORGE_BRIDGE_TOKEN="$TOKEN"
export FORGE_ALLOW_DANGEROUS=false
export FORGE_EXEC_TIMEOUT_MS=120000
export FORGE_DATABASE_URL=""
export FORGE_ALLOW_DATABASE_WRITES=false
export FORGE_ALLOW_DATABASE_DESTRUCTIVE=false
export FORGE_SUPABASE_URL=""
export FORGE_SUPABASE_PUBLISHABLE_KEY=""
export FORGE_SUPABASE_SECRET_KEY=""
export FORGE_ALLOW_BACKEND_ADMIN=false
export FORGE_AI_BASE_URL=""
export FORGE_AI_API_KEY=""
export FORGE_AI_MODEL=""
export FORGE_AI_PROTOCOL="openai-chat"
export FORGE_AI_CHAT_PATH="/v1/chat/completions"
export FORGE_AGENT_ALLOW_WRITES=false
export FORGE_AGENT_MAX_STEPS=6
export FORGE_ALLOW_RELEASE_BUILD=false
export FORGE_RELEASE_TIMEOUT_MS=180000
export FORGE_HOST_HOST="127.0.0.1"
export FORGE_HOST_PORT="4080"
export FORGE_HOST_PUBLIC_URL=""
export FORGE_HOST_PRIMARY_SITE=""
export FORGE_ALLOW_PUBLIC_HOST="false"
export FORGE_ALLOW_REMOTE_DEPLOY="false"
ENV
chmod 600 "$ENV_FILE"
echo "Forge Bridge configuration created: $ENV_FILE"
echo "Workspace: $ROOT"
echo "Bridge URL: http://127.0.0.1:38791"
echo "Forge One local session: automatic when opened through forge studio"
echo "Fallback bridge token: configured (hidden)."
echo "Forge preserves this token on repeated setup runs. Set FORGE_ROTATE_TOKEN=true only when you intentionally want a new one."
if [ -n "${PREFIX:-}" ] && [ -d "$PREFIX/bin" ]; then
  HERE="$(cd "$(dirname "$0")" && pwd)"
  cat > "$PREFIX/bin/forge" <<WRAP
#!/data/data/com.termux/files/usr/bin/bash
set -e
source "$ENV_FILE"
exec node "$HERE/forge.mjs" "\$@"
WRAP
  chmod +x "$PREFIX/bin/forge"
  echo "Forge CLI installed: $PREFIX/bin/forge"
  echo "Try: forge doctor"
  echo "Then: forge studio"
  echo "Forge One will connect to the local bridge automatically; no token paste is normally required."
  echo "For public hosting later: forge node prepare app.example.com my-app"
  "$HERE/forge-autostart.sh" install
  "$HERE/forge-daemon.sh" start || true
  echo "Forge Bridge background mode is configured. Try: forge bridge status"
fi

