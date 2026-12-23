"""A day in the life of a KMIP client, told with PyKMIP. Prints what it saw as JSON."""

import json
import sys
from kmip.core import enums
from kmip.core.factories.attributes import AttributeFactory
from kmip.core.objects import Attribute
from kmip.pie import objects
from kmip.pie.client import ProxyKmipClient

at = json.loads(sys.argv[1])
version = getattr(enums.KMIPVersion, "KMIP_" + at["version"].replace(".", "_"))
two = at["version"].startswith("2")
factory = AttributeFactory()
made = lambda name, value: factory.create_attribute(getattr(enums.AttributeType, name), value)
Mask = enums.CryptographicUsageMask
Algorithm = enums.CryptographicAlgorithm
seen = {}


def refused(work):
    try:
        work()
    except Exception as error:
        return getattr(getattr(error, "reason", None), "name", None) or str(error)
    return None


client = ProxyKmipClient(
    hostname=at["host"], port=at["port"], cert=at["cert"], key=at["key"], ca=at["ca"],
    config_file=at["config"], kmip_version=version,
)
name = "disk " + at["version"]
with client:
    key = client.create(Algorithm.AES, 256, name=name, cryptographic_usage_mask=[Mask.ENCRYPT, Mask.DECRYPT])
    seen["key"] = key
    seen["found"] = client.locate(attributes=[made("NAME", name)]) == [key]
    seen["not_found"] = client.locate(attributes=[made("NAME", "nobody")])
    seen["early"] = refused(lambda: client.encrypt(b"x", uid=key))
    client.activate(key)
    seen["twice"] = refused(lambda: client.activate(key))
    got = client.get(key)
    seen["material"] = got.value.hex()
    seen["length"] = got.cryptographic_length
    seen["again"] = client.get(key).value == got.value
    seen["attributes"] = sorted(client.get_attribute_list(key))
    _, attributes = client.get_attributes(key, ["State", "Name", "Cryptographic Length"])
    seen["some"] = [[str(a.attribute_name.value), str(a.attribute_value)] for a in attributes]
    _, everything = client.get_attributes(key)
    seen["all"] = len(everything)

    brought = objects.SymmetricKey(Algorithm.AES, 128, bytes(range(16)), [Mask.ENCRYPT, Mask.DECRYPT], "brought " + at["version"])
    other = client.register(brought)
    seen["brought"] = client.get(other).value.hex()
    seen["both"] = sorted(client.locate(attributes=[made("OBJECT_TYPE", enums.ObjectType.SYMMETRIC_KEY)])) == sorted([key, other])
    seen["one"] = len(client.locate(maximum_items=1))
    seen["second"] = client.locate(maximum_items=1, offset_items=1) == [key] if at["version"] >= "1.3" else True

    if at["version"] in ("1.2", "1.3"):
        gcm = {"block_cipher_mode": enums.BlockCipherMode.GCM}
        data, nonce = client.encrypt(b"attack at dawn", uid=key, cryptographic_parameters=gcm)
        seen["opened"] = client.decrypt(data, uid=key, cryptographic_parameters=gcm, iv_counter_nonce=nonce).decode()
        seen["changed"] = refused(lambda: client.decrypt(data[:-1] + bytes([data[-1] ^ 1]), uid=key, cryptographic_parameters=gcm, iv_counter_nonce=nonce))
        cbc = {"block_cipher_mode": enums.BlockCipherMode.CBC, "padding_method": enums.PaddingMethod.PKCS5}
        seen["cbc"] = refused(lambda: client.encrypt(b"x", uid=key, cryptographic_parameters=cbc))
        codes = client.create(Algorithm.HMAC_SHA256, 256, cryptographic_usage_mask=[Mask.MAC_GENERATE, Mask.MAC_VERIFY])
        client.activate(codes)
        _, code = client.mac(b"pay 5", uid=codes, algorithm=Algorithm.HMAC_SHA256)
        seen["mac"], seen["mac_key"] = code.hex(), client.get(codes).value.hex()

    if two:
        client.set_attribute(other, attribute_name="Sensitive", attribute_value=True)
        seen["sensitive"] = refused(lambda: client.get(other))
        seen["back"] = refused(lambda: client.set_attribute(other, attribute_name="Sensitive", attribute_value=False))
    else:
        renamed = Attribute(
            attribute_name=Attribute.AttributeName("Name"), attribute_index=Attribute.AttributeIndex(0),
            attribute_value=made("NAME", name + " new").attribute_value,
        )
        client.modify_attribute(key, attribute=renamed)
        seen["renamed"] = client.locate(attributes=[made("NAME", name + " new")]) == [key]
        client.delete_attribute(key, attribute_name="Name", attribute_index=0)
        seen["nameless"] = client.locate(attributes=[made("NAME", name + " new")])

    fresh = client.rekey(uid=other) if not two else None
    if fresh:
        seen["rekeyed"] = client.get(fresh).value != client.get(other).value
        seen["moved"] = client.locate(attributes=[made("NAME", "brought " + at["version"])]) == [fresh]

    seen["alive"] = refused(lambda: client.destroy(key))
    client.revoke(enums.RevocationReasonCode.CESSATION_OF_OPERATION, uid=key, revocation_message="The disk is gone")
    seen["after"] = client.get(key).value == got.value
    client.destroy(key)
    seen["gone"] = refused(lambda: client.get(key))
    versions = client.proxy.discover_versions()
    seen["versions"] = [str(v.major) + "." + str(v.minor) for v in versions.protocol_versions]
    query = client.proxy.query(query_functions=[enums.QueryFunction.QUERY_OPERATIONS, enums.QueryFunction.QUERY_OBJECTS, enums.QueryFunction.QUERY_SERVER_INFORMATION])
    seen["operations"] = len(query.operations)
    seen["vendor"] = str(query.vendor_identification)
print(json.dumps(seen))
