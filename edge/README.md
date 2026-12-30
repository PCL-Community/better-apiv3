# apiv3-edge (Pure ISO C11 Public-Read Edge Server)

Zero-framework, multi-threaded POSIX C11 HTTP/1.1 public-read server for `better-apiv3`.

## Architecture

- **Event loop**: `kqueue` (macOS, round-robin acceptor) / `epoll` + `SO_REUSEPORT` (Linux) with one non-blocking reactor thread per worker (`EDGE_WORKERS`).
- **Wire-ready response cache**: Sharded `pthread_rwlock` + atomic refcounted `CacheEntry` storing pre-formatted HTTP/1.1 headers and pre-compressed `gzip` (`zlib`) + `304 Not Modified` buffers; cache hits write in a single `writev(fd, iov, 3)` syscall with zero per-request `malloc`.
- **Direct storage**: Parameterized PostgreSQL (`libpq`) queries for `/v3/health`, `/v3/ready`, `/v3/:org/:project/channels/:channel/head`, `/v3/:org/:project/indexes/:sha.json`, `/v3/:org/:project/delegations/:sha.json`, and `/v3/:org/:project/announcements`, plus a lightweight zero-dependency Redis TCP RESP client for readiness and async batched rate limiting.

## Build & Run

```sh
make -C edge build
HOST=0.0.0.0 PORT=3000 EDGE_WORKERS=2 \
  DATABASE_URL="postgres://app:devpassword@127.0.0.1:5432/better_apiv3" \
  REDIS_URL="redis://127.0.0.1:6379" \
  ./edge/bin/apiv3-edge
```
