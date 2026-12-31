"""パスワードと端末連携で発行したログインを、実際のアカウント API から管理する。"""

import httpx2 as httpx

from app.routers.UsersRouter import GenerateAccessToken


async def test_login_sessions(client: httpx.AsyncClient, admin_headers: dict[str, str]) -> None:
    credentials = {'username': 'session-user', 'password': 'password'}
    created = await client.post('/api/users', json=credentials)
    assert created.status_code == 201
    login = await client.post('/api/users/token', data=credentials)
    headers = {'Authorization': f'Bearer {login.json()["access_token"]}'}
    path = '/api/users/me/sessions'
    assert (await client.get(path)).status_code == 401
    device = await client.post('/api/users/device-auth', json={'device_name': 'リビング'}, headers={'X-Forwarded-For': '192.168.1.5'})
    assert device.status_code == 201
    code = {'user_code': device.json()['user_code']}
    secret = {'device_code': device.json()['device_code']}
    assert (await client.post('/api/users/device-auth/preview', json=code)).status_code == 401
    preview = await client.post('/api/users/device-auth/preview', json=code, headers=headers)
    assert preview.json()['device_name'] == 'リビング'
    assert preview.json()['different_ip'] is True
    assert 'device_code' not in preview.json()
    assert (await client.post('/api/users/device-auth/approve', json=code, headers=headers)).status_code == 204
    paired = await client.post('/api/users/device-auth/token', json=secret)
    assert paired.status_code == 200
    assert (await client.post('/api/users/device-auth/token', json=secret)).status_code == 404
    tv = {'Authorization': f'Bearer {paired.json()["access_token"]}'}
    browser, receiver = (await client.get(path, headers=headers)).json()
    assert browser['is_current'] and browser['login_method'] == 'Password'
    assert not receiver['is_current'] and receiver['device_name'] == 'リビング'
    assert 'token_hash' not in receiver
    assert (await client.get(path, headers=tv)).json()[0]['id'] == receiver['id']
    target = f'{path}/{receiver["id"]}'
    assert (await client.delete(target, headers=admin_headers)).status_code == 404
    assert (await client.delete(target, headers=headers)).status_code == 204
    assert (await client.get('/api/users/me', headers=tv)).status_code == 401
    assert (await client.get(path, headers=headers)).json() == [browser]

    # 更新前のログインは初回リクエストで一覧に現れ、失効後の再送では復活しない。
    legacy = {'Authorization': f'Bearer {GenerateAccessToken(created.json()["id"])}'}
    assert (await client.get(path, headers=legacy)).json()[0]['login_method'] == 'Legacy'
    assert (await client.delete(f'{path}/current', headers=legacy)).status_code == 204
    assert (await client.get(path, headers=legacy)).status_code == 401
    assert (await client.delete('/api/users/me', headers=headers)).status_code == 204
