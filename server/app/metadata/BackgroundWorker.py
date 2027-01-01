from __future__ import annotations

import asyncio
import pickle
import socket
from collections.abc import Awaitable, Callable
from multiprocessing.process import BaseProcess
from typing import Any

from fastapi import HTTPException
from tortoise import Tortoise

from app import logging
from app.config import LoadConfig
from app.constants import DATABASE_CONFIG, PROCESS_POOL_CONTEXT


def Send(writer: asyncio.StreamWriter, message: object) -> None:
    """
    起動時に親子だけに渡したソケットへ、要求または応答を一括で書き込む。

    Args:
        writer: 親子間の専用ストリーム
        message: 識別子と呼び出し情報、または処理結果

    Returns:
        None
    """

    data = pickle.dumps(message, protocol=pickle.HIGHEST_PROTOCOL)
    writer.write(len(data).to_bytes(4) + data)


async def Receive(reader: asyncio.StreamReader) -> Any:
    """
    Args:
        reader: 親子間の専用ストリーム。外部から接続可能なソケットは使用禁止。

    Returns:
        Any: 同じアプリケーションの親または子が送ったメッセージ
    """

    length = int.from_bytes(await reader.readexactly(4))
    return pickle.loads(await reader.readexactly(length))


class BackgroundWorker:
    """録画処理の所有プロセスと HTTP 側の待機中リクエストを管理する。"""

    def __init__(self) -> None:
        """
        Args:
            なし

        Returns:
            None
        """

        # start() で確立し、stop() で親側を閉じてワーカーへ終了を通知する。
        self._process: BaseProcess | None = None
        self._writer: asyncio.StreamWriter | None = None
        self._receiver: asyncio.Task[None] | None = None
        # 完了順は呼び出し順と異なる。call() ごとの Future を受信処理から解決する。
        self._sequence = 0
        self._pending: dict[int, asyncio.Future[Any]] = {}

    async def start(self) -> None:
        """
        Args:
            なし

        Returns:
            None: 子が DB 接続と監視の初期化を終えた時点で戻る
        """

        parent, child = socket.socketpair()
        process = PROCESS_POOL_CONTEXT.Process(
            target = RunWorker,
            args = (child,),
            name = 'BackgroundWorker',
        )
        try:
            with child:
                await asyncio.to_thread(process.start)
            self._process = process
            reader, self._writer = await asyncio.open_connection(sock=parent)
            await reader.readexactly(1)
        except BaseException:
            parent.close()
            await self.stop()
            raise
        self._receiver = asyncio.create_task(self._receiveResults(reader))

    async def stop(self) -> None:
        """
        Args:
            なし

        Returns:
            None: 子プロセスを回収する
        """

        if self._writer is not None:
            self._writer.close()
            self._writer = None
        if self._receiver is not None:
            await self._receiver
            self._receiver = None
        if self._process is not None:
            await asyncio.to_thread(self._process.join, 10)
            # ネイティブ処理やネットワークドライブの待機中でも、サーバー終了時には回収する。
            if self._process.is_alive():
                self._process.kill()
                await asyncio.to_thread(self._process.join)
            self._process.close()
            self._process = None

    async def call[**P, T](self, operation: Callable[P, Awaitable[T]], *args: P.args, **kwargs: P.kwargs) -> T:
        """
        Args:
            operation: ワーカー内で実行するモジュールレベルの関数
            *args: 引数
            **kwargs: キーワード引数

        Returns:
            T: 指定した処理の結果
        """

        writer = self._writer
        if writer is None or writer.is_closing():
            raise HTTPException(status_code=503, detail='Background worker is unavailable')
        self._sequence += 1
        key = self._sequence
        future: asyncio.Future[T] = asyncio.get_running_loop().create_future()
        self._pending[key] = future
        try:
            Send(writer, (key, operation, args, kwargs))
            await writer.drain()
            return await future
        finally:
            del self._pending[key]

    def setPlayback(self, active: bool) -> None:
        """
        Args:
            active: HTTP 側に視聴セッションが 1 つ以上あるか

        Returns:
            None: 視聴側は中断処理の完了を待たずに配信へ進む
        """

        if self._writer is not None and not self._writer.is_closing():
            Send(self._writer, active)

    async def _receiveResults(self, reader: asyncio.StreamReader) -> None:
        """
        Args:
            reader: ワーカーからの応答ストリーム

        Returns:
            None: 切断時に未完了の呼び出しもすべて終了する
        """

        try:
            while True:
                key, result, error = await Receive(reader)
                future = self._pending.get(key)
                # 切断済みのリクエストに対応する処理も、ワーカーでは最後まで実行する。
                if future is None or future.done():
                    continue
                if error is None:
                    future.set_result(result)
                else:
                    future.set_exception(error)
        except (asyncio.IncompleteReadError, ConnectionError):
            if self._writer is not None:
                logging.error('Background worker disconnected.')
        finally:
            if self._writer is not None:
                self._writer.close()
            for future in self._pending.values():
                if not future.done():
                    future.set_exception(HTTPException(status_code=503, detail='Background worker disconnected'))


background_worker = BackgroundWorker()


async def Periodic(operation: Callable[[], Awaitable[None]], interval: float, delay: float) -> None:
    """
    Args:
        operation: 定期処理
        interval: 完了から次回開始までの秒数
        delay: 初回実行までの秒数

    Returns:
        None: 所有プロセスの終了時にキャンセルされる
    """

    await asyncio.sleep(delay)
    while True:
        try:
            await operation()
        except Exception as ex:
            logging.error(f'Periodic operation failed: {operation.__qualname__}', exc_info=ex)
        await asyncio.sleep(interval)


def RunWorker(channel: socket.socket) -> None:
    """
    Args:
        channel: HTTP プロセスとだけ通信するソケット

    Returns:
        None
    """

    LoadConfig(bypass_validation=True)
    asyncio.run(ServeWorker(channel))


async def ServeWorker(channel: socket.socket) -> None:
    """
    Args:
        channel: HTTP プロセスとだけ通信するソケット

    Returns:
        None: 親側の切断時に監視と解析を停止し、専用の DB 接続を閉じる
    """

    from app.config import Config
    from app.metadata import BackgroundJobs
    from app.metadata.RecordedAnalysisScheduler import RecordedAnalysisScheduler
    from app.metadata.RecordedScanTask import (
        RecordedFileMetadataNotStableError,
        RecordedScanTask,
    )
    from app.metadata.SeriesIndexer import SeriesIndexer
    from app.models.Channel import Channel
    from app.utils.BangumiClient import BangumiClient
    from app.utils.BangumiTokenManager import BangumiTokenManager
    from app.utils.GGuide import SaveRecordedGGuideImages
    from app.utils.HardwareDevice import InitializeVAAPIHardwareDevices

    reader, writer = await asyncio.open_connection(sock=channel)
    await Tortoise.init(config=DATABASE_CONFIG)
    scanner = RecordedScanTask()

    async def Execute(key: int, operation: Callable[..., Awaitable[Any]], args: tuple[Any, ...], kwargs: dict[str, Any]) -> None:
        # HTTP のステータスとヘッダーを保持し、ワーカー内の失敗も呼び出し元へ伝える。
        try:
            result = await operation(*args, **kwargs)
            Send(writer, (key, result, None))
        except HTTPException as ex:
            Send(writer, (key, None, HTTPException(ex.status_code, ex.detail, ex.headers)))
        except RecordedFileMetadataNotStableError as ex:
            Send(writer, (key, None, ex))
        except Exception as ex:
            logging.error(f'Background operation failed: {operation.__qualname__}', exc_info=ex)
            # ライブラリ固有の例外にはプロセス間で復元できないものがある。
            Send(writer, (key, None, RuntimeError(str(ex))))
        await writer.drain()

    try:
        await InitializeVAAPIHardwareDevices()
        # 既存録画のシリーズ関連付けは、バックエンドに依存せず初回スキャンより先に実行する。
        await SeriesIndexer.rebuild()
        if Config().general.backend == 'Mirakurun':
            await scanner.start()
        else:
            await scanner.startBackendRecordingSync()

        interval = Config().general.program_update_interval * 60
        requests = {
            asyncio.create_task(Periodic(BackgroundJobs.UpdateDatabase, interval, interval)),
            asyncio.create_task(Periodic(SaveRecordedGGuideImages, 15 * 60, 30)),
            asyncio.create_task(Periodic(Channel.updateJikkyoStatus, 30, 30)),
            asyncio.create_task(Periodic(BangumiClient.syncAllLinkedUsers, 30 * 60, 10)),
            asyncio.create_task(Periodic(BangumiTokenManager.renewAllLinkedUsers, BangumiTokenManager.CHECK_INTERVAL_SECONDS, 10)),
        }

        # 重い操作の完了待ちと、進捗の取得・視聴開始通知を独立させる。
        writer.write(b'1')
        while True:
            message = await Receive(reader)
            if isinstance(message, bool):
                if message:
                    RecordedAnalysisScheduler.startPlayback(channel)
                else:
                    RecordedAnalysisScheduler.finishPlayback(channel)
                continue
            task = asyncio.create_task(Execute(*message))
            requests.add(task)
            task.add_done_callback(requests.discard)
    except (asyncio.IncompleteReadError, ConnectionError):
        pass
    finally:
        writer.close()
        await scanner.stop()
        # このループはワーカー専用。手動解析や追っかけ再生の進捗監視も DB を閉じる前に回収する。
        tasks = [task for task in asyncio.all_tasks() if task is not asyncio.current_task()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await Tortoise.close_connections()
