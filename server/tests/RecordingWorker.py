"""録画スキャンの E2E テストで、監視を所有するプロセス内の状態を操作する。"""

import time
from pathlib import Path

import anyio
import pytest

from app.metadata.RecordedScanTask import RecordedScanTask


patch = pytest.MonkeyPatch()


async def BlockWorker(started: Path, release: Path) -> None:
    """
    Args:
        started: ワーカーが同期処理に入ったことを知らせるファイル
        release: HTTP 応答を受け取った側が作るファイル

    Returns:
        None: ワーカーのイベントループを意図的に止め、別プロセスからの解除を待つ
    """

    started.touch()
    deadline = time.monotonic() + 5
    while not release.exists():
        if time.monotonic() > deadline:
            raise TimeoutError('HTTP requests did not complete while the worker was blocked.')
        time.sleep(0.01)


async def IsPending(path: Path) -> bool:
    """
    Args:
        path: コピー先のパス

    Returns:
        bool: 元の録画の削除を待っているか
    """

    return anyio.Path(path) in RecordedScanTask().pending_moves


async def ClearPending() -> None:
    """
    Args:
        なし

    Returns:
        None: 再起動時と同じく保留記録を空にする
    """

    RecordedScanTask().pending_moves.clear()


async def SetScanSettings(
    folders: list[Path] | None = None,
    pending_interval: int | None = None,
    completion_interval: int | None = None,
) -> None:
    """
    Args:
        folders: 監視開始後に差し替える録画フォルダ
        pending_interval: 保留中のファイルを確認する間隔
        completion_interval: 録画の完了を判定する間隔

    Returns:
        None: 引数なしでテスト前の状態へ戻す
    """

    patch.undo()
    if folders is not None:
        patch.setattr(RecordedScanTask(), 'recorded_folders', [anyio.Path(folder) for folder in folders])
    if pending_interval is not None:
        patch.setattr(RecordedScanTask, 'PENDING_MOVE_CHECK_INTERVAL_SECONDS', pending_interval)
    if completion_interval is not None:
        patch.setattr(RecordedScanTask, 'RECORDING_COMPLETE_SECONDS', completion_interval)
