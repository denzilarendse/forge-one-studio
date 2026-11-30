#!/usr/bin/env bash
# Forge One Studio — Real APK Build Script (no Gradle required)
# Uses: aapt, javac, d8, apksigner, zipalign, keytool, zip, sha256sum, stat
set -euo pipefail

ANDROID_ROOT="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$ANDROID_ROOT/app"
RES_DIR="$APP_DIR/src/main/res"
ASSETS_DIR="$APP_DIR/src/main/assets"
MANIFEST="$APP_DIR/src/main/AndroidManifest.xml"

BUILD_TYPE="${1:-debug}"

# ---- Tool discovery (dynamic, no hardcoded proot paths) ----
# Allow owner overrides via env, then fall back to PATH discovery.
find_tool() {
  local name="$1"
  local override_var
  override_var="FORGE_ANDROID_TOOL_$(echo "$name" | tr 'a-z-' 'A-Z_')"
  if [ -n "${!override_var:-}" ] && [ -x "${!override_var}" ]; then
    echo "${!override_var}"
    return 0
  fi
  if command -v "$name" >/dev/null 2>&1; then
    command -v "$name"
    return 0
  fi
  echo ""
}

ANDROID_JAR="${FORGE_ANDROID_JAR:-}"
if [ -z "$ANDROID_JAR" ]; then
  for cand in \
    "${ANDROID_HOME:-}/platforms/android-36/android.jar" \
    "${ANDROID_SDK_ROOT:-}/platforms/android-36/android.jar" \
    "/data/data/com.termux/files/usr/var/lib/proot-distro/containers/ubuntu/rootfs/root/Android/Sdk/platforms/android-36/android.jar" \
    "$HOME/Android/Sdk/platforms/android-36/android.jar"; do
    if [ -f "$cand" ]; then ANDROID_JAR="$cand"; break; fi
  done
fi

AAPT="$(find_tool aapt)"
JAVAC="$(find_tool javac)"
D8="$(find_tool d8)"
ZIPALIGN="$(find_tool zipalign)"
APKSIGNER="$(find_tool apksigner)"
KEYTOOL="$(find_tool keytool)"
ZIP="$(find_tool zip)"
SHA256SUM="$(find_tool sha256sum)"
STAT="$(find_tool stat)"

echo "=== Forge One Studio APK Build ==="
echo "Build type: $BUILD_TYPE"
echo "Android root: $ANDROID_ROOT"

# ---- Verify required tools ----
echo "[0/8] Verifying build tools..."
missing=0
for tool_name in aapt javac d8 zipalign apksigner keytool zip sha256sum stat; do
  tool_var=$(echo "$tool_name" | tr 'a-z' 'A-Z')
  tool_val="${!tool_var}"
  if [ -z "$tool_val" ]; then
    echo "ERROR: Required tool not found: $tool_name"
    missing=1
  else
    echo "  $tool_name -> $tool_val"
  fi
done
if [ -z "$ANDROID_JAR" ] || [ ! -f "$ANDROID_JAR" ]; then
  echo "ERROR: Android platform jar not found (set FORGE_ANDROID_JAR)."
  missing=1
else
  echo "  android.jar -> $ANDROID_JAR"
fi
if [ "$missing" -ne 0 ]; then
  echo "Install missing tools or set FORGE_ANDROID_TOOL_<NAME> env overrides."
  exit 1
fi
echo "All build tools available."

# Clean
rm -rf "$ANDROID_ROOT/build"
mkdir -p "$ANDROID_ROOT/build"/{obj,dex,apk,out,assets-staged}

# 1. Compile resources with aapt (generates R.java)
echo "[1/8] Compiling resources with aapt..."
"$AAPT" package -f \
  -m \
  -J "$ANDROID_ROOT/build/obj" \
  -S "$RES_DIR" \
  -M "$MANIFEST" \
  -I "$ANDROID_JAR" \
  2>&1

# 2. Compile Java with javac
echo "[2/8] Compiling Java sources..."
mkdir -p "$ANDROID_ROOT/build/obj/classes"
"$JAVAC" -source 8 -target 8 \
  -Xlint:-options \
  -bootclasspath "$ANDROID_JAR" \
  -classpath "$ANDROID_ROOT/build/obj" \
  -d "$ANDROID_ROOT/build/obj/classes" \
  "$APP_DIR/src/main/java/com/forgeone/app/MainActivity.java" \
  "$ANDROID_ROOT/build/obj/com/forgeone/app/R.java" \
  2>&1

# 3. Convert Java classes to dex with d8
echo "[3/8] Converting to dex with d8..."
"$D8" --release \
  --output "$ANDROID_ROOT/build/dex" \
  --lib "$ANDROID_JAR" \
  "$ANDROID_ROOT/build/obj/classes/com/forgeone/app/MainActivity.class" \
  "$ANDROID_ROOT/build/obj/classes/com/forgeone/app/R.class" \
  2>&1

# 4. Stage assets
echo "[4/8] Staging assets..."
mkdir -p "$ANDROID_ROOT/build/assets-staged/www"
cp -r "$ASSETS_DIR/www"/* "$ANDROID_ROOT/build/assets-staged/www/" 2>/dev/null || true
if [ -d "$ASSETS_DIR/www/.well-known" ]; then
  mkdir -p "$ANDROID_ROOT/build/assets-staged/www/.well-known"
  cp -r "$ASSETS_DIR/www/.well-known"/* "$ANDROID_ROOT/build/assets-staged/www/.well-known/" 2>/dev/null || true
fi

# 5. Build unsigned APK with aapt
echo "[5/8] Packaging unsigned APK..."
"$AAPT" package -f \
  -F "$ANDROID_ROOT/build/apk/app-raw.apk" \
  -S "$RES_DIR" \
  -M "$MANIFEST" \
  -I "$ANDROID_JAR" \
  -A "$ANDROID_ROOT/build/assets-staged" \
  2>&1

echo "[5b/8] Adding classes.dex to APK..."
cd "$ANDROID_ROOT/build/dex"
"$ZIP" -r "$ANDROID_ROOT/build/apk/app-raw.apk" classes.dex 2>&1

if [ -d "$ANDROID_ROOT/build/assets-staged/www/.well-known" ]; then
  echo "[5c/8] Adding .well-known assets..."
  cd "$ANDROID_ROOT/build/assets-staged/www"
  "$ZIP" -r "$ANDROID_ROOT/build/apk/app-raw.apk" .well-known/ 2>&1
fi

# 6. Align APK
echo "[6/8] Aligning APK with zipalign..."
"$ZIPALIGN" -f 4 "$ANDROID_ROOT/build/apk/app-raw.apk" "$ANDROID_ROOT/build/out/app-${BUILD_TYPE}-aligned.apk" 2>&1

# 7. Sign APK
echo "[7/8] Signing APK..."
KEYSTORE="$APP_DIR/forge-release.keystore"
DEBUG_KEYSTORE="$APP_DIR/forge-debug.keystore"
OUTPUT_DIR="$APP_DIR/build/outputs/apk/$BUILD_TYPE"
OUTPUT_APK="$OUTPUT_DIR/app-${BUILD_TYPE}.apk"

mkdir -p "$OUTPUT_DIR"

if [ "$BUILD_TYPE" = "release" ]; then
  if [ ! -f "$KEYSTORE" ]; then
    echo "ERROR: Release keystore not found at $KEYSTORE"
    echo "Create it first (owner-controlled): keytool -genkeypair -v -keystore $KEYSTORE -alias forgeone ..."
    exit 1
  fi
  "$APKSIGNER" sign --ks "$KEYSTORE" --ks-key-alias forgeone --ks-pass pass:ForgeOne2026! --key-pass pass:ForgeOne2026! --out "$OUTPUT_APK" "$ANDROID_ROOT/build/out/app-${BUILD_TYPE}-aligned.apk" 2>&1
else
  if [ ! -f "$DEBUG_KEYSTORE" ]; then
    "$KEYTOOL" -genkeypair -v -keystore "$DEBUG_KEYSTORE" -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -storepass android -keypass android -dname "CN=Android Debug,O=Android,C=US" 2>&1
  fi
  "$APKSIGNER" sign --ks "$DEBUG_KEYSTORE" --ks-key-alias androiddebugkey --ks-pass pass:android --key-pass android --out "$OUTPUT_APK" "$ANDROID_ROOT/build/out/app-${BUILD_TYPE}-aligned.apk" 2>&1
fi

# 8. Verify and generate checksums
echo "[8/8] Verifying signature and generating checksums..."
"$APKSIGNER" verify --print-certs "$OUTPUT_APK" 2>&1

SHA256=$("$SHA256SUM" "$OUTPUT_APK" | awk '{print $1}')
echo "$SHA256  $OUTPUT_APK" > "$OUTPUT_DIR/app-${BUILD_TYPE}.apk.sha256"

BUILD_INFO="$OUTPUT_DIR/build-info.json"
cat > "$BUILD_INFO" << 'INNERBUILDEOF'
{
  "buildType": "BUILD_TYPE_PLACEHOLDER",
  "timestamp": "TIMESTAMP_PLACEHOLDER",
  "apk": "APK_PLACEHOLDER",
  "sha256": "SHA256_PLACEHOLDER",
  "size": SIZE_PLACEHOLDER,
  "builder": "forge-one-studio-v0.9.3",
  "tools": { "aapt": true, "javac": true, "d8": true, "apksigner": true, "zipalign": true }
}
INNERBUILDEOF

# Substitute placeholders in build-info.json
sed -i "s|BUILD_TYPE_PLACEHOLDER|$BUILD_TYPE|g" "$BUILD_INFO"
sed -i "s|TIMESTAMP_PLACEHOLDER|$(date -u +%Y-%m-%dT%H:%M:%SZ)|g" "$BUILD_INFO"
sed -i "s|APK_PLACEHOLDER|app-${BUILD_TYPE}.apk|g" "$BUILD_INFO"
sed -i "s|SHA256_PLACEHOLDER|$SHA256|g" "$BUILD_INFO"
sed -i "s|SIZE_PLACEHOLDER|$("$STAT" -c%s "$OUTPUT_APK")|g" "$BUILD_INFO"

echo ""
echo "=== BUILD COMPLETE ==="
ls -la "$OUTPUT_DIR/" 2>&1
echo ""
echo "SHA-256: $SHA256"
echo "Build info: $BUILD_INFO"
