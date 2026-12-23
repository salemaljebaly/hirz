use std::ptr::{null, null_mut};

use windows_sys::{
    Win32::Security::Cryptography::{
        BCryptAddContextFunctionProvider, BCryptRegisterProvider, BCryptRemoveContextFunctionProvider,
        BCryptUnregisterProvider, CRYPT_IMAGE_REG, CRYPT_INTERFACE_REG, CRYPT_LOCAL, CRYPT_OVERWRITE,
        CRYPT_PRIORITY_BOTTOM, CRYPT_PROVIDER_REG, NCRYPT_KEY_STORAGE_INTERFACE,
    },
    core::HRESULT,
};

use crate::{NAME, wide::wide};

const FUNCTION: &str = "KEY_STORAGE";
/// Windows looks for it in System32 and nowhere else.
const FILE: &str = "hirz_ksp.dll";

fn answer(status: i32) -> HRESULT {
    // What bcrypt answers is a status, and what regsvr32 reads is a result. A bit tells them apart.
    if status >= 0 { 0 } else { status | 0x1000_0000 }
}

/// What `regsvr32 hirz_ksp.dll` calls.
#[unsafe(no_mangle)]
pub unsafe extern "system" fn DllRegisterServer() -> HRESULT {
    let (name, mut function, mut file) = (wide(NAME), wide(FUNCTION), wide(FILE));
    let mut functions = [function.as_mut_ptr()];
    let mut interface = CRYPT_INTERFACE_REG {
        dwInterface: NCRYPT_KEY_STORAGE_INTERFACE,
        dwFlags: CRYPT_LOCAL,
        cFunctions: 1,
        rgpszFunctions: functions.as_mut_ptr(),
    };
    let mut interfaces = [&raw mut interface];
    let mut image =
        CRYPT_IMAGE_REG { pszImage: file.as_mut_ptr(), cInterfaces: 1, rgpInterfaces: interfaces.as_mut_ptr() };
    let provider = CRYPT_PROVIDER_REG { cAliases: 0, rgpszAliases: null_mut(), pUM: &raw mut image, pKM: null_mut() };
    let status = unsafe { BCryptRegisterProvider(name.as_ptr(), CRYPT_OVERWRITE, &provider) };
    if status < 0 {
        return answer(status);
    }
    answer(unsafe {
        BCryptAddContextFunctionProvider(
            CRYPT_LOCAL,
            null(),
            NCRYPT_KEY_STORAGE_INTERFACE,
            functions[0],
            name.as_ptr(),
            CRYPT_PRIORITY_BOTTOM,
        )
    })
}
#[unsafe(no_mangle)]
pub unsafe extern "system" fn DllUnregisterServer() -> HRESULT {
    let (name, function) = (wide(NAME), wide(FUNCTION));
    unsafe {
        BCryptRemoveContextFunctionProvider(
            CRYPT_LOCAL,
            null(),
            NCRYPT_KEY_STORAGE_INTERFACE,
            function.as_ptr(),
            name.as_ptr(),
        );
        answer(BCryptUnregisterProvider(name.as_ptr()))
    }
}
