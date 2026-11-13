import type { Theme } from '../../../types';
import type { SkylineColorMode } from './types';

// src/components/visualizer/skyline/skylinePalette.ts
// 天际的配色：把 colorMode（预设 / 跟随主题）解析成一套完整颜色，纯函数、可单测。
// 引擎只在“目标配色变化”时调一次，颜色之间的过渡由引擎的 ColorTween 负责。

/** 主题里天际关心的三个字段（引擎只依赖这三个，不把整个 Theme 拖进来） */
export type SkylineThemeColors = Pick<Theme, 'accentColor' | 'primaryColor' | 'secondaryColor'>;

export interface SkylinePalette {
    /** 已唱主色（逐字填色的边缘之后的颜色） */
    sung: string;
    /** 已唱渐变的第二色（sungGradient > 0 时填色的收尾色） */
    sungEnd: string;
    /** 未唱色 */
    unsung: string;
    /** 舞台中央的主题色光晕 */
    glow: string;
    /** 两侧词云 */
    field: string;
    /** 粒子颜色，2～3 个（Sparks 每种颜色一张贴图，必须是 6 位十六进制，贴图里会拼接透明度） */
    sparks: string[];
    /** 三团低亮度的背景柔光 */
    haze: [string, string, string];
}

export type SkylinePresetMode = Exclude<SkylineColorMode, 'theme' | 'cover'>;

type Rgb = [number, number, number];

const WHITE: Rgb = [255, 255, 255];
const HEX_PATTERN = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
/** 与 skyline.css 里 --sk-sung / --sk-unsung 的兜底值一致 */
const FALLBACK_SUNG: Rgb = [255, 122, 107];
const FALLBACK_UNSUNG: Rgb = [247, 243, 238];

/**
 * 已唱 / 未唱至少要差这么多亮度（Rec.709，0～255），否则分不出唱到哪了。
 * 48 不够：Folia 默认主题强调色和主色都是 #f4f4f5，两个灰白只差 48 时肉眼几乎看不出进度（实测）。取 90：天际原色本身差 94，不受影响。
 */
const SUNG_UNSUNG_MIN_GAP = 90;
/** 未唱色的亮度下限：再暗在近黑背景上就看不清了 */
const UNSUNG_MIN_LUMA = 96;
/** 提亮已唱色时的上限，留一点余量给纯白之外的高光 */
const SUNG_LUMA_CEIL = 250;
/** secondaryColor 与 accent 的通道差小于这个值就不拿它做渐变（等于同一色） */
const SECONDARY_MIN_GAP = 24;
/** 渐变两端至少差这么多，否则 sungEnd 换成色相偏移 */
const GRADIENT_MIN_GAP = 18;
/** accent 缺席时，sungEnd 的色相偏移角度 */
const HUE_SHIFT_DEGREES = 26;

const clampChannel = (value: number) => Math.max(0, Math.min(255, Math.round(value)));

const toHex = (rgb: Rgb) => '#' + rgb.map((channel) => clampChannel(channel).toString(16).padStart(2, '0')).join('');

const parseHex = (value: unknown): Rgb | null => {
    if (typeof value !== 'string') return null;
    const match = HEX_PATTERN.exec(value.trim());
    if (!match) return null;
    const hex = match[1].length === 3
        ? match[1].split('').map((char) => char + char).join('')
        : match[1];
    const n = Number.parseInt(hex, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

const lumaOf = (rgb: Rgb) => rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;

const mixRgb = (from: Rgb, to: Rgb, amount: number): Rgb => [
    from[0] + (to[0] - from[0]) * amount,
    from[1] + (to[1] - from[1]) * amount,
    from[2] + (to[2] - from[2]) * amount,
];

/** 两个颜色在任一通道上的最大差 */
const channelGap = (a: Rgb, b: Rgb) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

/** 把颜色整体缩放到指定亮度（保持色相与相对饱和度）：更暗就按比例往黑压，更亮就往白提 */
const withLuma = (rgb: Rgb, target: number): Rgb => {
    const current = lumaOf(rgb);
    const wanted = Math.max(0, Math.min(255, target));
    if (wanted <= current) {
        const k = current <= 1 ? 0 : wanted / current;
        return [rgb[0] * k, rgb[1] * k, rgb[2] * k];
    }
    const room = 255 - current;
    const t = room <= 1 ? 1 : (wanted - current) / room;
    return mixRgb(rgb, WHITE, Math.min(1, t));
};

const withMinLuma = (rgb: Rgb, min: number): Rgb => (lumaOf(rgb) >= min ? rgb : withLuma(rgb, min));

/** 色相旋转（灰阶没有色相可转，原样返回） */
const shiftHue = (rgb: Rgb, degrees: number): Rgb => {
    const r = rgb[0] / 255;
    const g = rgb[1] / 255;
    const b = rgb[2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const lightness = (max + min) / 2;
    if (delta <= 0) return [rgb[0], rgb[1], rgb[2]];
    const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    let hue: number;
    if (max === r) hue = ((g - b) / delta + (g < b ? 6 : 0)) / 6;
    else if (max === g) hue = ((b - r) / delta + 2) / 6;
    else hue = ((r - g) / delta + 4) / 6;
    hue = (hue + degrees / 360 + 1) % 1;

    const hueToChannel = (p: number, q: number, t: number) => {
        const offset = ((t % 1) + 1) % 1;
        if (offset < 1 / 6) return p + (q - p) * 6 * offset;
        if (offset < 1 / 2) return q;
        if (offset < 2 / 3) return p + (q - p) * (2 / 3 - offset) * 6;
        return p;
    };
    const q = lightness < 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
    const p = 2 * lightness - q;
    return [
        hueToChannel(p, q, hue + 1 / 3) * 255,
        hueToChannel(p, q, hue) * 255,
        hueToChannel(p, q, hue - 1 / 3) * 255,
    ];
};

/**
 * 四套固定配色。都按“近黑底上的车机氛围”配：饱和度克制、亮度不顶格，
 * 已唱 / 未唱留出足够亮度差，词云与粒子各退一档，不抢中间那行字。
 */
const PRESETS: Record<SkylinePresetMode, Omit<SkylinePalette, 'haze'>> = {
    // 原色：珊瑚红已唱 + 暖白未唱（与 skyline.css 的兜底值一致）
    skyline: {
        sung: '#ff7a6b',
        // 暖金收尾：与珊瑚红同属暖色族，渐变过去是日落而不是撞色
        sungEnd: '#ffc98a',
        unsung: '#f7f3ee',
        // 光晕、词云、粒子都与接入配色之前完全一致：原色模式的画面不能变
        glow: '#ff7a6b',
        field: '#ff7a6b',
        sparks: ['#fff7dc', '#ffe39a', '#eaffc4', '#ffffff'],
    },
    // 极光：青绿 → 柔紫。青绿做已唱（在近黑底上最“亮”），紫色收尾给渐变一个冷暖转折
    aurora: {
        sung: '#4fd6be',
        sungEnd: '#8e86f0',
        // 带一点青的冷白：比纯白柔和，和青绿仍分得开（亮度差约 56）
        unsung: '#e6f2f0',
        glow: '#3fcdb4',
        // 词云压暗一档，退到后景
        field: '#3fc4ae',
        sparks: ['#d6fff2', '#a89bfa', '#7de6d2'],
    },
    // 霓虹：品红 → 电光蓝。两个高饱和色，但都不顶格亮度，暗底上发光而不刺眼
    neon: {
        sung: '#f2569c',
        sungEnd: '#4aa4f5',
        unsung: '#e9eef7',
        glow: '#ea4f95',
        field: '#dd4a90',
        sparks: ['#ffc2de', '#a8d8ff', '#ffffff'],
    },
    // 冰蓝：冰蓝 → 银白。最冷、最安静的一套，银白只用于渐变收尾，未唱色留一点灰度以免和已唱混在一起
    ice: {
        sung: '#6fc2f0',
        sungEnd: '#dcefff',
        unsung: '#e6eef6',
        glow: '#63b6e8',
        field: '#5fb6e2',
        sparks: ['#eaf7ff', '#a9d8ff', '#ffffff'],
    },
};

const PRESET_MODES: SkylinePresetMode[] = ['skyline', 'aurora', 'neon', 'ice'];

/** 预设是不可变的共享对象：返回副本，调用方（引擎、测试）改不到共享状态 */
const hazeFrom = (colors: Rgb[]): [string, string, string] => {
    const first = colors[0] ?? FALLBACK_SUNG;
    return [0, 1, 2].map(index => {
        const color = colors[index] ?? shiftHue(first, index * 50);
        return toHex(withLuma(color, 55));
    }) as [string, string, string];
};

const copyPalette = (palette: Omit<SkylinePalette, 'haze'>): SkylinePalette => ({
    ...palette, sparks: [...palette.sparks], haze: hazeFrom([parseHex(palette.sung) ?? FALLBACK_SUNG]),
});

/**
 * 主题模式的对比度保护：theme 的 accent / primary 之间没有任何约定，深色主题里
 * 常见两个都偏暗、浅色主题里两个都偏亮的组合，那样已唱 / 未唱就分不出来了。
 * 两个都贴黑底时先把已唱色抬到可读亮度，否则保已唱色不动、把未唱色压到它下方一档；
 * 未唱色已经贴在下限上时，改为提亮已唱色。两种情况都拉开 SUNG_UNSUNG_MIN_GAP。
 */
const separateSungUnsung = (sung: Rgb, unsung: Rgb): { sung: Rgb; unsung: Rgb } => {
    const sungLuma = lumaOf(sung);
    const unsungLuma = lumaOf(unsung);
    if (Math.abs(sungLuma - unsungLuma) >= SUNG_UNSUNG_MIN_GAP) return { sung, unsung };
    // 目标差多留 1：toHex 的通道取整最多会吃掉不到 1 的亮度差
    const gap = SUNG_UNSUNG_MIN_GAP + 1;
    if (Math.max(sungLuma, unsungLuma) < UNSUNG_MIN_LUMA) {
        return {
            sung: withLuma(sung, UNSUNG_MIN_LUMA + gap),
            unsung: withMinLuma(unsung, UNSUNG_MIN_LUMA),
        };
    }
    const lowered = withLuma(unsung, Math.max(UNSUNG_MIN_LUMA, sungLuma - gap));
    if (Math.abs(sungLuma - lumaOf(lowered)) >= SUNG_UNSUNG_MIN_GAP) return { sung, unsung: lowered };
    const raised = withLuma(sung, Math.min(SUNG_LUMA_CEIL, lumaOf(lowered) + gap));
    return { sung: raised, unsung: lowered };
};

/**
 * 跟随主题：sung = accentColor，unsung = primaryColor，其余从 accent 派生。
 * sungEnd 优先用 accent 与 secondaryColor 的中间色（两个主题色呼应），
 * 没有 secondaryColor 或它与 accent 是同一个色时，改用 accent 的色相偏移。
 */
const themePalette = (theme?: SkylineThemeColors | null): SkylinePalette => {
    const accent = parseHex(theme?.accentColor) ?? FALLBACK_SUNG;
    const primary = parseHex(theme?.primaryColor) ?? FALLBACK_UNSUNG;
    const secondary = parseHex(theme?.secondaryColor);
    const pair = separateSungUnsung(accent, primary);

    const mixed = secondary && channelGap(accent, secondary) >= SECONDARY_MIN_GAP
        ? mixRgb(pair.sung, secondary, 0.5)
        : null;
    const shifted = shiftHue(pair.sung, HUE_SHIFT_DEGREES);
    // 色相偏移在灰阶主题上不起作用（拿不到色相），退到提亮一档
    const candidate = mixed ?? shifted;
    const fallbackEnd = withLuma(pair.sung, lumaOf(pair.sung) + 60);
    const picked = channelGap(pair.sung, candidate) < GRADIENT_MIN_GAP ? fallbackEnd : candidate;
    // 渐变第二色不比已唱色暗（次色可能很暗），否则填色的收尾在近黑底上会发暗。
    // +1 是给 toHex 的通道取整留余量，否则四舍五入后可能反而低零点几
    const sungEnd = withMinLuma(picked, lumaOf(pair.sung) + 1);

    // 光晕：accent 提亮一点，叠加混合下才有亮度；太暗的主题色补到 130 亮度
    const glow = withMinLuma(mixRgb(accent, WHITE, 0.16), 130);
    // 词云：accent 几乎原样（与现在的词云一致），只保证在黑底上看得见
    const field = withMinLuma(mixRgb(accent, WHITE, 0.05), 120);
    // 粒子：三档提亮的 accent，从近乎白的热核到 accent 本身；叠加混合需要足够亮度
    const sparks: Rgb[] = [
        withMinLuma(mixRgb(accent, WHITE, 0.8), 200),
        withMinLuma(mixRgb(accent, WHITE, 0.45), 175),
        withMinLuma(mixRgb(accent, WHITE, 0.15), 150),
    ];

    return {
        sung: toHex(pair.sung),
        sungEnd: toHex(sungEnd),
        unsung: toHex(pair.unsung),
        glow: toHex(glow),
        field: toHex(field),
        sparks: sparks.map(toHex),
        haze: hazeFrom([accent]),
    };
};

/** 色相角用于区分封面中的不同颜色，而不是把同色的明暗变化当作第二色。 */
const hueOf = (rgb: Rgb): number => {
    const [r, g, b] = rgb;
    const max = Math.max(r, g, b);
    const delta = max - Math.min(r, g, b);
    if (delta === 0) return 0;
    const hue = max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    return (hue * 60 + 360) % 360;
};

const hueDistance = (a: Rgb, b: Rgb): number => {
    const distance = Math.abs(hueOf(a) - hueOf(b));
    return Math.min(distance, 360 - distance);
};

/** 灰阶回退；深色提亮，低色差的高亮粉彩保留较低饱和度。 */
const coverColor = (rgb: Rgb): Rgb | null => {
    const max = Math.max(...rgb) / 255;
    const min = Math.min(...rgb) / 255;
    const light = (max + min) / 2;
    const delta = max - min;
    const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));
    if (saturation < 0.18 || delta < 0.025) return null;
    // 近白粉彩即使 HSL 饱和度高，通道差也很小：不把它扩成浓烈色。
    const pastel = light > 0.8 && delta < 0.18;
    const targetSaturation = pastel ? Math.min(0.4, Math.max(0.22, saturation)) : Math.max(0.5, Math.min(0.75, saturation));
    const chroma = (1 - Math.abs(2 * 0.48 - 1)) * targetSaturation;
    const normalized = rgb.map(channel => (((channel / 255 - min) / delta) * chroma + 0.48 - chroma / 2) * 255) as Rgb;
    return withLuma(normalized, Math.max(105, Math.min(145, lumaOf(normalized))));
};

const coverPalette = (colors?: readonly string[] | null): SkylinePalette => {
    // 代表色按面积降序：优先首个有色候选，不能让小面积高饱和细节抢走主色。
    const candidates = (colors ?? []).map(parseHex).filter((rgb): rgb is Rgb => rgb !== null)
        .map(coverColor).filter((item): item is Rgb => item !== null);
    if (candidates.length === 0) return copyPalette(PRESETS.skyline);
    const first = candidates[0];
    const second = candidates.slice(1).find(color => hueDistance(first, color) > 30);
    // 单色封面只提亮并偏移 12°，柔光也保留同一色系。
    const end = second ?? withLuma(shiftHue(first, 12), lumaOf(first) + 30);
    const unsung = mixRgb(FALLBACK_UNSUNG, first, 0.05);
    const pair = separateSungUnsung(first, unsung);
    const base = themePalette({ accentColor: toHex(pair.sung), primaryColor: toHex(pair.unsung), secondaryColor: toHex(end) });
    return { ...base, sung: toHex(pair.sung), sungEnd: toHex(end), unsung: toHex(pair.unsung),
        haze: hazeFrom([first, second ?? shiftHue(first, 12), shiftHue(first, -12)]) };
};

/** 未知值或封面无可用颜色时回退天际原色。 */
export const resolveSkylinePalette = (colorMode: SkylineColorMode, theme?: SkylineThemeColors | null, coverColors?: readonly string[] | null): SkylinePalette => {
    if (colorMode === 'cover') return coverPalette(coverColors);
    if (colorMode === 'theme') return themePalette(theme);
    const preset = PRESET_MODES.find(mode => mode === colorMode);
    return copyPalette(preset ? PRESETS[preset] : PRESETS.skyline);
};
