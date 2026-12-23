//! The keys for signing of a project, for every program that knows PKCS #11:
//! jarsigner, osslsigncode, OpenSSL, GnuTLS and many more. Private keys stay on
//! the server. This module only asks for signatures.
//!
//! It shows one slot with one token. Every key is there as a private key, a
//! public key and its certificate, all with the same id and the name of the key.
#![allow(non_snake_case, clippy::missing_safety_doc)]

mod objects;
mod signing;

use std::{
    collections::HashMap,
    panic::{AssertUnwindSafe, catch_unwind},
    process,
    ptr::{addr_of, addr_of_mut},
    slice,
    sync::{Mutex, MutexGuard},
};

use cryptoki_sys::*;
use hirz_core::{Helper, Key, Problem};
use objects::{Object, objects_of};
use signing::Signing;

const SLOT: CK_SLOT_ID = 0;

#[derive(Default)]
struct Session {
    /// What a search has found and not told yet.
    found: Option<Vec<CK_OBJECT_HANDLE>>,
    signing: Option<Signing>,
}
#[derive(Default)]
struct Library {
    /// A program that forks takes a copy of all this along. The copy is worth nothing.
    process: u32,
    helper: Option<Helper>,
    keys: Vec<Key>,
    objects: Option<Vec<Object>>,
    sessions: HashMap<CK_SESSION_HANDLE, Session>,
    last: CK_SESSION_HANDLE,
}
static LIBRARY: Mutex<Option<Library>> = Mutex::new(None);

impl Library {
    fn helper(&mut self) -> Result<&mut Helper, CK_RV> {
        if self.helper.is_none() {
            self.helper = Some(Helper::start().map_err(told)?);
        }
        self.helper.as_mut().ok_or(CKR_GENERAL_ERROR)
    }
    /// They are asked for once. A program that signs does not live long.
    fn objects(&mut self) -> Result<&[Object], CK_RV> {
        if self.objects.is_none() {
            self.keys = self.helper()?.keys().map_err(told)?;
            self.objects = Some(objects_of(&self.keys));
        }
        self.objects.as_deref().ok_or(CKR_GENERAL_ERROR)
    }
    fn session(&mut self, handle: CK_SESSION_HANDLE) -> Result<&mut Session, CK_RV> {
        self.sessions.get_mut(&handle).ok_or(CKR_SESSION_HANDLE_INVALID)
    }
}
/// The number is all that a program gets, so the words go to its errors.
fn told(problem: Problem) -> CK_RV {
    problem.tell();
    match problem.code.as_str() {
        "approval_needed" | "not_allowed" | "forbidden" => CKR_FUNCTION_REJECTED,
        _ => CKR_DEVICE_ERROR,
    }
}

fn lock() -> MutexGuard<'static, Option<Library>> {
    LIBRARY.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
/// Nothing may fall through to the program that called, least of all a panic.
fn safely(work: impl FnOnce() -> Result<(), CK_RV>) -> CK_RV {
    match catch_unwind(AssertUnwindSafe(work)) {
        Ok(Ok(())) => CKR_OK,
        Ok(Err(number)) => number,
        Err(_) => CKR_GENERAL_ERROR,
    }
}
fn with(work: impl FnOnce(&mut Library) -> Result<(), CK_RV>) -> CK_RV {
    safely(|| {
        let mut library = lock();
        let library = library.as_mut().filter(|one| one.process == process::id());
        work(library.ok_or(CKR_CRYPTOKI_NOT_INITIALIZED)?)
    })
}
fn there<T>(pointer: *mut T) -> Result<*mut T, CK_RV> {
    if pointer.is_null() { Err(CKR_ARGUMENTS_BAD) } else { Ok(pointer) }
}
unsafe fn bytes<'a>(pointer: *mut CK_BYTE, length: CK_ULONG) -> Result<&'a [u8], CK_RV> {
    match length as usize {
        0 => Ok(&[]),
        length => Ok(unsafe { slice::from_raw_parts(there(pointer)?, length) }),
    }
}
fn padded<const N: usize>(text: &str) -> [u8; N] {
    let mut made = [b' '; N];
    let length = text.len().min(N);
    made[..length].copy_from_slice(&text.as_bytes()[..length]);
    made
}
const VERSION: CK_VERSION = CK_VERSION { major: 0, minor: 1 };

unsafe extern "C" fn initialize(_: CK_VOID_PTR) -> CK_RV {
    safely(|| {
        let mut library = lock();
        let own = process::id();
        if let Some(old) = library.take() {
            if old.process == own {
                *library = Some(old);
                return Err(CKR_CRYPTOKI_ALREADY_INITIALIZED);
            }
            // It belongs to the program that this one was copied from, and so does its helper.
            std::mem::forget(old);
        }
        *library = Some(Library { process: own, ..Library::default() });
        Ok(())
    })
}
unsafe extern "C" fn finalize(reserved: CK_VOID_PTR) -> CK_RV {
    safely(|| {
        if !reserved.is_null() {
            return Err(CKR_ARGUMENTS_BAD);
        }
        let mut library = lock();
        match library.take() {
            Some(old) if old.process == process::id() => Ok(()),
            Some(old) => {
                std::mem::forget(old);
                Err(CKR_CRYPTOKI_NOT_INITIALIZED)
            }
            None => Err(CKR_CRYPTOKI_NOT_INITIALIZED),
        }
    })
}
unsafe extern "C" fn get_info(to: *mut CK_INFO) -> CK_RV {
    with(|_| {
        let info = CK_INFO {
            cryptokiVersion: CK_VERSION { major: 2, minor: 40 },
            manufacturerID: padded("Hirz"),
            flags: 0,
            libraryDescription: padded("Keys that stay on the server"),
            libraryVersion: VERSION,
        };
        unsafe { there(to)?.write_unaligned(info) };
        Ok(())
    })
}
unsafe extern "C" fn get_slot_list(_: CK_BBOOL, to: *mut CK_SLOT_ID, count: *mut CK_ULONG) -> CK_RV {
    with(|_| {
        let count = there(count)?;
        let room = unsafe { count.read_unaligned() };
        unsafe { count.write_unaligned(1) };
        if to.is_null() {
            return Ok(());
        }
        if room < 1 {
            return Err(CKR_BUFFER_TOO_SMALL);
        }
        unsafe { to.write_unaligned(SLOT) };
        Ok(())
    })
}
fn own(slot: CK_SLOT_ID) -> Result<(), CK_RV> {
    if slot == SLOT { Ok(()) } else { Err(CKR_SLOT_ID_INVALID) }
}
unsafe extern "C" fn get_slot_info(slot: CK_SLOT_ID, to: *mut CK_SLOT_INFO) -> CK_RV {
    with(|_| {
        own(slot)?;
        let info = CK_SLOT_INFO {
            slotDescription: padded("Hirz"),
            manufacturerID: padded("Hirz"),
            flags: CKF_TOKEN_PRESENT,
            hardwareVersion: VERSION,
            firmwareVersion: VERSION,
        };
        unsafe { there(to)?.write_unaligned(info) };
        Ok(())
    })
}
unsafe extern "C" fn get_token_info(slot: CK_SLOT_ID, to: *mut CK_TOKEN_INFO) -> CK_RV {
    with(|library| {
        own(slot)?;
        let unknown = CK_UNAVAILABLE_INFORMATION;
        let info = CK_TOKEN_INFO {
            label: padded("Hirz"),
            manufacturerID: padded("Hirz"),
            model: padded("Hirz"),
            serialNumber: padded("1"),
            // Whoever is signed in to the command line is signed in here, so there is no PIN.
            flags: CKF_TOKEN_INITIALIZED | CKF_WRITE_PROTECTED,
            ulMaxSessionCount: CK_EFFECTIVELY_INFINITE,
            ulSessionCount: library.sessions.len() as CK_ULONG,
            ulMaxRwSessionCount: CK_EFFECTIVELY_INFINITE,
            ulRwSessionCount: 0,
            ulMaxPinLen: 255,
            ulMinPinLen: 0,
            ulTotalPublicMemory: unknown,
            ulFreePublicMemory: unknown,
            ulTotalPrivateMemory: unknown,
            ulFreePrivateMemory: unknown,
            hardwareVersion: VERSION,
            firmwareVersion: VERSION,
            utcTime: [0; 16],
        };
        unsafe { there(to)?.write_unaligned(info) };
        Ok(())
    })
}
unsafe extern "C" fn get_mechanism_list(slot: CK_SLOT_ID, to: *mut CK_MECHANISM_TYPE, count: *mut CK_ULONG) -> CK_RV {
    with(|_| {
        own(slot)?;
        let count = there(count)?;
        let all = signing::MECHANISMS;
        let room = unsafe { count.read_unaligned() } as usize;
        unsafe { count.write_unaligned(all.len() as CK_ULONG) };
        if to.is_null() {
            return Ok(());
        }
        if room < all.len() {
            return Err(CKR_BUFFER_TOO_SMALL);
        }
        for (at, (mechanism, _)) in all.iter().enumerate() {
            unsafe { to.add(at).write_unaligned(*mechanism) };
        }
        Ok(())
    })
}
unsafe extern "C" fn get_mechanism_info(
    slot: CK_SLOT_ID,
    mechanism: CK_MECHANISM_TYPE,
    to: *mut CK_MECHANISM_INFO,
) -> CK_RV {
    with(|_| {
        own(slot)?;
        let info = signing::mechanism_info(mechanism).ok_or(CKR_MECHANISM_INVALID)?;
        unsafe { there(to)?.write_unaligned(info) };
        Ok(())
    })
}

unsafe extern "C" fn open_session(
    slot: CK_SLOT_ID,
    flags: CK_FLAGS,
    _: CK_VOID_PTR,
    _: CK_NOTIFY,
    to: *mut CK_SESSION_HANDLE,
) -> CK_RV {
    with(|library| {
        own(slot)?;
        let to = there(to)?;
        if flags & CKF_SERIAL_SESSION == 0 {
            return Err(CKR_SESSION_PARALLEL_NOT_SUPPORTED);
        }
        if flags & CKF_RW_SESSION != 0 {
            return Err(CKR_TOKEN_WRITE_PROTECTED);
        }
        library.last += 1;
        library.sessions.insert(library.last, Session::default());
        unsafe { to.write_unaligned(library.last) };
        Ok(())
    })
}
unsafe extern "C" fn close_session(session: CK_SESSION_HANDLE) -> CK_RV {
    with(|library| library.sessions.remove(&session).map(drop).ok_or(CKR_SESSION_HANDLE_INVALID))
}
unsafe extern "C" fn close_all_sessions(slot: CK_SLOT_ID) -> CK_RV {
    with(|library| {
        own(slot)?;
        library.sessions.clear();
        Ok(())
    })
}
unsafe extern "C" fn get_session_info(session: CK_SESSION_HANDLE, to: *mut CK_SESSION_INFO) -> CK_RV {
    with(|library| {
        library.session(session)?;
        let info =
            CK_SESSION_INFO { slotID: SLOT, state: CKS_RO_USER_FUNCTIONS, flags: CKF_SERIAL_SESSION, ulDeviceError: 0 };
        unsafe { there(to)?.write_unaligned(info) };
        Ok(())
    })
}
/// Some programs insist on a PIN. Any will do.
unsafe extern "C" fn login(session: CK_SESSION_HANDLE, _: CK_USER_TYPE, _: *mut CK_UTF8CHAR, _: CK_ULONG) -> CK_RV {
    with(|library| library.session(session).map(drop))
}
unsafe extern "C" fn logout(session: CK_SESSION_HANDLE) -> CK_RV {
    with(|library| library.session(session).map(drop))
}

unsafe extern "C" fn get_attribute_value(
    session: CK_SESSION_HANDLE,
    object: CK_OBJECT_HANDLE,
    template: *mut CK_ATTRIBUTE,
    count: CK_ULONG,
) -> CK_RV {
    with(|library| {
        library.session(session)?;
        let objects = library.objects()?;
        let object =
            (object as usize).checked_sub(1).and_then(|at| objects.get(at)).ok_or(CKR_OBJECT_HANDLE_INVALID)?;
        let mut worst = Ok(());
        for at in 0..count as usize {
            let one = unsafe { there(template)?.add(at) };
            let (kind, to, room) = unsafe {
                let one = one.read_unaligned();
                (one.type_, one.pValue, one.ulValueLen)
            };
            let length = match object.get(kind) {
                Err(number) => {
                    worst = Err(number);
                    CK_UNAVAILABLE_INFORMATION
                }
                Ok(value) if to.is_null() => value.len() as CK_ULONG,
                Ok(value) if (room as usize) < value.len() => {
                    worst = Err(CKR_BUFFER_TOO_SMALL);
                    CK_UNAVAILABLE_INFORMATION
                }
                Ok(value) => {
                    unsafe { to.cast::<u8>().copy_from_nonoverlapping(value.as_ptr(), value.len()) };
                    value.len() as CK_ULONG
                }
            };
            unsafe { addr_of_mut!((*one).ulValueLen).write_unaligned(length) };
        }
        worst
    })
}
unsafe extern "C" fn find_objects_init(
    session: CK_SESSION_HANDLE,
    template: *mut CK_ATTRIBUTE,
    count: CK_ULONG,
) -> CK_RV {
    with(|library| {
        if library.session(session)?.found.is_some() {
            return Err(CKR_OPERATION_ACTIVE);
        }
        let mut wanted = Vec::new();
        for at in 0..count as usize {
            let one = unsafe { there(template)?.add(at).read_unaligned() };
            wanted.push((one.type_, unsafe { bytes(one.pValue.cast(), one.ulValueLen)? }));
        }
        let objects = library.objects()?;
        let fits = |object: &Object| wanted.iter().all(|(kind, value)| object.get(*kind) == Ok(*value));
        let found = (1..).zip(objects).filter(|(_, object)| fits(object)).map(|(handle, _)| handle).collect();
        library.session(session)?.found = Some(found);
        Ok(())
    })
}
unsafe extern "C" fn find_objects(
    session: CK_SESSION_HANDLE,
    to: *mut CK_OBJECT_HANDLE,
    most: CK_ULONG,
    count: *mut CK_ULONG,
) -> CK_RV {
    with(|library| {
        let found = library.session(session)?.found.as_mut().ok_or(CKR_OPERATION_NOT_INITIALIZED)?;
        let (to, count) = (there(to)?, there(count)?);
        let now = found.len().min(most as usize);
        for (at, handle) in found.drain(..now).enumerate() {
            unsafe { to.add(at).write_unaligned(handle) };
        }
        unsafe { count.write_unaligned(now as CK_ULONG) };
        Ok(())
    })
}
unsafe extern "C" fn find_objects_final(session: CK_SESSION_HANDLE) -> CK_RV {
    with(|library| library.session(session)?.found.take().map(drop).ok_or(CKR_OPERATION_NOT_INITIALIZED))
}

unsafe extern "C" fn sign_init(
    session: CK_SESSION_HANDLE,
    mechanism: *mut CK_MECHANISM,
    object: CK_OBJECT_HANDLE,
) -> CK_RV {
    with(|library| {
        let session_is_free = library.session(session)?.signing.is_none();
        if mechanism.is_null() {
            // Version 3 of PKCS #11 ends an operation this way.
            library.session(session)?.signing = None;
            return Ok(());
        }
        if !session_is_free {
            return Err(CKR_OPERATION_ACTIVE);
        }
        let objects = library.objects()?;
        let object = (object as usize).checked_sub(1).and_then(|at| objects.get(at));
        let key = object.and_then(Object::private_key).ok_or(CKR_KEY_HANDLE_INVALID)?;
        let mechanism = unsafe { mechanism.read_unaligned() };
        let signing = unsafe { Signing::start(key, &library.keys[key], &mechanism)? };
        library.session(session)?.signing = Some(signing);
        Ok(())
    })
}
/// Ends the operation, except when the program only wants to know how much room the signature needs.
fn finish(
    library: &mut Library,
    session: CK_SESSION_HANDLE,
    last: Option<&[u8]>,
    to: *mut CK_BYTE,
    length: *mut CK_ULONG,
) -> Result<(), CK_RV> {
    let size_at = |signing: &Signing, keys: &[Key]| keys[signing.key].signature_size();
    let signing = library.session(session)?.signing.take().ok_or(CKR_OPERATION_NOT_INITIALIZED)?;
    let length = there(length)?;
    let size = size_at(&signing, &library.keys);
    let room = unsafe { length.read_unaligned() } as usize;
    unsafe { length.write_unaligned(size as CK_ULONG) };
    if to.is_null() || room < size {
        library.session(session)?.signing = Some(signing);
        return if to.is_null() { Ok(()) } else { Err(CKR_BUFFER_TOO_SMALL) };
    }
    let key = library.keys[signing.key].clone();
    let (hash, content) = signing.finish(last)?;
    let made = library.helper()?.sign(&key, hash, &content).map_err(told)?;
    unsafe { to.copy_from_nonoverlapping(made.as_ptr(), made.len()) };
    Ok(())
}
unsafe extern "C" fn sign(
    session: CK_SESSION_HANDLE,
    data: *mut CK_BYTE,
    data_length: CK_ULONG,
    to: *mut CK_BYTE,
    length: *mut CK_ULONG,
) -> CK_RV {
    with(|library| finish(library, session, Some(unsafe { bytes(data, data_length)? }), to, length))
}
unsafe extern "C" fn sign_update(session: CK_SESSION_HANDLE, part: *mut CK_BYTE, length: CK_ULONG) -> CK_RV {
    with(|library| {
        let signing = library.session(session)?.signing.as_mut().ok_or(CKR_OPERATION_NOT_INITIALIZED)?;
        signing.add(unsafe { bytes(part, length)? })
    })
}
unsafe extern "C" fn sign_final(session: CK_SESSION_HANDLE, to: *mut CK_BYTE, length: *mut CK_ULONG) -> CK_RV {
    with(|library| finish(library, session, None, to, length))
}

/// Functions for what only the server does, or nobody.
macro_rules! none {
    ($($kind:ty),*) => {{
        unsafe extern "C" fn unsupported($(_: $kind),*) -> CK_RV {
            CKR_FUNCTION_NOT_SUPPORTED
        }
        Some(unsupported)
    }};
}
type Session_ = CK_SESSION_HANDLE;
type Object_ = CK_OBJECT_HANDLE;
type Long = CK_ULONG;
type Longs = *mut CK_ULONG;
type Bytes = *mut CK_BYTE;
type Text = *mut CK_UTF8CHAR;
type How = *mut CK_MECHANISM;
type Attributes = *mut CK_ATTRIBUTE;

static FUNCTIONS: CK_FUNCTION_LIST = CK_FUNCTION_LIST {
    version: CK_VERSION { major: 2, minor: 40 },
    C_Initialize: Some(initialize),
    C_Finalize: Some(finalize),
    C_GetInfo: Some(get_info),
    C_GetFunctionList: Some(C_GetFunctionList),
    C_GetSlotList: Some(get_slot_list),
    C_GetSlotInfo: Some(get_slot_info),
    C_GetTokenInfo: Some(get_token_info),
    C_GetMechanismList: Some(get_mechanism_list),
    C_GetMechanismInfo: Some(get_mechanism_info),
    C_InitToken: none!(CK_SLOT_ID, Text, Long, Text),
    C_InitPIN: none!(Session_, Text, Long),
    C_SetPIN: none!(Session_, Text, Long, Text, Long),
    C_OpenSession: Some(open_session),
    C_CloseSession: Some(close_session),
    C_CloseAllSessions: Some(close_all_sessions),
    C_GetSessionInfo: Some(get_session_info),
    C_GetOperationState: none!(Session_, Bytes, Longs),
    C_SetOperationState: none!(Session_, Bytes, Long, Object_, Object_),
    C_Login: Some(login),
    C_Logout: Some(logout),
    C_CreateObject: none!(Session_, Attributes, Long, *mut Object_),
    C_CopyObject: none!(Session_, Object_, Attributes, Long, *mut Object_),
    C_DestroyObject: none!(Session_, Object_),
    C_GetObjectSize: none!(Session_, Object_, Longs),
    C_GetAttributeValue: Some(get_attribute_value),
    C_SetAttributeValue: none!(Session_, Object_, Attributes, Long),
    C_FindObjectsInit: Some(find_objects_init),
    C_FindObjects: Some(find_objects),
    C_FindObjectsFinal: Some(find_objects_final),
    C_EncryptInit: none!(Session_, How, Object_),
    C_Encrypt: none!(Session_, Bytes, Long, Bytes, Longs),
    C_EncryptUpdate: none!(Session_, Bytes, Long, Bytes, Longs),
    C_EncryptFinal: none!(Session_, Bytes, Longs),
    C_DecryptInit: none!(Session_, How, Object_),
    C_Decrypt: none!(Session_, Bytes, Long, Bytes, Longs),
    C_DecryptUpdate: none!(Session_, Bytes, Long, Bytes, Longs),
    C_DecryptFinal: none!(Session_, Bytes, Longs),
    C_DigestInit: none!(Session_, How),
    C_Digest: none!(Session_, Bytes, Long, Bytes, Longs),
    C_DigestUpdate: none!(Session_, Bytes, Long),
    C_DigestKey: none!(Session_, Object_),
    C_DigestFinal: none!(Session_, Bytes, Longs),
    C_SignInit: Some(sign_init),
    C_Sign: Some(sign),
    C_SignUpdate: Some(sign_update),
    C_SignFinal: Some(sign_final),
    C_SignRecoverInit: none!(Session_, How, Object_),
    C_SignRecover: none!(Session_, Bytes, Long, Bytes, Longs),
    C_VerifyInit: none!(Session_, How, Object_),
    C_Verify: none!(Session_, Bytes, Long, Bytes, Long),
    C_VerifyUpdate: none!(Session_, Bytes, Long),
    C_VerifyFinal: none!(Session_, Bytes, Long),
    C_VerifyRecoverInit: none!(Session_, How, Object_),
    C_VerifyRecover: none!(Session_, Bytes, Long, Bytes, Longs),
    C_DigestEncryptUpdate: none!(Session_, Bytes, Long, Bytes, Longs),
    C_DecryptDigestUpdate: none!(Session_, Bytes, Long, Bytes, Longs),
    C_SignEncryptUpdate: none!(Session_, Bytes, Long, Bytes, Longs),
    C_DecryptVerifyUpdate: none!(Session_, Bytes, Long, Bytes, Longs),
    C_GenerateKey: none!(Session_, How, Attributes, Long, *mut Object_),
    C_GenerateKeyPair: none!(Session_, How, Attributes, Long, Attributes, Long, *mut Object_, *mut Object_),
    C_WrapKey: none!(Session_, How, Object_, Object_, Bytes, Longs),
    C_UnwrapKey: none!(Session_, How, Object_, Bytes, Long, Attributes, Long, *mut Object_),
    C_DeriveKey: none!(Session_, How, Object_, Attributes, Long, *mut Object_),
    C_SeedRandom: none!(Session_, Bytes, Long),
    C_GenerateRandom: none!(Session_, Bytes, Long),
    C_GetFunctionStatus: none!(Session_),
    C_CancelFunction: none!(Session_),
    C_WaitForSlotEvent: none!(CK_FLAGS, *mut CK_SLOT_ID, CK_VOID_PTR),
};

#[unsafe(no_mangle)]
pub unsafe extern "C" fn C_GetFunctionList(to: *mut *mut CK_FUNCTION_LIST) -> CK_RV {
    if to.is_null() {
        return CKR_ARGUMENTS_BAD;
    }
    unsafe { to.write_unaligned(addr_of!(FUNCTIONS).cast_mut()) };
    CKR_OK
}

/// The list of what the module offers, for a linker that does not read the one that Rust gives it.
#[cfg(windows)]
#[used]
#[unsafe(link_section = ".drectve")]
static EXPORTS: [u8; 27] = *b" -export:C_GetFunctionList ";
