import type { VisualizerBackgroundConfig } from '../backgrounds/definition';
import type { VisualizerSharedProps } from '../definition';
import type { VisualizerTuningBundle } from '../tuningRegistry';
import skylineTuning from './tuning';
import type { SkylineTuning } from './types';

// 天际的背景判断：播放页透明时透出桌面，样式预览的透明标记不改变黑底模式。
export const skylineSeesThrough = (tuning: SkylineTuning, background: VisualizerBackgroundConfig | undefined, isPreview = false) => (
    tuning.backdrop === 'folia' || (!isPreview && Boolean(background?.transparent))
);

export const skylineBackgroundConfig = (props: VisualizerSharedProps): VisualizerBackgroundConfig | undefined => (
    skylineSeesThrough(skylineTuning.read(props.visualizerTunings), props.background, props.isPreviewMode)
        ? props.background
        : { ...props.background, transparent: true }
);

// 播放页透明由 beatClockTargets 自行处理，这里只判断用户选择的背景。
export const skylineShowsBackground = (tunings: VisualizerTuningBundle) => (
    skylineSeesThrough(skylineTuning.read(tunings), undefined)
);
