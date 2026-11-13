import { describe, expect, it } from 'vitest';
import type { VisualizerSharedProps } from '@/components/visualizer/definition';
import type { VisualizerTuningBundle } from '@/components/visualizer/tuningRegistry';
import { skylineBackgroundConfig, skylineSeesThrough, skylineShowsBackground } from '@/components/visualizer/skyline/skylineBackdrop';
import { DEFAULT_SKYLINE_TUNING } from '@/components/visualizer/skyline/types';

// 天际背景选择、播放页透明和样式预览的契约。
describe('skyline backdrop', () => {
    const skyline = DEFAULT_SKYLINE_TUNING;
    const folia = { ...skyline, backdrop: 'folia' as const };
    const background = { transparent: false };
    const transparent = { transparent: true };
    const props = (tuning: typeof skyline, isPreviewMode = false, pageBackground = background) => ({
        visualizerTunings: { skyline: tuning },
        background: pageBackground,
        isPreviewMode,
    }) as unknown as VisualizerSharedProps;
    const bundle = (tuning: typeof skyline) => ({ skyline: tuning }) as unknown as VisualizerTuningBundle;

    it('uses the selected background and reports whether its effects are visible', () => {
        expect(skylineBackgroundConfig(props(skyline))).toEqual({ transparent: true });
        expect(skylineShowsBackground(bundle(skyline))).toBe(false);
        expect(skylineBackgroundConfig(props(folia))).toBe(background);
        expect(skylineShowsBackground(bundle(folia))).toBe(true);
    });

    it('treats page transparency separately from preview transparency', () => {
        expect(skylineSeesThrough(skyline, transparent)).toBe(true);
        expect(skylineBackgroundConfig(props(skyline, false, transparent))).toBe(transparent);
        expect(skylineSeesThrough(skyline, transparent, true)).toBe(false);
        expect(skylineBackgroundConfig(props(skyline, true, transparent))).toEqual({ transparent: true });
        expect(skylineSeesThrough(folia, transparent, true)).toBe(true);
        expect(skylineBackgroundConfig(props(folia, true, transparent))).toBe(transparent);
    });
});
