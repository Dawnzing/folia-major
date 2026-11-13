import type { Theme } from '../../../types';
import { buildWordColorRangesFromMatchers, prepareWordColorMatchers, resolveTokenColorMap, type WordColorMatcher, type WordColorToken } from '../wordColoring';
import type { SkyLine } from './skylineLyrics';
import type { SkylineColorMode } from './types';

// 天际主歌词的静态渐变位置和整行关键词到填色单元的映射，不参与逐帧计算。

export interface SkylineUnitRange {
    /** 相对计时词正文（不含 prefix / suffix）的 UTF-16 范围 */
    startOffset: number;
    endOffset: number;
}

/** 使用布局坐标定位渐变；空行或越界测量不会产生 NaN 或越界色标。 */
export function skylineUnitPosition(left: number, width: number, lineWidth: number): { pa: number; pb: number } {
    if (!Number.isFinite(lineWidth) || lineWidth <= 0) return { pa: 0, pb: 0 };
    const clamp = (value: number) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
    const pa = clamp(left / lineWidth);
    return { pa, pb: Math.max(pa, clamp((left + width) / lineWidth)) };
}

export function prepareSkylineKeywordMatchers(
    wordColors: Theme['wordColors'],
    colorMode: SkylineColorMode,
    enabled: boolean,
): WordColorMatcher[] {
    return prepareWordColorMatchers(wordColors, colorMode === 'theme' && enabled);
}

/** 按词顺序对齐 fullText，再映射正文单元；附着标点随正文着色，折叠空白不参与偏移。 */
export function skylineUnitColors(
    line: SkyLine,
    units: readonly (readonly SkylineUnitRange[])[],
    matchers: WordColorMatcher[],
): (string | undefined)[][] {
    const empty = () => units.map(wordUnits => wordUnits.map(() => undefined));
    if (!matchers.length) return empty();
    const tokens: WordColorToken[] = [];
    let cursor = 0;
    for (const [wi, word] of line.words.entries()) {
        const at = line.text.indexOf(word.text, cursor);
        // 和 skylineLyrics 的对齐契约一致：对不上时整体放弃，不能猜测重复词的位置。
        if (at < 0) return empty();
        for (const [ui, unit] of (units[wi] ?? []).entries()) {
            tokens.push({
                key: `${wi}:${ui}`,
                timed: true,
                startOffset: at + unit.startOffset,
                endOffset: at + unit.endOffset,
            });
        }
        cursor = at + word.text.length;
    }
    const colors = resolveTokenColorMap(tokens, buildWordColorRangesFromMatchers(line.text, matchers));
    return units.map((wordUnits, wi) => wordUnits.map((_, ui) => colors.get(`${wi}:${ui}`)));
}
