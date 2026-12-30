/*
 * Zero-dependency, high-performance PKCS #11 v3.2 hardware signing helper.
 *
 * Usage: pkcs11 <algorithm> <module> <token-serial> <cka-id-hex> <pin-file>
 * Reads signing payload from stdin and writes raw signature bytes to stdout.
 */

#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#endif

#include "pkcs11.h"

#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>

#ifdef __linux__
#include <sys/prctl.h>
#endif

#define MAX_FRAME (1024UL * 1024UL)
#define HEAD_MAX_FRAME 2048UL
#define INLINE_BUF_SIZE (64UL * 1024UL)
#define MAX_SLOTS 1024UL
#define MAX_SIG_SIZE 4627UL
#define MAX_KEY_ID_LEN 128UL
#define MAX_PIN_LEN 1024UL

static const uint8_t FEED_DOMAIN[] = "apiv3-sparkle-v1";
#define FEED_DOMAIN_LEN 16UL
#define FEED_RSA_PREFIX_LEN (FEED_DOMAIN_LEN + 1UL) /* includes NUL separator */

static const char HEAD_PREFIX[] =
    "DSSEv1 42 application/vnd.apiv3.channel-head.v1+json ";
#define HEAD_PREFIX_LEN (sizeof(HEAD_PREFIX) - 1UL)

static const char POLICY_PREFIX[] =
    "DSSEv1 44 application/vnd.apiv3.channel-policy.v1+json ";
#define POLICY_PREFIX_LEN (sizeof(POLICY_PREFIX) - 1UL)

typedef enum {
    PURPOSE_ML = 0,
    PURPOSE_RSA,
    PURPOSE_FEED_ML,
    PURPOSE_FEED_RSA,
    PURPOSE_ARCHIVE
} Purpose;

typedef struct {
    const uint8_t *data;
    size_t len;
    uint8_t *heap_buf;
    void *mapped_addr;
    size_t mapped_len;
} InputBuf;

typedef struct {
    const char *function;
    CK_RV rv;
} Pkcs11Err;

/* Compiler-barrier memory zeroing to prevent dead-store elimination on PINs. */
static void secure_zero(void *ptr, size_t len) {
    volatile uint8_t *p = (volatile uint8_t *)ptr;
    while (len-- > 0) {
        *p++ = 0;
    }
}

static bool write_all(int fd, const uint8_t *buf, size_t len) {
    size_t written = 0;
    while (written < len) {
        ssize_t n = write(fd, buf + written, len - written);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            return false;
        }
        written += (size_t)n;
    }
    return true;
}

static const char *rv_name(CK_RV rv) {
    switch (rv) {
        case CKR_CANCEL: return "Cancel";
        case CKR_HOST_MEMORY: return "HostMemory";
        case CKR_SLOT_ID_INVALID: return "SlotIdInvalid";
        case CKR_GENERAL_ERROR: return "GeneralError";
        case CKR_FUNCTION_FAILED: return "FunctionFailed";
        case CKR_ARGUMENTS_BAD: return "ArgumentsBad";
        case CKR_ATTRIBUTE_READ_ONLY: return "AttributeReadOnly";
        case CKR_ATTRIBUTE_SENSITIVE: return "AttributeSensitive";
        case CKR_ATTRIBUTE_TYPE_INVALID: return "AttributeTypeInvalid";
        case CKR_ATTRIBUTE_VALUE_INVALID: return "AttributeValueInvalid";
        case CKR_DATA_INVALID: return "DataInvalid";
        case CKR_DATA_LEN_RANGE: return "DataLenRange";
        case CKR_DEVICE_ERROR: return "DeviceError";
        case CKR_DEVICE_MEMORY: return "DeviceMemory";
        case CKR_DEVICE_REMOVED: return "DeviceRemoved";
        case CKR_FUNCTION_NOT_SUPPORTED: return "FunctionNotSupported";
        case CKR_KEY_HANDLE_INVALID: return "KeyHandleInvalid";
        case CKR_KEY_SIZE_RANGE: return "KeySizeRange";
        case CKR_KEY_TYPE_INCONSISTENT: return "KeyTypeInconsistent";
        case CKR_KEY_FUNCTION_NOT_PERMITTED: return "KeyFunctionNotPermitted";
        case CKR_MECHANISM_INVALID: return "MechanismInvalid";
        case CKR_MECHANISM_PARAM_INVALID: return "MechanismParamInvalid";
        case CKR_OBJECT_HANDLE_INVALID: return "ObjectHandleInvalid";
        case CKR_OPERATION_ACTIVE: return "OperationActive";
        case CKR_OPERATION_NOT_INITIALIZED: return "OperationNotInitialized";
        case CKR_PIN_INCORRECT: return "PinIncorrect";
        case CKR_PIN_INVALID: return "PinInvalid";
        case CKR_PIN_LEN_RANGE: return "PinLenRange";
        case CKR_PIN_EXPIRED: return "PinExpired";
        case CKR_PIN_LOCKED: return "PinLocked";
        case CKR_SESSION_CLOSED: return "SessionClosed";
        case CKR_SESSION_COUNT: return "SessionCount";
        case CKR_SESSION_HANDLE_INVALID: return "SessionHandleInvalid";
        case CKR_SESSION_PARALLEL_NOT_SUPPORTED: return "SessionParallelNotSupported";
        case CKR_SESSION_READ_ONLY: return "SessionReadOnly";
        case CKR_SESSION_EXISTS: return "SessionExists";
        case CKR_TOKEN_NOT_PRESENT: return "TokenNotPresent";
        case CKR_TOKEN_NOT_RECOGNIZED: return "TokenNotRecognized";
        case CKR_TOKEN_WRITE_PROTECTED: return "TokenWriteProtected";
        case CKR_USER_ALREADY_LOGGED_IN: return "UserAlreadyLoggedIn";
        case CKR_USER_NOT_LOGGED_IN: return "UserNotLoggedIn";
        case CKR_USER_PIN_NOT_INITIALIZED: return "UserPinNotInitialized";
        case CKR_USER_TYPE_INVALID: return "UserTypeInvalid";
        case CKR_USER_ANOTHER_ALREADY_LOGGED_IN: return "UserAnotherAlreadyLoggedIn";
        case CKR_USER_TOO_MANY_TYPES: return "UserTooManyTypes";
        case CKR_BUFFER_TOO_SMALL: return "BufferTooSmall";
        case CKR_CRYPTOKI_NOT_INITIALIZED: return "CryptokiNotInitialized";
        case CKR_CRYPTOKI_ALREADY_INITIALIZED: return "CryptokiAlreadyInitialized";
        case CKR_FUNCTION_REJECTED: return "FunctionRejected";
        default: return NULL;
    }
}

static void report_pkcs11_error(const Pkcs11Err *err) {
    if (!err->function) {
        return;
    }
    char line[128];
    const char *name = rv_name(err->rv);
    int n;
    if (name) {
        n = snprintf(line, sizeof(line), "%s failed: %s\n", err->function, name);
    } else {
        n = snprintf(line, sizeof(line), "%s failed: Unknown0x%lx\n", err->function, err->rv);
    }
    if (n > 0) {
        size_t len = (size_t)n < sizeof(line) ? (size_t)n : sizeof(line) - 1;
        (void)write_all(STDERR_FILENO, (const uint8_t *)line, len);
    }
}

static void set_err(Pkcs11Err *err, const char *fn, CK_RV rv) {
    if (!err->function) {
        err->function = fn;
        err->rv = rv;
    }
}

static bool trusted_stat(const struct stat *st, mode_t mask, uid_t euid) {
    return S_ISREG(st->st_mode)
        && ((st->st_mode & mask) == 0)
        && (st->st_uid == 0 || st->st_uid == euid);
}

/* Lookup table for strict lowercase hex decoding (0..15 valid, 0xFF invalid). */
static const uint8_t HEX_LOWER[256] = {
    ['0'] = 0x01, ['1'] = 0x02, ['2'] = 0x03, ['3'] = 0x04, ['4'] = 0x05,
    ['5'] = 0x06, ['6'] = 0x07, ['7'] = 0x08, ['8'] = 0x09, ['9'] = 0x0A,
    ['a'] = 0x0B, ['b'] = 0x0C, ['c'] = 0x0D, ['d'] = 0x0E, ['e'] = 0x0F,
    ['f'] = 0x10
};

static bool decode_lower_hex(const char *hex, uint8_t *out, size_t *out_len) {
    size_t len = strlen(hex);
    if (len < 2 || len > 256 || (len & 1UL) != 0) {
        return false;
    }
    size_t pairs = len >> 1;
    for (size_t i = 0; i < pairs; i++) {
        uint8_t hi = HEX_LOWER[(unsigned char)hex[2 * i]];
        uint8_t lo = HEX_LOWER[(unsigned char)hex[2 * i + 1]];
        if ((hi == 0) | (lo == 0)) {
            return false;
        }
        out[i] = (uint8_t)(((hi - 1U) << 4) | (lo - 1U));
    }
    *out_len = pairs;
    return true;
}

static bool parse_purpose(const char *arg, Purpose *out) {
    if (strcmp(arg, "ml-dsa-87") == 0) {
        *out = PURPOSE_ML;
        return true;
    }
    if (strcmp(arg, "rsa-4096-pss-sha512") == 0) {
        *out = PURPOSE_RSA;
        return true;
    }
    if (strcmp(arg, "sparkle-ml-dsa-87") == 0) {
        *out = PURPOSE_FEED_ML;
        return true;
    }
    if (strcmp(arg, "sparkle-rsa-4096") == 0) {
        *out = PURPOSE_FEED_RSA;
        return true;
    }
    if (strcmp(arg, "sparkle-ed25519") == 0) {
        *out = PURPOSE_ARCHIVE;
        return true;
    }
    return false;
}

/* Zero-allocation DSSE pre-authentication frame validator. */
static bool is_valid_dsse_frame(const uint8_t *data, size_t len) {
    const uint8_t *rest = NULL;
    size_t rest_len = 0;

    if (len >= HEAD_PREFIX_LEN && len <= HEAD_MAX_FRAME
        && memcmp(data, HEAD_PREFIX, HEAD_PREFIX_LEN) == 0) {
        rest = data + HEAD_PREFIX_LEN;
        rest_len = len - HEAD_PREFIX_LEN;
    } else if (len >= POLICY_PREFIX_LEN
               && memcmp(data, POLICY_PREFIX, POLICY_PREFIX_LEN) == 0) {
        rest = data + POLICY_PREFIX_LEN;
        rest_len = len - POLICY_PREFIX_LEN;
    } else {
        return false;
    }

    const uint8_t *space = (const uint8_t *)memchr(rest, ' ', rest_len);
    if (!space) {
        return false;
    }
    size_t digits_len = (size_t)(space - rest);
    if (digits_len == 0 || digits_len > 10) {
        return false;
    }
    size_t payload_len = rest_len - digits_len - 1UL;
    if (payload_len == 0) {
        return false;
    }
    /* Reject leading zero (payload_len > 0 so canonical decimal never starts with '0'). */
    if (rest[0] == '0') {
        return false;
    }
    size_t parsed = 0;
    for (size_t i = 0; i < digits_len; i++) {
        uint8_t c = rest[i];
        if (c < '0' || c > '9') {
            return false;
        }
        parsed = parsed * 10UL + (size_t)(c - '0');
    }
    return parsed == payload_len;
}

static bool validate_input_header(Purpose purpose, const uint8_t *payload, size_t payload_len) {
    switch (purpose) {
        case PURPOSE_ML:
        case PURPOSE_RSA:
            return is_valid_dsse_frame(payload, payload_len);
        case PURPOSE_ARCHIVE:
            return payload_len >= 4
                && payload[0] == 'P' && payload[1] == 'K'
                && payload[2] == 0x03 && payload[3] == 0x04;
        case PURPOSE_FEED_ML:
        case PURPOSE_FEED_RSA:
            return payload_len >= 6 && memcmp(payload, "<?xml ", 6) == 0;
    }
    return false;
}

/* Early magic check while streaming large payloads to fail fast before huge allocations. */
static bool early_header_ok(Purpose purpose, const uint8_t *payload, size_t len) {
    switch (purpose) {
        case PURPOSE_ARCHIVE:
            if (len >= 4) {
                return payload[0] == 'P' && payload[1] == 'K'
                    && payload[2] == 0x03 && payload[3] == 0x04;
            }
            return true;
        case PURPOSE_FEED_ML:
        case PURPOSE_FEED_RSA:
            if (len >= 6) {
                return memcmp(payload, "<?xml ", 6) == 0;
            }
            return true;
        case PURPOSE_ML:
        case PURPOSE_RSA:
            if (len >= POLICY_PREFIX_LEN) {
                return memcmp(payload, HEAD_PREFIX, HEAD_PREFIX_LEN) == 0
                    || memcmp(payload, POLICY_PREFIX, POLICY_PREFIX_LEN) == 0;
            }
            return true;
    }
    return false;
}

static void free_input(InputBuf *in) {
    if (in->mapped_addr) {
        munmap(in->mapped_addr, in->mapped_len);
        in->mapped_addr = NULL;
    }
    if (in->heap_buf) {
        free(in->heap_buf);
        in->heap_buf = NULL;
    }
}

static bool read_all_exact(int fd, uint8_t *dst, size_t max_bytes, size_t *out_read) {
    size_t total = 0;
    while (total < max_bytes) {
        ssize_t n = read(fd, dst + total, max_bytes - total);
        if (n == 0) {
            break;
        }
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            return false;
        }
        total += (size_t)n;
    }
    *out_read = total;
    return true;
}

/*
 * High-performance input acquisition:
 * 1. For regular files: O(1) size rejection via fstat; zero-copy mmap for large
 *    non-prefixed files (up to 512 MiB Sparkle archives); single exact-size read
 *    with in-place prefix for FeedRsa.
 * 2. For pipes/sockets: zero-allocation stack buffer up to 64 KiB; in-place
 *    prefixing for FeedRsa (zero memcpy); early magic check before heap growth.
 */
static bool read_signing_input(
    Purpose purpose,
    size_t limit,
    uint8_t *inline_buf,
    size_t inline_cap,
    InputBuf *out
) {
    memset(out, 0, sizeof(*out));
    size_t prefix_len = (purpose == PURPOSE_FEED_RSA) ? FEED_RSA_PREFIX_LEN : 0UL;
    if (prefix_len > 0) {
        memcpy(inline_buf, FEED_DOMAIN, FEED_DOMAIN_LEN);
        inline_buf[FEED_DOMAIN_LEN] = '\0';
    }

    struct stat st;
    if (fstat(STDIN_FILENO, &st) == 0 && S_ISREG(st.st_mode)) {
        off_t pos = lseek(STDIN_FILENO, 0, SEEK_CUR);
        if (pos >= 0 && st.st_size >= pos) {
            uint64_t remaining = (uint64_t)(st.st_size - pos);
            if (remaining > (uint64_t)limit) {
                return false;
            }
            size_t file_len = (size_t)remaining;
            if (pos == 0 && prefix_len == 0 && file_len > inline_cap) {
                void *mapped = mmap(NULL, file_len, PROT_READ, MAP_PRIVATE, STDIN_FILENO, 0);
                if (mapped != MAP_FAILED) {
                    (void)posix_madvise(mapped, file_len, POSIX_MADV_SEQUENTIAL);
                    if (!validate_input_header(purpose, (const uint8_t *)mapped, file_len)) {
                        munmap(mapped, file_len);
                        return false;
                    }
                    out->mapped_addr = mapped;
                    out->mapped_len = file_len;
                    out->data = (const uint8_t *)mapped;
                    out->len = file_len;
                    return true;
                }
            }
            uint8_t *buf = inline_buf;
            size_t needed = prefix_len + file_len;
            if (needed > inline_cap) {
                buf = (uint8_t *)malloc(needed + 1UL);
                if (!buf) {
                    return false;
                }
                if (prefix_len > 0) {
                    memcpy(buf, FEED_DOMAIN, FEED_DOMAIN_LEN);
                    buf[FEED_DOMAIN_LEN] = '\0';
                }
                out->heap_buf = buf;
            }
            size_t got = 0;
            if (!read_all_exact(STDIN_FILENO, buf + prefix_len, file_len + 1UL, &got)) {
                free_input(out);
                return false;
            }
            if (got > limit || !validate_input_header(purpose, buf + prefix_len, got)) {
                free_input(out);
                return false;
            }
            out->data = buf;
            out->len = prefix_len + got;
            return true;
        }
    }

    /* Streaming path (pipe / socket / non-seekable fd): start on stack. */
    uint8_t *buf = inline_buf;
    size_t cap = inline_cap;
    size_t payload_len = 0;
    size_t max_payload_read = limit + 1UL;

    for (;;) {
        size_t total = prefix_len + payload_len;
        if (total == cap) {
            if (payload_len > limit) {
                free_input(out);
                return false;
            }
            if (!early_header_ok(purpose, buf + prefix_len, payload_len)) {
                free_input(out);
                return false;
            }
            size_t next_cap;
            if (buf == inline_buf) {
                next_cap = (purpose == PURPOSE_ARCHIVE) ? (4UL * 1024UL * 1024UL) : (256UL * 1024UL);
            } else {
                next_cap = cap * 2UL;
            }
            size_t max_cap = prefix_len + max_payload_read;
            if (next_cap > max_cap) {
                next_cap = max_cap;
            }
            if (next_cap <= cap) {
                free_input(out);
                return false;
            }
            if (buf == inline_buf) {
                uint8_t *nb = (uint8_t *)malloc(next_cap);
                if (!nb) {
                    return false;
                }
                memcpy(nb, inline_buf, total);
                buf = nb;
                out->heap_buf = nb;
            } else {
                uint8_t *nb = (uint8_t *)realloc(buf, next_cap);
                if (!nb) {
                    free_input(out);
                    return false;
                }
                buf = nb;
                out->heap_buf = nb;
            }
            cap = next_cap;
        }

        size_t want = cap - (prefix_len + payload_len);
        size_t rem_allowed = max_payload_read - payload_len;
        if (want > rem_allowed) {
            want = rem_allowed;
        }
        ssize_t n = read(STDIN_FILENO, buf + prefix_len + payload_len, want);
        if (n == 0) {
            break;
        }
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            free_input(out);
            return false;
        }
        payload_len += (size_t)n;
        if (payload_len > limit) {
            free_input(out);
            return false;
        }
    }

    if (!validate_input_header(purpose, buf + prefix_len, payload_len)) {
        free_input(out);
        return false;
    }
    out->data = buf;
    out->len = prefix_len + payload_len;
    return true;
}

static bool token_serial_matches(const CK_CHAR raw[16], const char *serial, size_t serial_len) {
    size_t trimmed = 16;
    while (trimmed > 0 && (raw[trimmed - 1] == ' ' || raw[trimmed - 1] == '\0')) {
        trimmed--;
    }
    return trimmed == serial_len && memcmp(raw, serial, serial_len) == 0;
}

static CK_MECHANISM_TYPE purpose_mech_type(Purpose purpose) {
    switch (purpose) {
        case PURPOSE_ARCHIVE: return CKM_EDDSA;
        case PURPOSE_ML:
        case PURPOSE_FEED_ML: return CKM_ML_DSA;
        case PURPOSE_RSA:
        case PURPOSE_FEED_RSA: return CKM_SHA512_RSA_PKCS_PSS;
    }
    return 0;
}

static bool login_with_pin_file(
    const CK_FUNCTION_LIST *fn,
    CK_SESSION_HANDLE session,
    const char *pin_path,
    uid_t euid,
    Pkcs11Err *err
) {
    int fd = open(pin_path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) {
        return false;
    }

    struct stat st;
    if (fstat(fd, &st) != 0 || !trusted_stat(&st, 0077, euid)
        || st.st_size < 1 || st.st_size > (off_t)(MAX_PIN_LEN + 1UL)) {
        close(fd);
        return false;
    }

    uint8_t pin_buf[MAX_PIN_LEN + 2UL];
    size_t expected = (size_t)st.st_size;
    size_t got = 0;
    bool ok = read_all_exact(fd, pin_buf, sizeof(pin_buf), &got);
    close(fd);

    if (!ok || got == 0 || got != expected) {
        secure_zero(pin_buf, sizeof(pin_buf));
        return false;
    }

    size_t pin_len = got - (pin_buf[got - 1] == '\n' ? 1UL : 0UL);
    if (pin_len < 1 || pin_len > MAX_PIN_LEN) {
        secure_zero(pin_buf, sizeof(pin_buf));
        return false;
    }

    CK_RV rv = fn->C_Login(session, CKU_USER, pin_buf, (CK_ULONG)pin_len);
    secure_zero(pin_buf, sizeof(pin_buf));
    if (rv != CKR_OK) {
        set_err(err, "Login", rv);
        return false;
    }
    return true;
}

static bool sign_with_session(
    const CK_FUNCTION_LIST *fn,
    CK_SESSION_HANDLE session,
    const uint8_t *key_id,
    size_t key_id_len,
    Purpose purpose,
    const uint8_t *data,
    size_t data_len,
    uint8_t *sig_out,
    size_t *sig_len_out,
    Pkcs11Err *err
) {
    CK_OBJECT_CLASS cls = CKO_PRIVATE_KEY;
    CK_BBOOL ck_true = CK_TRUE;
    CK_KEY_TYPE key_type;
    size_t expected_sig_size;
    switch (purpose) {
        case PURPOSE_ARCHIVE:
            key_type = CKK_EC_EDWARDS;
            expected_sig_size = 64;
            break;
        case PURPOSE_ML:
        case PURPOSE_FEED_ML:
            key_type = CKK_ML_DSA;
            expected_sig_size = 4627;
            break;
        case PURPOSE_RSA:
        case PURPOSE_FEED_RSA:
            key_type = CKK_RSA;
            expected_sig_size = 512;
            break;
        default:
            return false;
    }

    CK_ML_DSA_PARAMETER_SET_TYPE param_set = CKP_ML_DSA_87;
    CK_ATTRIBUTE query[6] = {
        { CKA_CLASS, &cls, sizeof(cls) },
        { CKA_TOKEN, &ck_true, sizeof(ck_true) },
        { CKA_PRIVATE, &ck_true, sizeof(ck_true) },
        { CKA_KEY_TYPE, &key_type, sizeof(key_type) },
        { CKA_ID, (CK_VOID_PTR)key_id, (CK_ULONG)key_id_len },
        { CKA_PARAMETER_SET, &param_set, sizeof(param_set) }
    };
    CK_ULONG query_count = (key_type == CKK_ML_DSA) ? 6UL : 5UL;

    CK_RV rv = fn->C_FindObjectsInit(session, query, query_count);
    if (rv != CKR_OK) {
        set_err(err, "FindObjectsInit", rv);
        return false;
    }

    CK_OBJECT_HANDLE key_handle = 0;
    CK_OBJECT_HANDLE extra_handle = 0;
    CK_ULONG found1 = 0;
    CK_ULONG found2 = 0;

    CK_RV rv_find1 = fn->C_FindObjects(session, &key_handle, 1UL, &found1);
    CK_RV rv_find2 = CKR_OK;
    if (rv_find1 == CKR_OK && found1 == 1UL) {
        rv_find2 = fn->C_FindObjects(session, &extra_handle, 1UL, &found2);
    }
    CK_RV rv_final = fn->C_FindObjectsFinal(session);

    if (rv_find1 != CKR_OK) {
        set_err(err, "FindObjects", rv_find1);
        return false;
    }
    if (found1 != 1UL) {
        return false;
    }
    if (rv_find2 != CKR_OK) {
        set_err(err, "FindObjects", rv_find2);
        return false;
    }
    if (found2 != 0UL) {
        return false;
    }
    if (rv_final != CKR_OK) {
        set_err(err, "FindObjectsFinal", rv_final);
        return false;
    }

    CK_BBOOL attr_vals[5] = { 0, 0, 1, 0, 0 };
    CK_ATTRIBUTE check_attrs[5] = {
        { CKA_SIGN, &attr_vals[0], sizeof(CK_BBOOL) },
        { CKA_SENSITIVE, &attr_vals[1], sizeof(CK_BBOOL) },
        { CKA_EXTRACTABLE, &attr_vals[2], sizeof(CK_BBOOL) },
        { CKA_NEVER_EXTRACTABLE, &attr_vals[3], sizeof(CK_BBOOL) },
        { CKA_ALWAYS_SENSITIVE, &attr_vals[4], sizeof(CK_BBOOL) }
    };
    rv = fn->C_GetAttributeValue(session, key_handle, check_attrs, 5UL);
    if (rv != CKR_OK) {
        set_err(err, "GetAttributeValue", rv);
        return false;
    }
    for (size_t i = 0; i < 5; i++) {
        if (check_attrs[i].ulValueLen != sizeof(CK_BBOOL)) {
            return false;
        }
    }
    if (attr_vals[0] != CK_TRUE
        || attr_vals[1] != CK_TRUE
        || attr_vals[2] != CK_FALSE
        || attr_vals[3] != CK_TRUE
        || attr_vals[4] != CK_TRUE) {
        return false;
    }

    CK_RSA_PKCS_PSS_PARAMS pss_params = {
        .hashAlg = CKM_SHA512,
        .mgf = CKG_MGF1_SHA512,
        .sLen = 64UL
    };
    CK_SIGN_ADDITIONAL_CONTEXT ml_ctx = {
        .hedgeVariant = CKH_HEDGE_PREFERRED,
        .pContext = (CK_BYTE_PTR)FEED_DOMAIN,
        .ulContextLen = FEED_DOMAIN_LEN
    };
    CK_MECHANISM mech;
    mech.mechanism = purpose_mech_type(purpose);
    switch (purpose) {
        case PURPOSE_ARCHIVE:
        case PURPOSE_ML:
            mech.pParameter = NULL;
            mech.ulParameterLen = 0UL;
            break;
        case PURPOSE_FEED_ML:
            mech.pParameter = &ml_ctx;
            mech.ulParameterLen = sizeof(ml_ctx);
            break;
        case PURPOSE_RSA:
        case PURPOSE_FEED_RSA:
            mech.pParameter = &pss_params;
            mech.ulParameterLen = sizeof(pss_params);
            break;
    }

    rv = fn->C_SignInit(session, &mech, key_handle);
    if (rv != CKR_OK) {
        set_err(err, "SignInit", rv);
        return false;
    }

    CK_ULONG sig_len = 0;
    rv = fn->C_Sign(session, (CK_BYTE_PTR)data, (CK_ULONG)data_len, NULL, &sig_len);
    if (rv != CKR_OK) {
        set_err(err, "Sign", rv);
        return false;
    }
    if (sig_len != expected_sig_size || sig_len > MAX_SIG_SIZE) {
        return false;
    }

    rv = fn->C_Sign(session, (CK_BYTE_PTR)data, (CK_ULONG)data_len, sig_out, &sig_len);
    if (rv != CKR_OK) {
        set_err(err, "Sign", rv);
        return false;
    }
    if (sig_len != expected_sig_size) {
        return false;
    }

    *sig_len_out = (size_t)sig_len;
    return true;
}

static bool use_token(
    const CK_FUNCTION_LIST *fn,
    const char *serial,
    size_t serial_len,
    const uint8_t *key_id,
    size_t key_id_len,
    const char *pin_path,
    uid_t euid,
    Purpose purpose,
    const uint8_t *data,
    size_t data_len,
    uint8_t *sig_out,
    size_t *sig_len_out,
    Pkcs11Err *err
) {
    CK_ULONG slot_count = 0;
    CK_RV rv = fn->C_GetSlotList(CK_TRUE, NULL, &slot_count);
    if (rv != CKR_OK) {
        set_err(err, "GetSlotList", rv);
        return false;
    }
    if (slot_count == 0 || slot_count > MAX_SLOTS) {
        return false;
    }

    CK_SLOT_ID slots[MAX_SLOTS];
    rv = fn->C_GetSlotList(CK_TRUE, slots, &slot_count);
    if (rv != CKR_OK) {
        set_err(err, "GetSlotList", rv);
        return false;
    }
    if (slot_count == 0 || slot_count > MAX_SLOTS) {
        return false;
    }

    bool has_slot = false;
    CK_SLOT_ID selected = 0;
    for (CK_ULONG i = 0; i < slot_count; i++) {
        CK_TOKEN_INFO info;
        rv = fn->C_GetTokenInfo(slots[i], &info);
        if (rv != CKR_OK) {
            set_err(err, "GetTokenInfo", rv);
            return false;
        }
        if (token_serial_matches(info.serialNumber, serial, serial_len)) {
            if (has_slot) {
                return false; /* ambiguous token */
            }
            selected = slots[i];
            has_slot = true;
        }
    }
    if (!has_slot) {
        return false;
    }

    CK_MECHANISM_INFO mech_info;
    rv = fn->C_GetMechanismInfo(selected, purpose_mech_type(purpose), &mech_info);
    if (rv != CKR_OK) {
        set_err(err, "GetMechanismInfo", rv);
        return false;
    }
    if ((mech_info.flags & (CKF_HW | CKF_SIGN)) != (CKF_HW | CKF_SIGN)) {
        return false;
    }

    CK_SESSION_HANDLE session = 0;
    rv = fn->C_OpenSession(selected, CKF_SERIAL_SESSION, NULL, NULL, &session);
    if (rv != CKR_OK) {
        set_err(err, "OpenSession", rv);
        return false;
    }

    bool ok = login_with_pin_file(fn, session, pin_path, euid, err);
    if (ok) {
        ok = sign_with_session(
            fn, session, key_id, key_id_len, purpose, data, data_len, sig_out, sig_len_out, err
        );
        CK_RV rv_logout = fn->C_Logout(session);
        if (rv_logout != CKR_OK) {
            set_err(err, "Logout", rv_logout);
            ok = false;
        }
    }

    CK_RV rv_close = fn->C_CloseSession(session);
    if (rv_close != CKR_OK) {
        set_err(err, "CloseSession", rv_close);
        ok = false;
    }
    return ok;
}

static const CK_FUNCTION_LIST *load_function_list(void *lib, Pkcs11Err *err) {
    /* Prefer PKCS #11 v3.0+ C_GetInterface, falling back to C_GetFunctionList. */
    void *iface_sym = dlsym(lib, "C_GetInterface");
    if (iface_sym) {
        CK_C_GetInterface get_iface = NULL;
        memcpy(&get_iface, &iface_sym, sizeof(get_iface));
        CK_INTERFACE_PTR iface = NULL;
        CK_RV rv = get_iface(NULL, NULL, &iface, 0UL);
        if (rv == CKR_OK && iface && iface->pFunctionList) {
            return (const CK_FUNCTION_LIST *)iface->pFunctionList;
        }
    }

    void *list_sym = dlsym(lib, "C_GetFunctionList");
    if (!list_sym) {
        return NULL;
    }
    CK_C_GetFunctionList get_list = NULL;
    memcpy(&get_list, &list_sym, sizeof(get_list));
    CK_FUNCTION_LIST_PTR list = NULL;
    CK_RV rv = get_list(&list);
    if (rv != CKR_OK) {
        set_err(err, "GetFunctionList", rv);
        return NULL;
    }
    return list;
}

static bool has_required_functions(const CK_FUNCTION_LIST *fn) {
    return fn != NULL
        && fn->C_Initialize != NULL
        && fn->C_Finalize != NULL
        && fn->C_GetSlotList != NULL
        && fn->C_GetTokenInfo != NULL
        && fn->C_GetMechanismInfo != NULL
        && fn->C_OpenSession != NULL
        && fn->C_CloseSession != NULL
        && fn->C_Login != NULL
        && fn->C_Logout != NULL
        && fn->C_FindObjectsInit != NULL
        && fn->C_FindObjects != NULL
        && fn->C_FindObjectsFinal != NULL
        && fn->C_GetAttributeValue != NULL
        && fn->C_SignInit != NULL
        && fn->C_Sign != NULL;
}

int main(int argc, char **argv) {
    struct rlimit zero_core = { 0, 0 };
    if (setrlimit(RLIMIT_CORE, &zero_core) != 0) {
        return 1;
    }
#ifdef __linux__
    if (prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) != 0) {
        return 1;
    }
#endif

    if (argc != 6) {
        return 1;
    }

    const char *algorithm = argv[1];
    const char *module_path = argv[2];
    const char *serial = argv[3];
    const char *id_hex = argv[4];
    const char *pin_path = argv[5];

    Purpose purpose;
    if (!parse_purpose(algorithm, &purpose)) {
        return 1;
    }

    uid_t euid = geteuid();
    struct stat mod_st;
    size_t serial_len = strlen(serial);
    if (module_path[0] != '/'
        || stat(module_path, &mod_st) != 0
        || !trusted_stat(&mod_st, 0022, euid)
        || pin_path[0] != '/'
        || serial_len < 1 || serial_len > 16) {
        return 1;
    }

    uint8_t key_id[MAX_KEY_ID_LEN];
    size_t key_id_len = 0;
    if (!decode_lower_hex(id_hex, key_id, &key_id_len)) {
        return 1;
    }

    size_t limit;
    switch (purpose) {
        case PURPOSE_ML:
        case PURPOSE_RSA:
            limit = MAX_FRAME;
            break;
        case PURPOSE_FEED_ML:
        case PURPOSE_FEED_RSA:
            limit = 2UL * MAX_FRAME;
            break;
        case PURPOSE_ARCHIVE:
            limit = 512UL * MAX_FRAME;
            break;
        default:
            return 1;
    }

    uint8_t inline_buf[INLINE_BUF_SIZE];
    InputBuf input;
    if (!read_signing_input(purpose, limit, inline_buf, sizeof(inline_buf), &input)) {
        return 1;
    }

    Pkcs11Err err = { NULL, CKR_OK };
    void *lib = dlopen(module_path, RTLD_NOW | RTLD_LOCAL);
    if (!lib) {
        free_input(&input);
        return 1;
    }

    const CK_FUNCTION_LIST *fn = load_function_list(lib, &err);
    if (!has_required_functions(fn)) {
        report_pkcs11_error(&err);
        dlclose(lib);
        free_input(&input);
        return 1;
    }

    CK_C_INITIALIZE_ARGS init_args = {
        .CreateMutex = NULL,
        .DestroyMutex = NULL,
        .LockMutex = NULL,
        .UnlockMutex = NULL,
        .flags = CKF_OS_LOCKING_OK,
        .pReserved = NULL
    };
    CK_RV rv = fn->C_Initialize(&init_args);
    if (rv != CKR_OK) {
        set_err(&err, "Initialize", rv);
        report_pkcs11_error(&err);
        dlclose(lib);
        free_input(&input);
        return 1;
    }

    uint8_t sig_buf[MAX_SIG_SIZE];
    size_t sig_len = 0;
    bool ok = use_token(
        fn,
        serial,
        serial_len,
        key_id,
        key_id_len,
        pin_path,
        euid,
        purpose,
        input.data,
        input.len,
        sig_buf,
        &sig_len,
        &err
    );

    CK_RV rv_fin = fn->C_Finalize(NULL);
    if (rv_fin != CKR_OK) {
        set_err(&err, "Finalize", rv_fin);
        ok = false;
    }

    dlclose(lib);
    free_input(&input);

    if (!ok) {
        report_pkcs11_error(&err);
        return 1;
    }

    return write_all(STDOUT_FILENO, sig_buf, sig_len) ? 0 : 1;
}
