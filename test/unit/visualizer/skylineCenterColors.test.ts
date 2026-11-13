// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CenterLyrics } from '@/components/visualizer/skyline/centerLyrics';
import type { SkyLine } from '@/components/visualizer/skyline/skylineLyrics';

// 检查主题中途到达时存活行同步更新，颜色和位置不进入逐帧写入路径。

let center: CenterLyrics;
let host: HTMLDivElement;
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');

beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
        observe() { /* jsdom 不执行布局观察 */ }
        disconnect() { /* 无观察资源 */ }
    });
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } });
    Object.defineProperty(HTMLElement.prototype, 'animate', {
        configurable: true,
        value: () => ({
            pause: vi.fn(), play: vi.fn(), cancel: vi.fn(), currentTime: 0,
            playState: 'paused', effect: { getComputedTiming: () => ({ endTime: 10000 }) },
        }),
    });
    host = document.createElement('div');
    document.body.append(host);
    center = new CenterLyrics(host);
    center.lead = 0;
    const lines: SkyLine[] = [0, 4, 8, 12].map(start => ({
        start, end: start + 3, text: '天空',
        words: [{ text: '天空', start, end: start + 3, space: false }],
    }));
    center.setDoc({ lines, meta: {} });
});

afterEach(() => {
    center?.dispose();
    host?.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
    else Reflect.deleteProperty(document, 'fonts');
    if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
    else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
});

describe('Skyline 主歌词颜色接线', () => {
    it.each([false, true])('长音强调 %s：更新所有存活行并清除旧色，后续新句用最新主题', emphasize => {
        center.emphasize = emphasize;
        center.update(0);
        center.update(4);
        const oldCurrent = host.querySelector('[data-state="current"]');
        expect(host.querySelector('[data-state="past"]')).not.toBeNull();
        center.setWordColors([{ word: '天空', color: '#123456' }], 'theme', true);
        for (const unit of host.querySelectorAll<HTMLElement>('.sk-u')) {
            expect(unit.style.getPropertyValue('--sk-keyword-color')).toBe('#123456');
        }
        expect(host.querySelector('[data-state="current"]')).toBe(oldCurrent);
        center.setWordColors([{ word: '天空', color: '#abcdef' }], 'theme', true);
        center.update(8);
        for (const unit of host.querySelectorAll<HTMLElement>('.sk-u')) {
            expect(unit.style.getPropertyValue('--sk-keyword-color')).toBe('#abcdef');
        }
        center.setWordColors([{ word: '天空', color: '#abcdef' }], 'theme', false);
        for (const unit of host.querySelectorAll<HTMLElement>('.sk-u')) {
            expect(unit.style.getPropertyValue('--sk-keyword-color')).toBe('');
        }
    });

    it.each([false, true])('长音强调 %s：普通帧只保留原有填色和强调写入', emphasize => {
        center.emphasize = emphasize;
        center.setWordColors([{ word: '天空', color: '#123456' }], 'theme', true);
        center.update(0);
        const writes = vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty');
        center.update(0.1);
        center.update(0.2);
        const variables = writes.mock.calls.map(([name]) => name);
        expect(variables).toContain('--edge');
        expect(variables.filter(name => name.startsWith('--'))).toEqual(variables.filter(name => name === '--edge'));
    });
});
