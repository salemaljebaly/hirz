//! The other end of a Windows screen, for the recorded sessions of Hirz.
//!
//! It speaks RDP, but it opens no connection itself: bytes go in, and what has
//! to happen comes out. Hirz runs it as WebAssembly, one instance for each
//! screen. A server that finds a mistake in here is still in a box that has
//! no files, no network and no other session.
//!
//! The password goes to the server only after the server proved, with NTLM, that
//! it knows it too, and that nobody stands between the two (CredSSP).

mod picture;
mod screen;
#[cfg(target_arch = "wasm32")]
mod wasm;

pub use screen::{Given, Input, Say, Screen};
