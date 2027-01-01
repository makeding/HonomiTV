"""HonoLink の待ち合わせと、ログインごとの直接接続を管理する。"""

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import secrets
import socket
from datetime import datetime
from typing import Any

import aiohttp
import anyio
from aiortc import (
    RTCConfiguration,
    RTCDataChannel,
    RTCIceServer,
    RTCPeerConnection,
    RTCSessionDescription,
)
from aiortc.exceptions import InvalidStateError
from cryptography.exceptions import InvalidSignature, InvalidTag
from cryptography.fernet import Fernet
from fastapi import HTTPException
from pqcrypto import InvalidSignatureError
from pqcrypto.sign import ml_dsa_65  # type: ignore[attr-defined]
from starlette.types import ASGIApp

from app import logging, schemas
from app.constants import DATA_DIR, JST, JWT_SECRET_KEY, TEST_SUFFIX
from app.models.LoginSession import LoginSession
from app.models.User import User
from app.utils.HonoLinkCipher import HonoLinkCipher
from app.utils.HonoLinkTransport import HonoLinkStream
from app.utils.LoginSessions import TokenHash


KEY_ALG = 'ml-dsa-65'
PUBLIC_KEY_SIZE = ml_dsa_65.PUBLIC_KEY_SIZE
SIGNAL_URL = 'wss://hono.fleth.link/v1/pair'
ALTERNATE_URL = 'wss://honolink-api.huggy.moe/v1/pair'
ICE_SERVERS = [RTCIceServer('stun:stun.cloudflare.com:3478')]
BINDING_CIPHER = Fernet(base64.urlsafe_b64encode(hashlib.sha256(f'honolink:{JWT_SECRET_KEY}'.encode()).digest()))
NETWORK_ERRORS = (aiohttp.ClientError, OSError, TimeoutError, InvalidStateError, InvalidSignature, InvalidSignatureError, InvalidTag, ValueError, KeyError, HTTPException)
ATTEMPTS: dict[str, 'Host'] = {}
ONLINE: dict[int, 'Host'] = {}
ENABLED_FILE = anyio.Path(DATA_DIR / f'honolink{TEST_SUFFIX}.enabled')
SETTINGS_LOCK = asyncio.Lock()
enabled = False


def Encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip('=')


def Decode(value: object) -> bytes:
    if not isinstance(value, str):
        raise ValueError('encoding')
    data = base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))
    if Encode(data) != value:
        raise ValueError('encoding')
    return data


def PeerClient(pc: RTCPeerConnection) -> tuple[str, int] | None:
    sctp = pc.sctp
    dtls = sctp.transport if sctp is not None else None
    ice = dtls.transport if dtls is not None else None
    conn = getattr(ice, '_connection', None)
    nominated = getattr(conn, '_nominated', None)
    if not nominated:
        return None
    pair = nominated.get(1) or next(iter(nominated.values()), None)
    if pair is None:
        return None
    host, port = pair.remote_addr
    if not host:
        return None
    try:
        address = ipaddress.ip_address(host)
        host = str(address.ipv4_mapped if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped else address)
    except ValueError:
        pass
    return (host, int(port))


class Host:
    """1 ログインの認証、確認画面と WebRTC 接続の寿命を所有する。"""

    def __init__(self, app: ASGIApp, user_id: int, owner: str, login: LoginSession | None, *, restore: bool = False):
        self.app = app
        self.user_id = user_id
        self.owner = owner
        self.login = login
        self.status = schemas.HonoLinkAttempt(id=secrets.token_urlsafe(24), state='connecting')
        self.approved = asyncio.Event()
        self.invitation: asyncio.Future[str] | None = None
        self.task: asyncio.Task[None] | None = None
        self.expiry_task: asyncio.Task[None] | None = None
        self.ws: aiohttp.ClientWebSocketResponse | None = None
        self.pc: RTCPeerConnection | None = None
        self.pending_pc: RTCPeerConnection | None = None
        self.binding = ''
        self.peer = ''
        self.applet = 'honomitv-honorebi'
        # 再連携では新しい鍵で招待し、起動時の復元だけで保存済みの鍵を読み込む。
        if restore:
            assert login is not None and login.honolink_binding
            record = json.loads(BINDING_CIPHER.decrypt(login.honolink_binding.encode()))
            if record.get('key_alg') != KEY_ALG or record.get('peer_alg') != KEY_ALG:
                raise ValueError('unsupported_key_alg')
            self.key = Decode(record['key'])
            self.public_bytes = Decode(record['public'])
            if len(self.key) != ml_dsa_65.SECRET_KEY_SIZE or len(self.public_bytes) != ml_dsa_65.PUBLIC_KEY_SIZE:
                raise ValueError('invalid_key')
            self.peer = record['peer']
            self.binding = record['session']
            self.applet = record.get('applet', 'honomitv-honorebi')
        else:
            self.public_bytes, self.key = ml_dsa_65.keygen()
        self.public = Encode(self.public_bytes)

    async def send(self, action: str, **fields: Any) -> None:
        assert self.ws is not None
        await self.ws.send_json({'type': action, 'request_id': secrets.token_hex(12), **fields})

    async def receive(self, event: str) -> dict[str, Any]:
        assert self.ws is not None
        while True:
            msg = await self.ws.receive()
            if msg.type != aiohttp.WSMsgType.TEXT:
                raise ConnectionError('disconnected')
            frame = json.loads(msg.data)
            if not isinstance(frame, dict):
                raise ValueError('frame')
            if frame['type'] == event:
                return frame
            if frame['type'] == 'error':
                raise ValueError(frame['code'])
            if frame['type'] not in ('pending', 'sent', 'closed'):
                raise ConnectionError('unexpected_event')

    async def connect(self, client: aiohttp.ClientSession) -> None:
        if not enabled:
            raise PermissionError('HONOLINK_DISABLED')
        try:
            async with asyncio.timeout(8):
                self.ws = await client.ws_connect(SIGNAL_URL, heartbeat=25, max_msg_size=65536)
        except (aiohttp.ClientConnectionError, TimeoutError, aiohttp.WSServerHandshakeError) as ex:
            if isinstance(ex, aiohttp.WSServerHandshakeError) and ex.status < 500:
                raise
            async with asyncio.timeout(8):
                self.ws = await client.ws_connect(ALTERNATE_URL, heartbeat=25, max_msg_size=65536)
        challenge = await self.receive('challenge')
        message = f"HonoLink/v1/device\n{KEY_ALG}\n{self.applet}\nhonomitv\n{self.public}\n{challenge['nonce']}"
        await self.send(
            'auth', application_id='honomitv', applet_id=self.applet, key_alg=KEY_ALG,
            public_key=self.public, signature=Encode(ml_dsa_65.sign(self.key, message.encode())),
        )
        await self.receive('ready')

    async def negotiate(self, match: dict[str, Any], pairing: bool) -> None:
        from app.routers.UsersRouter import IssueLogin

        cid = match['connection_id']
        peer = match['public_key']
        if not isinstance(cid, str) or match.get('key_alg') != KEY_ALG or (self.peer and self.peer != peer):
            raise ValueError('peer')
        peer_key = Decode(peer)
        if len(peer_key) != ml_dsa_65.PUBLIC_KEY_SIZE:
            raise ValueError('peer')

        async def ReceiveHandshake() -> bytes:
            frame = await self.receive('handshake')
            if frame['connection_id'] != cid:
                raise ValueError('connection_id')
            return Decode(frame['data'])

        async def SendHandshake(data: bytes) -> None:
            await self.send('handshake', connection_id=cid, data=Encode(data))

        async with asyncio.timeout(30):
            cipher = await HonoLinkCipher.negotiate(
                cid, pairing, peer, self.public, self.key, peer_key, ReceiveHandshake, SendHandshake,
                self.applet, 'honomitv-web' if self.applet == 'honomitv-web-honomitv' else 'honorebi',
            )

        async def SendSignal(kind: str, **fields: Any) -> None:
            encrypted = cipher.seal({'type': kind, **fields})
            await self.send('signal', connection_id=cid, ciphertext=Encode(encrypted))

        async def ReceiveSignal(kind: str) -> dict[str, Any]:
            frame = await self.receive('signal')
            if frame['connection_id'] != cid:
                raise ValueError('connection_id')
            return cipher.open(Decode(frame['ciphertext']), kind)

        # 宅内で交換した公開鍵が一致する場合だけ、既存のログインに接続先を追加する。
        # ここでは端末名やトークンを送信せず、視聴用の ICE / WebRTC も起動しない。
        if self.invitation is not None:
            assert self.login is not None
            await ReceiveSignal('upgrade')
            await SendSignal('accepted')
            await self.send('confirm', connection_id=cid)
            bound = await self.receive('bound')
            if bound['connection_id'] != cid:
                raise ValueError('binding')
            self.binding = bound['session']
            async with SETTINGS_LOCK:
                previous = ONLINE.get(self.login.id)
                await self.saveBinding(self.login)
                self.invitation = None
                ATTEMPTS.pop(self.status.id, None)
            if previous is not None:
                await previous.stop(True)
            await SendSignal('enabled')
            await self.receive('sent')
            self.status.state = 'connected'
            # 宅内での通信は従来の経路を保ち、外出先からの探索を待ち受ける。
            return

        # 初回は双方で照合が完了してから ICE 候補を交換する。公開側の承認通知とは独立して扱う。
        if pairing:
            device = await ReceiveSignal('device')
            if not isinstance(device.get('name'), str) or not 1 <= len(device['name'].strip()) <= 100:
                raise ValueError('device')
            self.status.device_name = device['name'].strip()
            self.status.verification = cipher.verification
            self.status.state = 'verify'
            await SendSignal('host', name=socket.gethostname())
            # 画面での確認中も切断を検知する。テレビの許可は家庭側の許可を受け取った後に届く。
            local = asyncio.create_task(self.approved.wait())
            remote = asyncio.create_task(ReceiveSignal('approved'))
            try:
                await asyncio.wait((local, remote), return_when=asyncio.FIRST_COMPLETED)
                if remote.done():
                    await remote
                    raise ValueError('premature_approval')
                await SendSignal('approved')
                await remote
            finally:
                local.cancel()
                remote.cancel()
                await asyncio.gather(local, remote, return_exceptions=True)

        # 各接続固有の認証済みハンドシェイクを SDP 署名とログインの確認にも結び付ける。
        prefix = f'HonoLink/e2e/1/sdp\n{cipher.context.hex()}\n'
        pc = self.pending_pc = RTCPeerConnection(RTCConfiguration(iceServers=ICE_SERVERS))
        control: asyncio.Future[RTCDataChannel | None] = asyncio.get_running_loop().create_future()
        inbox: asyncio.Queue[str] = asyncio.Queue(maxsize=8)
        token = ''
        streams: set[asyncio.Task[None]] = set()

        @pc.on('connectionstatechange')
        async def StateChanged() -> None:
            if pc.connectionState in ('failed', 'closed') and not control.done():
                control.set_result(None)
            if pc.connectionState == 'failed':
                await pc.close()
            if pc.connectionState == 'closed' and self.pc is pc:
                self.pc = None

        @pc.on('datachannel')
        def Channel(channel: RTCDataChannel) -> None:
            if channel.label == 'control' and not control.done():
                channel.on('message', inbox.put_nowait)
                channel.on('close', pc.close)
                control.set_result(channel)
            elif self.pc is pc and token and channel.label in ('http', 'ws'):
                stream = HonoLinkStream(self.app, channel, token, PeerClient(pc))
                streams.add(stream.task)
                stream.task.add_done_callback(streams.discard)
            else:
                channel.close()

        # DTLS フィンガープリントを含む SDP 全体に署名し、探索サービス上の端末鍵に結び付ける。
        async with asyncio.timeout(45):
            signal = await ReceiveSignal('offer')
            offer = signal['sdp']
            if not isinstance(offer, str):
                raise ValueError('offer')
            ml_dsa_65.verify(peer_key, (prefix + 'offer\n' + offer).encode(), Decode(signal['signature']))
            await pc.setRemoteDescription(RTCSessionDescription(sdp=offer, type='offer'))
            await pc.setLocalDescription(await pc.createAnswer())
            local = pc.localDescription
            assert local is not None
            answer = local.sdp
            signature = ml_dsa_65.sign(self.key, (prefix + 'answer\n' + answer).encode())
            await SendSignal('answer', sdp=answer, signature=Encode(signature))
            # 接続前に相手が ICE を打ち切った場合、次の探索を 45 秒の期限まで塞がない。
            # 開通後はシグナリングの切断を既存の直結へ伝播させない。
            closed = asyncio.create_task(self.receive('close'))
            try:
                await asyncio.wait((control, closed), return_when=asyncio.FIRST_COMPLETED)
                dc = control.result() if control.done() else None
                if dc is None:
                    raise ConnectionAbortedError('ice_disconnected')
            finally:
                closed.cancel()
                await asyncio.gather(closed, return_exceptions=True)
            hello = json.loads(await inbox.get())
            if hello['type'] != 'hello' or 'honolink' not in hello.get('capabilities', []):
                raise ValueError('capability')
            name = hello['device_name'].strip()
            if not 1 <= len(name) <= 100 or (pairing and name != self.status.device_name):
                raise ValueError('device')
            transcript = (prefix + offer + '\n' + answer).encode()
            proof = ''
            if self.login:
                proof = hmac.digest(bytes.fromhex(self.login.token_hash), transcript, 'sha256').hex()
            dc.send(json.dumps({'type': 'host', 'name': socket.gethostname(), 'proof': proof}))

        if pairing:
            # 利用者が確認したブラウザのログインが失効していれば新しいログインも発行しない。
            if not await LoginSession.filter(token_hash=self.owner, user_id=self.user_id, revoked=False, expires_at__gt=datetime.now(JST)).exists():
                raise ValueError('expired')
            dc.send('{"type":"approved"}')
            await self.send('confirm', connection_id=cid)
            vote = json.loads(await inbox.get())
            if vote['type'] != 'approved':
                raise ValueError('approval')
            bound = await self.receive('bound')
            if bound['connection_id'] != cid:
                raise ValueError('binding')
            self.binding, self.peer = bound['session'], peer
        else:
            vote = json.loads(await asyncio.wait_for(inbox.get(), timeout=15))
            if vote['type'] != 'resume':
                raise ValueError('resume')

        user = await User.get(id=self.user_id)
        peer_client = PeerClient(pc)
        peer_ip = peer_client[0] if peer_client is not None else None
        if self.login is None:
            issued = await IssueLogin(self.user_id, name, 'Pairing', peer_ip, honolink_capable=True)
            self.login = await LoginSession.get(token_hash=TokenHash(issued.access_token))
            credential = issued.access_token
        else:
            credential = vote['token']
            if not hmac.compare_digest(self.login.token_hash, TokenHash(credential)):
                raise ValueError('login')
            from app.routers.UsersRouter import GetCurrentUser
            await GetCurrentUser(credential)
            if peer_ip and self.login.ip_address != peer_ip:
                await LoginSession.filter(id=self.login.id).update(ip_address=peer_ip)
                self.login.ip_address = peer_ip

        login = self.login
        if pairing:
            await self.saveBinding(login)
        elif ONLINE.get(login.id) is not self:
            raise ValueError('revoked')
        token = credential
        dc.send(json.dumps({'type': 'connected', 'token': token, 'user_id': user.id, 'user_name': user.name}))
        # 新しい相手の端末鍵とログインの両方を確認するまで、視聴中の接続は維持する。
        previous = self.pc
        self.pc = pc
        self.pending_pc = None
        self.status.state = 'connected'
        if pairing:
            asyncio.get_running_loop().call_later(60, ATTEMPTS.pop, self.status.id, None)
        if previous is not None:
            await previous.close()

    async def saveBinding(self, login: LoginSession) -> None:
        record = json.dumps({
            'session': self.binding,
            'peer': self.peer,
            'peer_alg': KEY_ALG,
            'key_alg': KEY_ALG,
            'public': self.public,
            'key': Encode(self.key),
            'applet': self.applet,
        })
        encrypted = BINDING_CIPHER.encrypt(record.encode()).decode()
        # 招待後に解除・更新された連携を上書きせず、鍵確認済みの対応状況も同時に記録する。
        if not enabled or not await LoginSession.filter(
            id=login.id, revoked=False, expires_at__gt=datetime.now(JST), honolink_binding=login.honolink_binding,
        ).update(
            honolink_binding=encrypted,
            honolink_capable=login.honolink_capable or self.applet == 'honomitv-honorebi',
        ):
            raise ValueError('revoked')
        ONLINE[login.id] = self
        EndAtExpiry(self, login)

    async def run(self, pin: str | None = None) -> None:
        try:
            async with aiohttp.ClientSession() as client:
                while enabled:
                    try:
                        if self.invitation is not None:
                            async with asyncio.timeout(60):
                                await self.connect(client)
                                await self.send('register')
                                waiting = await self.receive('waiting')
                                self.invitation.set_result(waiting['pin'])
                                await self.negotiate(await self.receive('matched'), True)
                            continue
                        elif pin is not None:
                            async with asyncio.timeout(300):
                                await self.connect(client)
                                await self.send('claim', pin=pin)
                                match = await self.receive('matched')
                                await self.negotiate(match, True)
                            pin = None
                        else:
                            await self.connect(client)
                            await self.negotiate(await self.receive('found'), False)
                    except NETWORK_ERRORS as ex:
                        if pin is not None or self.invitation is not None:
                            self.status.error = 'rate_limited' if str(ex) == 'rate_limited' else 'connection_failed'
                            self.status.state = 'failed'
                            return
                        if self.pending_pc is not None and isinstance(ex, ConnectionAbortedError):
                            continue
                    else:
                        # 直結中も次の再接続を待ち受ける。
                        continue
                    finally:
                        if self.pending_pc is not None:
                            await self.pending_pc.close()
                            self.pending_pc = None
                        if self.ws is not None:
                            await self.ws.close()
                            self.ws = None
                    await asyncio.sleep(5)
        finally:
            if self.pc is not None:
                await self.pc.close()
                self.pc = None
            if self.invitation is not None and not self.invitation.done():
                self.invitation.set_exception(ConnectionError('HonoLink unavailable'))
            if self.login and ONLINE.get(self.login.id) is self:
                del ONLINE[self.login.id]
            if self.status.state not in ('connected', 'failed'):
                self.status.state = 'failed'
                self.status.error = 'connection_failed'
            if self.status.id in ATTEMPTS:
                asyncio.get_running_loop().call_later(60, ATTEMPTS.pop, self.status.id, None)

    async def stop(self, unbind: bool) -> None:
        if self.task is not None:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        if enabled and unbind and self.binding:
            try:
                async with asyncio.timeout(5), aiohttp.ClientSession() as client:
                    await self.connect(client)
                    await self.send('unbind', session=self.binding)
                    await self.receive('unbound')
            except NETWORK_ERRORS:
                logging.warning('[HonoLink] Discovery unavailable during unbind; local access has been revoked.')


def EndAtExpiry(host: Host, login: LoginSession) -> None:
    def Expire() -> None:
        if ONLINE.get(login.id) is host:
            host.expiry_task = asyncio.create_task(host.stop(True))

    timer = asyncio.get_running_loop().call_later((login.expires_at - datetime.now(JST)).total_seconds(), Expire)
    if host.task is not None:
        host.task.add_done_callback(lambda _: timer.cancel())


async def StopLogin(login: LoginSession) -> None:
    hosts = {host for host in ATTEMPTS.values() if host.status.state != 'connected'
             and (host.owner == login.token_hash or (host.login is not None and host.login.id == login.id))}
    if login.id in ONLINE:
        hosts.add(ONLINE.pop(login.id))
    await asyncio.gather(*(host.stop(True) for host in hosts))


async def StopAll() -> None:
    hosts = set(ONLINE.values()) | set(ATTEMPTS.values())
    ATTEMPTS.clear()
    ONLINE.clear()
    await asyncio.gather(*(host.stop(False) for host in hosts))


async def RestoreBindings(app: ASGIApp) -> None:
    global enabled
    enabled = await ENABLED_FILE.is_file()
    if not enabled:
        return
    for login in await LoginSession.filter(revoked=False, expires_at__gt=datetime.now(JST), honolink_binding__not_isnull=True):
        try:
            host = Host(app, login.user_id, '', login, restore=True)
        except ValueError:
            logging.warning(f'[HonoLink] Skipping incompatible binding for login session {login.id}.')
            continue
        ONLINE[login.id] = host
        host.task = asyncio.create_task(host.run())
        EndAtExpiry(host, login)
