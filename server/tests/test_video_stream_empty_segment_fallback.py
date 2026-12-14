import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app.streams.VideoStream import (
    StreamEncodingOptions,
    VideoStream,
    VideoStreamSegment,
)


class VideoStreamEmptySegmentFallbackTest(unittest.IsolatedAsyncioTestCase):
    """直接シークしたセグメントが空になった場合のフォールバック挙動を検証する。"""

    def createVideoStream(self, session_id: str) -> VideoStream:
        """テスト用の最小 VideoStream インスタンスを構築する。"""

        recorded_program = SimpleNamespace(
            id=3095,
            recorded_video=SimpleNamespace(
                id=3095,
                status='Recorded',
                duration=24.0,
                container_format='MPEG-TS',
                has_video_stream_changes=False,
                video_frame_rate=29.97,
                segment_map=[],
                file_path='/tmp/dummy.ts',
            ),
            channel=SimpleNamespace(id='NID4-SID236', service_id=236),
        )
        video_stream = VideoStream(session_id, recorded_program, '1080p-60fps', StreamEncodingOptions())
        loop = asyncio.get_running_loop()
        video_stream._segments = [
            VideoStreamSegment(
                sequence_index=index,
                duration_seconds=6.0,
                playlist_start_seconds=index * 6.0,
                source_start_seconds=index * 6.0,
                is_gap=False,
                is_discontinuity=False,
                source_file_position=index * 1000,
                source_start_dts=index * 540000,
                encode_status='Pending',
                encoded_segment_ts_future=loop.create_future(),
                source_recorded_program_id=3095,
            )
            for index in range(4)
        ]
        return video_stream

    async def test_empty_segment_retries_from_previous_segment_and_succeeds(self) -> None:
        """直接シーク先が空データになった場合、1つ前のセグメントから再エンコードして復旧する。"""

        video_stream = self.createVideoStream('test-session-retry-prev')
        started_sequences: list[int] = []

        class FakeEncodingTask:
            def __init__(self, stream: VideoStream) -> None:
                self._stream = stream

            def cancel(self) -> None:
                pass

            async def run(self, start_sequence: int) -> None:
                started_sequences.append(start_sequence)
                if start_sequence == 2:
                    seg2 = self._stream._segments[2]
                    if not seg2.encoded_segment_ts_future.done():
                        seg2.encoded_segment_ts_future.set_result(b'')
                    seg2.encode_status = 'Completed'
                    return
                if start_sequence == 1:
                    for idx, payload in ((1, b'seg1-data'), (2, b'seg2-recovered')):
                        seg = self._stream._segments[idx]
                        if not seg.encoded_segment_ts_future.done():
                            seg.encoded_segment_ts_future.set_result(payload)
                        seg.encode_status = 'Completed'

        with patch('app.streams.VideoStream.VideoEncodingTask', FakeEncodingTask), \
                patch.object(video_stream, 'resolveSegmentSourcePosition', AsyncMock(return_value=None)), \
                patch('app.streams.VideoStream.Config', return_value=SimpleNamespace(general=SimpleNamespace(encoder='FFmpeg'))):
            result = await video_stream.getSegment(2, 'primary')

        self.assertEqual(result, b'seg2-recovered')
        self.assertEqual(started_sequences, [2, 1])

    async def test_empty_segment_at_zero_raises_and_resets_to_pending(self) -> None:
        """先頭セグメント (sequence=0) は前へ戻れないため RuntimeError を送出し Pending へ戻す。"""

        video_stream = self.createVideoStream('test-session-seq0')

        class FakeEncodingTask:
            def __init__(self, stream: VideoStream) -> None:
                self._stream = stream

            def cancel(self) -> None:
                pass

            async def run(self, start_sequence: int) -> None:
                seg0 = self._stream._segments[0]
                if not seg0.encoded_segment_ts_future.done():
                    seg0.encoded_segment_ts_future.set_result(b'')
                seg0.encode_status = 'Completed'

        with patch('app.streams.VideoStream.VideoEncodingTask', FakeEncodingTask), \
                patch.object(video_stream, 'resolveSegmentSourcePosition', AsyncMock(return_value=None)), \
                patch('app.streams.VideoStream.Config', return_value=SimpleNamespace(general=SimpleNamespace(encoder='FFmpeg'))):
            with self.assertRaises(RuntimeError):
                await video_stream.getSegment(0, 'primary')

        self.assertEqual(video_stream._segments[0].encode_status, 'Pending')
        self.assertFalse(video_stream._segments[0].encoded_segment_ts_future.done())


if __name__ == '__main__':
    unittest.main()
