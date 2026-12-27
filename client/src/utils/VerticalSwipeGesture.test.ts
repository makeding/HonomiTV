import { describe, expect, it } from 'vitest';

import {
    computeReleaseVelocityY,
    isSwipeIgnoredTarget,
    projectMomentum,
    rubberband,
    shouldCommitVerticalSwipe,
} from '@/utils/VerticalSwipeGesture';

describe('VerticalSwipeGesture', () => {
    it('projects momentum in the velocity direction', () => {
        expect(projectMomentum(500)).toBeGreaterThan(50);
        expect(projectMomentum(-500)).toBeLessThan(-50);
        expect(projectMomentum(0)).toBe(0);
    });

    it('applies progressive rubberband resistance', () => {
        const small = rubberband(20, 200);
        const large = rubberband(200, 200);
        expect(small).toBeGreaterThan(0);
        expect(small).toBeLessThan(20);
        expect(large).toBeGreaterThan(small);
        expect(large).toBeLessThan(200);
    });

    it('computes release velocity from recent samples', () => {
        const velocity = computeReleaseVelocityY([
            { y: 100, time: 0 },
            { y: 140, time: 50 },
            { y: 200, time: 100 },
        ]);
        expect(velocity).toBeCloseTo(1000, 1);
    });

    it('commits downward swipe on sufficient distance or fast flick, and cancels when pulled back up', () => {
        expect(shouldCommitVerticalSwipe({ offsetY: 96, velocityY: 50, direction: 'down' })).toBe(true);
        expect(shouldCommitVerticalSwipe({ offsetY: 32, velocityY: 520, direction: 'down' })).toBe(true);
        expect(shouldCommitVerticalSwipe({ offsetY: 40, velocityY: 40, direction: 'down' })).toBe(false);
        // Dragged down far, then reversed strongly upward -> cancel
        expect(shouldCommitVerticalSwipe({ offsetY: 110, velocityY: -300, direction: 'down' })).toBe(false);
    });

    it('commits upward swipe on sufficient distance or fast upward flick', () => {
        expect(shouldCommitVerticalSwipe({ offsetY: -50, velocityY: -20, direction: 'up', distanceThreshold: 44 })).toBe(true);
        expect(shouldCommitVerticalSwipe({ offsetY: -28, velocityY: -450, direction: 'up', distanceThreshold: 44, velocityThreshold: 360 })).toBe(true);
        expect(shouldCommitVerticalSwipe({ offsetY: -18, velocityY: -40, direction: 'up', distanceThreshold: 44 })).toBe(false);
    });

    it('ignores interactive controls and seekbars', () => {
        const button = document.createElement('button');
        const span = document.createElement('span');
        button.appendChild(span);
        const seekbar = document.createElement('div');
        seekbar.className = 'dplayer-bar-wrap';
        const videoArea = document.createElement('div');
        videoArea.className = 'watch-player';

        expect(isSwipeIgnoredTarget(span)).toBe(true);
        expect(isSwipeIgnoredTarget(seekbar)).toBe(true);
        expect(isSwipeIgnoredTarget(videoArea)).toBe(false);
    });
});
