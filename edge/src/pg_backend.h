#ifndef APIV3_EDGE_PG_BACKEND_H
#define APIV3_EDGE_PG_BACKEND_H

/*
 * Direct PostgreSQL (libpq) query layer with SWR soft/hard TTLs and RefreshMeta
 * for zero-stall background cache refreshing.
 */

#include "cache.h"
#include "sha256.h"

#include <libpq-fe.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    PGconn *conn;
    const char *dsn;
} PgThreadConn;

static bool pg_ensure_connected(PgThreadConn *pg) {
    if (pg->conn && PQstatus(pg->conn) == CONNECTION_OK) {
        return true;
    }
    if (pg->conn) {
        PQfinish(pg->conn);
        pg->conn = NULL;
    }
    pg->conn = PQconnectdb(pg->dsn);
    if (!pg->conn || PQstatus(pg->conn) != CONNECTION_OK) {
        if (pg->conn) {
            PQfinish(pg->conn);
            pg->conn = NULL;
        }
        return false;
    }
    return true;
}

static void pg_close(PgThreadConn *pg) {
    if (pg->conn) {
        PQfinish(pg->conn);
        pg->conn = NULL;
    }
}

static bool pg_ping(PgThreadConn *pg) {
    if (!pg_ensure_connected(pg)) {
        return false;
    }
    PGresult *res = PQexec(pg->conn, "SELECT 1");
    if (!res) {
        pg_close(pg);
        return false;
    }
    bool ok = (PQresultStatus(res) == PGRES_TUPLES_OK);
    PQclear(res);
    if (!ok) {
        pg_close(pg);
    }
    return ok;
}

typedef enum {
    LOAD_OK = 0,
    LOAD_NOT_FOUND,
    LOAD_EXPIRED,
    LOAD_ERROR
} LoadStatus;

static LoadStatus pg_load_head(
    PgThreadConn *pg,
    const char *cache_key,
    size_t cache_key_len,
    const char *org,
    const char *project,
    const char *channel,
    CacheEntry **out_entry
) {
    *out_entry = NULL;
    if (!pg_ensure_connected(pg)) {
        return LOAD_ERROR;
    }
    static const char SQL[] =
        "SELECT ac.signed_head::text, "
        "COALESCE(ac.delegation_sha, ''), "
        "COALESCE(EXTRACT(EPOCH FROM ("
        "  (convert_from(decode(ac.signed_head->>'payload', 'base64'), 'utf8')::jsonb->>'expiresAt')::timestamptz"
        "))::bigint, 0) "
        "FROM automation_channels ac "
        "INNER JOIN channels c ON c.id = ac.channel_id "
        "INNER JOIN projects p ON p.id = c.project_id "
        "INNER JOIN organizations o ON o.id = p.organization_id "
        "WHERE o.slug = $1 AND p.slug = $2 AND c.slug = $3 "
        "AND ac.signed_head IS NOT NULL "
        "LIMIT 1";

    const char *params[3] = { org, project, channel };
    PGresult *res = PQexecParams(pg->conn, SQL, 3, NULL, params, NULL, NULL, 0);
    if (!res || PQresultStatus(res) != PGRES_TUPLES_OK) {
        if (res) {
            PQclear(res);
        }
        pg_close(pg);
        return LOAD_ERROR;
    }
    if (PQntuples(res) == 0) {
        PQclear(res);
        return LOAD_NOT_FOUND;
    }

    const char *json = PQgetvalue(res, 0, 0);
    size_t json_len = (size_t)PQgetlength(res, 0, 0);
    const char *delegation = PQgetvalue(res, 0, 1);
    size_t delegation_len = (size_t)PQgetlength(res, 0, 1);
    int64_t expires_sec = strtoll(PQgetvalue(res, 0, 2), NULL, 10);

    uint64_t now = now_ms();
    uint64_t expires_ms = expires_sec > 0 ? (uint64_t)expires_sec * 1000ULL : 0ULL;
    if (expires_ms <= now) {
        PQclear(res);
        return LOAD_EXPIRED;
    }

    int64_t rem_sec = (int64_t)((expires_ms - now) / 1000ULL);
    if (rem_sec > 30) {
        rem_sec = 30;
    }
    if (rem_sec < 0) {
        rem_sec = 0;
    }

    char cc[96];
    snprintf(cc, sizeof(cc), "public, max-age=%lld, must-revalidate", (long long)rem_sec);

    char etag_hex[65];
    Sha256Ctx sha;
    sha256_init(&sha);
    sha256_update(&sha, (const uint8_t *)json, json_len);
    if (delegation_len > 0) {
        sha256_update(&sha, (const uint8_t *)delegation, delegation_len);
    }
    sha256_final_hex(&sha, etag_hex);

    char etag[80];
    snprintf(etag, sizeof(etag), "\"%s\"", etag_hex);

    char extra[160] = "";
    if (delegation_len > 0 && delegation_len <= 64) {
        snprintf(extra, sizeof(extra), "X-ApiV3-Delegation: %.*s\r\n", (int)delegation_len, delegation);
    }

    RefreshMeta meta;
    memset(&meta, 0, sizeof(meta));
    meta.kind = ROUTE_HEAD;
    snprintf(meta.org, sizeof(meta.org), "%s", org);
    snprintf(meta.project, sizeof(meta.project), "%s", project);
    snprintf(meta.channel, sizeof(meta.channel), "%s", channel);

    uint64_t soft_until = now + 1200ULL;
    uint64_t hard_until = now + 6000ULL;
    if (soft_until > expires_ms) {
        soft_until = expires_ms;
    }
    if (hard_until > expires_ms) {
        hard_until = expires_ms;
    }

    CacheEntry *entry = wire_cache_build_entry(
        cache_key, cache_key_len,
        "application/json; charset=UTF-8",
        cc, etag, extra, NULL,
        (const uint8_t *)json, json_len,
        soft_until, hard_until, expires_ms, &meta
    );
    PQclear(res);
    if (!entry) {
        return LOAD_ERROR;
    }
    *out_entry = entry;
    return LOAD_OK;
}

static LoadStatus pg_load_index(
    PgThreadConn *pg,
    const char *cache_key,
    size_t cache_key_len,
    const char *org,
    const char *project,
    const char *hash_hex,
    CacheEntry **out_entry
) {
    *out_entry = NULL;
    if (!pg_ensure_connected(pg)) {
        return LOAD_ERROR;
    }
    static const char SQL[] =
        "SELECT ap.index_bytes "
        "FROM automation_plans ap "
        "INNER JOIN channels c ON c.id = ap.channel_id "
        "INNER JOIN projects p ON p.id = c.project_id "
        "INNER JOIN organizations o ON o.id = p.organization_id "
        "WHERE o.slug = $1 AND p.slug = $2 AND ap.index_sha = $3 "
        "AND ap.published_at IS NOT NULL AND ap.index_bytes IS NOT NULL "
        "LIMIT 1";

    const char *params[3] = { org, project, hash_hex };
    PGresult *res = PQexecParams(pg->conn, SQL, 3, NULL, params, NULL, NULL, 0);
    if (!res || PQresultStatus(res) != PGRES_TUPLES_OK) {
        if (res) {
            PQclear(res);
        }
        pg_close(pg);
        return LOAD_ERROR;
    }
    if (PQntuples(res) == 0) {
        PQclear(res);
        return LOAD_NOT_FOUND;
    }

    const char *bytes = PQgetvalue(res, 0, 0);
    size_t bytes_len = (size_t)PQgetlength(res, 0, 0);

    char actual_hex[65];
    sha256_hex(bytes, bytes_len, actual_hex);
    if (memcmp(actual_hex, hash_hex, 64) != 0) {
        PQclear(res);
        return LOAD_NOT_FOUND;
    }

    RefreshMeta meta;
    memset(&meta, 0, sizeof(meta));
    meta.kind = ROUTE_INDEX;
    snprintf(meta.org, sizeof(meta.org), "%s", org);
    snprintf(meta.project, sizeof(meta.project), "%s", project);
    snprintf(meta.hash, sizeof(meta.hash), "%.64s", hash_hex);

    char etag[80];
    snprintf(etag, sizeof(etag), "\"%.64s\"", hash_hex);
    uint64_t now = now_ms();
    CacheEntry *entry = wire_cache_build_entry(
        cache_key, cache_key_len,
        "application/json",
        "public, max-age=31536000, immutable",
        etag, "", NULL,
        (const uint8_t *)bytes, bytes_len,
        now + 240000ULL, now + 300000ULL, now + 300000ULL, &meta
    );
    PQclear(res);
    if (!entry) {
        return LOAD_ERROR;
    }
    *out_entry = entry;
    return LOAD_OK;
}

static LoadStatus pg_load_delegation(
    PgThreadConn *pg,
    const char *cache_key,
    size_t cache_key_len,
    const char *org,
    const char *project,
    const char *hash_hex,
    CacheEntry **out_entry
) {
    *out_entry = NULL;
    if (!pg_ensure_connected(pg)) {
        return LOAD_ERROR;
    }
    static const char SQL[] =
        "SELECT pd.bundle "
        "FROM project_delegations pd "
        "INNER JOIN projects p ON p.id = pd.project_id "
        "INNER JOIN organizations o ON o.id = p.organization_id "
        "WHERE o.slug = $1 AND p.slug = $2 AND pd.digest = $3 "
        "LIMIT 1";

    const char *params[3] = { org, project, hash_hex };
    PGresult *res = PQexecParams(pg->conn, SQL, 3, NULL, params, NULL, NULL, 0);
    if (!res || PQresultStatus(res) != PGRES_TUPLES_OK) {
        if (res) {
            PQclear(res);
        }
        pg_close(pg);
        return LOAD_ERROR;
    }
    if (PQntuples(res) == 0) {
        PQclear(res);
        return LOAD_NOT_FOUND;
    }

    const char *bytes = PQgetvalue(res, 0, 0);
    size_t bytes_len = (size_t)PQgetlength(res, 0, 0);

    char actual_hex[65];
    sha256_hex(bytes, bytes_len, actual_hex);
    if (memcmp(actual_hex, hash_hex, 64) != 0) {
        PQclear(res);
        return LOAD_NOT_FOUND;
    }

    RefreshMeta meta;
    memset(&meta, 0, sizeof(meta));
    meta.kind = ROUTE_DELEGATION;
    snprintf(meta.org, sizeof(meta.org), "%s", org);
    snprintf(meta.project, sizeof(meta.project), "%s", project);
    snprintf(meta.hash, sizeof(meta.hash), "%.64s", hash_hex);

    char etag[80];
    snprintf(etag, sizeof(etag), "\"%.64s\"", hash_hex);
    uint64_t now = now_ms();
    CacheEntry *entry = wire_cache_build_entry(
        cache_key, cache_key_len,
        "application/json",
        "public, max-age=31536000, immutable",
        etag, "", NULL,
        (const uint8_t *)bytes, bytes_len,
        now + 240000ULL, now + 300000ULL, now + 300000ULL, &meta
    );
    PQclear(res);
    if (!entry) {
        return LOAD_ERROR;
    }
    *out_entry = entry;
    return LOAD_OK;
}

static LoadStatus pg_load_announcements(
    PgThreadConn *pg,
    const char *cache_key,
    size_t cache_key_len,
    const char *org,
    const char *project,
    const char *channel,
    const char *platform,
    const char *pkg,
    const char *locale,
    int limit,
    CacheEntry **out_entry
) {
    *out_entry = NULL;
    if (!pg_ensure_connected(pg)) {
        return LOAD_ERROR;
    }
    static const char SQL[] =
        "WITH proj AS ("
        "  SELECT p.id, p.default_locale, p.supported_locales "
        "  FROM projects p "
        "  INNER JOIN organizations o ON o.id = p.organization_id "
        "  WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public' "
        "  LIMIT 1"
        "), matched AS ("
        "  SELECT a.id, a.pinned, a.published_at, a.created_at, "
        "         proj.default_locale, proj.supported_locales "
        "  FROM announcements a CROSS JOIN proj "
        "  WHERE a.project_id = proj.id "
        "    AND a.state = 'published' "
        "    AND (a.starts_at IS NULL OR a.starts_at <= NOW()) "
        "    AND (a.ends_at IS NULL OR a.ends_at > NOW()) "
        "    AND ($3 = '' OR cardinality(a.scope_channels) = 0 OR $3 = ANY(a.scope_channels)) "
        "    AND ($4 = '' OR cardinality(a.scope_platforms) = 0 OR $4 = ANY(a.scope_platforms)) "
        "    AND ($5 = '' OR cardinality(a.scope_packages) = 0 OR $5 = ANY(a.scope_packages)) "
        "  ORDER BY a.pinned DESC, a.published_at DESC, a.id DESC "
        "  LIMIT $6::int"
        "), items AS ("
        "  SELECT m.pinned, m.published_at, m.id, "
        "    json_build_object("
        "      'id', m.id, "
        "      'title', chosen.title, "
        "      'bodyMarkdown', chosen.body_markdown, "
        "      'actions', chosen.actions, "
        "      'locale', chosen.locale, "
        "      'fallbackUsed', (lower(chosen.locale) <> lower(COALESCE(NULLIF($7, ''), m.default_locale))), "
        "      'availableLocales', COALESCE(("
        "        SELECT json_agg(t2.locale ORDER BY array_position(m.supported_locales, t2.locale)) "
        "        FROM announcement_translations t2 "
        "        WHERE t2.announcement_id = m.id AND t2.locale = ANY(m.supported_locales)"
        "      ), '[]'::json), "
        "      'publishedAt', to_char(COALESCE(m.published_at, m.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), "
        "      'pinned', m.pinned"
        "    ) AS obj "
        "  FROM matched m "
        "  INNER JOIN LATERAL ("
        "    SELECT t.locale, t.title, t.body_markdown, t.actions "
        "    FROM announcement_translations t "
        "    WHERE t.announcement_id = m.id AND t.locale = ANY(m.supported_locales) "
        "    ORDER BY CASE "
        "      WHEN lower(t.locale) = lower(COALESCE(NULLIF($7, ''), m.default_locale)) THEN 0 "
        "      WHEN lower(split_part(t.locale, '-', 1)) = lower(split_part(COALESCE(NULLIF($7, ''), m.default_locale), '-', 1)) THEN 1 "
        "      WHEN lower(t.locale) = lower(m.default_locale) THEN 2 "
        "      ELSE 3 END "
        "    LIMIT 1"
        "  ) chosen ON true"
        ") "
        "SELECT json_build_object("
        "  'items', COALESCE((SELECT json_agg(obj ORDER BY pinned DESC, published_at DESC, id DESC) FROM items), '[]'::json), "
        "  'nextCursor', NULL, "
        "  'requestedLocale', COALESCE(NULLIF($7, ''), proj.default_locale)"
        ")::text "
        "FROM proj";

    char lim_str[16];
    if (limit <= 0 || limit > 100) {
        limit = 20;
    }
    snprintf(lim_str, sizeof(lim_str), "%d", limit);
    const char *params[7] = {
        org,
        project,
        channel ? channel : "",
        platform ? platform : "",
        pkg ? pkg : "",
        lim_str,
        locale ? locale : ""
    };

    PGresult *res = PQexecParams(pg->conn, SQL, 7, NULL, params, NULL, NULL, 0);
    if (!res || PQresultStatus(res) != PGRES_TUPLES_OK) {
        if (res) {
            PQclear(res);
        }
        pg_close(pg);
        return LOAD_ERROR;
    }
    if (PQntuples(res) == 0) {
        PQclear(res);
        return LOAD_NOT_FOUND;
    }

    const char *json = PQgetvalue(res, 0, 0);
    size_t json_len = (size_t)PQgetlength(res, 0, 0);
    char etag_hex[65];
    sha256_hex(json, json_len, etag_hex);
    char etag[80];
    snprintf(etag, sizeof(etag), "\"%s\"", etag_hex);

    RefreshMeta meta;
    memset(&meta, 0, sizeof(meta));
    meta.kind = ROUTE_ANNOUNCEMENTS;
    snprintf(meta.org, sizeof(meta.org), "%s", org);
    snprintf(meta.project, sizeof(meta.project), "%s", project);
    snprintf(meta.channel, sizeof(meta.channel), "%s", channel ? channel : "");
    snprintf(meta.platform, sizeof(meta.platform), "%s", platform ? platform : "");
    snprintf(meta.pkg, sizeof(meta.pkg), "%s", pkg ? pkg : "");
    snprintf(meta.locale, sizeof(meta.locale), "%s", locale ? locale : "");
    meta.limit = limit;

    uint64_t now = now_ms();
    CacheEntry *entry = wire_cache_build_entry(
        cache_key, cache_key_len,
        "application/json",
        "public, max-age=60, stale-while-revalidate=30",
        etag, "", "Accept-Language",
        (const uint8_t *)json, json_len,
        now + 1800ULL, now + 10000ULL, now + 60000ULL, &meta
    );
    PQclear(res);
    if (!entry) {
        return LOAD_ERROR;
    }
    *out_entry = entry;
    return LOAD_OK;
}

static LoadStatus pg_refresh_entry(PgThreadConn *pg, const CacheEntry *old_e, CacheEntry **out_new) {
    const RefreshMeta *m = &old_e->meta;
    switch (m->kind) {
        case ROUTE_HEAD:
            return pg_load_head(pg, old_e->key, old_e->key_len, m->org, m->project, m->channel, out_new);
        case ROUTE_INDEX:
            return pg_load_index(pg, old_e->key, old_e->key_len, m->org, m->project, m->hash, out_new);
        case ROUTE_DELEGATION:
            return pg_load_delegation(pg, old_e->key, old_e->key_len, m->org, m->project, m->hash, out_new);
        case ROUTE_ANNOUNCEMENTS:
            return pg_load_announcements(
                pg, old_e->key, old_e->key_len, m->org, m->project,
                m->channel, m->platform, m->pkg, m->locale, m->limit, out_new
            );
        default:
            return LOAD_NOT_FOUND;
    }
}

#endif /* APIV3_EDGE_PG_BACKEND_H */
