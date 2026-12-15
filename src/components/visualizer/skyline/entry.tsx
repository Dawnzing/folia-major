import React from 'react';
import { Image as ImageIcon, Sparkles } from 'lucide-react';
import { BEAT_EFFECT_IDS } from '../../../services/beatFx/beatEffects';
import { QuickControlToggle } from '../../shared/QuickControlChip';
import { defineVisualizer, type VisualizerQuickControlsProps } from '../definition';
import SkylineSettingsPanel from './SkylineSettingsPanel';
import { skylineBackgroundConfig, skylineShowsBackground } from './skylineBackdrop';
import type { SkylineTuning } from './types';

const VisualizerSkyline = React.lazy(() => import('./VisualizerSkyline'));

// src/components/visualizer/skyline/entry.tsx
// Registers 天际: 车载天际屏风格的歌词——中间逐字填色的当前句，两侧随换句推进的 3D 词云。
export default defineVisualizer({
    mode: 'skyline',
    order: 135,
    labelKey: 'ui.visualizerSkyline',
    labelFallback: '天际',
    previewSeed: 'skyline',
    previewStartOffset: 0,
    // 天际：中间一行，两侧散落的小词
    glyph: (
        <>
            <path d="M8 12h8" />
            <path d="M2.5 9.5h3M3.5 14.5h2.5M18 9.5h3.5M18.5 14.5h2" opacity="0.45" />
        </>
    ),
    command: {
        title: 'Visualizer: Skyline',
        description: 'Switch to the Skyline visualizer',
        keywords: ['skyline', '天际', '天际屏', '车载', 'karaoke', '词云'],
    },
    // 两侧的词来自整句分词：用户保存的切分会改变画面
    usesWordSegmentation: true,
    // 混音过渡里画交接：过了声音交叉点，歌词、配色和两侧词云平滑换成下一首（skylineSongHandoff.ts）
    followsSongHandoff: true,
    // 黑底模式由天际自己画；跟随背景或播放页透明时透出后面。
    background: skylineBackgroundConfig,
    showsBackground: skylineShowsBackground,
    // 随拍星火：beat_this 的拍点（智能动感模式开着且就绪时）。每拍在演唱位置上方迸发一簇粒子，
    // 小节第一拍迸发得更多、包络更高（正在唱的那个词的光晕随拍呼吸）；两侧词云不随拍，照旧平稳推进。
    // 关着或拍点没就绪时，引擎回到自己的低频起音检测，画面与接入之前一样。
    beatEffects: [{
        id: BEAT_EFFECT_IDS.skylineBeatSparks,
        nameKey: 'options.beatEffect_skylineBeatSparks',
        descKey: 'options.beatEffect_skylineBeatSparksDesc',
        source: 'beats',
    }],
    render: props => <VisualizerSkyline {...props} />,
    renderSettingsPanel: props => <SkylineSettingsPanel {...props} />,
    // 快捷开关放在控制面板「歌词样式」一行下面：背景来源要和「背景类型」放在一处，
    // 否则在面板里换了背景、天际仍铺自己的黑底，看起来就像背景没生效
    renderQuickControls: ({ tuning, onTuningChange, t }: VisualizerQuickControlsProps<SkylineTuning>) => (
        <>
            <QuickControlToggle
                active={tuning.backdrop === 'folia'}
                label={t('options.skylineBackdropFolia')}
                onToggle={() => onTuningChange({ backdrop: tuning.backdrop === 'folia' ? 'skyline' : 'folia' })}
            >
                <ImageIcon size={14} />
            </QuickControlToggle>
            <QuickControlToggle
                active={tuning.colorMode === 'theme'}
                label={t('options.skylineColorModeTheme')}
                onToggle={() => onTuningChange({ colorMode: tuning.colorMode === 'theme' ? 'skyline' : 'theme' })}
            >
                <Sparkles size={14} />
            </QuickControlToggle>
        </>
    ),
});
