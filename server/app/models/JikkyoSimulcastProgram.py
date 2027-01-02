# Type Hints を指定できるように
# ref: https://stackoverflow.com/a/33533514/17124142
from __future__ import annotations

import json
from datetime import datetime
from typing import cast

from tortoise import fields, transactions
from tortoise.fields import Field as TortoiseField
from tortoise.models import Model as TortoiseModel

from app.constants import JST
from app.schemas import Genre
from app.utils.JikkyoClient import JikkyoClient


class JikkyoSimulcastProgram(TortoiseModel):
    """
    TOKYO MX / BS11 / サンテレビ間で同一 EPG の同時放送と判定された番組情報を永続化するモデル。
    通常の programs テーブルは放送終了から 12 時間で削除されるため、過去の録画視聴時にも
    2 路・3 路の過去ログ合算を判定できるよう、同時放送に該当した番組だけを消さずに保持する。
    """

    # データベース上のテーブル名
    class Meta(TortoiseModel.Meta):
        table: str = 'jikkyo_simulcast_programs'

    id = fields.CharField(255, primary_key=True)
    channel_id = fields.CharField(255, db_index=True)
    jikkyo_id = fields.CharField(16, db_index=True)
    title = fields.TextField()
    description = fields.TextField()
    genres = cast(TortoiseField[list[Genre]], fields.JSONField(default=[], encoder=lambda x: json.dumps(x, ensure_ascii=False)))  # type: ignore
    start_time = fields.DatetimeField(db_index=True)
    end_time = fields.DatetimeField()
    merged_jikkyo_ids = cast(TortoiseField[list[str]], fields.JSONField(default=[], encoder=lambda x: json.dumps(x, ensure_ascii=False)))  # type: ignore


    @classmethod
    async def syncFromPrograms(cls, now: datetime | None = None) -> None:
        """
        現在の programs テーブルから同時放送対象局 (TOKYO MX / BS11 / サンテレビ) の EPG を照合し、
        2 路・3 路で一致した番組情報を永続テーブルへ保存・更新する。
        すでに放送終了した履歴レコードは削除せず保持し、未終了の将来枠で編成変更により
        同時放送でなくなったレコードだけを取り除く。

        Args:
            now (datetime | None): 放送終了判定に使う現在時刻 (省略時は現在の JST 時刻)
        """

        from app.models.Channel import Channel
        from app.models.Program import Program

        current_time = now if now is not None else datetime.now(JST)

        # 対象局グループに属する視聴可能チャンネルを抽出する (読み取りは書き込みトランザクション外で完結させる)
        channels = await Channel.filter(is_watchable=True).only('id', 'network_id', 'service_id')
        jikkyo_by_channel_id: dict[str, str] = {}
        for channel in channels:
            jikkyo_id = JikkyoClient.getBaseJikkyoChannelID(channel.network_id, channel.service_id)
            if jikkyo_id in JikkyoClient.SIMULCAST_MERGE_JIKKYO_IDS:
                jikkyo_by_channel_id[channel.id] = jikkyo_id

        # 2 局以上の対象チャンネルが存在しない環境では同時放送を判定できない
        if len(set(jikkyo_by_channel_id.values())) < 2:
            return

        programs = await Program.filter(
            channel_id__in = list(jikkyo_by_channel_id.keys()),
        ).order_by('start_time', 'id').only(
            'id', 'channel_id', 'title', 'description', 'genres', 'start_time', 'end_time',
        )
        if not programs:
            return

        # 開始時刻でソート済みのスライディングウィンドウにより、許容誤差内の他局 EPG とだけ比較する
        matched_jikkyo_ids_by_program_id: dict[str, set[str]] = {}
        tolerance_seconds = JikkyoClient.SIMULCAST_START_TIME_TOLERANCE_SECONDS
        program_count = len(programs)
        for index in range(program_count):
            program_a = programs[index]
            jikkyo_a = jikkyo_by_channel_id[program_a.channel_id]
            for next_index in range(index + 1, program_count):
                program_b = programs[next_index]
                if (program_b.start_time - program_a.start_time).total_seconds() > tolerance_seconds:
                    break
                jikkyo_b = jikkyo_by_channel_id[program_b.channel_id]
                if jikkyo_a == jikkyo_b:
                    continue
                if JikkyoClient.isSameSimulcastProgram(program_a, program_b):
                    matched_jikkyo_ids_by_program_id.setdefault(program_a.id, {jikkyo_a}).add(jikkyo_b)
                    matched_jikkyo_ids_by_program_id.setdefault(program_b.id, {jikkyo_b}).add(jikkyo_a)

        # 現在の programs に存在する ID だけ既存レコードと比較する (放送終了済みの過去履歴には一切触れない)
        current_program_ids = [program.id for program in programs]
        existing_records: dict[str, JikkyoSimulcastProgram] = {}
        for index in range(0, len(current_program_ids), 500):
            chunk_ids = current_program_ids[index:index + 500]
            for record in await cls.filter(id__in=chunk_ids):
                existing_records[record.id] = record

        to_create: list[JikkyoSimulcastProgram] = []
        to_update: list[JikkyoSimulcastProgram] = []
        to_delete_ids: list[str] = []

        for program in programs:
            matched_ids = matched_jikkyo_ids_by_program_id.get(program.id)
            existing = existing_records.get(program.id)

            if matched_ids is None:
                # 放送開始前・放送中の編成変更で同時放送でなくなった場合のみ削除し、放送終了済み履歴は残す
                if existing is not None and program.end_time > current_time:
                    to_delete_ids.append(program.id)
                continue

            jikkyo_id = jikkyo_by_channel_id[program.channel_id]
            ordered_merged_ids = [
                candidate_id
                for candidate_id in JikkyoClient.SIMULCAST_MERGE_JIKKYO_IDS
                if candidate_id in matched_ids
            ]
            genres_value = program.genres

            if existing is None:
                to_create.append(cls(
                    id = program.id,
                    channel_id = program.channel_id,
                    jikkyo_id = jikkyo_id,
                    title = program.title,
                    description = program.description,
                    genres = genres_value,
                    start_time = program.start_time,
                    end_time = program.end_time,
                    merged_jikkyo_ids = ordered_merged_ids,
                ))
            elif (
                existing.channel_id != program.channel_id
                or existing.jikkyo_id != jikkyo_id
                or existing.title != program.title
                or existing.description != program.description
                or existing.genres != genres_value
                or existing.start_time != program.start_time
                or existing.end_time != program.end_time
                or existing.merged_jikkyo_ids != ordered_merged_ids
            ):
                existing.channel_id = program.channel_id
                existing.jikkyo_id = jikkyo_id
                existing.title = program.title
                existing.description = program.description
                existing.genres = genres_value
                existing.start_time = program.start_time
                existing.end_time = program.end_time
                existing.merged_jikkyo_ids = ordered_merged_ids
                to_update.append(existing)

        # SQLite WAL モードの SQLITE_BUSY_SNAPSHOT を避けるため、書き込み専用トランザクションで反映する
        if to_create or to_update or to_delete_ids:
            for index in range(0, len(to_create), 500):
                async with transactions.in_transaction():
                    for record in to_create[index:index + 500]:
                        await record.save()
            for index in range(0, len(to_update), 500):
                async with transactions.in_transaction():
                    for record in to_update[index:index + 500]:
                        await record.save(force_update=True)
            for index in range(0, len(to_delete_ids), 500):
                async with transactions.in_transaction():
                    await cls.filter(id__in=to_delete_ids[index:index + 500]).delete()
