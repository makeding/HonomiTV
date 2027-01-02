
# Type Hints を指定できるように
# ref: https://stackoverflow.com/a/33533514/17124142
from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Literal, TypedDict

from pydantic import BaseModel, Field, RootModel, StringConstraints, computed_field
from tortoise.contrib.pydantic import PydanticModel

from app.utils.TSInformation import TerrestrialRegion


# 以下に定義する型定義は、必ず以下の例のように、「親モデル」->「子モデル」の順に記述すること！
# from __future__ import annotations をインポートしているので前方参照について気にする必要はない
## 悪い例: ThumbnailImageInfo -> ThumbnailTileInfo -> ThumbnailInfo -> KeyFrame -> CMSection -> RecordedVideo
## 良い例: RecordedVideo -> KeyFrame -> CMSection -> ThumbnailInfo -> ThumbnailImageInfo -> ThumbnailTileInfo

# モデルとモデルに関連する API レスポンスの構造を表す Pydantic モデル
## この Pydantic モデルに含まれていないカラムは、API レスポンス返却時に自動で除外される (パスワードなど)
## 以前は pydantic_model_creator() で自動生成していたが、だんだん実態と合わなくなってきたため手動で定義している
## PydanticModel を使うところがポイント (BaseModel だとバリデーションエラーが発生する)

# ***** チャンネル *****

class ChannelCapabilities(BaseModel):
    """チャンネルごとに利用できる視聴機能。"""
    live_stream: bool
    live_stream_session: bool
    data_broadcasting: bool
    recording: bool
    remote_playback: bool

BroadcastChannelCapabilities = ChannelCapabilities(
    live_stream=True,
    live_stream_session=False,
    data_broadcasting=True,
    recording=True,
    remote_playback=True,
)

class Channel(PydanticModel):
    # デフォルト値は録画番組からメタデータを取得する処理向け
    id: str
    display_channel_id: str
    network_id: int
    service_id: int
    transport_stream_id: int | None
    remocon_id: int
    channel_number: str
    type: Literal['GR', 'BS', 'CS', 'CATV', 'SKY', 'BS4K']
    name: str
    # terrestrial_regions: network_id から算出した地デジチャンネルの地域名のリスト (デバッグ用)
    # 広域放送局の場合は複数の地域名が含まれる
    # 地デジ以外のチャンネルまたは地域が特定できない場合は None
    terrestrial_regions: list[TerrestrialRegion] | None = None
    jikkyo_force: int | None = None
    is_subchannel: bool = False
    is_radiochannel: bool = False
    is_datachannel: bool = False
    is_watchable: bool = False
    source: Literal['Broadcast'] = 'Broadcast'
    capabilities: ChannelCapabilities = BroadcastChannelCapabilities

class LiveChannel(Channel):
    # 以下はすべて動的に生成される TV ライブストリーミング用の追加カラム
    is_display: bool
    viewer_count: int
    has_paid_program: bool = False
    program_present: Program | None
    program_following: Program | None

class IPTVProgram(BaseModel):
    """IPTV 側が提供する番組情報。

    放送波 EPG の必須フィールドを推測して Program として扱わない。
    """
    id: str
    channel_id: str
    source: Literal['Jellyfin'] = 'Jellyfin'
    title: str
    description: str
    start_time: datetime
    end_time: datetime
    duration: float
    genres: list[Genre]

class IPTVTimeTableProgram(IPTVProgram):
    reservation: None = None

class IPTVChannel(BaseModel):
    id: str
    display_channel_id: str
    type: Literal['IPTV'] = 'IPTV'
    source: Literal['Jellyfin'] = 'Jellyfin'
    network_id: None = None
    service_id: None = None
    transport_stream_id: None = None
    remocon_id: None = None
    channel_number: str
    name: str
    terrestrial_regions: None = None
    jikkyo_force: None = None
    is_subchannel: bool = False
    is_radiochannel: bool = False
    is_watchable: bool = True
    is_display: bool = True
    viewer_count: None = None
    capabilities: ChannelCapabilities
    program_present: IPTVProgram | None = None
    program_following: IPTVProgram | None = None

class LiveChannels(BaseModel):
    GR: list[LiveChannel]
    BS: list[LiveChannel]
    CS: list[LiveChannel]
    CATV: list[LiveChannel]
    SKY: list[LiveChannel]
    BS4K: list[LiveChannel]
    IPTV: list[IPTVChannel] = []

# ***** 放送中/放送予定の番組 *****

class Program(PydanticModel):
    id: str
    channel_id: str
    network_id: int
    service_id: int
    event_id: int
    title: str
    description: str
    detail: dict[str, str]
    start_time: datetime
    end_time: datetime
    duration: float
    # EPGStation の時刻指定予約など、番組属性が返されない場合は不明のまま表示側へ渡す。
    is_free: bool | None
    genres: list[Genre]
    video_type: str | None
    video_codec: str | None
    video_resolution: str | None
    primary_audio_type: str
    primary_audio_language: str
    primary_audio_sampling_rate: str
    secondary_audio_type: str | None
    secondary_audio_language: str | None
    secondary_audio_sampling_rate: str | None
    source: Literal['Broadcast'] = 'Broadcast'

class Programs(BaseModel):
    total: int
    programs: list[Program]


class LiveStreamSessionRequest(BaseModel):
    channel_id: Annotated[str, Field(min_length=1)]

class LiveStreamSession(BaseModel):
    id: str
    stream_url: str
    stream_type: Literal['hls', 'mpegts']

class Genre(TypedDict):
    major: str
    middle: str

class ToruCount(BaseModel):
    # トル数 (torne の利用者がその番組を録画予約している数)
    count: int
    # トル数の多さを色で示すときの基準値 (トル数がこの値の何倍かで色を決める)
    ## 同じ放送波の番組のトル数の分布から算出した値 (CS の番組には BS の値が入る) で、算出できない場合は None
    highlight_base: int | None

# ***** 番組表 *****

class GGuideCollection(BaseModel):
    # Mirakurun の拡張 API を利用できるかどうか。Unavailable でも通常の番組表は利用可能。
    status: Literal['Available', 'Unsupported', 'Unavailable']
    # 表示可能な素材。受信元情報は返さず、確定した放送回だけを公開する。
    assets: list[GGuideCollectionAsset]

class GGuideCollectionAsset(BaseModel):
    # Mirakurun が発行した SHA-256 画像 ID
    id: str
    # カルーセルが予約済みの表示領域を決めるための画像サイズ
    width: int
    height: int
    programs: list[GGuideCollectionProgram]
    advertisements: list[GGuideCollectionAdvertisement]

class GGuideCollectionProgram(BaseModel):
    network_id: int
    service_id: int
    event_id: int
    start_at: int

class GGuideCollectionAdvertisement(BaseModel):
    # 放送由来の本文のみ。HTML として解釈したり、受信元の内部識別子を公開したりしない。
    text: str

class TimeTable(BaseModel):
    # チャンネルごとの番組リスト
    channels: list[TimeTableChannel]
    # 番組データの有効範囲 (日付セレクター用)
    date_range: TimeTableDateRange
    source_errors: dict[Literal['IPTV'], str | None] = {'IPTV': None}

class TimeTableDateRange(BaseModel):
    # 番組データの最も早い日時
    earliest: datetime
    # 番組データの最も遅い日時
    latest: datetime

class TimeTableChannel(BaseModel):
    # チャンネル情報
    channel: Channel | IPTVChannel
    # 番組リスト
    programs: list[TimeTableProgram | IPTVTimeTableProgram]
    # サブチャンネルのリスト (8時間ルールに該当しないサブチャンネルのみ)
    ## 同一 TS 内のサブチャンネルが1日あたり8時間以上放送されている場合、
    ## そのサブチャンネルは独立したチャンネル列として表示され、このフィールドには含まれない
    subchannels: list[TimeTableSubchannel] | None = None

class TimeTableSubchannel(BaseModel):
    # サブチャンネルのチャンネル情報
    channel: Channel
    # サブチャンネルの番組リスト
    programs: list[TimeTableProgram]

class TimeTableProgram(Program):
    # Mirakurun の放送回照合済み Gガイド画像。未取得・未対応の場合は None。
    gguide_image_id: str | None = None
    # 予約情報 (EDCB バックエンド時かつ予約がある場合のみ設定)
    reservation: TimeTableProgramReservation | None = None

class TimeTableProgramReservation(BaseModel):
    # 録画予約 ID
    id: int
    # 予約状態: 予約済み / 録画中 / 無効
    status: Literal['Reserved', 'Recording', 'Disabled']
    # 実際に録画可能かどうか: 全編録画可能 / チューナー不足のため部分的にのみ録画可能 (一部録画できない) / チューナー不足のため全編録画不可能
    # ref: https://github.com/xtne6f/EDCB/blob/work-plus-s-240212/Common/CommonDef.h#L32-L34
    # ref: https://github.com/xtne6f/EDCB/blob/work-plus-s-240212/Common/StructDef.h#L62
    recording_availability: Literal['Full', 'Partial', 'Unavailable']

# ***** 録画ファイル *****

class RecordedVideo(PydanticModel):
    # デフォルト値は録画番組からメタデータを取得する処理向け
    id: int = -1  # メタデータ取得時は ID が定まらないため -1 を設定
    status: Literal['Recording', 'Recorded', 'AnalysisFailed', 'Missing']
    file_path: str
    file_hash: str
    file_size: int
    file_created_at: datetime
    file_modified_at: datetime
    recording_start_time: datetime | None
    recording_end_time: datetime | None
    duration: float
    # Bangumi 連携を含む各クライアントが同じ時刻で視聴完了を判定できるよう、サーバー側で算出した値を返す。
    @computed_field
    @property
    def playback_completion_threshold(self) -> float:
        return GetPlaybackCompletionThreshold(self.duration, self.cm_sections)
    container_format: Literal['MPEG-TS', 'MPEG-4', 'MMT/TLV']
    video_codec: Literal['MPEG-2', 'H.264', 'H.265']
    video_codec_profile: Literal['High', 'High 10', 'Main', 'Main 10', 'Baseline', 'Constrained Baseline']
    video_scan_type: Literal['Interlaced', 'Progressive']
    video_frame_rate: float
    video_resolution_width: int
    video_resolution_height: int
    has_video_stream_changes: bool = False
    # Backward-compatible API field for clients that still use this as the
    # "metadata analysis completed" signal. Key frame data itself is no longer
    # returned or preserved after segment_map migration.
    @computed_field
    @property
    def has_key_frames(self) -> bool:
        return self.status == 'Recorded'
    primary_audio_codec: Literal['AAC-LC', 'HE-AAC']
    primary_audio_channel: Literal['Monaural', 'Stereo', '3ch', '4ch', '5ch', '5.1ch', '6.1ch', '7.1ch', '10.2ch', '22.2ch']
    primary_audio_sampling_rate: int
    secondary_audio_codec: Literal['AAC-LC', 'HE-AAC'] | None = None
    secondary_audio_channel: Literal['Monaural', 'Stereo', '3ch', '4ch', '5ch', '5.1ch', '6.1ch', '7.1ch', '10.2ch', '22.2ch'] | None = None
    secondary_audio_sampling_rate: int | None = None
    cm_sections: list[CMSection] | None = None
    thumbnail_info: ThumbnailInfo | None = None
    created_at: datetime
    updated_at: datetime

class KeyFrame(TypedDict):
    offset: int
    dts: int

class SegmentMapEntry(TypedDict):
    sequence_index: int
    source_file_position: int
    source_start_dts: int

class CMSection(TypedDict):
    start_time: float
    end_time: float


def GetPlaybackCompletionThreshold(duration: float, cm_sections: list[CMSection] | None) -> float:
    """
    録画番組を視聴完了とみなす再生位置を算出する。

    Args:
        duration (float): 録画ファイル全体の再生時間 (秒)。
        cm_sections (list[CMSection] | None): 検出済みの CM 区間。

    Returns:
        float: 録画先頭基準の視聴完了位置 (秒)。
    """

    normalized_sections: list[CMSection] = []
    for section in cm_sections or []:
        # 不正な区間を除外し、録画時間外へはみ出した値をプレイヤーと同じ時間軸へ収める。
        start_time = max(0.0, min(float(section['start_time']), duration))
        end_time = max(0.0, min(float(section['end_time']), duration))
        if start_time >= end_time:
            continue
        normalized_sections.append(CMSection(start_time=start_time, end_time=end_time))
    normalized_sections.sort(key=lambda section: (section['start_time'], section['end_time']))

    merged_sections: list[CMSection] = []
    for section in normalized_sections:
        previous_section = merged_sections[-1] if len(merged_sections) > 0 else None
        # CM 間の 1 分未満の提供・スポンサー表示は番組本編ではないため、完了判定時だけ同じ CM 群として扱う。
        if previous_section is not None and section['start_time'] - previous_section['end_time'] < 60.0:
            previous_section['end_time'] = max(previous_section['end_time'], section['end_time'])
            continue
        merged_sections.append(section)

    # CM が検出済みなら最後の CM 群を番組終了側の境界とし、その 3 分前から視聴完了とみなす。
    if len(merged_sections) > 0:
        return max(merged_sections[-1]['start_time'] - 3 * 60, 0.0)

    # CM 未解析・未検出の録画は従来どおりファイル全体の 90% を完了位置とする。
    return max(duration, 0.0) * 0.9

type ThumbnailInfo = SingleThumbnailInfo | ChapteredThumbnailInfo

class SingleThumbnailInfo(TypedDict):
    version: Literal[1]
    representative: ThumbnailImageInfo
    tile: ThumbnailTileInfo

class ChapteredThumbnailInfo(TypedDict):
    version: Literal[2]
    representative: ThumbnailImageInfo
    tile: ThumbnailTileInfo
    chapter_starts: list[int]

class ThumbnailImageInfo(TypedDict):
    format: Literal['WebP']
    width: int
    height: int
    revision: int

class ThumbnailTileInfo(TypedDict):
    format: Literal['WebP']
    image_width: int
    image_height: int
    tile_width: int
    tile_height: int
    total_tiles: int
    column_count: int
    row_count: int
    interval_sec: float

# ***** 録画番組 *****

class RecordedProgram(PydanticModel):
    # デフォルト値は録画番組からメタデータを取得する処理向け
    id: int = -1  # メタデータ取得時は ID が定まらないため -1 を設定
    recorded_video: RecordedVideo
    recording_start_margin: float = 0.0  # 取得できなかった場合のデフォルト値
    recording_end_margin: float = 0.0  # 取得できなかった場合のデフォルト値
    is_partially_recorded: bool = False
    channel: Channel | None = None  # MPEG-TS 形式かつ SDT の解析に成功した場合のみセット
    network_id: int | None = None  # MPEG-TS 形式かつ SDT の解析に成功した場合のみセット
    service_id: int | None = None  # MPEG-TS 形式かつ SDT の解析に成功した場合のみセット
    event_id: int | None = None  # MPEG-TS 形式かつ EIT の解析に成功した場合のみセット
    gguide_image_available: bool | None = None  # 録画番組詳細 API で保存済み画像の有無を返す
    series_id: int | None = None  # 番組タイトル解析に成功し、かつシリーズが存在する場合のみセット
    series_broadcast_period_id: int | None = None  # 番組タイトル解析に成功し、かつシリーズが存在する場合のみセット
    title: str
    series_title: str | None = None  # 番組タイトル解析に成功した場合のみセット
    episode_number: str | None = None  # 番組タイトル解析に成功した場合のみセット
    subtitle: str | None = None  # 番組タイトル解析に成功した場合のみセット
    bangumi_subject_id: int | None = None  # Bangumi 条目との照合に成功した場合のみセット
    bangumi_episode_id: int | None = None  # Bangumi エピソードとの照合に成功した場合のみセット
    description: str = '番組概要を取得できませんでした。'
    detail: dict[str, str] = {}
    start_time: datetime
    end_time: datetime
    duration: float
    is_free: bool = True
    genres: list[Genre] = []
    primary_audio_type: str = '2/0モード(ステレオ)'
    primary_audio_language: str = '日本語'
    secondary_audio_type: str | None = None
    secondary_audio_language: str | None = None
    created_at: datetime
    updated_at: datetime

class RecordedPrograms(BaseModel):
    total: int
    recorded_programs: list[RecordedProgram]

class OfflineVideoStreamMetadata(BaseModel):
    # 保存対象の録画番組 ID
    video_id: int
    # DB 再構築後に同じ ID の別録画と取り違えないための録画ファイルハッシュ
    file_hash: str
    # -10bit や -24fps を含む実際の API 画質名 (ex: 720p-hevc-10bit-24fps)
    quality: str
    # 保存容量の見積もりとプレイリスト生成に使う録画時間
    duration_seconds: float

# ***** シリーズ *****

class SeriesSummary(PydanticModel):
    id: int
    title: str
    description: str
    genres: list[Genre]
    thumbnail_recorded_program_ids: list[int]
    channel_ids: list[str]
    official_website_url: str | None
    bangumi_subject_id: int | None
    bangumi_subject_name: str | None
    bangumi_subject_name_cn: str | None
    bangumi_subject_summary: str | None
    bangumi_subject_image_url: str | None
    recorded_programs_count: int
    created_at: datetime
    updated_at: datetime

class SeriesSummaryList(BaseModel):
    total: int
    series_list: list[SeriesSummary]

class SeriesListPosition(BaseModel):
    page: int

class OnAirSeries(BaseModel):
    id: int
    title: str
    thumbnail_recorded_program_ids: list[int]
    channel_ids: list[str]
    recorded_episodes_count: int
    missing_episodes_count: int
    partially_recorded_episodes_count: int
    weekday: Annotated[int, Field(ge=0, le=6)]
    broadcast_time: str
    latest_broadcast_at: datetime

class OnAirSeriesList(BaseModel):
    series_list: list[OnAirSeries]

class OnAirSeason(BaseModel):
    season_id: str
    season_label: str
    is_current: bool
    start_date: date
    end_date: date
    series_list: list[OnAirSeries]

class OnAirSeriesListResponse(BaseModel):
    seasons: list[OnAirSeason]
    current_season_id: str

class Series(PydanticModel):
    id: int
    title: str
    description: str
    genres: list[Genre]
    bangumi_subject_id: int | None
    bangumi_subject_name: str | None
    bangumi_subject_name_cn: str | None
    bangumi_subject_summary: str | None
    bangumi_subject_image_url: str | None
    broadcast_periods: list[SeriesBroadcastPeriod]
    created_at: datetime
    updated_at: datetime

class SeriesList(BaseModel):
    total: int
    series_list: list[Series]

class SeriesBroadcastPeriod(PydanticModel):
    channel: Channel
    start_date: date
    end_date: date
    recorded_programs: list[RecordedProgram]

class CaptureTagRequest(BaseModel):
    # 前後の空白を除いてから長さを調べ、「 foo」と「foo」を同じ名前のタグとして扱う
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]

class CaptureIDsRequest(BaseModel):
    capture_ids: list[int]

# ***** ユーザー *****

class User(PydanticModel):
    id: int
    name: str
    is_admin: bool
    niconico_user_id: int | None
    niconico_user_name: str | None
    niconico_user_premium: bool | None
    bangumi_user_id: int | None
    bangumi_user_name: str | None
    bangumi_user_nickname: str | None
    bangumi_user_avatar_url: str | None
    twitter_accounts: list[TwitterAccount]  # 追加カラム
    bluesky_accounts: list[BlueskyAccount]  # 追加カラム
    account_links: list[AccountLink]  # 追加カラム
    created_at: datetime
    updated_at: datetime

class AccountLink(PydanticModel):
    id: int
    twitter_account: TwitterAccount
    bluesky_account: BlueskyAccount
    created_at: datetime
    updated_at: datetime

class Users(RootModel[list[User]]):
    pass


class WatchedHistoryItem(BaseModel):
    video_id: int
    last_playback_position: Annotated[float, Field(ge=0)]
    created_at: Annotated[float, Field(gt=0)]
    updated_at: Annotated[float, Field(gt=0)]


class WatchedHistory(BaseModel):
    items: list[WatchedHistoryItem]


class DeviceAuthCreateRequest(BaseModel):
    device_name: Annotated[str, Field(min_length=1, max_length=100)]


class DeviceAuthRequest(BaseModel):
    device_code: str
    user_code: str
    verification_url: str
    expires_in: int
    interval: int


class DeviceAuthApprovalRequest(BaseModel):
    user_code: Annotated[str, Field(min_length=8, max_length=8)]


class DeviceAuthPreview(BaseModel):
    device_name: str
    ip_address: str | None
    different_ip: bool
    expires_at: datetime


class LoginSession(BaseModel):
    id: int
    device_name: str
    login_method: Literal['Password', 'Pairing', 'Legacy']
    ip_address: str | None
    is_current: bool
    capabilities: list[str]
    honolink_enabled: bool
    created_at: datetime
    last_seen_at: datetime
    expires_at: datetime


class DeviceAuthTokenRequest(BaseModel):
    device_code: Annotated[str, Field(min_length=32, max_length=100)]
    capabilities: list[str] = []


class HonoLinkSettings(BaseModel):
    enabled: bool


class HonoLinkSettingsUpdate(HonoLinkSettings):
    accepted_disclaimer: bool = False


class HonoLinkUpgrade(BaseModel):
    key_alg: Literal['ml-dsa-65'] = 'ml-dsa-65'
    public_key: Annotated[str, Field(pattern='^[A-Za-z0-9_-]{2603}$')]
    application_id: Literal['honorebi', 'honomitv-web'] = 'honorebi'


class HonoLinkInvitation(BaseModel):
    pin: str
    key_alg: Literal['ml-dsa-65'] = 'ml-dsa-65'
    public_key: str


class HonoLinkClaim(BaseModel):
    pin: Annotated[str, Field(pattern='^[A-HJ-NP-Z2-9]{8}$')]
    session_id: int | None = None
    application_id: Literal['honorebi', 'honomitv-web'] = 'honorebi'


class HonoLinkAttempt(BaseModel):
    id: str
    state: Literal['connecting', 'verify', 'pending', 'connected', 'failed']
    device_name: str | None = None
    verification: str | None = None
    error: str | None = None

# ***** Komorebi リモートコントロール *****

class RemoteDevice(BaseModel):
    device_id: str
    device_name: str
    last_seen_at: datetime
    state: dict[str, object] | None

class RemoteDeviceList(BaseModel):
    devices: list[RemoteDevice]

class RemoteCommandOpenLive(BaseModel):
    type: Literal['OpenLive']
    display_channel_id: Annotated[str, Field(min_length=1)]

class RemoteCommandSelectSource(BaseModel):
    type: Literal['SelectSource']
    source_id: Annotated[str, Field(min_length=1)]

class RemoteCommandOpenRecording(BaseModel):
    type: Literal['OpenRecording']
    recorded_program_id: int
    position_seconds: Annotated[float, Field(ge=0)] = 0

class RemoteCommandPlayback(BaseModel):
    type: Literal['Play', 'Pause', 'Stop']

class RemoteCommandTrackSkip(BaseModel):
    type: Literal['NextTrack', 'PreviousTrack']

class RemoteCommandSeekRelative(BaseModel):
    type: Literal['SeekRelative']
    delta_seconds: float

# 進捗バーのドラッグ・クリックによる任意位置への移動に使う絶対シーク。
# SeekRelative と違い受信側の現在位置に依存しないため、往復遅延で位置がずれない。
class RemoteCommandSeekTo(BaseModel):
    type: Literal['SeekTo']
    position_seconds: Annotated[float, Field(ge=0)]

# CM 判定から導かれたチャプター境界へのジャンプ。境界の算出は実際に再生している受信側が行う。
class RemoteCommandSkipChapter(BaseModel):
    type: Literal['SkipChapter']
    direction: Literal['Next', 'Previous']

# 再生位置が CM 区間内にあるときだけ、その CM の終端 (本編の頭) へ移動する。
class RemoteCommandSkipCM(BaseModel):
    type: Literal['SkipCM']

# 受信側の CM 自動スキップ設定そのものを切り替える。
class RemoteCommandSetCMSkipMode(BaseModel):
    type: Literal['SetCMSkipMode']
    mode: Literal['Off', 'Manual', 'Auto']

class RemoteCommandVolume(BaseModel):
    type: Literal['VolumeUp', 'VolumeDown', 'VolumeMute']

class RemoteCommandSetVolume(BaseModel):
    type: Literal['SetVolume']
    volume: Annotated[int, Field(ge=0, le=100)]


# テレビ側へ一時的な N〇K 除外の実行を依頼する。
# 有効期間は製品契約で 30 分に固定されているため、ブラウザから任意の秒数を渡せないよう Literal で制約する。
class RemoteCommandEnableTemporaryNHKHide(BaseModel):
    type: Literal['EnableTemporaryNHKHide']
    duration_seconds: Literal[1800]

class RemoteCommandCycleAudioTrack(BaseModel):
    type: Literal['CycleAudioTrack']

class RemoteCommandToggleSubtitle(BaseModel):
    type: Literal['ToggleSubtitle']

class RemoteCommandCycleSubtitleLanguage(BaseModel):
    type: Literal['CycleSubtitleLanguage']

class RemoteCommandSetPlaybackSpeed(BaseModel):
    type: Literal['SetPlaybackSpeed']
    speed: Annotated[float, Field(gt=0, le=4.0)]

class RemoteCommandCyclePlaybackSpeed(BaseModel):
    type: Literal['CyclePlaybackSpeed']

class RemoteCommandToggleKaraoke(BaseModel):
    type: Literal['ToggleKaraoke']

class RemoteCommandToggleLCrop(BaseModel):
    type: Literal['ToggleLCrop']

class RemoteCommandTakeCapture(BaseModel):
    type: Literal['TakeCapture']

class RemoteCommandToggleComment(BaseModel):
    type: Literal['ToggleComment']

class RemoteCommandToggleScreenOff(BaseModel):
    type: Literal['ToggleScreenOff']

class RemoteCommandSetSleepTimer(BaseModel):
    type: Literal['SetSleepTimer']
    mode: Literal['Off', 'Minutes', 'EndOfProgram']
    minutes: Annotated[int, Field(ge=1, le=360)] | None = None

class RemoteCommandDataBroadcastKey(BaseModel):
    type: Literal['DataBroadcastKey']
    key: Literal['data', 'red', 'green', 'yellow', 'blue', 'up', 'down', 'left', 'right', 'enter', 'back']

RemoteCommand = Annotated[
    RemoteCommandOpenLive | RemoteCommandOpenRecording | RemoteCommandPlayback | RemoteCommandTrackSkip |
    RemoteCommandSeekRelative | RemoteCommandSeekTo | RemoteCommandSkipChapter | RemoteCommandSkipCM |
    RemoteCommandSetCMSkipMode | RemoteCommandVolume | RemoteCommandSetVolume | RemoteCommandEnableTemporaryNHKHide | RemoteCommandSelectSource |
    RemoteCommandCycleAudioTrack | RemoteCommandToggleSubtitle | RemoteCommandCycleSubtitleLanguage |
    RemoteCommandSetPlaybackSpeed | RemoteCommandCyclePlaybackSpeed | RemoteCommandToggleKaraoke |
    RemoteCommandToggleLCrop | RemoteCommandTakeCapture | RemoteCommandToggleComment |
    RemoteCommandToggleScreenOff | RemoteCommandSetSleepTimer | RemoteCommandDataBroadcastKey,
    Field(discriminator='type'),
]

class RemoteCommandAccepted(BaseModel):
    command_id: str

# ***** Twitter / Bluesky 連携 *****

class TwitterAccount(PydanticModel):
    id: int
    name: str
    screen_name: str
    icon_url: str
    created_at: datetime
    updated_at: datetime

class BlueskyAccount(PydanticModel):
    id: int
    did: str
    handle: str
    name: str
    icon_url: str
    created_at: datetime
    updated_at: datetime

# モデルに関連しない API リクエストの構造を表す Pydantic モデル
## リクエストボティの JSON 構造と一致する

# ***** 録画ファイル *****

class VideoThumbnailUpdateRequest(BaseModel):
    capture_id: Annotated[int, Field(gt=0)]

# ***** 録画予約 *****

# 録画予約を追加する
class ReservationAddRequest(BaseModel):
    # 録画予約を追加する番組の ID (NID32736-SID1024-EID65535 の形式)
    program_id: str
    # 録画設定
    record_settings: RecordSettings
    # DB に番組が存在しない場合に使う補助番組情報
    program: ReservationAddProgram | None = None

# 録画予約追加時に補助入力として渡す番組情報
## DB に未反映で EIT[p/f] にのみ番組情報が存在する番組を予約できるようにするため、
## EDCB への予約投入に必要な最小項目だけを定義している
class ReservationAddProgram(BaseModel):
    # 録画予約を追加する番組の ID (NID32736-SID1024-EID65535 の形式)
    id: str
    # 録画予約を追加する番組のチャンネル ID
    channel_id: str
    # ネットワーク ID (ONID)
    network_id: int
    # サービス ID (SID)
    service_id: int
    # イベント ID (EID)
    event_id: int
    # 番組名
    title: str
    # 番組開始時刻
    start_time: datetime
    # 番組の長さ (秒)
    duration: float

# 録画予約を変更する
class ReservationUpdateRequest(BaseModel):
    # 録画設定
    record_settings: RecordSettings

# キーワード自動予約条件を追加する
class ReservationConditionAddRequest(BaseModel):
    # 番組検索条件
    program_search_condition: ProgramSearchCondition
    # 録画設定
    record_settings: RecordSettings

# キーワード自動予約条件を変更する
## 内容は ReservationConditionAddRequest と同じ (録画予約 ID はパスパラメータから取得するため不要)
class ReservationConditionUpdateRequest(BaseModel):
    # 番組検索条件
    program_search_condition: ProgramSearchCondition
    # 録画設定
    record_settings: RecordSettings

# ***** メンテナンス *****

class ManualScanRequest(BaseModel):
    path: str

# ***** ユーザー *****

class UserCreateRequest(BaseModel):
    username: str
    password: str

class UserUpdateRequest(BaseModel):
    username: str | None = None
    password: str | None = None

class UserUpdateRequestForAdmin(BaseModel):
    is_admin: bool | None = None

class AccountLinkCreateRequest(BaseModel):
    twitter_account_id: int
    bluesky_account_id: int

# ***** Twitter 連携 *****

class TwitterCookieAuthRequest(BaseModel):
    cookies_txt: str
    browser_info: BrowserEnvironmentInfoRequest | None = None

class BrowserEnvironmentInfoRequest(BaseModel):
    user_agent_data: BrowserEnvironmentUserAgentData
    navigator_platform: str
    locale: str
    timezone: str

class BrowserEnvironmentInfo(TypedDict):
    http_headers: BrowserEnvironmentHTTPHeaders  # /api/twitter/auth の HTTP リクエストヘッダーから抽出した情報
    user_agent_data: BrowserEnvironmentUserAgentData
    navigator_platform: str
    locale: str
    timezone: str

class BrowserEnvironmentHTTPHeaders(TypedDict):
    user_agent: str | None
    accept_language: str | None
    accept_languages: list[str]
    sec_ch_ua: str | None
    sec_ch_ua_mobile: str | None
    sec_ch_ua_platform: str | None

class BrowserEnvironmentUserAgentData(TypedDict):
    platform: str
    platform_version: str
    architecture: str
    bitness: str
    mobile: bool
    model: str
    wow64: bool

class BlueskyAuthRequest(BaseModel):
    handle: str
    app_password: str

# モデルに関連しない API レスポンスの構造を表す Pydantic モデル
## レスポンスボディの JSON 構造と一致する

# ***** ライブストリーム *****

class LiveStreamStatus(BaseModel):
    status: Literal['Offline', 'Standby', 'ONAir', 'Idling', 'Restart']
    detail: str
    started_at: float
    updated_at: float
    client_count: int

class LiveStreamStatuses(BaseModel):
    Restart: dict[str, LiveStreamStatus]
    Idling: dict[str, LiveStreamStatus]
    ONAir: dict[str, LiveStreamStatus]
    Standby: dict[str, LiveStreamStatus]
    Offline: dict[str, LiveStreamStatus]

# ***** 録画予約 *****

# 以下は EDCB の生のデータモデルをフロントエンドが扱いやすいようモダンに整形し、KonomiTV 独自のプロパティを追加したもの
# EDCB の生のデータモデルは数十年に及ぶ歴史的経緯により複雑怪奇であり、そのままでは非常に扱いにくい
# KonomiTV では以下のモデルを API リクエスト/レスポンスに利用し、サーバー側で EDCB の生のデータモデルと相互に変換している

# 録画予約情報
class Reservation(BaseModel):
    # 録画予約 ID
    id: int
    # 録画予約番組の放送チャンネル
    channel: Channel
    # 録画予約番組の情報
    program: Program
    # Mirakurun が放送回を照合した通常比率の Gガイド画像
    gguide_image: GGuideCollectionAsset | None = None
    # 録画予約が現在進行中かどうか
    is_recording_in_progress: bool
    # 実際に録画可能かどうか: 全編録画可能 / チューナー不足のため部分的にのみ録画可能 (一部録画できない) / チューナー不足のため全編録画不可能
    # ref: https://github.com/xtne6f/EDCB/blob/work-plus-s-240212/Common/CommonDef.h#L32-L34
    # ref: https://github.com/xtne6f/EDCB/blob/work-plus-s-240212/Common/StructDef.h#L62
    recording_availability: Literal['Full', 'Partial', 'Unavailable']
    # コメント: EPG 予約で自動追加された予約なら "EPG自動予約" と入る
    comment: str
    # 録画予定のファイル名
    ## EDCB からのレスポンスでは配列になっているが、大半の場合は 1 つしか入っていないため単一の値としている
    scheduled_recording_file_name: str
    # 想定録画ファイルサイズ (バイト)
    ## EDCB の Bitrate.ini から取得したビットレート情報を基に算出した推定値
    estimated_recording_file_size: int
    # 録画設定
    record_settings: RecordSettings

# 録画予約情報のリスト
class Reservations(BaseModel):
    total: int
    reservations: list[Reservation]

# キーワード自動予約条件
class ReservationCondition(BaseModel):
    id: int
    # このキーワード自動予約条件で登録されている録画予約の数
    reservation_count: int
    # 番組検索条件
    program_search_condition: ProgramSearchCondition
    # 録画設定
    record_settings: RecordSettings

# キーワード自動予約条件のリスト
class ReservationConditions(BaseModel):
    total: int
    reservation_conditions: list[ReservationCondition]

# 番組検索条件
class ProgramSearchCondition(BaseModel):
    # 番組検索条件が有効かどうか
    is_enabled: bool = True
    # 検索キーワード
    keyword: str = ''
    # 除外キーワード
    exclude_keyword: str = ''
    # メモ欄
    note: str = ''
    # 番組名のみを検索対象とするかどうか
    is_title_only: bool = False
    # 大文字小文字を区別するかどうか
    is_case_sensitive: bool = False
    # あいまい検索を行うかどうか
    is_fuzzy_search_enabled: bool = False
    # 正規表現検索を行うかどうか
    is_regex_search_enabled: bool = False
    # 検索対象を絞り込むチャンネル範囲のリスト
    ## None を指定すると全てのチャンネルが検索対象になる
    ## 中のチャンネル ID の順序は保証されない
    service_ranges: list[ProgramSearchConditionService] | None = None
    # 検索対象を絞り込むジャンル範囲のリスト
    ## None を指定すると全てのジャンルが検索対象になる
    genre_ranges: list[Genre] | None = None
    # genre_ranges で指定したジャンルを逆に検索対象から除外するかどうか
    is_exclude_genre_ranges: bool = False
    # 検索対象を絞り込む放送日時範囲のリスト
    ## None を指定すると全ての放送日時が検索対象になる
    date_ranges: list[ProgramSearchConditionDate] | None = None
    # date_ranges で指定した放送日時を逆に検索対象から除外するかどうか
    is_exclude_date_ranges: bool = False
    # 番組長で絞り込む最小範囲 (分)
    ## 指定しない場合は None になる
    duration_range_min: Annotated[int, Field(ge=0)] | None = None
    # 番組長で絞り込む最大範囲 (分)
    ## 指定しない場合は None になる
    duration_range_max: Annotated[int, Field(ge=0)] | None = None
    # 番組の放送種別で絞り込む: すべて / 無料のみ / 有料のみ
    broadcast_type: Literal['All', 'FreeOnly', 'PaidOnly'] = 'All'
    # キーワード自動予約で、同じ番組名の既存録画がある予約を無効化するかどうか
    ## EDCB の番組検索ではこの値は参照されず、自動予約登録時のみ使われる
    ## None: 何もしない / SameChannelOnly: 同じチャンネルのみ対象 / AllChannels: 全てのチャンネルを対象
    ## 同じチャンネルのみ対象にする: 同じチャンネルで同名の番組が既に録画されていれば、新しい予約を無効状態で登録する
    ## 全てのチャンネルを対象にする: 任意のチャンネルで同名の番組が既に録画されていれば、新しい予約を無効状態で登録する
    ## 仕様上予約自体を削除してしまうとすぐ再登録されてしまうので、無効状態で登録することで有効になるのを防いでいるらしい
    duplicate_title_check_scope: Literal['None', 'SameChannelOnly', 'AllChannels'] = 'None'
    # キーワード自動予約で既存録画を探す対象期間 (日単位)
    duplicate_title_check_period_days: Annotated[int, Field(ge=0)] = 6

# 番組検索条件のチャンネル
## KonomiTV 的にはネットワーク ID とサービス ID があればチャンネルを特定できるのだが、
## EDCB はこれらに加えてトランスポートストリーム ID も必要なため、トランスポートストリーム ID も含めている
## 通常の Channel モデルだと API リクエスト時に余計な情報を送らなければならなくため、必要な情報だけを抜き出したモデルを使っている
## チャンネル名などはこれらの ID を元に別途フロントエンド側で取得してもらう想定
class ProgramSearchConditionService(BaseModel):
    # ネットワーク ID
    network_id: int
    # トランスポートストリーム ID
    transport_stream_id: int
    # サービス ID
    service_id: int

# 番組検索条件の日付
class ProgramSearchConditionDate(BaseModel):
    # 検索開始曜日 (0: 日曜日, 1: 月曜日, 2: 火曜日, 3: 水曜日, 4: 木曜日, 5: 金曜日, 6: 土曜日)
    ## 文字列にした方がわかりやすいとも思ったが、day.js が数値で曜日を扱うため数値で統一する
    start_day_of_week: Annotated[int, Field(ge=0, le=6)]
    # 検索開始時刻 (時)
    start_hour: Annotated[int, Field(ge=0, le=23)]
    # 検索開始時刻 (分)
    start_minute: Annotated[int, Field(ge=0, le=59)]
    # 検索終了曜日 (0: 日曜日, 1: 月曜日, 2: 火曜日, 3: 水曜日, 4: 木曜日, 5: 金曜日, 6: 土曜日)
    ## 文字列にした方がわかりやすいとも思ったが、day.js が数値で曜日を扱うため数値で統一する
    end_day_of_week: Annotated[int, Field(ge=0, le=6)]
    # 検索終了時刻 (時)
    end_hour: Annotated[int, Field(ge=0, le=23)]
    # 検索終了時刻 (分)
    end_minute: Annotated[int, Field(ge=0, le=59)]

# 録画設定
## 現実的にほとんど使わないため UI からは設定できない値も含まれる (録画設定変更時に意図せず設定値が抜け落ちることは避けたい)
class RecordSettings(BaseModel):
    # 録画予約が有効かどうか
    is_enabled: bool = True
    # 録画予約の優先度: 1 ~ 5 の数値で数値が大きいほど優先度が高い
    priority: Annotated[int, Field(ge=1, le=5)] = 3
    # 保存先の録画フォルダのパスのリスト
    ## 空リストにするとデフォルトの録画フォルダに保存される
    ## UI 上では単一の録画フォルダしか指定できない (複数のフォルダに同じ内容を保存するユースケースが皆無なため)
    recording_folders: list[RecordingFolder] = []
    # 録画開始マージン (秒) / デフォルト設定に従う場合は None
    recording_start_margin: int | None = None
    # 録画終了マージン (秒) / デフォルト設定に従う場合は None
    recording_end_margin: int | None = None
    # 録画モード: 全サービス / 全サービス (デコードなし) / 指定サービスのみ / 指定サービスのみ (デコードなし) / 視聴
    ## 通常の用途では「指定サービスのみ」以外はまず使わない
    ## UI 上では非表示 (新規追加時は「指定サービスのみ」で固定)
    ## ref: https://github.com/xtne6f/EDCB/blob/work-plus-s-240212/Common/CommonDef.h#L26-L30
    ## ref: https://github.com/xtne6f/EDCB/blob/work-plus-s-240212/Document/Readme_Mod.txt#L264-L266
    recording_mode: Literal['AllServices', 'AllServicesWithoutDecoding', 'SpecifiedService', 'SpecifiedServiceWithoutDecoding', 'View'] = 'SpecifiedService'
    # 字幕データを録画するかどうか (Default のとき、デフォルト設定に従う)
    caption_recording_mode: Literal['Default', 'Enable', 'Disable'] = 'Default'
    # データ放送を録画するかどうか (Default のとき、デフォルト設定に従う)
    data_broadcasting_recording_mode: Literal['Default', 'Enable', 'Disable'] = 'Default'
    # 録画後動作モード: デフォルト設定に従う / 何もしない / スタンバイ / スタンバイ (復帰後再起動) / 休止 / 休止 (復帰後再起動) / シャットダウン
    post_recording_mode: Literal['Default', 'Nothing', 'Standby', 'StandbyAndReboot', 'Suspend', 'SuspendAndReboot', 'Shutdown'] = 'Default'
    # 録画後に実行する bat ファイルのパス / 指定しない場合は None
    post_recording_bat_file_path: str | None = None
    # イベントリレーの追従を行うかどうか
    ## UI 上では非表示 (新規追加時は True で固定)
    is_event_relay_follow_enabled: bool = True
    # 「ぴったり録画」(録画マージンののりしろを残さず本編のみを正確に録画する？) を行うかどうか
    ## 番組は EPG 上の開始時刻よりも早く放送開始することがあるため、基本推奨されないらしい
    ## UI 上では非表示 (新規追加時は False で固定)
    is_exact_recording_enabled: bool = False
    # 録画対象のチャンネルにワンセグ放送が含まれる場合、ワンセグ放送を別ファイルに同時録画するかどうか
    ## UI 上では非表示 (新規追加時は False で固定)
    is_oneseg_separate_output_enabled: bool = False
    # 同一チャンネルで時間的に隣接した録画予約がある場合に、それらを同一の録画ファイルに続けて出力するかどうか
    ## UI 上では非表示 (新規追加時は False で固定)
    is_sequential_recording_in_single_file_enabled: bool = False
    # チューナーを強制指定する際のチューナー ID / 自動選択の場合は None
    # UI 上では非表示 (新規追加時は None で固定)
    forced_tuner_id: Annotated[int, Field(ge=0)] | None = None

# 録画フォルダ
class RecordingFolder(BaseModel):
    # 録画フォルダのパス
    recording_folder_path: str
    # 録画ファイル名テンプレート: RecName_Macro.dll によるファイル名テンプレートの文字列
    ## None のとき、RecName_Macro.dll のデフォルト設定に従う
    recording_file_name_template: str | None = None
    # ワンセグ放送を別ファイルに同時録画する場合の録画フォルダかどうか
    is_oneseg_separate_recording_folder: bool = False

# 録画設定プリセット一覧
class RecordSettingsPresets(BaseModel):
    # グローバルデフォルト値
    global_defaults: RecordSettingsGlobalDefaults
    # プリセット一覧 (ID=0 のデフォルトプリセットを含む)
    presets: list[RecordSettingsPreset]

# 録画設定プリセット
class RecordSettingsPreset(BaseModel):
    # プリセット ID (0 がデフォルトプリセット)
    id: int
    # プリセット名
    name: str
    # このプリセットの録画設定
    record_settings: RecordSettings

# 録画設定のグローバルデフォルト値
## EpgTimerSrv.ini の [SET] セクションから取得した、各設定の「デフォルト設定を使う」選択時に適用される実際の値
class RecordSettingsGlobalDefaults(BaseModel):
    # グローバルデフォルトの録画開始マージン (秒)
    recording_start_margin: int
    # グローバルデフォルトの録画終了マージン (秒)
    recording_end_margin: int
    # 字幕データ録画のグローバルデフォルト
    caption_recording_mode: Literal['Enable', 'Disable']
    # データ放送録画のグローバルデフォルト
    data_broadcasting_recording_mode: Literal['Enable', 'Disable']
    # 録画後動作のグローバルデフォルト
    post_recording_mode: Literal['Nothing', 'Standby', 'StandbyAndReboot', 'Suspend', 'SuspendAndReboot', 'Shutdown']

# ***** キャプチャ *****

class Captures(BaseModel):
    captures: list[Capture]
    programs: list[CaptureProgram]
    next_cursor: str | None

class Capture(BaseModel):
    id: int
    file_hash: str
    file_size: int
    captured_at: datetime
    broadcast_at: datetime | None
    image_width: int
    image_height: int
    metadata_status: Literal['Parsed', 'NoMetadata', 'Invalid']
    playback_position: float | None
    caption_text: str | None
    is_caption_composited: bool
    is_comment_composited: bool
    capture_program_id: int | None
    is_favorite: bool | None
    tag_ids: list[int] | None

class CaptureProgram(BaseModel):
    id: int
    network_id: int
    service_id: int
    event_id: int
    start_time: datetime
    # 放送時間未定の番組で撮ったキャプチャだけで作った放送回は、終了時刻と番組長が不明なので null になる
    end_time: datetime | None
    duration: float | None
    title: str
    description: str
    channel: CaptureChannel | None
    recorded_program_ids: list[int]

class CaptureChannel(BaseModel):
    id: str
    display_channel_id: str
    name: str
    type: str

class CaptureSections(BaseModel):
    sections: list[CaptureSection]
    total: int

class CaptureSection(BaseModel):
    date: str
    count: int

class CapturePrograms(BaseModel):
    programs: list[CaptureProgramAlbum]
    next_cursor: str | None

class CaptureProgramAlbum(CaptureProgram):
    capture_count: int
    cover_capture: Capture

class CaptureTag(BaseModel):
    id: int
    name: str
    capture_count: int
    created_at: datetime
    updated_at: datetime

class CaptureDeleteResult(BaseModel):
    deleted_capture_ids: list[int]
    failed_capture_ids: list[int]

class CaptureDetail(Capture):
    program: CaptureProgram | None
    files: list[CaptureFile]

class CaptureFile(BaseModel):
    file_name: str
    file_path: str
    status: Literal['Available', 'Missing', 'Invalid']

# ***** データ放送 *****

class DataBroadcastingInternetStatus(BaseModel):
    success: bool
    ip_address: str | None
    response_time_milliseconds: int | None

# ***** ニコニコ実況連携 *****

class JikkyoWebSocketInfo(BaseModel):
    # 視聴セッション維持用 WebSocket API の URL (NX-Jikkyo)
    watch_session_url: str | None
    # 視聴セッション維持用 WebSocket API の URL (ニコニコ生放送)
    nicolive_watch_session_url: str | None = None
    # 視聴セッション維持用 WebSocket API のエラー情報 (ニコニコ生放送)
    nicolive_watch_session_error: str | None = None
    # コメント受信用 WebSocket API の URL (NX-Jikkyo)
    comment_session_url: str | None
    # 同時放送の他局から追加でコメントを受信する WebSocket API の URL 一覧 (NX-Jikkyo)
    additional_comment_session_urls: list[str] = Field(default_factory=list)
    # 現在は NX-Jikkyo のみ存在するニコニコ実況チャンネルかどうか
    is_nxjikkyo_exclusive: bool

class JikkyoComment(BaseModel):
    time: float
    type: Literal['top', 'right', 'bottom']
    size: Literal['big', 'medium', 'small']
    color: str
    author: str
    text: str

class JikkyoComments(BaseModel):
    is_success: bool
    comments: list[JikkyoComment]
    detail: str

class VideoSeekPosition(BaseModel):
    # 指定時刻の直前にあるキーフレームの録画ファイル内バイト位置
    position: int
    # そのキーフレームの録画先頭からの相対時刻 (秒)
    time: float

class ThirdpartyAuthURL(BaseModel):
    authorization_url: str

# ***** Bangumi 連携 *****

class BangumiAuthRequest(BaseModel):
    access_token: Annotated[str, Field(min_length=1, max_length=512)]

class BangumiPlaybackProgressRequest(BaseModel):
    playback_position: Annotated[float, Field(ge=0, allow_inf_nan=False)]
    duration: Annotated[float, Field(gt=0, allow_inf_nan=False)]

class HistoryPlaybackProgress(BangumiPlaybackProgressRequest):
    video_id: int

class WatchedHistoryUpdate(WatchedHistory):
    playback_progress: Annotated[HistoryPlaybackProgress | None, Field(default=None)]
    live_playback_progress: Annotated[LiveHistoryPlaybackProgress | None, Field(default=None)]

class LiveHistoryPlaybackProgress(BaseModel):
    # 表示用 ID ではなく、録画番組の channel_id と同じ放送チャンネル ID を受け取る。
    channel_id: Annotated[str, Field(min_length=1)]
    playback_time: Annotated[float, Field(gt=0, allow_inf_nan=False)]

class BangumiPlaybackProgressResponse(BaseModel):
    status: Literal['Completed', 'AlreadyCompleted', 'Pending', 'NotEligible']

# ***** Twitter 連携 *****

class Tweet(BaseModel):
    source: Literal['Twitter', 'Bluesky']
    id: str
    created_at: datetime
    user: TweetUser
    text: str
    lang: str
    via: str
    image_urls: list[str] | None
    movie_url: str | None
    retweet_count: int
    retweeted: bool
    favorite_count: int
    favorited: bool
    retweeted_tweet: Tweet | None
    quoted_tweet: Tweet | None

class TweetUser(BaseModel):
    source: Literal['Twitter', 'Bluesky']
    id: str
    name: str
    screen_name: str
    icon_url: str

class TwitterAPIResult(BaseModel):
    is_success: bool
    detail: str

class PostTweetResult(TwitterAPIResult):
    tweet_url: str
    tweet_id: str | None = None
    post_uri: str | None = None
    post_cid: str | None = None

class TimelineLoadMoreCursor(BaseModel):
    cursor_type: Literal['Older', 'Gap', 'ShowMore']
    cursor_id: str
    entry_id: str | None
    upper_created_at: datetime | None
    lower_created_at: datetime | None

class TimelineTweetsResult(TwitterAPIResult):
    tweets: list[Tweet]
    newer_cursor_id: str | None
    load_more_cursors: list[TimelineLoadMoreCursor]
    is_cursor_consumed: bool

class TwitterGraphQLAPIEndpointInfo(BaseModel):
    method: Literal['GET', 'POST']
    query_id: str
    endpoint: str
    features: dict[str, bool] | None

    @computed_field
    @property
    def path(self) -> str:
        return f'/i/api/graphql/{self.query_id}/{self.endpoint}'

# ***** ユーザー *****

class UserAccessToken(BaseModel):
    access_token: str
    token_type: str

# ***** メンテナンス *****

class MaintenanceTaskStatus(BaseModel):
    is_running: bool = False
    processed_count: int = 0
    total_count: int = 0
    # 一括スキャンの開始時に、登録済みのファイルがあったかどうか (初回のスキャンと、追加・変更されたファイルを探すスキャンを区別する)
    has_registered_files: bool = False

# ***** バージョン情報 *****

class VersionInformation(BaseModel):
    version: str
    latest_version: str | None
    environment: Literal['Windows', 'Linux', 'Linux-Docker', 'Linux-ARM']
    backend: Literal['EDCB', 'Mirakurun', 'EPGStation']
    encoder: Literal['FFmpeg', 'QSVEncC', 'NVEncC', 'VCEEncC', 'rkmppenc']
