from __future__ import annotations

from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import pytest
import pytest_asyncio
from tortoise import Tortoise

from app import schemas
from app.constants import DATABASE_CONFIG, JST
from app.models.Channel import Channel
from app.models.JikkyoSimulcastProgram import JikkyoSimulcastProgram
from app.models.Program import Program
from app.models.RecordedProgram import RecordedProgram
from app.utils.JikkyoClient import JikkyoClient


ANIME_GENRES: list[schemas.Genre] = [schemas.Genre(major='アニメ・特撮', middle='国内アニメ')]
VARIETY_GENRES: list[schemas.Genre] = [schemas.Genre(major='バラエティ', middle='トークバラエティ')]


@dataclass
class FakeProgram:
    title: str
    genres: list[schemas.Genre]
    description: str
    start_time: datetime
    end_time: datetime


def _dt(hour: int, minute: int = 0, second: int = 0) -> datetime:
    return datetime(2027, 1, 3, hour, minute, second, tzinfo=JST)


class TestSimulcastProgramMatching:
    """TOKYO MX / BS11 / サンテレビ間の同時放送 EPG 一致判定を検証する。"""

    def test_matches_same_anime_with_station_formatting_differences(self) -> None:
        mx = FakeProgram(
            title='[新]葬送のフリーレン #01「冒険の終わり」',
            genres=ANIME_GENRES,
            description='勇者ヒンメルの死をきっかけに旅立つ。',
            start_time=_dt(0, 0),
            end_time=_dt(0, 30),
        )
        bs11 = FakeProgram(
            title='【アニメ】葬送のフリーレン　第1話「冒険の終わり」[字]',
            genres=ANIME_GENRES,
            description='あらすじ',
            start_time=_dt(0, 0),
            end_time=_dt(0, 30),
        )
        sun = FakeProgram(
            title='葬送のフリーレン #1',
            genres=ANIME_GENRES,
            description='',
            start_time=_dt(0, 0),
            end_time=_dt(0, 29),
        )

        assert JikkyoClient.isSameSimulcastProgram(mx, bs11) is True
        assert JikkyoClient.isSameSimulcastProgram(mx, sun) is True
        assert JikkyoClient.isSameSimulcastProgram(bs11, sun) is True

    def test_matches_when_one_station_omits_episode_number(self) -> None:
        mx = FakeProgram(
            title='BanG Dream! Ave Mujica #5',
            genres=ANIME_GENRES,
            description='',
            start_time=_dt(0, 0),
            end_time=_dt(0, 30),
        )
        bs11 = FakeProgram(
            title='BanG Dream! Ave Mujica',
            genres=ANIME_GENRES,
            description='',
            start_time=_dt(0, 0),
            end_time=_dt(0, 30),
        )
        assert JikkyoClient.isSameSimulcastProgram(mx, bs11) is True

    def test_matches_special_without_episode_number_when_normalized_title_matches(self) -> None:
        mx = FakeProgram(
            title='[字]新春アニメ特番スペシャル',
            genres=VARIETY_GENRES,
            description='',
            start_time=_dt(22, 0),
            end_time=_dt(23, 0),
        )
        bs11 = FakeProgram(
            title='新春アニメ特番スペシャル[デ]',
            genres=VARIETY_GENRES,
            description='',
            start_time=_dt(22, 0),
            end_time=_dt(23, 0),
        )
        assert JikkyoClient.isSameSimulcastProgram(mx, bs11) is True

    def test_rejects_different_episodes_at_same_timeslot(self) -> None:
        mx = FakeProgram(
            title='葬送のフリーレン #12「本物の勇者」',
            genres=ANIME_GENRES,
            description='',
            start_time=_dt(0, 0),
            end_time=_dt(0, 30),
        )
        sun = FakeProgram(
            title='葬送のフリーレン #11「北側諸国の冬」',
            genres=ANIME_GENRES,
            description='',
            start_time=_dt(0, 0),
            end_time=_dt(0, 30),
        )
        assert JikkyoClient.isSameSimulcastProgram(mx, sun) is False

    def test_rejects_delayed_broadcast_outside_time_tolerance(self) -> None:
        mx = FakeProgram(
            title='葬送のフリーレン #12',
            genres=ANIME_GENRES,
            description='',
            start_time=_dt(0, 0),
            end_time=_dt(0, 30),
        )
        bs11 = FakeProgram(
            title='葬送のフリーレン #12',
            genres=ANIME_GENRES,
            description='',
            start_time=_dt(0, 30),
            end_time=_dt(1, 0),
        )
        assert JikkyoClient.isSameSimulcastProgram(mx, bs11) is False

    def test_rejects_generic_shopping_and_off_air_slots(self) -> None:
        for title in ('テレビショッピング', '放送休止', '天気予報', '番組情報がありません'):
            a = FakeProgram(title=title, genres=[], description='', start_time=_dt(3, 0), end_time=_dt(3, 30))
            b = FakeProgram(title=title, genres=[], description='', start_time=_dt(3, 0), end_time=_dt(3, 30))
            assert JikkyoClient.isSameSimulcastProgram(a, b) is False


@pytest_asyncio.fixture
async def db_session() -> AsyncGenerator[None]:
    await Tortoise.init(config=DATABASE_CONFIG)
    try:
        yield
    finally:
        await Tortoise.close_connections()


async def _create_channel(
    channel_id: str,
    network_id: int,
    service_id: int,
    channel_type: str,
    name: str,
    remocon_id: int,
    channel_number: str,
) -> Channel:
    return await Channel.create(
        id=channel_id,
        display_channel_id=channel_id,
        network_id=network_id,
        service_id=service_id,
        transport_stream_id=1,
        remocon_id=remocon_id,
        channel_number=channel_number,
        type=channel_type,
        name=name,
        jikkyo_force=None,
        is_subchannel=False,
        is_radiochannel=False,
        is_watchable=True,
    )


async def _create_program(
    program_id: str,
    channel: Channel,
    title: str,
    start_time: datetime,
    end_time: datetime,
    genres: list[schemas.Genre] | None = None,
) -> Program:
    return await Program.create(
        id=program_id,
        channel=channel,
        network_id=channel.network_id,
        service_id=channel.service_id,
        event_id=1,
        title=title,
        description='',
        detail={},
        start_time=start_time,
        end_time=end_time,
        duration=(end_time - start_time).total_seconds(),
        is_free=True,
        genres=genres if genres is not None else ANIME_GENRES,
        video_type='映像1080i(1125i)、アスペクト比16:9 パンベクトルなし',
        video_codec='MPEG-2',
        video_resolution='1080i',
        primary_audio_type='2/0モード(ステレオ)',
        primary_audio_language='日本語',
        primary_audio_sampling_rate='48kHz',
    )


async def test_live_simulcast_merges_two_or_three_channels_and_sums_force(db_session: None) -> None:
    await JikkyoSimulcastProgram.all().delete()
    await RecordedProgram.all().delete()
    await Program.all().delete()
    await Channel.all().delete()

    mx1 = await _create_channel('NID32391-SID23608', 32391, 23608, 'GR', 'TOKYO MX1', 9, '091')
    mx2 = await _create_channel('NID32391-SID23610', 32391, 23610, 'GR', 'TOKYO MX2', 9, '092')
    bs11 = await _create_channel('NID4-SID211', 4, 211, 'BS', 'BS11イレブン', 11, '211')
    sun = await _create_channel('NID32102-SID43056', 32102, 43056, 'GR', 'サンテレビ1', 3, '031')
    nhk = await _create_channel('NID32736-SID1024', 32736, 1024, 'GR', 'NHK総合1・東京', 1, '011')

    start = _dt(0, 0)
    end = _dt(0, 30)
    now = _dt(0, 10)

    # 3路同時放送: MX1 = BS11 = SUN (MX2 は別番組、NHK はグループ外)
    await _create_program('p-mx1', mx1, 'ぼっち・ざ・ろっく！ #08「ぼっち・ざ・ろっく」', start, end)
    await _create_program('p-mx2', mx2, 'テレビショッピング', start, end, genres=[])
    await _create_program('p-bs11', bs11, '[字]ぼっち・ざ・ろっく！ 第8話「ぼっち・ざ・ろっく」', start, end)
    await _create_program('p-sun', sun, 'ぼっち・ざ・ろっく！ #8', start, end)
    await _create_program('p-nhk', nhk, 'ぼっち・ざ・ろっく！ #8', start, end)

    JikkyoClient._JikkyoClient__jikkyo_channels_statuses = {  # type: ignore[attr-defined]
        'jk9': {'force': 150, 'viewers': 1000, 'comments': 5000},
        'jk211': {'force': 120, 'viewers': 800, 'comments': 4000},
        'jk13': {'force': 30, 'viewers': 200, 'comments': 900},
        'jk1': {'force': 50, 'viewers': 500, 'comments': 1000},
    }

    # MX1: 3路合算 (jk9 + jk211 + jk13)
    mx1_client = await mx1.getLiveJikkyoClient(now=now)
    assert mx1_client.jikkyo_id == 'jk9'
    assert mx1_client.additional_jikkyo_ids == ('jk211', 'jk13')
    mx1_ws = await mx1_client.fetchWebSocketInfo(None)
    assert mx1_ws.comment_session_url == 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk9/ws/comment'
    assert mx1_ws.additional_comment_session_urls == [
        'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk211/ws/comment',
        'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk13/ws/comment',
    ]
    assert await mx1_client.getStatus() == {'force': 300, 'viewers': 2000, 'comments': 9900}

    # BS11: 3路合算 (jk211 + jk9 + jk13)
    bs11_client = await bs11.getLiveJikkyoClient(now=now)
    assert bs11_client.jikkyo_id == 'jk211'
    assert bs11_client.additional_jikkyo_ids == ('jk9', 'jk13')

    # SUN: 3路合算 (jk13 + jk9 + jk211)
    sun_client = await sun.getLiveJikkyoClient(now=now)
    assert sun_client.jikkyo_id == 'jk13'
    assert sun_client.additional_jikkyo_ids == ('jk9', 'jk211')

    # MX2: 別番組なので結合されない
    mx2_client = await mx2.getLiveJikkyoClient(now=now)
    assert mx2_client.jikkyo_id == 'jk9'
    assert mx2_client.additional_jikkyo_ids == ()
    assert await mx2_client.getStatus() == {'force': 150, 'viewers': 1000, 'comments': 5000}

    # NHK: グループ外なので結合されない
    nhk_client = await nhk.getLiveJikkyoClient(now=now)
    assert nhk_client.jikkyo_id == 'jk1'
    assert nhk_client.additional_jikkyo_ids == ()

    # SUN だけ別話数になった場合は 2路合算 (MX1 + BS11 のみ)
    await Program.filter(id='p-sun').update(title='ぼっち・ざ・ろっく！ #7')
    mx1_two_way = await mx1.getLiveJikkyoClient(now=now)
    assert mx1_two_way.additional_jikkyo_ids == ('jk211',)
    bs11_two_way = await bs11.getLiveJikkyoClient(now=now)
    assert bs11_two_way.additional_jikkyo_ids == ('jk9',)
    sun_alone = await sun.getLiveJikkyoClient(now=now)
    assert sun_alone.additional_jikkyo_ids == ()
    assert await mx1_two_way.getStatus() == {'force': 270, 'viewers': 1800, 'comments': 9000}

    # 紅白ルールが維持されていること
    bsp4k_client = JikkyoClient(11, 101, program_title='第77回NHK紅白歌合戦')
    assert bsp4k_client.jikkyo_id == 'jk1'
    assert bsp4k_client.additional_jikkyo_ids == ()


async def test_recorded_simulcast_merges_and_sorts_kakolog_comments(
    db_session: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await JikkyoSimulcastProgram.all().delete()
    await RecordedProgram.all().delete()
    await Program.all().delete()
    await Channel.all().delete()

    mx1 = await _create_channel('NID32391-SID23608', 32391, 23608, 'GR', 'TOKYO MX1', 9, '091')
    bs11 = await _create_channel('NID4-SID211', 4, 211, 'BS', 'BS11イレブン', 11, '211')
    sun = await _create_channel('NID32102-SID43056', 32102, 43056, 'GR', 'サンテレビ1', 3, '031')

    start = _dt(1, 0)
    end = _dt(1, 30)

    # Program テーブルに MX1・SUN の同時放送 EPG がある録画番組 (BS11)
    await _create_program('rec-p-mx1', mx1, '薬屋のひとりごと #10', start, end)
    await _create_program('rec-p-sun', sun, '薬屋のひとりごと 第10話', start, end)

    recorded_bs11 = await RecordedProgram.create(
        recording_start_margin=0.0,
        recording_end_margin=0.0,
        is_partially_recorded=False,
        channel=bs11,
        network_id=bs11.network_id,
        service_id=bs11.service_id,
        event_id=10,
        title='[字]薬屋のひとりごと #10',
        description='',
        detail={},
        start_time=start,
        end_time=end,
        duration=1800.0,
        is_free=True,
        genres=ANIME_GENRES,
        primary_audio_type='2/0モード(ステレオ)',
        primary_audio_language='日本語',
        primary_audio_sampling_rate='48kHz',
    )
    await recorded_bs11.fetch_related('channel')

    recorded_client = await Channel.getRecordedJikkyoClient(recorded_bs11)
    assert recorded_client.merged_jikkyo_ids == ('jk211', 'jk9', 'jk13')

    base_ts = int(start.timestamp())
    fake_responses: dict[str, dict[str, Any]] = {
        'jk211': {
            'status': 200,
            'json': {
                'packet': [
                    {'chat': {'date': str(base_ts + 20), 'date_usec': '0', 'user_id': 'u-bs', 'content': 'BS11コメント'}},
                ],
            },
        },
        'jk9': {
            'status': 200,
            'json': {
                'packet': [
                    {'chat': {'date': str(base_ts + 10), 'date_usec': '500000', 'user_id': 'u-mx', 'content': 'MXコメント'}},
                ],
            },
        },
        'jk13': {
            'status': 200,
            'json': {
                'packet': [
                    {'chat': {'date': str(base_ts + 15), 'date_usec': '0', 'user_id': 'u-sun', 'content': 'SUNコメント'}},
                ],
            },
        },
    }

    class FakeResponse:
        def __init__(self, status_code: int, payload: dict[str, Any]) -> None:
            self.status_code = status_code
            self._payload = payload

        def json(self) -> dict[str, Any]:
            return self._payload

    class FakeAsyncClient:
        async def __aenter__(self) -> FakeAsyncClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def get(self, url: str, timeout: float = 30) -> FakeResponse:
            for jikkyo_id, data in fake_responses.items():
                if f'/kakolog/{jikkyo_id}?' in url:
                    return FakeResponse(data['status'], data['json'])
            return FakeResponse(404, {'error': 'not found'})

    monkeypatch.setattr('app.utils.JikkyoClient.HTTPX_CLIENT', lambda: FakeAsyncClient())

    merged = await recorded_client.fetchJikkyoComments(start, end)
    assert merged.is_success is True
    assert [(c.text, c.time) for c in merged.comments] == [
        ('MXコメント', 10.5),
        ('SUNコメント', 15.0),
        ('BS11コメント', 20.0),
    ]

    # 一部の局 (jk13) が 503 で失敗しても、他の局のコメントは正常に結合して返す
    fake_responses['jk13'] = {'status': 503, 'json': {}}
    partial = await recorded_client.fetchJikkyoComments(start, end)
    assert partial.is_success is True
    assert [c.text for c in partial.comments] == ['MXコメント', 'BS11コメント']

    # Program テーブルから EPG が消えた後でも、他局の同時録画 (RecordedProgram) があれば 2路合算になる
    await Program.all().delete()
    await RecordedProgram.create(
        recording_start_margin=0.0,
        recording_end_margin=0.0,
        is_partially_recorded=False,
        channel=mx1,
        network_id=mx1.network_id,
        service_id=mx1.service_id,
        event_id=11,
        title='薬屋のひとりごと 第10話',
        description='',
        detail={},
        start_time=start + timedelta(seconds=15),
        end_time=end,
        duration=1785.0,
        is_free=True,
        genres=ANIME_GENRES,
        primary_audio_type='2/0モード(ステレオ)',
        primary_audio_language='日本語',
        primary_audio_sampling_rate='48kHz',
    )
    fallback_client = await Channel.getRecordedJikkyoClient(recorded_bs11)
    assert fallback_client.merged_jikkyo_ids == ('jk211', 'jk9')


async def test_epg_ingestion_persists_simulcast_history_without_deletion(db_session: None) -> None:
    await JikkyoSimulcastProgram.all().delete()
    await RecordedProgram.all().delete()
    await Program.all().delete()
    await Channel.all().delete()

    mx1 = await _create_channel('NID32391-SID23608', 32391, 23608, 'GR', 'TOKYO MX1', 9, '091')
    bs11 = await _create_channel('NID4-SID211', 4, 211, 'BS', 'BS11イレブン', 11, '211')
    sun = await _create_channel('NID32102-SID43056', 32102, 43056, 'GR', 'サンテレビ1', 3, '031')

    # 過去枠 (放送終了済み: 3路同時放送) と 将来枠 (未放送: 2路同時放送) を writePrograms() 経由で入庫する
    past_start = _dt(0, 0)
    past_end = _dt(0, 30)
    future_start = _dt(22, 0)
    future_end = _dt(22, 30)

    def _make_unsaved_program(
        program_id: str,
        channel: Channel,
        title: str,
        start_time: datetime,
        end_time: datetime,
    ) -> Program:
        return Program(
            id=program_id,
            channel=channel,
            network_id=channel.network_id,
            service_id=channel.service_id,
            event_id=1,
            title=title,
            description='',
            detail={},
            start_time=start_time,
            end_time=end_time,
            duration=(end_time - start_time).total_seconds(),
            is_free=True,
            genres=ANIME_GENRES,
            video_type='映像1080i(1125i)、アスペクト比16:9 パンベクトルなし',
            video_codec='MPEG-2',
            video_resolution='1080i',
            primary_audio_type='2/0モード(ステレオ)',
            primary_audio_language='日本語',
            primary_audio_sampling_rate='48kHz',
        )

    await Program.writePrograms(
        added_programs=[
            _make_unsaved_program('hist-mx', mx1, '葬送のフリーレン #01', past_start, past_end),
            _make_unsaved_program('hist-bs11', bs11, '[新]葬送のフリーレン 第1話', past_start, past_end),
            _make_unsaved_program('hist-sun', sun, '葬送のフリーレン #1', past_start, past_end),
            _make_unsaved_program('fut-mx', mx1, '来週のアニメ #2', future_start, future_end),
            _make_unsaved_program('fut-bs11', bs11, '来週のアニメ 第2話', future_start, future_end),
            _make_unsaved_program('solo-mx', mx1, 'MX単独番組 #1', _dt(1, 0), _dt(1, 30)),
        ],
        updated_programs=[],
        deleted_program_ids=[],
    )

    # 単独番組は永続化されず、3路・2路一致分だけが jikkyo_simulcast_programs に保存される
    saved_ids = set(await JikkyoSimulcastProgram.all().values_list('id', flat=True))
    assert saved_ids == {'hist-mx', 'hist-bs11', 'hist-sun', 'fut-mx', 'fut-bs11'}
    hist_bs11 = await JikkyoSimulcastProgram.get(id='hist-bs11')
    assert hist_bs11.merged_jikkyo_ids == ['jk9', 'jk211', 'jk13']

    # 12 時間経過などで programs から過去 EPG が削除されても、jikkyo_simulcast_programs の履歴は消えない
    await Program.writePrograms(
        added_programs=[],
        updated_programs=[],
        deleted_program_ids=['hist-mx', 'hist-bs11', 'hist-sun'],
    )
    assert await JikkyoSimulcastProgram.filter(id__in=['hist-mx', 'hist-bs11', 'hist-sun']).count() == 3

    # BS11 だけ録画した旧録画でも、永続履歴から 3路合算 (jk211 + jk9 + jk13) を復元できる
    old_recording = await RecordedProgram.create(
        recording_start_margin=0.0,
        recording_end_margin=0.0,
        is_partially_recorded=False,
        channel=bs11,
        network_id=bs11.network_id,
        service_id=bs11.service_id,
        event_id=99,
        title='葬送のフリーレン #1',
        description='',
        detail={},
        start_time=past_start,
        end_time=past_end,
        duration=1800.0,
        is_free=True,
        genres=ANIME_GENRES,
        primary_audio_type='2/0モード(ステレオ)',
        primary_audio_language='日本語',
        primary_audio_sampling_rate='48kHz',
    )
    await old_recording.fetch_related('channel')
    client_from_history = await Channel.getRecordedJikkyoClient(old_recording)
    assert client_from_history.merged_jikkyo_ids == ('jk211', 'jk9', 'jk13')

    # 未放送の将来枠が編成変更で別番組になったら、将来枠の予測レコードだけが取り除かれ過去履歴は残る
    await Program.filter(id='fut-bs11').update(title='別番組スペシャル')
    await JikkyoSimulcastProgram.syncFromPrograms(now=_dt(12, 0))
    remaining_ids = set(await JikkyoSimulcastProgram.all().values_list('id', flat=True))
    assert remaining_ids == {'hist-mx', 'hist-bs11', 'hist-sun'}

