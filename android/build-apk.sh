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

BUILD_TYPE="${1:-debug}"

echo "=== Forge One Studio APK Build ==="
echo "Build type: $BUILD_TYPE"

# Clean
rm -rf "$ANDROID_ROOT/build"
mkdir -p "$ANDROID_ROOT/build"/{obj,dex,apk,out,assets-staged}

# 1. Compile resources with aapt (generates R.java)
echo "[1/7] Compiling resources with aapt..."
aapt package -f \
  -m \
  -J "$ANDROID_ROOT/build/obj" \
  -S "$RES_DIR" \
  -M "$MANIFEST" \
  -I "$ANDROID_JAR" \
  2>&1

# 2. Compile Java with javac
echo "[2/7] Compiling Java sources..."
mkdir -p "$ANDROID_ROOT/build/obj/classes"
javac -source 8 -target 8 \
  -Xlint:-options \
  -bootclasspath "$ANDROID_JAR" \
  -classpath "$ANDROID_ROOT/build/obj" \
  -d "$ANDROID_ROOT/build/obj/classes" \
  "$APP_DIR/src/main/java/com/forgeone/app/MainActivity.java" \
  "$ANDROID_ROOT/build/obj/com/forgeone/app/R.java" \
  2>&1

# 3. Convert Java classes to dex with d8
echo "[3/7] Converting to dex with d8..."
"$D8" --release \
  --output "$ANDROID_ROOT/build/dex" \
  --lib "$ANDROID_JAR" \
  "$ANDROID_ROOT/build/obj/classes/com/forgeone/app/MainActivity.class" \
  "$ANDROID_ROOT/build/obj/classes/com/forgeone/app/R.class" \
  2>&1

# 4. Stage assets (preserve www/ subdirectory so WebView loads file:///android_asset/www/index.html)
echo "[4/7] Staging assets..."
mkdir -p "$ANDROID_ROOT/build/assets-staged/www"
cp -r "$ASSETS_DIR/www"/* "$ANDROID_ROOT/build/assets-staged/www/" 2>/dev/null || true
# Handle .well-known separately (aapt skips dot-prefixed dirs — copy after packaging)
if [ -d "$ASSETS_DIR/www/.well-known" ]; then
  mkdir -p "$ANDROID_ROOT/build/assets-staged/www/.well-known"
  cp -r "$ASSETS_DIR/www/.well-known"/* "$ANDROID_ROOT/build/assets-staged/www/.well-known/" 2>/dev/null || true
fi

# 5. Build unsigned APK with aapt
echo "[5/7] Packaging unsigned APK..."
aapt package -f \
  -F "$ANDROID_ROOT/build/apk/app-raw.apk" \
  -S "$RES_DIR" \
  -M "$MANIFEST" \
  -I "$ANDROID_JAR" \
  -A "$ANDROID_ROOT/build/assets-staged" \
  2>&1

# Add classes.dex to the APK (run zip from dex dir so path inside APK is just classes.dex)
echo "[5b] Adding classes.dex to APK..."
cd "$ANDROID_ROOT/build/dex"
zip -r "$ANDROID_ROOT/build/apk/app-raw.apk" classes.dex 2>&1

# Add .well-known assets (aapt skips dot-prefixed dirs)
if [ -d "$ANDROID_ROOT/build/assets-staged/www/.well-known" ]; then
  echo "[5c] Adding .well-known assets..."
  cd "$ANDROID_ROOT/build/assets-staged/www"
  zip -r "$ANDROID_ROOT/build/apk/app-raw.apk" .well-known/ 2>&1
fi

# 6. Align APK
echo "[6/7] Aligning APK with zipalign..."
zipalign -f 4 "$ANDROID_ROOT/build/apk/app-raw.apk" "$ANDROID_ROOT/build/out/app-${BUILD_TYPE}-aligned.apk" 2>&1

# 7. Sign APK
echo "[7/7] Signing APK..."
KEYSTORE="$APP_DIR/forge-release.keystore"
DEBUG_KEYSTORE="$APP_DIR/forge-debug.keystore"

if [ "$BUILD_TYPE" = "release" ]; then
  mkdir -p "$APP_DIR/build/outputs/apk/release"
  apksigner sign --ks "$KEYSTORE" --ks-key-alias forgeone --ks-pass pass:ForgeOne2026! --key-pass pass:ForgeOne2026! --out "$APP_DIR/build/outputs/apk/release/app-release.apk" "$ANDROID_ROOT/build/out/app-${BUILD_TYPE}-aligned.apk" 2>&1
else
  if [ ! -f "$DEBUG_KEYSTORE" ]; then
    keytool -genkeypair -v -keystore "$DEBUG_KEYSTORE" -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -storepass android -keypass android -dname "CN=Android Debug,O=Android,C=US" 2>&1
  fi
  mkdir -p "$APP_DIR/build/outputs/apk/debug"
  apksigner sign --ks "$DEBUG_KEYSTORE" --ks-key-alias androiddebugkey --ks-pass pass:android --key-pass pass:android --out "$APP_DIR/build/outputs/apk/debug/app-debug.apk" "$ANDROID_ROOT/build/out/app-${BUILD_TYPE}-aligned.apk" 2>&1
fi

echo ""
echo "=== BUILD COMPLETE ==="
ls -la "$APP_DIR/build/outputs/apk/$BUILD_TYPE/" 2>&1
echo ""
echo "APK contents:"
unzip -l "$APP_DIR/build/outputs/apk/$BUILD_TYPE/app-${BUILD_TYPE}.apk" 2>&1
echo ""
echo "Verifying signature..."
apksigner verify --print-certs "$APP_DIR/build/outputs/apk/$BUILD_TYPE/app-${BUILD_TYPE}.apk" 2>&1
