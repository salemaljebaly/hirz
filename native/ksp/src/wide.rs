use windows_sys::core::PCWSTR;

/// Text the way Windows writes it, with a zero at its end.
pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}
pub fn bytes(text: &str) -> Vec<u8> {
    wide(text).into_iter().flat_map(u16::to_le_bytes).collect()
}
pub unsafe fn read(text: PCWSTR) -> Option<String> {
    if text.is_null() {
        return None;
    }
    // Nothing that is asked here is longer than the longest name of a key.
    let length = (0..512).find(|&at| unsafe { *text.add(at) } == 0)?;
    String::from_utf16(unsafe { std::slice::from_raw_parts(text, length) }).ok()
}
