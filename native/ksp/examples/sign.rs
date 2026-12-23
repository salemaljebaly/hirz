//! Does what signtool does with a provider: opens it, looks for the key, and has a hash signed.
//!
//!     sign.exe <hirz_ksp.dll> <key> <hash as hex> <SHA256 …>

#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn main() {
    use std::{env, ffi::CString, mem::transmute, ptr::null, ptr::null_mut};
    use windows_sys::{
        Win32::{
            Foundation::NTSTATUS,
            Security::Cryptography::*,
            System::LibraryLoader::{GetProcAddress, LoadLibraryA},
        },
        core::PCWSTR,
    };
    type Interface = unsafe extern "system" fn(PCWSTR, *mut *const NCRYPT_KEY_STORAGE_FUNCTION_TABLE, u32) -> NTSTATUS;
    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let hex = |bytes: &[u8]| bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    let args: Vec<String> = env::args().collect();
    let digest: Vec<u8> =
        (0..args[3].len()).step_by(2).map(|at| u8::from_str_radix(&args[3][at..at + 2], 16).unwrap()).collect();
    unsafe {
        let library = LoadLibraryA(CString::new(args[1].as_str()).unwrap().as_ptr().cast());
        assert!(!library.is_null(), "the module does not load");
        let entry = GetProcAddress(library, c"GetKeyStorageInterface".as_ptr().cast()).expect("no interface");
        assert!(GetProcAddress(library, c"DllRegisterServer".as_ptr().cast()).is_some());
        let interface: Interface = transmute(entry);
        let mut table = null();
        assert_ne!(interface(wide("Another provider").as_ptr(), &mut table, 0), 0);
        let provider_name = wide("Hirz Key Storage Provider");
        assert_eq!(interface(provider_name.as_ptr(), &mut table, 0), 0);
        let table = &*table;

        let mut provider = 0;
        assert_eq!(table.OpenProvider.unwrap()(&mut provider, provider_name.as_ptr(), 0), 0);
        let (mut count, mut algorithms) = (0, null_mut());
        assert_eq!(table.EnumAlgorithms.unwrap()(provider, 0, &mut count, &mut algorithms, 0), 0);
        assert_eq!(*(*algorithms).pszName, u16::from(b'R'));
        assert_eq!(table.FreeBuffer.unwrap()(algorithms.cast()), 0);
        let mut state = null_mut();
        loop {
            let mut found = null_mut();
            match table.EnumKeys.unwrap()(provider, null(), &mut found, &mut state, 0) {
                0 => {
                    let text = |from: *mut u16| {
                        let length = (0..).find(|&at| *from.add(at) == 0).unwrap();
                        String::from_utf16_lossy(std::slice::from_raw_parts(from, length))
                    };
                    println!("key {} {}", text((*found).pszName), text((*found).pszAlgid));
                    assert_eq!(table.FreeBuffer.unwrap()(found.cast()), 0);
                }
                end => {
                    assert_eq!(end as u32, 0x8009_002a);
                    break;
                }
            }
        }
        assert_eq!(table.FreeBuffer.unwrap()(state), 0);

        let (mut key, name) = (0, wide(&args[2]));
        assert_eq!(table.OpenKey.unwrap()(provider, &mut key, wide("nobody").as_ptr(), 0, 0) as u32, 0x8009_0016);
        assert_eq!(table.OpenKey.unwrap()(provider, &mut key, name.as_ptr(), 0, 0), 0);
        // Everything is asked twice, as programs of Windows do: how long it is, and then for itself.
        let read = |ask: &dyn Fn(*mut u8, u32, *mut u32) -> i32| {
            let mut length = 0;
            assert_eq!(ask(null_mut(), 0, &mut length), 0);
            let mut to = vec![0; length as usize];
            let answer = ask(to.as_mut_ptr(), length, &mut length);
            if answer != 0 {
                println!("problem {:x}", answer as u32);
                std::process::exit(1);
            }
            to
        };
        let property = |name: &str| {
            let name = wide(name);
            hex(&read(&|to, room, length| {
                table.GetKeyProperty.unwrap()(provider, key, name.as_ptr(), to, room, length, 0)
            }))
        };
        println!("group {}", property("Algorithm Group"));
        println!("length {}", property("Length"));
        let blob = wide("PUBLICBLOB");
        let export = table.ExportKey.unwrap();
        let public = read(&|to, room, length| export(provider, key, 0, blob.as_ptr(), null(), to, room, length, 0));
        println!("public {}", hex(&public));

        let hash = wide(&args[4]);
        let info = BCRYPT_PKCS1_PADDING_INFO { pszAlgId: hash.as_ptr() };
        let rsa = property("Algorithm Group").starts_with("52005300");
        let (padding, flags) = if rsa { ((&raw const info).cast(), BCRYPT_PAD_PKCS1) } else { (null(), 0) };
        let made = read(&|to, room, length| {
            let (from, size) = (digest.as_ptr(), digest.len() as u32);
            table.SignHash.unwrap()(provider, key, padding, from, size, to, room, length, flags)
        });
        println!("signature {}", hex(&made));
        assert_eq!(table.FreeKey.unwrap()(provider, key), 0);
        assert_eq!(table.FreeProvider.unwrap()(provider), 0);
    }
}
