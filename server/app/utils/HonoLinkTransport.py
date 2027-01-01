"""認証済みの DataChannel を同一プロセスの HonomiTV API に接続する。"""

import asyncio
import json
from typing import Any
from urllib.parse import unquote

from aiortc import RTCDataChannel
from starlette.types import ASGIApp, Message, Scope


# 外部 URL、ローカル管理用 API、別の端末のログイン操作は転送先にしない。
API_ROOTS = {'channels', 'programs', 'streams', 'videos', 'series', 'recording', 'jikkyo', 'remote', 'captures', 'version'}
REQUEST_HEADERS = {'range', 'if-range', 'if-none-match', 'if-modified-since', 'accept', 'content-type', 'last-event-id'}
RESPONSE_HEADERS = {'content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'cache-control', 'x-channel-source-errors'}


class HonoLinkStream:
    """1 本の順序保証付きチャネルが 1 回の HTTP 要求または Cast 接続を所有する。"""

    def __init__(self, app: ASGIApp, channel: RTCDataChannel, token: str, client: tuple[str, int] | None = None):
        self.channel = channel
        self.inbox: asyncio.Queue[str | bytes] = asyncio.Queue(maxsize=128)
        self.writable = asyncio.Event()
        self.window = 512 * 1024
        channel.bufferedAmountLowThreshold = 128 * 1024
        channel.on('bufferedamountlow', self.writable.set)
        channel.on('message', self.receiveFrame)
        self.task = asyncio.create_task(self.run(app, token, client))
        channel.on('close', self.task.cancel)

    def receiveFrame(self, frame: str | bytes) -> None:
        if self.channel.label == 'http' and frame == 'ack':
            self.window = min(512 * 1024, self.window + 65536)
            self.writable.set()
        elif self.inbox.full():
            self.channel.close()
        else:
            self.inbox.put_nowait(frame)

    async def sendData(self, data: bytes) -> None:
        # Android 消費側の読み出しと SCTP の送信バッファの両方に合わせる。
        for index in range(0, len(data), 16384):
            part = data[index:index + 16384]
            while self.window < len(part) or self.channel.bufferedAmount > 256 * 1024:
                self.writable.clear()
                await self.writable.wait()
            self.window -= len(part)
            self.channel.send(part)

    async def run(self, app: ASGIApp, token: str, client: tuple[str, int] | None = None) -> None:
        channel = self.channel
        ws = channel.label == 'ws'
        try:
            first = await asyncio.wait_for(self.inbox.get(), timeout=10)
            meta: dict[str, Any] = json.loads(first)
            path, _, query = meta['path'].partition('?')
            decoded = unquote(path)
            method = meta['method']
            if not decoded.startswith('/api/') or '..' in decoded.split('/') or (
                decoded.split('/')[2] not in API_ROOTS
                and decoded != '/api/settings/client' and not decoded.startswith('/api/settings/client/')
                and not (decoded in ('/api/users/me', '/api/users/me/icon') and method == 'GET')
                and not (decoded == '/api/users/me/sessions/current' and method == 'DELETE')
            ):
                channel.send(json.dumps({'status': 403, 'headers': {}}))
                channel.send('end')
                return
            headers = [
                (b'host', b'honomitv.invalid'), (b'x-honomitv-remote', b'1'),
                (b'authorization', f'Bearer {token}'.encode('ascii')),
            ]
            for name, value in meta['headers'].items():
                if name.lower() in REQUEST_HEADERS:
                    headers.append((name.lower().encode('ascii'), value.encode('latin-1')))
            scope: Scope = {
                'type': 'websocket' if ws else 'http', 'asgi': {'version': '3.0', 'spec_version': '2.4'},
                'scheme': 'wss' if ws else 'https', 'method': method, 'http_version': '1.1',
                'path': decoded, 'raw_path': path.encode('ascii'), 'query_string': query.encode('ascii'),
                'headers': headers, 'client': client, 'server': ('honomitv.invalid', 443), 'subprotocols': [],
            }
            connected = False

            async def Receive() -> Message:
                nonlocal connected
                if ws and not connected:
                    connected = True
                    return {'type': 'websocket.connect'}
                frame = await self.inbox.get()
                if ws:
                    return {'type': 'websocket.receive', 'text': frame}
                if frame == 'end':
                    return {'type': 'http.request', 'body': b'', 'more_body': False}
                return {'type': 'http.request', 'body': frame, 'more_body': True}

            async def Send(message: Message) -> None:
                match message['type']:
                    case 'http.response.start':
                        response_headers = {
                            key.decode('ascii'): value.decode('latin-1') for key, value in message['headers']
                            if key.decode('ascii').lower() in RESPONSE_HEADERS
                        }
                        channel.send(json.dumps({'status': message['status'], 'headers': response_headers}))
                    case 'http.response.body':
                        await self.sendData(message.get('body', b''))
                        if not message.get('more_body', False):
                            channel.send('end')
                    case 'websocket.accept':
                        channel.send('open')
                    case 'websocket.send':
                        channel.send(message['text'])
                    case 'websocket.close':
                        channel.send('close:' + str(message.get('code', 1000)))
                    case _:
                        raise ValueError('Unsupported HonoLink response')

            await app(scope, Receive, Send)
        finally:
            if channel.readyState == 'open':
                channel.close()
