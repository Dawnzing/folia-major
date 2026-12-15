import type { EasingName } from './easing';

// src/components/visualizer/skyline/types.ts
// 天际样式的可调参数和默认值（默认值来自对原视频的逐帧实测，见 skyline/README.md）。

export type SkylineColorMode = 'cover' | 'skyline' | 'theme' | 'aurora' | 'neon' | 'ice';
export type SkylineFontMode = 'skyline' | 'theme';
/** 背景来源：skyline：天际自己的黑底；folia：跟随 Folia 的背景（按 backdropDim 压暗） */
export type SkylineBackdrop = 'skyline' | 'folia';
/** 主歌词下方：next：预告下一句（原视频）；subtitle：这一句的译文 / 罗马音（来自底部字幕的设置） */
export type SkylinePreviewSlot = 'next' | 'subtitle';

export interface SkylineTuning {
    // ---- 主歌词 ----
    /** skyline：天际衬线（窄体衬线 + 宋体 / 明朝体，与原视频一致）；theme：跟随 Folia 的主题字体 */
    fontMode: SkylineFontMode;
    /** 字号倍率 */
    lyricScale: number;
    /** 宽屏时当前句最大宽度（占舞台宽度的比例） */
    maxWidthRatio: number;
    /** 提前多少秒开始换句 */
    lead: number;
    /** 句内放大比例（从 1/√r 匀速放大到 √r） */
    grow: number;
    /** 填色过渡带宽度（字高） */
    fadeWidth: number;
    /** 唱过的字上浮（字高），0 关闭 */
    float: number;
    /** 长音强调 */
    emphasize: boolean;
    /** 间奏圆点：空隙至少多少秒才显示，0 关闭 */
    interludeMin: number;
    /** 主歌词下方显示下一句还是译文；这首歌没有译文时照旧显示下一句 */
    previewSlot: SkylinePreviewSlot;
    // ---- 换句动画 ----
    /** 换句推进时长（秒），主歌词与两侧词云共用 */
    duration: number;
    easing: EasingName;
    /** 每一轮里句内匀速前进的比例（其余在换句时推进） */
    driftShare: number;
    // ---- 两侧词云 ----
    perSideMin: number;
    perSideMax: number;
    /** 焦平面字号（相对主歌词） */
    wordSize: number;
    /** 竖直分散（占高度比例） */
    spread: number;
    blurStrength: number;
    motionBlur: number;
    farDim: number;
    // ---- 粒子与律动 ----
    sparkRate: number;
    /** 律动强度（只作用于粒子和光晕） */
    reactStrength: number;
    // ---- 背景 ----
    /** skyline：天际自己的黑底；folia：跟随 Folia 的背景 */
    backdrop: SkylineBackdrop;
    /** 跟随 Folia 背景时整体压暗程度 */
    backdropDim: number;
    // ---- 颜色 ----
    /** skyline：天际原色（珊瑚红 / 暖白）；theme：跟随 Folia 的主题色；aurora / neon / ice：极光 / 霓虹 / 冰蓝预设 */
    colorMode: SkylineColorMode;
    /** 背景柔光强度：三团朦胧光晕的透明度，中央那点微光也按它的一小部分 */
    glow: number;
    /** 背景光晕是否缓慢漂移（关掉时三团光晕静止） */
    hazeDrift: boolean;
    /** 已唱部分双色渐变强度（0 = 单色） */
    sungGradient: number;
    /** 跟随主题时用 AI 主题的关键词配色 */
    keywordColors: boolean;
}

export const DEFAULT_SKYLINE_TUNING: SkylineTuning = {
    fontMode: 'skyline',
    lyricScale: 1,
    maxWidthRatio: 0.46,
    lead: 0.25,
    grow: 1.35,
    fadeWidth: 0.5,
    float: 0.05,
    emphasize: true,
    interludeMin: 4,
    previewSlot: 'next',
    duration: 0.75,
    easing: 'smooth',
    driftShare: 0.5,
    perSideMin: 2,
    perSideMax: 3,
    wordSize: 0.85,
    spread: 0.14,
    blurStrength: 6,
    motionBlur: 0.22,
    farDim: 0.35,
    sparkRate: 95,
    reactStrength: 1,
    backdrop: 'skyline',
    backdropDim: 0.35,
    colorMode: 'cover',
    glow: 0.25,
    hazeDrift: true,
    sungGradient: 0.6,
    keywordColors: true,
};

type NumberKey = { [K in keyof SkylineTuning]: SkylineTuning[K] extends number ? K : never }[keyof SkylineTuning];

/** 每个数值参数的取值范围：存储读取时的夹取、模组可写范围、设置面板的滑块共用这一份 */
export const SKYLINE_RANGES: Record<NumberKey, { min: number; max: number; step: number; integer?: boolean }> = {
    lyricScale: { min: 0.6, max: 1.6, step: 0.01 },
    maxWidthRatio: { min: 0.25, max: 0.7, step: 0.01 },
    lead: { min: 0, max: 0.8, step: 0.01 },
    grow: { min: 1, max: 1.6, step: 0.01 },
    fadeWidth: { min: 0.05, max: 2, step: 0.05 },
    float: { min: 0, max: 0.2, step: 0.005 },
    interludeMin: { min: 0, max: 10, step: 0.5 },
    duration: { min: 0.2, max: 1.5, step: 0.01 },
    driftShare: { min: 0, max: 1, step: 0.01 },
    perSideMin: { min: 0, max: 4, step: 1, integer: true },
    perSideMax: { min: 0, max: 4, step: 1, integer: true },
    wordSize: { min: 0.3, max: 2, step: 0.01 },
    spread: { min: 0, max: 0.4, step: 0.005 },
    blurStrength: { min: 0, max: 12, step: 0.5 },
    motionBlur: { min: 0, max: 1, step: 0.01 },
    farDim: { min: 0, max: 1, step: 0.01 },
    sparkRate: { min: 0, max: 300, step: 1, integer: true },
    reactStrength: { min: 0, max: 2, step: 0.05 },
    backdropDim: { min: 0, max: 0.8, step: 0.01 },
    glow: { min: 0, max: 0.6, step: 0.01 },
    sungGradient: { min: 0, max: 1, step: 0.01 },
};

export const SKYLINE_EASINGS = ['smooth', 'out', 'swift', 'spring', 'linear'] as const satisfies readonly EasingName[];
export const SKYLINE_COLOR_MODES = ['cover', 'skyline', 'theme', 'aurora', 'neon', 'ice'] as const satisfies readonly SkylineColorMode[];
export const SKYLINE_FONT_MODES = ['skyline', 'theme'] as const satisfies readonly SkylineFontMode[];
export const SKYLINE_BACKDROPS = ['skyline', 'folia'] as const satisfies readonly SkylineBackdrop[];
export const SKYLINE_PREVIEW_SLOTS = ['next', 'subtitle'] as const satisfies readonly SkylinePreviewSlot[];

/** 天际衬线：拉丁字母用窄体 Noto Serif Display（skyline.css 加载），中文用宋体 */
export const SKYLINE_FONT_STACK = '"Skyline Serif Display", "Folia Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", "STSong", "Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", serif';
/** 含假名的句子：日文明朝体优先，汉字也用日文字形 */
export const SKYLINE_FONT_STACK_JA = '"Skyline Serif Display", "Noto Serif JP", "Noto Serif CJK JP", "Source Han Serif JP", "Hiragino Mincho ProN", "Yu Mincho", "Folia Noto Serif SC", "Songti SC", serif';
