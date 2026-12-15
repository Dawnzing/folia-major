import { describe, expect, it } from 'vitest';
import { motionValue } from 'framer-motion';
import type { VisualizerSongHandoff } from '@/components/visualizer/definition';
import { getVisualizerRegistryEntry } from '@/components/visualizer/registry';
import { resolveSkylineSongView, skylineShowsIncoming, type SkylineSongView } from '@/components/visualizer/skyline/skylineSongHandoff';
import {
    resolveSkylineSubtitles,
    skylineBottomLayout,
    skylineSubtitleRoles,
    skylineSubtitleRows,
} from '@/components/visualizer/skyline/skylineSubtitles';
import skylineTuning from '@/components/visualizer/skyline/tuning';
import en from '@/i18n/locales/en';
import idLocale from '@/i18n/locales/in';
import vi from '@/i18n/locales/vi';
import zhCN from '@/i18n/locales/zh-CN';
import type { Theme } from '@/types';

// test/unit/visualizer/skylineSubtitles.test.ts
// 天际「主歌词下方显示译文」（显示哪几种、每句几行、底部字幕让出哪些行）与混音过渡里画哪一首。

const line = (text: string, extra: { translation?: string; romanization?: string } = {}) => ({ text, ...extra });

describe('skylineSubtitleRoles', () => {
    it('follows the translation / romanization rows of the bottom subtitle layout, in order', () => {
        expect(skylineSubtitleRoles('translation')).toEqual(['translation']);
        expect(skylineSubtitleRoles('romanization')).toEqual(['romanization']);
        expect(skylineSubtitleRoles('current+romanization+translation')).toEqual(['romanization', 'translation']);
        expect(skylineSubtitleRoles('translation+next|only')).toEqual(['translation']);
    });

    it('falls back to the translation when the layout shows neither', () => {
        expect(skylineSubtitleRoles('current')).toEqual(['translation']);
        expect(skylineSubtitleRoles('current+next')).toEqual(['translation']);
    });
});

describe('skylineSubtitleRows', () => {
    it('keeps the readable rows that differ from the lyric and from each other', () => {
        const l = line('神のまにまに', { translation: '随神意而行', romanization: 'kami no manimani' });
        expect(skylineSubtitleRows(l, l.text, ['romanization', 'translation'])).toEqual(['kami no manimani', '随神意而行']);
    });

    it('drops placeholders, copies of the lyric and duplicates', () => {
        expect(skylineSubtitleRows(line('Hello', { translation: '//' }), 'Hello', ['translation'])).toEqual([]);
        expect(skylineSubtitleRows(line('Hello', { romanization: 'Hello' }), 'Hello', ['romanization'])).toEqual([]);
        expect(skylineSubtitleRows(line('A', { translation: 'x', romanization: 'x' }), 'A', ['translation', 'romanization'])).toEqual(['x']);
    });
});

describe('resolveSkylineSubtitles', () => {
    const lines = [line('一', { translation: 'one' }), line('二'), line('三', { translation: 'three' })];

    it('gives one row list per line when the slot shows the translation', () => {
        expect(resolveSkylineSubtitles(lines, 'subtitle', 'translation', false)).toEqual([['one'], [], ['three']]);
    });

    it('is null for the next-line slot, a hidden subtitle, or a song without any translation', () => {
        expect(resolveSkylineSubtitles(lines, 'next', 'translation', false)).toBeNull();
        expect(resolveSkylineSubtitles(lines, 'subtitle', 'translation', true)).toBeNull();
        expect(resolveSkylineSubtitles([line('一'), line('二')], 'subtitle', 'translation', false)).toBeNull();
    });
});

describe('skylineBottomLayout', () => {
    it('removes the rows moved under the lyric and shows only what is left', () => {
        expect(skylineBottomLayout('current+translation')).toBe('current|only');
        expect(skylineBottomLayout('current+romanization+next')).toBe('current+next|only');
    });

    it('is null when nothing is left to show at the bottom', () => {
        expect(skylineBottomLayout('translation')).toBeNull();
        expect(skylineBottomLayout('romanization+translation')).toBeNull();
        expect(skylineBottomLayout('translation+next')).toBeNull();
    });
});

describe('skyline previewSlot tuning', () => {
    it('defaults to the next line and only accepts the two slots', () => {
        const read = (stored: object) => skylineTuning.storage?.read(stored)?.previewSlot;
        expect(read({})).toBe('next');
        expect(read({ previewSlot: 'subtitle' })).toBe('subtitle');
        expect(read({ previewSlot: 'bogus' })).toBe('next');
    });

    it('has its labels in every locale', () => {
        for (const locale of [en, zhCN, idLocale, vi]) {
            const options = (locale as { options: Record<string, string> }).options;
            for (const key of ['skylinePreviewSlot', 'skylinePreviewSlotNext', 'skylinePreviewSlotSubtitle', 'skylinePreviewSlotHint', 'reduceMotionSkyline', 'reduceMotionSkylineDesc']) {
                expect(options[key], key).toBeTruthy();
            }
        }
    });
});

describe('skyline song hand-off', () => {
    const theme = (accentColor: string) => ({ accentColor }) as Theme;
    const shown: SkylineSongView = {
        songTitle: 'Old',
        songArtist: 'A',
        coverUrl: 'old.jpg',
        lines: [],
        currentTime: motionValue(100),
        currentLineIndex: 12,
        theme: theme('#111111'),
    };
    const handoff: VisualizerSongHandoff = {
        progress: motionValue(0.6),
        seed: 'new',
        songTitle: 'New',
        songArtist: 'B',
        coverUrl: 'new.jpg',
        theme: theme('#222222'),
        lines: [],
        currentTime: motionValue(1),
        currentLineIndex: -1,
    };

    it('switches at the audio crossover', () => {
        expect(skylineShowsIncoming(0.49)).toBe(false);
        expect(skylineShowsIncoming(0.5)).toBe(true);
    });

    it('shows the song on screen before the crossover and the incoming one after', () => {
        expect(resolveSkylineSongView(shown, null, true)).toBe(shown);
        expect(resolveSkylineSongView(shown, handoff, false)).toBe(shown);
        const incoming = resolveSkylineSongView(shown, handoff, true);
        expect(incoming.songTitle).toBe('New');
        expect(incoming.coverUrl).toBe('new.jpg');
        expect(incoming.currentTime).toBe(handoff.currentTime);
        expect(incoming.theme.accentColor).toBe('#222222');
    });

    it('is declared by the style, so the renderer feeds it the hand-off', () => {
        expect(getVisualizerRegistryEntry('skyline').followsSongHandoff).toBe(true);
    });
});
