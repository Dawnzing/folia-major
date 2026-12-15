import { splitLyricGraphemes } from '../../../utils/lyrics/graphemeTiming';
import type { Theme } from '../../../types';
import type { WordColorMatcher } from '../wordColoring';
import { cubicBezier } from './easing';
import { TimedAnim } from './timedAnim';
import { lineIndexAt, skyWordText, type SkyDoc as LyricDoc, type SkyWord as LyricWord } from './skylineLyrics';
import { prepareSkylineKeywordMatchers, skylineUnitColors, skylineUnitPosition, type SkylineUnitRange } from './skylineLyricColors';
import type { SkylineColorMode } from './types';

// src/components/visualizer/skyline/centerLyrics.ts
// 中间主歌词（DOM）：换句过渡、句内放大、连续填色边缘、上浮、长音强调、间奏圆点。

type State = 'enter' | 'next' | 'current' | 'past';

/** 填色单元：普通词是整个词，长音强调的词是其中每个字符 */
interface Unit extends SkylineUnitRange {
    el: HTMLElement;
    left: number;
    width: number;
    last: number;
}

interface Emphasis {
    chars: HTMLElement[];
    /** 强调时长（秒，至少 1 秒） */
    du: number;
    amount: number;
    blur: number;
    last: string[];
}

interface WordView {
    el: HTMLElement;
    data: LyricWord;
    left: number;
    right: number;
    units: Unit[];
    emph: Emphasis | null;
    active: boolean;
    lastFloat: number;
}

interface LineView {
    idx: number;
    el: HTMLElement;
    /** 内层：承载句内渐渐放大（外层负责换句过渡，两者互不干扰） */
    inner: HTMLElement;
    words: WordView[];
    /** 填色过渡带宽度（布局 px） */
    feather: number;
    /** 句内放大：合成器动画，按歌词时间同步 */
    growAnim: TimedAnim | null;
    /** 主歌词下方的译文 / 罗马音（只在显示译文时有），与行同步切换状态 */
    sub: HTMLElement | null;
}

const TITLE_IDX = -1;
const KANA = /[\u3040-\u30ff]/;
const CJK = /[぀-ヿ㐀-鿿豈-﫿가-힯]/;
const easeOut = cubicBezier(0, 0, 0.58, 1);
// 长音强调曲线：前半段上扬，后半段回落
const bezIn = cubicBezier(0.2, 0.4, 0.58, 1);
const bezOut = cubicBezier(0.3, 0, 0.58, 1);
const empEase = (x: number) => (x < 0.5 ? bezIn(x / 0.5) : 1 - bezOut((x - 0.5) / 0.5));
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 中间主歌词：当前句（逐字填色）+ 下一句预览（或这一句的译文）+ 间奏圆点。
 *
 * - 换句：当前句上移淡出模糊；预览句放大成为当前句；再从下方淡入新的预览。
 *   显示译文时不预告下一句：下一句在下方隐藏着，换句时从下方放大淡入，译文跟着它一起换。
 * - 换歌：旧歌的句子照常离场，新歌的第一行从下方淡入（setDoc 的 animate）。
 * - 句内：当前句按"这句唱到哪了"匀速放大（原视频实测约 1.35～1.4 倍）。
 * - 填色：整行一条连续的填色边缘，过渡带宽度固定（相对字高），词间空隙处停住等待。
 * - 上浮：每个词开唱后缓缓上浮一点；长音（≥1 秒）逐字放大、推开、上浮回落并发光。
 * - 间奏：句间空隙足够长时主歌词淡出，显示三个随进度点亮的呼吸圆点。
 *
 * 每帧由 JS 计算，只改动正在变化的元素，并且直接写 transform 而不是 CSS 自定义变量
 * （自定义变量会被子元素继承，每改一次整行都要重算样式）。
 * 不用合成器动画：每个动画元素都会变成独立 GPU 图层，高分屏 + 高刷新率下 GPU 会被压满。
 */
export class CenterLyrics {
    /** 提前多少秒开始换句，让过渡动画在开唱时刚好完成 */
    lead = 0.25;
    /** 当前句最大宽度（占舞台宽度的比例），超出会等比缩小 */
    maxWidthRatio = 0.38;
    /** 离场的旧句多久后移除（需大于换句动画时长） */
    retireMs = 900;
    /** 句内放大：从 growFrom 匀速放大到 growTo */
    growFrom = 0.89;
    growTo = 1.12;
    /** 填色过渡带宽度（相对字高） */
    fadeWidth = 0.5;
    /** 唱过的字上浮多少（相对字高），0 关闭 */
    float = 0.05;
    /** 长音强调 */
    emphasize = true;
    /** 间奏圆点：空隙至少多少秒才显示，0 关闭 */
    interludeMin = 4;

    private doc: LyricDoc | null = null;
    private idx = -2;
    private cur: LineView | null = null;
    private next: LineView | null = null;
    private readonly head_ = { x: 0, active: false };
    private readonly dots: HTMLElement;
    private readonly dotEls: HTMLElement[];
    private lastDots = '';
    // 释放用：观察器、挂起的下一帧回调、退休定时器、以及所有还活在页面上的行（含离场中的）
    private readonly ro: ResizeObserver;
    private readonly views = new Set<LineView>();
    private readonly rafs = new Set<number>();
    private readonly retireTimers = new Set<number>();
    private disposed = false;
    private keywordMatchers: WordColorMatcher[] = [];
    /** 每句的译文行（与 doc.lines 对应）；null 时主歌词下方预告下一句 */
    private subs: string[][] | null = null;
    /** 换歌后的第一次摆放用入场动画，而不是跳转时的直接摆好 */
    private introNext = false;

    constructor(private readonly host: HTMLElement) {
        this.dots = document.createElement('div');
        this.dots.className = 'sk-interlude';
        this.dotEls = [0, 1, 2].map(() => this.dots.appendChild(document.createElement('i')));
        host.append(this.dots);
        this.ro = new ResizeObserver(() => this.refit());
        this.ro.observe(host);
        void document.fonts.ready.then(() => {
            if (!this.disposed) this.refit();
        });
    }

    /**
     * 换歌词。animate 为 true 时（换歌）旧歌的当前句照常离场、预告句退回下方，新歌的第一行从下方淡入；
     * 否则（首次、跳转式的替换）直接清掉重摆。
     */
    setDoc(doc: LyricDoc, animate = false): void {
        if (animate && (this.cur || this.next)) {
            if (this.cur) this.retire(this.cur);
            if (this.next) this.retire(this.next, 'enter');
            this.introNext = true;
        } else {
            // 先取消并移除旧行（离场中的行也在这里停掉），再换引用：否则旧动画再也找不到
            this.clearLines();
            this.introNext = false;
        }
        this.doc = doc;
        this.idx = -2;
        this.cur = this.next = null;
    }

    /**
     * 每句的译文行（null：主歌词下方预告下一句）。只换当前句和预告句的译文块、把预告句收起或放出来，
     * 不重摆歌词行：换歌动画进行中译文才到（或宿主把同一首歌词再算一遍）时不会打断它。
     */
    setSubtitles(subs: string[][] | null): void {
        if (subs === this.subs) return;
        this.subs = subs;
        const views = [this.cur, this.next].filter((v): v is LineView => v !== null);
        for (const view of views) {
            view.sub?.remove();
            view.sub = this.makeSub(view.idx, 'enter');
        }
        if (this.next) this.setState(this.next, subs ? 'enter' : 'next');
        this.host.getBoundingClientRect(); // 强制回流，让新译文从下方淡入
        if (this.cur?.sub) this.cur.sub.dataset.state = this.cur.el.dataset.state;
    }

    /** 主题或开关变化时重算所有可见行（含离场句），后续建行复用同一份 matcher。 */
    setWordColors(wordColors: Theme['wordColors'], colorMode: SkylineColorMode, enabled: boolean): void {
        this.keywordMatchers = prepareSkylineKeywordMatchers(wordColors, colorMode, enabled);
        for (const view of this.views) this.colorKeywords(view);
    }

    /** 卸载：断开观察器、取消挂起回调与定时器、停掉所有行的动画 */
    dispose(): void {
        this.disposed = true;
        this.ro.disconnect();
        for (const id of this.rafs) cancelAnimationFrame(id);
        this.rafs.clear();
        for (const id of this.retireTimers) clearTimeout(id);
        this.retireTimers.clear();
        this.clearLines();
        this.cur = this.next = null;
    }

    /** 改了会影响 DOM 结构的参数（如长音强调开关）后调用 */
    rebuild(): void {
        this.idx = -2;
    }

    update(t: number, playing = true): void {
        const doc = this.doc;
        if (!doc) return;
        const idx = lineIndexAt(doc.lines, t + this.lead);
        if (idx !== this.idx) {
            if (this.introNext) this.intro(idx);
            else if (idx === this.idx + 1 && this.idx >= -1) this.advance(idx);
            else this.jump(idx);
            this.introNext = false;
            this.idx = idx;
        }
        this.head_.active = false;
        if (this.cur) {
            this.paint(this.cur, t);
            this.grow(this.cur, idx, t, playing);
        }
        this.interlude(idx, t);
    }

    /**
     * 演唱位置（相对 host 的 CSS px）：x = 填色边缘，y = 文字顶部，em = 当前字号。
     * 没有在唱（句间空隙、标题、间奏）时返回 null。
     *
     * getBoundingClientRect 给的是含祖先缩放的屏幕距离（预览把整个舞台缩成小图），
     * 而画布与布局用的是舞台局部 CSS px，所以要除掉 host 自己的缩放，否则粒子和 em 会被再缩一次。
     */
    head(): { x: number; y: number; em: number } | null {
        const v = this.cur;
        if (!v || !this.head_.active) return null;
        const r = v.inner.getBoundingClientRect();
        const h = this.host.getBoundingClientRect();
        const hostScale = this.host.offsetWidth > 0 ? h.width / this.host.offsetWidth : 1;
        const local = hostScale > 0 ? 1 / hostScale : 1;
        const scale = v.inner.offsetWidth ? r.width / v.inner.offsetWidth : 1; // 行自身的适宽 + 句内放大（含祖先缩放）
        const em = (r.height / 1.2) * local;
        return { x: (r.left - h.left + this.head_.x * scale) * local, y: (r.top - h.top) * local + (r.height * local - em) / 2 + em * 0.12, em };
    }

    // ---- 状态切换 ----

    private advance(idx: number): void {
        if (this.cur) this.retire(this.cur);
        if (this.next && this.next.idx === idx) {
            this.cur = this.next;
            this.setState(this.cur, 'current');
            // 预览句比当前句轻一档字重：提升为当前句后字宽变了，旧测量作废，重新适宽 + 测量（每次换句一次）
            this.fit(this.cur.el);
            this.measure(this.cur);
        } else {
            this.cur = this.make(idx, 'current');
        }
        // 显示译文时下一句不预告：留在下方隐藏着，换句时从那里放大淡入
        this.next = this.make(idx + 1, 'enter');
        if (this.next && !this.subs) {
            const n = this.next;
            n.el.getBoundingClientRect(); // 强制回流，让 enter → next 产生过渡
            this.setState(n, 'next');
        }
    }

    /** 跳转（seek / 首次）：直接摆好，不做动画 */
    private jump(idx: number): void {
        this.clearLines();
        this.host.classList.add('sk-no-anim');
        this.cur = this.make(idx, 'current');
        this.next = this.make(idx + 1, this.subs ? 'enter' : 'next');
        this.host.getBoundingClientRect(); // 强制回流，让 no-anim 先生效
        this.afterFrame(() => this.host.classList.remove('sk-no-anim'));
    }

    /** 换歌后的第一次摆放：当前句与预告从下方淡入（旧歌的句子正在离场，不清掉它们） */
    private intro(idx: number): void {
        this.cur = this.make(idx, 'enter');
        this.next = this.make(idx + 1, 'enter');
        this.host.getBoundingClientRect(); // 强制回流，让 enter → current / next 产生过渡
        if (this.cur) this.setState(this.cur, 'current');
        if (this.next && !this.subs) this.setState(this.next, 'next');
    }

    /** 离场：当前句上移淡出（past）；换歌时预告句退回下方（enter）。过渡结束后移除 */
    private retire(view: LineView, state: State = 'past'): void {
        view.growAnim?.freeze(); // 离场时保持最后的大小
        this.setState(view, state);
        view.el.classList.remove('sk-title');
        const id = window.setTimeout(() => {
            this.retireTimers.delete(id);
            view.growAnim?.cancel(); // 离场完成：动画不再需要，别让合成器继续跑
            view.el.remove();
            view.sub?.remove();
            this.views.delete(view);
        }, this.retireMs);
        this.retireTimers.add(id);
    }

    private setState(view: LineView, state: State): void {
        view.el.dataset.state = state;
        if (view.sub) view.sub.dataset.state = state;
    }

    private clearLines(): void {
        for (const v of this.views) v.growAnim?.cancel();
        for (const el of [...this.host.querySelectorAll('.sk-line, .sk-sub')]) el.remove();
        this.views.clear();
    }

    /** 下一帧执行一件事；卸载时取消，避免回调打到已经拆掉的 DOM 上 */
    private afterFrame(fn: () => void): void {
        const id = window.requestAnimationFrame(() => {
            this.rafs.delete(id);
            if (!this.disposed) fn();
        });
        this.rafs.add(id);
    }

    // ---- DOM ----

    private make(idx: number, state: State): LineView | null {
        const doc = this.doc;
        if (!doc) return null;
        const el = document.createElement('div');
        el.className = 'sk-line';
        el.dataset.state = state;
        const inner = document.createElement('span');
        inner.className = 'sk-grow';
        inner.style.transform = `scale(${this.growFrom})`;
        el.append(inner);
        const words: WordView[] = [];

        if (idx === TITLE_IDX) {
            const title = doc.meta.ti;
            if (!title) return null;
            el.classList.add('sk-title');
            inner.textContent = doc.meta.ar ? `${title} · ${doc.meta.ar}` : title;
            if (KANA.test(inner.textContent)) el.lang = 'ja';
        } else {
            const line = doc.lines.at(idx);
            if (!line) return null;
            if (KANA.test(line.text)) el.lang = 'ja'; // 日文字形优先
            const lastIdx = line.words.length - 1;
            line.words.forEach((w, i) => {
                const span = document.createElement('span');
                span.className = 'sk-w';
                const emph = this.emphasize ? emphasisFor(w, i === lastIdx) : null;
                const units: Unit[] = [];
                if (emph) {
                    const chars = splitLyricGraphemes(w.text);
                    let offset = 0;
                    chars.forEach((ch, ci) => {
                        const c = document.createElement('span');
                        c.className = 'sk-c sk-u';
                        // 附在词首 / 词尾的标点跟着那个字一起填色
                        c.textContent = (ci === 0 ? w.prefix ?? '' : '') + ch + (ci === chars.length - 1 ? w.suffix ?? '' : '');
                        span.append(c);
                        emph.chars.push(c);
                        units.push({ el: c, left: 0, width: 0, last: NaN, startOffset: offset, endOffset: offset + ch.length });
                        offset += ch.length;
                    });
                    emph.last = emph.chars.map(() => '');
                } else {
                    span.classList.add('sk-u');
                    span.textContent = skyWordText(w);
                    units.push({ el: span, left: 0, width: 0, last: NaN, startOffset: 0, endOffset: w.text.length });
                }
                inner.append(span);
                if (w.space) inner.append(' ');
                words.push({ el: span, data: w, left: 0, right: 0, units, emph, active: false, lastFloat: NaN });
            });
        }

        this.host.append(el);
        const view: LineView = { idx, el, inner, words, feather: 0, growAnim: null, sub: this.makeSub(idx, state) };
        this.views.add(view);
        this.fit(el);
        this.measure(view);
        this.colorKeywords(view);
        return view;
    }

    /** 这一句的译文块（每种副文本一行）；不显示译文、标题行、或这句没有译文时为 null */
    private makeSub(idx: number, state: State): HTMLElement | null {
        const rows = idx >= 0 ? this.subs?.[idx] : undefined;
        if (!rows?.length) return null;
        const sub = document.createElement('div');
        sub.className = 'sk-sub';
        sub.dataset.state = state;
        for (const text of rows) {
            const row = document.createElement('div');
            row.textContent = text;
            if (KANA.test(text)) row.lang = 'ja';
            sub.append(row);
        }
        this.host.append(sub);
        return sub;
    }

    private colorKeywords(view: LineView): void {
        const line = view.idx >= 0 ? this.doc?.lines[view.idx] : undefined;
        if (!line) return;
        const colors = skylineUnitColors(line, view.words.map(w => w.units), this.keywordMatchers);
        view.words.forEach((w, wi) => w.units.forEach((u, ui) => {
            const color = colors[wi]?.[ui];
            if (color) u.el.style.setProperty('--sk-keyword-color', color);
            else u.el.style.removeProperty('--sk-keyword-color');
        }));
    }

    /** 测量各词、各字在行内的位置（布局 px，不受 transform 影响） */
    private measure(view: LineView): void {
        const base = offsetTo(view.inner, view.el);
        view.feather = (parseFloat(getComputedStyle(view.el).fontSize) || 16) * this.fadeWidth;
        for (const w of view.words) {
            w.left = offsetTo(w.el, view.el) - base;
            w.right = w.left + w.el.offsetWidth;
            for (const u of w.units) {
                u.left = offsetTo(u.el, view.el) - base;
                u.width = u.el.offsetWidth;
                u.last = NaN;
            }
        }
        // 所有布局读取结束后再写静态位置；transform（含长音强调）不改变这些布局坐标。
        const lineWidth = view.inner.offsetWidth;
        for (const w of view.words) {
            for (const u of w.units) {
                const { pa, pb } = skylineUnitPosition(u.left, u.width, lineWidth);
                u.el.style.setProperty('--pa', String(pa));
                u.el.style.setProperty('--pb', String(pb));
            }
        }
    }

    private fit(el: HTMLElement): void {
        const max = this.host.clientWidth * this.maxWidthRatio;
        const w = el.offsetWidth;
        el.style.setProperty('--fit', w > max && w > 0 ? (max / w).toFixed(4) : '1');
    }

    refit(): void {
        for (const el of this.host.querySelectorAll<HTMLElement>('.sk-line')) this.fit(el);
        for (const v of [this.cur, this.next]) if (v) this.measure(v);
    }

    // ---- 每帧 ----

    /** 整行连续的填色边缘位置（相对内层左侧，布局 px） */
    private edgeAt(view: LineView, t: number): number {
        const ws = view.words;
        const half = view.feather / 2;
        if (!ws.length) return 0;
        if (t < ws[0].data.start) return ws[0].left - half * 2;
        for (let i = 0; i < ws.length; i++) {
            const w = ws[i];
            if (t < w.data.start) return ws[i - 1].right + half; // 词间空隙：停在上一个词末尾
            if (t < w.data.end) {
                this.head_.active = true;
                const p = (t - w.data.start) / (w.data.end - w.data.start);
                return w.left - half + (w.right - w.left + half * 2) * p;
            }
        }
        return ws[ws.length - 1].right + half * 2;
    }

    private paint(view: LineView, t: number): void {
        const x = this.edgeAt(view, t);
        this.head_.x = x;
        const f = view.feather;
        for (const w of view.words) {
            // 填色：每个单元的边缘位置 = 整行边缘 - 单元左侧
            for (const u of w.units) {
                let e = x - u.left;
                e = e < -f ? -f : e > u.width + f ? u.width + f : Math.round(e * 10) / 10;
                if (e !== u.last) {
                    u.last = e;
                    u.el.style.setProperty('--edge', `${e}px`);
                }
            }
            const d = w.data;
            const active = t >= d.start && t < d.end;
            if (active !== w.active) {
                w.active = active;
                w.el.classList.toggle('sk-active', active && !w.emph);
            }
            // 上浮：开唱后在至少 1 秒内缓缓上浮（先快后慢）
            const fy =
                this.float > 0 && t > d.start
                    ? Math.round(this.float * easeOut(clamp01((t - d.start) / Math.max(1, d.end - d.start))) * 10000) / 10000
                    : 0;
            if (fy !== w.lastFloat) {
                w.lastFloat = fy;
                w.el.style.transform = fy ? `translateY(${-fy}em)` : '';
            }
            if (w.emph) paintEmphasis(w.emph, d.start, t);
        }
    }

    /**
     * 句内匀速放大：进度 = 从本句换句开始到下一句换句开始。
     * 交给合成器动画（整行一个图层），避免每帧重新栅格化整行文字。
     */
    private grow(view: LineView, idx: number, t: number, playing: boolean): void {
        // 不放大（降低动态效果，或句内放大设成 1）：不建动画，免得为一个不动的 scale(1) 多开一个合成层
        if (this.growFrom === this.growTo) return;
        if (!view.growAnim && this.doc) {
            const lines = this.doc.lines;
            let from: number;
            let to: number;
            if (idx < 0) {
                from = Math.min(0, (lines[0]?.start ?? 0) - this.lead);
                to = (lines[0]?.start ?? 1) - this.lead;
            } else {
                from = lines[idx].start - this.lead;
                to = lines[idx + 1] ? lines[idx + 1].start - this.lead : Math.max(from + 1, lines[idx].end + 2);
            }
            const anim = view.inner.animate([{ transform: `scale(${this.growFrom})` }, { transform: `scale(${this.growTo})` }], {
                duration: Math.max(1, (to - from) * 1000),
                easing: 'linear',
                fill: 'both',
            });
            view.growAnim = new TimedAnim(anim, from);
        }
        view.growAnim?.sync(t, playing);
    }

    /**
     * 间奏圆点：句间（含片头）空隙 ≥ interludeMin 秒时显示。
     * 0.5 秒淡入；随间奏进度依次点亮三个点并轻微呼吸；换句前 0.75 秒先略放大再收缩消失。
     */
    private interlude(idx: number, t: number): void {
        const lines = this.doc?.lines ?? [];
        const next = lines.at(idx + 1);
        let on = false;
        let opacity = 0;
        let scale = 1;
        const lit = [0, 0, 0];
        if (this.interludeMin > 0 && next) {
            const gapStart = idx < 0 ? 1.2 : lines[idx].end + 0.3;
            const gapEnd = next.start - this.lead; // 与换句同时结束
            if (gapEnd - gapStart >= this.interludeMin - 0.3 && t >= gapStart && t < gapEnd) {
                on = true;
                const prog = (t - gapStart) / (gapEnd - gapStart);
                const toEnd = gapEnd - t;
                opacity = clamp01((t - gapStart) / 0.5);
                scale = 1 + 0.06 * Math.sin(((t - gapStart) / 1.6) * Math.PI * 2);
                if (toEnd < 0.75) {
                    const k = 1 - toEnd / 0.75;
                    scale = k < 0.7 ? 1 + 0.15 * easeOut(k / 0.7) : 1.15 * (1 - easeOut((k - 0.7) / 0.3));
                    opacity = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
                }
                for (let i = 0; i < 3; i++) lit[i] = clamp01((prog * 3 - i) * 1.5);
            }
        }
        this.host.toggleAttribute('data-sk-interlude', on);
        const key = on ? `${opacity.toFixed(3)}|${scale.toFixed(3)}|${lit.map((l) => l.toFixed(2)).join(',')}` : '';
        if (key === this.lastDots) return;
        this.lastDots = key;
        this.dots.style.opacity = on ? opacity.toFixed(3) : '0';
        this.dots.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
        this.dotEls.forEach((d, i) => (d.style.opacity = (0.2 + 0.7 * lit[i]).toFixed(3)));
    }
}

/** 长音强调参数（参考 AMLL 的取值：音越长越强，句末最后一个长音再加强） */
function emphasisFor(w: LyricWord, isLast: boolean): Emphasis | null {
    const dur = w.end - w.start;
    const text = w.text.trim();
    const ok = CJK.test(text) ? dur >= 1 : dur >= 1 && text.length > 1 && text.length <= 7;
    if (!ok) return null;
    let du = Math.max(1, dur);
    let amount = du / 2;
    amount = (amount > 1 ? Math.sqrt(amount) : amount ** 3) * 0.6;
    let blur = du / 3;
    blur = (blur > 1 ? Math.sqrt(blur) : blur ** 3) * 0.5;
    if (isLast) {
        amount *= 1.6;
        blur *= 1.5;
        du *= 1.2;
    }
    return { chars: [], du, amount: Math.min(1.2, amount), blur: Math.min(0.8, blur), last: [] };
}

/** 长音强调：逐字依次放大、左右推开、上浮回落并发光（只在强调期间每帧更新这几个字） */
function paintEmphasis(e: Emphasis, start: number, t: number): void {
    const n = e.chars.length;
    for (let i = 0; i < n; i++) {
        const de = start + (e.du / 2.5 / n) * i;
        const t0 = de - 0.4; // 上浮比放大发光提前 0.4 秒开始
        const k = empEase(clamp01((t - de) / e.du));
        const bump = Math.sin(clamp01((t - t0) / (e.du * 1.4)) * Math.PI);
        const key = k < 0.001 && bump < 0.001 ? '' : `${k.toFixed(3)}|${bump.toFixed(3)}`;
        if (key === e.last[i]) continue;
        e.last[i] = key;
        const c = e.chars[i];
        if (!key) {
            c.style.transform = '';
            c.style.textShadow = '';
            continue;
        }
        const scale = 1 + k * 0.1 * e.amount;
        const dx = -k * 0.03 * e.amount * (n / 2 - i);
        const dy = -k * 0.025 * e.amount - bump * 0.05;
        const glow = k * e.blur;
        c.style.transform = `translate(${dx.toFixed(4)}em, ${dy.toFixed(4)}em) scale(${scale.toFixed(4)})`;
        c.style.textShadow =
            glow > 0.005 ? `0 0 ${Math.min(0.3, e.blur * 0.3).toFixed(3)}em color-mix(in srgb, var(--sk-unit-glow) ${(glow * 100).toFixed(3)}%, transparent)` : '';
    }
}

/**
 * 元素相对 ancestor 的水平偏移（布局 px，不含 transform）。
 * 带 transform 的元素会成为子元素的 offsetParent，所以要沿链逐层累加。
 */
function offsetTo(el: HTMLElement, ancestor: HTMLElement): number {
    let x = 0;
    let node: HTMLElement | null = el;
    while (node && node !== ancestor) {
        x += node.offsetLeft;
        node = node.offsetParent as HTMLElement | null;
    }
    return x;
}
