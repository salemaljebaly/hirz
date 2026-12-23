//! Just enough of DER to find a part of a certificate or of a public key.

/// The tag, what is inside, and the whole element with its head.
#[derive(Clone, Copy, Debug)]
pub struct Element<'a> {
    pub tag: u8,
    pub inside: &'a [u8],
    pub whole: &'a [u8],
}

/// Reads the first element and gives back what follows it.
pub fn first(bytes: &[u8]) -> Option<(Element<'_>, &[u8])> {
    let (&tag, rest) = bytes.split_first()?;
    let (&short, rest) = rest.split_first()?;
    let (length, rest) = if short < 0x80 {
        (usize::from(short), rest)
    } else {
        let count = usize::from(short & 0x7f);
        if count == 0 || count > 4 || rest.len() < count {
            return None;
        }
        let (length, rest) = rest.split_at(count);
        (length.iter().fold(0, |all, &byte| all << 8 | usize::from(byte)), rest)
    };
    let inside = rest.get(..length)?;
    let head = bytes.len() - rest.len();
    Some((Element { tag, inside, whole: &bytes[..head + length] }, &rest[length..]))
}
pub fn all(mut bytes: &[u8]) -> Option<Vec<Element<'_>>> {
    let mut found = Vec::new();
    while !bytes.is_empty() {
        let (element, rest) = first(bytes)?;
        found.push(element);
        bytes = rest;
    }
    Some(found)
}
/// A positive number without the zero that only says so.
pub fn number(element: &Element) -> Vec<u8> {
    let start = element.inside.iter().position(|&byte| byte != 0).unwrap_or(element.inside.len());
    element.inside[start..].to_vec()
}
pub fn octets(bytes: &[u8]) -> Vec<u8> {
    let length = bytes.len();
    let mut made = vec![0x04];
    if length < 0x80 {
        made.push(length as u8);
    } else {
        let size = length.to_be_bytes();
        let size = &size[size.iter().position(|&byte| byte != 0).unwrap_or(0)..];
        made.push(0x80 | size.len() as u8);
        made.extend_from_slice(size);
    }
    made.extend_from_slice(bytes);
    made
}

/// The parts of a certificate that others look it up by. Each is a whole element.
pub struct Names<'a> {
    pub serial: &'a [u8],
    pub issuer: &'a [u8],
    pub subject: &'a [u8],
}
pub fn names(certificate: &[u8]) -> Option<Names<'_>> {
    let signed = first(first(certificate)?.0.inside)?.0;
    let mut parts = all(signed.inside)?;
    // The version comes first, unless it is the first version.
    if parts.first()?.tag == 0xa0 {
        parts.remove(0);
    }
    Some(Names { serial: parts.first()?.whole, issuer: parts.get(2)?.whole, subject: parts.get(4)?.whole })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_cut_off_is_no_element() {
        assert!(first(&[0x30, 0x05, 1, 2]).is_none());
        assert!(first(&[0x30, 0x84, 0xff, 0xff, 0xff, 0xff]).is_none());
        assert!(first(&[0x30, 0x80]).is_none());
        assert!(first(&[]).is_none());
    }
    #[test]
    fn long_octets_say_their_length() {
        let made = octets(&[7; 300]);
        assert_eq!(made[..4], [0x04, 0x82, 0x01, 0x2c]);
        assert_eq!(first(&made).unwrap().0.inside.len(), 300);
    }
}
