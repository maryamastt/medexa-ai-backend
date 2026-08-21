"""Assert-based self-check for PHI encrypt/decrypt/hash helpers."""
from apps.common.encryption import decrypt, encrypt, hash_value


def _check():
    plain = "784-1990-1234567-1"
    enc = encrypt(plain)
    assert enc is not None and isinstance(enc, (bytes, memoryview))
    assert decrypt(enc) == plain
    assert hash_value(plain) == hash_value(plain)
    assert hash_value(plain) != hash_value(plain + "x")
    assert encrypt(None) is None
    assert decrypt(None) is None
    print("ok: encryption helpers")


if __name__ == "__main__":
    _check()
