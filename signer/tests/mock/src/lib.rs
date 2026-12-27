use cryptoki_sys::*;
use std::{
    env,
    ffi::c_void,
    ptr, slice,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        LazyLock,
    },
};

pub const HEAD: &[u8] = b"DSSEv1 42 application/vnd.apiv3.channel-head.v1+json 2 {}";
pub const POLICY: &[u8] = b"DSSEv1 44 application/vnd.apiv3.channel-policy.v1+json 2 {}";

static OPEN: AtomicBool = AtomicBool::new(false);
static LOGIN: AtomicBool = AtomicBool::new(false);
static ML: AtomicBool = AtomicBool::new(false);
static ED: AtomicBool = AtomicBool::new(false);
static FOUND: AtomicBool = AtomicBool::new(false);
static SIGNED: AtomicBool = AtomicBool::new(false);

fn mode(name: &str) -> bool {
    env::var("TEST_CASE").as_deref().unwrap_or("success") == name
}

#[no_mangle]
unsafe extern "C" fn C_GetFunctionList(output: *mut *mut CK_FUNCTION_LIST) -> CK_RV {
    static TABLE: LazyLock<CK_FUNCTION_LIST> = LazyLock::new(|| CK_FUNCTION_LIST {
        version: CK_VERSION {
            major: 2,
            minor: 40,
        },
        C_Initialize: Some(initialize),
        C_Finalize: Some(finalize),
        C_GetSlotList: Some(slots),
        C_GetTokenInfo: Some(token),
        C_GetMechanismInfo: Some(mechanism),
        C_OpenSession: Some(open),
        C_CloseSession: Some(close),
        C_Login: Some(login),
        C_Logout: Some(logout),
        C_FindObjectsInit: Some(find_init),
        C_FindObjects: Some(find),
        C_FindObjectsFinal: Some(find_final),
        C_GetAttributeValue: Some(attributes),
        C_SignInit: Some(sign_init),
        C_Sign: Some(sign),
        ..Default::default()
    });
    *output = ptr::from_ref(&*TABLE).cast_mut();
    CKR_OK
}

unsafe extern "C" fn initialize(_: *mut c_void) -> CK_RV {
    CKR_OK
}

unsafe extern "C" fn finalize(_: *mut c_void) -> CK_RV {
    assert!(!OPEN.load(SeqCst) && !LOGIN.load(SeqCst));
    assert_eq!(
        SIGNED.load(SeqCst),
        mode("success") || mode("short") || mode("logout") || mode("feed") || mode("archive")
    );
    CKR_OK
}

unsafe extern "C" fn slots(present: CK_BBOOL, ids: *mut CK_SLOT_ID, count: *mut CK_ULONG) -> CK_RV {
    assert_eq!(present, CK_TRUE);
    *count = if mode("duplicate-token") { 2 } else { 1 };
    if !ids.is_null() {
        *ids = 3;
        if *count == 2 {
            *ids.add(1) = 4;
        }
    }
    CKR_OK
}

unsafe extern "C" fn token(_: CK_SLOT_ID, info: *mut CK_TOKEN_INFO) -> CK_RV {
    (*info).serialNumber = *b"DEMO            ";
    CKR_OK
}

unsafe extern "C" fn mechanism(
    slot: CK_SLOT_ID,
    kind: CK_MECHANISM_TYPE,
    info: *mut CK_MECHANISM_INFO,
) -> CK_RV {
    assert_eq!(slot, 3);
    assert!(matches!(
        kind,
        CKM_ML_DSA | CKM_SHA512_RSA_PKCS_PSS | CKM_EDDSA
    ));
    ML.store(kind == CKM_ML_DSA, SeqCst);
    ED.store(kind == CKM_EDDSA, SeqCst);
    (*info).flags = if mode("software") {
        CKF_SIGN
    } else {
        CKF_SIGN | CKF_HW
    };
    CKR_OK
}

unsafe extern "C" fn open(
    slot: CK_SLOT_ID,
    flags: CK_FLAGS,
    _: *mut c_void,
    _: CK_NOTIFY,
    session: *mut CK_SESSION_HANDLE,
) -> CK_RV {
    assert!(slot == 3 && flags == CKF_SERIAL_SESSION && !mode("software"));
    OPEN.store(true, SeqCst);
    *session = 22;
    CKR_OK
}

unsafe extern "C" fn close(session: CK_SESSION_HANDLE) -> CK_RV {
    assert!(session == 22 && OPEN.swap(false, SeqCst) && !LOGIN.load(SeqCst));
    CKR_OK
}

unsafe extern "C" fn login(
    session: CK_SESSION_HANDLE,
    user: CK_USER_TYPE,
    pin: *mut CK_BYTE,
    size: CK_ULONG,
) -> CK_RV {
    assert!(session == 22 && user == CKU_USER && !mode("unsafe-pin"));
    assert_eq!(slice::from_raw_parts(pin, size as usize), b"test-pin");
    if mode("login") {
        return CKR_PIN_INCORRECT;
    }
    LOGIN.store(true, SeqCst);
    CKR_OK
}

unsafe extern "C" fn logout(_: CK_SESSION_HANDLE) -> CK_RV {
    assert!(LOGIN.swap(false, SeqCst));
    if mode("logout") {
        CKR_DEVICE_ERROR
    } else {
        CKR_OK
    }
}

unsafe extern "C" fn find_init(
    _: CK_SESSION_HANDLE,
    template: *mut CK_ATTRIBUTE,
    n: CK_ULONG,
) -> CK_RV {
    let ml = ML.load(SeqCst);
    assert_eq!(n, if ml { 6 } else { 5 });
    let attrs = slice::from_raw_parts(template, n as usize);
    let value = |kind| attrs.iter().find(|attr| attr.type_ == kind).unwrap().pValue;
    assert_eq!(*value(CKA_CLASS).cast::<CK_ULONG>(), CKO_PRIVATE_KEY);
    assert_eq!(*value(CKA_TOKEN).cast::<u8>(), CK_TRUE);
    assert_eq!(*value(CKA_PRIVATE).cast::<u8>(), CK_TRUE);
    assert_eq!(
        *value(CKA_KEY_TYPE).cast::<CK_ULONG>(),
        if ml {
            CKK_ML_DSA
        } else if ED.load(SeqCst) {
            CKK_EC_EDWARDS
        } else {
            CKK_RSA
        }
    );
    assert_eq!(
        slice::from_raw_parts(value(CKA_ID).cast::<u8>(), 2),
        &[4, 175]
    );
    if ml {
        assert_eq!(*value(CKA_PARAMETER_SET).cast::<CK_ULONG>(), CKP_ML_DSA_87);
    }
    CKR_OK
}

unsafe extern "C" fn find(
    _: CK_SESSION_HANDLE,
    key: *mut CK_OBJECT_HANDLE,
    max: CK_ULONG,
    count: *mut CK_ULONG,
) -> CK_RV {
    assert_eq!(max, 1);
    *count = CK_ULONG::from(!FOUND.swap(true, SeqCst) || mode("duplicate-key"));
    *key = 42;
    CKR_OK
}

unsafe extern "C" fn find_final(_: CK_SESSION_HANDLE) -> CK_RV {
    if mode("search-error") {
        CKR_DEVICE_ERROR
    } else {
        CKR_OK
    }
}

unsafe extern "C" fn attributes(
    _: CK_SESSION_HANDLE,
    key: CK_OBJECT_HANDLE,
    template: *mut CK_ATTRIBUTE,
    n: CK_ULONG,
) -> CK_RV {
    assert!(key == 42 && n == 5 && !mode("search-error"));
    for attr in slice::from_raw_parts_mut(template, n as usize) {
        assert_eq!(attr.ulValueLen, 1);
        *attr.pValue.cast::<u8>() = u8::from(attr.type_ != CKA_EXTRACTABLE || mode("extractable"));
        if mode("missing-flag") && attr.type_ == CKA_NEVER_EXTRACTABLE {
            attr.ulValueLen = CK_UNAVAILABLE_INFORMATION;
        }
    }
    CKR_OK
}

unsafe extern "C" fn sign_init(
    _: CK_SESSION_HANDLE,
    params: *mut CK_MECHANISM,
    key: CK_OBJECT_HANDLE,
) -> CK_RV {
    assert!(key == 42 && LOGIN.load(SeqCst));
    let raw = *params;
    if ED.load(SeqCst) {
        assert_eq!(raw.mechanism, CKM_EDDSA);
        assert!(raw.pParameter.is_null() && raw.ulParameterLen == 0);
    } else if ML.load(SeqCst) {
        assert_eq!(raw.mechanism, 0x1d);
        if mode("feed") {
            let ctx = *raw.pParameter.cast::<CK_SIGN_ADDITIONAL_CONTEXT>();
            assert_eq!(
                slice::from_raw_parts(ctx.pContext, ctx.ulContextLen as usize),
                b"apiv3-sparkle-v1"
            );
        } else {
            assert!(raw.pParameter.is_null() && raw.ulParameterLen == 0);
        }
    } else {
        assert_eq!(raw.mechanism, 0x45);
        assert_eq!(
            raw.ulParameterLen as usize,
            size_of::<CK_RSA_PKCS_PSS_PARAMS>()
        );
        let pss = *raw.pParameter.cast::<CK_RSA_PKCS_PSS_PARAMS>();
        assert_eq!(
            (pss.hashAlg, pss.mgf, pss.sLen),
            (CKM_SHA512, CKG_MGF1_SHA512, 64)
        );
    }
    CKR_OK
}

unsafe extern "C" fn sign(
    _: CK_SESSION_HANDLE,
    input: *mut CK_BYTE,
    n: CK_ULONG,
    out: *mut CK_BYTE,
    len: *mut CK_ULONG,
) -> CK_RV {
    let ml = ML.load(SeqCst);
    assert_eq!(
        slice::from_raw_parts(input, n as usize),
        if ED.load(SeqCst) {
            b"PK\x03\x04test".as_slice()
        } else if mode("feed") && ml {
            b"<?xml version=\"1.0\"?>".as_slice()
        } else if mode("feed") {
            b"apiv3-sparkle-v1\0<?xml version=\"1.0\"?>".as_slice()
        } else if ml {
            HEAD
        } else {
            POLICY
        }
    );
    if out.is_null() {
        *len = if ml {
            4627
        } else if ED.load(SeqCst) {
            64
        } else {
            512
        };
    } else {
        assert!(!SIGNED.swap(true, SeqCst));
        if mode("short") {
            *len -= 1;
        }
        ptr::write_bytes(out, 1, *len as usize);
    }
    CKR_OK
}
