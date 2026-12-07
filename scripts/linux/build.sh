#!/usr/bin/env bash
# Compilation de Fish pour Linux, exécutée dans un conteneur Ubuntu 22.04 (voir scripts/linux/build.mjs).
# Sources : /src (lecture seule) — paquets produits : /out
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

echo "==> Dépendances système"
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  ca-certificates curl wget file xz-utils xdg-utils build-essential pkg-config \
  libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf >/dev/null

echo "==> Node.js"
NODE=v22.21.1
if [ ! -x "/opt/node-$NODE-linux-x64/bin/node" ]; then
  curl -fsSL "https://nodejs.org/dist/$NODE/node-$NODE-linux-x64.tar.xz" | tar -xJ -C /opt
fi
export PATH="/opt/node-$NODE-linux-x64/bin:$PATH"

echo "==> Rust"
if [ ! -x "$HOME/.cargo/bin/cargo" ]; then
  curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal >/dev/null
fi
. "$HOME/.cargo/env"

echo "==> Copie des sources (sans les fichiers compilés pour Windows)"
mkdir -p /build
cd /src
tar --exclude=./node_modules --exclude=./src-tauri/target --exclude=./dist --exclude=./dist-linux -cf - . | tar -xf - -C /build
cd /build

echo "==> Dépendances JavaScript"
npm ci --no-audit --no-fund

echo "==> Compilation (deb, rpm, AppImage)"
# AppImage dans un conteneur : pas de FUSE, on extrait les outils au lieu de les monter
export APPIMAGE_EXTRACT_AND_RUN=1
export CARGO_TARGET_DIR=/cible
npx tauri build

echo "==> Paquets"
mkdir -p /out
find /cible/release/bundle \( -name '*.deb' -o -name '*.rpm' -o -name '*.AppImage' \) -exec cp -v {} /out/ \;
