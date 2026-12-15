import type { Line, SubtitleOverlayLayout } from '../../../types';
import { resolveLyricAlternateText, type SubtitleTrackRole } from '../../../utils/lyrics/alternateText';
import { getSubtitleOverlayRows, parseSubtitleOverlayLayout } from '../../../utils/lyrics/subtitleOverlayLayout';
import type { SkylinePreviewSlot } from './types';

// src/components/visualizer/skyline/skylineSubtitles.ts
// 「主歌词下方显示译文」：显示哪几种副文本、每句的副文本行、以及底部字幕让出哪些行（纯函数，可单测）。
// 显示什么由用户的底部字幕布局决定（译文 / 罗马音、顺序），天际的 previewSlot 只决定放在哪里。

type AlternateSource = Pick<Line, 'translation' | 'romanization' | 'alternateTexts'>;

/** 有字母或数字才算可读（「//」「......」这类占位不显示），与共享底部字幕同一规则 */
const isReadable = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

const isAlternateRole = (row: string): row is SubtitleTrackRole => row === 'translation' || row === 'romanization';

/** 主歌词下方要显示的副文本种类，按底部字幕布局里的顺序；布局里没有译文 / 罗马音行时用译文 */
export const skylineSubtitleRoles = (layout: SubtitleOverlayLayout): SubtitleTrackRole[] => {
    const roles = getSubtitleOverlayRows(layout).filter(isAlternateRole);
    return roles.length ? roles : ['translation'];
};

/** 一句的副文本行：缺的、不可读的、与正文相同的（已是拉丁字母的歌词常把罗马音填成原文）、重复的都不要 */
export const skylineSubtitleRows = (line: AlternateSource, text: string, roles: readonly SubtitleTrackRole[]): string[] => {
    const rows: string[] = [];
    const own = text.trim();
    for (const role of roles) {
        const row = resolveLyricAlternateText(line, role);
        if (!row || !isReadable(row) || row === own || rows.includes(row)) continue;
        rows.push(row);
    }
    return rows;
};

/**
 * 每句的副文本行（与 lines 一一对应）；不显示译文时为 null，主歌词下方照旧预告下一句：
 * 选了「下一句」、用户隐藏了字幕、或者这首歌一句译文都没有。
 */
export const resolveSkylineSubtitles = (
    lines: readonly (AlternateSource & { text: string })[],
    slot: SkylinePreviewSlot,
    layout: SubtitleOverlayLayout,
    hidden: boolean,
): string[][] | null => {
    if (slot !== 'subtitle' || hidden) return null;
    const roles = skylineSubtitleRoles(layout);
    const rows = lines.map(line => skylineSubtitleRows(line, line.text, roles));
    return rows.some(r => r.length) ? rows : null;
};

/**
 * 主歌词下方显示译文时，底部字幕去掉译文 / 罗马音行（已经挪到主歌词下方，避免同一句译文出现两次）。
 * 剩下的行以「当前句」开头时保留（只显示这些行，不再用后面几句顶替）；什么都不剩时返回 null，不显示底部字幕。
 */
export const skylineBottomLayout = (layout: SubtitleOverlayLayout): SubtitleOverlayLayout | null => {
    const rows = getSubtitleOverlayRows(layout).filter(row => !isAlternateRole(row));
    if (rows[0] !== 'current') return null;
    return parseSubtitleOverlayLayout(`${rows.join('+')}|only`);
};
