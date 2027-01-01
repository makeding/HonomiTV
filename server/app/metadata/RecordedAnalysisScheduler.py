
import asyncio
from collections.abc import AsyncGenerator, Callable, Coroutine
from typing import Any, ClassVar, Literal

import anyio

from app.metadata.BackgroundWorker import background_worker
from app.utils.DriveIOLimiter import DriveIOLimiter
from app.utils.ProcessLimiter import ProcessLimiter


class RecordedAnalysisScheduler:
    """視聴中は録画後の重い解析を退避し、空き時間にサムネイル、CM 検出の順で実行する。"""

    # HLS はセッション単位、連続配信は HTTP リクエスト単位で視聴終了まで追跡する。
    _playbacks: ClassVar[set[object]] = set()
    # 同じ優先度では登録順に実行する。待機中はプロセス枠とドライブ枠をほかの処理に譲る。
    _waiting: ClassVar[dict[asyncio.Event, Literal['Thumbnail', 'CM']]] = {}
    _running: ClassVar[asyncio.Task[None] | None] = None
    _interrupted: ClassVar[bool] = False

    @classmethod
    def startPlayback(cls, session: object) -> None:
        """
        視聴開始時に解析の中断を要求する。ワーカーの終了処理は解析側で待機する。

        Args:
            session (object): 視聴セッションを識別するオブジェクト

        Returns:
            None
        """

        cls._playbacks.add(session)
        if len(cls._playbacks) == 1:
            background_worker.setPlayback(True)
        if cls._running is not None and cls._running.cancelling() == 0:
            cls._interrupted = cls._running.cancel()

    @classmethod
    def finishPlayback(cls, session: object) -> None:
        """
        Args:
            session (object): 終了した視聴セッション

        Returns:
            None
        """

        cls._playbacks.discard(session)
        if not cls._playbacks:
            background_worker.setPlayback(False)
        cls._wakeNext()

    @classmethod
    async def playback(cls) -> AsyncGenerator[None]:
        """
        FastAPI のリクエストスコープで、切断や接続失敗も含めて配信の生存期間を管理する。

        Args:
            なし

        Yields:
            None: 配信中
        """

        session = object()
        cls.startPlayback(session)
        try:
            yield
        finally:
            cls.finishPlayback(session)

    @classmethod
    async def run(
        cls,
        file_path: anyio.Path,
        stage: Literal['Thumbnail', 'CM'],
        operation: Callable[[], Coroutine[Any, Any, None]],
    ) -> None:
        """
        中断された工程だけを視聴終了後に再開する。ファイル削除やサーバー終了による取り消しは伝播する。

        Args:
            file_path (anyio.Path): 解析対象の録画ファイル
            stage (Literal['Thumbnail', 'CM']): 解析工程
            operation (Callable): 工程の開始時に呼び出す処理

        Returns:
            None
        """

        async def execute() -> None:
            # 手動の単体再生成と録画中の代表画像抽出も同じ実行枠を共有する。
            async with ProcessLimiter.getSemaphore('RecordedScanTask', max_concurrency=1):
                async with await DriveIOLimiter.getSemaphore(file_path):
                    await operation()

        ready = asyncio.Event()
        cls._waiting[ready] = stage
        try:
            while True:
                cls._wakeNext()
                await ready.wait()
                ready.clear()
                # 起床から実行までに視聴開始や別の工程の起動が入る場合がある。
                if cls._playbacks or cls._running is not None:
                    continue
                cls._running = asyncio.create_task(execute())
                try:
                    await cls._running
                    return
                except asyncio.CancelledError:
                    owner = asyncio.current_task()
                    if not cls._interrupted or owner is None or owner.cancelling():
                        raise
                finally:
                    cls._running = None
                    cls._interrupted = False
        finally:
            del cls._waiting[ready]
            cls._wakeNext()

    @classmethod
    def _wakeNext(cls) -> None:
        """
        Args:
            なし

        Returns:
            None
        """

        if cls._playbacks or cls._running is not None or not cls._waiting:
            return
        for ready, stage in cls._waiting.items():
            if stage == 'Thumbnail':
                ready.set()
                return
        next(iter(cls._waiting)).set()
