#ifndef APIV3_EDGE_REDIS_CLIENT_H
#define APIV3_EDGE_REDIS_CLIENT_H

/*
 * Zero-dependency, lightweight POSIX TCP RESP client for Redis PING, GET, and
 * batched rate-limit INCRBY+EXPIRE. Protected by a mutex for low-frequency
 * background / cache-miss operations (NEVER called on cache-hit hot paths).
 */

#include <arpa/inet.h>
#include <errno.h>
#include <netdb.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

typedef struct {
    bool configured;
    char host[256];
    int port;
    char password[256];
    int fd;
    pthread_mutex_t mu;
} RedisClient;

static void redis_parse_url(RedisClient *rc, const char *url) {
    memset(rc, 0, sizeof(*rc));
    rc->fd = -1;
    pthread_mutex_init(&rc->mu, NULL);
    if (!url || url[0] == '\0') {
        return;
    }
    const char *p = url;
    if (strncmp(p, "redis://", 8) == 0) {
        p += 8;
    }
    const char *at = strchr(p, '@');
    if (at) {
        const char *colon = strchr(p, ':');
        if (colon && colon < at) {
            size_t pwlen = (size_t)(at - (colon + 1));
            if (pwlen >= sizeof(rc->password)) {
                pwlen = sizeof(rc->password) - 1;
            }
            memcpy(rc->password, colon + 1, pwlen);
            rc->password[pwlen] = '\0';
        }
        p = at + 1;
    }
    const char *slash = strchr(p, '/');
    size_t hostport_len = slash ? (size_t)(slash - p) : strlen(p);
    char hostport[300];
    if (hostport_len >= sizeof(hostport)) {
        hostport_len = sizeof(hostport) - 1;
    }
    memcpy(hostport, p, hostport_len);
    hostport[hostport_len] = '\0';

    char *colon = strrchr(hostport, ':');
    rc->port = 6379;
    if (colon) {
        *colon = '\0';
        int parsed = atoi(colon + 1);
        if (parsed > 0 && parsed <= 65535) {
            rc->port = parsed;
        }
    }
    strncpy(rc->host, hostport[0] ? hostport : "127.0.0.1", sizeof(rc->host) - 1);
    rc->configured = true;
}

static bool redis_write_all(int fd, const char *buf, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t n = send(fd, buf + off, len - off, 0);
        if (n <= 0) {
            if (n < 0 && errno == EINTR) {
                continue;
            }
            return false;
        }
        off += (size_t)n;
    }
    return true;
}

static ssize_t redis_read_line(int fd, char *out, size_t cap) {
    size_t len = 0;
    while (len + 1 < cap) {
        char c;
        ssize_t n = recv(fd, &c, 1, 0);
        if (n <= 0) {
            if (n < 0 && errno == EINTR) {
                continue;
            }
            return -1;
        }
        out[len++] = c;
        if (len >= 2 && out[len - 2] == '\r' && out[len - 1] == '\n') {
            out[len - 2] = '\0';
            return (ssize_t)(len - 2);
        }
    }
    return -1;
}

static bool redis_read_exact(int fd, char *out, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t n = recv(fd, out + off, len - off, 0);
        if (n <= 0) {
            if (n < 0 && errno == EINTR) {
                continue;
            }
            return false;
        }
        off += (size_t)n;
    }
    return true;
}

static void redis_close_locked(RedisClient *rc) {
    if (rc->fd >= 0) {
        close(rc->fd);
        rc->fd = -1;
    }
}

static bool redis_connect_locked(RedisClient *rc) {
    if (rc->fd >= 0) {
        return true;
    }
    struct addrinfo hints, *res = NULL;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    char port_str[16];
    snprintf(port_str, sizeof(port_str), "%d", rc->port);
    if (getaddrinfo(rc->host, port_str, &hints, &res) != 0 || !res) {
        return false;
    }
    int fd = -1;
    for (struct addrinfo *it = res; it; it = it->ai_next) {
        fd = socket(it->ai_family, it->ai_socktype, it->ai_protocol);
        if (fd < 0) {
            continue;
        }
        struct timeval tv = { .tv_sec = 1, .tv_usec = 500000 };
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
        int one = 1;
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
        if (connect(fd, it->ai_addr, it->ai_addrlen) == 0) {
            break;
        }
        close(fd);
        fd = -1;
    }
    freeaddrinfo(res);
    if (fd < 0) {
        return false;
    }
    rc->fd = fd;
    if (rc->password[0] != '\0') {
        char cmd[320];
        int n = snprintf(
            cmd, sizeof(cmd), "*2\r\n$4\r\nAUTH\r\n$%zu\r\n%s\r\n",
            strlen(rc->password), rc->password
        );
        char line[128];
        if (n <= 0 || !redis_write_all(fd, cmd, (size_t)n)
            || redis_read_line(fd, line, sizeof(line)) < 0 || line[0] != '+') {
            redis_close_locked(rc);
            return false;
        }
    }
    return true;
}

static bool redis_ping(RedisClient *rc) {
    if (!rc->configured) {
        return false;
    }
    pthread_mutex_lock(&rc->mu);
    bool ok = false;
    for (int attempt = 0; attempt < 2 && !ok; attempt++) {
        if (!redis_connect_locked(rc)) {
            break;
        }
        static const char PING_CMD[] = "*1\r\n$4\r\nPING\r\n";
        char line[64];
        if (redis_write_all(rc->fd, PING_CMD, sizeof(PING_CMD) - 1)
            && redis_read_line(rc->fd, line, sizeof(line)) >= 0
            && strcmp(line, "+PONG") == 0) {
            ok = true;
        } else {
            redis_close_locked(rc);
        }
    }
    pthread_mutex_unlock(&rc->mu);
    return ok;
}

/* Returns true if Redis responded (out_val holds "0" if key absent). */
static inline bool redis_get_version(RedisClient *rc, const char *key, char *out_val, size_t out_cap) {
    if (!rc->configured) {
        strncpy(out_val, "0", out_cap - 1);
        out_val[out_cap - 1] = '\0';
        return true;
    }
    pthread_mutex_lock(&rc->mu);
    bool ok = false;
    for (int attempt = 0; attempt < 2 && !ok; attempt++) {
        if (!redis_connect_locked(rc)) {
            break;
        }
        char cmd[512];
        size_t klen = strlen(key);
        int n = snprintf(cmd, sizeof(cmd), "*2\r\n$3\r\nGET\r\n$%zu\r\n%s\r\n", klen, key);
        char line[128];
        if (n <= 0 || (size_t)n >= sizeof(cmd)
            || !redis_write_all(rc->fd, cmd, (size_t)n)
            || redis_read_line(rc->fd, line, sizeof(line)) < 0) {
            redis_close_locked(rc);
            continue;
        }
        if (line[0] == '$') {
            long blen = strtol(line + 1, NULL, 10);
            if (blen < 0) {
                strncpy(out_val, "0", out_cap - 1);
                out_val[out_cap - 1] = '\0';
                ok = true;
            } else if ((size_t)blen < out_cap) {
                char crlf[2];
                if (redis_read_exact(rc->fd, out_val, (size_t)blen)
                    && redis_read_exact(rc->fd, crlf, 2)) {
                    out_val[blen] = '\0';
                    ok = true;
                } else {
                    redis_close_locked(rc);
                }
            } else {
                redis_close_locked(rc);
            }
        } else {
            redis_close_locked(rc);
        }
    }
    pthread_mutex_unlock(&rc->mu);
    return ok;
}

/* Pipelined INCRBY + EXPIRE for batched rate-limit sync. Returns remote total or -1 on error. */
static int64_t redis_incrby_expire(RedisClient *rc, const char *key, int64_t delta, int ttl_sec) {
    if (!rc->configured || delta <= 0) {
        return -1;
    }
    pthread_mutex_lock(&rc->mu);
    int64_t total = -1;
    for (int attempt = 0; attempt < 2 && total < 0; attempt++) {
        if (!redis_connect_locked(rc)) {
            break;
        }
        char delta_s[32], ttl_s[16];
        int dlen = snprintf(delta_s, sizeof(delta_s), "%lld", (long long)delta);
        int tlen = snprintf(ttl_s, sizeof(ttl_s), "%d", ttl_sec);
        size_t klen = strlen(key);
        char cmd[768];
        int n = snprintf(
            cmd, sizeof(cmd),
            "*3\r\n$6\r\nINCRBY\r\n$%zu\r\n%s\r\n$%d\r\n%s\r\n"
            "*3\r\n$6\r\nEXPIRE\r\n$%zu\r\n%s\r\n$%d\r\n%s\r\n",
            klen, key, dlen, delta_s,
            klen, key, tlen, ttl_s
        );
        char l1[64], l2[64];
        if (n > 0 && (size_t)n < sizeof(cmd)
            && redis_write_all(rc->fd, cmd, (size_t)n)
            && redis_read_line(rc->fd, l1, sizeof(l1)) >= 0
            && redis_read_line(rc->fd, l2, sizeof(l2)) >= 0
            && l1[0] == ':') {
            total = strtoll(l1 + 1, NULL, 10);
        } else {
            redis_close_locked(rc);
        }
    }
    pthread_mutex_unlock(&rc->mu);
    return total;
}

static void redis_destroy(RedisClient *rc) {
    pthread_mutex_lock(&rc->mu);
    redis_close_locked(rc);
    pthread_mutex_unlock(&rc->mu);
    pthread_mutex_destroy(&rc->mu);
}

#endif /* APIV3_EDGE_REDIS_CLIENT_H */
