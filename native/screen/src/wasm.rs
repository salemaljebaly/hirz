//! The door for JavaScript: numbers, and places in the memory of the module.
//!
//! Everything goes in and out as bytes. An answer is a list of `kind (1 byte),
//! length (4 bytes, large end first), data`, and holds until the next call.

use std::cell::RefCell;

use crate::{Say, Screen};

thread_local! {
    static SCREEN: RefCell<Option<Screen>> = const { RefCell::new(None) };
    static GIVEN: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static ANSWER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// A place for so many bytes, which the next call takes.
#[unsafe(no_mangle)]
pub extern "C" fn screen_room(length: usize) -> *mut u8 {
    GIVEN.with_borrow_mut(|given| {
        given.clear();
        given.resize(length, 0);
        given.as_mut_ptr()
    })
}
fn given() -> Vec<u8> {
    GIVEN.take()
}
fn answer(parts: impl IntoIterator<Item = (u8, Vec<u8>)>) -> u64 {
    ANSWER.with_borrow_mut(|out| {
        out.clear();
        for (kind, data) in parts {
            out.push(kind);
            out.extend_from_slice(&u32::try_from(data.len()).unwrap_or(0).to_be_bytes());
            out.extend_from_slice(&data);
        }
        ((out.as_ptr() as u64) << 32) | out.len() as u64
    })
}
fn part(say: Say) -> (u8, Vec<u8>) {
    match say {
        Say::Send(bytes) => (1, bytes),
        Say::Secure => (2, Vec::new()),
        Say::Believed => (3, Vec::new()),
        Say::Ready(width, height) => (4, [width.to_be_bytes(), height.to_be_bytes()].concat()),
        Say::Over(why) => (5, why.into_bytes()),
        Say::Failed(code, why) => (6, format!("{code}\n{why}").into_bytes()),
    }
}
fn with(work: impl FnOnce(&mut Screen)) -> u64 {
    SCREEN.with_borrow_mut(|screen| {
        let Some(screen) = screen else { return 0 };
        work(screen);
        answer(screen.says().into_iter().map(part))
    })
}

/// Takes `Given` as JSON. 0 when it is none.
#[unsafe(no_mangle)]
pub extern "C" fn screen_open() -> u64 {
    let Ok(wanted) = serde_json::from_slice(&given()) else {
        return 0;
    };
    SCREEN.set(Some(Screen::new(wanted)));
    with(|_| {})
}
#[unsafe(no_mangle)]
pub extern "C" fn screen_read() -> u64 {
    let bytes = given();
    with(|screen| screen.read(&bytes))
}
#[unsafe(no_mangle)]
pub extern "C" fn screen_secured() -> u64 {
    let certificate = given();
    with(|screen| screen.secured(&certificate))
}
/// Takes a list of `Input` as JSON. What is none does nothing.
#[unsafe(no_mangle)]
pub extern "C" fn screen_input() -> u64 {
    let inputs = serde_json::from_slice(&given()).unwrap_or_default();
    with(|screen| screen.input(inputs))
}
#[unsafe(no_mangle)]
pub extern "C" fn screen_changed() -> u32 {
    SCREEN.with_borrow(|screen| u32::from(screen.as_ref().is_some_and(Screen::is_changed)))
}
/// Pictures of kind 7.
#[unsafe(no_mangle)]
pub extern "C" fn screen_draw() -> u64 {
    SCREEN.with_borrow_mut(|screen| {
        let pictures = screen.as_mut().map(Screen::draw).unwrap_or_default();
        answer(pictures.into_iter().map(|one| (7, one)))
    })
}
