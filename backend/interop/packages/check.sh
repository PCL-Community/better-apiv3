#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

[[ $(id -u) != 0 && $(uname -m) = x86_64 ]] || {
    echo 'Use rootless Podman on x86_64 Linux' >&2
    exit 1
}

for tool in cargo node podman gpg gpgconf gpgv \
    dnf5 rpmbuild rpmsign createrepo_c dpkg-deb dpkg zip gzip curl xz; do
    command -v "$tool" >/dev/null || {
        echo "Missing $tool" >&2
        exit 1
    }
done

: "$APIV3_TEST_DATABASE_URL"

work="$(mktemp -d)"
apt=

cleanup() {
    if [[ -n "$apt" ]]; then
        podman rm -f "$apt" >/dev/null || :
    fi

    podman unshare rm -rf -- "$work"
}

trap cleanup EXIT
trap 'exit 130' INT TERM

apt=$(
    podman run --rm --network=host -d \
        docker.io/library/node:24-trixie-slim sh -c 'trap "exit 0" TERM; sleep 1200 & wait'
)
export APIV3_TEST_APT="$apt" APIV3_TEST_RPM="$work/install"
mkdir -p "$APIV3_TEST_RPM"

cargo test --locked --lib signed_packages -- --ignored --nocapture
