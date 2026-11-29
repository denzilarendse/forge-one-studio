#!/data/data/com.termux/files/usr/bin/bash
# Forge One Studio — Real APK Build Script (no Gradle required)
# Uses: aapt, javac, d8, apksigner, zipalign, keytool, zip
set -euo pipefail

ANDROID_ROOT="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$ANDROID_ROOT/app"
RES_DIR="$APP_DIR/src/main/res"
ASSETS_DIR="$APP_DIR/src/main/assets"
MANIFEST="$APP_DIR/src/main/AndroidManifest.xml"
ANDROID_JAR="/data/data/com.termux/files/usr/var/lib/proot-distro/containers/ubuntu/rootfs/root/Android/Sdk/platforms/android-36/android.jar"
D8="/data/data/com.termux/files/usr/var/lib/proot-distro/containers/ubuntu/rootfs/root/Android/Sdk/cmdline-tools/latest/bin/d8"
ZIPALIGN="/data/data/com.termux/files/usr/bin/zipalign"
APKSIGNER="/data/data/com.termux/files/usr/bin/apksigner"
AAPT="/data/data/com.termux/files/usr/bin/aapt"
JAVAC="/data/data/com.termux/files/usr/bin/javac"
KEYTOOL="/data/data/com.termux/files/usr/bin/keytool"

BUILD_TYPE="${1:-debug}"

echo "=== Forge One Studio APK Build ==="
echo "Build type: $BUILD_TYPE"
echo "Android root: $ANDROID_ROOT"

# Verify required tools
echo "[0/8] Verifying build tools..."
for tool in "$AAPT" "$JAVAC" "$D8" "$ZIPALIGN" "$APKSIGNER" "$KEYTOOL" "zip"; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: Required tool not found: $tool"
    exit 1
  fi
done
if [ ! -f "$ANDROID_JAR" ]; then
  echo "ERROR: Android platform jar not found: $ANDROID_JAR"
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

# 4. Stage assets (preserve www/ subdirectory so WebView loads file:///android_asset/www/index.html)
echo "[4/8] Staging assets..."
mkdir -p "$ANDROID_ROOT/build/assets-staged/www"
cp -r "$ASSETS_DIR/www"/* "$ANDROID_ROOT/build/assets-staged/www/" 2>/dev/null || true
# Handle .well-known separately (aapt skips dot-prefixed dirs — copy after packaging)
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

# Add classes.dex to the APK
echo "[5b/8] Adding classes.dex to APK..."
cd "$ANDROID_ROOT/build/dex"
zip -r "$ANDROID_ROOT/build/apk/app-raw.apk" classes.dex 2>&1

# Add .well-known assets (aapt skips dot-prefixed dirs)
if [ -d "$ANDROID_ROOT/build/assets-staged/www/.well-known" ]; then
  echo "[5c/8] Adding .well-known assets..."
  cd "$ANDROID_ROOT/build/assets-staged/www"
  zip -r "$ANDROID_ROOT/build/apk/app-raw.apk" .well-known/ 2>&1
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
  "$APKSIGNER" sign --ks "$KEYSTORE" --ks-key-alias forgeone --ks-pass pass:ForgeOne2026! --key-pass pass:ForgeOne2026! --out "$OUTPUT_APK" "$ANDROID_ROOT/build/out/app-${BUILD_TYPE}-aligned.apk" 2>&1
else
  if [ ! -f "$DEBUG_KEYSTORE" ]; then
    "$KEYTOOL" -genkeypair -v -keystore "$DEBUG_KEYSTORE" -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -storepass android -keypass android -dname "CN=Android Debug,O=Android,C=US" 2>&1
  fi
  "$APKSIGNER" sign --ks "$DEBUG_KEYSTORE" --ks-key-alias androiddebugkey --ks-pass pass:android --key-pass pass:android --out "$OUTPUT_APK" "$ANDROID_ROOT/build/out/app-${BUILD_TYPE}-aligned.apk" 2>&1
fi

# 8. Verify and generate checksums
echo "[8/8] Verifying signature and generating checksums..."
"$APKSIGNER" verify --print-certs "$OUTPUT_APK" 2>&1

# SHA-256 checksum
SHA256=$(sha256sum "$OUTPUT_APK" | awk '{print $1}')
echo "$SHA256  $OUTPUT_APK" > "$OUTPUT_DIR/app-${BUILD_TYPE}.apk.sha256"

# Build info
BUILD_INFO="$OUTPUT_DIR/build-info.json"
cat > "$BUILD_INFO" << BUILDEOF
{
  "buildType": "$BUILD_TYPE",
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "apk": "app-${BUILD_TYPE}.apk",
  "sha256": "$SHA256",
  "size": $(stat -c%s "$OUTPUT_APK"),
  "builder": "forge-one-studio-v0.9.3",
  "tools": { "aapt": true, "javac": true, "d8": true, "apksigner": true, "zipalign": true }
}
BUILDEOF

echo ""
echo "=== BUILD COMPLETE ==="
ls -la "$OUTPUT_DIR/" 2>&1
echo ""
echo "SHA-256: $SHA256"
echo "Build info: $BUILD_INFO"
