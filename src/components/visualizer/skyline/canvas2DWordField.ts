import { resolveLyricPixelRatio } from '../../../utils/lyricRenderQuality';
import type { LyricRenderScale } from '../../../types';
import type { SkyDoc as LyricDoc } from './skylineLyrics';
import { BLUR_LEVELS, get2dContext, SpriteCache, type Sprite } from './spriteCache';
import { WordTunnel, type RenderWord, type StageLayout } from './wordTunnel';

// src/components/visualizer/skyline/canvas2DWordField.ts
// 两侧词云的 Canvas 2D 渲染：贴图提前生成、只清除和着色画过的区域、模糊档位交叉淡化。

const MAX_LEVEL = BLUR_LEVELS.length - 1;
/** 每帧用于提前生成贴图的时间预算（ms），165Hz 屏幕一帧只有 6ms */
const WARM_BUDGET_MS = 1.2;

type Box = [number, number, number, number];
/** 换歌时淡出的上一首的词云：照它自己的时间线继续漂移 */
interface Outgoing {
    tunnel: WordTunnel;
    /** 换歌那一刻旧歌的歌词时间 */
    t: number;
    /** 开始淡出的时刻（performance.now） */
    since: number;
    /** 淡出时长（ms） */
    dur: number;
}

const smoothstep = (k: number) => k * k * (3 - 2 * k);

/** 叠加在词云之上的图层（如粒子），返回本帧画过的区域 */
export type Overlay = (ctx: CanvasRenderingContext2D, dpr: number) => Box | null;

/**
 * 两侧词云的 Canvas 2D 渲染：运动由 WordTunnel 计算，这里只负责画。
 * 性能要点：贴图提前生成；只清除和着色有内容的区域；模糊在相邻档位间交叉淡化。
 */
export class Canvas2DWordField {
    /** 当前这首歌的词云（换歌交叉淡化时会换成新的一份，外部每次都从这里取） */
    tunnel: WordTunnel;
    private outgoing: Outgoing | null = null;
    /** 交叉淡化时新旧两份合在一起的待画列表 */
    private readonly mixed: RenderWord[] = [];
    /** 上一次 update 的歌词时间（换歌时旧词云从这里接着漂移） */
    private lastTime = Number.NaN;
    private readonly ctx: CanvasRenderingContext2D;
    private cache: SpriteCache;
    private dpr = 1;
    /** 全局歌词分辨率挡位（「动画与性能」），叠在样式自己的默认像素密度上 */
    private renderScale: LyricRenderScale = 1;
    private layout: StageLayout | null = null;
    /** 上一帧画过的区域（两侧词各一块、粒子一块）：下一帧只清这几块 */
    private prevBoxes: Box[] = [];
    private warmQueue: string[] = [];
    private warmCursor = 0;
    private lastWarmScan = -Infinity;
    /** 上一次性真正画过的时间；暂停且时间、颜色、布局都没变时用它跳过整帧重绘 */
    private lastPainted = Number.NaN;
    /** 需要重画的理由：歌词、布局、字体、颜色、tuning 变了 */
    private dirty = true;
    /** 叠加图层：画在着色之后，不受词云主题色影响 */
    readonly overlays: Overlay[] = [];

    /**
     * @param font 字体栈（与主歌词一致，由宿主的主题字体决定）
     * @param fontJa 含假名的词用的字体栈
     * @param weight 字重（与主歌词一致）
     */
    constructor(
        private readonly canvas: HTMLCanvasElement,
        private color: string,
        font: string,
        fontJa: string = font,
        weight = 700,
    ) {
        this.ctx = get2dContext(canvas);
        this.cache = new SpriteCache(font, fontJa, weight);
        this.tunnel = new WordTunnel((text) => this.cache.measure(text));

        // 字体加载完成后清空贴图缓存（之前画的可能是回退字体）
        void document.fonts.ready.then(() => this.refreshFonts());
    }

    /** 换字体（主题字体变了）：重建贴图缓存并重新摆放 */
    setFont(font: string, fontJa: string = font, weight = 700): void {
        this.cache.clear();
        this.cache = new SpriteCache(font, fontJa, weight);
        this.lastWarmScan = -Infinity;
        this.invalidate();
    }

    /** 全局分辨率挡位变了：重设画布像素尺寸并重画 */
    setRenderScale(scale: LyricRenderScale): void {
        if (scale === this.renderScale) return;
        this.renderScale = scale;
        if (this.layout) this.resize(this.layout);
        this.dirty = true;
    }

    /** 字体加载完成后：清空贴图缓存（之前画的可能是回退字体）并重新摆放 */
    refreshFonts(): void {
        this.cache.clear();
        this.lastWarmScan = -Infinity;
        this.invalidate();
    }

    /** 重摆两侧词并重画（参数、字体宽度、布局失效时调用） */
    invalidate(): void {
        this.tunnel.invalidate();
        this.outgoing?.tunnel.invalidate();
        this.dirty = true;
    }

    /**
     * 换歌词。fadeSec > 0 时（换歌）新旧交叉淡化：旧歌的词照自己的时间线继续漂移并淡出，新歌的词淡入；
     * 否则直接换（首次、同一首歌的歌词变了）。
     */
    setDoc(doc: LyricDoc, fadeSec = 0): void {
        if (fadeSec > 0 && this.layout && Number.isFinite(this.lastTime) && this.tunnel.out.length) {
            const next = new WordTunnel((text) => this.cache.measure(text));
            next.params = structuredClone(this.tunnel.params);
            next.lead = this.tunnel.lead;
            next.setLayout(this.layout);
            this.outgoing = { tunnel: this.tunnel, t: this.lastTime, since: performance.now(), dur: fadeSec * 1000 };
            this.tunnel = next;
        } else {
            this.outgoing = null;
        }
        this.tunnel.setLines(doc.lines);
        this.lastWarmScan = -Infinity;
        this.dirty = true;
    }

    setLayout(layout: StageLayout): void {
        this.layout = layout;
        this.resize(layout);
        this.tunnel.setLayout(layout);
        this.outgoing?.tunnel.setLayout(layout);
        this.dirty = true;
    }

    /** 按布局和分辨率挡位重设画布像素尺寸（尺寸没变就不动） */
    private resize(layout: StageLayout): void {
        this.dpr = resolveLyricPixelRatio(Math.min(window.devicePixelRatio || 1, 2), this.renderScale);
        const w = Math.round(layout.w * this.dpr);
        const h = Math.round(layout.h * this.dpr);
        if (this.canvas.width !== w || this.canvas.height !== h) {
            this.canvas.width = w;
            this.canvas.height = h;
            this.prevBoxes = [];
        }
    }

    /** 只改着色，不重画贴图，可以每帧调用（主题色渐变） */
    setColor(color: string): void {
        if (color === this.color) return;
        this.color = color;
        this.dirty = true;
    }

    /**
     * 推进一帧：播放中或歌词时间变了、或有失效（布局、字体、颜色）才重画；
     * 暂停在同一句里且上一次已经画完时只继续预热贴图，不再整帧清屏、贴图、着色。
     */
    update(t: number, playing: boolean): void {
        this.lastTime = t;
        if (this.dirty || playing || t !== this.lastPainted || this.outgoing) {
            this.tunnel.update(t);
            this.draw(this.crossfade());
            this.lastPainted = t;
            this.dirty = false;
        }
        this.warm(t);
    }

    /** 本帧要画的词：平时就是当前词云；换歌淡化期间是新旧两份按淡化进度调整透明度后合在一起，远的先画 */
    private crossfade(): RenderWord[] {
        const o = this.outgoing;
        if (!o) return this.tunnel.out;
        const elapsed = performance.now() - o.since;
        if (elapsed >= o.dur) {
            this.outgoing = null;
            return this.tunnel.out;
        }
        const k = smoothstep(elapsed / o.dur);
        o.tunnel.update(o.t + elapsed / 1000);
        const mixed = this.mixed;
        mixed.length = 0;
        for (const w of o.tunnel.out) mixed.push({ ...w, alpha: w.alpha * (1 - k) });
        for (const w of this.tunnel.out) mixed.push({ ...w, alpha: w.alpha * k });
        mixed.sort((a, b) => b.depth - a.depth);
        return mixed;
    }

    dispose(): void {
        this.cache.clear();
    }

    /** 在时间预算内，为接下来要出现的词提前生成所有模糊档位 */
    private warm(t: number): void {
        // 每 0.25 秒（或跳转后）刷新一次待生成列表
        if (Math.abs(t - this.lastWarmScan) > 0.25) {
            this.warmQueue = this.tunnel.upcoming(t, 2);
            this.warmCursor = 0;
            this.lastWarmScan = t;
        }
        const start = performance.now();
        while (this.warmCursor < this.warmQueue.length) {
            const text = this.warmQueue[this.warmCursor];
            let done = true;
            for (let l = 0; l <= MAX_LEVEL; l++) {
                if (this.cache.has(text, l)) continue;
                this.cache.warm(text, l);
                if (performance.now() - start > WARM_BUDGET_MS) {
                    done = false;
                    break;
                }
            }
            if (!done) return;
            this.warmCursor++;
        }
    }

    private draw(words: readonly RenderWord[]): void {
        const { ctx, dpr } = this;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        // 只清除上一帧画过的区域
        for (const [x0, y0, x1, y1] of this.prevBoxes) ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
        const boxes: Box[] = [];
        if (!words.length) {
            this.prevBoxes = this.drawOverlays(boxes);
            return;
        }

        // 两侧（宽屏左右、竖屏上下）各记一块包围盒：中间主歌词那一大片空着，不必清除和着色
        const sideBoxes = new Map<RenderWord['side'], Box>();
        ctx.globalCompositeOperation = 'lighter';

        const blit = (sp: Sprite, w: (typeof words)[number], alpha: number) => {
            if (alpha < 0.004) return;
            const scale = (w.size * dpr) / sp.ref;
            const cw = sp.canvas.width * scale;
            const ch = sp.canvas.height * scale;
            const textW = (sp.canvas.width - sp.padX * 2) * scale;
            const x = w.x * dpr;
            const y = w.y * dpr;
            let dx: number;
            let dy: number;
            switch (w.side) {
                case 'right': // 文字从锚点向右延伸
                    dx = x - sp.padX * scale;
                    dy = y - sp.midY * scale;
                    break;
                case 'left': // 文字从锚点向左延伸
                    dx = x - textW - sp.padX * scale;
                    dy = y - sp.midY * scale;
                    break;
                case 'down': // 锚点在文字上沿
                    dx = x - cw / 2;
                    dy = y + (w.size * dpr) / 2 - sp.midY * scale;
                    break;
                case 'up': // 锚点在文字下沿
                    dx = x - cw / 2;
                    dy = y - (w.size * dpr) / 2 - sp.midY * scale;
            }
            ctx.globalAlpha = alpha;
            ctx.drawImage(sp.bitmap ?? sp.canvas, dx, dy, cw, ch);
            const b = sideBoxes.get(w.side);
            if (b) {
                if (dx < b[0]) b[0] = dx;
                if (dy < b[1]) b[1] = dy;
                if (dx + cw > b[2]) b[2] = dx + cw;
                if (dy + ch > b[3]) b[3] = dy + ch;
            } else {
                sideBoxes.set(w.side, [dx, dy, dx + cw, dy + ch]);
            }
        };

        for (const w of words) {
            // 在相邻两个模糊档位之间交叉淡化，避免模糊程度跳变
            const b = Math.min(MAX_LEVEL, Math.max(0, w.blur));
            const l0 = Math.floor(b);
            const f = b - l0;
            blit(this.cache.get(w.text, l0), w, w.alpha * (1 - f));
            if (f > 0.004 && l0 < MAX_LEVEL) blit(this.cache.get(w.text, l0 + 1), w, w.alpha * f);
        }

        // 只给有内容的区域着色：白色文字层 → 主题色（保留透明度）。
        // source-in 会清掉填充形状以外的整张画布，所以每块先裁剪到自己（矩形裁剪在显卡上就是剪刀测试，很便宜），
        // 否则给右边着色时会把左边擦掉
        ctx.globalAlpha = 1;
        ctx.fillStyle = this.color;
        for (const [x0, y0, x1, y1] of sideBoxes.values()) {
            if (x1 <= x0 || y1 <= y0) continue;
            const box: Box = [
                Math.max(0, Math.floor(x0) - 2),
                Math.max(0, Math.floor(y0) - 2),
                Math.min(this.canvas.width, Math.ceil(x1) + 2),
                Math.min(this.canvas.height, Math.ceil(y1) + 2),
            ];
            const bw = box[2] - box[0];
            const bh = box[3] - box[1];
            ctx.save();
            ctx.beginPath();
            ctx.rect(box[0], box[1], bw, bh);
            ctx.clip();
            ctx.globalCompositeOperation = 'source-in';
            ctx.fillRect(box[0], box[1], bw, bh);
            ctx.restore();
            boxes.push(box);
        }
        ctx.globalCompositeOperation = 'source-over';
        this.prevBoxes = this.drawOverlays(boxes);
    }

    /** 画叠加图层，把它们的区域加进本帧的脏区（各自一块，下一帧分别清除） */
    private drawOverlays(boxes: Box[]): Box[] {
        for (const draw of this.overlays) {
            const b = draw(this.ctx, this.dpr);
            if (b) boxes.push(b);
        }
        return boxes;
    }
}
