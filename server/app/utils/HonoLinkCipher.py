"""中継から独立した端末間の鍵確認と、順序付きシグナリングの認証暗号。"""

import hashlib
import hmac
import json
import re
from collections.abc import Awaitable, Callable
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from cryptography.hazmat.primitives.asymmetric.x25519 import (
    X25519PrivateKey,
    X25519PublicKey,
)
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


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
        cls, cid: str, pairing: bool, tv: str, host: str, identity: Ed25519PrivateKey,
        peer: Ed25519PublicKey, receive: Callable[[], Awaitable[bytes]], send: Callable[[bytes], Awaitable[None]],
        applet: str, client: str,
    ) -> 'HonoLinkCipher':
        """署名・鍵のコミットメントを照合して、この接続の鍵を導出する。

        Args:
            cid, pairing: 接続 ID と初回照合の有無。
            tv, host: テレビと家庭側の端末公開鍵 (base64url)。
            identity, peer: 家庭側の署名鍵と照合対象のテレビ公開鍵。
            receive, send: 当該接続に限定したハンドシェイクの受信・送信処理。

        Returns:
            HonoLinkCipher: 鍵と照合文字列を共有したシグナリングチャネル。
        """
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', cid):
            raise ValueError('connection_id')
        mode = 'pair' if pairing else 'resume'
        prefix = f'HonoLink/e2e/1\n{applet}\n{client}\nhonomitv\n{mode}\n{cid}\n{tv}\n{host}\n'.encode()

        # テレビが一時鍵を確定してから家庭側の一時公開鍵を返す。
        commitment = await receive()
        if len(commitment) != 32:
            raise ValueError('commitment')
        ephemeral = X25519PrivateKey.generate()
        public = ephemeral.public_key().public_bytes_raw()
        await send(public + identity.sign(prefix + b'host' + commitment + public))

        # 端末署名を検証し、提示された一時鍵が最初のコミットメントと一致することを確認する。
        reveal = await receive()
        if len(reveal) != 96:
            raise ValueError('handshake')
        remote = reveal[:32]
        peer.verify(reveal[32:], prefix + b'tv' + commitment + public + remote)
        if not hmac.compare_digest(commitment, hashlib.sha256(prefix + remote).digest()):
            raise ValueError('commitment')

        context = hashlib.sha256(prefix + commitment + public + remote).digest()
        shared = ephemeral.exchange(X25519PublicKey.from_public_bytes(remote))
        material = HKDF(algorithm=hashes.SHA256(), length=69, salt=context, info=b'HonoLink/e2e/1/keys').derive(shared)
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
