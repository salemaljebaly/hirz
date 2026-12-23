use cryptoki_sys::*;
use hirz_core::{Key, Kind, der};
use sha2::{Digest, Sha256};

/// What a program can look up: a private key, a public key or a certificate.
pub struct Object {
    /// Which of the keys it is the private half of.
    key: Option<usize>,
    attributes: Vec<(CK_ATTRIBUTE_TYPE, Vec<u8>)>,
}
fn long(number: CK_ULONG) -> Vec<u8> {
    number.to_ne_bytes().to_vec()
}
fn yes(is: bool) -> Vec<u8> {
    vec![if is { CK_TRUE } else { CK_FALSE }]
}
/// These say no more than that it is secret, and a program that asks has to hear so.
const SECRET: [CK_ATTRIBUTE_TYPE; 7] =
    [CKA_VALUE, CKA_PRIVATE_EXPONENT, CKA_PRIME_1, CKA_PRIME_2, CKA_EXPONENT_1, CKA_EXPONENT_2, CKA_COEFFICIENT];
impl Object {
    pub fn private_key(&self) -> Option<usize> {
        self.key
    }
    pub fn get(&self, kind: CK_ATTRIBUTE_TYPE) -> Result<&[u8], CK_RV> {
        if self.key.is_some() && SECRET.contains(&kind) {
            return Err(CKR_ATTRIBUTE_SENSITIVE);
        }
        self.attributes
            .iter()
            .find(|(one, _)| *one == kind)
            .map(|(_, value)| value.as_slice())
            .ok_or(CKR_ATTRIBUTE_TYPE_INVALID)
    }
}

pub fn objects_of(keys: &[Key]) -> Vec<Object> {
    let mut objects = Vec::new();
    let mut seen: Vec<&[u8]> = Vec::new();
    for (at, key) in keys.iter().enumerate() {
        // The same for the key and its certificate. Programs find one by the other.
        let id = &Sha256::digest(&key.id)[..20];
        let base = |class: CK_OBJECT_CLASS| {
            vec![
                (CKA_CLASS, long(class)),
                (CKA_TOKEN, yes(true)),
                (CKA_PRIVATE, yes(false)),
                (CKA_MODIFIABLE, yes(false)),
                (CKA_LABEL, key.name.clone().into_bytes()),
                (CKA_ID, id.to_vec()),
            ]
        };
        let numbers = match &key.kind {
            Kind::Rsa { modulus, exponent, .. } => vec![
                (CKA_KEY_TYPE, long(CKK_RSA)),
                (CKA_MODULUS, modulus.clone()),
                (CKA_MODULUS_BITS, long(8 * modulus.len() as CK_ULONG)),
                (CKA_PUBLIC_EXPONENT, exponent.clone()),
            ],
            Kind::Curve { point, .. } => vec![
                (CKA_KEY_TYPE, long(CKK_EC)),
                (CKA_EC_PARAMS, key.parameters.clone()),
                (CKA_EC_POINT, der::octets(point)),
            ],
            Kind::Ed25519 { point } => vec![
                (CKA_KEY_TYPE, long(CKK_EC_EDWARDS)),
                (CKA_EC_PARAMS, key.parameters.clone()),
                (CKA_EC_POINT, der::octets(point)),
            ],
        };
        let local = [(CKA_LOCAL, yes(true)), (CKA_DERIVE, yes(false))];

        let mut private = base(CKO_PRIVATE_KEY);
        private.extend(numbers.iter().cloned());
        private.extend(local.iter().cloned());
        for (kind, is) in [
            (CKA_SENSITIVE, true),
            (CKA_ALWAYS_SENSITIVE, true),
            (CKA_EXTRACTABLE, false),
            (CKA_NEVER_EXTRACTABLE, true),
            (CKA_SIGN, true),
            (CKA_SIGN_RECOVER, false),
            (CKA_DECRYPT, false),
            (CKA_UNWRAP, false),
            (CKA_ALWAYS_AUTHENTICATE, false),
        ] {
            private.push((kind, yes(is)));
        }
        let mut public = base(CKO_PUBLIC_KEY);
        public.extend(numbers);
        public.extend(local);
        for (kind, is) in [(CKA_VERIFY, true), (CKA_VERIFY_RECOVER, false), (CKA_ENCRYPT, false), (CKA_WRAP, false)] {
            public.push((kind, yes(is)));
        }
        objects.push(Object { key: Some(at), attributes: private });
        objects.push(Object { key: None, attributes: public });

        for (above, certificate) in key.certificates.iter().enumerate() {
            let Some(names) = der::names(certificate) else { continue };
            // Two keys can have the same authority above them.
            if above > 0 && seen.contains(&certificate.as_slice()) {
                continue;
            }
            seen.push(certificate);
            let mut attributes = base(CKO_CERTIFICATE);
            if above > 0 {
                for (kind, value) in &mut attributes {
                    match *kind {
                        CKA_LABEL => value.extend(format!(" authority {above}").bytes()),
                        CKA_ID => *value = Sha256::digest(certificate)[..20].to_vec(),
                        _ => {}
                    }
                }
            }
            attributes.extend([
                (CKA_CERTIFICATE_TYPE, long(CKC_X_509)),
                (CKA_TRUSTED, yes(false)),
                (CKA_VALUE, certificate.clone()),
                (CKA_SUBJECT, names.subject.to_vec()),
                (CKA_ISSUER, names.issuer.to_vec()),
                (CKA_SERIAL_NUMBER, names.serial.to_vec()),
            ]);
            objects.push(Object { key: None, attributes });
        }
    }
    objects
}
