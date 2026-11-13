import { describe, expect, it } from 'vitest';
import { splitLyricGraphemes } from '@/utils/lyrics/graphemeTiming';
import { prepareSkylineKeywordMatchers, skylineUnitColors, skylineUnitPosition } from '@/components/visualizer/skyline/skylineLyricColors';
import type { SkyLine } from '@/components/visualizer/skyline/skylineLyrics';
import type { SkylineColorMode } from '@/components/visualizer/skyline/types';

// 钉住天际布局坐标、fullText 对齐和关键词到普通词 / 长音逐字单元的静态映射。

const lineOf = (text: string, texts: string[]): SkyLine => ({
    text, start: 0, end: texts.length,
    words: texts.map((word, i) => ({ text: word, start: i, end: i + 1, space: false })),
});
const wholeUnits = (line: SkyLine) => line.words.map(word => [{ startOffset: 0, endOffset: word.text.length }]);
const charUnits = (text: string) => {
    let offset = 0;
    return splitLyricGraphemes(text).map(char => {
        const range = { startOffset: offset, endOffset: offset + char.length };
        offset = range.endOffset;
        return range;
    });
};
const keyword = [{ word: '天空', color: '#12abef' }];

describe('Skyline 单元在整行中的位置', () => {
    it('普通词和逐字单元共用整行坐标，边界连续且不在每个词重启', () => {
        expect(skylineUnitPosition(0, 20, 100)).toEqual({ pa: 0, pb: 0.2 });
        expect(skylineUnitPosition(20, 30, 100)).toEqual({ pa: 0.2, pb: 0.5 });
        expect(skylineUnitPosition(60, 40, 100)).toEqual({ pa: 0.6, pb: 1 });
        expect(skylineUnitPosition(60, 10, 100)).toEqual({ pa: 0.6, pb: 0.7 });
        expect(skylineUnitPosition(70, 30, 100)).toEqual({ pa: 0.7, pb: 1 });
    });

    it('越界和零宽布局给出有界位置', () => {
        expect(skylineUnitPosition(-10, 30, 100)).toEqual({ pa: 0, pb: 0.2 });
        expect(skylineUnitPosition(80, 50, 100)).toEqual({ pa: 0.8, pb: 1 });
        expect(skylineUnitPosition(30, 0, 100)).toEqual({ pa: 0.3, pb: 0.3 });
        for (const width of [0, -1, NaN, Infinity]) {
            expect(skylineUnitPosition(10, 20, width)).toEqual({ pa: 0, pb: 0 });
        }
    });
});

describe('Skyline 关键词范围 → 单元颜色', () => {
    it('prefix / suffix 标点和多空白不影响后续词的 fullText 范围', () => {
        const line = lineOf('「Hello,」   world!\tHello?', ['Hello', 'world', 'Hello']);
        line.words[0].prefix = '「';
        line.words[0].suffix = ',」';
        line.words[0].space = true;
        line.words[1].suffix = '!';
        line.words[1].space = true;
        line.words[2].suffix = '?';
        const matchers = prepareSkylineKeywordMatchers([{ word: 'world', color: '#ff0000' }], 'theme', true);
        expect(skylineUnitColors(line, wholeUnits(line), matchers)).toEqual([[undefined], ['#ff0000'], [undefined]]);
    });

    it('中文词组跨多个逐字计时词，只着色完整匹配的出现位置', () => {
        const line = lineOf('天，天空 天空 天', ['天', '天', '空', '天', '空', '天']);
        const matchers = prepareSkylineKeywordMatchers(keyword, 'theme', true);
        expect(skylineUnitColors(line, wholeUnits(line), matchers)).toEqual([
            [undefined], ['#12abef'], ['#12abef'], ['#12abef'], ['#12abef'], [undefined],
        ]);
    });

    it('长音逐字单元按正文范围着色，首尾附着标点不平移字的范围', () => {
        const line = lineOf('「向天空！」', ['向天空']);
        line.words[0].prefix = '「';
        line.words[0].suffix = '！」';
        expect(skylineUnitColors(line, [charUnits('向天空')], prepareSkylineKeywordMatchers(keyword, 'theme', true)))
            .toEqual([[undefined, '#12abef', '#12abef']]);
    });

    it('普通词保持一个填色单元，长音含扩展字形时使用 UTF-16 正文偏移', () => {
        const line = lineOf('👩‍🚀天空', ['👩‍🚀天空']);
        const matchers = prepareSkylineKeywordMatchers(keyword, 'theme', true);
        expect(skylineUnitColors(line, wholeUnits(line), matchers)).toEqual([['#12abef']]);
        expect(skylineUnitColors(line, [charUnits(line.text)], matchers)).toEqual([[undefined, '#12abef', '#12abef']]);
    });

    it('关键词重复出现且长词组优先，后续单字不会误继承颜色', () => {
        const line = lineOf('天空天 天空', ['天', '空', '天', '天', '空']);
        const matchers = prepareSkylineKeywordMatchers([...keyword, { word: '天', color: '#ee0000' }], 'theme', true);
        expect(skylineUnitColors(line, wholeUnits(line), matchers)).toEqual([
            ['#12abef'], ['#12abef'], ['#ee0000'], ['#12abef'], ['#12abef'],
        ]);
    });

    it('词无法对齐时整行回退，不把重复词或缺词位置猜成关键词', () => {
        const line = lineOf('天空', ['天', '缺失', '空']);
        expect(skylineUnitColors(line, wholeUnits(line), prepareSkylineKeywordMatchers(keyword, 'theme', true)))
            .toEqual([[undefined], [undefined], [undefined]]);
    });

    it('无 wordColors、开关关闭或非 theme 模式时不着色', () => {
        const line = lineOf('天空', ['天', '空']);
        const disabled = [
            prepareSkylineKeywordMatchers(undefined, 'theme', true),
            prepareSkylineKeywordMatchers([], 'theme', true),
            prepareSkylineKeywordMatchers(keyword, 'theme', false),
            ...(['skyline', 'aurora', 'neon', 'ice'] as SkylineColorMode[])
                .map(mode => prepareSkylineKeywordMatchers(keyword, mode, true)),
        ];
        for (const matchers of disabled) {
            expect(skylineUnitColors(line, wholeUnits(line), matchers)).toEqual([[undefined], [undefined]]);
        }
    });
});
