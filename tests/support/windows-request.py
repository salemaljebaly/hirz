"""The request that a computer with Windows sends when it enrols by itself: no
names, only the facts about the computer ([MS-WCCE] 2.2.2.7.4)."""

import base64
import sys

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa


def written(tag: int, *parts: bytes) -> bytes:
    """One ASN.1 value in DER."""
    inner = b"".join(parts)
    size = len(inner)
    length = bytes([size]) if size < 128 else b"\x82" + size.to_bytes(2, "big")
    return bytes([tag]) + length + inner


key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
public = key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
texts = [written(0x0C, text.encode()) for text in (sys.argv[1], "SHOP\\PC1$", "taskhostw.exe")]
facts = written(0x30, written(0x02, b"\x05"), *texts)
client_information = bytes.fromhex("2b0601040182371514")
attribute = written(0x30, written(0x06, client_information), written(0x31, facts))
content = written(0x30, written(0x02, b"\x00"), written(0x30), public, written(0xA0, attribute))
signature = key.sign(content, padding.PKCS1v15(), hashes.SHA256())
sha256_with_rsa = bytes.fromhex("300d06092a864886f70d01010b0500")
print(base64.b64encode(written(0x30, content, sha256_with_rsa, written(0x03, b"\x00", signature))).decode())
