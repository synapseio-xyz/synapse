#!/bin/bash
set -euo pipefail

ANCHOR_VERSION="0.32.1"
# Agave CLI for keygen and the local validator. `anchor build` uses this CLI's
# cargo-build-sbf. Override with SOLANA_RELEASE=vX.Y.Z when you need a pin.
SOLANA_RELEASE="${SOLANA_RELEASE:-stable}"

echo "Installing Solana (${SOLANA_RELEASE})..."
sh -c "$(curl -sSfL "https://release.anza.xyz/${SOLANA_RELEASE}/install")"
export PATH="${HOME}/.local/share/solana/install/active_release/bin:${HOME}/.cargo/bin:${PATH}"

echo "Installing Anchor ${ANCHOR_VERSION}..."
mkdir -p "${HOME}/.cargo/bin"
ANCHOR_TARGET="$(rustc -vV | awk '/^host:/{print $2}')"
ANCHOR_URL="https://github.com/coral-xyz/anchor/releases/download/v${ANCHOR_VERSION}/anchor-${ANCHOR_VERSION}-${ANCHOR_TARGET}"
if ! curl -fsSL -o "${HOME}/.cargo/bin/anchor" "${ANCHOR_URL}"; then
  echo "Release binary unavailable; building avm and installing ${ANCHOR_VERSION}."
  cargo install --git https://github.com/coral-xyz/anchor --tag "v${ANCHOR_VERSION}" avm --locked --force
  avm install "${ANCHOR_VERSION}"
  avm use "${ANCHOR_VERSION}"
fi
chmod +x "${HOME}/.cargo/bin/anchor"

echo "Installing Node dependencies..."
npm install
npm install --prefix program

echo "Building the Solana program..."
(cd program && anchor build)

echo "Done."
anchor --version
solana --version
