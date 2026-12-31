import asyncio
import hashlib
from collections import defaultdict

from fastapi import WebSocket, WebSocketDisconnect
from starlette.requests import HTTPConnection


# ログインを解除したとき、そのログインで開いた接続だけを閉じる。
SESSION_SOCKETS: dict[str, set[WebSocket]] = defaultdict(set)


def TokenHash(token: str) -> str:
    # 署名検証済み JWT のヘッダーとペイロード (jti を含む) で同じログインを識別する。
    return hashlib.sha256(token.rsplit('.', 1)[0].encode()).hexdigest()


def ForgetSocket(token: str, websocket: WebSocket) -> None:
    key = TokenHash(token)
    sockets = SESSION_SOCKETS.get(key)
    if sockets is not None:
        sockets.discard(websocket)
        if not sockets:
            del SESSION_SOCKETS[key]


def VisitorHost(connection: HTTPConnection) -> str:
    # Akebi が末尾に付けた接続元を使う。
    forwarded = connection.headers.get('x-forwarded-for')
    if forwarded:
        return forwarded.split(',')[-1].strip()
    return connection.client.host if connection.client else ''


async def DisconnectSession(token_hash: str) -> None:
    async def Close(websocket: WebSocket) -> None:
        try:
            await asyncio.wait_for(websocket.close(code=4001, reason='Session revoked'), timeout=3)
        except (TimeoutError, RuntimeError, WebSocketDisconnect):
            # 既に切断処理に入った接続も含めて認証済みの処理を終了する。
            pass

    await asyncio.gather(*(Close(socket) for socket in SESSION_SOCKETS.pop(token_hash, set())))
