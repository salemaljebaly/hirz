//! The keys for signing of a project, for every program of Windows that signs
//! with a key by its name: signtool, PowerShell, MSBuild, Office. This is a key
//! storage provider of CNG. Private keys stay on the server, and this module
//! only asks for signatures.
#![cfg(windows)]
#![allow(non_snake_case, clippy::missing_safety_doc)]

mod provider;
mod register;
mod wide;

use windows_sys::{
    Win32::{
        Foundation::{NTSTATUS, STATUS_NOT_SUPPORTED, STATUS_SUCCESS},
        Security::Cryptography::{BCRYPT_INTERFACE_VERSION, NCRYPT_KEY_STORAGE_FUNCTION_TABLE},
    },
    core::PCWSTR,
};

pub const NAME: &str = "Hirz Key Storage Provider";
/// The first version of the table, which every Windows with CNG knows.
const VERSION: BCRYPT_INTERFACE_VERSION = BCRYPT_INTERFACE_VERSION { MajorVersion: 1, MinorVersion: 0 };

/// Windows asks for this when a program opens the provider by its name.
#[unsafe(no_mangle)]
pub unsafe extern "system" fn GetKeyStorageInterface(
    name: PCWSTR,
    table: *mut *const NCRYPT_KEY_STORAGE_FUNCTION_TABLE,
    _: u32,
) -> NTSTATUS {
    if table.is_null() || unsafe { wide::read(name) }.as_deref() != Some(NAME) {
        return STATUS_NOT_SUPPORTED;
    }
    unsafe { table.write(&raw const provider::TABLE) };
    STATUS_SUCCESS
}

/// The list of what the module offers, for a linker that does not read the one that Rust gives it.
#[used]
#[unsafe(link_section = ".drectve")]
static EXPORTS: [u8; 86] = *b" -export:GetKeyStorageInterface -export:DllRegisterServer -export:DllUnregisterServer ";
