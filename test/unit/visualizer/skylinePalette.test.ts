import { describe, expect, it } from 'vitest';
import type { Theme } from '@/types';
import { resolveSkylinePalette } from '@/components/visualizer/skyline/skylinePalette';
import type { SkylineColorMode } from '@/components/visualizer/skyline/types';

// test/unit/visualizer/skylinePalette.test.ts
// 钉住天际配色：五种模式都给出合法的 6 位十六进制、原色预设不被改动、
// 跟随主题时已唱 / 未唱始终分得开，缺 secondaryColor 时仍能给出渐变第二色。

const HEX = /^#[0-9a-f]{6}$/;

const theme = (overrides: Partial<Theme> = {}): Theme => ({
    name: 'test',
    backgroundColor: '#05070a',
    primaryColor: '#f7f3ee',
    accentColor: '#ff7a6b',
    secondaryColor: '#ffc98a',
    fontStyle: 'serif',
    animationIntensity: 'normal',
    ...overrides,
} as Theme);

const MODES: SkylineColorMode[] = ['cover', 'skyline', 'theme', 'aurora', 'neon', 'ice'];

/** Rec.709 亮度（与 skylinePalette 内部同一套权重） */
const lumaOf = (hex: string) => {
    const n = Number.parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
};

describe('Skyline palette', () => {
    it('五种模式都返回合法的 6 位十六进制，粒子 2～4 个颜色', () => {
        for (const mode of MODES) {
            const palette = resolveSkylinePalette(mode, theme());
            const colors = [palette.sung, palette.sungEnd, palette.unsung, palette.glow, palette.field, ...palette.sparks, ...palette.haze];
            for (const color of colors) expect(color, `${mode} ${color}`).toMatch(HEX);
            expect(palette.sparks.length, mode).toBeGreaterThanOrEqual(2);
            expect(palette.sparks.length, mode).toBeLessThanOrEqual(4);
            // 渐变两端不能是同一个色，否则 sungGradient 白调
            expect(palette.sungEnd, mode).not.toBe(palette.sung);
        }
    });

    it('封面选取有色颜色，深色提亮，灰白和空封面回退，并保持可读对比', () => {
        const fallback = resolveSkylinePalette('skyline');
        for (const colors of [null, [], ['#888888', '#eeeeee'], ['#ffffff', '#f7f7f7']]) {
            expect(resolveSkylinePalette('cover', null, colors)).toEqual(fallback);
        }
        for (const colors of [['#e52d67', '#2074d0'], ['#28160c', '#130d08'], ['#fff2ef', '#e9ecf0']]) {
            const palette = resolveSkylinePalette('cover', null, colors);
            expect(palette.sung).not.toBe(fallback.sung);
            expect(lumaOf(palette.sung)).toBeGreaterThanOrEqual(104);
            expect(lumaOf(palette.sung)).toBeLessThanOrEqual(146);
            expect(lumaOf(palette.unsung) - lumaOf(palette.sung)).toBeGreaterThanOrEqual(90);
            expect(palette.sungEnd).not.toBe(palette.sung);
            expect(palette.haze).toHaveLength(3);
            for (const color of [palette.sung, palette.sungEnd, palette.unsung, palette.glow, palette.field, ...palette.sparks, ...palette.haze]) {
                expect(color).toMatch(HEX);
            }
        }
    });

    it('按面积优先选蓝色，单色深棕渐变和柔光保持邻近色相，粉彩保持低饱和度', () => {
        const hsl = (hex: string) => {
            const channels = [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
            const [r, g, b] = channels;
            const max = Math.max(...channels);
            const min = Math.min(...channels);
            const delta = max - min;
            const light = (max + min) / 2;
            const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));
            const raw = delta === 0 ? 0 : max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
            return { hue: (raw * 60 + 360) % 360, saturation };
        };
        const distance = (a: string, b: string) => {
            const difference = Math.abs(hsl(a).hue - hsl(b).hue);
            return Math.min(difference, 360 - difference);
        };
        const blue = resolveSkylinePalette('cover', null, ['#416a9c', '#fff000']);
        expect(distance(blue.sung, '#416a9c')).toBeLessThan(3);
        const brown = resolveSkylinePalette('cover', null, ['#28160c']);
        expect(distance(brown.sung, brown.sungEnd)).toBeLessThanOrEqual(30);
        for (const color of brown.haze) expect(distance(brown.sung, color)).toBeLessThanOrEqual(30);
        for (const colors of [['#fff2ef', '#e9ecf0'], ['#e9ecf0']]) {
            const pastel = resolveSkylinePalette('cover', null, colors);
            expect(hsl(pastel.sung).saturation).toBeLessThanOrEqual(0.5);
            expect(lumaOf(pastel.unsung) - lumaOf(pastel.sung)).toBeGreaterThanOrEqual(90);
        }
    });

    it('每个预设都稳定且各不相同（换预设真的换了颜色）', () => {
        const presets = (['skyline', 'aurora', 'neon', 'ice'] as const).map(mode => resolveSkylinePalette(mode));
        const sungSet = new Set(presets.map(palette => palette.sung));
        const unsungSet = new Set(presets.map(palette => palette.unsung));
        expect(sungSet.size).toBe(presets.length);
        expect(unsungSet.size).toBe(presets.length);
        // 同一输入两次解析结果一致
        expect(resolveSkylinePalette('aurora')).toEqual(resolveSkylinePalette('aurora'));
    });

    it('skyline 预设保持现有的珊瑚红 / 暖白与词云色', () => {
        const palette = resolveSkylinePalette('skyline', theme());
        expect(palette.sung).toBe('#ff7a6b');
        expect(palette.unsung).toBe('#f7f3ee');
        // 现在的词云用的是已唱色
        expect(palette.field).toBe('#ff7a6b');
        // 原粒子的三种颜色（白核之外的三档）
        expect(palette.sparks).toContain('#ffe39a');
        // 预设与主题无关：传什么主题都是同一套
        expect(resolveSkylinePalette('skyline', theme({ accentColor: '#123456' }))).toEqual(palette);
    });

    it('跟随主题时 sung = accentColor、unsung = primaryColor', () => {
        const palette = resolveSkylinePalette('theme', theme({ accentColor: '#e1565f', primaryColor: '#cfd8e3' }));
        expect(palette.sung).toBe('#e1565f');
        expect(palette.unsung).toBe('#cfd8e3');
        // 次色参与渐变第二色：既不等于 accent，也不等于次色本身
        expect(palette.sungEnd).not.toBe(palette.sung);
    });

    it('accent 与 primary 太接近时把已唱 / 未唱拉开', () => {
        const palette = resolveSkylinePalette('theme', theme({ accentColor: '#d8d8d8', primaryColor: '#dcdcdc' }));
        expect(Math.abs(lumaOf(palette.sung) - lumaOf(palette.unsung))).toBeGreaterThanOrEqual(90);
        // 已唱色是主角，色相与亮度方向保持
        expect(palette.sung).toBe('#d8d8d8');
        expect(lumaOf(palette.unsung)).toBeLessThan(lumaOf(palette.sung));

        // 两个都偏暗、差距很小时同样要拉开：已唱色抬到可读亮度，未唱色不低于下限
        const dark = resolveSkylinePalette('theme', theme({ accentColor: '#303030', primaryColor: '#323232' }));
        expect(Math.abs(lumaOf(dark.sung) - lumaOf(dark.unsung))).toBeGreaterThanOrEqual(90);
        expect(lumaOf(dark.sung)).toBeGreaterThanOrEqual(96);
        expect(lumaOf(dark.unsung)).toBeGreaterThanOrEqual(96);
    });

    it('缺 secondaryColor 时用 accent 的色相偏移得到渐变第二色', () => {
        const palette = resolveSkylinePalette('theme', theme({ accentColor: '#e1565f', secondaryColor: '' }));
        expect(palette.sung).toBe('#e1565f');
        expect(palette.sungEnd).toMatch(HEX);
        expect(palette.sungEnd).not.toBe(palette.sung);
        // 与次色存在时的结果不同：确实走了色相偏移这条分支
        expect(palette.sungEnd).not.toBe(resolveSkylinePalette('theme', theme()).sungEnd);

        // 完全拿不到主题（未挂载 / 主题字段损坏）时退回天际原色，仍然是合法配色
        for (const missing of [undefined, null]) {
            const fallback = resolveSkylinePalette('theme', missing);
            expect(fallback.sung).toBe('#ff7a6b');
            expect(fallback.unsung).toBe('#f7f3ee');
            expect([fallback.sungEnd, fallback.glow, fallback.field, ...fallback.sparks].every(color => HEX.test(color))).toBe(true);
        }
        // 主题色写成 3 位缩写也能解析
        expect(resolveSkylinePalette('theme', theme({ accentColor: '#f76', primaryColor: '#fff' })).sung).toBe('#ff7766');
    });

    it('次色很暗时渐变第二色也不会比已唱色更暗，灰阶主题退到提亮一档', () => {
        const darkSecondary = resolveSkylinePalette('theme', theme({
            accentColor: '#1f6f5c', primaryColor: '#f4efe8', secondaryColor: '#0d1117',
        }));
        expect(lumaOf(darkSecondary.sungEnd)).toBeGreaterThanOrEqual(lumaOf(darkSecondary.sung));

        // 灰阶主题没有色相可供偏移，sungEnd 改为提亮，而不是变成同一个灰
        const gray = resolveSkylinePalette('theme', theme({
            accentColor: '#d8d8d8', primaryColor: '#8a8a8a', secondaryColor: '#cccccc',
        }));
        expect(gray.sungEnd).not.toBe(gray.sung);
        expect(lumaOf(gray.sungEnd)).toBeGreaterThan(lumaOf(gray.sung));
    });

    it('返回的粒子数组是副本，改动不会污染下次解析', () => {
        const first = resolveSkylinePalette('neon');
        first.sparks.pop();
        expect(resolveSkylinePalette('neon').sparks.length).toBe(first.sparks.length + 1);
    });
});
