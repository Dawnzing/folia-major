import type { VisualizerSharedProps, VisualizerSongHandoff } from '../definition';

// src/components/visualizer/skyline/skylineSongHandoff.ts
// 混音过渡（automix / 交叉淡入淡出）里天际画哪一首：声音交叉点（交接进度过半）之前是正在播的这首，
// 之后是下一首——歌词、歌词时钟、歌名、封面和主题一起换。换的那一刻主歌词照常离场 / 淡入、
// 两侧词云新旧交叉淡化（SkylineEngine.setLines）；过渡结束时宿主再给一遍同一首的歌词，引擎认出来不再重摆。

/** 交接进度过了这里（声音交叉点）就画下一首 */
export const SKYLINE_HANDOFF_SWITCH = 0.5;

export type SkylineSongView = Pick<
    VisualizerSharedProps,
    'songTitle' | 'songArtist' | 'coverUrl' | 'lines' | 'currentTime' | 'currentLineIndex' | 'theme' | 'subtitleTheme'
>;

export const skylineShowsIncoming = (progress: number): boolean => progress >= SKYLINE_HANDOFF_SWITCH;

/** 画面上的那首歌：没有交接或还没过交叉点时是 props 里的，过了之后是交接里的下一首 */
export const resolveSkylineSongView = (
    shown: SkylineSongView,
    handoff: VisualizerSongHandoff | null | undefined,
    crossed: boolean,
): SkylineSongView => (
    handoff && crossed
        ? {
            songTitle: handoff.songTitle,
            songArtist: handoff.songArtist,
            coverUrl: handoff.coverUrl,
            lines: handoff.lines,
            currentTime: handoff.currentTime,
            currentLineIndex: handoff.currentLineIndex,
            theme: handoff.theme,
            subtitleTheme: handoff.subtitleTheme,
        }
        : shown
);
