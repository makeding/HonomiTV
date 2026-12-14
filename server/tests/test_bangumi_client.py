import asyncio
import unittest
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx2 as httpx

from app import schemas
from app.metadata.SeriesIndexer import ParseSeriesTitle
from app.utils.BangumiClient import BangumiClient


class BangumiClientTest(unittest.TestCase):
    """Bangumi コレクション候補の一括照合と視聴完了判定を検証する。"""

    def test_bs11_dotted_chapter_resolves_space_mercenary(self) -> None:
        """実際の BS11 短縮名と Chapter.1 が Bangumi の作品・第 1 話へ照合できる。"""

        parsed = ParseSeriesTitle(
            '[新]目覚めたら最強装備と宇宙船持ちだったので一戸建て目指して傭兵として自由に生きた',
            [schemas.Genre(major='アニメ・特撮', middle='国内アニメ')],
            'Chapter.1「はじめてのスペースコロニー」',
        )
        self.assertIsNotNone(parsed)
        assert parsed is not None
        subject = {
            'id': 536270,
            'type': 2,
            'name': '目覚めたら最強装備と宇宙船持ちだったので 、一戸建て目指して傭兵として自由に生きたい',
            'name_cn': '一觉醒来就有了最强装备跟太空船 决定以自家独栋建筑为目标当佣兵自由过活',
        }
        self.assertEqual(BangumiClient.findSubject(parsed.display_title, [subject]), subject)
        episode_number = BangumiClient.parseEpisodeNumber(parsed.episode_number)
        self.assertEqual(episode_number, 1)
        assert episode_number is not None
        episode = {'id': 1717774, 'type': 0, 'sort': 1, 'ep': 1}
        self.assertEqual(BangumiClient._findEpisode([episode], episode_number), episode)

    def test_episode_sort_is_one_based_and_wins_over_local_number(self) -> None:
        """第 13 話を第 12 話へずらさず、分割クールの通算番号を優先する。"""

        first_season = [{'id': 1559556, 'ep': 12, 'sort': 12, 'type': 0}]
        self.assertIsNone(BangumiClient._findEpisode(first_season, 13))
        second_season = [
            {'id': 1746074, 'ep': 1, 'sort': 13, 'type': 0},
            {'id': 2, 'ep': 13, 'sort': 25, 'type': 0},
        ]
        self.assertEqual(BangumiClient._findEpisode(second_season, 13), second_season[0])
        self.assertIsNone(BangumiClient._findEpisode([*first_season, {**first_season[0], 'id': 99}], 12))

    def test_only_single_positive_integer_episode_is_accepted(self) -> None:
        """単一の正整数以外の話数は自動同期しない。"""

        self.assertEqual(BangumiClient.parseEpisodeNumber('12'), 12)
        self.assertIsNone(BangumiClient.parseEpisodeNumber('0'))
        self.assertIsNone(BangumiClient.parseEpisodeNumber('1・2'))
        self.assertIsNone(BangumiClient.parseEpisodeNumber('4.5'))
        self.assertIsNone(BangumiClient.parseEpisodeNumber(None))


    def test_long_title_matches_collection_subject_without_search(self) -> None:
        """長い EPG 作品名でもコレクション一覧内の同名作品へ完全一致できる。"""

        expected_subject: dict[str, Any] = {
            'id': 590786,
            'type': 2,
            'name': 'ここは俺に任せて先に行けと言ってから10年がたったら伝説になっていた。',
            'name_cn': '『你们先走我断后』，于是10年后我成为了传说',
        }
        unrelated_subject: dict[str, Any] = {
            'id': 8365,
            'type': 2,
            'name': 'ここはグリーン・ウッド',
            'name_cn': '绿林寮',
        }

        matched_subject = BangumiClient.findSubject(
            'ここは俺に任せて先に行けと言ってから10年がたったら伝説になっていた。',
            [unrelated_subject, expected_subject],
        )

        self.assertIsNotNone(matched_subject)
        assert matched_subject is not None
        self.assertEqual(matched_subject['id'], 590786)


    def test_trailing_period_difference_is_ignored(self) -> None:
        """EPG だけが長い作品名の末尾句点を省略しても同じコレクション作品として扱う。"""

        subject = {
            'id': 590786,
            'type': 2,
            'name': 'ここは俺に任せて先に行けと言ってから10年がたったら伝説になっていた。',
            'name_cn': '',
        }
        matched_subject = BangumiClient.findSubject(
            'ここは俺に任せて先に行けと言ってから10年がたったら伝説になっていた',
            [subject],
        )

        self.assertIsNotNone(matched_subject)


    def test_ambiguous_collection_titles_are_not_matched(self) -> None:
        """同点のコレクション作品が複数ある場合は誤って自動確定しない。"""

        subjects = [
            {'id': 1, 'type': 2, 'name': '同名作品', 'name_cn': ''},
            {'id': 2, 'type': 2, 'name': '同名作品', 'name_cn': ''},
        ]

        self.assertIsNone(BangumiClient.findSubject('同名作品', subjects))


    def test_japanese_main_title_matches_space_delimited_subtitle(self) -> None:
        """短い EPG 主題と空白区切りの正式作品名を、リモート検索なしで照合する。"""

        subject = {
            'id': 602733,
            'type': 2,
            'name': '才女のお世話 高嶺の花だらけな名門校で、学院一のお嬢様（生活能力皆無）を陰ながらお世話することになりました',
            'name_cn': '',
        }
        for series_title in ('才女のお世話', subject['name']):
            with self.subTest(series_title=series_title):
                self.assertEqual(BangumiClient.findSubject(series_title, [subject]), subject)


    def test_space_delimited_subtitle_matches_in_reverse(self) -> None:
        """正式名の EPG と短縮名の Bangumi 作品も同じ弱い候補として比較する。"""

        subject = {'id': 602733, 'type': 2, 'name': '才女のお世話', 'name_cn': ''}
        self.assertEqual(BangumiClient.findSubject('才女のお世話 高嶺の花だらけな名門校で', [subject]), subject)


    def test_remastered_ultraman_matches_original_subject(self) -> None:
        """リマスターの品質表記だけを比較から外し、原作の実写作品へ照合する。"""

        subject = {'id': 38652, 'type': 6, 'name': '帰ってきたウルトラマン', 'name_cn': '归来的奥特曼'}
        for suffix in ('4Kリマスター版', '４Ｋリマスター版', 'HDリマスター版', 'デジタルリマスター版'):
            with self.subTest(suffix=suffix):
                self.assertEqual(BangumiClient.findSubject(f'帰ってきたウルトラマン {suffix}', [subject]), subject)


    def test_main_title_does_not_match_sequel_or_movie(self) -> None:
        """数字・期・劇場版を空白で追加した別作品を主題へ誤照合しない。"""

        for suffix in ('2', '第2期', '第２期', '第2部', 'II', 'Season 2', '2nd Season', 'Final Season', '劇場版', '映画'):
            with self.subTest(suffix=suffix):
                subject = {'id': 1, 'type': 2, 'name': f'才女のお世話 {suffix}', 'name_cn': ''}
                self.assertIsNone(BangumiClient.findSubject('才女のお世話', [subject]))
                subject['name'] = '才女のお世話'
                self.assertIsNone(BangumiClient.findSubject(f'才女のお世話 {suffix}', [subject]))


    def test_arbitrary_prefix_and_english_word_boundary_do_not_match(self) -> None:
        """境界なしの接頭辞・短すぎる主題・英語の単語間空白を副題扱いしない。"""

        for short_title, long_title in (
            ('才女のお世話', '才女のお世話係'),
            ('作品', '作品 完全な別作品'),
            ('One', 'One Piece'),
            ('One Piece', 'One Piece Film Red'),
        ):
            with self.subTest(short_title=short_title, long_title=long_title):
                subject = {'id': 1, 'type': 2, 'name': long_title, 'name_cn': ''}
                self.assertIsNone(BangumiClient.findSubject(short_title, [subject]))


    def test_long_main_title_cannot_fuzzy_match_a_sequel(self) -> None:
        """長い主題の類似率が高くても、期・劇場版などの違いを曖昧一致で覆さない。"""

        main_title = 'ここは俺に任せて先に行けと言ってから10年がたったら伝説になっていた'
        for suffix in ('第2期', 'Season 2', 'Final Season', 'II', '劇場版', 'OVA', ': 第2期'):
            with self.subTest(suffix=suffix):
                subject = {'id': 1, 'type': 2, 'name': f'{main_title} {suffix}', 'name_cn': ''}
                self.assertIsNone(BangumiClient.findSubject(main_title, [subject]))
                subject['name'] = main_title
                self.assertIsNone(BangumiClient.findSubject(f'{main_title} {suffix}', [subject]))


    def test_ambiguous_subtitles_do_not_match_but_exact_title_wins(self) -> None:
        """副題省略で複数候補が残る場合は拒否し、完全一致がある場合はそれを優先する。"""

        subjects = [
            {'id': 1, 'type': 2, 'name': '才女のお世話 高嶺の花だらけな名門校で', 'name_cn': ''},
            {'id': 2, 'type': 2, 'name': '才女のお世話 別の物語', 'name_cn': ''},
        ]
        self.assertIsNone(BangumiClient.findSubject('才女のお世話', subjects))
        exact_subject = {'id': 3, 'type': 2, 'name': '才女のお世話', 'name_cn': ''}
        self.assertEqual(BangumiClient.findSubject('才女のお世話', [*subjects, exact_subject]), exact_subject)


    def test_remaster_normalization_preserves_work_identity(self) -> None:
        """品質表記を吸収しても期・劇場版を消さず、空の作品名も確定しない。"""

        for local_title, subject_title in (
            ('帰ってきたウルトラマン 劇場版 4Kリマスター版', '帰ってきたウルトラマン'),
            ('才女のお世話 第2期 4Kリマスター版', '才女のお世話'),
            ('4Kリマスター版', '4Kリマスター版'),
            ('', '才女のお世話'),
        ):
            with self.subTest(local_title=local_title):
                subject = {'id': 1, 'type': 2, 'name': subject_title, 'name_cn': ''}
                self.assertIsNone(BangumiClient.findSubject(local_title, [subject]))


    def test_atx_anime_playback_selection(self) -> None:
        """CS333 アニメは単話・認識済み範囲の現在話だけを 20 分で完了する。"""

        recording = MagicMock()
        recording.channel.type = 'CS'
        recording.channel.service_id = 333
        recording.genres = [{'major': 'アニメ・特撮', 'middle': '国内アニメ'}]
        recording.is_partially_recorded = False
        recording.duration = 1800.0
        recording.recorded_video.duration = 1807.0
        recording.recorded_video.cm_sections = []
        recording.episode_number = '1'
        self.assertEqual(BangumiClient.selectPlaybackEpisode(recording, 1199.9, 1807.0), (1, False, False))
        self.assertEqual(BangumiClient.selectPlaybackEpisode(recording, 1200.0, 1807.0), (1, False, True))
        # CM が存在しても、CS333 の通常枠は指定された 20 分ルールを使う。
        recording.recorded_video.cm_sections = [{'start_time': 1500.0, 'end_time': 1800.0}]
        self.assertEqual(BangumiClient.selectPlaybackEpisode(recording, 1200.0, 1807.0), (1, False, True))
        recording.duration = 10800.0
        for first in (1, 7):
            recording.episode_number = f'{first}-{first + 5}'
            for index in range(6):
                threshold = index * 1800 + 1200
                self.assertEqual(BangumiClient.selectPlaybackEpisode(recording, threshold - 0.1, 10807.0), (first + index, True, False))
                self.assertEqual(BangumiClient.selectPlaybackEpisode(recording, threshold, 10807.0), (first + index, True, True))
            self.assertEqual(BangumiClient.selectPlaybackEpisode(recording, 1800.0, 10807.0), (first + 1, True, False))
            self.assertEqual(BangumiClient.selectPlaybackEpisode(recording, 10807.0, 10807.0), (first + 5, True, True))
        for unknown in (None, '1・6', '0-6', '6-1', '1-1', '1-999'):
            recording.episode_number = unknown
            self.assertIsNone(BangumiClient.selectPlaybackEpisode(recording, 1200.0, 10807.0)[0])

    def test_atx_rule_requires_channel_animation_and_normal_complete_slots(self) -> None:
        """他局、実写・特撮、欠損、長編単話を CS333 の 20 分ルールへ巻き込まない。"""

        recording = MagicMock()
        recording.channel.type = 'CS'
        recording.channel.service_id = 333
        recording.genres = [{'major': 'アニメ・特撮', 'middle': '国内アニメ'}]
        recording.is_partially_recorded = False
        recording.duration = 1800.0
        recording.recorded_video.duration = 1800.0
        recording.recorded_video.cm_sections = []
        recording.episode_number = '1'
        for attribute, value in (('channel', None), ('genres', []), ('is_partially_recorded', True), ('duration', 3600.0)):
            original = getattr(recording, attribute)
            setattr(recording, attribute, value)
            self.assertEqual(BangumiClient.selectPlaybackEpisode(recording, 1200.0, 1800.0), (1, False, False))
            setattr(recording, attribute, original)
        recording.channel.service_id = 334
        self.assertEqual(BangumiClient.selectPlaybackEpisode(recording, 1200.0, 1800.0), (1, False, False))
        recording.channel.service_id = 333
        recording.genres = [{'major': 'アニメ・特撮', 'middle': '特撮'}]
        self.assertEqual(BangumiClient.selectPlaybackEpisode(recording, 1200.0, 1800.0), (1, False, False))


    def test_playback_completion_is_decided_at_ninety_percent(self) -> None:
        """30 分番組は 27 分到達時点から完了と判定する。"""

        self.assertFalse(BangumiClient.isPlaybackCompleted(1619.9, 1800.0, None))
        self.assertTrue(BangumiClient.isPlaybackCompleted(1620.0, 1800.0, None))


    def test_playback_completion_uses_three_minutes_before_last_cm(self) -> None:
        """最後の CM が 25 分開始なら、その 3 分前の 22 分から完了と判定する。"""

        cm_sections = [
            {'start_time': 600.0, 'end_time': 720.0},
            {'start_time': 1500.0, 'end_time': 1800.0},
        ]

        self.assertFalse(BangumiClient.isPlaybackCompleted(1319.9, 1800.0, cm_sections))
        self.assertTrue(BangumiClient.isPlaybackCompleted(1320.0, 1800.0, cm_sections))


    def test_short_sponsor_gap_is_merged_between_cm_sections(self) -> None:
        """CM に挟まれた 1 分未満のスポンサー表示は最後の CM 群へまとめる。"""

        cm_sections = [
            {'start_time': 1500.0, 'end_time': 1650.0},
            {'start_time': 1660.0, 'end_time': 1790.0},
        ]

        self.assertFalse(BangumiClient.isPlaybackCompleted(1319.9, 1800.0, cm_sections))
        self.assertTrue(BangumiClient.isPlaybackCompleted(1320.0, 1800.0, cm_sections))


    def test_one_minute_gap_keeps_cm_sections_separate(self) -> None:
        """CM 間がちょうど 1 分なら別の CM 群として扱う。"""

        cm_sections = [
            {'start_time': 1500.0, 'end_time': 1530.0},
            {'start_time': 1590.0, 'end_time': 1800.0},
        ]

        self.assertFalse(BangumiClient.isPlaybackCompleted(1409.9, 1800.0, cm_sections))
        self.assertTrue(BangumiClient.isPlaybackCompleted(1410.0, 1800.0, cm_sections))


class BangumiClientAsyncTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        BangumiClient._read_cache.clear()
        BangumiClient._read_errors.clear()
        BangumiClient._read_locks.clear()

    async def test_read_cache_coalesces_and_expires_without_sharing_auth(self) -> None:
        """並行要求をまとめ、期限・容量・認証境界・コピーを検証する。"""

        client = AsyncMock()
        response = MagicMock()
        response.json.return_value = {'type': 2}
        client.get.return_value = response
        url = 'https://api.bgm.tv/v0/subjects/1'
        with patch('app.utils.BangumiClient.monotonic', return_value=10):
            results = await asyncio.gather(*(
                BangumiClient._getCachedJSON(client, url, 'token') for _ in range(10)
            ))
            self.assertEqual(client.get.await_count, 1)
            results[0]['type'] = 6
            self.assertEqual((await BangumiClient._getCachedJSON(client, url, 'token'))['type'], 2)
            await BangumiClient._getCachedJSON(client, url, 'other-token')
            self.assertEqual(client.get.await_count, 2)
        with patch('app.utils.BangumiClient.monotonic', return_value=10 + BangumiClient.READ_CACHE_TTL_SECONDS):
            await BangumiClient._getCachedJSON(client, url, 'token')
            self.assertEqual(client.get.await_count, 3)
        with patch.object(BangumiClient, 'READ_CACHE_MAX_ENTRIES', 1):
            await BangumiClient._getCachedJSON(client, url + '2', 'token')
            self.assertEqual(len(BangumiClient._read_cache), 1)

    async def test_read_cache_retries_failures(self) -> None:
        """タイムアウト・429・404 は短時間共有し、期限後の取得で回復できる。"""

        for failure in (
            httpx.ConnectTimeout('timeout'),
            httpx.HTTPStatusError('limited', request=httpx.Request('GET', 'https://api.bgm.tv'),
                                  response=httpx.Response(429)),
            httpx.HTTPStatusError('missing', request=httpx.Request('GET', 'https://api.bgm.tv'),
                                  response=httpx.Response(404)),
        ):
            BangumiClient._read_cache.clear()
            BangumiClient._read_errors.clear()
            response = MagicMock()
            response.json.return_value = {'data': []}
            client = AsyncMock()
            client.get.side_effect = [failure, response]
            with patch('app.utils.BangumiClient.monotonic', return_value=10):
                with self.assertRaises(httpx.HTTPError):
                    await BangumiClient._getCachedJSON(client, 'https://api.bgm.tv/v0/episodes', 'token')
                with self.assertRaises(httpx.HTTPError):
                    await BangumiClient._getCachedJSON(client, 'https://api.bgm.tv/v0/episodes', 'token')
                self.assertEqual(client.get.await_count, 1)
            self.assertEqual(len(BangumiClient._read_cache), 0)
            with patch('app.utils.BangumiClient.monotonic', return_value=70):
                self.assertEqual(await BangumiClient._getCachedJSON(
                    client, 'https://api.bgm.tv/v0/episodes', 'token',
                ), {'data': []})
            self.assertEqual(client.get.await_count, 2)

    """Bangumi API を呼び出す前のローカル対象判定を検証する。"""

    async def test_existing_wrong_mapping_converges_to_explicit_sequel(self) -> None:
        """主 Series を変えず、第 13 話の既存誤照合を続編の通算 13 話へ更新する。"""

        series = MagicMock()
        series.bangumi_subject_id = 509355
        series.bangumi_subject_name = '野生のラスボスが現れた！'
        recording = MagicMock()
        recording.episode_number = '13'
        recording.bangumi_subject_id = 509355
        recording.bangumi_episode_id = 1559556
        recording.save = AsyncMock()
        response = MagicMock()
        response.json.return_value = [
            {'id': 616808, 'type': 2, 'relation': '续集', 'name': '野生のラスボスが現れた！第2期'},
            {'id': 123, 'type': 2, 'relation': '续集', 'name': '無関係の作品第2期'},
        ]
        empty_response = MagicMock()
        empty_response.json.return_value = []
        client = AsyncMock()
        client.__aenter__.return_value = client
        subject_response = MagicMock()
        subject_response.json.return_value = {'type': 2}
        client.get.side_effect = [subject_response, response, empty_response]
        cache = {
            509355: [{'id': 1559556, 'ep': 12, 'sort': 12, 'type': 0}],
            616808: [{'id': 1746074, 'ep': 1, 'sort': 13, 'type': 0}],
        }
        with patch('app.utils.BangumiClient.HTTPX_CLIENT', return_value=client):
            await BangumiClient.resolveRecordedEpisode(recording, series, 'token', cache)
        self.assertEqual((recording.bangumi_subject_id, recording.bangumi_episode_id), (616808, 1746074))
        self.assertEqual(series.bangumi_subject_id, 509355)
        recording.save.assert_awaited_once()

        # 再検証しても保存結果は同じで、同期元の古い ID には戻らない。
        client.get.side_effect = [subject_response, response, empty_response]
        with patch('app.utils.BangumiClient.HTTPX_CLIENT', return_value=client):
            await BangumiClient.resolveRecordedEpisode(recording, series, 'token', cache)
        recording.save.assert_awaited_once()

        # 同一通算話数の候補が複数あれば、以前の誤照合も含めて未照合に戻す。
        BangumiClient._read_cache.clear()
        response.json.return_value.append({
            'id': 616809, 'type': 2, 'relation': '续集', 'name': '野生のラスボスが現れた！第3期',
        })
        cache[616809] = [{'id': 1746099, 'ep': 1, 'sort': 13, 'type': 0}]
        client.get.side_effect = [subject_response, response, empty_response, empty_response]
        with patch('app.utils.BangumiClient.HTTPX_CLIENT', return_value=client):
            await BangumiClient.resolveRecordedEpisode(recording, series, 'token', cache)
        self.assertIsNone(recording.bangumi_episode_id)

    async def test_collection_api_is_not_called_without_eligible_series(self) -> None:
        """照合対象の Series がない環境ではコレクション一覧を取得しない。"""

        series_query: asyncio.Future[list[Any]] = asyncio.Future()
        series_query.set_result([])
        get_collection_subjects = AsyncMock()
        with (
            patch('app.utils.BangumiClient.Series.all', return_value=series_query),
            patch.object(BangumiClient, '_getCollectionSubjects', get_collection_subjects),
        ):
            matched_count = await BangumiClient.syncUserCollections(AsyncMock())

        self.assertEqual(matched_count, 0)
        get_collection_subjects.assert_not_awaited()


    async def test_collection_pages_include_anime_and_live_action_only(self) -> None:
        """アニメ・実写の視聴中・視聴済みを全ページから取得し、他の種別・コレクション状態は除外する。"""

        anime = {'id': 602733, 'type': 2, 'name': '才女のお世話'}
        live_action = {'id': 38652, 'type': 6, 'name': '帰ってきたウルトラマン'}
        first_response = MagicMock()
        first_response.json.return_value = {
            'total': 6,
            'data': [
                {'type': 3, 'subject': anime},
                {'type': 2, 'subject': {'id': 7, 'type': 1, 'name': '書籍'}},
                {'type': 1, 'subject': {'id': 8, 'type': 6, 'name': '未視聴'}},
            ],
        }
        second_response = MagicMock()
        second_response.json.return_value = {
            'total': 6,
            'data': [
                {'type': 2, 'subject': live_action},
                {'type': 3, 'subject': anime},
                {'type': 4, 'subject': {'id': 9, 'type': 6, 'name': '中断'}},
            ],
        }
        httpx_client = AsyncMock()
        httpx_client.get.side_effect = [first_response, second_response]
        httpx_client.__aenter__.return_value = httpx_client
        user = MagicMock()
        user.bangumi_user_name = 'test-user'
        user.decryptBangumiAccessToken.return_value = 'test-token'
        with patch('app.utils.BangumiClient.HTTPX_CLIENT', return_value=httpx_client):
            subjects = await BangumiClient._getCollectionSubjects(user)  # pyright: ignore[reportPrivateUsage]

        self.assertEqual(subjects, [anime, live_action])
        self.assertEqual(httpx_client.get.await_count, 2)
        for request, offset in zip(httpx_client.get.await_args_list, (0, 3), strict=True):
            self.assertNotIn('subject_type', request.kwargs['params'])
            self.assertEqual(request.kwargs['params']['offset'], offset)
            self.assertEqual(request.kwargs['headers']['Authorization'], 'Bearer test-token')


    async def test_live_action_series_reaches_existing_merge_pipeline(self) -> None:
        """特撮・連続ドラマ等を既存の統合経路へ渡し、同名アニメは実写候補から除外する。"""

        subject = {'id': 38652, 'type': 6, 'name': '帰ってきたウルトラマン', 'name_cn': ''}
        for major, middle in (
            ('アニメ・特撮', '特撮'),
            ('ドラマ', '国内ドラマ'),
            ('ドラマ', '海外ドラマ'),
            ('ドキュメンタリー・教養', '歴史・紀行'),
            ('バラエティ', 'トークバラエティ'),
            ('音楽', '国内ロック・ポップス'),
        ):
            with self.subTest(major=major, middle=middle):
                series = MagicMock()
                series.id = 238
                series.title = '帰ってきたウルトラマン 4Kリマスター版'
                series.genres = [schemas.Genre(major=major, middle=middle)]
                series.bangumi_subject_id = None
                series_query: asyncio.Future[list[Any]] = asyncio.Future()
                series_query.set_result([series])
                existence_query = MagicMock()
                existence_query.exists = AsyncMock(return_value=True)
                recorded_query = MagicMock()
                recorded_query.all = AsyncMock(return_value=[])
                user = MagicMock()
                user.decryptBangumiAccessToken.return_value = 'test-token'
                subjects = [subject]
                if major != 'アニメ・特撮':
                    subjects.append({**subject, 'id': 77, 'type': 2})
                merge = AsyncMock(return_value=series)
                with (
                    patch('app.utils.BangumiClient.Series.all', return_value=series_query),
                    patch('app.utils.BangumiClient.Series.filter', return_value=existence_query),
                    patch('app.utils.BangumiClient.Series.get_or_none', AsyncMock(return_value=series)),
                    patch.object(BangumiClient, '_getCollectionSubjects', AsyncMock(return_value=subjects)),
                    patch('app.utils.BangumiClient.SeriesMerger.mergeByBangumiSubject', merge),
                    patch('app.utils.BangumiClient.RecordedProgram.filter', return_value=recorded_query),
                ):
                    matched_count = await BangumiClient.syncUserCollections(user)

                self.assertEqual(matched_count, 1)
                merge.assert_awaited_once()
                self.assertEqual(merge.await_args.kwargs['subject_id'], 38652)
                self.assertEqual(series.title, '帰ってきたウルトラマン 4Kリマスター版')


    async def test_episode_failures_do_not_block_later_series_or_recordings(self) -> None:
        """作品照合を先に完了し、章取得・続編探索の失敗後も他の録画を処理する。"""

        for failure_stage in ('Fetch', 'Resolve'):
            with self.subTest(failure_stage=failure_stage):
                series_list = [MagicMock(), MagicMock()]
                subjects = []
                for series_id, series in enumerate(series_list, start=1):
                    series.id = series_id
                    series.title = f'作品{series_id}'
                    series.genres = [schemas.Genre(major='アニメ・特撮', middle='国内アニメ')]
                    series.bangumi_subject_id = series_id + 100
                    subjects.append({'id': series_id + 100, 'type': 2, 'name': series.title})
                series_query: asyncio.Future[list[Any]] = asyncio.Future()
                series_query.set_result(series_list)
                existence_query = MagicMock()
                existence_query.exists = AsyncMock(return_value=True)
                recordings = [MagicMock(), MagicMock(), MagicMock()]
                for video_id, recording in enumerate(recordings, start=10):
                    recording.id = video_id
                    recording.bangumi_subject_id = 900
                    recording.bangumi_episode_id = 901
                    recording.save = AsyncMock()
                recorded_query = MagicMock()
                recorded_query.all = AsyncMock(side_effect=[recordings[:2], recordings[2:]])
                user = MagicMock()
                user.id = 1
                user.decryptBangumiAccessToken.return_value = 'test-token'
                merge = AsyncMock(side_effect=series_list)
                timeout = httpx.ConnectTimeout('Bangumi connection timed out')

                async def Fetch(subject_id: int, access_token: str) -> list[dict[str, Any]]:
                    # 最初の外部章取得より前に、後続作品も照合済みでなければならない。
                    self.assertEqual(merge.await_count, 2)
                    if failure_stage == 'Fetch' and subject_id == 101:
                        raise timeout
                    return []

                resolve = AsyncMock(side_effect=[timeout, None, None] if failure_stage == 'Resolve' else None)
                with (
                    patch('app.utils.BangumiClient.Series.all', return_value=series_query),
                    patch('app.utils.BangumiClient.Series.filter', return_value=existence_query),
                    patch('app.utils.BangumiClient.Series.get_or_none', AsyncMock(side_effect=series_list)),
                    patch.object(BangumiClient, '_getCollectionSubjects', AsyncMock(return_value=subjects)),
                    patch('app.utils.BangumiClient.SeriesMerger.mergeByBangumiSubject', merge),
                    patch('app.utils.BangumiClient.RecordedProgram.filter', return_value=recorded_query),
                    patch.object(BangumiClient, '_getEpisodes', side_effect=Fetch),
                    patch.object(BangumiClient, 'resolveRecordedEpisode', resolve),
                    patch('app.utils.BangumiClient.logging.warning') as warning,
                ):
                    self.assertEqual(await BangumiClient.syncUserCollections(user), 2)

                self.assertEqual(resolve.await_count, 3 if failure_stage == 'Resolve' else 1)
                self.assertIs(resolve.await_args.args[0], recordings[2])
                warning.assert_called_once()
                self.assertIn('series_id: 1, subject_id: 101', warning.call_args.args[0])
                if failure_stage == 'Resolve':
                    self.assertIn('video_id: 10', warning.call_args.args[0])
                self.assertIs(warning.call_args.kwargs['exc_info'], timeout)
                self.assertEqual((recordings[0].bangumi_subject_id, recordings[0].bangumi_episode_id), (900, 901))
                recordings[0].save.assert_not_awaited()


    async def test_news_series_does_not_expand_matching_scope(self) -> None:
        """ニュースなど対象外の Series は、同名作品があっても取得・照合しない。"""

        series = MagicMock()
        series.genres = [schemas.Genre(major='ニュース・報道', middle='定時・総合')]
        series_query: asyncio.Future[list[Any]] = asyncio.Future()
        series_query.set_result([series])
        get_collection_subjects = AsyncMock()
        with (
            patch('app.utils.BangumiClient.Series.all', return_value=series_query),
            patch.object(BangumiClient, '_getCollectionSubjects', get_collection_subjects),
        ):
            matched_count = await BangumiClient.syncUserCollections(MagicMock())

        self.assertEqual(matched_count, 0)
        get_collection_subjects.assert_not_awaited()


    async def test_nsfw_episode_request_uses_bearer_token(self) -> None:
        """NSFW 作品の episode 取得にも連携済みユーザーの Bearer token を渡す。"""

        response = MagicMock()
        response.status_code = 404
        response.raise_for_status.side_effect = httpx.HTTPStatusError(
            'missing', request=httpx.Request('GET', 'https://api.bgm.tv/v0/episodes'),
            response=httpx.Response(404),
        )
        httpx_client = AsyncMock()
        httpx_client.get.return_value = response
        httpx_client.__aenter__.return_value = httpx_client
        httpx_client.__aexit__.return_value = None
        with patch('app.utils.BangumiClient.HTTPX_CLIENT', return_value=httpx_client):
            episodes = await BangumiClient._getEpisodes(295001, 'test-token')  # pyright: ignore[reportPrivateUsage]

        self.assertEqual(episodes, [])
        self.assertEqual(
            httpx_client.get.await_args.kwargs['headers']['Authorization'],
            'Bearer test-token',
        )
        response.raise_for_status.assert_called_once()


if __name__ == '__main__':
    unittest.main()
