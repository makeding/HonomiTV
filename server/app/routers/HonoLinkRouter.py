import asyncio
import time
from collections import deque
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.security import OAuth2PasswordBearer

from app import schemas
from app.constants import JST
from app.models.LoginSession import LoginSession
from app.models.User import User
from app.routers.UsersRouter import GetCurrentAdminUser, GetCurrentUser
from app.utils import HonoLink
from app.utils.LoginSessions import TokenHash


router = APIRouter(tags=['HonoLink'], prefix='/api/users/me')
type_token = OAuth2PasswordBearer(tokenUrl='users/token')
attempt_times: dict[int, deque[float]] = {}


def RequireEnabled() -> None:
    if not HonoLink.enabled:
        raise HTTPException(status_code=403, detail='HONOLINK_DISABLED')


async def GetAttempt(
    attempt_id: str,
    token: Annotated[str, Depends(type_token)],
    user: Annotated[User, Depends(GetCurrentUser)],
) -> HonoLink.Host:
    """開始したブラウザのログインにだけ照合と承認を許す。"""
    host = HonoLink.ATTEMPTS.get(attempt_id)
    if not host or host.owner != TokenHash(token) or host.user_id != user.id:
        raise HTTPException(status_code=404, detail='Pairing not found')
    return host


@router.get('/honolink-settings')
async def HonoLinkSettingsAPI(user: Annotated[User, Depends(GetCurrentUser)]) -> schemas.HonoLinkSettings:
    return schemas.HonoLinkSettings(enabled=HonoLink.enabled)


@router.put('/honolink-settings')
async def HonoLinkSettingsUpdateAPI(
    body: schemas.HonoLinkSettingsUpdate,
    request: Request,
    admin: Annotated[User, Depends(GetCurrentAdminUser)],
) -> schemas.HonoLinkSettings:
    """管理者の許可をデータディレクトリに保存し、config.yaml の更新や再起動を伴わず反映する。"""
    if body.enabled and not body.accepted_disclaimer:
        raise HTTPException(status_code=422, detail='Disclaimer acceptance required')
    async with HonoLink.SETTINGS_LOCK:
        if body.enabled != HonoLink.enabled:
            if body.enabled:
                await HonoLink.ENABLED_FILE.touch()
                await HonoLink.RestoreBindings(request.app)
            else:
                await HonoLink.ENABLED_FILE.unlink(missing_ok=True)
                HonoLink.enabled = False
                await HonoLink.StopAll()
        return schemas.HonoLinkSettings(enabled=HonoLink.enabled)


@router.post('/honolink-upgrade', status_code=201)
async def HonoLinkUpgradeAPI(
    body: schemas.HonoLinkUpgrade,
    request: Request,
    response: Response,
    token: Annotated[str, Depends(type_token)],
    user: Annotated[User, Depends(GetCurrentUser)],
) -> schemas.HonoLinkInvitation:
    """直接接続したログイン済みの端末と公開鍵を交換し、同じログインに外出先からの接続を追加する。"""
    RequireEnabled()
    # 別のサブネットからの直接接続も対象とし、HonoLink 経由の要求だけを区別する。
    if 'x-honomitv-remote' in request.headers:
        raise HTTPException(status_code=403, detail='HONOLINK_LAN_REQUIRED')
    try:
        raw_key = HonoLink.Decode(body.public_key)
        if len(raw_key) != HonoLink.PUBLIC_KEY_SIZE:
            raise ValueError('key_size')
    except ValueError as ex:
        raise HTTPException(status_code=422, detail='Invalid device key') from ex
    owner = TokenHash(token)
    login = await LoginSession.get(user_id=user.id, token_hash=owner)
    if not login.honolink_capable and body.application_id != 'honomitv-web':
        raise HTTPException(status_code=403, detail='HONOLINK_CAPABILITY_REQUIRED')
    if login.honolink_binding:
        raise HTTPException(status_code=409, detail='Already linked')
    RequireEnabled()
    if any(host.owner == owner and host.invitation is not None and host.status.state != 'failed'
           for host in HonoLink.ATTEMPTS.values()):
        raise HTTPException(status_code=409, detail='Upgrade already in progress')
    host = HonoLink.Host(request.app, user.id, owner, login)
    if body.application_id == 'honomitv-web':
        host.applet = 'honomitv-web-honomitv'
    host.peer = body.public_key
    host.invitation = asyncio.get_running_loop().create_future()
    HonoLink.ATTEMPTS[host.status.id] = host
    host.task = asyncio.create_task(host.run())
    try:
        pin = await asyncio.shield(host.invitation)
    except ConnectionError as ex:
        raise HTTPException(status_code=503, detail='HonoLink unavailable') from ex
    response.headers['Cache-Control'] = 'no-store'
    return schemas.HonoLinkInvitation(pin=pin, key_alg=HonoLink.KEY_ALG, public_key=host.public)


@router.post('/honolink', status_code=201)
async def HonoLinkClaimAPI(
    body: schemas.HonoLinkClaim,
    request: Request,
    token: Annotated[str, Depends(type_token)],
    user: Annotated[User, Depends(GetCurrentUser)],
) -> schemas.HonoLinkAttempt:
    """明示的に入力された外出先の PIN だけを HonoLink に送る。"""
    RequireEnabled()
    login = None
    if body.application_id == 'honomitv-web' and body.session_id is not None:
        raise HTTPException(status_code=422, detail='Browser pairing requires a new login')
    if body.session_id is not None:
        login = await LoginSession.filter(
            id=body.session_id, user_id=user.id, revoked=False, expires_at__gt=datetime.now(JST),
            honolink_capable=True, honolink_binding=None,
        ).get_or_none()
        if login is None:
            raise HTTPException(status_code=404, detail='Login session was not found')

    now = time.monotonic()
    attempts = attempt_times.setdefault(user.id, deque())
    while attempts and attempts[0] <= now - 60:
        attempts.popleft()
    if len(attempts) >= 5:
        raise HTTPException(status_code=429, detail='Too many pairing attempts', headers={'Retry-After': str(int(attempts[0] + 60 - now) + 1)})
    attempts.append(now)
    host = HonoLink.Host(request.app, user.id, TokenHash(token), login)
    if body.application_id == 'honomitv-web':
        host.applet = 'honomitv-web-honomitv'
    HonoLink.ATTEMPTS[host.status.id] = host
    host.task = asyncio.create_task(host.run(body.pin))
    return host.status


@router.get('/honolink/{attempt_id}')
async def HonoLinkStatusAPI(host: Annotated[HonoLink.Host, Depends(GetAttempt)]) -> schemas.HonoLinkAttempt:
    return host.status


@router.post('/honolink/{attempt_id}')
async def HonoLinkApproveAPI(host: Annotated[HonoLink.Host, Depends(GetAttempt)]) -> schemas.HonoLinkAttempt:
    RequireEnabled()
    if host.status.state != 'verify':
        raise HTTPException(status_code=409, detail='Not awaiting verification')
    host.status.state = 'pending'
    host.approved.set()
    return host.status


@router.delete('/honolink/{attempt_id}', status_code=204)
async def HonoLinkCancelAPI(host: Annotated[HonoLink.Host, Depends(GetAttempt)]) -> None:
    HonoLink.ATTEMPTS.pop(host.status.id, None)
    if host.status.state != 'connected':
        await host.stop(True)


@router.delete('/sessions/{session_id}/honolink', status_code=204)
async def HonoLinkDisableAPI(session_id: int, user: Annotated[User, Depends(GetCurrentUser)]) -> None:
    """宅内ログインを残してリモート接続だけを解除する。"""
    login = await LoginSession.filter(id=session_id, user_id=user.id, revoked=False, honolink_binding__not_isnull=True).get_or_none()
    if login is None:
        raise HTTPException(status_code=404, detail='Binding not found')
    await LoginSession.filter(id=login.id).update(honolink_binding=None)
    await HonoLink.StopLogin(login)
