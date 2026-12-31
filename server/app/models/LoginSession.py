from __future__ import annotations

from typing import TYPE_CHECKING, Literal, cast

from tortoise import fields
from tortoise.fields import Field as TortoiseField
from tortoise.models import Model as TortoiseModel


if TYPE_CHECKING:
    from app.models.User import User


class LoginSession(TortoiseModel):
    """ログインごとの端末情報と、トークンの期限が切れるまでの失効状態を保持する。"""

    class Meta(TortoiseModel.Meta):
        table = 'login_sessions'

    id = fields.IntField(primary_key=True)
    user: fields.ForeignKeyRelation[User] = \
        fields.ForeignKeyField('models.User', related_name=None, on_delete=fields.CASCADE)
    user_id: int
    token_hash = fields.CharField(max_length=64, unique=True)
    device_name = fields.TextField()
    login_method = cast(TortoiseField[Literal['Password', 'Pairing', 'Legacy']], fields.CharField(16))
    ip_address = fields.TextField(null=True)
    honolink_capable = fields.BooleanField(default=False)
    # リモート接続を承認したログインのみ、暗号化した端末鍵と探索情報を保存する。
    honolink_binding = fields.TextField(null=True)
    revoked = fields.BooleanField(default=False)
    last_seen_at = fields.DatetimeField()
    expires_at = fields.DatetimeField()
    created_at = fields.DatetimeField()
