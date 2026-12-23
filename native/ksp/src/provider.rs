use std::{
    collections::HashMap,
    ffi::c_void,
    panic::{AssertUnwindSafe, catch_unwind},
    slice,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use hirz_core::{Curve, Hash, Helper, Key, Kind, Problem};
use windows_sys::{
    Win32::{Foundation::*, Security::Cryptography::*},
    core::{HRESULT, PCWSTR},
};

use crate::{VERSION, wide};

type Provider = NCRYPT_PROV_HANDLE;
type KeyHandle = NCRYPT_KEY_HANDLE;
type Answer = Result<(), HRESULT>;

/// What a program has open. The handles that it gets are numbers of ours, so a wrong one finds nothing.
#[derive(Default)]
struct Open {
    last: usize,
    helper: Option<Helper>,
    keys: Option<Arc<Vec<Key>>>,
    providers: usize,
    handles: HashMap<usize, Key>,
    /// What was given out and has to be given back.
    buffers: HashMap<usize, Vec<u64>>,
}
static OPEN: Mutex<Option<Open>> = Mutex::new(None);
fn lock() -> MutexGuard<'static, Option<Open>> {
    OPEN.lock().unwrap_or_else(PoisonError::into_inner)
}
fn with(work: impl FnOnce(&mut Open) -> Answer) -> HRESULT {
    let work = || work(lock().get_or_insert_default());
    match catch_unwind(AssertUnwindSafe(work)) {
        Ok(Ok(())) => 0,
        Ok(Err(number)) => number,
        Err(_) => NTE_INTERNAL_ERROR,
    }
}
/// The number is all that a program gets, so the words go to its errors.
fn told(problem: Problem) -> HRESULT {
    problem.tell();
    match problem.code.as_str() {
        "approval_needed" | "not_allowed" | "forbidden" => NTE_PERM,
        _ => NTE_DEVICE_NOT_READY,
    }
}
impl Open {
    fn helper(&mut self) -> Result<&mut Helper, HRESULT> {
        if self.helper.is_none() {
            self.helper = Some(Helper::start().map_err(told)?);
        }
        self.helper.as_mut().ok_or(NTE_INTERNAL_ERROR)
    }
    /// Those that Windows has a name for.
    fn keys(&mut self) -> Result<Arc<Vec<Key>>, HRESULT> {
        if let Some(keys) = &self.keys {
            return Ok(keys.clone());
        }
        let mut keys = self.helper()?.keys().map_err(told)?;
        keys.retain(|key| !matches!(key.kind, Kind::Ed25519 { .. }));
        Ok(self.keys.insert(Arc::new(keys)).clone())
    }
    fn key(&self, handle: KeyHandle) -> Result<&Key, HRESULT> {
        self.handles.get(&handle).ok_or(NTE_INVALID_HANDLE)
    }
    fn give(&mut self, buffer: Vec<u64>) -> *mut c_void {
        let at = buffer.as_ptr() as usize;
        self.buffers.insert(at, buffer);
        at as *mut c_void
    }
}

fn algorithm(key: &Key) -> (&'static str, &'static str, u32) {
    match &key.kind {
        Kind::Rsa { modulus, .. } => ("RSA", "RSA", 8 * modulus.len() as u32),
        Kind::Curve { curve: Curve::P256, .. } => ("ECDSA_P256", "ECDSA", 256),
        Kind::Curve { curve: Curve::P384, .. } => ("ECDSA_P384", "ECDSA", 384),
        Kind::Curve { curve: Curve::P521, .. } => ("ECDSA_P521", "ECDSA", 521),
        Kind::Ed25519 { .. } => ("Ed25519", "Ed25519", 255),
    }
}
/// Writes an answer the way Windows wants it: how long it is in any case, and the answer when there is room.
unsafe fn write(value: &[u8], to: *mut u8, room: u32, length: *mut u32) -> Answer {
    if length.is_null() {
        return Err(NTE_INVALID_PARAMETER);
    }
    unsafe { length.write(value.len() as u32) };
    if to.is_null() {
        return Ok(());
    }
    if (room as usize) < value.len() {
        return Err(NTE_BUFFER_TOO_SMALL);
    }
    unsafe { to.copy_from_nonoverlapping(value.as_ptr(), value.len()) };
    Ok(())
}

unsafe extern "system" fn open_provider(to: *mut Provider, _: PCWSTR, _: u32) -> HRESULT {
    with(|open| {
        if to.is_null() {
            return Err(NTE_INVALID_PARAMETER);
        }
        open.last += 1;
        open.providers += 1;
        unsafe { to.write(open.last) };
        Ok(())
    })
}
unsafe extern "system" fn free_provider(_: Provider) -> HRESULT {
    let last = {
        let mut all = lock();
        let Some(open) = all.as_mut() else { return NTE_INVALID_HANDLE };
        open.providers = open.providers.saturating_sub(1);
        // The helper goes with the last one that needs it, and a long-lived program sees new keys the next time.
        if open.providers == 0 && open.handles.is_empty() && open.buffers.is_empty() { all.take() } else { None }
    };
    drop(last);
    0
}
unsafe extern "system" fn open_key(
    _: Provider,
    to: *mut KeyHandle,
    name: PCWSTR,
    _: CERT_KEY_SPEC,
    _: NCRYPT_FLAGS,
) -> HRESULT {
    with(|open| {
        let name = unsafe { wide::read(name) }.filter(|_| !to.is_null()).ok_or(NTE_INVALID_PARAMETER)?;
        let keys = open.keys()?;
        let key = keys.iter().find(|key| key.name == name || key.id == name).ok_or(NTE_BAD_KEYSET)?;
        open.last += 1;
        open.handles.insert(open.last, key.clone());
        unsafe { to.write(open.last) };
        Ok(())
    })
}
unsafe extern "system" fn free_key(_: Provider, key: KeyHandle) -> HRESULT {
    with(|open| open.handles.remove(&key).map(drop).ok_or(NTE_INVALID_HANDLE))
}
unsafe extern "system" fn free_buffer(buffer: *mut c_void) -> HRESULT {
    with(|open| open.buffers.remove(&(buffer as usize)).map(drop).ok_or(NTE_INVALID_PARAMETER))
}

unsafe extern "system" fn provider_property(
    _: Provider,
    property: PCWSTR,
    to: *mut u8,
    room: u32,
    length: *mut u32,
    _: u32,
) -> HRESULT {
    with(|_| {
        let value = match unsafe { wide::read(property) }.as_deref() {
            Some("Impl Type") => NCRYPT_IMPL_SOFTWARE_FLAG.to_le_bytes().to_vec(),
            Some("Version") => 0x0001_0000u32.to_le_bytes().to_vec(),
            Some("Name") => wide::bytes(crate::NAME),
            Some("Max Name Length") => 63u32.to_le_bytes().to_vec(),
            _ => return Err(NTE_NOT_SUPPORTED),
        };
        unsafe { write(&value, to, room, length) }
    })
}
unsafe extern "system" fn key_property(
    provider: Provider,
    key: KeyHandle,
    property: PCWSTR,
    to: *mut u8,
    room: u32,
    length: *mut u32,
    _: u32,
) -> HRESULT {
    with(|open| {
        let key = open.key(key)?;
        let (name, group, bits) = algorithm(key);
        let number = |number: u32| number.to_le_bytes().to_vec();
        let value = match unsafe { wide::read(property) }.as_deref() {
            Some("Algorithm Name") => wide::bytes(name),
            Some("Algorithm Group") => wide::bytes(group),
            Some("Name" | "Unique Name") => wide::bytes(&key.name),
            Some("Length") => number(bits),
            // The least, the most, the step between two, and the usual one.
            Some("Lengths") => [bits, bits, 0, bits].into_iter().flat_map(u32::to_le_bytes).collect(),
            Some("Block Length" | "SignatureLength") => number(key.signature_size() as u32),
            Some("Export Policy" | "Key Type") => number(0),
            Some("Key Usage") => number(NCRYPT_ALLOW_SIGNING_FLAG),
            Some("Provider Handle") => provider.to_le_bytes().to_vec(),
            Some("SmartCardKeyCertificate") => key.certificates.first().ok_or(NTE_NOT_FOUND)?.clone(),
            _ => return Err(NTE_NOT_SUPPORTED),
        };
        unsafe { write(&value, to, room, length) }
    })
}

/// The public half, in the form that Windows has for it.
fn public_blob(key: &Key, asked: &str) -> Option<Vec<u8>> {
    let longs = |all: &[u32]| all.iter().flat_map(|one| one.to_le_bytes()).collect::<Vec<u8>>();
    match &key.kind {
        Kind::Rsa { modulus, exponent, .. } if ["RSAPUBLICBLOB", "PUBLICBLOB"].contains(&asked) => {
            let (e, n) = (exponent.len() as u32, modulus.len() as u32);
            let mut blob = longs(&[BCRYPT_RSAPUBLIC_MAGIC, 8 * n, e, n, 0, 0]);
            blob.extend(exponent);
            blob.extend(modulus);
            Some(blob)
        }
        Kind::Curve { curve, point } if ["ECCPUBLICBLOB", "PUBLICBLOB"].contains(&asked) => {
            let magic = match curve {
                Curve::P256 => BCRYPT_ECDSA_PUBLIC_P256_MAGIC,
                Curve::P384 => BCRYPT_ECDSA_PUBLIC_P384_MAGIC,
                Curve::P521 => BCRYPT_ECDSA_PUBLIC_P521_MAGIC,
            };
            let mut blob = longs(&[magic, curve.size() as u32]);
            // The point says with its first byte that both numbers follow.
            blob.extend(&point[1..]);
            Some(blob)
        }
        _ => None,
    }
}
unsafe extern "system" fn export_key(
    _: Provider,
    key: KeyHandle,
    _: KeyHandle,
    blob: PCWSTR,
    _: *const BCryptBufferDesc,
    to: *mut u8,
    room: u32,
    length: *mut u32,
    _: u32,
) -> HRESULT {
    with(|open| {
        let asked = unsafe { wide::read(blob) }.ok_or(NTE_INVALID_PARAMETER)?;
        let value = public_blob(open.key(key)?, &asked).ok_or(NTE_NOT_SUPPORTED)?;
        unsafe { write(&value, to, room, length) }
    })
}

fn hash_named(name: Option<&str>) -> Result<Hash, HRESULT> {
    match name {
        Some("SHA256") => Ok(Hash::Sha256),
        Some("SHA384") => Ok(Hash::Sha384),
        Some("SHA512") => Ok(Hash::Sha512),
        _ => Err(NTE_BAD_ALGID),
    }
}
/// Which hash was made. For RSA the caller says it beside the way the signature is filled up.
unsafe fn asked_hash(key: &Key, padding: *const c_void, flags: u32) -> Result<Hash, HRESULT> {
    let pss = match &key.kind {
        Kind::Curve { curve, .. } => return Ok(curve.hash()),
        Kind::Rsa { pss, .. } => *pss,
        Kind::Ed25519 { .. } => return Err(NTE_NOT_SUPPORTED),
    };
    if padding.is_null() {
        return Err(NTE_INVALID_PARAMETER);
    }
    if !pss && flags & NCRYPT_PAD_PKCS1_FLAG != 0 {
        let info = unsafe { &*padding.cast::<BCRYPT_PKCS1_PADDING_INFO>() };
        return hash_named(unsafe { wide::read(info.pszAlgId) }.as_deref());
    }
    if pss && flags & NCRYPT_PAD_PSS_FLAG != 0 {
        let info = unsafe { &*padding.cast::<BCRYPT_PSS_PADDING_INFO>() };
        let hash = hash_named(unsafe { wide::read(info.pszAlgId) }.as_deref())?;
        // The server salts with as many bytes as the hash has, which is what everybody uses.
        return if info.cbSalt as usize == hash.size() { Ok(hash) } else { Err(NTE_NOT_SUPPORTED) };
    }
    Err(NTE_BAD_FLAGS)
}
unsafe extern "system" fn sign_hash(
    _: Provider,
    key: KeyHandle,
    padding: *const c_void,
    digest: *const u8,
    digest_length: u32,
    to: *mut u8,
    room: u32,
    length: *mut u32,
    flags: NCRYPT_FLAGS,
) -> HRESULT {
    with(|open| {
        let key = open.key(key)?.clone();
        let size = key.signature_size();
        // Asking for the size must not use up a signature that somebody said yes to.
        if to.is_null() || (room as usize) < size {
            return unsafe { write(&vec![0; size], to, room, length) };
        }
        if digest.is_null() {
            return Err(NTE_INVALID_PARAMETER);
        }
        let hash = unsafe { asked_hash(&key, padding, flags)? };
        if digest_length as usize != hash.size() {
            return Err(NTE_BAD_HASH);
        }
        let digest = unsafe { slice::from_raw_parts(digest, digest_length as usize) };
        let made = open.helper()?.sign(&key, Some(hash), digest).map_err(told)?;
        unsafe { write(&made, to, room, length) }
    })
}

const ALGORITHMS: [(&str, u32); 4] = [
    ("RSA", BCRYPT_ASYMMETRIC_ENCRYPTION_INTERFACE),
    ("ECDSA_P256", BCRYPT_SIGNATURE_INTERFACE),
    ("ECDSA_P384", BCRYPT_SIGNATURE_INTERFACE),
    ("ECDSA_P521", BCRYPT_SIGNATURE_INTERFACE),
];
unsafe extern "system" fn is_supported(_: Provider, algorithm: PCWSTR, _: u32) -> HRESULT {
    let name = unsafe { wide::read(algorithm) };
    if ALGORITHMS.iter().any(|(one, _)| Some(*one) == name.as_deref()) { 0 } else { NTE_NOT_SUPPORTED }
}
/// Structures with their texts behind them in one buffer, which is given back in one piece.
fn packed<T>(items: &[T], texts: &[Vec<u16>], place: impl Fn(&mut T, *mut u16)) -> Vec<u64>
where
    T: Copy,
{
    let head = size_of_val(items);
    let size = head + texts.iter().map(|text| 2 * text.len()).sum::<usize>();
    let mut buffer = vec![0u64; size.div_ceil(8)];
    let start = buffer.as_mut_ptr().cast::<u8>();
    let mut at = head;
    for (index, (item, text)) in items.iter().zip(texts).enumerate() {
        let mut item = *item;
        unsafe {
            let to = start.add(at).cast::<u16>();
            to.copy_from_nonoverlapping(text.as_ptr(), text.len());
            place(&mut item, to);
            start.cast::<T>().add(index).write(item);
        }
        at += 2 * text.len();
    }
    buffer
}
unsafe extern "system" fn enum_algorithms(
    _: Provider,
    _: NCRYPT_OPERATION,
    count: *mut u32,
    to: *mut *mut NCryptAlgorithmName,
    _: u32,
) -> HRESULT {
    with(|open| {
        if count.is_null() || to.is_null() {
            return Err(NTE_INVALID_PARAMETER);
        }
        let items = ALGORITHMS.map(|(_, class)| NCryptAlgorithmName {
            pszName: std::ptr::null_mut(),
            dwClass: class,
            dwAlgOperations: NCRYPT_SIGNATURE_OPERATION,
            dwFlags: 0,
        });
        let texts = ALGORITHMS.map(|(name, _)| wide::wide(name));
        let buffer = packed(&items, &texts, |item, text| item.pszName = text);
        unsafe {
            count.write(items.len() as u32);
            to.write(open.give(buffer).cast());
        }
        Ok(())
    })
}
unsafe extern "system" fn enum_keys(
    _: Provider,
    _: PCWSTR,
    to: *mut *mut NCryptKeyName,
    state: *mut *mut c_void,
    _: NCRYPT_FLAGS,
) -> HRESULT {
    with(|open| {
        if to.is_null() || state.is_null() {
            return Err(NTE_INVALID_PARAMETER);
        }
        let keys = open.keys()?;
        // The state is a buffer with one number in it: how far the caller has come.
        if unsafe { *state }.is_null() {
            unsafe { state.write(open.give(vec![0])) };
        }
        let at = unsafe { &mut *(*state).cast::<u64>() };
        let key = keys.get(*at as usize).ok_or(NTE_NO_MORE_ITEMS)?;
        *at += 1;
        let texts = [wide::wide(&key.name), wide::wide(algorithm(key).0)];
        // One structure with two texts: the second one lies right behind the first.
        let item = NCryptKeyName {
            pszName: std::ptr::null_mut(),
            pszAlgid: std::ptr::null_mut(),
            dwLegacyKeySpec: 0,
            dwFlags: 0,
        };
        let first = texts[0].len();
        let buffer = packed(&[item], &[texts.concat()], |item, text| {
            item.pszName = text;
            item.pszAlgid = unsafe { text.add(first) };
        });
        unsafe { to.write(open.give(buffer).cast()) };
        Ok(())
    })
}

/// Functions for what only the server does, or nobody.
macro_rules! none {
    ($($kind:ty),*) => {{
        unsafe extern "system" fn unsupported($(_: $kind),*) -> HRESULT {
            NTE_NOT_SUPPORTED
        }
        Some(unsupported)
    }};
}
type In = *const u8;
type Out = *mut u8;
type Length = *mut u32;
type Parameters = *const BCryptBufferDesc;
type Any = *const c_void;
type Secret = NCRYPT_SECRET_HANDLE;

pub static TABLE: NCRYPT_KEY_STORAGE_FUNCTION_TABLE = NCRYPT_KEY_STORAGE_FUNCTION_TABLE {
    Version: VERSION,
    OpenProvider: Some(open_provider),
    OpenKey: Some(open_key),
    CreatePersistedKey: none!(Provider, *mut KeyHandle, PCWSTR, PCWSTR, u32, u32),
    GetProviderProperty: Some(provider_property),
    GetKeyProperty: Some(key_property),
    SetProviderProperty: none!(Provider, PCWSTR, In, u32, u32),
    SetKeyProperty: none!(Provider, KeyHandle, PCWSTR, In, u32, u32),
    FinalizeKey: none!(Provider, KeyHandle, u32),
    DeleteKey: none!(Provider, KeyHandle, u32),
    FreeProvider: Some(free_provider),
    FreeKey: Some(free_key),
    FreeBuffer: Some(free_buffer),
    Encrypt: none!(Provider, KeyHandle, In, u32, Any, Out, u32, Length, u32),
    Decrypt: none!(Provider, KeyHandle, In, u32, Any, Out, u32, Length, u32),
    IsAlgSupported: Some(is_supported),
    EnumAlgorithms: Some(enum_algorithms),
    EnumKeys: Some(enum_keys),
    ImportKey: none!(Provider, KeyHandle, PCWSTR, Parameters, *mut KeyHandle, In, u32, u32),
    ExportKey: Some(export_key),
    SignHash: Some(sign_hash),
    VerifySignature: none!(Provider, KeyHandle, Any, In, u32, In, u32, u32),
    PromptUser: none!(Provider, KeyHandle, PCWSTR, u32),
    NotifyChangeKey: none!(Provider, *mut HANDLE, u32),
    SecretAgreement: none!(Provider, KeyHandle, KeyHandle, *mut Secret, u32),
    DeriveKey: none!(Provider, Secret, PCWSTR, Parameters, Out, u32, Length, u32),
    FreeSecret: none!(Provider, Secret),
    KeyDerivation: None,
    CreateClaim: None,
    VerifyClaim: None,
};
