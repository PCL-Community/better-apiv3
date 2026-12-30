/*
 * Mock PKCS #11 v3.2 shared library for testing and benchmarking pkcs11.
 * Mirrors every assertion from the original test harness plus PKCS #11 v3.0
 * C_GetInterface and large-payload / benchmark modes.
 */

#include "../src/pkcs11.h"

#include <stdatomic.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const char HEAD[] = "DSSEv1 42 application/vnd.apiv3.channel-head.v1+json 2 {}";
static const char POLICY[] = "DSSEv1 44 application/vnd.apiv3.channel-policy.v1+json 2 {}";

static atomic_bool g_open = false;
static atomic_bool g_login = false;
static atomic_bool g_ml = false;
static atomic_bool g_ed = false;
static atomic_bool g_found = false;
static atomic_bool g_signed = false;
static atomic_bool g_used_interface = false;

static void fail_assert(const char *msg) {
    fprintf(stderr, "mock_pkcs11 assertion failed: %s\n", msg);
    abort();
}

#define MUST(cond)                 \
    do {                           \
        if (!(cond)) {             \
            fail_assert(#cond);    \
        }                          \
    } while (0)

static bool mode(const char *name) {
    const char *env = getenv("TEST_CASE");
    if (!env) {
        env = "success";
    }
    return strcmp(env, name) == 0;
}

static bool is_large_or_bench(void) {
    return mode("large") || mode("bench") || mode("interface");
}

static CK_RV mock_initialize(CK_VOID_PTR pInitArgs) {
    (void)pInitArgs;
    if (mode("bad-frame")) {
        fail_assert("malformed frame reached C_Initialize");
    }
    return CKR_OK;
}

static CK_RV mock_finalize(CK_VOID_PTR pReserved) {
    (void)pReserved;
    MUST(!atomic_load(&g_open) && !atomic_load(&g_login));
    bool expect_signed = mode("success") || mode("short") || mode("logout")
        || mode("feed") || mode("archive") || is_large_or_bench();
    MUST(atomic_load(&g_signed) == expect_signed);
    if (mode("interface")) {
        MUST(atomic_load(&g_used_interface));
    }
    return CKR_OK;
}

static CK_RV mock_get_slot_list(
    CK_BBOOL tokenPresent,
    CK_SLOT_ID_PTR pSlotList,
    CK_ULONG_PTR pulCount
) {
    MUST(tokenPresent == CK_TRUE);
    *pulCount = mode("duplicate-token") ? 2UL : 1UL;
    if (pSlotList != NULL) {
        pSlotList[0] = 3UL;
        if (*pulCount == 2UL) {
            pSlotList[1] = 4UL;
        }
    }
    return CKR_OK;
}

static CK_RV mock_get_token_info(CK_SLOT_ID slotID, CK_TOKEN_INFO_PTR pInfo) {
    (void)slotID;
    memset(pInfo, 0, sizeof(*pInfo));
    memcpy(pInfo->serialNumber, "DEMO            ", 16);
    return CKR_OK;
}

static CK_RV mock_get_mechanism_info(
    CK_SLOT_ID slotID,
    CK_MECHANISM_TYPE type,
    CK_MECHANISM_INFO_PTR pInfo
) {
    MUST(slotID == 3UL);
    MUST(type == CKM_ML_DSA || type == CKM_SHA512_RSA_PKCS_PSS || type == CKM_EDDSA);
    atomic_store(&g_ml, type == CKM_ML_DSA);
    atomic_store(&g_ed, type == CKM_EDDSA);
    memset(pInfo, 0, sizeof(*pInfo));
    pInfo->flags = mode("software") ? CKF_SIGN : (CKF_SIGN | CKF_HW);
    return CKR_OK;
}

static CK_RV mock_open_session(
    CK_SLOT_ID slotID,
    CK_FLAGS flags,
    CK_VOID_PTR pApplication,
    CK_NOTIFY Notify,
    CK_SESSION_HANDLE_PTR phSession
) {
    (void)pApplication;
    (void)Notify;
    MUST(slotID == 3UL && flags == CKF_SERIAL_SESSION && !mode("software"));
    atomic_store(&g_open, true);
    *phSession = 22UL;
    return CKR_OK;
}

static CK_RV mock_close_session(CK_SESSION_HANDLE hSession) {
    MUST(hSession == 22UL && atomic_exchange(&g_open, false) && !atomic_load(&g_login));
    return CKR_OK;
}

static CK_RV mock_login(
    CK_SESSION_HANDLE hSession,
    CK_USER_TYPE userType,
    CK_UTF8CHAR_PTR pPin,
    CK_ULONG ulPinLen
) {
    MUST(hSession == 22UL && userType == CKU_USER && !mode("unsafe-pin"));
    MUST(ulPinLen == 8UL && memcmp(pPin, "test-pin", 8) == 0);
    if (mode("login")) {
        return CKR_PIN_INCORRECT;
    }
    atomic_store(&g_login, true);
    return CKR_OK;
}

static CK_RV mock_logout(CK_SESSION_HANDLE hSession) {
    (void)hSession;
    MUST(atomic_exchange(&g_login, false));
    if (mode("logout")) {
        return CKR_DEVICE_ERROR;
    }
    return CKR_OK;
}

static const CK_ATTRIBUTE *find_attr(const CK_ATTRIBUTE *attrs, CK_ULONG n, CK_ATTRIBUTE_TYPE t) {
    for (CK_ULONG i = 0; i < n; i++) {
        if (attrs[i].type == t) {
            return &attrs[i];
        }
    }
    fail_assert("missing expected attribute in template");
    return NULL;
}

static CK_RV mock_find_objects_init(
    CK_SESSION_HANDLE hSession,
    CK_ATTRIBUTE_PTR pTemplate,
    CK_ULONG ulCount
) {
    (void)hSession;
    bool ml = atomic_load(&g_ml);
    bool ed = atomic_load(&g_ed);
    MUST(ulCount == (ml ? 6UL : 5UL));

    const CK_ATTRIBUTE *a_class = find_attr(pTemplate, ulCount, CKA_CLASS);
    const CK_ATTRIBUTE *a_token = find_attr(pTemplate, ulCount, CKA_TOKEN);
    const CK_ATTRIBUTE *a_priv = find_attr(pTemplate, ulCount, CKA_PRIVATE);
    const CK_ATTRIBUTE *a_ktype = find_attr(pTemplate, ulCount, CKA_KEY_TYPE);
    const CK_ATTRIBUTE *a_id = find_attr(pTemplate, ulCount, CKA_ID);

    MUST(*(const CK_ULONG *)a_class->pValue == CKO_PRIVATE_KEY);
    MUST(*(const CK_BBOOL *)a_token->pValue == CK_TRUE);
    MUST(*(const CK_BBOOL *)a_priv->pValue == CK_TRUE);
    CK_KEY_TYPE expect_ktype = ml ? CKK_ML_DSA : (ed ? CKK_EC_EDWARDS : CKK_RSA);
    MUST(*(const CK_ULONG *)a_ktype->pValue == expect_ktype);
    const uint8_t expect_id[2] = { 0x04, 0xaf };
    MUST(a_id->ulValueLen == 2UL && memcmp(a_id->pValue, expect_id, 2) == 0);

    if (ml) {
        const CK_ATTRIBUTE *a_ps = find_attr(pTemplate, ulCount, CKA_PARAMETER_SET);
        MUST(*(const CK_ULONG *)a_ps->pValue == CKP_ML_DSA_87);
    }
    return CKR_OK;
}

static CK_RV mock_find_objects(
    CK_SESSION_HANDLE hSession,
    CK_OBJECT_HANDLE_PTR phObject,
    CK_ULONG ulMaxObjectCount,
    CK_ULONG_PTR pulObjectCount
) {
    (void)hSession;
    MUST(ulMaxObjectCount == 1UL);
    bool prev = atomic_exchange(&g_found, true);
    *pulObjectCount = (!prev || mode("duplicate-key")) ? 1UL : 0UL;
    *phObject = 42UL;
    return CKR_OK;
}

static CK_RV mock_find_objects_final(CK_SESSION_HANDLE hSession) {
    (void)hSession;
    if (mode("search-error")) {
        return CKR_DEVICE_ERROR;
    }
    return CKR_OK;
}

static CK_RV mock_get_attribute_value(
    CK_SESSION_HANDLE hSession,
    CK_OBJECT_HANDLE hObject,
    CK_ATTRIBUTE_PTR pTemplate,
    CK_ULONG ulCount
) {
    (void)hSession;
    MUST(hObject == 42UL && ulCount == 5UL && !mode("search-error"));
    for (CK_ULONG i = 0; i < ulCount; i++) {
        MUST(pTemplate[i].ulValueLen == 1UL);
        *(CK_BBOOL *)pTemplate[i].pValue =
            (pTemplate[i].type != CKA_EXTRACTABLE || mode("extractable")) ? CK_TRUE : CK_FALSE;
        if (mode("missing-flag") && pTemplate[i].type == CKA_NEVER_EXTRACTABLE) {
            pTemplate[i].ulValueLen = CK_UNAVAILABLE_INFORMATION;
        }
    }
    return CKR_OK;
}

static CK_RV mock_sign_init(
    CK_SESSION_HANDLE hSession,
    CK_MECHANISM_PTR pMechanism,
    CK_OBJECT_HANDLE hKey
) {
    (void)hSession;
    MUST(hKey == 42UL && atomic_load(&g_login));
    if (atomic_load(&g_ed)) {
        MUST(pMechanism->mechanism == CKM_EDDSA);
        MUST(pMechanism->pParameter == NULL && pMechanism->ulParameterLen == 0UL);
    } else if (atomic_load(&g_ml)) {
        MUST(pMechanism->mechanism == 0x1DUL);
        if (mode("feed")) {
            MUST(pMechanism->pParameter != NULL
                 && pMechanism->ulParameterLen == sizeof(CK_SIGN_ADDITIONAL_CONTEXT));
            const CK_SIGN_ADDITIONAL_CONTEXT *ctx =
                (const CK_SIGN_ADDITIONAL_CONTEXT *)pMechanism->pParameter;
            MUST(ctx->hedgeVariant == CKH_HEDGE_PREFERRED);
            MUST(ctx->ulContextLen == 16UL
                 && memcmp(ctx->pContext, "apiv3-sparkle-v1", 16) == 0);
        } else {
            MUST(pMechanism->pParameter == NULL && pMechanism->ulParameterLen == 0UL);
        }
    } else {
        MUST(pMechanism->mechanism == 0x45UL);
        MUST(pMechanism->ulParameterLen == sizeof(CK_RSA_PKCS_PSS_PARAMS));
        const CK_RSA_PKCS_PSS_PARAMS *pss =
            (const CK_RSA_PKCS_PSS_PARAMS *)pMechanism->pParameter;
        MUST(pss->hashAlg == CKM_SHA512 && pss->mgf == CKG_MGF1_SHA512 && pss->sLen == 64UL);
    }
    return CKR_OK;
}

static CK_RV mock_sign(
    CK_SESSION_HANDLE hSession,
    CK_BYTE_PTR pData,
    CK_ULONG ulDataLen,
    CK_BYTE_PTR pSignature,
    CK_ULONG_PTR pulSignatureLen
) {
    (void)hSession;
    bool ml = atomic_load(&g_ml);
    bool ed = atomic_load(&g_ed);

    if (!is_large_or_bench()) {
        if (ed) {
            MUST(ulDataLen == 8UL && memcmp(pData, "PK\x03\x04test", 8) == 0);
        } else if (mode("feed") && ml) {
            const char *expect = "<?xml version=\"1.0\"?>";
            MUST(ulDataLen == strlen(expect) && memcmp(pData, expect, ulDataLen) == 0);
        } else if (mode("feed")) {
            const char expect[] = "apiv3-sparkle-v1\0<?xml version=\"1.0\"?>";
            MUST(ulDataLen == sizeof(expect) - 1UL && memcmp(pData, expect, ulDataLen) == 0);
        } else if (ml) {
            MUST(ulDataLen == sizeof(HEAD) - 1UL && memcmp(pData, HEAD, ulDataLen) == 0);
        } else {
            MUST(ulDataLen == sizeof(POLICY) - 1UL && memcmp(pData, POLICY, ulDataLen) == 0);
        }
    } else {
        MUST(ulDataLen > 0UL && pData != NULL);
        /* Touch first and last byte to ensure mmap/buffer pages are valid and readable. */
        volatile uint8_t sink = pData[0] ^ pData[ulDataLen - 1UL];
        (void)sink;
    }

    if (pSignature == NULL) {
        *pulSignatureLen = ml ? 4627UL : (ed ? 64UL : 512UL);
    } else {
        MUST(!atomic_exchange(&g_signed, true));
        if (mode("short")) {
            *pulSignatureLen -= 1UL;
        }
        memset(pSignature, 1, (size_t)*pulSignatureLen);
    }
    return CKR_OK;
}

static CK_FUNCTION_LIST g_funcs = {
    .version = { 2, 40 },
    .C_Initialize = mock_initialize,
    .C_Finalize = mock_finalize,
    .C_GetSlotList = mock_get_slot_list,
    .C_GetTokenInfo = mock_get_token_info,
    .C_GetMechanismInfo = mock_get_mechanism_info,
    .C_OpenSession = mock_open_session,
    .C_CloseSession = mock_close_session,
    .C_Login = mock_login,
    .C_Logout = mock_logout,
    .C_GetAttributeValue = mock_get_attribute_value,
    .C_FindObjectsInit = mock_find_objects_init,
    .C_FindObjects = mock_find_objects,
    .C_FindObjectsFinal = mock_find_objects_final,
    .C_SignInit = mock_sign_init,
    .C_Sign = mock_sign,
};

static CK_UTF8CHAR g_iface_name[] = "PKCS 11";
static CK_INTERFACE g_interface = {
    .pInterfaceName = g_iface_name,
    .pFunctionList = &g_funcs,
    .flags = 0UL,
};

__attribute__((visibility("default")))
CK_RV C_GetInterface(
    CK_UTF8CHAR_PTR pInterfaceName,
    CK_VERSION *pVersion,
    CK_INTERFACE_PTR_PTR ppInterface,
    CK_FLAGS flags
) {
    (void)pInterfaceName;
    (void)pVersion;
    (void)flags;
    if (!mode("interface")) {
        /* Force fallback to C_GetFunctionList for standard tests. */
        return CKR_FUNCTION_NOT_SUPPORTED;
    }
    atomic_store(&g_used_interface, true);
    *ppInterface = &g_interface;
    return CKR_OK;
}

__attribute__((visibility("default")))
CK_RV C_GetFunctionList(CK_FUNCTION_LIST_PTR_PTR ppFunctionList) {
    if (mode("interface")) {
        fail_assert("C_GetFunctionList called when C_GetInterface succeeded");
    }
    *ppFunctionList = &g_funcs;
    return CKR_OK;
}
