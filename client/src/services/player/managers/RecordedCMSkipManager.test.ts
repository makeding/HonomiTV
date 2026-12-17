import { describe, expect, it } from 'vitest';

import RecordedCMSkipManager from '@/services/player/managers/RecordedCMSkipManager';


describe('RecordedCMSkipManager.getCMSeekbarSegments', () => {
    it('normalizes, clamps, merges overlapping sections, and computes seekbar percentages', () => {
        const segments = RecordedCMSkipManager.getCMSeekbarSegments([
            {start_time: 60, end_time: 90},
            {start_time: 80, end_time: 100},
            {start_time: -10, end_time: 20},
            {start_time: 180, end_time: 250},
            {start_time: 120, end_time: 120},
        ], 200);

        expect(segments).toEqual([
            {start_time: 0, end_time: 20, left_percent: 0, width_percent: 10},
            {start_time: 60, end_time: 100, left_percent: 30, width_percent: 20},
            {start_time: 180, end_time: 200, left_percent: 90, width_percent: 10},
        ]);
    });

    it('returns an empty array for invalid duration or empty cm_sections', () => {
        expect(RecordedCMSkipManager.getCMSeekbarSegments(null, 200)).toEqual([]);
        expect(RecordedCMSkipManager.getCMSeekbarSegments([{start_time: 10, end_time: 20}], 0)).toEqual([]);
        expect(RecordedCMSkipManager.getCMSeekbarSegments([{start_time: 10, end_time: 20}], NaN)).toEqual([]);
    });
});
