//! What the modules for signing share: the keys, and the way to the server.
//!
//! There is no network code here on purpose. The module starts `hirz sign
//! serve` and asks it line by line, so signing in, proxies and certificates of
//! the network are where they always are: in the command line.

pub mod der;
mod helper;
mod key;

pub use helper::{Helper, Problem};
pub use key::{Curve, Hash, Key, Kind};
