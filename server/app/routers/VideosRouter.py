
import asyncio
import difflib
import hashlib
import json
import pathlib
import re
from datetime import datetime
from email.utils import parsedate
from typing import Annotated, Any, Literal, cast

import anyio
import cv2
import numpy as np
from ariblib.sections import TimeOffsetSection
from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Path,
    Query,
    Request,
    Response,
    status,
)
from fastapi.responses import FileResponse
from numpy.typing import NDArray
from starlette.datastructures import Headers
from tortoise import connections

from app import logging, schemas
from app.constants import JST, STATIC_DIR, THUMBNAILS_DIR
from app.metadata.RecordedScanTask import (
    RecordedFileMetadataNotStableError,
    RecordedFileMetadataRefreshError,
    RecordedScanTask,
)
from app.metadata.SeriesIndexer import NormalizeSeriesTitle, ParseSeriesTitle
from app.metadata.ThumbnailGenerator import ThumbnailGenerator
from app.metadata.TSInfoAnalyzer import TSInfoAnalyzer
from app.models.Capture import Capture, CaptureFile, CaptureProgram
from app.models.RecordedProgram import RecordedProgram
from app.models.User import User
from app.routers.UsersRouter import GetCurrentAdminUser
from app.streams.RecordingPlaybackTracker import (
    RecordingPlaybackTracker,
    RecordingPlaybackVideo,
)
from app.utils.DisconnectAwareFileResponse import DisconnectAwareFileResponse
from app.utils.DriveIOLimiter import DriveIOLimiter
from app.utils.GGuide import GetRecordedGGuideImagePath
from app.utils.JikkyoClient import JikkyoClient
from app.utils.ProcessLimiter import ProcessLimiter
from app.utils.RecordedWebVTTSidecar import RecordedWebVTTSidecar
from app.utils.TSInformation import TSInformation


# ルーター
router = APIRouter(
    tags = ['Videos'],
    prefix = '/api/videos',
)

# ページングで一度に取得する録画番組の数
PAGE_SIZE = 30


def NormalizeSeriesSearchTitle(title: str) -> str:
    """
    シリーズ検索用に番組タイトルから話数・副題を取り除いた基準タイトルを生成する。

    Args:
        title (str): 元の番組タイトル。

    Returns:
        str: シリーズ検索用の基準タイトル。
    """

    parsed_title = ParseSeriesTitle(title, [])
    if parsed_title is not None:
        return parsed_title.normalized_title

    # 話数を抽出できない番組も候補検索には残すが、Unicode と空白だけを揃える。
    return NormalizeSeriesTitle(title)


def CalculateStringSimilarity(str1: str, str2: str) -> float:
    """
    文字列類似度を計算する。

    Args:
        str1 (str): 比較元文字列。
        str2 (str): 比較先文字列。

    Returns:
        float: 0.0〜1.0 の類似度。
    """

    if str1 == str2:
        return 1.0
    if len(str1) == 0 or len(str2) == 0:
        return 0.0

    # 文字の順序と重複を保持する比較へ切り替え、共通文字が多いだけの別作品が高得点になるのを防ぐ。
    return difflib.SequenceMatcher(None, str1, str2, autojunk=False).ratio()


def CalculateSeriesTitleScore(current_title: str, target_title: str) -> int:
    """
    タイトルマッチングスコアを計算する。

    Args:
        current_title (str): 検索基準番組のタイトル。
        target_title (str): 候補番組のタイトル。

    Returns:
        int: タイトルスコア。
    """

    current_base = NormalizeSeriesSearchTitle(current_title)
    target_base = NormalizeSeriesSearchTitle(target_title)

    if current_base == target_base and len(current_base) > 0:
        return 60

    similarity = CalculateStringSimilarity(current_base, target_base)
    if similarity >= 0.9:
        return 55
    if similarity >= 0.8:
        return 50
    if similarity >= 0.7:
        return 40

    keywords = [word for word in re.split(r'[\s\u3000]+', current_base) if len(word) >= 2]
    if len(keywords) == 0:
        return 0

    matched = len([keyword for keyword in keywords if keyword in target_base])
    match_rate = matched / len(keywords)
    if match_rate >= 0.8:
        return 35
    if match_rate >= 0.6:
        return 25
    if match_rate >= 0.4:
        return 15
    if match_rate >= 0.2:
        return 8
    return 0


def CalculateSeriesTimeScore(current: schemas.RecordedProgram, target: schemas.RecordedProgram) -> int:
    """
    時間帯マッチングスコアを計算する。

    Args:
        current (schemas.RecordedProgram): 検索基準番組。
        target (schemas.RecordedProgram): 候補番組。

    Returns:
        int: 時間帯スコア。
    """

    current_time = current.start_time
    target_time = target.start_time
    date_diff_days = abs((current_time.date() - target_time.date()).days)
    day_diff = abs((current_time.weekday() - target_time.weekday() + 7) % 7)
    total_minute_diff = abs(current_time.hour - target_time.hour) * 60 + abs(current_time.minute - target_time.minute)

    if date_diff_days >= 1 and date_diff_days <= 7:
        if total_minute_diff <= 5:
            return 20
        if total_minute_diff <= 15:
            return 18
        if total_minute_diff <= 30:
            return 16

    if day_diff == 0:
        if total_minute_diff <= 5:
            return 20
        if total_minute_diff <= 15:
            return 18
        if total_minute_diff <= 30:
            return 15
        if total_minute_diff <= 60:
            return 10

    if total_minute_diff <= 15:
        return 12
    if total_minute_diff <= 30:
        return 8
    if total_minute_diff <= 60:
        return 5
    return 0


def GetSeriesChannelType(channel_number: str) -> str:
    """
    チャンネル番号から Series パネル用のチャンネル種別を返す。

    Args:
        channel_number (str): チャンネル番号。

    Returns:
        str: terrestrial / bs / cs / other のいずれか。
    """

    try:
        number = int(channel_number)
    except ValueError:
        return 'other'
    if number >= 1 and number <= 12:
        return 'terrestrial'
    if number >= 101 and number <= 999:
        return 'bs'
    if number >= 1000:
        return 'cs'
    return 'other'


def CalculateSeriesChannelScore(current: schemas.RecordedProgram, target: schemas.RecordedProgram) -> int:
    """
    チャンネルマッチングスコアを計算する。

    Args:
        current (schemas.RecordedProgram): 検索基準番組。
        target (schemas.RecordedProgram): 候補番組。

    Returns:
        int: チャンネルスコア。
    """

    if current.channel is None or target.channel is None:
        return 0
    if current.channel.id == target.channel.id:
        return 10
    if (
        current.channel.network_id is not None and
        target.channel.network_id is not None and
        current.channel.network_id == target.channel.network_id
    ):
        return 6
    if GetSeriesChannelType(current.channel.channel_number) == GetSeriesChannelType(target.channel.channel_number):
        return 3
    return 0


def CalculateSeriesMetadataScore(current: schemas.RecordedProgram, target: schemas.RecordedProgram) -> int:
    """
    メタデータマッチングスコアを計算する。

    Args:
        current (schemas.RecordedProgram): 検索基準番組。
        target (schemas.RecordedProgram): 候補番組。

    Returns:
        int: メタデータスコア。
    """

    score = 0
    if current.series_id is not None and current.series_id == target.series_id:
        return 10

    if len(current.genres) > 0 and len(target.genres) > 0:
        exact_match = any(
            current_genre['major'] == target_genre['major'] and
            current_genre['middle'] == target_genre['middle']
            for current_genre in current.genres
            for target_genre in target.genres
        )
        if exact_match:
            series_genres = ['アニメ・特撮', 'ドラマ', '情報・ワイドショー']
            is_series_genre = any(genre['major'] in series_genres for genre in current.genres)
            score += 5 if is_series_genre else 4
        else:
            major_match = any(
                current_genre['major'] == target_genre['major']
                for current_genre in current.genres
                for target_genre in target.genres
            )
            if major_match:
                score += 2

    duration_diff = abs(current.duration - target.duration)
    if duration_diff <= 300:
        score += 3
    elif duration_diff <= 600:
        score += 2
    elif duration_diff <= 900:
        score += 1
    return min(score, 10)


def CalculateSeriesMatchScore(current: schemas.RecordedProgram, target: schemas.RecordedProgram) -> int:
    """
    Series パネルと同じ条件で候補番組の総合スコアを計算する。

    Args:
        current (schemas.RecordedProgram): 検索基準番組。
        target (schemas.RecordedProgram): 候補番組。

    Returns:
        int: 総合スコア。
    """

    return (
        CalculateSeriesTitleScore(current.title, target.title) +
        CalculateSeriesTimeScore(current, target) +
        CalculateSeriesChannelScore(current, target) +
        CalculateSeriesMetadataScore(current, target)
    )


async def ConvertRowToRecordedProgram(row: dict[str, Any]) -> schemas.RecordedProgram:
    """ データベースの行データを RecordedProgram Pydantic モデルに変換する共通処理 """

    # cm_sections は小さいので、通常通りパースする
    cm_sections: list[schemas.CMSection] | None = None
    if row['cm_sections'] is not None:
        cm_sections = json.loads(row['cm_sections'])

    # thumbnail_info は小さいので、通常通りパースする
    thumbnail_info: schemas.ThumbnailInfo | None = None
    if row['thumbnail_info'] is not None:
        if isinstance(row['thumbnail_info'], str):
            thumbnail_info = json.loads(row['thumbnail_info'])
        else:
            thumbnail_info = row['thumbnail_info']

    # recorded_video のデータを構築
    recorded_video_dict = {
        'id': row['rv_id'],
        'status': row['status'],
        'file_path': row['file_path'],
        'file_hash': row['file_hash'],
        'file_size': row['file_size'],
        'file_created_at': row['file_created_at'],
        'file_modified_at': row['file_modified_at'],
        'recording_start_time': row['recording_start_time'],
        'recording_end_time': row['recording_end_time'],
        'duration': row['video_duration'],
        'container_format': row['container_format'],
        'video_codec': row['video_codec'],
        'video_codec_profile': row['video_codec_profile'],
        'video_scan_type': row['video_scan_type'],
        'video_frame_rate': row['video_frame_rate'],
        'video_resolution_width': row['video_resolution_width'],
        'video_resolution_height': row['video_resolution_height'],
        'has_video_stream_changes': row['has_video_stream_changes'],
        'primary_audio_codec': row['primary_audio_codec'],
        'primary_audio_channel': row['primary_audio_channel'],
        'primary_audio_sampling_rate': row['primary_audio_sampling_rate'],
        'secondary_audio_codec': row['secondary_audio_codec'],
        'secondary_audio_channel': row['secondary_audio_channel'],
        'secondary_audio_sampling_rate': row['secondary_audio_sampling_rate'],
        'cm_sections': cm_sections,
        'thumbnail_info': thumbnail_info,
        'created_at': row['rv_created_at'],
        'updated_at': row['rv_updated_at'],
    }

    # channel のデータを構築 (channel_id が存在する場合のみ)
    channel_dict: dict[str, Any] | None = None
    if row['ch_id'] is not None:
        channel_dict = {
            'id': row['ch_id'],
            'display_channel_id': row['display_channel_id'],
            'network_id': row['ch_network_id'],
            'service_id': row['ch_service_id'],
            'transport_stream_id': row['transport_stream_id'],
            'remocon_id': row['remocon_id'],
            'channel_number': row['channel_number'],
            'type': row['type'],
            'name': row['ch_name'],
            'jikkyo_force': row['jikkyo_force'],
            'is_subchannel': bool(row['is_subchannel']),
            'is_radiochannel': bool(row['is_radiochannel']),
            'is_watchable': bool(row['is_watchable']),
        }

    # recorded_program のデータを構築
    recorded_program_dict = {
        'id': row['rp_id'],
        'recorded_video': recorded_video_dict,
        'recording_start_margin': row['recording_start_margin'],
        'recording_end_margin': row['recording_end_margin'],
        'is_partially_recorded': bool(row['is_partially_recorded']),
        'channel': channel_dict,  # channel_id が存在しない場合は None
        'channel_id': row['channel_id'],
        'network_id': row['network_id'],
        'service_id': row['service_id'],
        'event_id': row['event_id'],
        'series_id': row['series_id'],
        'series_broadcast_period_id': row['series_broadcast_period_id'],
        'title': row['title'],
        'series_title': row['series_title'],
        'episode_number': row['episode_number'],
        'bangumi_subject_id': row['bangumi_subject_id'],
        'bangumi_episode_id': row['bangumi_episode_id'],
        'subtitle': row['subtitle'],
        'description': row['description'],
        'detail': json.loads(row['detail']),
        'start_time': row['start_time'],
        'end_time': row['end_time'],
        'duration': row['duration'],
        'is_free': bool(row['is_free']),
        'genres': json.loads(row['genres']),
        'primary_audio_type': row['primary_audio_type'],
        'primary_audio_language': row['primary_audio_language'],
        'secondary_audio_type': row['secondary_audio_type'],
        'secondary_audio_language': row['secondary_audio_language'],
        'created_at': row['created_at'],
        'updated_at': row['updated_at'],
    }

    # Pydantic モデルに変換し、録画中であれば実際に書き込まれたメディア時間を反映する
    recorded_program = schemas.RecordedProgram.model_validate(recorded_program_dict)
    await ApplyRecordingPlaybackSnapshot(recorded_program)
    return recorded_program


async def ApplyRecordingPlaybackSnapshot(
    recorded_program: RecordedProgram | schemas.RecordedProgram,
) -> None:
    """
    録画中番組のレスポンスへ、実際のメディア進行状況を反映する

    DB に保存された初回解析時点の値は変更せず、API レスポンス上の録画時間・ファイル情報だけを更新する。
    MPEG-TS の PCR / DTS を取得できた場合だけ duration を伸ばし、未対応コンテナを壁時計時刻で推測しない。

    Args:
        recorded_program (RecordedProgram | schemas.RecordedProgram): API へ返す録画番組情報

    Returns:
        None
    """

    recorded_video = recorded_program.recorded_video
    if recorded_video.status != 'Recording':
        return

    snapshot = await RecordingPlaybackTracker.getCurrentSnapshot(
        recorded_program.id,
        cast(RecordingPlaybackVideo, recorded_video),
    )
    recorded_video.file_size = snapshot.file_size
    if snapshot.file_modified_at is not None:
        recorded_video.file_modified_at = snapshot.file_modified_at
    if snapshot.is_timeline_ready is True:
        # tracker が同一ファイル内の単調増加と差し替え時の時間軸リセットを所有するため、その値を正として返す。
        recorded_video.duration = snapshot.available_duration_seconds
    elif snapshot.is_metadata_fallback_valid is False:
        recorded_video.duration = 0.0


async def GetRecordedProgramIDsSortedByFilePath(
    where_clause: str,
    params: list[Any],
    order: Literal['file_path_asc', 'file_path_desc'],
) -> list[int]:
    """
    条件に一致する録画番組の ID を、録画ファイルのパスの自然順に並べて取得する
    パスに含まれる数字の並びは数値として比較し (「#9」→「#10」の順になる) 、それ以外の文字は大文字と小文字を区別せずに比較する

    Args:
        where_clause (str): rv.status != 'Missing' に AND で続ける WHERE 句 (条件がなければ空文字列)
        params (list[Any]): WHERE 句のプレースホルダーに渡すパラメータ
        order (Literal['file_path_asc', 'file_path_desc']): 昇順か降順か

    Returns:
        list[int]: 並べ替えた録画番組の ID のリスト
    """

    # 条件に一致する録画番組の ID と録画ファイルのパスだけを取得する
    ## SQLite には自然順の比較がないため、並べ替えは取得後に Python で行う
    ## 検索の条件が局名を参照するため、channels テーブルも JOIN する
    query = f"""
        SELECT
            rp.id AS rp_id,
            rv.file_path
        FROM recorded_programs rp
        JOIN recorded_videos rv ON rp.id = rv.recorded_program_id
        LEFT JOIN channels ch ON rp.channel_id = ch.id
        WHERE rv.status != 'Missing' {where_clause}
    """
    conn = connections.get('default')
    rows = await conn.execute_query(query, params)

    def SortByNaturalOrder() -> list[int]:
        # パスを数字の並びとそれ以外に分割し、数字の並びだけを数値として比較する
        ## re.split() に () 付きのパターンを渡すと、奇数番目に数字の並び、偶数番目にそれ以外の文字列が入るため、同じ位置どうしは必ず同じ型で比較される
        ## 自然順で同じになるパス (「01」と「1」など) は、元のパスと ID の順で並べる
        sort_keys: list[tuple[list[int | str], str, int]] = []
        for row in rows[1]:
            parts: list[int | str] = []
            for index, part in enumerate(re.split(r'(\d+)', row['file_path'])):
                if index % 2 == 1:
                    parts.append(int(part))
                else:
                    parts.append(part.casefold())
            sort_keys.append((parts, row['file_path'], row['rp_id']))
        sort_keys.sort(reverse=(order == 'file_path_desc'))
        return [sort_key[2] for sort_key in sort_keys]

    # 録画が数万件あるとイベントループを止めるほどの CPU 時間がかかるため、並べ替えはスレッドで行う
    return await asyncio.to_thread(SortByNaturalOrder)


async def GetRecordedProgram(video_id: Annotated[int, Path(description='録画番組の ID 。')]) -> RecordedProgram:
    """ 録画番組 ID から録画番組情報を取得する """

    # 録画番組情報を取得
    recorded_program = await RecordedProgram.all() \
        .select_related('recorded_video') \
        .select_related('channel') \
        .get_or_none(id=video_id)
    # 録画ファイルが見つからなくなった (Missing の) 録画番組は、再生も再解析もできないので、存在しない録画番組と同じく扱う
    if recorded_program is None or recorded_program.recorded_video.status == 'Missing':
        logging.error(f'[VideosRouter][GetRecordedProgram] Specified video_id was not found. [video_id: {video_id}]')
        raise HTTPException(
            status_code = status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail = 'Specified video_id was not found',
        )

    return recorded_program


async def GetThumbnailResponse(
    request: Request,
    recorded_program: RecordedProgram,
    return_tiled: bool = False,
) -> FileResponse | Response:
    """
    サムネイル画像のレスポンスを生成する共通処理
    ETags と Last-Modified を使ったキャッシュ制御を行う

    Args:
        request (Request): FastAPI のリクエストオブジェクト
        recorded_program (RecordedProgram): 録画番組情報
        is_tile (bool, optional): シークバー用タイル画像かどうか. Defaults to False.

    Returns:
        Union[FileResponse, Response]: サムネイル画像のレスポンス
    """

    def IsContentNotModified(response_headers: Headers, request_headers: Headers) -> bool:
        """
        リクエストヘッダーとレスポンスヘッダーから、304 を返すべきかどうかを判定する

        Args:
            response_headers (Headers): レスポンスヘッダー
            request_headers (Headers): リクエストヘッダー

        Returns:
            bool: 304 を返すべき場合は True
        """

        def ParseIfNoneMatch(header_value: str) -> set[str]:
            """ If-None-Match ヘッダーを RFC 準拠の形で解析してタグ集合に変換する """

            tags: set[str] = set()
            for raw_tag in header_value.split(','):
                tag = raw_tag.strip()
                if not tag:
                    continue
                if tag == '*':
                    tags.add('*')
                    continue
                if tag.startswith('W/'):
                    tag = tag[2:]
                if len(tag) >= 2 and tag[0] == '"' and tag[-1] == '"':
                    tag = tag[1:-1]
                tags.add(tag)
            return tags

        # If-None-Match による判定 (優先度が最も高い)
        if_none_match = request_headers.get('if-none-match')
        etag = response_headers.get('etag')
        if if_none_match is not None:
            request_tags = ParseIfNoneMatch(if_none_match)
            if '*' in request_tags:
                # * はリソースが存在するなら常に 304 を返す
                return etag is not None
            if etag is not None:
                normalized_etag = etag.strip('"')
                if normalized_etag in request_tags or etag in request_tags:
                    return True
            # If-None-Match が存在する場合は If-Modified-Since を無視する (RFC 準拠)
            return False

        # If-Modified-Since による判定 (If-None-Match が無い場合のみ評価)
        try:
            if_modified_since = parsedate(request_headers['if-modified-since'])
            last_modified = parsedate(response_headers['last-modified'])
            if (
                if_modified_since is not None and
                last_modified is not None and
                if_modified_since >= last_modified
            ):
                return True
        except KeyError:
            pass

        return False

    def CreateDefaultThumbnailResponse() -> FileResponse:
        """ 録画中 or サムネイル画像が存在しない場合に返すデフォルトのレスポンスを返す """

        default_thumbnail_path = STATIC_DIR / 'thumbnails/default.webp'
        # キャッシュさせないようにヘッダーを設定
        headers = {
            'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
            'Pragma': 'no-cache',
            'Expires': '0',
        }
        return FileResponse(
            path = default_thumbnail_path,
            media_type = 'image/webp',
            headers = headers,
        )

    # 録画中はシーク用タイルを生成しないため、タイル要求には常にデフォルト画像を返す。
    ## 代表画像は安定した書き込み済み区間から早期生成されるため、存在する場合は後段で通常どおり返す。
    if recorded_program.recorded_video.status == 'Recording' and return_tiled is True:
        return CreateDefaultThumbnailResponse()

    # サムネイル画像のパスを生成
    suffix = '_tile' if return_tiled else ''
    base_path = anyio.Path(str(THUMBNAILS_DIR)) / f'{recorded_program.recorded_video.file_hash}{suffix}'

    # WebP のみを試す
    thumbnail_path = None
    media_type = None
    path = base_path.with_suffix('.webp')
    if await path.is_file():
        thumbnail_path = path
        media_type = 'image/webp'

    # サムネイル画像が存在しない場合はデフォルトのサムネイル画像を返す
    if thumbnail_path is None:
        return CreateDefaultThumbnailResponse()

    # サムネイル画像のファイル情報を取得
    stat_result = await thumbnail_path.stat()

    # revision クエリ付きかつ録画完了済みのサムネイルは、再生成・差し替え時に revision が単調増加して URL が変わるため、
    # ブラウザ側で 24 時間キャッシュさせて一覧再訪問時の 304 再検証・DB クエリを省く。
    ## revision なし（旧クライアントや録画中番組）は従来通り must-revalidate とする。
    has_revision_param = bool(request.query_params.get('revision'))
    cache_control = (
        'public, no-transform, max-age=86400'
        if has_revision_param and recorded_program.recorded_video.status != 'Recording'
        else 'public, no-transform, max-age=0, must-revalidate'
    )

    # FileResponse を生成
    ## 事前に stat_result を渡すことで、返却前に ETag を含む返却予定のレスポンスヘッダーを確認できる
    response = FileResponse(
        path = thumbnail_path,
        media_type = media_type,
        stat_result = stat_result,
        headers = {
            'Cache-Control': cache_control,
        },
    )

    # If-None-Match と If-Modified-Since の検証
    # FileResponse が実装していない 304 判定を行う
    if IsContentNotModified(response.headers, request.headers):
        # 304 レスポンスでは Content-Length ヘッダーを除外する必要がある
        # （大文字小文字を区別せずにフィルタリング）
        headers_304 = {
            key: value for key, value in response.headers.items()
            if key.lower() != 'content-length'
        }
        return Response(
            status_code = 304,
            headers = headers_304,
        )

    return response


@router.get(
    '',
    summary = '録画番組一覧 API',
    response_description = '録画番組の情報のリスト。',
    response_model = schemas.RecordedPrograms,
)
async def VideosAPI(
    order: Annotated[Literal['desc', 'asc', 'ids', 'file_path_asc', 'file_path_desc'], Query(description='ソート順序 (desc or asc or ids or file_path_asc or file_path_desc) 。ids を指定すると、ids パラメータで指定された順序を維持する。')] = 'desc',
    page: Annotated[int, Query(description='ページ番号。')] = 1,
    ids: Annotated[list[int] | None, Query(description='録画番組 ID のリスト。指定時は指定された ID の録画番組のみを返す。')] = None,
    channel_id: Annotated[str | None, Query(description='チャンネル ID 。指定時は同一チャンネルの録画番組に絞り込む。')] = None,
    genre: Annotated[str | None, Query(description='ジャンル名。指定時は genres に含まれる録画番組に絞り込む。')] = None,
    recording_status: Annotated[Literal['Recording', 'Recorded', 'AnalysisFailed'] | None, Query(description='録画状態。指定時は同一状態の録画番組に絞り込む。')] = None,
) -> schemas.RecordedPrograms:
    """
    すべての録画番組を一度に 30 件ずつ取得する。<br>
    order には "desc" か "asc" か "ids" か "file_path_asc" か "file_path_desc" を指定する。"desc" と "asc" は番組の開始時刻順、"file_path_asc" と "file_path_desc" は録画ファイルのパスの自然順 (数字は数値として比較する) に並べる。"ids" を指定すると、ids パラメータで指定された順序を維持する。<br>
    page (ページ番号) には 1 以上の整数を指定する。<br>
    ids には録画番組 ID のリストを指定できる。指定時は指定された ID の録画番組のみを返す。
    """

    filter_clauses: list[str] = []
    filter_params: list[Any] = []
    if channel_id is not None and channel_id != '':
        filter_clauses.append('AND rp.channel_id = ?')
        filter_params.append(channel_id)
    if genre is not None and genre != '':
        filter_clauses.append('AND rp.genres LIKE ?')
        filter_params.append(f'%"{genre}"%')
    if recording_status is not None:
        filter_clauses.append('AND rv.status = ?')
        filter_params.append(recording_status)
    filter_where_clause = '\n        '.join(filter_clauses)

    # 録画ファイルのパスの自然順では、条件に一致する録画番組の ID を自然順に並べ、表示するページの ID の順序を維持して取得する
    if order == 'file_path_asc' or order == 'file_path_desc':
        where_clauses: list[str] = []
        where_params: list[Any] = []
        if ids is not None:
            where_clauses.append(f'AND rp.id IN ({",".join(["?" for _ in ids])})')
            where_params = [*ids]
        where_clauses.extend(filter_clauses)
        where_clause = '\n        '.join(where_clauses)
        where_params.extend(filter_params)
        sorted_ids = await GetRecordedProgramIDsSortedByFilePath(where_clause, where_params, order)
        result = await VideosAPI(
            order = 'ids',
            page = 1,
            ids = sorted_ids[(page - 1) * PAGE_SIZE:page * PAGE_SIZE],
            channel_id = channel_id,
            genre = genre,
            recording_status = recording_status,
        )
        result.total = len(sorted_ids)
        return result

    # 生 SQL クエリを構築
    ## CROSS JOIN で録画番組を外側に固定し、録画ファイルの状態で絞り込んでも開始時刻の索引を順にたどって LIMIT の件数で打ち切れるようにする
    ## 通常の JOIN では、SQLite が録画ファイルを外側にして全件を並べ替える実行計画を選ぶことがある
    base_query = """
        SELECT
            rp.id AS rp_id,
            rp.recording_start_margin,
            rp.recording_end_margin,
            rp.is_partially_recorded,
            rp.channel_id,
            rp.network_id,
            rp.service_id,
            rp.event_id,
            rp.series_id,
            rp.series_broadcast_period_id,
            rp.title,
            rp.series_title,
            rp.episode_number,
            rp.bangumi_subject_id,
            rp.bangumi_episode_id,
            rp.subtitle,
            rp.description,
            rp.detail,
            rp.start_time,
            rp.end_time,
            rp.duration,
            rp.is_free,
            rp.genres,
            rp.primary_audio_type,
            rp.primary_audio_language,
            rp.secondary_audio_type,
            rp.secondary_audio_language,
            rp.created_at,
            rp.updated_at,
            rv.id AS rv_id,
            rv.status,
            rv.file_path,
            rv.file_hash,
            rv.file_size,
            rv.file_created_at,
            rv.file_modified_at,
            rv.recording_start_time,
            rv.recording_end_time,
            rv.duration AS video_duration,
            rv.container_format,
            rv.video_codec,
            rv.video_codec_profile,
            rv.video_scan_type,
            rv.video_frame_rate,
            rv.video_resolution_width,
            rv.video_resolution_height,
            rv.has_video_stream_changes,
            rv.primary_audio_codec,
            rv.primary_audio_channel,
            rv.primary_audio_sampling_rate,
            rv.secondary_audio_codec,
            rv.secondary_audio_channel,
            rv.secondary_audio_sampling_rate,
            rv.cm_sections,
            rv.thumbnail_info,
            rv.created_at AS rv_created_at,
            rv.updated_at AS rv_updated_at,
            ch.id AS ch_id,
            ch.display_channel_id,
            ch.network_id AS ch_network_id,
            ch.service_id AS ch_service_id,
            ch.transport_stream_id,
            ch.remocon_id,
            ch.channel_number,
            ch.type,
            ch.name AS ch_name,
            ch.jikkyo_force,
            ch.is_subchannel,
            ch.is_radiochannel,
            ch.is_watchable
        FROM recorded_programs rp
        CROSS JOIN recorded_videos rv ON rp.id = rv.recorded_program_id
        LEFT JOIN channels ch ON rp.channel_id = ch.id
        WHERE rv.status != 'Missing'
        {where_clause}
        ORDER BY rp.start_time {order}, rp.id {order}
        LIMIT ? OFFSET ?
    """

    # ids が指定されている場合は、指定された ID の録画番組のみを返す
    target_ids: list[int] | None = None
    if ids is not None:
        # order が 'ids' の場合は、指定された順序を維持する
        if order == 'ids':
            # ページングを考慮して必要な範囲の ID のみを使用
            target_ids = ids[(page - 1) * PAGE_SIZE:page * PAGE_SIZE]
            if not target_ids:
                return schemas.RecordedPrograms(
                    total = await RecordedProgram.filter(id__in=ids).exclude(recorded_video__status='Missing').count(),
                    recorded_programs = [],
                )

            # IN 句のプレースホルダーを生成
            placeholders = ','.join(['?' for _ in target_ids])
            where_clause = f'AND rp.id IN ({placeholders})'
            if filter_where_clause:
                where_clause = f'{where_clause}\n        {filter_where_clause}'
            query = base_query.format(
                where_clause = where_clause,
                order = 'DESC'  # order は無視されるが、SQL の構文上必要
            )
            params = [*target_ids, *filter_params, str(PAGE_SIZE), '0']  # OFFSET は 0 固定

            # 総数を取得
            total_query = 'SELECT COUNT(*) as count FROM recorded_programs rp JOIN recorded_videos rv ON rp.id = rv.recorded_program_id WHERE rp.id IN ({}) {}'.format(
                ','.join(['?' for _ in ids]),
                filter_where_clause,
            )
            total_params = [*ids, *filter_params]

        else:
            id_where_clause = f'AND rp.id IN ({",".join(["?" for _ in ids])})'
            where_clause = id_where_clause
            if filter_where_clause:
                where_clause = f'{where_clause}\n        {filter_where_clause}'
            # 通常のソート順で取得
            query = base_query.format(
                where_clause = where_clause,
                order = 'DESC' if order == 'desc' else 'ASC'
            )
            params = [*ids, *filter_params, str(PAGE_SIZE), str((page - 1) * PAGE_SIZE)]

            # 総数を取得
            total_query = 'SELECT COUNT(*) as count FROM recorded_programs rp JOIN recorded_videos rv ON rp.id = rv.recorded_program_id WHERE rp.id IN ({}) {}'.format(
                ','.join(['?' for _ in ids])
                ,
                filter_where_clause,
            )
            total_params = [*ids, *filter_params]

    else:
        # すべての録画番組を返す
        query = base_query.format(
            where_clause = filter_where_clause,
            order = 'DESC' if order == 'desc' else 'ASC'
        )
        params = [*filter_params, str(PAGE_SIZE), str((page - 1) * PAGE_SIZE)]

        # 総数を取得
        total_query = f'SELECT COUNT(*) as count FROM recorded_programs rp JOIN recorded_videos rv ON rp.id = rv.recorded_program_id WHERE 1=1 {filter_where_clause}'
        total_params = filter_params

    try:
        # データベースから一覧と総件数を並行取得する
        conn = connections.get('default')
        rows, total_result = await asyncio.gather(
            conn.execute_query(query, params),
            conn.execute_query(total_query, total_params),
        )
        total = total_result[1][0]['count']

        # 結果を Pydantic モデルへ並行変換する (録画中スナップショット取得も含め直列待機しない)
        recorded_programs: list[schemas.RecordedProgram] = list(await asyncio.gather(
            *(ConvertRowToRecordedProgram(row) for row in rows[1]),
        ))

        # order が 'ids' の場合は、指定された順序を維持する
        if ids is not None and order == 'ids':
            # 指定された順序でソート
            assert target_ids is not None
            id_to_index = {id: index for index, id in enumerate(target_ids)}
            recorded_programs = sorted(recorded_programs, key=lambda x: id_to_index[x.id])

        return schemas.RecordedPrograms(
            total = total,
            recorded_programs = recorded_programs,
        )

    except Exception as ex:
        logging.error('[VideosAPI] Failed to execute raw SQL query:', exc_info=ex)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail='Failed to execute raw SQL query',
        )


@router.get(
    '/search',
    summary = '録画番組検索 API',
    response_description = '検索条件に一致する録画番組の情報のリスト。',
    response_model = schemas.RecordedPrograms,
)
async def VideosSearchAPI(
    query: Annotated[str, Query(description='検索キーワード。title または series_title または subtitle のいずれかに部分一致する録画番組を検索する。')] = '',
    order: Annotated[Literal['desc', 'asc', 'file_path_asc', 'file_path_desc'], Query(description='ソート順序 (desc or asc or file_path_asc or file_path_desc) 。')] = 'desc',
    page: Annotated[int, Query(description='ページ番号。')] = 1,
) -> schemas.RecordedPrograms:
    """
    指定されたキーワードで録画番組を一度に 30 件ずつ検索する。<br>
    キーワードは title または series_title または subtitle のいずれかに部分一致する録画番組を検索する。<br>
    order には "desc" か "asc" か "file_path_asc" か "file_path_desc" を指定する。"desc" と "asc" は番組の開始時刻順、"file_path_asc" と "file_path_desc" は録画ファイルのパスの自然順 (数字は数値として比較する) に並べる。<br>
    page (ページ番号) には 1 以上の整数を指定する。<br>
    半角または全角スペースで区切ることで、複数のキーワードによる AND 検索が可能。
    """

    def BuildSearchConditions(query: str) -> tuple[str, list[str], list[str]]:
        """
        検索キーワードから SQL の WHERE 句とパラメータを生成する
        半角または全角スペースで区切られた複数のキーワードを AND 検索する

        Returns:
            tuple[str, list[str], list[str]]: (WHERE 句, パラメータ, 検索キーワードのリスト)
        """

        # 半角・全角スペースで分割
        keywords = [keyword.strip() for keyword in query.replace('　', ' ').split(' ') if keyword.strip()]
        if not keywords:
            return '', [], []

        # 各キーワードに対する検索条件を生成
        conditions: list[str] = []
        params: list[str] = []
        for keyword in keywords:
            # LIKE 検索用のパラメータを生成（前後に % を付与）
            ## 検索語に含まれる % と _ は、ワイルドカードではなくその文字自体として探すよう \ でエスケープする
            escaped_keyword = keyword.lower().replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
            param = f'%{escaped_keyword}%'
            conditions.append('''
                (
                    LOWER(ch.name) LIKE ? ESCAPE '\\' OR
                    LOWER(rp.title) LIKE ? ESCAPE '\\' OR
                    LOWER(rp.series_title) LIKE ? ESCAPE '\\' OR
                    LOWER(rp.subtitle) LIKE ? ESCAPE '\\'
                )
            '''.strip())
            params.extend([param] * 4)  # 4つの検索対象カラムに同じパラメータを使用

        # AND 検索のために conditions を結合
        where_clause = ' AND '.join(conditions)
        return where_clause, params, keywords

    # クエリが空の場合は全件取得と同じ挙動にする
    if not query:
        return await VideosAPI(order=order, page=page)

    # 検索条件を構築
    where_clause, params, keywords = BuildSearchConditions(query)
    if not keywords:  # キーワードが空の場合は全件取得と同じ挙動にする
        return await VideosAPI(order=order, page=page)

    # 録画ファイルのパスの自然順では、検索条件に一致する録画番組の ID を自然順に並べ、表示するページの ID の順序を維持して取得する
    if order == 'file_path_asc' or order == 'file_path_desc':
        sorted_ids = await GetRecordedProgramIDsSortedByFilePath(f'AND {where_clause}', params, order)
        result = await VideosAPI(order='ids', page=1, ids=sorted_ids[(page - 1) * PAGE_SIZE:page * PAGE_SIZE])
        result.total = len(sorted_ids)
        return result

    # 生 SQL クエリを構築
    ## CROSS JOIN で録画番組を外側に固定し、録画ファイルの状態で絞り込んでも開始時刻の索引を順にたどって LIMIT の件数で打ち切れるようにする
    ## 通常の JOIN では、SQLite が録画ファイルを外側にして全件を並べ替える実行計画を選ぶことがある
    base_query = """
        SELECT
            rp.id AS rp_id,
            rp.recording_start_margin,
            rp.recording_end_margin,
            rp.is_partially_recorded,
            rp.channel_id,
            rp.network_id,
            rp.service_id,
            rp.event_id,
            rp.series_id,
            rp.series_broadcast_period_id,
            rp.title,
            rp.series_title,
            rp.episode_number,
            rp.bangumi_subject_id,
            rp.bangumi_episode_id,
            rp.subtitle,
            rp.description,
            rp.detail,
            rp.start_time,
            rp.end_time,
            rp.duration,
            rp.is_free,
            rp.genres,
            rp.primary_audio_type,
            rp.primary_audio_language,
            rp.secondary_audio_type,
            rp.secondary_audio_language,
            rp.created_at,
            rp.updated_at,
            rv.id AS rv_id,
            rv.status,
            rv.file_path,
            rv.file_hash,
            rv.file_size,
            rv.file_created_at,
            rv.file_modified_at,
            rv.recording_start_time,
            rv.recording_end_time,
            rv.duration AS video_duration,
            rv.container_format,
            rv.video_codec,
            rv.video_codec_profile,
            rv.video_scan_type,
            rv.video_frame_rate,
            rv.video_resolution_width,
            rv.video_resolution_height,
            rv.has_video_stream_changes,
            rv.primary_audio_codec,
            rv.primary_audio_channel,
            rv.primary_audio_sampling_rate,
            rv.secondary_audio_codec,
            rv.secondary_audio_channel,
            rv.secondary_audio_sampling_rate,
            rv.cm_sections,
            rv.thumbnail_info,
            rv.created_at AS rv_created_at,
            rv.updated_at AS rv_updated_at,
            ch.id AS ch_id,
            ch.display_channel_id,
            ch.network_id AS ch_network_id,
            ch.service_id AS ch_service_id,
            ch.transport_stream_id,
            ch.remocon_id,
            ch.channel_number,
            ch.type,
            ch.name AS ch_name,
            ch.jikkyo_force,
            ch.is_subchannel,
            ch.is_radiochannel,
            ch.is_watchable
        FROM recorded_programs rp
        CROSS JOIN recorded_videos rv ON rp.id = rv.recorded_program_id
        LEFT JOIN channels ch ON rp.channel_id = ch.id
        WHERE rv.status != 'Missing' AND {where_clause}
        ORDER BY rp.start_time {order}, rp.id {order}
        LIMIT ? OFFSET ?
    """

    # クエリとパラメータを構築
    query = base_query.format(
        where_clause = where_clause,
        order = 'DESC' if order == 'desc' else 'ASC'
    )
    params.extend([str(PAGE_SIZE), str((page - 1) * PAGE_SIZE)])

    # 総数を取得するクエリを構築
    total_query = f"""
        SELECT COUNT(*) as count
        FROM recorded_programs rp
        JOIN recorded_videos rv ON rp.id = rv.recorded_program_id
        LEFT JOIN channels ch ON rp.channel_id = ch.id
        WHERE rv.status != 'Missing' AND {where_clause}
    """
    total_params = params[:-2]  # LIMIT と OFFSET を除外

    try:
        # データベースから一覧と総件数を並行取得する
        conn = connections.get('default')
        rows, total_result = await asyncio.gather(
            conn.execute_query(query, params),
            conn.execute_query(total_query, total_params),
        )
        total = total_result[1][0]['count']

        # 結果を Pydantic モデルへ並行変換する (録画中スナップショット取得も含め直列待機しない)
        recorded_programs: list[schemas.RecordedProgram] = list(await asyncio.gather(
            *(ConvertRowToRecordedProgram(row) for row in rows[1]),
        ))

        return schemas.RecordedPrograms(
            total = total,
            recorded_programs = recorded_programs,
        )

    except Exception as ex:
        logging.error('[VideosSearchAPI] Failed to execute raw SQL query:', exc_info=ex)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail='Failed to execute raw SQL query',
        )


@router.get(
    '/related',
    summary = '関連録画番組 API',
    response_description = '指定された録画番組と同一シリーズまたは関連する録画番組の情報のリスト。',
    response_model = schemas.RecordedPrograms,
)
async def VideosRelatedAPI(
    video_id: Annotated[int, Query(description='検索基準となる録画番組の ID 。')],
    mode: Annotated[Literal['strict', 'relaxed'], Query(description='検索モード。strict は同一シリーズ、relaxed は関連番組まで広げる。')] = 'strict',
    include_other_channels: Annotated[bool, Query(description='他チャンネルの録画番組も検索対象に含めるかどうか。')] = False,
    order: Annotated[Literal['desc', 'asc'], Query(description='ソート順序 (desc or asc) 。')] = 'desc',
    page: Annotated[int, Query(description='ページ番号。')] = 1,
):
    """
    指定された録画番組に関連する録画番組を一度に 30 件ずつ取得する。<br>
    Series パネル向けに、従来フロントエンドで行っていた候補抽出を DB クエリ側で行う。<br>
    mode には "strict" か "relaxed" を指定する。<br>
    include_other_channels が false の場合は同一チャンネルに絞り込む。<br>
    order には "desc" か "asc" を指定する。
    """

    # 生 SQL クエリを構築
    ## ConvertRowToRecordedProgram() に渡すため、VideosAPI と同じ SELECT 形状を維持する。
    ## Series パネルの既存フィルター条件を機械的に移すため、候補を一度サーバー側でモデル化してから同じスコアリングを適用する。
    base_query = """
        SELECT
            rp.id AS rp_id,
            rp.recording_start_margin,
            rp.recording_end_margin,
            rp.is_partially_recorded,
            rp.channel_id,
            rp.network_id,
            rp.service_id,
            rp.event_id,
            rp.series_id,
            rp.series_broadcast_period_id,
            rp.title,
            rp.series_title,
            rp.episode_number,
            rp.bangumi_subject_id,
            rp.bangumi_episode_id,
            rp.subtitle,
            rp.description,
            rp.detail,
            rp.start_time,
            rp.end_time,
            rp.duration,
            rp.is_free,
            rp.genres,
            rp.primary_audio_type,
            rp.primary_audio_language,
            rp.secondary_audio_type,
            rp.secondary_audio_language,
            rp.created_at,
            rp.updated_at,
            rv.id AS rv_id,
            rv.status,
            rv.file_path,
            rv.file_hash,
            rv.file_size,
            rv.file_created_at,
            rv.file_modified_at,
            rv.recording_start_time,
            rv.recording_end_time,
            rv.duration AS video_duration,
            rv.container_format,
            rv.video_codec,
            rv.video_codec_profile,
            rv.video_scan_type,
            rv.video_frame_rate,
            rv.video_resolution_width,
            rv.video_resolution_height,
            rv.has_video_stream_changes,
            rv.primary_audio_codec,
            rv.primary_audio_channel,
            rv.primary_audio_sampling_rate,
            rv.secondary_audio_codec,
            rv.secondary_audio_channel,
            rv.secondary_audio_sampling_rate,
            rv.cm_sections,
            rv.thumbnail_info,
            rv.created_at AS rv_created_at,
            rv.updated_at AS rv_updated_at,
            ch.id AS ch_id,
            ch.display_channel_id,
            ch.network_id AS ch_network_id,
            ch.service_id AS ch_service_id,
            ch.transport_stream_id,
            ch.remocon_id,
            ch.channel_number,
            ch.type,
            ch.name AS ch_name,
            ch.jikkyo_force,
            ch.is_subchannel,
            ch.is_radiochannel,
            ch.is_watchable
        FROM recorded_programs rp
        JOIN recorded_videos rv ON rp.id = rv.recorded_program_id
        LEFT JOIN channels ch ON rp.channel_id = ch.id
        ORDER BY rp.start_time {order}, rp.id {order}
    """

    query = base_query.format(
        order = 'DESC' if order == 'desc' else 'ASC',
    )

    try:
        # データベースから直接クエリを実行
        conn = connections.get('default')
        rows = await conn.execute_query(query, [])

        # 結果を Pydantic モデルに変換
        all_programs: list[schemas.RecordedProgram] = []
        for row in rows[1]:  # rows[0] はカラム情報、rows[1] が実際のデータ
            all_programs.append(await ConvertRowToRecordedProgram(row))

        current_program = next((program for program in all_programs if program.id == video_id), None)
        if current_program is None:
            logging.warning(f'[VideosRelatedAPI] Specified video_id was not found. [video_id: {video_id}]')
            raise HTTPException(
                status_code = status.HTTP_404_NOT_FOUND,
                detail = 'Specified video_id was not found',
            )

        # 永続化済みの Series は fuzzy スコアより信頼できるため、同じ作品 ID の録画だけを返す。
        if current_program.series_id is not None:
            related_programs = [
                program
                for program in all_programs
                if program.series_id == current_program.series_id
                if (
                    include_other_channels is True or
                    (
                        program.channel is not None and
                        current_program.channel is not None and
                        program.channel.id == current_program.channel.id
                    )
                )
            ]
        else:
            # 話数を確定できない番組だけは従来の関連候補検索を残すが、文字順序を保持する類似度で評価する。
            score_threshold = 70 if mode == 'strict' else 50
            related_programs = [
                program
                for program in all_programs
                if CalculateSeriesMatchScore(current_program, program) >= score_threshold
                if (
                    include_other_channels is True or
                    (
                        program.channel is not None and
                        current_program.channel is not None and
                        program.channel.id == current_program.channel.id
                    )
                )
            ]

        total = len(related_programs)
        offset = (page - 1) * PAGE_SIZE
        recorded_programs = related_programs[offset:offset + PAGE_SIZE]

        return schemas.RecordedPrograms(
            total = total,
            recorded_programs = recorded_programs,
        )

    except HTTPException:
        raise
    except Exception as ex:
        logging.error('[VideosRelatedAPI] Failed to execute raw SQL query:', exc_info=ex)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail='Failed to execute raw SQL query',
        )


@router.get(
    '/series/{series_id}',
    summary = 'シリーズ別録画番組 API',
    response_description = '指定されたシリーズに属する録画番組の情報のリスト。',
    response_model = schemas.RecordedPrograms,
)
async def VideosBySeriesAPI(
    series_id: Annotated[int, Path(description='シリーズ番組の ID 。')],
    series_broadcast_period_id: Annotated[int | None, Query(description='シリーズ放送期間の ID 。指定時は同一放送期間に絞り込む。')] = None,
    order: Annotated[Literal['desc', 'asc', 'file_path_asc', 'file_path_desc'], Query(description='ソート順序 (desc or asc or file_path_asc or file_path_desc) 。')] = 'desc',
    page: Annotated[int, Query(description='ページ番号。')] = 1,
):
    """
    指定されたシリーズ番組に属する録画番組を一度に 30 件ずつ取得する。<br>
    order には "desc" か "asc" か "file_path_asc" か "file_path_desc" を指定する。<br>
    page (ページ番号) には 1 以上の整数を指定する。<br>
    series_broadcast_period_id を指定すると、同一シリーズ内の特定の放送期間だけに絞り込む。
    """

    # シリーズ ID は RecordedProgram 側にも保持されているため、録画番組一覧としては VideosRouter 側で直接引く。
    ## /api/series/{series_id} はシリーズメタデータ全体を返す API のまま維持し、録画番組一覧のページングとは分離する。
    where_conditions = ['rp.series_id = ?']
    params: list[Any] = [series_id]
    if series_broadcast_period_id is not None:
        where_conditions.append('rp.series_broadcast_period_id = ?')
        params.append(series_broadcast_period_id)
    where_clause = ' AND '.join(where_conditions)

    # 録画ファイル名順では対象シリーズの ID を自然順に並べ、表示ページ分だけ一覧 API から取得する
    if order == 'file_path_asc' or order == 'file_path_desc':
        sorted_ids = await GetRecordedProgramIDsSortedByFilePath(f'AND {where_clause}', params, order)
        result = await VideosAPI(
            order = 'ids',
            page = 1,
            ids = sorted_ids[(page - 1) * PAGE_SIZE:page * PAGE_SIZE],
        )
        result.total = len(sorted_ids)
        return result

    # 生 SQL クエリを構築
    ## ConvertRowToRecordedProgram() に渡すため、VideosAPI と同じ SELECT 形状を維持する。
    base_query = """
        SELECT
            rp.id AS rp_id,
            rp.recording_start_margin,
            rp.recording_end_margin,
            rp.is_partially_recorded,
            rp.channel_id,
            rp.network_id,
            rp.service_id,
            rp.event_id,
            rp.series_id,
            rp.series_broadcast_period_id,
            rp.title,
            rp.series_title,
            rp.episode_number,
            rp.bangumi_subject_id,
            rp.bangumi_episode_id,
            rp.subtitle,
            rp.description,
            rp.detail,
            rp.start_time,
            rp.end_time,
            rp.duration,
            rp.is_free,
            rp.genres,
            rp.primary_audio_type,
            rp.primary_audio_language,
            rp.secondary_audio_type,
            rp.secondary_audio_language,
            rp.created_at,
            rp.updated_at,
            rv.id AS rv_id,
            rv.status,
            rv.file_path,
            rv.file_hash,
            rv.file_size,
            rv.file_created_at,
            rv.file_modified_at,
            rv.recording_start_time,
            rv.recording_end_time,
            rv.duration AS video_duration,
            rv.container_format,
            rv.video_codec,
            rv.video_codec_profile,
            rv.video_scan_type,
            rv.video_frame_rate,
            rv.video_resolution_width,
            rv.video_resolution_height,
            rv.has_video_stream_changes,
            rv.primary_audio_codec,
            rv.primary_audio_channel,
            rv.primary_audio_sampling_rate,
            rv.secondary_audio_codec,
            rv.secondary_audio_channel,
            rv.secondary_audio_sampling_rate,
            rv.cm_sections,
            rv.thumbnail_info,
            rv.created_at AS rv_created_at,
            rv.updated_at AS rv_updated_at,
            ch.id AS ch_id,
            ch.display_channel_id,
            ch.network_id AS ch_network_id,
            ch.service_id AS ch_service_id,
            ch.transport_stream_id,
            ch.remocon_id,
            ch.channel_number,
            ch.type,
            ch.name AS ch_name,
            ch.jikkyo_force,
            ch.is_subchannel,
            ch.is_radiochannel,
            ch.is_watchable
        FROM recorded_programs rp
        JOIN recorded_videos rv ON rp.id = rv.recorded_program_id
        LEFT JOIN channels ch ON rp.channel_id = ch.id
        WHERE {where_clause}
        ORDER BY rp.start_time {order}, rp.id {order}
        LIMIT ? OFFSET ?
    """

    query = base_query.format(
        where_clause = where_clause,
        order = 'DESC' if order == 'desc' else 'ASC',
    )
    query_params = [
        *params,
        str(PAGE_SIZE),
        str((page - 1) * PAGE_SIZE),
    ]

    total_query = f"""
        SELECT COUNT(*) as count
        FROM recorded_programs rp
        WHERE {where_clause}
    """

    try:
        # データベースから直接クエリを実行
        conn = connections.get('default')
        rows = await conn.execute_query(query, query_params)
        total_result = await conn.execute_query(total_query, params)
        total = total_result[1][0]['count']

        # 結果を Pydantic モデルに変換
        recorded_programs: list[schemas.RecordedProgram] = []
        for row in rows[1]:  # rows[0] はカラム情報、rows[1] が実際のデータ
            recorded_programs.append(await ConvertRowToRecordedProgram(row))

        return schemas.RecordedPrograms(
            total = total,
            recorded_programs = recorded_programs,
        )

    except Exception as ex:
        logging.error('[VideosBySeriesAPI] Failed to execute raw SQL query:', exc_info=ex)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail='Failed to execute raw SQL query',
        )


@router.get(
    '/{video_id}',
    summary = '録画番組 API',
    response_description = '録画番組の情報。',
    response_model = schemas.RecordedProgram,
)
async def VideoAPI(
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
):
    """
    指定された録画番組を取得する。
    """

    # 外部トランスコードでファイルが置き換わっていた場合は、プレイヤーへ古いコーデック情報を返す前に同期的に再解析する。
    ## ここを詳細 API に限定し、ダウンロード・サムネイル・削除など同じ依存関係を使う別 API では重い解析を発生させない。
    try:
        is_refreshed = await RecordedScanTask().refreshRecordedFileMetadataIfNeeded(recorded_program.recorded_video)
    except RecordedFileMetadataNotStableError as ex:
        logging.warning(f'[VideosRouter][VideoAPI] Recorded file is still being updated. [video_id: {recorded_program.id}]')
        raise HTTPException(
            status_code = status.HTTP_503_SERVICE_UNAVAILABLE,
            detail = 'Recorded video file is still being updated. Please retry shortly.',
            headers = {'Retry-After': str(RecordedScanTask.RECORDING_COMPLETE_SECONDS)},
        ) from ex
    except RecordedFileMetadataRefreshError as ex:
        logging.error(
            f'[VideosRouter][VideoAPI] Failed to refresh recorded file metadata. [video_id: {recorded_program.id}]',
            exc_info = ex,
        )
        raise HTTPException(
            status_code = status.HTTP_503_SERVICE_UNAVAILABLE,
            detail = 'Failed to refresh recorded video metadata. Please retry shortly.',
            headers = {'Retry-After': '5'},
        ) from ex

    # 解析前の ORM インスタンスには古い値が残るため、DB 保存後は関連レコードを含めて取り直す。
    if is_refreshed is True:
        recorded_program = await GetRecordedProgram(recorded_program.id)

    # 録画中は DB の初回解析値ではなく、ファイル内で観測できた最新のメディア時間をレスポンスへ反映する。
    await ApplyRecordingPlaybackSnapshot(recorded_program)

    result = schemas.RecordedProgram.model_validate(recorded_program)
    if result.network_id is not None and result.service_id is not None and result.event_id is not None:
        image_path = GetRecordedGGuideImagePath(result.network_id, result.service_id, result.event_id, result.start_time)
        result.gguide_image_available = await image_path.is_file()
    else:
        result.gguide_image_available = False
    return result


@router.get(
    '/{video_id}/gguide-image',
    summary = '録画番組の Gガイド画像 API',
    response_class = Response,
)
async def RecordedGGuideImageAPI(
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
) -> Response:
    """録画番組に対応する保存済み画像を返す。

    Args:
        recorded_program: 録画番組。

    Returns:
        Response: 保存済みの PNG または JPEG 画像。
    """
    if recorded_program.network_id is None or recorded_program.service_id is None or recorded_program.event_id is None:
        raise HTTPException(404, 'GGuide image not found')
    image_path = GetRecordedGGuideImagePath(
        recorded_program.network_id, recorded_program.service_id, recorded_program.event_id, recorded_program.start_time,
    )
    try:
        content = await image_path.read_bytes()
    except FileNotFoundError as error:
        raise HTTPException(404, 'GGuide image not found') from error
    media_type = 'image/jpeg' if content.startswith(b'\xff\xd8\xff') else 'image/png'
    return Response(content, media_type=media_type, headers={'X-Content-Type-Options': 'nosniff'})


@router.get(
    '/{video_id}/download',
    summary = '録画ファイルダウンロード API',
    response_description = '指定された録画番組に対応する録画ファイル。',
    response_class = DisconnectAwareFileResponse,
    responses = {
        200: {'content': {'video/mp2t': {}, 'video/mp4': {}, 'application/octet-stream': {}}},
        404: {'description': 'The recorded file was not found'},
        422: {'description': 'Specified video_id was not found / The recorded video is recording'},
    },
)
async def VideoDownloadAPI(
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
):
    """
    指定された録画番組に対応する録画ファイルをダウンロードする。<br>
    この API は、mpeg2toh264 を使い、ブラウザ側で MPEG-2 映像を H.264 にリアルタイム変換して再生する際にも利用される。
    """

    # 録画中にダウンロードすると途中まで録画されたファイルがダウンロードされるなど予期せぬ事態が発生する可能性があるため、
    # 明示的に録画完了状態のファイルのみを対象とする
    if recorded_program.recorded_video.status == 'Recording':
        logging.error(
            f'[VideosRouter][VideoDownloadAPI] Recorded video is recording. '
            f'[video_id: {recorded_program.id}]'
        )
        raise HTTPException(
            status_code = status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail = 'The recorded video is recording',
        )

    # ファイルパスとファイル名を取得
    file_path = anyio.Path(recorded_program.recorded_video.file_path)
    filename = file_path.name

    # 万が一ファイルが存在しない場合は明示的に 404 エラーを返す
    if await file_path.is_file() is False:
        logging.error(
            f'[VideosRouter][VideoDownloadAPI] Recorded file was not found. '
            f'[video_id: {recorded_program.id}]'
        )
        raise HTTPException(
            status_code = status.HTTP_404_NOT_FOUND,
            detail = 'The recorded file was not found',
        )

    # 動画コンテナに合わせて MIME タイプを設定
    match recorded_program.recorded_video.container_format:
        case 'MPEG-TS':
            media_type = 'video/mp2t'
        case 'MPEG-4':
            media_type = 'video/mp4'
        case _:
            media_type = 'application/octet-stream'

    # 録画ファイルをダウンロードさせる
    return DisconnectAwareFileResponse(
        path = file_path,
        filename = filename,
        media_type = media_type,
    )


@router.get(
    '/{video_id}/subtitles/webvtt',
    summary = '録画番組 WebVTT 外部字幕 API',
    response_description = '同名の WebVTT 外部字幕ファイル。',
    response_class = Response,
    responses = {
        404: {'description': 'The WebVTT sidecar was not found or embedded subtitles take priority'},
        422: {'description': 'Specified video_id was not found'},
        503: {'description': 'Failed to inspect embedded subtitles'},
    },
)
@router.head(
    '/{video_id}/subtitles/webvtt',
    include_in_schema = False,
)
async def VideoWebVTTSidecarAPI(
    request: Request,
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
):
    """
    指定された録画番組と同名の WebVTT 外部字幕を返す。<br>
    録画内の埋め込み字幕が存在する場合はそちらを優先し、外部字幕を重ねて返さない。
    """

    recorded_file_path = pathlib.Path(recorded_program.recorded_video.file_path)

    # sidecar がない録画では FFprobe を起動せず、従来の再生・メタデータ経路を増やさない。
    # HEAD は存在確認だけに使うため、本文の読み込みも行わない。
    if request.method == 'HEAD':
        sidecar_data = await asyncio.to_thread(RecordedWebVTTSidecar.readHeader, recorded_file_path)
    else:
        sidecar_data = await asyncio.to_thread(RecordedWebVTTSidecar.read, recorded_file_path)
    if sidecar_data is None:
        raise HTTPException(
            status_code = status.HTTP_404_NOT_FOUND,
            detail = 'The WebVTT sidecar was not found',
        )

    # 埋め込み字幕の検査結果は録画ファイルのサイズ・更新時刻でキャッシュされる。
    # 結果を確定できない状態で sidecar を返すと二重字幕になり得るため、クライアントには再試行を促す。
    has_embedded_subtitle = await asyncio.to_thread(RecordedWebVTTSidecar.hasEmbeddedSubtitle, recorded_file_path)
    if has_embedded_subtitle is None:
        raise HTTPException(
            status_code = status.HTTP_503_SERVICE_UNAVAILABLE,
            detail = 'Failed to inspect embedded subtitles. Please retry shortly.',
            headers = {'Retry-After': '5'},
        )
    if has_embedded_subtitle is True:
        raise HTTPException(
            status_code = status.HTTP_404_NOT_FOUND,
            detail = 'Embedded subtitles take priority',
        )

    return Response(
        content = b'' if request.method == 'HEAD' else sidecar_data,
        media_type = 'text/vtt',
        headers = {
            # 外部ファイルを差し替えた場合は、次の視聴開始で新しい字幕を確実に取得する。
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff',
        },
    )


@router.get(
    '/{video_id}/jikkyo',
    summary = '録画番組過去ログコメント API',
    response_description = '録画番組の放送中に投稿されたニコニコ実況の過去ログコメント。',
    response_model = schemas.JikkyoComments,
)
async def VideoJikkyoCommentsAPI(
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
):
    """
    指定された録画番組の放送中に投稿されたニコニコ実況の過去ログコメントを取得する。<br>
    ニコニコ実況 過去ログ API をラップし、DPlayer が受け付けるコメント形式に変換して返す。
    """

    # チャンネル情報と録画開始時刻/録画終了時刻の情報がある場合のみ
    if ((recorded_program.channel is not None) and
        (recorded_program.recorded_video.recording_start_time is not None) and
        (recorded_program.recorded_video.recording_end_time is not None)):

        # 録画中は recording_end_time が直近のメタデータ解析時点で止まっているため、
        # その値を使うと追いかけ再生の過去ログが録画冒頭の短い範囲で途切れてしまう。
        # コメント時刻の基準はプレイヤーの 0 秒と一致する recording_start_time のままにし、
        # クエリ終点だけを現在時刻（番組終了後は番組終了時刻）まで延ばす。
        jikkyo_end_time = recorded_program.recorded_video.recording_end_time
        if recorded_program.recorded_video.status == 'Recording':
            jikkyo_end_time = min(datetime.now(tz=JST), recorded_program.end_time)

        # ニコニコ実況 過去ログ API から一致する過去ログコメントを取得して返す
        jikkyo_client = JikkyoClient(
            recorded_program.channel.network_id,
            recorded_program.channel.service_id,
            program_title = recorded_program.title,
        )
        jikkyo_comments = await jikkyo_client.fetchJikkyoComments(
            recorded_program.recorded_video.recording_start_time,
            jikkyo_end_time,
        )

        if recorded_program.recorded_video.container_format != 'MPEG-TS' and jikkyo_comments.comments:
            # PSI/SI の書庫があればそこから動画のカット編集情報を抽出して過去ログコメントのタイミングを調節する
            # TODO: コメントリストの時刻などは調節前のほうが望ましいので schemas.JikkyoComment に項目を追加すべき
            def ExtractTOTTimeList() -> list[tuple[float, float, datetime, datetime]]:
                tot_time_list: list[tuple[float, float, datetime, datetime]] = []
                psc_path = pathlib.Path(recorded_program.recorded_video.file_path).with_suffix('.psc')
                try:
                    with open(psc_path, 'rb') as f:
                        def callback(time_sec: float, pid: int, section: bytes) -> bool:
                            tot = TimeOffsetSection(section)
                            tot_jst_time = tot.JST_time
                            if tot_jst_time is None:
                                return False
                            back = tot_time_list[-1] if len(tot_time_list) > 0 else None
                            if ((back is not None and (time_sec < back[1] or tot_jst_time < back[3])) or
                                (back is None and time_sec > 60)):
                                # 時刻の巻き戻り、または間隔が空きすぎている
                                return False
                            if (back is None or
                                abs((time_sec - back[0]) - (tot_jst_time - back[2]).total_seconds()) > 5):
                                # PCR と TOT の増分量に差があるので分割する
                                tot_time_list.append((time_sec, time_sec, tot_jst_time, tot_jst_time))
                            else:
                                tot_time_list[-1] = (back[0], time_sec, back[2], tot_jst_time)
                            return True
                        # TOT を取り出す
                        if not TSInfoAnalyzer.readPSIData(f, [0x14], callback):
                            logging.warning(f'{psc_path}: File contents may be invalid.')
                            tot_time_list.clear()
                except Exception:
                    tot_time_list.clear()
                return tot_time_list

            tot_time_list = await asyncio.to_thread(ExtractTOTTimeList)

            if len(tot_time_list) >= 2:
                # TOT 時刻を開始時刻からの相対秒数に変換する
                offset_list: list[tuple[float, float]] = []
                first_sec = tot_time_list[0][0]
                first_tot_time = tot_time_list[0][2]
                for tot_time in tot_time_list:
                    offset_list.append(((tot_time[2] - first_tot_time).total_seconds() + first_sec, \
                                        (tot_time[3] - first_tot_time).total_seconds() + first_sec))

                # 分割部分の時刻をずらして結合する
                cut_list: list[tuple[float, float, float]] = []
                shift_sec = tot_time_list[0][0]
                for i in range(len(tot_time_list) - 1):
                    next_shift_sec = (tot_time_list[i + 1][0] - tot_time_list[i][1]) / 2
                    cut_list.append((tot_time_list[i][0] - shift_sec, offset_list[i][0] - shift_sec, offset_list[i][1] + next_shift_sec))
                    shift_sec = next_shift_sec
                cut_list.append((tot_time_list[-1][0] - shift_sec, offset_list[-1][0] - shift_sec, offset_list[-1][1] + 60))

                comment_index = 0
                comments = jikkyo_comments.comments
                for cut in cut_list:
                    while comment_index < len(comments) and comments[comment_index].time < cut[1]:
                        # 範囲外なので消す
                        comments.pop(comment_index)
                    while comment_index < len(comments) and comments[comment_index].time < cut[2]:
                        # タイミングをずらす
                        comments[comment_index].time -= cut[1] - cut[0]
                        comment_index += 1

        return jikkyo_comments

    # それ以外の場合はエラーを返す
    return schemas.JikkyoComments(
        is_success = False,
        comments = [],
        detail = 'チャンネル情報または録画開始時刻/録画終了時刻の情報がない録画番組です。',
    )


@router.get(
    '/{video_id}/available-channels',
    summary = '録画番組で利用可能なチャンネル一覧 API',
    response_model = list[dict[str, Any]],
)
async def VideoAvailableChannelsAPI(
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
) -> list[dict[str, Any]]:
    """
    指定された録画番組ファイルで利用可能な全チャンネルの一覧を取得する。<br>
    複数のチャンネルが含まれる TS ファイルの場合、選択可能なチャンネル情報を返す。
    """

    try:
        # MPEG-TS ファイルではない場合、空のリストを返す
        if recorded_program.recorded_video.container_format != 'MPEG-TS':
            return []

        # TSInfoAnalyzer を使って利用可能なチャンネル情報を取得
        recorded_video = schemas.RecordedVideo.model_validate(recorded_program.recorded_video, from_attributes=True)
        analyzer = TSInfoAnalyzer(recorded_video)
        available_channels: list[dict[str, Any]] = analyzer.collectAllChannels()

        # チャンネル情報を整形して返す
        result: list[dict[str, Any]] = []
        for channel in available_channels:
            result.append({
                'service_id': channel['service_id'],
                'channel_name': channel['channel_name'],
                'network_id': channel['network_id'],
                'channel_type': channel['channel_type'],
                'remocon_id': channel['remocon_id'],
                'is_subchannel': TSInformation.calculateIsSubchannel(channel['channel_type'], channel['service_id'])
            })

        return result

    except Exception as ex:
        logging.error(f'[VideoAvailableChannelsAPI] Failed to get available channels for video_id {recorded_program.id}:', exc_info=ex)
        raise HTTPException(
            status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail = f'Failed to get available channels: {ex!s}',
        )


@router.post(
    '/{video_id}/reanalyze',
    summary = '録画番組メタデータ再解析 API',
    status_code = status.HTTP_204_NO_CONTENT,
)
async def VideoReanalyzeAPI(
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
    selected_service_id: int | None = None,
    files_only: bool = False,
):
    """
    指定された録画番組のメタデータ（動画情報・番組情報・サムネイル画像・キーフレーム情報・CM 区間情報など）をすべて再解析・再生成する。

    Args:
        files_only (bool): True の場合、ファイル情報のみを再解析し、CM 区間検出・サムネイル生成・キーフレーム解析をスキップする（デフォルト: False）
    """

    try:
        file_path = anyio.Path(recorded_program.recorded_video.file_path)
        # メタデータ再解析を実行
        ## 重いサムネイル生成と CM 解析は RecordedScanTask の管理下で継続させ、
        ## メタデータの DB 更新が終わった時点で API レスポンスを返す。
        await RecordedScanTask().processRecordedFile(
            file_path = file_path,
            # 既に DB に登録されている録画ファイルのメタデータを強制的に再解析する
            force_update = True,
            # 指定されたサービスID (複数チャンネル選択用)
            selected_service_id = selected_service_id,
            # CM 解析とサムネイル生成は数十秒以上掛かるため、HTTP リクエストを待たせない
            wait_background_analysis = False,
            # ファイル情報のみを再解析するかどうか
            files_only = files_only,
        )

    except Exception as ex:
        logging.error(f'[VideoReanalyzeAPI] Failed to reanalyze the video_id {recorded_program.id}:', exc_info=ex)
        raise HTTPException(
            status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail = f'Failed to reanalyze the video: {ex!s}',
        )


@router.get(
    '/{video_id}/thumbnail',
    summary = '録画番組サムネイル画像取得 API',
    response_description = '録画番組のサムネイル画像 (WebP) 。',
    response_class = FileResponse,
    responses = {
        200: {'content': {'image/webp': {}}},
        304: {'description': 'Not Modified'},
        422: {'description': 'Specified video_id was not found'},
    },
)
async def VideoThumbnailAPI(
    request: Request,
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
):
    """
    指定された録画番組のサムネイル画像を取得する。<br>
    サムネイル画像が生成されていない場合はデフォルトのサムネイル画像を返す。
    """

    return await GetThumbnailResponse(request, recorded_program)


@router.put(
    '/{video_id}/thumbnail',
    summary = '録画番組サムネイル画像更新 API',
    response_description = '代表サムネイルを差し替えたあとのサムネイル情報。',
    response_model = schemas.ThumbnailInfo,
)
async def VideoThumbnailUpdateAPI(
    body: schemas.VideoThumbnailUpdateRequest,
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
):
    """
    指定された録画番組の代表サムネイル画像を、同じ放送回で撮ったキャプチャに差し替える。<br>
    差し替えると representative.revision が1増えるので、サムネイル画像の URL の revision に指定すると新しい画像を取得できる。<br>
    サムネイルを再生成すると、自動で選ばれた画像に戻る。
    """

    # サムネイルを一度も生成していない録画には、差し替える代表サムネイルの情報がない
    thumbnail_info = recorded_program.recorded_video.thumbnail_info
    if thumbnail_info is None:
        raise HTTPException(
            status_code = status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail = 'The thumbnails of the recorded program have not been generated yet',
        )

    # キャプチャの番組キーは、キャプチャ一覧の recorded_program_ids と同じ4項目で照合する
    capture = await Capture.get_or_none(id=body.capture_id)
    if capture is None:
        raise HTTPException(
            status_code = status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail = 'Specified capture_id was not found',
        )
    is_same_program = await CaptureProgram.filter(
        id=capture.capture_program_id,
        network_id=recorded_program.network_id,
        service_id=recorded_program.service_id,
        event_id=recorded_program.event_id,
        start_time=recorded_program.start_time,
    ).exists()
    if is_same_program is False:
        raise HTTPException(
            status_code = status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail = 'The capture does not belong to the recorded program',
        )

    # 同じキャプチャの保存先が複数ある場合、実際に読める場所を使用する
    image_data: bytes | None = None
    for capture_file in await CaptureFile.filter(capture_id=capture.id, status='Available').order_by('id'):
        try:
            data = await anyio.Path(capture_file.file_path).read_bytes()
        except OSError:
            # DB 上は利用できる場所でも読めないことがあるので、ほかの場所を試す
            continue
        # 登録したあとに別の画像へ置き換えられ、まだスキャンされていない場所もあるので、中身のハッシュが一致した画像だけを使う
        digest = await asyncio.to_thread(lambda: hashlib.sha256(data).digest())
        if digest == bytes(capture.file_hash):
            image_data = data
            break
    if image_data is None:
        raise HTTPException(
            status_code = status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail = 'The capture file was not found or is not readable',
        )

    # デコードは同期処理なので、イベントループの外で実行する
    try:
        image = await asyncio.to_thread(cv2.imdecode, np.frombuffer(image_data, dtype=np.uint8), cv2.IMREAD_COLOR)
    except cv2.error:
        image = None
    if image is None:
        raise HTTPException(
            status_code = status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail = 'The capture file is not a valid image',
        )
    # IMREAD_COLOR の返す画像は、入力形式にかかわらず8ビット BGR の3チャンネルになる
    image = cast(NDArray[np.uint8], image)

    # 自動生成と同じ寸法・画質の WebP で、代表サムネイルのファイルを上書きする
    ## 縮小と圧縮は同期処理なので、イベントループの外で実行する
    output_path = THUMBNAILS_DIR / f'{recorded_program.recorded_video.file_hash}.webp'

    def SaveThumbnail() -> bool:
        resized_image = cv2.resize(image, ThumbnailGenerator.SCORING_SCALE, interpolation=cv2.INTER_AREA)
        return cv2.imwrite(str(output_path), resized_image, [
            cv2.IMWRITE_WEBP_QUALITY, ThumbnailGenerator.WEBP_QUALITY_REPRESENTATIVE,
        ])

    if await asyncio.to_thread(SaveThumbnail) is False:
        logging.error(f'[VideoThumbnailUpdateAPI] Failed to write the thumbnail for video_id {recorded_program.id}.')
        raise HTTPException(
            status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail = 'Failed to save the thumbnail',
        )

    # 代表サムネイルを差し替えたので revision を進める
    ## 差し替えやサムネイルの自動生成が重なっても同じ番号を2回使わないよう、読み込んだ値でなく DB の上の今の値に1を足す
    ## サムネイルのファイルは中身のハッシュで共有されるので、別のフォルダにある同じ録画の revision も一緒に進める
    recorded_video = recorded_program.recorded_video
    await connections.get('default').execute_query("""
        UPDATE recorded_videos
        SET thumbnail_info = json_set(
            thumbnail_info,
            '$.representative.revision',
            json_extract(thumbnail_info, '$.representative.revision') + 1
        )
        WHERE file_hash = ? AND thumbnail_info IS NOT NULL
    """, [recorded_video.file_hash])
    await recorded_video.refresh_from_db(fields=['thumbnail_info'])
    return recorded_video.thumbnail_info


@router.get(
    '/{video_id}/thumbnail/tiled',
    summary = '録画番組シークバー用サムネイルタイル画像取得 API',
    response_description = '録画番組のシークバー用サムネイルタイル画像 (WebP) 。',
    response_class = FileResponse,
    responses = {
        200: {'content': {'image/webp': {}}},
        304: {'description': 'Not Modified'},
        422: {'description': 'Specified video_id was not found'},
    },
)
async def VideoThumbnailTileAPI(
    request: Request,
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
):
    """
    指定された録画番組のシークバー用サムネイルタイル画像を取得する。<br>
    サムネイル画像が生成されていない場合はデフォルトのサムネイル画像を返す。
    """

    return await GetThumbnailResponse(request, recorded_program, return_tiled=True)


@router.post(
    '/{video_id}/thumbnail/regenerate',
    summary = '録画番組サムネイル画像再生成 API',
    status_code = status.HTTP_204_NO_CONTENT,
)
async def VideoThumbnailRegenerateAPI(
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
):
    """
    指定された録画番組のサムネイル画像（代表サムネイル画像・シークバー用サムネイルタイル画像）を再生成する。<br>
    サムネイル画像の再生成には数分程度かかる場合がある。
    """

    try:
        # RecordedProgram モデルを schemas.RecordedProgram に変換
        recorded_program_schema = schemas.RecordedProgram.model_validate(recorded_program, from_attributes=True)

        # 自動解析と同じ1枠を共有し、再生成 API の連打で子プロセスを増やさない。
        ## この API は同時に何度でも呼び出せてしまうため、制限がないと呼ばれた数だけサムネイル生成プロセスが fork されてしまう
        ## RecordedScanTask の録画完了後のバックグラウンド解析と処理内容が同じなので、セマフォのキーと取得順序も揃えている
        file_path = anyio.Path(recorded_program.recorded_video.file_path)
        async with ProcessLimiter.getSemaphore('RecordedScanTask', max_concurrency=1):
            # DriveIOLimiter で同一 HDD に対してのバックグラウンドタスクの同時実行数を原則1セッションに制限
            async with await DriveIOLimiter.getSemaphore(file_path):
                # サムネイル画像の再生成を実行
                generator = ThumbnailGenerator.fromRecordedProgram(recorded_program_schema)
                await generator.generateAndSave()

    except Exception as ex:
        logging.error(f'[VideoThumbnailRegenerateAPI] Failed to regenerate thumbnails for video_id {recorded_program.id}:', exc_info=ex)
        raise HTTPException(
            status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail = f'Failed to regenerate thumbnails: {ex!s}',
        )


@router.delete(
    '/{video_id}',
    summary = '録画ファイル削除 API',
    status_code = status.HTTP_204_NO_CONTENT,
)
async def VideoDeleteAPI(
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
    current_user: Annotated[User, Depends(GetCurrentAdminUser)],
):
    """
    指定された録画番組のファイルとメタデータを削除する。不可逆な処理であるため、慎重に実行すること。
    - データベースから録画番組情報・録画ファイル情報を削除
    - 録画ファイルに紐づくサムネイルファイルを削除
    - 録画ファイルに関連する補助ファイル (.ts.program.txt, .ts.err) を削除
    - 録画ファイル本体を削除

    JWT エンコードされたアクセストークンがリクエストの Authorization: Bearer に設定されていて、かつ管理者アカウントでないとアクセスできない。
    """

    # 録画ファイルの情報を取得
    file_path = anyio.Path(recorded_program.recorded_video.file_path)
    file_hash = recorded_program.recorded_video.file_hash
    file_name = file_path.name
    file_dir = file_path.parent

    # 万が一処理が失敗してもダメージが比較的少ない順に実行する
    try:
        # 1. データベースから録画番組情報・録画ファイル情報を削除
        # RecordedVideo も CASCADE 制約で削除される
        try:
            # 同じ file_hash を持つ他のレコードが存在するかチェック
            duplicate_records = await RecordedProgram.filter(
                recorded_video__file_hash=file_hash,
            ).exclude(id=recorded_program.id).count()
            has_duplicates = duplicate_records > 0

            # データベースから録画番組情報を削除
            await recorded_program.delete()
        except Exception as ex:
            logging.error('[VideoDeleteAPI] Failed to delete recorded program from database:', exc_info=ex)
            raise HTTPException(
                status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail = f'Failed to delete recorded program from database: {ex!s}',
            )

        # 2. サムネイルファイルの削除
        # 同じ file_hash を持つ他のレコードが存在する場合はスキップ
        thumbnails_dir = anyio.Path(str(THUMBNAILS_DIR))
        if await thumbnails_dir.is_dir() and not has_duplicates:
            # 通常サムネイル (.webp、旧仕様の .jpg)
            for ext in ['.webp', '.jpg']:
                thumbnail_path = thumbnails_dir / f'{file_hash}{ext}'
                if await thumbnail_path.is_file():
                    try:
                        await thumbnail_path.unlink()
                    except Exception as ex:
                        logging.error(f'[VideoDeleteAPI] Failed to delete thumbnail file: {thumbnail_path}', exc_info=ex)
                        raise HTTPException(
                            status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
                            detail = f'Failed to delete thumbnail file: {ex!s}',
                        )
                elif ext == '.webp':  # JPEG はよほど長尺でない限り発生しないので WebP のみチェック
                    logging.warning(f'[VideoDeleteAPI] Thumbnail file does not exist: {thumbnail_path}')

            # タイルサムネイル (.webp、旧仕様の .jpg)
            for ext in ['.webp', '.jpg']:
                tile_thumbnail_path = thumbnails_dir / f'{file_hash}_tile{ext}'
                if await tile_thumbnail_path.is_file():
                    try:
                        await tile_thumbnail_path.unlink()
                    except Exception as ex:
                        logging.error(f'[VideoDeleteAPI] Failed to delete tile thumbnail file: {tile_thumbnail_path}', exc_info=ex)
                        raise HTTPException(
                            status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
                            detail = f'Failed to delete tile thumbnail file: {ex!s}',
                        )
                elif ext == '.webp':  # JPEG はよほど長尺でない限り発生しないので WebP のみチェック
                    logging.warning(f'[VideoDeleteAPI] Tile thumbnail file does not exist: {tile_thumbnail_path}')
        elif has_duplicates:
            logging.info(f'[VideoDeleteAPI] Skip deleting thumbnail files because other records with the same file_hash exist: {file_hash}')

        # 3. 関連する補助ファイルの削除 (.ts.program.txt, .ts.err)
        ## .ts.program.txt ファイル (録画ファイルが hoge.ts の場合は hoge.ts.program.txt)
        ts_program_txt_path = anyio.Path(f'{file_dir}/{file_name}.program.txt')
        if await ts_program_txt_path.is_file():
            try:
                await ts_program_txt_path.unlink()
            except Exception as ex:
                logging.error(f'[VideoDeleteAPI] Failed to delete .ts.program.txt file: {ts_program_txt_path}', exc_info=ex)
                raise HTTPException(
                    status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail = f'Failed to delete .ts.program.txt file: {ex!s}',
                )
        ## .ts.err ファイル (録画ファイルが hoge.ts の場合は hoge.ts.err)
        ts_err_path = anyio.Path(f'{file_dir}/{file_name}.err')
        if await ts_err_path.is_file():
            try:
                await ts_err_path.unlink()
            except Exception as ex:
                logging.error(f'[VideoDeleteAPI] Failed to delete .ts.err file: {ts_err_path}', exc_info=ex)
                raise HTTPException(
                    status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail = f'Failed to delete .ts.err file: {ex!s}',
                )

        # 4. 録画ファイル本体の削除
        if await file_path.is_file():
            try:
                await file_path.unlink()
                logging.info(f'[VideoDeleteAPI] Successfully deleted recorded video file: {file_path}')
            except Exception as ex:
                # 録画ファイル本体の削除に失敗した場合はクリティカルなエラー
                logging.error(f'[VideoDeleteAPI] Failed to delete recorded video file: {file_path}', exc_info=ex)
                raise HTTPException(
                    status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail = f'Failed to delete recorded video file: {ex!s}',
                )
        else:
            logging.warning(f'[VideoDeleteAPI] Recorded video file does not exist: {file_path}')

    except Exception as ex:
        logging.error('[VideoDeleteAPI] Failed to delete recorded program:', exc_info=ex)
        raise HTTPException(
            status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail = f'Failed to delete recorded program: {ex!s}',
        )


# 録画ファイルのシーク位置解決用キャッシュ (ファイルパス → (ストリーム情報, 先頭キーフレーム DTS))
## PAT/PMT と先頭キーフレームの探索結果は同じファイルなら変わらないため、プロセス内で使い回す
_seek_position_cache: dict[str, tuple[object, int]] = {}
SEEK_POSITION_CACHE_MAX_ENTRIES = 64
# 指定時刻から遡って採用するキーフレームの最大古さ (90kHz 単位, 30秒)
SEEK_POSITION_MAX_KEYFRAME_AGE_TICKS = 30 * 90000


@router.get(
    '/{video_id}/seek-position',
    summary = '録画ファイル シーク位置解決 API',
    response_description = '指定時刻の直前にあるキーフレームのファイル位置と時刻。',
    response_model = schemas.VideoSeekPosition,
)
async def VideoSeekPositionAPI(
    recorded_program: Annotated[RecordedProgram, Depends(GetRecordedProgram)],
    time: Annotated[float, Query(description='録画先頭からの相対時刻 (秒) 。', ge=0.0)],
):
    """
    MPEG-TS の録画ファイルについて、指定した相対時刻の直前にあるキーフレームのファイル位置 (バイト) と
    その実際の時刻 (秒) を返す。<br>
    録画ファイルを直接 (HTTP Range で) 再生するクライアントが、ファイルサイズ比例の推定ではなく
    正確な位置へシークするために利用する。位置解決には TSKeyFrameSeeker (PCR 二分探索) を使う。
    """

    import pathlib

    from app.utils.TSKeyFrameSeeker import TSKeyFrameNotFoundError, TSKeyFrameSeeker

    recorded_video = recorded_program.recorded_video
    if recorded_video.container_format != 'MPEG-TS':
        raise HTTPException(
            status_code = status.HTTP_400_BAD_REQUEST,
            detail = 'Seek position resolution is only available for MPEG-TS recordings',
        )
    file_path = pathlib.Path(recorded_video.file_path)
    if not file_path.is_file():
        raise HTTPException(
            status_code = status.HTTP_404_NOT_FOUND,
            detail = 'Recorded file does not exist',
        )

    # 録画済みファイルでは、録画時間を超える時刻を指定されても末尾付近のキーフレームを返す
    ## (超過した時刻をそのまま探索すると PCR の折り返し判定を誤り、無関係な位置を返すことがある)
    if recorded_video.status == 'Recorded' and recorded_video.duration > 0:
        time = min(time, max(0.0, recorded_video.duration - 1.0))

    try:
        cache_key = str(file_path)
        cached = _seek_position_cache.get(cache_key)
        if cached is None:
            stream_info = await asyncio.to_thread(TSKeyFrameSeeker.findStreamInfo, file_path)
            base_dts = await asyncio.to_thread(TSKeyFrameSeeker.findBaseDTS, file_path, stream_info)
            if len(_seek_position_cache) >= SEEK_POSITION_CACHE_MAX_ENTRIES:
                _seek_position_cache.clear()
            cached = (stream_info, base_dts)
            _seek_position_cache[cache_key] = cached
        stream_info, base_dts = cached
        key_frame = await asyncio.to_thread(
            TSKeyFrameSeeker.seek,
            file_path,
            stream_info,  # type: ignore[arg-type]
            time,
            base_dts,
            SEEK_POSITION_MAX_KEYFRAME_AGE_TICKS,
        )
    except TSKeyFrameNotFoundError:
        logging.warning(f'[VideosRouter][VideoSeekPositionAPI] Keyframe was not found near the specified time. [video_id: {recorded_program.id}, time: {time}]')
        raise HTTPException(
            status_code = status.HTTP_404_NOT_FOUND,
            detail = 'Keyframe was not found near the specified time',
        )
    except Exception as ex:
        logging.error(f'[VideosRouter][VideoSeekPositionAPI] Failed to resolve seek position. [video_id: {recorded_program.id}, time: {time}]', exc_info=ex)
        raise HTTPException(
            status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail = 'Failed to resolve seek position',
        )

    resolved_time = max(0.0, (key_frame.source_start_dts - base_dts) / 90000)
    if resolved_time > time + 5.0:
        # 指定時刻より明らかに後ろのキーフレームが返った場合は解決失敗として扱う (クライアントは比例シークへフォールバック)
        logging.warning(f'[VideosRouter][VideoSeekPositionAPI] Resolved keyframe is later than the specified time. [video_id: {recorded_program.id}, time: {time}, resolved: {resolved_time}]')
        raise HTTPException(
            status_code = status.HTTP_404_NOT_FOUND,
            detail = 'Keyframe was not found near the specified time',
        )
    return schemas.VideoSeekPosition(
        position = key_frame.source_file_position,
        time = resolved_time,
    )
