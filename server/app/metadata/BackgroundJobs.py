from __future__ import annotations

import asyncio
import time
from typing import Literal, cast

import anyio
from fastapi import HTTPException, status
from tortoise import connections

from app import logging, schemas
from app.config import Config
from app.constants import THUMBNAILS_DIR
from app.metadata.CMSectionsDetector import CMSectionsDetector
from app.metadata.RecordedAnalysisScheduler import RecordedAnalysisScheduler
from app.metadata.RecordedScanTask import RecordedScanTask
from app.metadata.ThumbnailGenerator import ThumbnailGenerator
from app.models.Channel import Channel
from app.models.Program import Program
from app.models.RecordedProgram import RecordedProgram
from app.models.RecordedVideo import RecordedVideo
from app.utils.DriveIOLimiter import DriveIOLimiter
from app.utils.ProcessLimiter import ProcessLimiter


# 自動処理と手動操作は、同じワーカーのロック・実行枠・進捗を使用する。
analysis_task: asyncio.Task[None] | None = None
analysis_status = schemas.MaintenanceTaskStatus()
vacuum_status = schemas.MaintenanceTaskStatus()


async def UpdateDatabase() -> None:
    """
    Args:
        なし

    Returns:
        None: チャンネルと番組情報を更新する
    """

    await Channel.update()
    await Channel.updateJikkyoStatus()
    await Program.update(multiprocess=True)


async def BatchScan() -> None:
    """
    Args:
        なし

    Returns:
        None: 手動スキャンの完了時に戻る。重複判定は起動時と共通。
    """

    await RecordedScanTask().runBatchScan()


async def ScanFile(path: str) -> None:
    """
    Args:
        path: 管理者が指定した録画ファイル

    Returns:
        None
    """

    await RecordedScanTask().scanSingleFile(path, force_update=True)


async def Reanalyze(path: str, selected_service_id: int | None, files_only: bool) -> None:
    """
    Args:
        path: 録画ファイル
        selected_service_id: 解析対象のサービス ID
        files_only: ファイル情報だけを更新するか

    Returns:
        None: メタデータの保存後、画像と CM の解析はワーカー内で継続する
    """

    await RecordedScanTask().processRecordedFile(
        file_path = anyio.Path(path),
        force_update = True,
        selected_service_id = selected_service_id,
        wait_background_analysis = False,
        files_only = files_only,
    )


async def RegenerateThumbnail(video_id: int) -> None:
    """
    Args:
        video_id: 録画番組 ID

    Returns:
        None: 自動解析と同じ実行枠を使い、画像の保存完了まで待機する
    """

    program = await RecordedProgram.get(id=video_id).select_related('recorded_video', 'channel')
    file_path = anyio.Path(program.recorded_video.file_path)
    async with ProcessLimiter.getSemaphore('RecordedScanTask', max_concurrency=1):
        async with await DriveIOLimiter.getSemaphore(file_path):
            generator = ThumbnailGenerator.fromRecordedProgram(schemas.RecordedProgram.model_validate(program))
            await generator.generateAndSave()


async def GetStatus(job: Literal['Scan', 'Analysis', 'Vacuum']) -> schemas.MaintenanceTaskStatus:
    """
    Args:
        job: 進捗を取得する処理

    Returns:
        schemas.MaintenanceTaskStatus: ワーカー側での実行状況
    """

    if job == 'Scan':
        return RecordedScanTask().batch_scan_status
    if job == 'Analysis':
        return analysis_status
    return vacuum_status


async def StartAnalysis() -> None:
    """
    Args:
        なし

    Returns:
        None: 処理を受け付けた時点で戻る
    """

    global analysis_task, analysis_status

    async def Analyze() -> None:
        logging.info('Manual background analysis has started.')

        # CM 区間情報やサムネイルが未生成の録画ファイルを取得
        ## 再生開始位置はオンデマンドで解決できるため、重い key_frames は取得しない
        video_rows = await RecordedVideo.filter(status='Recorded').values(
            'id',
            'recorded_program_id',
            'file_path',
            'file_hash',
            'duration',
            'container_format',
            'cm_sections',
            'thumbnail_info',
        )

        analysis_status.total_count = len(video_rows)
        analysis_status.has_registered_files = len(video_rows) > 0

        # 手動処理も自動解析・サムネイル再生成と同じ枠を使い、同時起動で負荷が増えないようにする。
        for video_row in video_rows:
            file_path = anyio.Path(video_row['file_path'])
            try:
                if not await file_path.is_file():
                    logging.warning(f'{file_path}: File not found. Skipping...')
                    continue

                # どちらかのサムネイルが未生成の場合は再生成する。
                thumbnail_path = anyio.Path(str(THUMBNAILS_DIR)) / f'{video_row["file_hash"]}.webp'
                missing_thumbnail = not await thumbnail_path.is_file()
                for chapter in range(ThumbnailGenerator.chapterCount(video_row['thumbnail_info'])):
                    if not await ThumbnailGenerator.tilePath(video_row['file_hash'], chapter).is_file():
                        missing_thumbnail = True
                        break
                if missing_thumbnail:
                    db_recorded_program = await RecordedProgram.all() \
                        .select_related('recorded_video') \
                        .select_related('channel') \
                        .get_or_none(id=video_row['recorded_program_id'])
                    if db_recorded_program is not None:
                        recorded_program = schemas.RecordedProgram.model_validate(db_recorded_program, from_attributes=True)
                        generator = ThumbnailGenerator.fromRecordedProgram(recorded_program)
                        await RecordedAnalysisScheduler.run(file_path, 'Thumbnail', generator.generateAndSave)

                # CM 区間情報が未解析の場合だけ検出する。
                ## [] は「正常に解析したが CM 区間がなかった」ことを表す。
                container_format = cast(Literal['MPEG-TS', 'MPEG-4', 'MMT/TLV'], video_row['container_format'])
                if (
                    video_row['cm_sections'] is None and
                    CMSectionsDetector.shouldAnalyze(
                        container_format,
                        Config().video.enable_mmt_tlv_cm_analysis,
                        Config().video.cm_detect_mode,
                    )
                ):
                    db_recorded_program = await RecordedProgram.all() \
                        .select_related('recorded_video') \
                        .get_or_none(id=video_row['recorded_program_id'])
                    detector = CMSectionsDetector(
                        file_path = file_path,
                        duration_sec = video_row['duration'],
                        container_format = container_format,
                        service_id = db_recorded_program.service_id if db_recorded_program is not None else None,
                        cm_detect_mode = Config().video.cm_detect_mode,
                    )
                    await RecordedAnalysisScheduler.run(file_path, 'CM', detector.detectAndSave)

            except Exception as ex:
                logging.error(f'{file_path}: Error in background analysis:', exc_info=ex)
                continue
            finally:
                analysis_status.processed_count += 1

        # すべての録画ファイルのバックグラウンド解析が完了した
        logging.info('Manual background analysis has finished processing all recorded files.')

    def Finished(task: asyncio.Task[None]) -> None:
        global analysis_task
        analysis_task = None
        analysis_status.is_running = False
        if not task.cancelled():
            task.result()

    if analysis_task is not None:
        raise HTTPException(
            status_code = status.HTTP_429_TOO_MANY_REQUESTS,
            detail = 'Background analysis task is already running',
        )
    analysis_status = schemas.MaintenanceTaskStatus(is_running=True)
    analysis_task = asyncio.create_task(Analyze())
    analysis_task.add_done_callback(Finished)


async def Vacuum() -> None:
    """
    Args:
        なし

    Returns:
        None: DB の最適化が完了した時点で戻る
    """

    if vacuum_status.is_running:
        raise HTTPException(
            status_code = status.HTTP_429_TOO_MANY_REQUESTS,
            detail = 'Database vacuum is already running',
        )
    logging.info('Database vacuum has started.')
    timestamp = time.time()
    vacuum_status.is_running = True

    # ワーカー専用の接続で実行し、HTTP の読み取り用接続を空けておく。
    try:
        connection = connections.get('default')
        page_size = (await connection.execute_query_dict('PRAGMA page_size'))[0]['page_size']
        before_page_count = (await connection.execute_query_dict('PRAGMA page_count'))[0]['page_count']
        await connection.execute_script('VACUUM')
        after_page_count = (await connection.execute_query_dict('PRAGMA page_count'))[0]['page_count']
    finally:
        vacuum_status.is_running = False

    # VACUUM が完了した
    logging.info(
        f'Database vacuum has finished. ({round(time.time() - timestamp, 1)} sec, '
        f'{before_page_count * page_size / 1024 / 1024:.1f} MiB -> {after_page_count * page_size / 1024 / 1024:.1f} MiB)'
    )
