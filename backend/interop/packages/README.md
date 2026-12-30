# APT and RPM installation test

From the repository root follow the [integration setup](../../README.md#verify-changes). Supply a
disposable `APIV3_TEST_DATABASE_URL` with a database name ending in `_test`. The Compose test
profile provides one.

```sh
podman-compose --profile test up -d testdb
export APIV3_TEST_DATABASE_URL=postgres://app:test@127.0.0.1:55433/apiv3_test
bash backend/interop/packages/check.sh
```

Run on x86-64 Linux with rootless Podman and DNF 5. The test uses temporary keys to publish two
versions of a sample package through the Rust release pipeline. APT runs in a Debian container with
a temporary source list. It checks InRelease and downloads a SHA-512 by-hash index. DNF runs in a
Podman user namespace with a temporary installation root and both metadata and RPM signature checks
enabled.

The test verifies the installed file after the first installation and after the upgrade. It also
checks the client-visible publication, renewal and pause states. The Debian container uses the host
network to reach the loopback test API. The host package database and repositories are unchanged.
