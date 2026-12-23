use cryptoki_sys::*;
use hirz_core::{Hash, Key, Kind};
use sha2::{Digest, Sha256, Sha384, Sha512};

#[derive(Clone, Copy, PartialEq)]
pub enum Family {
    Pkcs1,
    Pss,
    Curve,
    Edwards,
}
/// How a signature is made: for which keys, and with which hash when the module makes it.
pub type How = (Family, Option<Hash>);
pub const MECHANISMS: &[(CK_MECHANISM_TYPE, How)] = &[
    (CKM_RSA_PKCS, (Family::Pkcs1, None)),
    (CKM_SHA256_RSA_PKCS, (Family::Pkcs1, Some(Hash::Sha256))),
    (CKM_SHA384_RSA_PKCS, (Family::Pkcs1, Some(Hash::Sha384))),
    (CKM_SHA512_RSA_PKCS, (Family::Pkcs1, Some(Hash::Sha512))),
    (CKM_RSA_PKCS_PSS, (Family::Pss, None)),
    (CKM_SHA256_RSA_PKCS_PSS, (Family::Pss, Some(Hash::Sha256))),
    (CKM_SHA384_RSA_PKCS_PSS, (Family::Pss, Some(Hash::Sha384))),
    (CKM_SHA512_RSA_PKCS_PSS, (Family::Pss, Some(Hash::Sha512))),
    (CKM_ECDSA, (Family::Curve, None)),
    (CKM_ECDSA_SHA256, (Family::Curve, Some(Hash::Sha256))),
    (CKM_ECDSA_SHA384, (Family::Curve, Some(Hash::Sha384))),
    (CKM_ECDSA_SHA512, (Family::Curve, Some(Hash::Sha512))),
    (CKM_EDDSA, (Family::Edwards, None)),
];
fn how(mechanism: CK_MECHANISM_TYPE) -> Option<How> {
    MECHANISMS.iter().find(|(one, _)| *one == mechanism).map(|(_, how)| *how)
}
pub fn mechanism_info(mechanism: CK_MECHANISM_TYPE) -> Option<CK_MECHANISM_INFO> {
    let (family, _) = how(mechanism)?;
    let (least, most, more) = match family {
        Family::Pkcs1 | Family::Pss => (2048, 4096, 0),
        Family::Curve => (256, 521, CKF_EC_F_P | CKF_EC_NAMEDCURVE | CKF_EC_UNCOMPRESS),
        Family::Edwards => (255, 255, CKF_EC_NAMEDCURVE),
    };
    Some(CK_MECHANISM_INFO { ulMinKeySize: least, ulMaxKeySize: most, flags: CKF_SIGN | more })
}

enum Content {
    /// The program made the hash, or the algorithm wants the whole message.
    Whole(Vec<u8>),
    Sha256(Sha256),
    Sha384(Sha384),
    Sha512(Sha512),
}
/// A signature that is being made.
pub struct Signing {
    pub key: usize,
    family: Family,
    /// What the algorithm of the key signs, where it is known before the message is.
    hash: Option<Hash>,
    content: Content,
}
/// The server takes a megabyte. Only Ed25519 needs the message itself.
const MOST: usize = 1024 * 1024;

impl Signing {
    pub unsafe fn start(at: usize, key: &Key, mechanism: &CK_MECHANISM) -> Result<Signing, CK_RV> {
        let (family, hash) = how(mechanism.mechanism).ok_or(CKR_MECHANISM_INVALID)?;
        let (fits, own) = match &key.kind {
            Kind::Rsa { pss, .. } => (family == if *pss { Family::Pss } else { Family::Pkcs1 }, None),
            Kind::Curve { curve, .. } => (family == Family::Curve, Some(curve.hash())),
            Kind::Ed25519 { .. } => (family == Family::Edwards, None),
        };
        if !fits {
            return Err(CKR_KEY_TYPE_INCONSISTENT);
        }
        if let (Some(own), Some(hash)) = (own, hash)
            && own != hash
        {
            return Err(CKR_KEY_FUNCTION_NOT_PERMITTED);
        }
        let named = if family == Family::Pss { Some(unsafe { pss_hash(mechanism)? }) } else { None };
        if named.is_some() && hash.is_some() && named != hash {
            return Err(CKR_MECHANISM_PARAM_INVALID);
        }
        let content = match hash {
            None => Content::Whole(Vec::new()),
            Some(Hash::Sha256) => Content::Sha256(Sha256::new()),
            Some(Hash::Sha384) => Content::Sha384(Sha384::new()),
            Some(Hash::Sha512) => Content::Sha512(Sha512::new()),
        };
        Ok(Signing { key: at, family, hash: hash.or(named).or(own), content })
    }
    pub fn add(&mut self, part: &[u8]) -> Result<(), CK_RV> {
        match &mut self.content {
            Content::Whole(all) if all.len() + part.len() > MOST => return Err(CKR_DATA_LEN_RANGE),
            Content::Whole(all) => all.extend_from_slice(part),
            Content::Sha256(hash) => hash.update(part),
            Content::Sha384(hash) => hash.update(part),
            Content::Sha512(hash) => hash.update(part),
        }
        Ok(())
    }
    /// What the server signs: a hash with its name, or a message.
    pub fn finish(mut self, last: Option<&[u8]>) -> Result<(Option<Hash>, Vec<u8>), CK_RV> {
        if let Some(last) = last {
            self.add(last)?;
        }
        let content = match self.content {
            Content::Whole(content) => content,
            Content::Sha256(hash) => return Ok((self.hash, hash.finalize().to_vec())),
            Content::Sha384(hash) => return Ok((self.hash, hash.finalize().to_vec())),
            Content::Sha512(hash) => return Ok((self.hash, hash.finalize().to_vec())),
        };
        match self.family {
            Family::Edwards => Ok((None, content)),
            Family::Pkcs1 => {
                let (hash, digest) = Hash::of_digest_info(&content).ok_or(CKR_DATA_INVALID)?;
                Ok((Some(hash), digest.to_vec()))
            }
            Family::Pss | Family::Curve => {
                let right = self.hash.is_some_and(|hash| hash.size() == content.len());
                if right { Ok((self.hash, content)) } else { Err(CKR_DATA_LEN_RANGE) }
            }
        }
    }
}
/// The server salts with as many bytes as the hash has, which is what everybody uses.
unsafe fn pss_hash(mechanism: &CK_MECHANISM) -> Result<Hash, CK_RV> {
    let (given, length) = (mechanism.pParameter, mechanism.ulParameterLen);
    if given.is_null() || length as usize != size_of::<CK_RSA_PKCS_PSS_PARAMS>() {
        return Err(CKR_MECHANISM_PARAM_INVALID);
    }
    let asked = unsafe { given.cast::<CK_RSA_PKCS_PSS_PARAMS>().read_unaligned() };
    let hash = match (asked.hashAlg, asked.mgf) {
        (CKM_SHA256, CKG_MGF1_SHA256) => Hash::Sha256,
        (CKM_SHA384, CKG_MGF1_SHA384) => Hash::Sha384,
        (CKM_SHA512, CKG_MGF1_SHA512) => Hash::Sha512,
        _ => return Err(CKR_MECHANISM_PARAM_INVALID),
    };
    if asked.sLen as usize == hash.size() { Ok(hash) } else { Err(CKR_MECHANISM_PARAM_INVALID) }
}
