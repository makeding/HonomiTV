from __future__ import annotations

import asyncio
import sys
import time
from collections import OrderedDict
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import ClassVar
from weakref import WeakValueDictionary

import aiohttp
import psutil

from app import logging


@dataclass(slots=True)
class _Chunk:
    """視聴者間で共有する受信データとその受信時刻。"""

    received_at: float
    data: bytes


class LiveRawMMTSStream:
    """同じチャンネルの視聴者に Mirakurun の TLV を一度だけ受信して配信する。"""

    _streams: ClassVar[dict[str, LiveRawMMTSStream]] = {}
    _locks: ClassVar[WeakValueDictionary[str, asyncio.Lock]] = WeakValueDictionary()

    # 全チャンネルの未送信データを到着順に管理し、時間とメモリの両方で上限を設ける。
    _buffer: ClassVar[OrderedDict[tuple[LiveRawMMTSStream, int], _Chunk]] = OrderedDict()
    _buffer_bytes: ClassVar[int] = 0
    _budget: ClassVar[int] = 0
    _monitor: ClassVar[asyncio.Task[None] | None] = None
    _MAX_AGE = 5.0

    def __init__(self, channel_id: str, session: aiohttp.ClientSession, response: aiohttp.ClientResponse) -> None:
        """
        Args:
            channel_id (str): 共有するチャンネル ID
            session (aiohttp.ClientSession): Mirakurun への接続
            response (aiohttp.ClientResponse): 受信中の TLV レスポンス

        Returns:
            None
        """

        # 最後の視聴者が切断したときに上流を解放するための接続情報。
        self._channel_id = channel_id
        self._session = session
        self._response = response
        # 受信側からも各視聴者の次の読み取り位置を参照し、送信待ちの間に期限を超えた購読を解除する。
        self._positions: dict[object, int] = {}
        self._first = 0
        self._next = 0
        # ライブ端の 1 チャンクはそのまま渡し、次の受信までに未送信分が残ったときだけバッファに移す。
        self._live: _Chunk | None = None
        self._changed = asyncio.Event()
        self._reader = asyncio.create_task(self._receive())

    @classmethod
    async def connect(
        cls,
        channel_id: str,
        open_stream: Callable[[str], Awaitable[tuple[aiohttp.ClientSession, aiohttp.ClientResponse]]],
    ) -> LiveRawMMTSStream:
        """
        同時に視聴を開始した場合もチャンネルごとに接続を一つだけ開く。

        Args:
            channel_id (str): チャンネル ID
            open_stream: 上流の接続を確立し、HTTP ステータスを検証する関数

        Returns:
            LiveRawMMTSStream: 視聴中の共有ストリーム
        """

        async with cls._locks.setdefault(channel_id, asyncio.Lock()):
            if channel_id not in cls._streams:
                if cls._monitor is None:
                    cls._budget = await asyncio.to_thread(cls._availableBytes) // 2
                session, response = await open_stream(channel_id)
                cls._streams[channel_id] = cls(channel_id, session, response)
                if cls._monitor is None:
                    cls._monitor = asyncio.create_task(cls._monitorBudget())
            return cls._streams[channel_id]

    @asynccontextmanager
    async def subscribe(self) -> AsyncGenerator[AsyncGenerator[bytes]]:
        """
        参加時点のライブ位置から配信し、HTTP リクエストの終了時に購読を解除する。

        Args:
            なし

        Yields:
            AsyncGenerator[bytes]: この視聴者専用の読み取り位置を持つストリーム
        """

        client = object()
        self._positions[client] = self._next

        async def chunks() -> AsyncGenerator[bytes]:
            while client in self._positions:
                position = self._positions[client]
                if position == self._next:
                    if self._streams.get(self._channel_id) is not self:
                        return
                    await self._changed.wait()
                    continue

                # 追いつけない接続だけを終了する。任意の位置への飛び越しは TLV の途中欠落になる。
                at_live_edge = position == self._next - 1
                entry = self._live if at_live_edge else self._buffer.get((self, position))
                if entry is None or time.monotonic() - entry.received_at >= self._MAX_AGE:
                    return
                self._positions[client] = position + 1
                yield entry.data
                # 遅れていた視聴者がまとめて読み出す間も、ほかの配信に実行機会を渡す。
                if position + 1 < self._next and position % 32 == 0:
                    await asyncio.sleep(0)

        try:
            yield chunks()
        finally:
            self._positions.pop(client, None)
            self._releaseConsumed()
            if not self._positions:
                await self._session.close()

    def _releaseConsumed(self) -> None:
        """
        最も遅い視聴者が読み終えた位置まで解放し、購読がなくなった時点で受信を終了する。

        Args:
            なし

        Returns:
            None
        """

        cls = type(self)
        first = min(self._positions.values(), default=self._next)
        while self._first < first:
            if self._first == self._next - 1:
                self._live = None
            else:
                cls._buffer_bytes -= len(cls._buffer.pop((self, self._first)).data)
            self._first += 1

        if not self._positions:
            if cls._streams.get(self._channel_id) is self:
                del cls._streams[self._channel_id]
                self._reader.cancel()
            self._response.close()
            if not cls._streams and not cls._buffer and cls._monitor is not None:
                cls._monitor.cancel()
                cls._monitor = None

    async def _receive(self) -> None:
        """
        上流から届いたバイト列をそのまま全視聴者に通知する。

        Args:
            なし

        Returns:
            None
        """

        cls = type(self)
        try:
            async for chunk in self._response.content.iter_any():
                now = time.monotonic()
                self._releaseConsumed()
                if self._live is not None:
                    cls._buffer[self, self._next - 1] = self._live
                    cls._buffer_bytes += len(self._live.data)
                self._live = _Chunk(now, chunk)
                self._next += 1
                if cls._buffer:
                    cls._trim(now)
                self._changed.set()
                self._changed.clear()
        except (aiohttp.ClientError, TimeoutError):
            logging.warning(f'[LiveRawMMTSStream] Mirakurun stream was interrupted. [channel: {self._channel_id}]')
        finally:
            if cls._streams.get(self._channel_id) is self:
                del cls._streams[self._channel_id]
            self._changed.set()
            await self._session.close()

    @classmethod
    def _trim(cls, now: float) -> None:
        """
        全チャンネルで上限を超えた分を古い順に解放する。

        Args:
            now (float): 現在の単調増加時刻

        Returns:
            None
        """

        while cls._buffer:
            (stream, sequence), oldest = next(iter(cls._buffer.items()))
            if cls._buffer_bytes <= cls._budget and now - oldest.received_at < cls._MAX_AGE:
                break
            # send() が TCP の書き込み待ちでも、この接続のために受信や保持を続ける必要はない。
            for client, position in list(stream._positions.items()):
                if position <= sequence:
                    del stream._positions[client]
            stream._releaseConsumed()

    @classmethod
    async def _monitorBudget(cls) -> None:
        """
        ホストとサービスに残っているメモリのうち、小さい方の半分を全チャンネルで共有する。

        Args:
            なし

        Returns:
            None
        """

        # 受信・送信とは独立したタスクで、全チャンネル分をまとめて取得する。
        while cls._streams or cls._buffer:
            await asyncio.sleep(1)
            cls._budget = await asyncio.to_thread(cls._availableBytes) // 2
            cls._trim(time.monotonic())
        cls._monitor = None

    @staticmethod
    def _availableBytes() -> int:
        """
        Args:
            なし

        Returns:
            int: メモリの回収やスロットリングが始まるまでに利用できるバイト数
        """

        available = psutil.virtual_memory().available
        if sys.platform == 'linux':
            # systemd のサービスだけでなく、親 slice やコンテナの制限も適用される。
            root = Path('/sys/fs/cgroup')
            for line in Path('/proc/self/cgroup').read_text(encoding='utf-8').splitlines():
                if not line.startswith('0::'):
                    continue
                group = root / line[3:].lstrip('/')
                while group.is_relative_to(root):
                    if (group / 'memory.current').exists():
                        used = int((group / 'memory.current').read_text(encoding='utf-8'))
                        for name in ('memory.high', 'memory.max'):
                            limit = (group / name).read_text(encoding='utf-8').strip()
                            if limit != 'max':
                                available = min(available, int(limit) - used)
                    group = group.parent
        return max(0, available)
