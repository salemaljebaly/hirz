use crate::der;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hash {
    Sha256,
    Sha384,
    Sha512,
}
impl Hash {
    pub fn name(self) -> &'static str {
        match self {
            Hash::Sha256 => "sha256",
            Hash::Sha384 => "sha384",
            Hash::Sha512 => "sha512",
        }
    }
    pub fn size(self) -> usize {
        match self {
            Hash::Sha256 => 32,
            Hash::Sha384 => 48,
            Hash::Sha512 => 64,
        }
    }
    /// The hash of a message comes with its name when RSA signs it (a DigestInfo of PKCS #1).
    pub fn of_digest_info(bytes: &[u8]) -> Option<(Hash, &[u8])> {
        let parts = der::all(der::first(bytes).filter(|(_, rest)| rest.is_empty())?.0.inside)?;
        let [algorithm, digest] = parts.as_slice() else { return None };
        let hash = match der::first(algorithm.inside)?.0.inside {
            [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 1] => Hash::Sha256,
            [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 2] => Hash::Sha384,
            [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 3] => Hash::Sha512,
            _ => return None,
        };
        (digest.tag == 0x04 && digest.inside.len() == hash.size()).then_some((hash, digest.inside))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Curve {
    P256,
    P384,
    P521,
}
impl Curve {
    /// How many bytes one coordinate has. A signature has two of them.
    pub fn size(self) -> usize {
        match self {
            Curve::P256 => 32,
            Curve::P384 => 48,
            Curve::P521 => 66,
        }
    }
    /// The only hash that such a key signs here.
    pub fn hash(self) -> Hash {
        match self {
            Curve::P256 => Hash::Sha256,
            Curve::P384 => Hash::Sha384,
            Curve::P521 => Hash::Sha512,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Kind {
    Rsa { pss: bool, modulus: Vec<u8>, exponent: Vec<u8> },
    Curve { curve: Curve, point: Vec<u8> },
    Ed25519 { point: Vec<u8> },
}

/// A key that stays on the server, with the certificates that others see.
#[derive(Clone, Debug)]
pub struct Key {
    pub id: String,
    pub name: String,
    /// What the server calls the algorithm.
    pub algorithm: String,
    pub version: String,
    pub kind: Kind,
    /// As DER: what its algorithm is called, a curve included.
    pub parameters: Vec<u8>,
    /// As DER, the one of the key first and then everybody above it.
    pub certificates: Vec<Vec<u8>>,
}
impl Key {
    pub fn signature_size(&self) -> usize {
        match &self.kind {
            Kind::Rsa { modulus, .. } => modulus.len(),
            Kind::Curve { curve, .. } => 2 * curve.size(),
            Kind::Ed25519 { .. } => 64,
        }
    }
    /// None for a key that no program outside knows, such as ML-DSA.
    pub(crate) fn read(cells: &[&str]) -> Option<Key> {
        let [id, name, algorithm, version, public, certificates] = cells else { return None };
        let public = from_hex(public)?;
        let parts = der::all(der::first(&public)?.0.inside)?;
        let algorithms = der::all(parts.first()?.inside)?;
        // One byte in front of a string of bits says how many of the last ones do not count.
        let bits = parts.get(1)?.inside.get(1..)?;
        let kind = match *algorithm {
            "ed25519" => Kind::Ed25519 { point: bits.to_vec() },
            "ecdsa-p256" => Kind::Curve { curve: Curve::P256, point: bits.to_vec() },
            "ecdsa-p384" => Kind::Curve { curve: Curve::P384, point: bits.to_vec() },
            "ecdsa-p521" => Kind::Curve { curve: Curve::P521, point: bits.to_vec() },
            _ if algorithm.starts_with("rsa-") => {
                let numbers = der::all(der::first(bits)?.0.inside)?;
                Kind::Rsa {
                    pss: algorithm.starts_with("rsa-pss"),
                    modulus: der::number(numbers.first()?),
                    exponent: der::number(numbers.get(1)?),
                }
            }
            _ => return None,
        };
        let parameters = match kind {
            Kind::Curve { .. } => algorithms.get(1)?.whole.to_vec(),
            _ => algorithms.first()?.whole.to_vec(),
        };
        let certificates =
            certificates.split(',').filter(|one| !one.is_empty()).map(from_hex).collect::<Option<_>>()?;
        Some(Key {
            id: id.to_string(),
            name: name.to_string(),
            algorithm: algorithm.to_string(),
            version: version.to_string(),
            kind,
            parameters,
            certificates,
        })
    }
}

pub(crate) fn from_hex(text: &str) -> Option<Vec<u8>> {
    if !text.is_ascii() || !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok()).collect()
}
pub(crate) fn to_hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes.iter().fold(String::with_capacity(2 * bytes.len()), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_digest_says_which_hash_it_is() {
        let mut info = from_hex("3031300d060960864801650304020105000420").unwrap();
        info.extend([9; 32]);
        assert_eq!(Hash::of_digest_info(&info), Some((Hash::Sha256, &[9u8; 32][..])));
        // SHA-1 is broken, so it has no name here.
        let mut old = from_hex("3021300906052b0e03021a05000414").unwrap();
        old.extend([9; 20]);
        assert_eq!(Hash::of_digest_info(&old), None);
        info.push(0);
        assert_eq!(Hash::of_digest_info(&info), None);
    }
}
