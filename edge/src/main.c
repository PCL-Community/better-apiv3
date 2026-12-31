/*
 * apiv3-edge: Pure ISO C11 multi-threaded public-read HTTP/1.1 server.
 *
 * Environment variables:
 *   HOST                 Bind IPv4 address (default: 127.0.0.1)
 *   PORT                 Listen port (default: 3456)
 *   EDGE_WORKERS         Number of reactor threads (default: 2)
 *   DATABASE_URL         PostgreSQL connection string (required)
 *   REDIS_URL            Redis connection string (optional)
 *   RATE_LIMIT_ENABLED   "1"/"true" or "0"/"false" (default: 1)
 *   RATE_LIMIT_PUBLIC    Requests per IP per minute (default: 300)
 */

#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#endif

#include "http_server.h"

#include <fcntl.h>
#include <signal.h>
#include <sys/resource.h>
#include <time.h>

static EdgeApp *g_app = NULL;

static void on_signal(int sig) {
    (void)sig;
    if (g_app) {
        atomic_store_explicit(&g_app->stop, true, memory_order_relaxed);
    }
}

static void raise_nofile_limit(void) {
    struct rlimit rl;
    if (getrlimit(RLIMIT_NOFILE, &rl) == 0) {
        rlim_t target = 65536;
        if (rl.rlim_max != RLIM_INFINITY && target > rl.rlim_max) {
            target = rl.rlim_max;
        }
        if (rl.rlim_cur < target) {
            rl.rlim_cur = target;
            (void)setrlimit(RLIMIT_NOFILE, &rl);
        }
    }
}

static void format_iso_utc(char out[32]) {
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    struct tm gm;
    gmtime_r(&ts.tv_sec, &gm);
    snprintf(
        out, 32,
        "%04d-%02d-%02dT%02d:%02d:%02d.%03ldZ",
        gm.tm_year + 1900, gm.tm_mon + 1, gm.tm_mday,
        gm.tm_hour, gm.tm_min, gm.tm_sec, ts.tv_nsec / 1000000L
    );
}

static CacheEntry *build_probe_entry(int status, const char *status_text, const char *json) {
    size_t jlen = strlen(json);
    CacheEntry *e = (CacheEntry *)calloc(1, sizeof(CacheEntry));
    if (!e) {
        return NULL;
    }
    atomic_init(&e->refcnt, 1);
    char hdr[1536];
    int n = snprintf(
        hdr, sizeof(hdr),
        "HTTP/1.1 %d %s\r\n"
        COMMON_SEC_HEADERS
        "Content-Type: application/json; charset=UTF-8\r\n"
        "Cache-Control: no-store\r\n"
        "Content-Length: %zu\r\n"
        "Connection: keep-alive\r\n"
        "X-Request-Id: ",
        status, status_text, jlen
    );
    e->raw_prefix = (char *)malloc((size_t)n + 1);
    e->raw_suffix = (char *)malloc(4 + jlen);
    if (!e->raw_prefix || !e->raw_suffix) {
        cache_entry_release(e);
        return NULL;
    }
    memcpy(e->raw_prefix, hdr, (size_t)n);
    e->raw_prefix_len = (size_t)n;
    memcpy(e->raw_suffix, "\r\n\r\n", 4);
    memcpy(e->raw_suffix + 4, json, jlen);
    e->raw_suffix_len = 4 + jlen;
    return e;
}

static void refresh_probes(EdgeApp *app, PgThreadConn *pg, bool probe_deps) {
    char ts[32];
    format_iso_utc(ts);

    char hjson[128];
    snprintf(hjson, sizeof(hjson), "{\"status\":\"ok\",\"time\":\"%s\"}", ts);
    CacheEntry *he = build_probe_entry(200, "OK", hjson);

    CacheEntry *re = NULL;
    CacheEntry *de = NULL;
    if (probe_deps) {
        bool pg_ok = pg_ping(pg);
        bool rd_cfg = app->redis.configured;
        bool rd_ok = rd_cfg ? redis_ping(&app->redis) : false;
        const char *pg_s = pg_ok ? "ok" : "error";
        const char *rd_s = rd_cfg ? (rd_ok ? "ok" : "error") : "skipped";
        const char *st_s = "skipped";

        bool read_ready = pg_ok;
        bool deploy_ready = pg_ok && rd_ok;

        char rjson[256], djson[256];
        snprintf(
            rjson, sizeof(rjson),
            "{\"status\":\"%s\",\"checks\":{\"postgres\":\"%s\",\"redis\":\"%s\",\"storage\":\"%s\"},\"time\":\"%s\"}",
            read_ready ? "ready" : "degraded", pg_s, rd_s, st_s, ts
        );
        snprintf(
            djson, sizeof(djson),
            "{\"status\":\"%s\",\"checks\":{\"postgres\":\"%s\",\"redis\":\"%s\",\"storage\":\"%s\"},\"time\":\"%s\"}",
            deploy_ready ? "ready" : "degraded", pg_s, rd_s, st_s, ts
        );
        re = build_probe_entry(read_ready ? 200 : 503, read_ready ? "OK" : "Service Unavailable", rjson);
        de = build_probe_entry(deploy_ready ? 200 : 503, deploy_ready ? "OK" : "Service Unavailable", djson);
    }

    pthread_rwlock_wrlock(&app->probe_lock);
    if (he) {
        cache_entry_release(app->health_entry);
        app->health_entry = he;
    }
    if (re) {
        cache_entry_release(app->ready_read_entry);
        app->ready_read_entry = re;
    }
    if (de) {
        cache_entry_release(app->ready_deploy_entry);
        app->ready_deploy_entry = de;
    }
    pthread_rwlock_unlock(&app->probe_lock);
    atomic_fetch_add_explicit(&app->probe_gen, 1, memory_order_release);
}

static void drain_cache_refreshes(EdgeApp *app, PgThreadConn *pg) {
    CacheEntry *old_e;
    while ((old_e = refresh_queue_pop(&app->cache.refresh_q)) != NULL) {
        CacheEntry *fresh = NULL;
        LoadStatus st = pg_refresh_entry(pg, old_e, &fresh);
        if (st == LOAD_OK && fresh) {
            wire_cache_put(&app->cache, fresh);
            cache_entry_release(fresh);
        } else {
            atomic_store_explicit(&old_e->refreshing, false, memory_order_release);
        }
        cache_entry_release(old_e);
    }
}

static void flush_rate_limits_to_redis(EdgeApp *app) {
    if (!app->rl.enabled || !app->redis.configured) {
        return;
    }
    for (size_t i = 0; i < RL_SLOTS; i++) {
        RateSlot *slot = &app->rl.slots[i];
        uint64_t dirty = atomic_exchange_explicit(&slot->dirty, 0, memory_order_acq_rel);
        if (dirty == 0) {
            continue;
        }
        uint64_t win = atomic_load_explicit(&slot->window_slot, memory_order_relaxed);
        char rkey[160];
        snprintf(rkey, sizeof(rkey), "rl:public:%s:%llu", slot->ip[0] ? slot->ip : "unknown", (unsigned long long)win);
        int64_t remote = redis_incrby_expire(&app->redis, rkey, (int64_t)dirty, 61);
        if (remote > 0) {
            uint64_t local = atomic_load_explicit(&slot->count, memory_order_relaxed);
            if ((uint64_t)remote > local) {
                atomic_store_explicit(&slot->remote_base, (uint64_t)remote - local, memory_order_relaxed);
            }
        }
    }
}

static void *bg_thread_main(void *arg) {
    EdgeApp *app = (EdgeApp *)arg;
    PgThreadConn pg = { .conn = NULL, .dsn = app->cfg.pg_dsn };
    unsigned tick = 0;

    while (!atomic_load_explicit(&app->stop, memory_order_relaxed)) {
        drain_cache_refreshes(app, &pg);
        if (tick % 3 == 0) {
            refresh_probes(app, &pg, (tick % 6 == 0)); /* ~150ms health, ~300ms deps */
            flush_rate_limits_to_redis(app);
        }
        tick++;
        struct timespec slp = { .tv_sec = 0, .tv_nsec = 50000000L }; /* 50ms */
        nanosleep(&slp, NULL);
    }

    pg_close(&pg);
    return NULL;
}

static void seed_rng(uint64_t out[2], int worker_id) {
    int fd = open("/dev/urandom", O_RDONLY);
    if (fd >= 0) {
        ssize_t n = read(fd, out, 16);
        close(fd);
        if (n == 16 && (out[0] != 0 || out[1] != 0)) {
            return;
        }
    }
    out[0] = (uint64_t)time(NULL) ^ ((uint64_t)worker_id * 0x9e3779b97f4a7c15ULL);
    out[1] = 0xbf58476d1ce4e5b9ULL ^ (uint64_t)getpid();
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    signal(SIGTERM, on_signal);
    signal(SIGINT, on_signal);
    raise_nofile_limit();

    const char *dsn = getenv("DATABASE_URL");
    if (!dsn || dsn[0] == '\0') {
        fprintf(stderr, "DATABASE_URL is required\n");
        return 1;
    }

    EdgeApp app;
    memset(&app, 0, sizeof(app));
    g_app = &app;

    const char *host = getenv("HOST");
    snprintf(app.cfg.host, sizeof(app.cfg.host), "%s", (host && host[0]) ? host : "127.0.0.1");
    const char *port_s = getenv("PORT");
    app.cfg.port = (port_s && atoi(port_s) > 0) ? atoi(port_s) : 3456;
    const char *workers_s = getenv("EDGE_WORKERS");
    app.cfg.workers = (workers_s && atoi(workers_s) > 0) ? atoi(workers_s) : 2;
    if (app.cfg.workers > 64) {
        app.cfg.workers = 64;
    }
    app.cfg.pg_dsn = dsn;
    app.cfg.redis_url = getenv("REDIS_URL");

    const char *rl_en = getenv("RATE_LIMIT_ENABLED");
    app.cfg.rate_limit_enabled = !(rl_en && (strcmp(rl_en, "0") == 0 || strcmp(rl_en, "false") == 0));
    const char *rl_pub = getenv("RATE_LIMIT_PUBLIC");
    app.cfg.rate_limit_public = (rl_pub && strtoull(rl_pub, NULL, 10) > 0)
        ? strtoull(rl_pub, NULL, 10)
        : 300ULL;

    wire_cache_init(&app.cache);
    rl_init(&app.rl, app.cfg.rate_limit_enabled, app.cfg.rate_limit_public);
    redis_parse_url(&app.redis, app.cfg.redis_url);
    pthread_rwlock_init(&app.probe_lock, NULL);
    atomic_init(&app.probe_gen, 0);
    atomic_init(&app.stop, false);

    PgThreadConn init_pg = { .conn = NULL, .dsn = app.cfg.pg_dsn };
    refresh_probes(&app, &init_pg, true);
    pg_close(&init_pg);

    pthread_t bg_tid;
    pthread_create(&bg_tid, NULL, bg_thread_main, &app);

    WorkerCtx *workers = (WorkerCtx *)calloc((size_t)app.cfg.workers, sizeof(WorkerCtx));
    pthread_t *tids = (pthread_t *)calloc((size_t)app.cfg.workers, sizeof(pthread_t));
#if defined(__APPLE__)
    int listen_fd = create_listen_socket(app.cfg.host, app.cfg.port);
    if (listen_fd < 0) {
        fprintf(stderr, "failed to bind %s:%d: %s\n", app.cfg.host, app.cfg.port, strerror(errno));
        return 1;
    }
    for (int i = 0; i < app.cfg.workers; i++) {
        workers[i].worker_id = i;
        workers[i].app = &app;
        workers[i].conns = (Conn **)calloc(MAX_FD_SLOTS, sizeof(Conn *));
        workers[i].ev_fd = kqueue();
        pthread_mutex_init(&workers[i].acc_mu, NULL);
        struct kevent uev;
        EV_SET(&uev, WAKE_USER_IDENT, EVFILT_USER, EV_ADD | EV_CLEAR, 0, 0, NULL);
        kevent(workers[i].ev_fd, &uev, 1, NULL, 0, NULL);
        seed_rng(workers[i].rng_state, i);
        pthread_create(&tids[i], NULL, worker_thread_main, &workers[i]);
    }
#else
    for (int i = 0; i < app.cfg.workers; i++) {
        workers[i].worker_id = i;
        workers[i].app = &app;
        seed_rng(workers[i].rng_state, i);
        pthread_create(&tids[i], NULL, worker_thread_main, &workers[i]);
    }
#endif

    fprintf(stdout, "{\"ready\":true,\"host\":\"%s\",\"port\":%d,\"workers\":%d}\n",
            app.cfg.host, app.cfg.port, app.cfg.workers);
    fflush(stdout);

#if defined(__APPLE__)
    int acc_kq = kqueue();
    struct kevent aev;
    EV_SET(&aev, listen_fd, EVFILT_READ, EV_ADD | EV_ENABLE, 0, 0, NULL);
    kevent(acc_kq, &aev, 1, NULL, 0, NULL);
    struct timespec ats = { .tv_sec = 0, .tv_nsec = 50000000L };
    unsigned rr = 0;
    while (!atomic_load_explicit(&app.stop, memory_order_relaxed)) {
        struct kevent out;
        int n = kevent(acc_kq, NULL, 0, &out, 1, &ats);
        if (n > 0) {
            for (;;) {
                struct sockaddr_in peer;
                socklen_t peer_len = sizeof(peer);
                int cfd = accept(listen_fd, (struct sockaddr *)&peer, &peer_len);
                if (cfd < 0) {
                    break;
                }
                worker_enqueue_accepted(&workers[rr % (unsigned)app.cfg.workers], cfd, peer.sin_addr);
                rr++;
            }
        }
    }
    close(acc_kq);
    close(listen_fd);
#endif

    for (int i = 0; i < app.cfg.workers; i++) {
        pthread_join(tids[i], NULL);
    }
    pthread_join(bg_tid, NULL);

    free(workers);
    free(tids);
    pthread_rwlock_wrlock(&app.probe_lock);
    cache_entry_release(app.health_entry);
    cache_entry_release(app.ready_read_entry);
    cache_entry_release(app.ready_deploy_entry);
    pthread_rwlock_unlock(&app.probe_lock);
    pthread_rwlock_destroy(&app.probe_lock);
    wire_cache_destroy(&app.cache);
    redis_destroy(&app.redis);
    return 0;
}
