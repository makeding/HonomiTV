import asyncio
import ipaddress
import socket
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Annotated, Any

import psutil
from fastapi import (
    APIRouter,
    HTTPException,
    Path,
    Query,
    Request,
    WebSocket,
    WebSocketDisconnect,
    status,
)

from app import logging, schemas
from app.constants import JST
from app.routers.UsersRouter import GetCurrentUser
from app.utils.LoginSessions import (
    SESSION_SOCKETS,
    ForgetSocket,
    TokenHash,
    VisitorHost,
)


router = APIRouter(tags=['Remote Control'], prefix='/api/remote')


@dataclass
class RemoteDeviceConnection:
    """HonomiTV Server の現在のプロセスに接続中の Komorebi を表す。"""

    # 複数台のテレビへ正確に配送するため、Komorebi のインストールごとの UUID を保持する。
    device_id: str
    # Web クライアントへ人が判別できる名称を表示するため、接続時に申告された端末名を保持する。
    device_name: str
    # 同じ HonomiTV ユーザー以外から操作されないよう、認証済みユーザー ID を保持する。
    user_id: int
    # REST API から届いたコマンドを現在の受信機へ即時転送するため、WebSocket を保持する。
    websocket: WebSocket
    # 一覧で接続の新鮮さを判断できるよう、最後に受信した時刻を保持する。
    last_seen_at: datetime = field(default_factory=lambda: datetime.now(JST))
    # Web クライアントへ最後に受信した再生状態を返すため、プロセス内だけで状態を保持する。
    state: dict[str, Any] | None = None
    # 5 秒周期の State を肥大化させないよう、アートワーク画像はハッシュ単位で別保持する。
    artwork_hash: str | None = None
    artwork_data_url: str | None = None
    # 状態再送要求・アートワーク要求・コマンド転送が同じ WebSocket へ並行送信して競合しないよう直列化する。
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)


# オンライン状態は WebSocket の生存期間だけに対応するため、DB へ保存せずプロセス内で管理する。
REMOTE_DEVICE_CONNECTIONS: dict[tuple[int, str], RemoteDeviceConnection] = {}
# ブラウザ側はユーザーごとの部屋へ参加し、同じユーザーの Komorebi の状態変化だけを受信する。
REMOTE_DEVICE_SUBSCRIBERS: dict[tuple[int | None, bool], set[WebSocket]] = {}
REMOTE_DEVICE_CONNECTIONS_LOCK = asyncio.Lock()
REMOTE_WEBSOCKET_SEND_TIMEOUT_SECONDS = 3.0
MAX_REMOTE_ARTWORK_HASH_LENGTH = 128
MAX_REMOTE_ARTWORK_DATA_URL_LENGTH = 512 * 1024


def GetBearerToken(authorization: str | None) -> str | None:
    """
    Authorization ヘッダーから Bearer トークンを取得する。

    Args:
        authorization (str | None): Authorization ヘッダーの値。

    Returns:
        str | None: Bearer トークン。形式が異なる場合は None。
    """

    if authorization is None:
        return None
    scheme, separator, token = authorization.partition(' ')
    if separator == '' or scheme.lower() != 'bearer' or token.strip() == '':
        return None
    return token.strip()


_LOCAL_NETWORKS_CACHE_TTL_SECONDS = 60.0
_local_networks_cache: tuple[float, tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]] | None = None


def _GetLocalInterfaceNetworks() -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
    global _local_networks_cache
    now = time.monotonic()
    if _local_networks_cache is not None and (now - _local_networks_cache[0]) < _LOCAL_NETWORKS_CACHE_TTL_SECONDS:
        return _local_networks_cache[1]

    networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for interfaces in psutil.net_if_addrs().values():
        for interface in interfaces:
            if interface.family not in (socket.AF_INET, socket.AF_INET6) or interface.netmask is None:
                continue
            local = interface.address.split('%')[0]
            mask = interface.netmask.split('%')[0]
            prefix = ipaddress.ip_address(mask).packed.hex()
            prefix_length = sum(byte.bit_count() for byte in bytes.fromhex(prefix))
            networks.append(ipaddress.ip_network(f'{local}/{prefix_length}', strict=False))

    cached = tuple(networks)
    _local_networks_cache = (now, cached)
    return cached


def IsLocalVisitor(host: str) -> bool:
    address = ipaddress.ip_address(host)
    if address.is_loopback:
        return True
    for network in _GetLocalInterfaceNetworks():
        if address.version == network.version and address in network:
            return True
    return False


def HasLanAccess(connection: Request | WebSocket) -> bool:
    # トンネル出口のループバックアドレスを宅内の操作端末として扱わない。
    return 'x-honomitv-remote' not in connection.headers and IsLocalVisitor(VisitorHost(connection))


async def RemoteVisitor(request: Request) -> tuple[int | None, bool]:
    token = GetBearerToken(request.headers.get('Authorization'))
    local = HasLanAccess(request)
    if token is not None:
        return (await GetCurrentUser(token)).id, local
    if local:
        return None, True
    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail='Authentication required')


def BuildRemoteDeviceList(user_id: int | None, local: bool = False) -> schemas.RemoteDeviceList:
    """
    指定したユーザーが操作できるオンライン Komorebi の一覧を構築する。

    Args:
        user_id (int): 一覧を取得するユーザー ID。

    Returns:
        schemas.RemoteDeviceList: 現在の Server プロセスへ接続中のテレビ一覧。
    """

    devices = [
        schemas.RemoteDevice(
            device_id=connection.device_id,
            device_name=connection.device_name,
            last_seen_at=connection.last_seen_at,
            state=connection.state,
        )
        for connection in REMOTE_DEVICE_CONNECTIONS.values()
        if (connection.state or {}).get('access_mode', 'ACCOUNT') != 'OFF'
        and ((user_id is not None and connection.user_id == user_id) or
             (local and (connection.state or {}).get('access_mode') == 'LAN'))
    ]
    return schemas.RemoteDeviceList(devices=sorted(devices, key=lambda device: device.device_name))


async def BroadcastRemoteDeviceList(user_id: int) -> None:
    """
    指定したユーザーのブラウザへ最新のオンライン Komorebi 一覧を配信する。

    Args:
        user_id (int): 配信先となるユーザー ID。

    Returns:
        None: 配信完了後に戻る。
    """

    # WebSocket 送信中に接続一覧の更新を止めないよう、ロック内ではスナップショットだけを作る。
    async with REMOTE_DEVICE_CONNECTIONS_LOCK:
        rooms = [(key, list(subscribers), BuildRemoteDeviceList(*key).model_dump(mode='json'))
                 for key, subscribers in REMOTE_DEVICE_SUBSCRIBERS.items()
                 if key[0] == user_id or key[1]]

    deliveries = [(subscriber, payload) for _, subscribers, payload in rooms for subscriber in subscribers]
    if not deliveries:
        return

    async def send_one(subscriber: WebSocket, payload: dict[str, Any]) -> WebSocket | None:
        try:
            await asyncio.wait_for(
                subscriber.send_json(payload),
                timeout=REMOTE_WEBSOCKET_SEND_TIMEOUT_SECONDS,
            )
            return None
        except (TimeoutError, RuntimeError, WebSocketDisconnect) as ex:
            logging.warning('[RemoteControlRouter] Failed to broadcast the remote device list.', exc_info=ex)
            return subscriber

    # 1つの休眠タブのタイムアウトで他クライアントや受信ループが3秒止まらないよう並行送信する。
    results = await asyncio.gather(*(send_one(subscriber, payload) for subscriber, payload in deliveries))
    disconnected_subscribers = [subscriber for subscriber in results if subscriber is not None]

    # 配信中に切断を検出した購読者だけをユーザーの部屋から取り除く。
    if len(disconnected_subscribers) > 0:
        async with REMOTE_DEVICE_CONNECTIONS_LOCK:
            for key, _, _ in rooms:
                current_subscribers = REMOTE_DEVICE_SUBSCRIBERS.get(key)
                if current_subscribers is not None:
                    current_subscribers.difference_update(disconnected_subscribers)
                    if len(current_subscribers) == 0:
                        del REMOTE_DEVICE_SUBSCRIBERS[key]


async def SendToRemoteDevice(connection: RemoteDeviceConnection, payload: dict[str, Any]) -> None:
    """単一の受信機 WebSocket への JSON 送信を接続単位で直列化し、タイムアウト付きで送る。"""

    async def _send() -> None:
        async with connection.send_lock:
            await connection.websocket.send_json(payload)

    await asyncio.wait_for(_send(), timeout=REMOTE_WEBSOCKET_SEND_TIMEOUT_SECONDS)


async def RequestRemoteDeviceStates(user_id: int) -> None:
    """
    指定したユーザーのオンライン Komorebi へ、最新状態の再送を要求する。

    Args:
        user_id (int): 状態の再送を要求するユーザー ID。

    Returns:
        None: オンライン端末への要求送信完了後に戻る。
    """

    # ブラウザが部屋へ参加した時点の状態を確実に取得するため、同じユーザーの受信機だけへ再送要求を届ける。
    # 送信中に接続一覧の更新を止めないよう、ロック内では接続のスナップショットだけを作る。
    async with REMOTE_DEVICE_CONNECTIONS_LOCK:
        connections = [
            connection
            for connection in REMOTE_DEVICE_CONNECTIONS.values()
            if connection.user_id == user_id
        ]

    disconnected_connections: list[RemoteDeviceConnection] = []
    for connection in connections:
        try:
            await SendToRemoteDevice(connection, {'type': 'RequestState'})
        except (TimeoutError, RuntimeError, WebSocketDisconnect) as ex:
            # 半切断状態の受信機をオンライン一覧へ残すと、以後の部屋参加でも同じ送信待ちが繰り返されるため削除対象にする。
            disconnected_connections.append(connection)
            logging.warning(
                f'[RemoteControlRouter] Failed to request remote device state. [device_id: {connection.device_id}]',
                exc_info=ex,
            )

    # 送信中に同じ device_id の新しい接続へ置き換わる可能性があるため、失敗した接続と同一の場合だけ削除する。
    if len(disconnected_connections) > 0:
        async with REMOTE_DEVICE_CONNECTIONS_LOCK:
            for connection in disconnected_connections:
                connection_key = (connection.user_id, connection.device_id)
                if REMOTE_DEVICE_CONNECTIONS.get(connection_key) is connection:
                    del REMOTE_DEVICE_CONNECTIONS[connection_key]
        await BroadcastRemoteDeviceList(user_id)


async def BroadcastRemoteDeviceArtwork(
    user_id: int,
    device_id: str,
    artwork_hash: str,
    artwork_data_url: str,
) -> None:
    """
    受信したカバー画像を、対象テレビを閲覧できる購読ブラウザへ 1 回だけ配信する。
    """

    payload = {
        'type': 'Artwork',
        'device_id': device_id,
        'artwork_hash': artwork_hash,
        'artwork_data_url': artwork_data_url,
    }
    async with REMOTE_DEVICE_CONNECTIONS_LOCK:
        connection = REMOTE_DEVICE_CONNECTIONS.get((user_id, device_id))
        access_mode = (connection.state or {}).get('access_mode', 'ACCOUNT') if connection is not None else 'OFF'
        rooms = [
            (key, list(subscribers))
            for key, subscribers in REMOTE_DEVICE_SUBSCRIBERS.items()
            if access_mode != 'OFF'
            and ((key[0] is not None and key[0] == user_id) or (key[1] and access_mode == 'LAN'))
        ]

    disconnected_subscribers: list[WebSocket] = []
    for _, subscribers in rooms:
        for subscriber in subscribers:
            try:
                await asyncio.wait_for(
                    subscriber.send_json(payload),
                    timeout=REMOTE_WEBSOCKET_SEND_TIMEOUT_SECONDS,
                )
            except (TimeoutError, RuntimeError, WebSocketDisconnect) as ex:
                disconnected_subscribers.append(subscriber)
                logging.warning('[RemoteControlRouter] Failed to broadcast remote device artwork.', exc_info=ex)

    if len(disconnected_subscribers) > 0:
        async with REMOTE_DEVICE_CONNECTIONS_LOCK:
            for key, _ in rooms:
                current_subscribers = REMOTE_DEVICE_SUBSCRIBERS.get(key)
                if current_subscribers is not None:
                    current_subscribers.difference_update(disconnected_subscribers)
                    if len(current_subscribers) == 0:
                        del REMOTE_DEVICE_SUBSCRIBERS[key]


def FindVisibleRemoteConnection(
    user_id: int | None,
    local: bool,
    device_id: str,
) -> RemoteDeviceConnection | None:
    for connection in REMOTE_DEVICE_CONNECTIONS.values():
        if connection.device_id != device_id:
            continue
        access_mode = (connection.state or {}).get('access_mode', 'ACCOUNT')
        if access_mode == 'OFF':
            continue
        if (user_id is not None and connection.user_id == user_id) or (local and access_mode == 'LAN'):
            return connection
    return None


@router.websocket('/receiver/{device_id}')
async def RemoteControlReceiverAPI(
    websocket: WebSocket,
    device_id: Annotated[str, Path(min_length=1, max_length=128)],
    device_name: Annotated[str, Query(min_length=1, max_length=100)],
):
    """
    Komorebi をリモート操作対象として現在の HonomiTV Server プロセスへ登録する。

    Args:
        websocket (WebSocket): Komorebi との双方向接続。
        device_id (str): Komorebi のインストールごとに固定された UUID。
        device_name (str): Web クライアントに表示するテレビ名。

    Returns:
        None: WebSocket 切断まで接続と状態更新を処理する。
    """

    token = GetBearerToken(websocket.headers.get('Authorization'))
    if token is None:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason='Authorization required')
        return
    try:
        current_user = await GetCurrentUser(token)
    except HTTPException:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason='Invalid authorization')
        return

    await websocket.accept()
    SESSION_SOCKETS[TokenHash(token)].add(websocket)
    connection = RemoteDeviceConnection(
        device_id=device_id,
        device_name=device_name,
        user_id=current_user.id,
        websocket=websocket,
    )
    connection_key = (current_user.id, device_id)
    async with REMOTE_DEVICE_CONNECTIONS_LOCK:
        previous_connection = REMOTE_DEVICE_CONNECTIONS.get(connection_key)
        REMOTE_DEVICE_CONNECTIONS[connection_key] = connection
    if previous_connection is not None and previous_connection.websocket is not websocket:
        try:
            await asyncio.wait_for(
                previous_connection.websocket.close(
                    code=status.WS_1000_NORMAL_CLOSURE,
                    reason='Replaced by a new connection',
                ),
                timeout=REMOTE_WEBSOCKET_SEND_TIMEOUT_SECONDS,
            )
        except (TimeoutError, RuntimeError, WebSocketDisconnect) as ex:
            logging.warning(
                f'[RemoteControlRouter] Failed to close the replaced remote device. [device_id: {device_id}]',
                exc_info=ex,
            )

    logging.info(f'[RemoteControlRouter] Remote device connected. [device_id: {device_id}, user_id: {current_user.id}]')
    await BroadcastRemoteDeviceList(current_user.id)
    try:
        while True:
            message = await websocket.receive_json()
            connection.last_seen_at = datetime.now(JST)
            if message.get('type') == 'State':
                connection.state = message
                state_artwork_hash = message.get('artwork_hash')
                if not isinstance(state_artwork_hash, str) or state_artwork_hash != connection.artwork_hash:
                    connection.artwork_hash = None
                    connection.artwork_data_url = None
                await BroadcastRemoteDeviceList(current_user.id)
            elif message.get('type') == 'Artwork':
                artwork_hash = message.get('artwork_hash')
                artwork_data_url = message.get('artwork_data_url')
                if (
                    isinstance(artwork_hash, str)
                    and 0 < len(artwork_hash) <= MAX_REMOTE_ARTWORK_HASH_LENGTH
                    and isinstance(artwork_data_url, str)
                    and artwork_data_url.startswith('data:image/')
                    and len(artwork_data_url) <= MAX_REMOTE_ARTWORK_DATA_URL_LENGTH
                ):
                    connection.artwork_hash = artwork_hash
                    connection.artwork_data_url = artwork_data_url
                    await BroadcastRemoteDeviceArtwork(
                        current_user.id,
                        connection.device_id,
                        artwork_hash,
                        artwork_data_url,
                    )
    except WebSocketDisconnect:
        pass
    finally:
        ForgetSocket(token, websocket)
        # 新しい再接続で置き換え済みの場合は、新しい接続を古い finally で消さない。
        async with REMOTE_DEVICE_CONNECTIONS_LOCK:
            if REMOTE_DEVICE_CONNECTIONS.get(connection_key) is connection:
                del REMOTE_DEVICE_CONNECTIONS[connection_key]
        logging.info(f'[RemoteControlRouter] Remote device disconnected. [device_id: {device_id}]')
        await BroadcastRemoteDeviceList(current_user.id)


@router.websocket('/devices/ws')
async def RemoteDeviceSubscriberAPI(websocket: WebSocket):
    """
    ブラウザをログイン中ユーザーのリモートデバイス更新部屋へ参加させる。

    Args:
        websocket (WebSocket): Web クライアントとの購読接続。

    Returns:
        None: WebSocket 切断まで最新状態を配信する。
    """

    # ブラウザの WebSocket API は Authorization ヘッダーを設定できないため、接続後の最初のメッセージで認証する。
    await websocket.accept()
    try:
        authentication_message = await asyncio.wait_for(websocket.receive_json(), timeout=10)
    except TimeoutError:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason='Authentication required')
        return
    except WebSocketDisconnect:
        return

    token: object = authentication_message.get('token') if authentication_message.get('type') == 'Authenticate' else None
    user_id: int | None = None
    local = HasLanAccess(websocket)
    if isinstance(token, str):
        try:
            current_user = await GetCurrentUser(token)
        except HTTPException:
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason='Invalid authorization')
            return
        user_id = current_user.id
        SESSION_SOCKETS[TokenHash(token)].add(websocket)
    elif not local:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason='Authentication required')
        return

    # 認証できた接続だけを同じユーザーの部屋へ追加する。
    async with REMOTE_DEVICE_CONNECTIONS_LOCK:
        REMOTE_DEVICE_SUBSCRIBERS.setdefault((user_id, local), set()).add(websocket)

    try:
        # 初期配信は参加した自身の WebSocket にのみ送信し、既存の他クライアントへ不要なブロードキャストを送らない。
        async with REMOTE_DEVICE_CONNECTIONS_LOCK:
            initial_payload = BuildRemoteDeviceList(user_id, local).model_dump(mode='json')
        await asyncio.wait_for(
            websocket.send_json(initial_payload),
            timeout=REMOTE_WEBSOCKET_SEND_TIMEOUT_SECONDS,
        )
        # 続けてオンラインの各テレビへ再送を要求し、ブラウザ参加直前の状態変化や古いスナップショットを解消する。
        if user_id is not None:
            await RequestRemoteDeviceStates(user_id)
        while True:
            message = await websocket.receive_json()
            if not isinstance(message, dict) or message.get('type') != 'RequestArtwork':
                continue
            device_id = message.get('device_id')
            artwork_hash = message.get('artwork_hash')
            if (
                not isinstance(device_id, str)
                or not isinstance(artwork_hash, str)
                or not (0 < len(artwork_hash) <= MAX_REMOTE_ARTWORK_HASH_LENGTH)
            ):
                continue
            async with REMOTE_DEVICE_CONNECTIONS_LOCK:
                connection = FindVisibleRemoteConnection(user_id, local, device_id)
                cached_data_url = (
                    connection.artwork_data_url
                    if connection is not None and connection.artwork_hash == artwork_hash
                    else None
                )
            if connection is None:
                continue
            if cached_data_url is not None:
                await asyncio.wait_for(
                    websocket.send_json({
                        'type': 'Artwork',
                        'device_id': device_id,
                        'artwork_hash': artwork_hash,
                        'artwork_data_url': cached_data_url,
                    }),
                    timeout=REMOTE_WEBSOCKET_SEND_TIMEOUT_SECONDS,
                )
            else:
                try:
                    await SendToRemoteDevice(
                        connection,
                        {
                            'type': 'RequestArtwork',
                            'artwork_hash': artwork_hash,
                        },
                    )
                except (TimeoutError, RuntimeError, WebSocketDisconnect) as ex:
                    logging.warning(
                        f'[RemoteControlRouter] Failed to request remote device artwork. [device_id: {device_id}]',
                        exc_info=ex,
                    )
    except WebSocketDisconnect:
        pass
    finally:
        if isinstance(token, str):
            ForgetSocket(token, websocket)
        async with REMOTE_DEVICE_CONNECTIONS_LOCK:
            subscribers = REMOTE_DEVICE_SUBSCRIBERS.get((user_id, local))
            if subscribers is not None:
                subscribers.discard(websocket)
                if len(subscribers) == 0:
                    del REMOTE_DEVICE_SUBSCRIBERS[(user_id, local)]


@router.get('/devices', response_model=schemas.RemoteDeviceList)
async def RemoteDeviceListAPI(request: Request):
    """
    現在ログイン中のユーザーが操作できるオンライン Komorebi の一覧を取得する。

    Args:
        current_user (User): JWT から解決したログイン中のユーザー。

    Returns:
        schemas.RemoteDeviceList: 現在の Server プロセスへ接続中のテレビ一覧。
    """

    user_id, local = await RemoteVisitor(request)
    async with REMOTE_DEVICE_CONNECTIONS_LOCK:
        return BuildRemoteDeviceList(user_id, local)


@router.post('/devices/{device_id}/commands', response_model=schemas.RemoteCommandAccepted)
async def RemoteCommandAPI(
    command: schemas.RemoteCommand,
    request: Request,
    device_id: Annotated[str, Path(min_length=1, max_length=128)],
):
    """
    指定したオンライン Komorebi へコマンドを即時転送する。

    Args:
        command (schemas.RemoteCommand): Komorebi に実行させる操作。
        current_user (User): JWT から解決したログイン中のユーザー。
        device_id (str): 操作対象の Komorebi ID。

    Returns:
        schemas.RemoteCommandAccepted: 転送したコマンドの一意 ID。
    """

    user_id, local = await RemoteVisitor(request)
    async with REMOTE_DEVICE_CONNECTIONS_LOCK:
        connection = next((item for item in REMOTE_DEVICE_CONNECTIONS.values() if item.device_id == device_id and
            ((item.user_id == user_id and (item.state or {}).get('access_mode', 'ACCOUNT') != 'OFF') or
             (local and (item.state or {}).get('access_mode') == 'LAN'))), None)
    if connection is None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail='Remote device is offline')

    command_id = str(uuid.uuid4())
    try:
        await SendToRemoteDevice(
            connection,
            {
                'type': 'Command',
                'command_id': command_id,
                'command': command.model_dump(mode='json'),
            },
        )
    except (TimeoutError, RuntimeError, WebSocketDisconnect) as ex:
        # 応答不能な受信機はオンライン扱いを継続せず、同じ接続だけを一覧から取り除く。
        async with REMOTE_DEVICE_CONNECTIONS_LOCK:
            if REMOTE_DEVICE_CONNECTIONS.get((connection.user_id, device_id)) is connection:
                del REMOTE_DEVICE_CONNECTIONS[(connection.user_id, device_id)]
        await BroadcastRemoteDeviceList(connection.user_id)
        logging.warning(f'[RemoteControlRouter] Failed to send remote command. [device_id: {device_id}]', exc_info=ex)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail='Remote device is offline') from ex
    return schemas.RemoteCommandAccepted(command_id=command_id)
