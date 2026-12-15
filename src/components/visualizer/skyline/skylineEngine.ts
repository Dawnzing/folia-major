import { CenterLyrics } from './centerLyrics';
import { Canvas2DWordField } from './canvas2DWordField';
import { EASINGS } from './easing';
import { createSkylineBeatState, stepSkylineBassBeat, stepSkylineSmartBeat, type SkylineSmartBeat } from './skylineBeatFx';
import { Sparks } from './sparks';
import { resolveSkylinePalette, type SkylineThemeColors } from './skylinePalette';
import { skyWordText, type SkyLine } from './skylineLyrics';
import type { SkylineColorMode, SkylineTuning } from './types';
import type { LyricRenderScale, Theme } from '../../../types';
import './skyline.css';

// src/components/visualizer/skyline/skylineEngine.ts
// 天际样式的渲染引擎：不依赖 React，挂到一个容器里，由外部每帧喂播放时间和音频能量。

export interface SkylineAudio {
    /** 整体响度 0～1 */
    energy: number;
    /** 低频能量 0～1 */
    bass: number;
    /**
     * 智能动感模式的拍点（null = 不可用）：有它时不再用引擎自己的低频起音检测。
     * 静态模式、暂停、效果关着、拍点没就绪时宿主给 null，画面回到接入之前的样子。
     */
    smart?: SkylineSmartBeat | null;
}

export interface SkylineEngineOptions {
    /** 预览小图：主歌词更宽、两侧词云留安全边（正式播放画面不变） */
    preview?: boolean;
    /** 词云画布的分辨率倍数（全局歌词分辨率，导出时可能是钉住的值） */
    renderScale?: LyricRenderScale;
}

// 预览的样式选择器把 16:9 舞台裁进 16:10，左右各少约 5%：两侧词云给左右各留 8% 安全边
// （主歌词宽度不放宽：放宽会把两侧词云挤到边上，小图里长句本来也看不清，构图更重要）
const PREVIEW_EDGE_MARGIN = 0.08;
/** 歌词时间跳变超过这么久视为换歌 / 跳转 */
const LYRIC_JUMP_SEC = 1;
/** 换歌时两侧词云新旧交叉淡化的时长（秒） */
const SONG_FADE_SEC = 1.2;
/** 降低动态效果时两侧词云换句的推进时长：几乎一步到位（不能为 0，时间线要除以它） */
const CALM_SWITCH_SEC = 0.05;

/**
 * 降低动态效果 / 静态模式下实际生效的参数：句内不放大、不上浮、没有长音强调、
 * 两侧词云不在句内漂移也没有运动模糊、没有粒子和律动、光晕不漂移。用户存的 tuning 不变。
 */
const calmTuning = (t: SkylineTuning): SkylineTuning => ({
    ...t,
    grow: 1,
    float: 0,
    emphasize: false,
    driftShare: 0,
    motionBlur: 0,
    sparkRate: 0,
    reactStrength: 0,
    hazeDrift: false,
});

/** 一首歌的歌词指纹：内容没变（换歌交接结束时宿主再给一遍同样的歌词）就不重摆，否则画面会跳一下 */
const linesKey = (lines: readonly SkyLine[]): string =>
    lines.map(l => [
        l.start,
        l.end,
        l.words.map(w => `${w.start}/${w.end}/${skyWordText(w)}${w.space ? ' ' : ''}`).join('|'),
        l.segments?.join('|') ?? '',
    ].join('\u0002')).join('\u0001');

const hexToRgb = (hex: string): [number, number, number] => {
    const h = hex.replace('#', '').trim();
    const full = h.length === 3 ? h.replace(/(.)/g, '$1$1') : h.slice(0, 6);
    const n = parseInt(full, 16);
    return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [255, 255, 255];
};
const rgbToHex = (c: readonly number[]) => '#' + c.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');

/** 颜色平滑过渡（换歌时主题色变化不跳变） */
class ColorTween {
    private cur: [number, number, number];
    private target: [number, number, number];
    constructor(hex: string) {
        this.cur = hexToRgb(hex);
        this.target = [...this.cur];
    }
    set(hex: string, immediate: boolean): void {
        this.target = hexToRgb(hex);
        if (immediate) this.cur = [...this.target];
    }
    /** 推进一帧，返回是否有变化 */
    step(dt: number): boolean {
        let moved = false;
        const k = 1 - Math.exp(-dt * 3);
        for (let i = 0; i < 3; i++) {
            const d = this.target[i] - this.cur[i];
            if (Math.abs(d) < 0.5) {
                if (this.cur[i] !== this.target[i]) moved = true;
                this.cur[i] = this.target[i];
            } else {
                this.cur[i] += d * k;
                moved = true;
            }
        }
        return moved;
    }
    get hex(): string {
        return rgbToHex(this.cur);
    }
}

export class SkylineEngine {
    readonly root: HTMLDivElement;
    /** 三团朦胧光晕（背景柔光），铺在词云画布之下 */
    private readonly hazeLayer: HTMLDivElement;
    private readonly fieldCanvas: HTMLCanvasElement;
    private readonly centerHost: HTMLDivElement;
    private readonly center: CenterLyrics;
    private readonly field: Canvas2DWordField;
    private readonly sparks: Sparks;
    private readonly ro: ResizeObserver;
    private readonly preview: boolean;
    private tuning: SkylineTuning;
    /** 实际生效的参数：降低动态效果时是 calmTuning(tuning)，否则就是 tuning */
    private effective: SkylineTuning;
    /** 降低动态效果 / 静态模式 */
    private calm = false;
    /** 每句的译文行（主歌词下方显示译文时），null 时预告下一句 */
    private subs: string[][] | null = null;
    /** 译文行的内容指纹：宿主换歌后常把同样的歌词再算一遍（新数组、同内容），不能因此重摆打断换歌动画 */
    private subsKey = '';
    /** 当前歌词的指纹与歌名：判断是不是同一首、内容有没有变 */
    private docKey: string | null = null;
    private songKey = '';
    // 配色：四个颜色各自过渡（换配色 / 换主题时平滑过渡，不跳变）
    private readonly sung: ColorTween;
    private readonly sungEnd: ColorTween;
    private readonly unsung: ColorTween;
    private readonly glow: ColorTween;
    /** 两侧词云的颜色也过渡：它和已唱色一起变化，跳一下很明显 */
    private readonly fieldTint: ColorTween;
    private readonly haze: [ColorTween, ColorTween, ColorTween];
    private coverColors: readonly string[] | null = null;
    /** 宿主的主题色（tuning.colorMode 为 theme 时使用） */
    private themeColors: SkylineThemeColors | null = null;
    /** 上一次交给粒子的颜色：setColors 会重建贴图，只在目标配色变化时调 */
    private sparkColors = '';
    private lastPulse = -1;
    /** 上一帧的歌词时间：用来识别换歌 / 跳转（粒子要清尾迹） */
    private lastT = Number.NaN;
    private disposed = false;
    /** 挂起的下一帧回调（字体加载、布局后重新测量），卸载时一并取消 */
    private readonly rafs = new Set<number>();
    // 律动状态：智能拍点或自写的低频起音检测推它（skylineBeatFx.ts）
    private beat = createSkylineBeatState();

    /**
     * @param font 字体栈（resolveThemeFontStack）
     * @param weight 字重（resolveThemeFontWeight），主歌词与两侧词云共用
     */
    constructor(
        container: HTMLElement,
        tuning: SkylineTuning,
        font: string,
        weight: number,
        fontJa: string = font,
        options: SkylineEngineOptions = {},
    ) {
        this.tuning = tuning;
        this.effective = tuning;
        // 初始配色：theme 模式此时还没有宿主的主题色，先按兜底值起步，挂载后立刻由 setThemeColors 覆盖
        const initialPalette = resolveSkylinePalette(tuning.colorMode, null);
        this.sung = new ColorTween(initialPalette.sung);
        this.sungEnd = new ColorTween(initialPalette.sungEnd);
        this.unsung = new ColorTween(initialPalette.unsung);
        this.glow = new ColorTween(initialPalette.glow);
        this.fieldTint = new ColorTween(initialPalette.field);
        this.haze = initialPalette.haze.map(color => new ColorTween(color)) as [ColorTween, ColorTween, ColorTween];
        this.preview = options.preview ?? false;
        this.root = document.createElement('div');
        this.root.className = 'sk-root';
        this.hazeLayer = document.createElement('div');
        this.hazeLayer.className = 'sk-haze';
        this.fieldCanvas = document.createElement('canvas');
        this.fieldCanvas.className = 'sk-layer sk-field';
        this.centerHost = document.createElement('div');
        this.centerHost.className = 'sk-layer sk-center';
        this.root.append(this.hazeLayer, this.fieldCanvas, this.centerHost);
        container.append(this.root);
        this.setFontVars(font, fontJa, weight);

        this.center = new CenterLyrics(this.centerHost);
        this.field = new Canvas2DWordField(this.fieldCanvas, initialPalette.field, font, fontJa, weight);
        this.field.setRenderScale(options.renderScale ?? 1);
        this.sparks = new Sparks();
        this.field.overlays.push((ctx, dpr) => this.sparks.render(ctx, dpr)); // 粒子画在词云同一块画布上

        this.loadFonts(weight);
        this.applyTuning(true);
        this.ro = new ResizeObserver(() => this.relayout());
        this.ro.observe(this.root);
        this.relayout();
    }

    /**
     * 换歌词。内容与歌名都没变时什么都不做（换歌交接结束时宿主会把同一首歌的歌词再给一遍）。
     * 换了一首歌（歌名或歌手变了）时有过渡：旧歌的句子照常离场、新歌第一行淡入，两侧词云新旧交叉淡化；
     * 同一首歌的歌词变了（换了歌词来源、调了偏移）时直接按当前时间重摆。
     */
    setLines(lines: SkyLine[], title?: string | null, artist?: string | null): void {
        const key = linesKey(lines);
        const song = `${title ?? ''}\u0001${artist ?? ''}`;
        if (key === this.docKey && song === this.songKey) return;
        const songChanged = this.docKey !== null && song !== this.songKey;
        this.docKey = key;
        this.songKey = song;
        const meta: Record<string, string> = {};
        if (title) meta.ti = title;
        if (artist) meta.ar = artist;
        const doc = { lines, meta };
        this.center.setDoc(doc, songChanged);
        this.field.setDoc(doc, songChanged ? SONG_FADE_SEC : 0);
        // 换歌：上一首的尾迹和起音状态不能带过来（离场句不受影响）
        if (songChanged) this.resetSparks();
    }

    /** 每句的译文行（与 setLines 的 lines 对应）；null 时主歌词下方预告下一句 */
    setSubtitles(subs: string[][] | null): void {
        const key = subs ? JSON.stringify(subs) : '';
        if (key === this.subsKey) return;
        this.subsKey = key;
        this.subs = subs;
        this.center.setSubtitles(subs);
        this.relayout(); // 竖屏时下方的词要给两行译文让位
    }

    /** 降低动态效果 / 静态模式（见 calmTuning）：换句只淡入淡出，两侧词云一步到位 */
    setCalm(calm: boolean): void {
        if (calm === this.calm) return;
        this.calm = calm;
        this.root.classList.toggle('sk-calm', calm);
        this.applyTuning(false);
    }

    /** 宿主的主题色（tuning.colorMode 为 theme 时使用；secondaryColor 参与已唱渐变的第二色） */
    setThemeColors(theme: SkylineThemeColors, immediate = false): void {
        this.themeColors = theme;
        this.applyColors(immediate);
    }

    setCoverColors(colors: readonly string[] | null): void {
        this.coverColors = colors;
        if (this.tuning.colorMode === 'cover') this.applyColors(false);
    }

    /** 关键词只交给主歌词，词云和粒子不接入。 */
    setWordColors(wordColors: Theme['wordColors'], colorMode: SkylineColorMode, enabled: boolean): void {
        this.center.setWordColors(wordColors, colorMode, enabled);
    }

    setFont(font: string, weight: number, fontJa: string = font): void {
        this.setFontVars(font, fontJa, weight);
        this.field.setFont(font, fontJa, weight);
        this.loadFonts(weight);
        this.afterFrame(() => this.center.refit());
    }

    /** 全局歌词分辨率挡位变了（画布像素密度） */
    setRenderScale(scale: LyricRenderScale): void {
        this.field.setRenderScale(scale);
    }

    /** 让下一帧无条件重画（隐藏后恢复、需要补画时） */
    invalidate(): void {
        this.field.invalidate();
    }

    setTuning(tuning: SkylineTuning): void {
        this.tuning = tuning;
        this.applyTuning(false);
    }

    /**
     * 每帧调用。
     * @param t 歌词时间（秒）
     * @param dt 距上一帧的真实秒数
     * @param playing 是否在播放（暂停时粒子停住）
     */
    frame(t: number, dt: number, playing: boolean, audio: SkylineAudio): void {
        const realDt = Math.min(0.1, Math.max(0, dt));
        const playDt = playing ? realDt : 0;

        // 换歌 / 拖动进度条：歌词时间倒退或一次跳太远时清尾迹，别把旧位置上的粒子留在画面上
        if (Number.isFinite(this.lastT) && (t < this.lastT - 1e-3 || t - this.lastT > LYRIC_JUMP_SEC)) this.resetSparks();
        this.lastT = t;

        // 先读布局（演唱位置），再做所有样式写入，避免强制同步重排
        const head = this.center.head();

        // 律动：只作用于粒子和光晕；两侧词云不接律动（原视频里两句之间是静止的）
        const strength = this.effective.reactStrength;
        const beatFrame = audio.smart
            ? stepSkylineSmartBeat(this.beat, audio.smart, audio.smart.strength, playDt)
            : stepSkylineBassBeat(this.beat, audio.bass, playDt);
        this.beat = beatFrame.state;
        Object.assign(this.sparks.pulse, {
            energy: audio.energy,
            burst: beatFrame.burst,
            strength,
        });
        // 只给正在唱的词的光晕用：量化到 0.1 一档并只写在主歌词层上。--sk-pulse 会被继承，
        // 每帧都写（低频归一化后几乎每帧在变）会让整个歌词子树逐帧重算样式，实测掉约 10fps
        const pulse = Math.round(Math.min(1, (this.beat.env * 0.7 + audio.bass * 0.3) * strength) * 10) / 10;
        if (pulse !== this.lastPulse) {
            this.centerHost.style.setProperty('--sk-pulse', String(pulse));
            this.lastPulse = pulse;
        }

        // 颜色只在真的变了的时候写：CSS 变量会被子树继承，逐帧无脑写会让整个歌词子树重算样式
        if (this.sung.step(realDt)) this.root.style.setProperty('--sk-sung', this.sung.hex);
        if (this.sungEnd.step(realDt)) this.root.style.setProperty('--sk-sung-end', this.sungEnd.hex);
        if (this.unsung.step(realDt)) this.root.style.setProperty('--sk-unsung', this.unsung.hex);
        if (this.glow.step(realDt)) this.root.style.setProperty('--sk-glow-color', this.glow.hex);
        for (let i = 0; i < 3; i++) {
            if (this.haze[i].step(realDt)) this.root.style.setProperty(`--sk-haze-${i + 1}`, this.haze[i].hex);
        }
        if (this.fieldTint.step(realDt)) this.field.setColor(this.fieldTint.hex);

        this.center.update(t, playing);
        this.sparks.update(playDt, head);
        this.field.update(t, playing);
    }

    dispose(): void {
        this.disposed = true;
        for (const id of this.rafs) cancelAnimationFrame(id);
        this.rafs.clear();
        this.ro.disconnect();
        this.center.dispose();
        this.field.dispose();
        this.root.remove();
    }

    // ---------- 内部 ----------

    /** 下一帧执行一件事；卸载时取消（字体加载、布局测量都是异步的） */
    private afterFrame(fn: () => void): void {
        const id = requestAnimationFrame(() => {
            this.rafs.delete(id);
            if (!this.disposed) fn();
        });
        this.rafs.add(id);
    }

    /** 清粒子尾迹，并重置律动状态（换歌 / 跳转时旧歌的包络不能带过来） */
    private resetSparks(): void {
        this.sparks.reset();
        this.beat = createSkylineBeatState();
        this.lastPulse = -1;
    }

    /** Canvas 画字不会触发网页字体下载：主动加载天际衬线，到了再刷新词云贴图、重新测量主歌词 */
    private loadFonts(weight: number): void {
        void document.fonts.load(`${weight} 64px "Skyline Serif Display"`, 'Skyline').then((faces) => {
            if (this.disposed || !faces.length || !this.root.isConnected) return;
            this.field.refreshFonts();
            this.center.refit();
        }, () => undefined);
    }

    private setFontVars(font: string, fontJa: string, weight: number): void {
        this.root.style.setProperty('--sk-font', font);
        this.root.style.setProperty('--sk-font-ja', fontJa);
        this.root.style.setProperty('--sk-weight', String(weight));
        // 下一句预览比当前句轻一档
        this.root.style.setProperty('--sk-weight-light', String(Math.max(100, weight - 200)));
    }

    /** 目标配色变了（换预设 / 换主题）：更新过渡目标；粒子颜色重建贴图，所以只在目标变化时调 */
    private applyColors(immediate: boolean): void {
        const palette = resolveSkylinePalette(this.tuning.colorMode, this.themeColors, this.coverColors);
        this.sung.set(palette.sung, immediate);
        this.sungEnd.set(palette.sungEnd, immediate);
        this.unsung.set(palette.unsung, immediate);
        this.glow.set(palette.glow, immediate);
        this.fieldTint.set(palette.field, immediate);
        for (let i = 0; i < 3; i++) this.haze[i].set(palette.haze[i], immediate);
        const sparkColors = palette.sparks.join(',');
        if (sparkColors !== this.sparkColors) {
            this.sparkColors = sparkColors;
            this.sparks.setColors(palette.sparks);
        }
        if (immediate) this.writeColors();
    }

    /** 一次性写入全部颜色变量（构造、立即生效、换配色时用） */
    private writeColors(): void {
        const st = this.root.style;
        st.setProperty('--sk-sung', this.sung.hex);
        st.setProperty('--sk-sung-end', this.sungEnd.hex);
        st.setProperty('--sk-unsung', this.unsung.hex);
        st.setProperty('--sk-glow-color', this.glow.hex);
        for (let i = 0; i < 3; i++) st.setProperty(`--sk-haze-${i + 1}`, this.haze[i].hex);
        this.field.setColor(this.fieldTint.hex);
    }

    private applyTuning(initial: boolean): void {
        this.effective = this.calm ? calmTuning(this.tuning) : this.tuning;
        const t = this.effective;
        const tn = this.field.tunnel;
        const c = this.center;
        // 句内放大比例 r：从 1/√r 放大到 √r，中点正好是原始大小
        const r = Math.max(1, t.grow);
        const structural =
            initial ||
            t.emphasize !== c.emphasize ||
            t.fadeWidth !== c.fadeWidth ||
            t.float !== c.float ||
            Math.abs(c.growTo - Math.sqrt(r)) > 1e-6;
        c.lead = tn.lead = t.lead;
        c.growFrom = 1 / Math.sqrt(r);
        c.growTo = Math.sqrt(r);
        c.fadeWidth = t.fadeWidth;
        c.float = t.float;
        c.emphasize = t.emphasize;
        c.interludeMin = t.interludeMin;
        c.retireMs = Math.max(900, t.duration * 1000 + 250);

        const p = tn.params;
        p.duration = this.calm ? CALM_SWITCH_SEC : t.duration;
        p.easing = t.easing;
        p.driftShare = t.driftShare;
        p.perSide = [t.perSideMin, Math.max(t.perSideMin, t.perSideMax)];
        p.baseSize = t.wordSize;
        p.spread = t.spread;
        p.blurStrength = t.blurStrength;
        p.motionBlur = t.motionBlur;
        p.farDim = t.farDim;
        this.field.invalidate();

        this.sparks.params.rate = t.sparkRate;

        const st = this.root.style;
        st.setProperty('--sk-switch-dur', `${t.duration}s`);
        st.setProperty('--sk-switch-ease', EASINGS[t.easing].css);
        st.setProperty('--sk-fade-width', String(t.fadeWidth));
        st.setProperty('--sk-glow', String(t.glow));
        // 漂移类只在设置变化时写：动画本身由 CSS 跑，预览小图保持静止
        this.root.classList.toggle('sk-haze-drift', t.hazeDrift && !this.preview);
        st.setProperty('--sk-sung-gradient', String(t.sungGradient));
        this.applyColors(initial);
        if (structural) c.rebuild();
        this.relayout();
    }

    /** 按容器大小与宽高比布局：宽屏左右放词，竖屏上下放词 */
    private relayout(): void {
        const w = this.root.clientWidth;
        const h = this.root.clientHeight;
        if (!w || !h) return;
        const portrait = w / h < 0.9;
        const scale = this.effective.lyricScale;
        const em = portrait
            ? Math.min(64, Math.max(22, Math.min(w * 0.065, h * 0.045))) * scale
            : Math.min(96, Math.max(24, Math.min(w * 0.032, h * 0.07))) * scale;
        // 竖屏行宽占满大半个容器：先除开句内放大倍率，否则句末放大后行首尾会被裁掉
        const ratio = portrait ? 0.88 / this.center.growTo : this.effective.maxWidthRatio;
        this.root.style.setProperty('--sk-lyric-px', `${em.toFixed(2)}px`);
        // 译文最多和主歌词（放大到最大时）一样宽，超出换行
        this.root.style.setProperty('--sk-sub-max', `${(w * ratio * this.center.growTo).toFixed(1)}px`);
        this.center.maxWidthRatio = ratio;
        // 竖屏时下方的词从主歌词下方约 1.45em 开始：译文（顶边 0.8em，每行约 0.49em，下面再留 0.35em）超过时整体下移
        const subLines = this.subs ? Math.max(0, ...this.subs.map(rows => rows.length)) : 0;
        const belowPad = portrait && subLines ? Math.max(0, 0.8 + 0.49 * subLines + 0.35 - 1.45) * em : 0;
        // 主歌词句内会放大到 growTo：适宽要先除开它（竖屏与预览），两侧也要按放大后的宽度与安全边留空
        this.field.setLayout({
            w,
            h,
            em,
            centerY: h * 0.5,
            mainHalfW: ((w * ratio) / 2) * this.center.growTo,
            edgeMargin: this.preview ? w * PREVIEW_EDGE_MARGIN : 0,
            belowPad,
            portrait,
        });
        this.afterFrame(() => this.center.refit()); // 等新字号生效再测量
    }
}
