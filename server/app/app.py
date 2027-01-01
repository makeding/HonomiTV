
import asyncio
import atexit
import mimetypes
from pathlib import Path

import tortoise.contrib.fastapi
import tortoise.log
from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app import logging
from app.config import Config, LoadConfig
from app.constants import (
    CLIENT_DIR,
    DATABASE_CONFIG,
    QUALITY,
    VERSION,
)
from app.metadata.BackgroundWorker import Periodic, background_worker
from app.metadata.CaptureScanTask import CaptureScanTask
from app.models.Channel import Channel
from app.models.Program import Program
from app.routers import (
    BangumiRouter,
    BlueskyRouter,
    CapturesRouter,
    ChannelsRouter,
    DataBroadcastingRouter,
    HonoLinkRouter,
    LiveStreamsRouter,
    MaintenanceRouter,
    NiconicoRouter,
    ProgramsRouter,
    RecordingPresetsRouter,
    RemoteControlRouter,
    ReservationConditionsRouter,
    ReservationsRouter,
    SeriesRouter,
    SettingsRouter,
    TwitterRouter,
    UsersRouter,
    VersionRouter,
    VideosRouter,
    VideoStreamsRouter,
)
from app.streams.LiveStream import LiveStream
from app.utils import HonoLink
from app.utils.edcb.EDCBTuner import EDCBTuner
from app.utils.EventLoopBlockDetector import (
    StartEventLoopBlockDetector,
    StopEventLoopBlockDetector,
)
from app.utils.JellyfinClient import JellyfinClient
from app.utils.ServerDiscovery import ServerDiscovery
from app.utils.TorneClient import TorneClient


# もし Config() の実行時に AssertionError が発生した場合は、LoadConfig() を実行してサーバー設定データをロードする
## 自動リロードモードでは app.py がサーバープロセスのエントリーポイントになるため、
## サーバープロセス上にサーバー設定データがロードされていない状態になる
try:
    CONFIG = Config()
except AssertionError:
    # バリデーションは既にサーバー起動時に行われているためスキップする
    CONFIG = LoadConfig(bypass_validation=True)

# FastAPI を初期化
app = FastAPI(
    title = 'KonomiTV',
    description = 'KonomiTV: Kept Organized, Notably Optimized, Modern Interface TV media server',
    version = VERSION,
    openapi_url = '/api/openapi.json',
    docs_url = '/api/docs',
    redoc_url = '/api/redoc',
)

# ルーターの追加
app.include_router(ChannelsRouter.router)
app.include_router(ProgramsRouter.router)
app.include_router(VideosRouter.router)
app.include_router(SeriesRouter.router)
app.include_router(LiveStreamsRouter.router)
app.include_router(VideoStreamsRouter.router)
app.include_router(ReservationsRouter.router)
app.include_router(ReservationConditionsRouter.router)
app.include_router(RecordingPresetsRouter.router)
app.include_router(RemoteControlRouter.router)
app.include_router(CapturesRouter.router)
app.include_router(DataBroadcastingRouter.router)
app.include_router(NiconicoRouter.router)
app.include_router(BangumiRouter.router)
app.include_router(TwitterRouter.router)
app.include_router(BlueskyRouter.router)
app.include_router(UsersRouter.router)
app.include_router(HonoLinkRouter.router)
app.include_router(SettingsRouter.router)
app.include_router(MaintenanceRouter.router)
app.include_router(VersionRouter.router)

# CORS の設定
## 開発環境では全てのオリジンからのリクエストを許可
## 本番環境では app.konomi.tv 以外のオリジンからのリクエストを拒否
CORS_ORIGINS = ['*'] if CONFIG.general.debug is True else ['https://app.konomi.tv']
app.add_middleware(
    CORSMiddleware,
    allow_origins = CORS_ORIGINS,
    # すべての HTTP メソッドと HTTP ヘッダーを許可
    allow_methods = ['*'],
    allow_headers = ['*'],
    # 録画 TS の直接再生でクライアントが Range 応答の開始位置と総ファイルサイズを検証するため必要なヘッダーを許可
    expose_headers = ['Accept-Ranges', 'Content-Length', 'Content-Range', 'ETag', 'Last-Modified', 'X-Channel-Source-Errors'],
    allow_credentials = True,
)

# 拡張子と MIME タイプの対照表を上書きする
## StaticFiles の内部動作は mimetypes.guess_type() の挙動に応じて変化する
## 一部 Windows 環境では mimetypes.guess_type() が正しく機能しないため、明示的に指定しておく
for suffix, mime_type in [
    ('.css', 'text/css'),
    ('.html', 'text/html'),
    ('.ico', 'image/x-icon'),
    ('.js', 'application/javascript'),
    ('.json', 'application/json'),
    ('.map', 'application/json'),
    ]:
    guess = mimetypes.guess_type(f'foo{suffix}')[0]
    if guess != mime_type:
        mimetypes.add_type(mime_type, suffix)

# 静的ファイルの配信
app.mount('/assets', StaticFiles(directory=CLIENT_DIR / 'assets', html=True))

# ルート以下のルーティング (同期ファイル I/O を伴うため同期関数として実装している)
# ファイルが存在すればそのまま配信し、ファイルが存在しなければ index.html を返す
@app.get('/{file:path}', include_in_schema=False)
def Root(file: str):

    # ディレクトリトラバーサル対策のためのチェック
    ## ref: https://stackoverflow.com/a/45190125/17124142
    try:
        CLIENT_DIR.joinpath(Path(file)).resolve().relative_to(CLIENT_DIR.resolve())
    except ValueError:
        # URL に指定されたファイルパスが CLIENT_DIR の外側のフォルダを指している場合は、
        # ファイルが存在するかに関わらず一律で index.html を返す
        return FileResponse(CLIENT_DIR / 'index.html', media_type='text/html')

    # ファイルが存在する場合のみそのまま配信
    filepath = CLIENT_DIR / file
    if filepath.is_file():
        # 拡張子から MIME タイプを判定
        if filepath.suffix in ['.css', '.html', '.ico', '.js', '.json', '.map']:
            mime = mimetypes.guess_type(f'foo{filepath.suffix}')[0] or 'text/plain'
        else:
            mime = 'text/plain'
        return FileResponse(filepath, media_type=mime)

    # デフォルトドキュメント (index.html)
    # URL の末尾にスラッシュがついている場合のみ
    elif (filepath / 'index.html').is_file() and (file == '' or file[-1] == '/'):
        return FileResponse(filepath / 'index.html', media_type='text/html')

    # 存在しない静的ファイルが指定された場合
    else:
        if (file.startswith('api/') or file.startswith('local/') or
            file == 'data-broadcast' or file.startswith('data-broadcast/')):
            # API・オフライン動画の仮想 URL・ARIB データ放送用 VFS は SPA の管理外なので、404 Not Found を返す。
            # /data-broadcast/ を index.html へ fallback させると、VFS Worker がリソースを
            # 解決できなかった際に KonomiTV 本体がデータ放送 iframe 内で起動してしまう。
            return JSONResponse({'detail': 'Not Found'}, status_code = status.HTTP_404_NOT_FOUND)
        else:
            # パスに api/ が前方一致で含まれていなければ、index.html を返す
            return FileResponse(CLIENT_DIR / 'index.html', media_type='text/html')

def GetCORSHeadersForExceptionHandler(request: Request) -> dict[str, str]:
    """
    例外ハンドラ用の CORS ヘッダーを生成する。
    Starlette のミドルウェアスタックは ServerErrorMiddleware → CORSMiddleware → ExceptionMiddleware の順で構築される。
    @app.exception_handler() で登録したハンドラは ExceptionMiddleware で処理されるため、
    通常は CORSMiddleware の send ラッパーを通り CORS ヘッダーが付与される。
    ただし、ExceptionMiddleware で処理しきれない例外が ServerErrorMiddleware まで到達した場合、
    CORSMiddleware がバイパスされ CORS ヘッダーが欠落する。
    この関数はその防御策として、例外ハンドラ内で明示的に CORS ヘッダーを付与する。
    ref: https://github.com/fastapi/fastapi/discussions/8027
    ref: https://github.com/encode/starlette/discussions/2876

    Args:
        request: FastAPI の Request オブジェクト

    Returns:
        CORS ヘッダーを含む辞書。Origin が許可されていない場合は空の辞書を返す。
    """

    # リクエストの Origin ヘッダーを取得
    origin = request.headers.get('Origin')
    # CORS ヘッダーを設定
    cors_header = ''
    if origin is not None:
        # 開発環境では全てのオリジンからのリクエストを許可
        ## allow_credentials=True と Access-Control-Allow-Origin: * の組み合わせは
        ## ブラウザにブロックされるため、リクエスト元の Origin をそのままエコーバックする
        if CONFIG.general.debug is True:
            cors_header = origin
        # 本番環境では、Origin が許可されたオリジンに含まれている場合のみその Origin を返す
        elif origin in CORS_ORIGINS:
            cors_header = origin

    return {'Access-Control-Allow-Origin': cors_header} if cors_header else {}

# Internal Server Error のハンドリング
@app.exception_handler(Exception)
async def ExceptionHandler(request: Request, exc: Exception):
    return JSONResponse(
        {'detail': f'Oops! {type(exc).__name__} did something. There goes a rainbow...'},
        status_code = status.HTTP_500_INTERNAL_SERVER_ERROR,
        headers = GetCORSHeadersForExceptionHandler(request),
    )

# Tortoise ORM の初期化
## Tortoise ORM が利用するロガーを Uvicorn のロガーに差し替える
## ref: https://github.com/tortoise/tortoise-orm/issues/529
tortoise.log.logger = logging.logger
tortoise.log.db_client_logger = logging.logger
## Tortoise ORM を FastAPI に登録する
## ref: https://tortoise-orm.readthedocs.io/en/latest/contrib/fastapi.html
tortoise.contrib.fastapi.register_tortoise(
    app = app,
    config = DATABASE_CONFIG,
    generate_schemas = True,
    # Tortoise ORM の例外ハンドラ (DoesNotExist → 404, IntegrityError → 422) は登録しない
    ## これらのハンドラは CORS ヘッダーを付与しないため、ブラウザがエラーレスポンスをブロックする可能性がある
    ## Tortoise ORM の例外がルーターから漏れ出すこと自体がアプリのバグなので、
    ## @app.exception_handler(Exception) で 500 として処理すれば十分
    add_exception_handlers = False,
)

# サーバーの起動時に実行する
session_tasks: set[asyncio.Task[None]] = set()
capture_scan_task: CaptureScanTask | None = None
discovery_transport: asyncio.DatagramTransport | None = None
@app.on_event('startup')
async def StartServerDiscovery():
    global discovery_transport
    discovery_transport, _ = await asyncio.get_running_loop().create_datagram_endpoint(
        lambda: ServerDiscovery(CONFIG.server.port), local_addr=('0.0.0.0', 7358), allow_broadcast=True,
    )

@app.on_event('startup')
async def Startup():
    global capture_scan_task

    await HonoLink.RestoreBindings(app)

    # チャンネル情報を更新
    await Channel.update()

    # ニコニコ実況関連のステータスを更新
    await Channel.updateJikkyoStatus()

    # 番組情報を更新
    await Program.update()

    # 全てのチャンネル&品質のライブストリームを初期化する
    for channel in await Channel.filter(is_watchable=True).order_by('channel_number'):
        # 映像チャンネルのみ、放送 TS を直接出力するオリジナル画質を用意する
        # ラジオチャンネル (=放送大学ラジオのみ) は映像自体が存在しないため、音声のみエンコードして出力する
        if channel.is_radiochannel is False:
            LiveStream(channel.display_channel_id, 'original')
        for quality in QUALITY:
            LiveStream(channel.display_channel_id, quality)

    # 録画の監視・同期、手動操作と定期更新は専用のワーカーで実行する。
    await background_worker.start()

    # キャプチャの監視はアップロード・削除と同じパスロックを共有する。
    capture_scan_task = CaptureScanTask()
    await capture_scan_task.start()

    # HTTP プロセスにだけ存在するセッションと番組表のキャッシュを更新する。
    session_tasks.add(asyncio.create_task(Periodic(JellyfinClient.collect_expired_playbacks, 30, 30)))
    session_tasks.add(asyncio.create_task(Periodic(TorneClient.updateToruCounts, 3 * 60 * 60, 0)))
    StartEventLoopBlockDetector()


# サーバーの終了時に実行する
cleanup = False
@app.on_event('shutdown')
async def Shutdown():

    # 2度呼ばれないように
    global cleanup
    if cleanup is True:
        return
    cleanup = True
    await HonoLink.StopAll()

    global discovery_transport
    if discovery_transport is not None:
        discovery_transport.close()
        discovery_transport = None

    # 意図したシャットダウン待機をイベントループ停止として記録しないよう、他の終了処理より先に監視を止める。
    await StopEventLoopBlockDetector()

    # 全てのライブストリームを終了する
    for live_stream in LiveStream.getAllLiveStreams():
        live_stream.setStatus('Offline', 'ライブストリームは Offline です。', True)

    # 全てのチューナーインスタンスを終了する (EDCB バックエンドのみ)
    if CONFIG.general.backend == 'EDCB':
        await EDCBTuner.closeAll()

    # 録画とキャプチャの走査・監視タスクを停止
    global capture_scan_task
    if capture_scan_task is not None:
        await capture_scan_task.stop()
        capture_scan_task = None
    for task in session_tasks:
        task.cancel()
    await asyncio.gather(*session_tasks, return_exceptions=True)
    session_tasks.clear()
    await background_worker.stop()


    # 非同期タスクの終了処理が完全に終わるよう、もう少しだけ待つ
    # この待機を省略すると LiveEncodingTask などの終了前に Tortoise ORM の DB 接続が閉じられ、エラートレースバックが出力される
    await asyncio.sleep(0.5)

# shutdown イベントが発火しない場合も想定し、アプリケーションの終了時に Shutdown() が確実に呼ばれるように
# atexit は同期関数しか実行できないので、終了時に asyncio.run() でくるむ
## asyncio.run(Shutdown()) を直接 register() に渡すと登録時点で coroutine オブジェクトが作られ、
## ProcessPoolExecutor の fork 子プロセス終了時に未 await の coroutine として警告が出る
def RunShutdownAtExit() -> None:
    """
    atexit からサーバー終了処理を実行する

    Returns:
        None
    """

    asyncio.run(Shutdown())

atexit.register(RunShutdownAtExit)
