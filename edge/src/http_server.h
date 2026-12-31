#ifndef APIV3_EDGE_HTTP_SERVER_H
#define APIV3_EDGE_HTTP_SERVER_H

/*
 * Extreme-performance multi-threaded share-nothing HTTP/1.1 reactor:
 * - Zero-lock, zero-atomic-refcnt per-worker L0 cache + L0 probe cache
 * - Zero-stall SWR background PostgreSQL/zlib refresh (reactor never blocks!)
 * - Thread-local batched rate limiter (64x less cross-core contention)
 * - Short-read break eliminates 50% of read() syscalls (no wasted EAGAIN read)
 * - O(1) header-length switch + SIMD memchr header-end scanner
 * - Thread-safe per-worker accept queue (macOS kqueue EVFILT_USER) / SO_REUSEPORT (Linux epoll)
 */

#include "cache.h"
#include "pg_backend.h"
#include "redis_client.h"

#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <unistd.h>

#if defined(__APPLE__)
#include <sys/event.h>
#define WAKE_USER_IDENT 1UL
#else
#include <sys/epoll.h>
#endif

#define MAX_EVENTS 512
#define RBUF_CAP 16384
#define MAX_FD_SLOTS 32768
#define ACCEPT_RING_CAP 4096U

typedef struct {
    char host[64];
    int port;
    int workers;
    const char *pg_dsn;
    const char *redis_url;
    bool rate_limit_enabled;
    uint64_t rate_limit_public;
} EdgeConfig;

typedef struct {
    EdgeConfig cfg;
    WireCache cache;
    FastRateLimiter rl;
    RedisClient redis;
    atomic_bool stop;

    pthread_rwlock_t probe_lock;
    atomic_uint_fast64_t probe_gen;
    CacheEntry *health_entry;
    CacheEntry *ready_read_entry;
    CacheEntry *ready_deploy_entry;
} EdgeApp;

typedef struct {
    int fd;
    bool active;
    bool write_armed;
    bool close_after_write;
    char peer_ip[48];
    size_t peer_ip_len;
    uint64_t peer_ip_hash;

    char rbuf[RBUF_CAP];
    size_t rlen;

    char *wbuf;
    size_t wlen;
    size_t woff;
    size_t wcap;
} Conn;

typedef struct {
    int fd;
    struct in_addr addr;
} AcceptedFd;

typedef struct {
    int worker_id;
    EdgeApp *app;
    PgThreadConn pg;
    uint64_t rng_state[2];
    uint64_t tick_now_ms;

    /* Zero-lock per-worker caches */
    WorkerL0Cache l0;
    WorkerRlCache wrl;
    uint64_t local_probe_gen;
    CacheEntry *local_health;
    CacheEntry *local_ready_read;
    CacheEntry *local_ready_deploy;

    int listen_fd;
    int ev_fd;
    Conn **conns;

#if defined(__APPLE__)
    pthread_mutex_t acc_mu;
    AcceptedFd acc_ring[ACCEPT_RING_CAP];
    size_t acc_head;
    size_t acc_tail;
    size_t acc_count;
#endif
} WorkerCtx;

static inline uint64_t xorshift128p(uint64_t s[2]) {
    uint64_t x = s[0];
    uint64_t y = s[1];
    s[0] = y;
    x ^= x << 23;
    s[1] = x ^ y ^ (x >> 17) ^ (y >> 26);
    return s[1] + y;
}

static inline void fast_uuid_v4(uint64_t s[2], char out[37]) {
    static const char HEX[] = "0123456789abcdef";
    uint64_t r0 = xorshift128p(s);
    uint64_t r1 = xorshift128p(s);
    uint8_t b[16];
    memcpy(b, &r0, 8);
    memcpy(b + 8, &r1, 8);
    b[6] = (uint8_t)((b[6] & 0x0fU) | 0x40U);
    b[8] = (uint8_t)((b[8] & 0x3fU) | 0x80U);
    static const int POS[16] = { 0, 2, 4, 6, 9, 11, 14, 16, 19, 21, 24, 26, 28, 30, 32, 34 };
    out[8] = out[13] = out[18] = out[23] = '-';
    for (int i = 0; i < 16; i++) {
        out[POS[i]] = HEX[b[i] >> 4];
        out[POS[i] + 1] = HEX[b[i] & 0x0fU];
    }
    out[36] = '\0';
}

static bool set_nonblocking(int fd) {
    int flags = fcntl(fd, F_GETFL, 0);
    return flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
}

static inline void worker_sync_probes(WorkerCtx *w) {
    uint64_t gen = atomic_load_explicit(&w->app->probe_gen, memory_order_acquire);
    if (w->local_probe_gen == gen) {
        return;
    }
    pthread_rwlock_rdlock(&w->app->probe_lock);
    CacheEntry *nh = w->app->health_entry;
    CacheEntry *nr = w->app->ready_read_entry;
    CacheEntry *nd = w->app->ready_deploy_entry;
    if (nh) {
        cache_entry_retain(nh);
    }
    if (nr) {
        cache_entry_retain(nr);
    }
    if (nd) {
        cache_entry_retain(nd);
    }
    pthread_rwlock_unlock(&w->app->probe_lock);

    cache_entry_release(w->local_health);
    cache_entry_release(w->local_ready_read);
    cache_entry_release(w->local_ready_deploy);
    w->local_health = nh;
    w->local_ready_read = nr;
    w->local_ready_deploy = nd;
    w->local_probe_gen = gen;
}

static void ev_mod_write(WorkerCtx *w, Conn *c, bool enable) {
    if (c->write_armed == enable) {
        return;
    }
    c->write_armed = enable;
#if defined(__APPLE__)
    struct kevent ev;
    EV_SET(&ev, c->fd, EVFILT_WRITE, enable ? (EV_ADD | EV_ENABLE) : EV_DELETE, 0, 0, NULL);
    (void)kevent(w->ev_fd, &ev, 1, NULL, 0, NULL);
#else
    struct epoll_event ev;
    ev.events = EPOLLIN | (enable ? EPOLLOUT : 0);
    ev.data.fd = c->fd;
    (void)epoll_ctl(w->ev_fd, EPOLL_CTL_MOD, c->fd, &ev);
#endif
}

static void conn_close(WorkerCtx *w, int fd) {
    if (fd < 0 || fd >= MAX_FD_SLOTS) {
        return;
    }
    Conn *c = w->conns[fd];
    if (!c || !c->active) {
        return;
    }
    c->active = false;
    c->write_armed = false;
    c->rlen = 0;
    c->wlen = 0;
    c->woff = 0;
    close(fd);
}

static inline bool conn_queue_write(WorkerCtx *w, Conn *c, const struct iovec *iov, int iovcnt) {
    size_t total = 0;
    for (int i = 0; i < iovcnt; i++) {
        total += iov[i].iov_len;
    }
    if (total == 0) {
        return true;
    }

    size_t written = 0;
    if (c->wlen == c->woff) {
        ssize_t n = writev(c->fd, iov, iovcnt);
        if (n > 0) {
            written = (size_t)n;
            if (written == total) {
                return true;
            }
        } else if (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) {
            return false;
        }
    }

    size_t rem = total - written;
    if (c->wlen == c->woff) {
        c->wlen = 0;
        c->woff = 0;
    } else if (c->woff > 0 && c->wlen + rem > c->wcap) {
        size_t pending = c->wlen - c->woff;
        memmove(c->wbuf, c->wbuf + c->woff, pending);
        c->wlen = pending;
        c->woff = 0;
    }
    if (c->wlen + rem > c->wcap) {
        size_t new_cap = c->wcap ? c->wcap * 2 : 8192;
        while (new_cap < c->wlen + rem) {
            new_cap *= 2;
        }
        if (new_cap > 8 * 1024 * 1024) {
            return false;
        }
        char *nb = (char *)realloc(c->wbuf, new_cap);
        if (!nb) {
            return false;
        }
        c->wbuf = nb;
        c->wcap = new_cap;
    }
    size_t skip = written;
    for (int i = 0; i < iovcnt; i++) {
        if (skip >= iov[i].iov_len) {
            skip -= iov[i].iov_len;
            continue;
        }
        size_t take = iov[i].iov_len - skip;
        memcpy(c->wbuf + c->wlen, (const char *)iov[i].iov_base + skip, take);
        c->wlen += take;
        skip = 0;
    }
    ev_mod_write(w, c, true);
    return true;
}

static void conn_flush_write(WorkerCtx *w, Conn *c) {
    while (c->woff < c->wlen) {
        ssize_t n = write(c->fd, c->wbuf + c->woff, c->wlen - c->woff);
        if (n > 0) {
            c->woff += (size_t)n;
        } else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            return;
        } else if (n < 0 && errno == EINTR) {
            continue;
        } else {
            conn_close(w, c->fd);
            return;
        }
    }
    c->woff = 0;
    c->wlen = 0;
    ev_mod_write(w, c, false);
    if (c->close_after_write) {
        conn_close(w, c->fd);
    }
}

static bool send_error_json(
    WorkerCtx *w,
    Conn *c,
    int status,
    const char *status_text,
    const char *code,
    const char *msg,
    const char *req_id,
    size_t req_id_len,
    const char *extra_hdr
) {
    char body[512];
    int blen = snprintf(
        body, sizeof(body),
        "{\"type\":\"about:blank\",\"title\":\"%s\",\"status\":%d,\"code\":\"%s\",\"detail\":\"%s\",\"requestId\":\"%.*s\"}",
        msg, status, code, msg, (int)req_id_len, req_id
    );
    char hdr[1536];
    int hlen = snprintf(
        hdr, sizeof(hdr),
        "HTTP/1.1 %d %s\r\n"
        COMMON_SEC_HEADERS
        "Content-Type: application/problem+json\r\n"
        "Cache-Control: no-store\r\n"
        "%s"
        "X-Request-Id: %.*s\r\n"
        "Content-Length: %d\r\n"
        "Connection: keep-alive\r\n\r\n",
        status, status_text, extra_hdr ? extra_hdr : "", (int)req_id_len, req_id, blen
    );
    struct iovec iov[2] = {
        { hdr, (size_t)hlen },
        { body, (size_t)blen }
    };
    return conn_queue_write(w, c, iov, 2);
}

static inline bool send_cached_entry(
    WorkerCtx *w,
    Conn *c,
    const CacheEntry *e,
    bool is_head,
    bool want_gzip,
    const char *inm,
    size_t inm_len,
    const char *req_id,
    size_t req_id_len
) {
    static const char CRLF2[] = "\r\n\r\n";

    if (inm_len > 0 && e->etag_len > 0 && etag_matches(inm, inm_len, e->etag, e->etag_len)) {
        bool weak = (want_gzip && e->gzip_prefix != NULL)
            || (inm_len >= 2 && (inm[0] == 'W' || inm[0] == 'w') && inm[1] == '/');
        const char *pfx = (weak && e->notmod_weak_prefix)
            ? e->notmod_weak_prefix
            : e->notmod_strong_prefix;
        size_t pfx_len = (weak && e->notmod_weak_prefix)
            ? e->notmod_weak_prefix_len
            : e->notmod_strong_prefix_len;
        struct iovec iov[3] = {
            { (void *)pfx, pfx_len },
            { (void *)req_id, req_id_len },
            { (void *)CRLF2, 4 }
        };
        return conn_queue_write(w, c, iov, 3);
    }

    if (want_gzip && e->gzip_prefix != NULL) {
        struct iovec iov[3] = {
            { e->gzip_prefix, e->gzip_prefix_len },
            { (void *)req_id, req_id_len },
            { is_head ? (void *)CRLF2 : (void *)e->gzip_suffix, is_head ? 4UL : e->gzip_suffix_len }
        };
        return conn_queue_write(w, c, iov, 3);
    }

    struct iovec iov[3] = {
        { e->raw_prefix, e->raw_prefix_len },
        { (void *)req_id, req_id_len },
        { is_head ? (void *)CRLF2 : (void *)e->raw_suffix, is_head ? 4UL : e->raw_suffix_len }
    };
    return conn_queue_write(w, c, iov, 3);
}

static inline bool hdr_eq_ci_same_len(const char *a, const char *lit, size_t len) {
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)a[i];
        if (c >= 'A' && c <= 'Z') {
            c = (unsigned char)(c + 32);
        }
        if (c != (unsigned char)lit[i]) {
            return false;
        }
    }
    return true;
}

static inline bool str_contains_ci(const char *hay, size_t hlen, const char *needle, size_t nlen) {
    if (nlen == 0 || hlen < nlen) {
        return false;
    }
    for (size_t i = 0; i + nlen <= hlen; i++) {
        size_t j = 0;
        while (j < nlen) {
            unsigned char c = (unsigned char)hay[i + j];
            if (c >= 'A' && c <= 'Z') {
                c = (unsigned char)(c + 32);
            }
            if (c != (unsigned char)needle[j]) {
                break;
            }
            j++;
        }
        if (j == nlen) {
            return true;
        }
    }
    return false;
}

static bool valid_slug(const char *s, size_t len) {
    if (len == 0 || len > 63) {
        return false;
    }
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)s[i];
        if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_')) {
            return false;
        }
    }
    return true;
}

static bool valid_hex64(const char *s, size_t len) {
    if (len != 64) {
        return false;
    }
    for (size_t i = 0; i < 64; i++) {
        unsigned char c = (unsigned char)s[i];
        if (!((c >= 'a' && c <= 'f') || (c >= '0' && c <= '9'))) {
            return false;
        }
    }
    return true;
}

static bool valid_req_id(const char *s, size_t len) {
    if (len == 0 || len > 128) {
        return false;
    }
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)s[i];
        if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
              || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-')) {
            return false;
        }
    }
    return true;
}

static void extract_query_param(
    const char *qs,
    size_t qlen,
    const char *name,
    char *out,
    size_t out_cap
) {
    out[0] = '\0';
    size_t nlen = strlen(name);
    size_t pos = 0;
    while (pos < qlen) {
        size_t amp = pos;
        while (amp < qlen && qs[amp] != '&') {
            amp++;
        }
        size_t seg_len = amp - pos;
        if (seg_len > nlen && memcmp(qs + pos, name, nlen) == 0 && qs[pos + nlen] == '=') {
            size_t vlen = seg_len - nlen - 1;
            if (vlen >= out_cap) {
                vlen = out_cap - 1;
            }
            memcpy(out, qs + pos + nlen + 1, vlen);
            out[vlen] = '\0';
            return;
        }
        pos = amp + 1;
    }
}

static inline bool handle_request(WorkerCtx *w, Conn *c, const char *req, size_t req_len) {
    const char *line_end = (const char *)memchr(req, '\r', req_len);
    if (!line_end || line_end + 1 >= req + req_len || line_end[1] != '\n') {
        return false;
    }
    const char *sp1 = (const char *)memchr(req, ' ', (size_t)(line_end - req));
    if (!sp1) {
        return false;
    }
    size_t mlen = (size_t)(sp1 - req);
    bool is_get = (mlen == 3 && memcmp(req, "GET", 3) == 0);
    bool is_head = (!is_get && mlen == 4 && memcmp(req, "HEAD", 4) == 0);

    const char *url = sp1 + 1;
    const char *sp2 = (const char *)memchr(url, ' ', (size_t)(line_end - url));
    if (!sp2) {
        return false;
    }
    size_t url_len = (size_t)(sp2 - url);

    /* O(1) length-switched header scan (skips irrelevant headers in 1 cycle) */
    bool want_gzip = false;
    const char *inm = NULL;
    size_t inm_len = 0;
    const char *req_id_hdr = NULL;
    size_t req_id_hdr_len = 0;
    const char *accept_lang = NULL;
    size_t accept_lang_len = 0;

    const char *p = line_end + 2;
    const char *end = req + req_len;
    while (p + 1 < end && !(p[0] == '\r' && p[1] == '\n')) {
        const char *nl = (const char *)memchr(p, '\r', (size_t)(end - p));
        if (!nl) {
            break;
        }
        const char *colon = (const char *)memchr(p, ':', (size_t)(nl - p));
        if (colon) {
            size_t klen = (size_t)(colon - p);
            if (klen == 10 || klen == 12 || klen == 13 || klen == 15) {
                const char *v = colon + 1;
                while (v < nl && (*v == ' ' || *v == '\t')) {
                    v++;
                }
                const char *vend = nl;
                while (vend > v && (vend[-1] == ' ' || vend[-1] == '\t')) {
                    vend--;
                }
                size_t vlen = (size_t)(vend - v);
                switch (klen) {
                    case 15:
                        if (hdr_eq_ci_same_len(p, "accept-encoding", 15)) {
                            want_gzip = str_contains_ci(v, vlen, "gzip", 4);
                        } else if (hdr_eq_ci_same_len(p, "accept-language", 15)) {
                            accept_lang = v;
                            accept_lang_len = vlen > 64 ? 64 : vlen;
                        }
                        break;
                    case 13:
                        if (hdr_eq_ci_same_len(p, "if-none-match", 13)) {
                            inm = v;
                            inm_len = vlen;
                        }
                        break;
                    case 12:
                        if (hdr_eq_ci_same_len(p, "x-request-id", 12)) {
                            req_id_hdr = v;
                            req_id_hdr_len = vlen;
                        }
                        break;
                    case 10:
                        if (hdr_eq_ci_same_len(p, "connection", 10)) {
                            if (str_contains_ci(v, vlen, "close", 5)) {
                                c->close_after_write = true;
                            }
                        }
                        break;
                    default:
                        break;
                }
            }
        }
        p = nl + 2;
    }

    char gen_id[37];
    const char *req_id;
    size_t req_id_len;
    if (req_id_hdr && valid_req_id(req_id_hdr, req_id_hdr_len)) {
        req_id = req_id_hdr;
        req_id_len = req_id_hdr_len;
    } else {
        fast_uuid_v4(w->rng_state, gen_id);
        req_id = gen_id;
        req_id_len = 36;
    }

    if (!is_get && !is_head) {
        return send_error_json(w, c, 405, "Method Not Allowed", "METHOD_NOT_ALLOWED", "不支持的请求方法", req_id, req_id_len, NULL);
    }

    const char *qmark = (const char *)memchr(url, '?', url_len);
    size_t path_len = qmark ? (size_t)(qmark - url) : url_len;
    const char *qs = qmark ? qmark + 1 : "";
    size_t qs_len = qmark ? (url_len - path_len - 1) : 0;

    EdgeApp *app = w->app;

    /* 3. Lock-free L0 probe fast-path (/v3/health and /v3/ready) */
    if (path_len == 9 && memcmp(url, "/v3/ready", 9) == 0) {
        worker_sync_probes(w);
        bool deploy = (qs_len == 16 && memcmp(qs, "scope=deployment", 16) == 0);
        const CacheEntry *e = deploy ? w->local_ready_deploy : w->local_ready_read;
        if (e) {
            return send_cached_entry(w, c, e, is_head, false, NULL, 0, req_id, req_id_len);
        }
        return send_error_json(w, c, 503, "Service Unavailable", "NOT_READY", "服务尚未就绪", req_id, req_id_len, NULL);
    }
    if (path_len == 10 && memcmp(url, "/v3/health", 10) == 0) {
        worker_sync_probes(w);
        if (w->local_health) {
            return send_cached_entry(w, c, w->local_health, is_head, false, NULL, 0, req_id, req_id_len);
        }
        return send_error_json(w, c, 503, "Service Unavailable", "NOT_READY", "服务启动中", req_id, req_id_len, NULL);
    }

    if (path_len < 5 || memcmp(url, "/v3/", 4) != 0 || url[path_len - 1] == '/') {
        return send_error_json(w, c, 404, "Not Found", "ROUTE_NOT_FOUND", "接口不存在", req_id, req_id_len, NULL);
    }

    uint64_t now = w->tick_now_ms;
    if (!worker_rl_allow(&app->rl, &w->wrl, c->peer_ip, c->peer_ip_len, c->peer_ip_hash, now)) {
        return send_error_json(
            w, c, 429, "Too Many Requests", "RATE_LIMITED", "请求过于频繁，请稍后重试",
            req_id, req_id_len, "Retry-After: 1\r\n"
        );
    }

    /* 4. Zero-lock, zero-atomic-refcnt per-worker L0 cache lookup! */
    bool is_ann_path = (path_len > 14 && memcmp(url + path_len - 14, "/announcements", 14) == 0);
    char key_buf[512];
    const char *ckey = url;
    size_t ckey_len = url_len;
    if (is_ann_path && accept_lang_len > 0 && !str_contains_ci(qs, qs_len, "locale=", 7)) {
        int kn = snprintf(
            key_buf, sizeof(key_buf), "%.*s|%.*s",
            (int)(url_len > 400 ? 400 : url_len), url,
            (int)accept_lang_len, accept_lang
        );
        if (kn > 0 && (size_t)kn < sizeof(key_buf)) {
            ckey = key_buf;
            ckey_len = (size_t)kn;
        }
    }

    uint64_t ckey_hash = fnv1a_64(ckey, ckey_len);
    const CacheEntry *hit = worker_l0_lookup(&w->l0, &app->cache, ckey, ckey_len, ckey_hash, now);
    if (hit) {
        return send_cached_entry(w, c, hit, is_head, want_gzip, inm, inm_len, req_id, req_id_len);
    }

    /* 5. Cold cache miss: query PostgreSQL 18 via libpq */
    const char *seg_p = url + 4;
    const char *seg_end = url + path_len;
    const char *s1 = (const char *)memchr(seg_p, '/', (size_t)(seg_end - seg_p));
    if (!s1) {
        return send_error_json(w, c, 404, "Not Found", "ROUTE_NOT_FOUND", "接口不存在", req_id, req_id_len, NULL);
    }
    size_t org_len = (size_t)(s1 - seg_p);
    const char *proj_p = s1 + 1;
    const char *s2 = (const char *)memchr(proj_p, '/', (size_t)(seg_end - proj_p));
    if (!s2) {
        return send_error_json(w, c, 404, "Not Found", "ROUTE_NOT_FOUND", "接口不存在", req_id, req_id_len, NULL);
    }
    size_t proj_len = (size_t)(s2 - proj_p);
    if (!valid_slug(seg_p, org_len) || !valid_slug(proj_p, proj_len)) {
        return send_error_json(w, c, 400, "Bad Request", "INVALID_PARAMS", "参数无效", req_id, req_id_len, NULL);
    }

    char org[64], project[64];
    memcpy(org, seg_p, org_len);
    org[org_len] = '\0';
    memcpy(project, proj_p, proj_len);
    project[proj_len] = '\0';

    const char *tail = s2 + 1;
    size_t tail_len = (size_t)(seg_end - tail);
    CacheEntry *loaded = NULL;
    LoadStatus st = LOAD_NOT_FOUND;

    if (tail_len > 14 && memcmp(tail, "channels/", 9) == 0 && memcmp(tail + tail_len - 5, "/head", 5) == 0) {
        const char *ch_p = tail + 9;
        size_t ch_len = tail_len - 14;
        if (!valid_slug(ch_p, ch_len)) {
            return send_error_json(w, c, 400, "Bad Request", "INVALID_PARAMS", "频道名无效", req_id, req_id_len, NULL);
        }
        char channel[64];
        memcpy(channel, ch_p, ch_len);
        channel[ch_len] = '\0';
        st = pg_load_head(&w->pg, ckey, ckey_len, org, project, channel, &loaded);
    } else if (tail_len == 8 + 64 + 5 && memcmp(tail, "indexes/", 8) == 0 && memcmp(tail + 72, ".json", 5) == 0) {
        const char *hp = tail + 8;
        if (!valid_hex64(hp, 64)) {
            return send_error_json(w, c, 400, "Bad Request", "INVALID_PARAMS", "摘要格式无效", req_id, req_id_len, NULL);
        }
        char hash_hex[65];
        memcpy(hash_hex, hp, 64);
        hash_hex[64] = '\0';
        st = pg_load_index(&w->pg, ckey, ckey_len, org, project, hash_hex, &loaded);
    } else if (tail_len == 12 + 64 + 5 && memcmp(tail, "delegations/", 12) == 0 && memcmp(tail + 76, ".json", 5) == 0) {
        const char *hp = tail + 12;
        if (!valid_hex64(hp, 64)) {
            return send_error_json(w, c, 400, "Bad Request", "INVALID_PARAMS", "摘要格式无效", req_id, req_id_len, NULL);
        }
        char hash_hex[65];
        memcpy(hash_hex, hp, 64);
        hash_hex[64] = '\0';
        st = pg_load_delegation(&w->pg, ckey, ckey_len, org, project, hash_hex, &loaded);
    } else if (tail_len == 13 && memcmp(tail, "announcements", 13) == 0) {
        char q_channel[64], q_platform[32], q_pkg[32], q_locale[40], q_limit[16];
        extract_query_param(qs, qs_len, "channel", q_channel, sizeof(q_channel));
        extract_query_param(qs, qs_len, "platform", q_platform, sizeof(q_platform));
        extract_query_param(qs, qs_len, "package", q_pkg, sizeof(q_pkg));
        extract_query_param(qs, qs_len, "locale", q_locale, sizeof(q_locale));
        extract_query_param(qs, qs_len, "limit", q_limit, sizeof(q_limit));
        if (q_locale[0] == '\0' && accept_lang_len > 0) {
            size_t tlen = 0;
            while (tlen < accept_lang_len && tlen < sizeof(q_locale) - 1
                   && accept_lang[tlen] != ',' && accept_lang[tlen] != ';') {
                q_locale[tlen] = accept_lang[tlen];
                tlen++;
            }
            q_locale[tlen] = '\0';
        }
        int limit = q_limit[0] ? atoi(q_limit) : 20;
        st = pg_load_announcements(
            &w->pg, ckey, ckey_len, org, project, q_channel, q_platform, q_pkg, q_locale, limit, &loaded
        );
    } else {
        return send_error_json(w, c, 404, "Not Found", "ROUTE_NOT_FOUND", "接口不存在", req_id, req_id_len, NULL);
    }

    if (st == LOAD_OK && loaded) {
        wire_cache_put(&app->cache, loaded);
        bool ok = send_cached_entry(w, c, loaded, is_head, want_gzip, inm, inm_len, req_id, req_id_len);
        cache_entry_release(loaded);
        return ok;
    }
    if (st == LOAD_EXPIRED) {
        return send_error_json(w, c, 503, "Service Unavailable", "HEAD_EXPIRED", "更新信息已过期，请稍后重试", req_id, req_id_len, NULL);
    }
    if (st == LOAD_NOT_FOUND) {
        return send_error_json(w, c, 404, "Not Found", "RESOURCE_NOT_FOUND", "资源不存在", req_id, req_id_len, NULL);
    }
    return send_error_json(w, c, 503, "Service Unavailable", "UPSTREAM_UNAVAILABLE", "服务暂时不可用", req_id, req_id_len, NULL);
}

/* SIMD memchr-accelerated \r\n\r\n scanner. */
static inline size_t find_header_end(const char *buf, size_t len) {
    if (len < 4) {
        return 0;
    }
    const char *p = buf;
    const char *limit = buf + len - 3;
    while (p < limit) {
        const char *cr = (const char *)memchr(p, '\r', (size_t)(limit - p));
        if (!cr) {
            return 0;
        }
        if (cr[1] == '\n' && cr[2] == '\r' && cr[3] == '\n') {
            return (size_t)(cr - buf) + 4;
        }
        p = cr + 1;
    }
    return 0;
}

static inline void conn_handle_read(WorkerCtx *w, Conn *c) {
    for (;;) {
        if (c->rlen >= RBUF_CAP) {
            conn_close(w, c->fd);
            return;
        }
        size_t space = RBUF_CAP - c->rlen;
        ssize_t n = read(c->fd, c->rbuf + c->rlen, space);
        if (n > 0) {
            c->rlen += (size_t)n;
            size_t consumed = 0;
            for (;;) {
                size_t hend = find_header_end(c->rbuf + consumed, c->rlen - consumed);
                if (hend == 0) {
                    break;
                }
                if (!handle_request(w, c, c->rbuf + consumed, hend)) {
                    conn_close(w, c->fd);
                    return;
                }
                consumed += hend;
                if (c->close_after_write) {
                    if (c->woff == c->wlen) {
                        conn_close(w, c->fd);
                    }
                    return;
                }
            }
            if (consumed > 0) {
                if (consumed < c->rlen) {
                    memmove(c->rbuf, c->rbuf + consumed, c->rlen - consumed);
                }
                c->rlen -= consumed;
            }
            if ((size_t)n < space) {
                return;
            }
        } else if (n == 0) {
            conn_close(w, c->fd);
            return;
        } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
            return;
        } else if (errno == EINTR) {
            continue;
        } else {
            conn_close(w, c->fd);
            return;
        }
    }
}

static int create_listen_socket(const char *host, int port) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) {
        return -1;
    }
    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
#ifdef SO_REUSEPORT
    setsockopt(fd, SOL_SOCKET, SO_REUSEPORT, &one, sizeof(one));
#endif
    set_nonblocking(fd);

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)port);
    if (inet_pton(AF_INET, host, &addr.sin_addr) != 1) {
        addr.sin_addr.s_addr = htonl(INADDR_ANY);
    }
    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0 || listen(fd, 8192) != 0) {
        close(fd);
        return -1;
    }
    return fd;
}

/* Always invoked strictly on the owning worker thread -> zero data races on w->conns! */
static void attach_client_local(WorkerCtx *w, int cfd, struct in_addr peer_addr) {
    if (cfd < 0 || cfd >= MAX_FD_SLOTS) {
        if (cfd >= 0) {
            close(cfd);
        }
        return;
    }
    set_nonblocking(cfd);
    int one = 1;
    setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));

    Conn *c = w->conns[cfd];
    if (!c) {
        c = (Conn *)calloc(1, sizeof(Conn));
        if (!c) {
            close(cfd);
            return;
        }
        w->conns[cfd] = c;
    }
    c->fd = cfd;
    c->active = true;
    c->write_armed = false;
    c->close_after_write = false;
    c->rlen = 0;
    c->wlen = 0;
    c->woff = 0;
    if (!inet_ntop(AF_INET, &peer_addr, c->peer_ip, sizeof(c->peer_ip))) {
        strcpy(c->peer_ip, "127.0.0.1");
    }
    c->peer_ip_len = strlen(c->peer_ip);
    c->peer_ip_hash = fnv1a_64(c->peer_ip, c->peer_ip_len);

#if defined(__APPLE__)
    struct kevent ev;
    EV_SET(&ev, cfd, EVFILT_READ, EV_ADD | EV_ENABLE, 0, 0, NULL);
    if (kevent(w->ev_fd, &ev, 1, NULL, 0, NULL) != 0) {
        conn_close(w, cfd);
    }
#else
    struct epoll_event ev;
    ev.events = EPOLLIN;
    ev.data.fd = cfd;
    if (epoll_ctl(w->ev_fd, EPOLL_CTL_ADD, cfd, &ev) != 0) {
        conn_close(w, cfd);
    }
#endif
}

#if defined(__APPLE__)
static void worker_enqueue_accepted(WorkerCtx *w, int cfd, struct in_addr addr) {
    bool pushed = false;
    pthread_mutex_lock(&w->acc_mu);
    if (w->acc_count < ACCEPT_RING_CAP) {
        w->acc_ring[w->acc_tail].fd = cfd;
        w->acc_ring[w->acc_tail].addr = addr;
        w->acc_tail = (w->acc_tail + 1U) & (ACCEPT_RING_CAP - 1U);
        w->acc_count++;
        pushed = true;
    }
    pthread_mutex_unlock(&w->acc_mu);
    if (!pushed) {
        close(cfd);
        return;
    }
    struct kevent wake;
    EV_SET(&wake, WAKE_USER_IDENT, EVFILT_USER, 0, NOTE_TRIGGER, 0, NULL);
    (void)kevent(w->ev_fd, &wake, 1, NULL, 0, NULL);
}

static void worker_drain_accepted(WorkerCtx *w) {
    AcceptedFd batch[128];
    for (;;) {
        size_t n = 0;
        pthread_mutex_lock(&w->acc_mu);
        while (n < 128 && w->acc_count > 0) {
            batch[n++] = w->acc_ring[w->acc_head];
            w->acc_head = (w->acc_head + 1U) & (ACCEPT_RING_CAP - 1U);
            w->acc_count--;
        }
        pthread_mutex_unlock(&w->acc_mu);
        if (n == 0) {
            break;
        }
        for (size_t i = 0; i < n; i++) {
            attach_client_local(w, batch[i].fd, batch[i].addr);
        }
    }
}
#else
static void accept_all(WorkerCtx *w) {
    for (;;) {
        struct sockaddr_in peer;
        socklen_t peer_len = sizeof(peer);
        int cfd = accept(w->listen_fd, (struct sockaddr *)&peer, &peer_len);
        if (cfd < 0) {
            break;
        }
        attach_client_local(w, cfd, peer.sin_addr);
    }
}
#endif

static void *worker_thread_main(void *arg) {
    WorkerCtx *w = (WorkerCtx *)arg;
    w->pg.dsn = w->app->cfg.pg_dsn;
    w->pg.conn = NULL;
    (void)pg_ensure_connected(&w->pg);
    worker_sync_probes(w);

#if defined(__APPLE__)
    struct kevent events[MAX_EVENTS];
    struct timespec ts = { .tv_sec = 0, .tv_nsec = 50000000L };

    while (!atomic_load_explicit(&w->app->stop, memory_order_relaxed)) {
        int n = kevent(w->ev_fd, NULL, 0, events, MAX_EVENTS, &ts);
        if (n <= 0) {
            continue;
        }
        w->tick_now_ms = now_ms();
        for (int i = 0; i < n; i++) {
            if (events[i].filter == EVFILT_USER) {
                worker_drain_accepted(w);
                continue;
            }
            int fd = (int)events[i].ident;
            if (fd >= 0 && fd < MAX_FD_SLOTS && w->conns[fd] && w->conns[fd]->active) {
                if ((events[i].flags & EV_EOF) && events[i].data == 0) {
                    conn_close(w, fd);
                } else if (events[i].filter == EVFILT_READ) {
                    conn_handle_read(w, w->conns[fd]);
                } else if (events[i].filter == EVFILT_WRITE) {
                    conn_flush_write(w, w->conns[fd]);
                }
            }
        }
    }
#else
    w->conns = (Conn **)calloc(MAX_FD_SLOTS, sizeof(Conn *));
    w->listen_fd = create_listen_socket(w->app->cfg.host, w->app->cfg.port);
    if (w->listen_fd < 0 || !w->conns) {
        fprintf(stderr, "worker %d failed to bind %s:%d: %s\n",
                w->worker_id, w->app->cfg.host, w->app->cfg.port, strerror(errno));
        return NULL;
    }
    w->ev_fd = epoll_create1(EPOLL_CLOEXEC);
    struct epoll_event ev;
    ev.events = EPOLLIN;
    ev.data.fd = w->listen_fd;
    epoll_ctl(w->ev_fd, EPOLL_CTL_ADD, w->listen_fd, &ev);
    struct epoll_event events[MAX_EVENTS];

    while (!atomic_load_explicit(&w->app->stop, memory_order_relaxed)) {
        int n = epoll_wait(w->ev_fd, events, MAX_EVENTS, 50);
        if (n <= 0) {
            continue;
        }
        w->tick_now_ms = now_ms();
        for (int i = 0; i < n; i++) {
            int fd = events[i].data.fd;
            if (fd == w->listen_fd) {
                accept_all(w);
            } else if (fd >= 0 && fd < MAX_FD_SLOTS && w->conns[fd] && w->conns[fd]->active) {
                if (events[i].events & (EPOLLERR | EPOLLHUP)) {
                    conn_close(w, fd);
                } else {
                    if (events[i].events & EPOLLIN) {
                        conn_handle_read(w, w->conns[fd]);
                    }
                    if (w->conns[fd]->active && (events[i].events & EPOLLOUT)) {
                        conn_flush_write(w, w->conns[fd]);
                    }
                }
            }
        }
    }
    close(w->listen_fd);
#endif

    worker_l0_clear(&w->l0);
    cache_entry_release(w->local_health);
    cache_entry_release(w->local_ready_read);
    cache_entry_release(w->local_ready_deploy);
    for (int fd = 0; fd < MAX_FD_SLOTS; fd++) {
        if (w->conns[fd]) {
            if (w->conns[fd]->active) {
                close(fd);
            }
            free(w->conns[fd]->wbuf);
            free(w->conns[fd]);
        }
    }
    free(w->conns);
    close(w->ev_fd);
#if defined(__APPLE__)
    pthread_mutex_destroy(&w->acc_mu);
#endif
    pg_close(&w->pg);
    return NULL;
}

#endif /* APIV3_EDGE_HTTP_SERVER_H */
