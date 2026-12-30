#!/usr/bin/env bash
set -euo pipefail

base="$1"
version="$2"
key="$3"
apt="$APIV3_TEST_APT"
root="$APIV3_TEST_RPM"

[[ "$base" =~ ^http://127\.0\.0\.1:[0-9]+/v3/test/desktop$ && "$apt" =~ ^[0-9a-f]{64}$ ]]
[[ -d "$root" && "$root" != / && "$root" = /*/install && "$key" =~ ^[0-9a-f]{64}$ ]]

operation=upgrade

if [[ ! -f "$root/etc/yum.repos.d/lab.repo" ]]; then
    operation=install
    mkdir -p "$root/etc/yum.repos.d"

    cat >"$root/etc/yum.repos.d/lab.repo" <<REPO
[lab]
name=Local API v3 build
baseurl=$base/rpm/stable/x86_64
gpgkey=$base/rpm/key.asc
gpgcheck=1
repo_gpgcheck=1
enabled=1
skip_if_unavailable=0
REPO

    curl --noproxy '*' -fsS "$base/deb/key.gpg?sha256=$key" |
        podman exec -i "$apt" sh -ec \
            'cat >/etc/apt/keyrings/lab.gpg; chmod 644 /etc/apt/keyrings/lab.gpg'

    podman exec "$apt" sh -ec 'rm -f /etc/apt/sources.list.d/*
        echo "deb [signed-by=/etc/apt/keyrings/lab.gpg] $1/deb stable main" >/etc/apt/sources.list' -- "$base"
fi

podman exec "$apt" sh -ec \
    'apt-get -o Debug::Acquire::http=true -o APT::Update::Error-Mode=any update; apt-get -y install sample-desktop' \
    >"$root/apt.log" 2>&1 || {
    cat "$root/apt.log"
    exit 1
}

grep '/by-hash/SHA512/' "$root/apt.log"
test "$(podman exec "$apt" cat /usr/share/sample-desktop/version)" = "$version"

podman unshare dnf5 --no-plugins -y \
    --installroot="$root" --releasever=45 \
    --repo=lab --refresh \
    "$operation" sample-desktop
test "$(cat "$root/usr/share/sample-desktop/version")" = "$version"

echo "APT and DNF verified $operation of $version"
