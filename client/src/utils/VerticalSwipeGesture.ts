/**
 * モバイル・タッチ操作向けの垂直ドラッグ/スワイプ計算ユーティリティ。
 *
 * Apple Fluid Interfaces の慣性予測とラバーバンド減衰をベースに、
 * 10px のヒステリシスで通常タップ・横スワイプ（シークバー等）と干渉せず、
 * 1:1 追従のミニプレイヤー縮小/展開/終了ジェスチャーを実現する。
 */

export interface SwipeSample {
    y: number;
    time: number;
}

export interface VerticalSwipeDecisionOptions {
    offsetY: number;
    velocityY: number;
    direction: 'down' | 'up';
    distanceThreshold?: number;
    velocityThreshold?: number;
    projectedThreshold?: number;
}

/**
 * リリース時の初速から到達予定オフセットを予測する (指数減衰モデル)。
 * @param velocityPxPerSec 縦方向の速度 (px/s)
 * @param decelerationRate 減衰率 (0.992 前後でスワイプ向けの素直な反応になる)
 */
export function projectMomentum(velocityPxPerSec: number, decelerationRate = 0.992): number {
    return (velocityPxPerSec / 1000) * decelerationRate / (1 - decelerationRate);
}

/**
 * 境界を超えたドラッグ量にラバーバンド抵抗を掛ける。
 */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
    if (overshoot === 0 || dimension <= 0) return 0;
    return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/**
 * 直近のポインター移動サンプル群からリリース直前の垂直速度 (px/s) を算出する。
 */
export function computeReleaseVelocityY(samples: readonly SwipeSample[]): number {
    if (samples.length < 2) return 0;
    const last = samples[samples.length - 1];
    // 直近 100ms 以内で最も古いサンプルを基準にして指先のノイズをならす
    let baseline = samples[0];
    for (let index = samples.length - 2; index >= 0; index -= 1) {
        baseline = samples[index];
        if (last.time - baseline.time >= 60) {
            break;
        }
    }
    const dt = last.time - baseline.time;
    if (dt <= 0) return 0;
    return ((last.y - baseline.y) / dt) * 1000;
}

/**
 * ドラッグ距離とリリース速度の双方から、ジェスチャーを確定すべきかを判定する。
 * 逆方向へ強く引き戻した場合は距離が閾値を超えていてもキャンセル扱いにする。
 */
export function shouldCommitVerticalSwipe(options: VerticalSwipeDecisionOptions): boolean {
    const distanceThreshold = options.distanceThreshold ?? 88;
    const velocityThreshold = options.velocityThreshold ?? 420;
    const projectedThreshold = options.projectedThreshold ?? 140;

    const sign = options.direction === 'down' ? 1 : -1;
    const signedOffset = options.offsetY * sign;
    const signedVelocity = options.velocityY * sign;

    // 逆方向へ明確に戻しているときはキャンセル
    if (signedVelocity < -140) return false;
    if (signedOffset <= 12) return false;

    const projected = signedOffset + projectMomentum(Math.max(0, signedVelocity));
    return signedOffset >= distanceThreshold ||
        (signedVelocity >= velocityThreshold && signedOffset >= 24) ||
        projected >= projectedThreshold;
}

const DEFAULT_IGNORED_SELECTOR = [
    'button',
    'a',
    'input',
    'textarea',
    'select',
    '[role="slider"]',
    '.dplayer-bar-wrap',
    '.dplayer-volume-bar-wrap',
    '.dplayer-setting-box',
    '.dplayer-comment-box',
    '.dplayer-comment-setting-box',
].join(', ');

export function isSwipeIgnoredTarget(target: EventTarget | null, extraSelector?: string): boolean {
    if (!(target instanceof Element)) return false;
    if (target.closest(DEFAULT_IGNORED_SELECTOR) !== null) return true;
    if (extraSelector && target.closest(extraSelector) !== null) return true;
    return false;
}

export function prefersReducedMotion(): boolean {
    return typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
