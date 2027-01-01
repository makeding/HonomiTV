"""中継から独立した端末間の鍵確認と、順序付きシグナリングの認証暗号。"""

import hashlib
import hmac
import json
import re
from collections.abc import Awaitable, Callable
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.x25519 import (
    X25519PrivateKey,
    X25519PublicKey,
)
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from pqcrypto.kem import ml_kem_768  # type: ignore[attr-defined]
from pqcrypto.sign import ml_dsa_65  # type: ignore[attr-defined]


E2E_SUITE = 'ml-dsa-65+x25519-ml-kem-768'
_SUITE_BYTES = E2E_SUITE.encode()


def _split_u16(data: bytes) -> tuple[bytes, bytes]:
    if len(data) < 2:
        raise ValueError('handshake')
    length = int.from_bytes(data[:2], 'big')
    if len(data) < 2 + length:
        raise ValueError('handshake')
    return data[2:2 + length], data[2 + length:]


class HonoLinkCipher:
    """一つの接続だけで使う送受信鍵。連番は中継の値を参照せず、方向別に進める。"""

    def __init__(self, material: bytes, context: bytes) -> None:
        self._receive = AESGCM(material[:32])
        self._send = AESGCM(material[32:64])
        self._read_index = 0
        self._write_index = 0
        self.context = context
        self.verification = material[64:].hex().upper()

    @classmethod
    async def negotiate(
        cls, cid: str, pairing: bool, tv: str, host: str, identity: bytes,
        peer: bytes, receive: Callable[[], Awaitable[bytes]], send: Callable[[bytes], Awaitable[None]],
        applet: str, client: str,
    ) -> 'HonoLinkCipher':
        """署名・鍵のコミットメントを照合して、この接続の鍵を導出する。

        Args:
            cid, pairing: 接続 ID と初回照合の有無。
            tv, host: テレビと家庭側の端末公開鍵 (base64url)。
            identity, peer: 家庭側の ML-DSA-65 秘密鍵と照合対象のテレビ ML-DSA-65 公開鍵。
            receive, send: 当該接続に限定したハンドシェイクの受信・送信処理。

        Returns:
            HonoLinkCipher: 鍵と照合文字列を共有したシグナリングチャネル。
        """
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', cid):
            raise ValueError('connection_id')
        mode = 'pair' if pairing else 'resume'
        prefix = f'HonoLink/e2e/1\n{E2E_SUITE}\n{applet}\n{client}\nhonomitv\n{mode}\n{cid}\n{tv}\n{host}\n'.encode()

        # テレビが一時 X25519 鍵をコミットし、一時 ML-KEM-768 カプセル化鍵を提示する。
        msg1 = await receive()
        header_len = 1 + len(_SUITE_BYTES)
        if len(msg1) < header_len + 32 + 2 or msg1[0] != len(_SUITE_BYTES) or msg1[1:header_len] != _SUITE_BYTES:
            raise ValueError('suite')
        commitment = msg1[header_len:header_len + 32]
        ek, tail = _split_u16(msg1[header_len + 32:])
        if tail or len(ek) != ml_kem_768.PUBLIC_KEY_SIZE:
            raise ValueError('handshake')

        ephemeral = X25519PrivateKey.generate()
        public = ephemeral.public_key().public_bytes_raw()
        ct, ss_kem = ml_kem_768.encaps(ek)
        host_eph = public + ct
        sig_host = ml_dsa_65.sign(identity, prefix + b'host' + commitment + ek + host_eph)
        await send(len(host_eph).to_bytes(2, 'big') + host_eph + sig_host)

        # 端末署名を検証し、提示された一時 X25519 鍵が最初のコミットメントと一致することを確認する。
        reveal = await receive()
        remote_x, sig_tv = _split_u16(reveal)
        if len(remote_x) != 32:
            raise ValueError('handshake')
        transcript = commitment + ek + host_eph + remote_x
        ml_dsa_65.verify(peer, prefix + b'tv' + transcript, sig_tv)
        if not hmac.compare_digest(commitment, hashlib.sha256(prefix + remote_x).digest()):
            raise ValueError('commitment')

        context = hashlib.sha256(prefix + transcript).digest()
        ss_x = ephemeral.exchange(X25519PublicKey.from_public_bytes(remote_x))
        material = HKDF(algorithm=hashes.SHA256(), length=69, salt=context, info=b'HonoLink/e2e/1/keys').derive(ss_kem + ss_x)
        return cls(material, context)

    def seal(self, message: dict[str, Any]) -> bytes:
        """次の送信番号で暗号化し、タグを含むバイト列を返す。"""
        nonce = self._write_index.to_bytes(12, 'big')
        self._write_index += 1
        return self._send.encrypt(nonce, json.dumps(message).encode(), self.context)

    def open(self, ciphertext: bytes, expected: str) -> dict[str, Any]:
        """次の番号・接続・処理段階のすべてが一致したメッセージだけを受理する。"""
        nonce = self._read_index.to_bytes(12, 'big')
        message = json.loads(self._receive.decrypt(nonce, ciphertext, self.context))
        if not isinstance(message, dict) or message.get('type') != expected:
            raise ValueError('unexpected_signal')
        self._read_index += 1
        return message
