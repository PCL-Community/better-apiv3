#ifndef APIV3_EDGE_CACHE_H
#define APIV3_EDGE_CACHE_H

/*
 * Extreme-performance wire-ready HTTP/1.1 cache + lock-free L0 thread cache
 * + zero-stall background refresh metadata + thread-local batched rate limiter.
 */

#include <pthread.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <zlib.h>

#define CACHE_SHARDS 32U
#define CACHE_BUCKETS_PER_SHARD 64U
#define WORKER_L0_SLOTS 64U
#define RL_SLOTS 4096U
#define WORKER_RL_SLOTS 256U
#define REFRESH_QUEUE_CAP 256U

#define COMMON_SEC_HEADERS                                                      \
    "X-Content-Type-Options: nosniff\r\n"                                       \
    "X-Frame-Options: DENY\r\n"                                                 \
    "Content-Security-Policy: frame-ancestors 'none'\r\n"                       \
    "Referrer-Policy: no-referrer\r\n"                                          \
    "Permissions-Policy: camera=(), microphone=(), geolocation=(), browsing-topics=()\r\n" \
    "Cross-Origin-Opener-Policy: same-origin\r\n"                               \
    "Strict-Transport-Security: max-age=31536000; includeSubDomains\r\n"        \
    "Access-Control-Allow-Origin: *\r\n"                                        \
    "Access-Control-Expose-Headers: ETag,Content-Language,X-Request-Id,Content-Digest,X-ApiV3-Delegation,Link,Warning\r\n"

static inline uint64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
}

static inline uint64_t fnv1a_64(const char *data, size_t len) {
    uint64_t h = 14695981039346656037ULL;
    for (size_t i = 0; i < len; i++) {
        h ^= (uint8_t)data[i];
        h *= 1099511628211ULL;
    }
    return h;
}

typedef enum {
    ROUTE_NONE = 0,
    ROUTE_HEAD,
    ROUTE_INDEX,
    ROUTE_DELEGATION,
    ROUTE_ANNOUNCEMENTS
} RouteKind;

typedef struct {
    RouteKind kind;
    char org[64];
    char project[64];
    char channel[64];
    char hash[65];
    char platform[32];
    char pkg[32];
    char locale[40];
    int limit;
} RefreshMeta;

typedef struct CacheEntry {
    atomic_uint refcnt;
    atomic_bool refreshing;
    atomic_bool superseded;
    uint64_t hash;
    char *key;
    size_t key_len;

    uint64_t soft_until_ms;  /* Trigger async background refresh after this */
    uint64_t hard_until_ms;  /* Max time to serve while refreshing (<= expires_at_ms) */
    uint64_t expires_at_ms;  /* Cryptographic / business expiry */

    RefreshMeta meta;

    char etag[96]; /* strong ETag including quotes: "..." */
    size_t etag_len;

    /* Pre-formatted HTTP/1.1 wire segments: writev([prefix, request_id, suffix]) */
    char *raw_prefix;
    size_t raw_prefix_len;
    char *raw_suffix; /* "\r\n\r\n" + raw body */
    size_t raw_suffix_len;

    char *gzip_prefix;
    size_t gzip_prefix_len;
    char *gzip_suffix; /* "\r\n\r\n" + gzip body */
    size_t gzip_suffix_len;

    char *notmod_strong_prefix;
    size_t notmod_strong_prefix_len;
    char *notmod_weak_prefix;
    size_t notmod_weak_prefix_len;

    struct CacheEntry *next;
} CacheEntry;

static inline void cache_entry_retain(CacheEntry *e) {
    atomic_fetch_add_explicit(&e->refcnt, 1, memory_order_relaxed);
}

static inline void cache_entry_release(CacheEntry *e) {
    if (!e) {
        return;
    }
    if (atomic_fetch_sub_explicit(&e->refcnt, 1, memory_order_acq_rel) == 1) {
        free(e->key);
        free(e->raw_prefix);
        free(e->raw_suffix);
        free(e->gzip_prefix);
        free(e->gzip_suffix);
        free(e->notmod_strong_prefix);
        free(e->notmod_weak_prefix);
        free(e);
    }
}

typedef struct {
    pthread_mutex_t mu;
    CacheEntry *items[REFRESH_QUEUE_CAP];
    size_t head;
    size_t tail;
    size_t count;
} RefreshQueue;

static void refresh_queue_init(RefreshQueue *q) {
    memset(q, 0, sizeof(*q));
    pthread_mutex_init(&q->mu, NULL);
}

static void refresh_queue_destroy(RefreshQueue *q) {
    pthread_mutex_lock(&q->mu);
    while (q->count > 0) {
        cache_entry_release(q->items[q->head]);
        q->head = (q->head + 1U) & (REFRESH_QUEUE_CAP - 1U);
        q->count--;
    }
    pthread_mutex_unlock(&q->mu);
    pthread_mutex_destroy(&q->mu);
}

static void refresh_queue_push(RefreshQueue *q, CacheEntry *e) {
    bool expected = false;
    if (!atomic_compare_exchange_strong_explicit(
            &e->refreshing, &expected, true, memory_order_acq_rel, memory_order_relaxed
        )) {
        return; /* Already queued for background refresh */
    }
    pthread_mutex_lock(&q->mu);
    if (q->count < REFRESH_QUEUE_CAP) {
        cache_entry_retain(e);
        q->items[q->tail] = e;
        q->tail = (q->tail + 1U) & (REFRESH_QUEUE_CAP - 1U);
        q->count++;
    } else {
        atomic_store_explicit(&e->refreshing, false, memory_order_release);
    }
    pthread_mutex_unlock(&q->mu);
}

static CacheEntry *refresh_queue_pop(RefreshQueue *q) {
    CacheEntry *e = NULL;
    pthread_mutex_lock(&q->mu);
    if (q->count > 0) {
        e = q->items[q->head];
        q->head = (q->head + 1U) & (REFRESH_QUEUE_CAP - 1U);
        q->count--;
    }
    pthread_mutex_unlock(&q->mu);
    return e;
}

typedef struct {
    pthread_rwlock_t lock;
    CacheEntry *buckets[CACHE_BUCKETS_PER_SHARD];
    size_t count;
} CacheShard;

typedef struct {
    atomic_uint_fast64_t generation; /* Bumped on put; lets worker L0 caches sync without locks! */
    CacheShard shards[CACHE_SHARDS];
    RefreshQueue refresh_q;
} WireCache;

static void wire_cache_init(WireCache *c) {
    memset(c, 0, sizeof(*c));
    atomic_init(&c->generation, 1);
    for (size_t i = 0; i < CACHE_SHARDS; i++) {
        pthread_rwlock_init(&c->shards[i].lock, NULL);
    }
    refresh_queue_init(&c->refresh_q);
}

static void wire_cache_destroy(WireCache *c) {
    refresh_queue_destroy(&c->refresh_q);
    for (size_t i = 0; i < CACHE_SHARDS; i++) {
        pthread_rwlock_wrlock(&c->shards[i].lock);
        for (size_t b = 0; b < CACHE_BUCKETS_PER_SHARD; b++) {
            CacheEntry *cur = c->shards[i].buckets[b];
            while (cur) {
                CacheEntry *next = cur->next;
                cache_entry_release(cur);
                cur = next;
            }
            c->shards[i].buckets[b] = NULL;
        }
        pthread_rwlock_unlock(&c->shards[i].lock);
        pthread_rwlock_destroy(&c->shards[i].lock);
    }
}

/* Sharded L1 lookup. Triggers async refresh if past soft_until_ms while still serving! */
static CacheEntry *wire_cache_get(WireCache *c, const char *key, size_t key_len, uint64_t h, uint64_t now) {
    CacheShard *s = &c->shards[h & (CACHE_SHARDS - 1U)];
    size_t b = (h >> 8) & (CACHE_BUCKETS_PER_SHARD - 1U);

    pthread_rwlock_rdlock(&s->lock);
    CacheEntry *found = NULL;
    for (CacheEntry *e = s->buckets[b]; e; e = e->next) {
        if (e->hash == h && e->key_len == key_len && memcmp(e->key, key, key_len) == 0) {
            if (now < e->hard_until_ms && now < e->expires_at_ms) {
                cache_entry_retain(e);
                found = e;
            }
            break;
        }
    }
    pthread_rwlock_unlock(&s->lock);

    if (found && now >= found->soft_until_ms && found->meta.kind != ROUTE_NONE) {
        refresh_queue_push(&c->refresh_q, found);
    }
    return found;
}

static void wire_cache_put(WireCache *c, CacheEntry *entry) {
    uint64_t h = entry->hash;
    CacheShard *s = &c->shards[h & (CACHE_SHARDS - 1U)];
    size_t b = (h >> 8) & (CACHE_BUCKETS_PER_SHARD - 1U);

    cache_entry_retain(entry);
    pthread_rwlock_wrlock(&s->lock);
    CacheEntry **pp = &s->buckets[b];
    while (*pp) {
        CacheEntry *cur = *pp;
        if (cur->hash == h && cur->key_len == entry->key_len
            && memcmp(cur->key, entry->key, entry->key_len) == 0) {
            atomic_store_explicit(&cur->superseded, true, memory_order_release);
            *pp = cur->next;
            cache_entry_release(cur);
            s->count--;
            break;
        }
        pp = &cur->next;
    }
    if (s->count >= 64) {
        for (size_t idx = 0; idx < CACHE_BUCKETS_PER_SHARD; idx++) {
            CacheEntry *victim = s->buckets[idx];
            if (victim) {
                s->buckets[idx] = victim->next;
                cache_entry_release(victim);
                s->count--;
                break;
            }
        }
    }
    entry->next = s->buckets[b];
    s->buckets[b] = entry;
    s->count++;
    pthread_rwlock_unlock(&s->lock);
    atomic_fetch_add_explicit(&c->generation, 1, memory_order_release);
}

/*
 * Lock-free, zero-atomic per-worker L0 cache.
 * A worker retains at most 64 hot CacheEntry* pointers locally; on hit it does
 * ZERO rwlocks and ZERO atomic refcount RMWs!
 */
typedef struct {
    uint64_t gen;
    CacheEntry *slots[WORKER_L0_SLOTS];
} WorkerL0Cache;

static void worker_l0_clear(WorkerL0Cache *l0) {
    for (size_t i = 0; i < WORKER_L0_SLOTS; i++) {
        if (l0->slots[i]) {
            cache_entry_release(l0->slots[i]);
            l0->slots[i] = NULL;
        }
    }
}

/* Returns borrowed CacheEntry* valid for current handler call (zero locks, per-slot invalidation!). */
static inline CacheEntry *worker_l0_lookup(
    WorkerL0Cache *l0,
    WireCache *l1,
    const char *key,
    size_t key_len,
    uint64_t h,
    uint64_t now
) {
    size_t idx = h & (WORKER_L0_SLOTS - 1U);
    CacheEntry *e = l0->slots[idx];
    if (e && e->hash == h && e->key_len == key_len && memcmp(e->key, key, key_len) == 0) {
        if (!atomic_load_explicit(&e->superseded, memory_order_acquire)
            && now < e->hard_until_ms && now < e->expires_at_ms) {
            if (now >= e->soft_until_ms && e->meta.kind != ROUTE_NONE) {
                refresh_queue_push(&l1->refresh_q, e);
            }
            return e;
        }
        cache_entry_release(e);
        l0->slots[idx] = NULL;
    }

    CacheEntry *from_l1 = wire_cache_get(l1, key, key_len, h, now);
    if (!from_l1) {
        return NULL;
    }
    if (l0->slots[idx]) {
        cache_entry_release(l0->slots[idx]);
    }
    l0->slots[idx] = from_l1;
    return from_l1;
}

static bool gzip_compress_buf(const uint8_t *src, size_t src_len, uint8_t **out_buf, size_t *out_len) {
    z_stream zs;
    memset(&zs, 0, sizeof(zs));
    if (deflateInit2(&zs, 4, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY) != Z_OK) {
        return false;
    }
    uLong bound = deflateBound(&zs, (uLong)src_len) + 32;
    uint8_t *dst = (uint8_t *)malloc(bound);
    if (!dst) {
        deflateEnd(&zs);
        return false;
    }
    zs.next_in = (Bytef *)src;
    zs.avail_in = (uInt)src_len;
    zs.next_out = dst;
    zs.avail_out = (uInt)bound;
    int rc = deflate(&zs, Z_FINISH);
    size_t produced = (size_t)zs.total_out;
    deflateEnd(&zs);
    if (rc != Z_STREAM_END) {
        free(dst);
        return false;
    }
    *out_buf = dst;
    *out_len = produced;
    return true;
}

static CacheEntry *wire_cache_build_entry(
    const char *key,
    size_t key_len,
    const char *content_type,
    const char *cache_control,
    const char *etag,
    const char *extra_headers,
    const char *vary_extra,
    const uint8_t *body,
    size_t body_len,
    uint64_t soft_until_ms,
    uint64_t hard_until_ms,
    uint64_t expires_at_ms,
    const RefreshMeta *meta
) {
    CacheEntry *e = (CacheEntry *)calloc(1, sizeof(CacheEntry));
    if (!e) {
        return NULL;
    }
    atomic_init(&e->refcnt, 1);
    atomic_init(&e->refreshing, false);
    atomic_init(&e->superseded, false);
    e->hash = fnv1a_64(key, key_len);
    e->key = (char *)malloc(key_len + 1);
    if (!e->key) {
        free(e);
        return NULL;
    }
    memcpy(e->key, key, key_len);
    e->key[key_len] = '\0';
    e->key_len = key_len;
    e->soft_until_ms = soft_until_ms;
    e->hard_until_ms = hard_until_ms;
    e->expires_at_ms = expires_at_ms;
    if (meta) {
        e->meta = *meta;
    }
    snprintf(e->etag, sizeof(e->etag), "%s", etag);
    e->etag_len = strlen(e->etag);

    char vary_raw[128] = "";
    char vary_gz[128] = "";
    if (vary_extra && vary_extra[0]) {
        snprintf(vary_raw, sizeof(vary_raw), "Vary: %s\r\n", vary_extra);
        snprintf(vary_gz, sizeof(vary_gz), "Vary: %s, Accept-Encoding\r\n", vary_extra);
    } else {
        snprintf(vary_gz, sizeof(vary_gz), "Vary: Accept-Encoding\r\n");
    }

    char hdr[2048];
    int n = snprintf(
        hdr, sizeof(hdr),
        "HTTP/1.1 200 OK\r\n"
        COMMON_SEC_HEADERS
        "Content-Type: %s\r\n"
        "Cache-Control: %s\r\n"
        "ETag: %s\r\n"
        "%s%s"
        "Content-Length: %zu\r\n"
        "Connection: keep-alive\r\n"
        "X-Request-Id: ",
        content_type, cache_control, etag, vary_raw, extra_headers ? extra_headers : "", body_len
    );
    if (n <= 0 || (size_t)n >= sizeof(hdr)) {
        cache_entry_release(e);
        return NULL;
    }
    e->raw_prefix = (char *)malloc((size_t)n + 1);
    e->raw_suffix = (char *)malloc(4 + body_len);
    if (!e->raw_prefix || !e->raw_suffix) {
        cache_entry_release(e);
        return NULL;
    }
    memcpy(e->raw_prefix, hdr, (size_t)n);
    e->raw_prefix_len = (size_t)n;
    memcpy(e->raw_suffix, "\r\n\r\n", 4);
    memcpy(e->raw_suffix + 4, body, body_len);
    e->raw_suffix_len = 4 + body_len;

    uint8_t *gz = NULL;
    size_t gz_len = 0;
    if (body_len >= 128 && gzip_compress_buf(body, body_len, &gz, &gz_len)) {
        int ng = snprintf(
            hdr, sizeof(hdr),
            "HTTP/1.1 200 OK\r\n"
            COMMON_SEC_HEADERS
            "Content-Type: %s\r\n"
            "Cache-Control: %s\r\n"
            "ETag: W/%s\r\n"
            "Content-Encoding: gzip\r\n"
            "%s%s"
            "Content-Length: %zu\r\n"
            "Connection: keep-alive\r\n"
            "X-Request-Id: ",
            content_type, cache_control, etag, vary_gz, extra_headers ? extra_headers : "", gz_len
        );
        if (ng > 0 && (size_t)ng < sizeof(hdr)) {
            e->gzip_prefix = (char *)malloc((size_t)ng + 1);
            e->gzip_suffix = (char *)malloc(4 + gz_len);
            if (e->gzip_prefix && e->gzip_suffix) {
                memcpy(e->gzip_prefix, hdr, (size_t)ng);
                e->gzip_prefix_len = (size_t)ng;
                memcpy(e->gzip_suffix, "\r\n\r\n", 4);
                memcpy(e->gzip_suffix + 4, gz, gz_len);
                e->gzip_suffix_len = 4 + gz_len;
            }
        }
        free(gz);
    }

    int n304 = snprintf(
        hdr, sizeof(hdr),
        "HTTP/1.1 304 Not Modified\r\n"
        COMMON_SEC_HEADERS
        "Cache-Control: %s\r\n"
        "ETag: %s\r\n"
        "%s%s"
        "Content-Length: 0\r\n"
        "Connection: keep-alive\r\n"
        "X-Request-Id: ",
        cache_control, etag, vary_gz, extra_headers ? extra_headers : ""
    );
    if (n304 > 0 && (size_t)n304 < sizeof(hdr)) {
        e->notmod_strong_prefix = (char *)malloc((size_t)n304 + 1);
        if (e->notmod_strong_prefix) {
            memcpy(e->notmod_strong_prefix, hdr, (size_t)n304);
            e->notmod_strong_prefix_len = (size_t)n304;
        }
    }

    int n304w = snprintf(
        hdr, sizeof(hdr),
        "HTTP/1.1 304 Not Modified\r\n"
        COMMON_SEC_HEADERS
        "Cache-Control: %s\r\n"
        "ETag: W/%s\r\n"
        "%s%s"
        "Content-Length: 0\r\n"
        "Connection: keep-alive\r\n"
        "X-Request-Id: ",
        cache_control, etag, vary_gz, extra_headers ? extra_headers : ""
    );
    if (n304w > 0 && (size_t)n304w < sizeof(hdr)) {
        e->notmod_weak_prefix = (char *)malloc((size_t)n304w + 1);
        if (e->notmod_weak_prefix) {
            memcpy(e->notmod_weak_prefix, hdr, (size_t)n304w);
            e->notmod_weak_prefix_len = (size_t)n304w;
        }
    }

    return e;
}

/* Shared atomic rate limiter + per-worker non-atomic accumulator (64x fewer bus locks!). */
typedef struct {
    atomic_uint_fast64_t window_slot;
    atomic_uint_fast64_t count;
    atomic_uint_fast64_t remote_base;
    atomic_uint_fast64_t dirty;
    char ip[64];
} RateSlot;

typedef struct {
    bool enabled;
    uint64_t limit_per_min;
    RateSlot slots[RL_SLOTS];
} FastRateLimiter;

typedef struct {
    uint64_t ip_hash;
    uint64_t window_slot;
    uint64_t pending;
    uint64_t last_total;
} WorkerRlSlot;

typedef struct {
    WorkerRlSlot slots[WORKER_RL_SLOTS];
} WorkerRlCache;

static void rl_init(FastRateLimiter *rl, bool enabled, uint64_t limit_per_min) {
    memset(rl, 0, sizeof(*rl));
    rl->enabled = enabled;
    rl->limit_per_min = limit_per_min;
}

static uint64_t rl_commit_delta(
    FastRateLimiter *rl,
    const char *ip,
    size_t ip_len,
    uint64_t ip_hash,
    uint64_t slot_num,
    uint64_t delta
) {
    RateSlot *slot = &rl->slots[ip_hash & (RL_SLOTS - 1U)];
    uint64_t cur_win = atomic_load_explicit(&slot->window_slot, memory_order_relaxed);
    if (cur_win != slot_num) {
        if (atomic_compare_exchange_strong_explicit(
                &slot->window_slot, &cur_win, slot_num,
                memory_order_acq_rel, memory_order_relaxed
            )) {
            atomic_store_explicit(&slot->count, 0, memory_order_relaxed);
            atomic_store_explicit(&slot->remote_base, 0, memory_order_relaxed);
            atomic_store_explicit(&slot->dirty, 0, memory_order_relaxed);
            size_t copy = ip_len < sizeof(slot->ip) - 1 ? ip_len : sizeof(slot->ip) - 1;
            memcpy(slot->ip, ip, copy);
            slot->ip[copy] = '\0';
        }
    }
    uint64_t c = atomic_fetch_add_explicit(&slot->count, delta, memory_order_relaxed) + delta;
    atomic_fetch_add_explicit(&slot->dirty, delta, memory_order_relaxed);
    uint64_t rb = atomic_load_explicit(&slot->remote_base, memory_order_relaxed);
    return c + rb;
}

static inline bool worker_rl_allow(
    FastRateLimiter *rl,
    WorkerRlCache *wrl,
    const char *ip,
    size_t ip_len,
    uint64_t ip_hash,
    uint64_t now
) {
    if (!rl->enabled) {
        return true;
    }
    uint64_t slot_num = now / 60000ULL;
    WorkerRlSlot *ws = &wrl->slots[ip_hash & (WORKER_RL_SLOTS - 1U)];
    if (ws->ip_hash != ip_hash || ws->window_slot != slot_num) {
        ws->ip_hash = ip_hash;
        ws->window_slot = slot_num;
        ws->pending = 0;
        ws->last_total = rl_commit_delta(rl, ip, ip_len, ip_hash, slot_num, 1);
        return ws->last_total <= rl->limit_per_min;
    }
    ws->pending++;
    if (ws->pending >= 64 || ws->last_total + ws->pending >= rl->limit_per_min) {
        ws->last_total = rl_commit_delta(rl, ip, ip_len, ip_hash, slot_num, ws->pending);
        ws->pending = 0;
        return ws->last_total <= rl->limit_per_min;
    }
    return true;
}

static bool etag_matches(const char *if_none_match, size_t inm_len, const char *strong_etag, size_t etag_len) {
    if (!if_none_match || inm_len == 0) {
        return false;
    }
    const char *p = if_none_match;
    const char *end = if_none_match + inm_len;
    while (p < end && (*p == ' ' || *p == '\t')) {
        p++;
    }
    if (p < end && *p == '*') {
        return true;
    }
    while (p < end) {
        while (p < end && (*p == ' ' || *p == '\t' || *p == ',')) {
            p++;
        }
        const char *tok_start = p;
        while (p < end && *p != ',') {
            p++;
        }
        const char *tok_end = p;
        while (tok_end > tok_start && (tok_end[-1] == ' ' || tok_end[-1] == '\t')) {
            tok_end--;
        }
        if ((size_t)(tok_end - tok_start) >= 2
            && (tok_start[0] == 'W' || tok_start[0] == 'w')
            && tok_start[1] == '/') {
            tok_start += 2;
        }
        if ((size_t)(tok_end - tok_start) == etag_len
            && memcmp(tok_start, strong_etag, etag_len) == 0) {
            return true;
        }
    }
    return false;
}

#endif /* APIV3_EDGE_CACHE_H */
