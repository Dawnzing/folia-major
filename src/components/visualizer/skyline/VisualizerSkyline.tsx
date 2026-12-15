import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotionFor } from '../../../hooks/useReducedMotionFor';
import { BEAT_EFFECT_IDS } from '../../../services/beatFx/beatEffects';
import { getBeatEffectStrength, getBeatFxFiredCounts, isBeatFxReady } from '../../../services/beatFx/beatFxLive';
import { extractRepresentativeColors } from '../../../utils/colorExtractor';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../../../utils/fontStacks';
import { getLineRenderEndTime } from '../../../utils/lyrics/renderHints';
import { DEFAULT_SUBTITLE_OVERLAY_LAYOUT, withSubtitleOverlayUpcomingPreview } from '../../../utils/lyrics/subtitleOverlayLayout';
import type { VisualizerSharedProps } from '../definition';
import { useLyricRenderQuality } from '../renderQuality/useLyricRenderQuality';
import { useVisualizerRuntime } from '../runtime';
import VisualizerShell from '../VisualizerShell';
import VisualizerSubtitleOverlay from '../VisualizerSubtitleOverlay';
import { resolveSubtitleFontSizes } from '../subtitleFontSizes';
import { SkylineEngine } from './skylineEngine';
import { skylineSeesThrough } from './skylineBackdrop';
import { resolveSkylineBeatFire, type SkylineBeatCounts, type SkylineBeatFire, type SkylineSmartBeat } from './skylineBeatFx';
import { fromFoliaLines } from './skylineLyrics';
import { resolveSkylineSongView, skylineShowsIncoming } from './skylineSongHandoff';
import { resolveSkylineSubtitles, skylineBottomLayout } from './skylineSubtitles';
import skylineTuning from './tuning';
import { SKYLINE_FONT_STACK, SKYLINE_FONT_STACK_JA } from './types';

// src/components/visualizer/skyline/VisualizerSkyline.tsx
// 天际的 React 外壳：把不依赖 React 的 SkylineEngine 挂进共享外壳，用自己的 RAF 循环读 currentTime 驱动它。
// React 只负责挂载和离散输入（歌词、主题、字体、tuning），逐帧的时间和音频能量不进 state。

// 缓存进行中和已完成的取色，限制条目数并按插入顺序淘汰。
const coverCache = new Map<string, Promise<string[] | null>>();
const cachedCoverColors = (url: string): Promise<string[] | null> => {
    const cached = coverCache.get(url);
    if (cached) return cached;
    const pending = extractRepresentativeColors(url, 5).then(colors => colors.length ? colors : null).catch(() => null);
    coverCache.set(url, pending);
    if (coverCache.size > 32) {
        const oldest = coverCache.keys().next().value;
        if (oldest !== undefined) coverCache.delete(oldest);
    }
    return pending;
};

/**
 * 音频能量统一到 0～1：主播放器 / OBS 给的是 0～255（audioPower、audioBands.bass），
 * 预览时钟和引擎内部按 0～1 计算（与 sonnetShotMg.ts 同一写法）。
 */
const normalizeAudioLevel = (value: number) => Math.min(1, Math.max(0, value > 1 ? value / 255 : value));

/**
 * 这一帧的智能拍点输入（skyline.beatSparks）。降低动态效果 / 静态模式、暂停、效果关着或拍点没就绪时为 null，
 * 引擎回到自己的低频起音检测（降低动态效果时律动强度为 0，什么都不发）：关掉智能动感时的画面与接入之前一样。
 */
const resolveSmartBeat = (fire: SkylineBeatFire, calm: boolean, paused: boolean): SkylineSmartBeat | null => {
    if (calm || paused || !isBeatFxReady()) return null;
    const strength = getBeatEffectStrength(BEAT_EFFECT_IDS.skylineBeatSparks);
    if (strength <= 0) return null;
    return { strength, beat: fire.beat, downbeat: fire.downbeat };
};

const VisualizerSkyline: React.FC<VisualizerSharedProps> = ({
    currentTime: shownTime,
    currentLineIndex: shownLineIndex,
    lines: shownLines,
    theme: shownTheme,
    subtitleTheme: shownSubtitleTheme,
    audioPower,
    audioBands,
    paused = false,
    showText = true,
    isDaylight = false,
    lyricsFontScale = 1,
    subtitleFontScale = 1,
    subtitleOverlayOpacity,
    subtitleOverlayBackground,
    subtitleUpcomingLyricsBlur,
    isPlayerChromeHidden = false,
    hideTranslationSubtitle = false,
    subtitleOverlayLayout,
    isPreviewMode = false,
    staticMode = false,
    coverUrl: shownCoverUrl,
    songTitle: shownTitle,
    songArtist: shownArtist,
    songHandoff = null,
    visualizerTunings,
    ...sharedProps
}) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const engineRef = useRef<SkylineEngine | null>(null);

    // 混音过渡：过了声音交叉点就画下一首（skylineSongHandoff.ts）。存成 state，交接的每一帧不重渲染
    const handoffProgress = songHandoff?.progress ?? null;
    const readCrossed = () => (handoffProgress ? skylineShowsIncoming(handoffProgress.get()) : false);
    const [handoffCrossed, setHandoffCrossed] = useState(readCrossed);
    const [crossedFor, setCrossedFor] = useState(handoffProgress);
    if (crossedFor !== handoffProgress) {
        // 换了一次交接（或交接结束）：在这一次渲染里就读，别先按旧值画一帧
        setCrossedFor(handoffProgress);
        setHandoffCrossed(readCrossed());
    }
    useEffect(() => {
        if (!handoffProgress) return undefined;
        // 只在跨过交叉点的那一下写 state：进度每帧都在变，无条件写会让每一帧都重渲染
        let crossed = skylineShowsIncoming(handoffProgress.get());
        setHandoffCrossed(crossed);
        return handoffProgress.on('change', (value) => {
            const next = skylineShowsIncoming(value);
            if (next === crossed) return;
            crossed = next;
            setHandoffCrossed(next);
        });
    }, [handoffProgress]);
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        subtitleTheme,
        coverUrl,
        songTitle,
        songArtist,
    } = resolveSkylineSongView({
        currentTime: shownTime,
        currentLineIndex: shownLineIndex,
        lines: shownLines,
        theme: shownTheme,
        subtitleTheme: shownSubtitleTheme,
        coverUrl: shownCoverUrl,
        songTitle: shownTitle,
        songArtist: shownArtist,
    }, songHandoff, handoffCrossed);

    // 降低动态效果（设置里「天际歌词」一项，或跟随系统）与静态模式：换句只淡入淡出，没有放大、推进和粒子
    const reduceMotion = useReducedMotionFor('skyline');
    const calm = staticMode || reduceMotion;

    const tuning = skylineTuning.read(visualizerTunings);
    const seeThrough = skylineSeesThrough(tuning, sharedProps.background, isPreviewMode);
    // 天际衬线是样式自己的字体（与原视频一致）；也可以改为跟随主题字体。字重始终走主题
    const themeStack = resolveThemeFontStack(theme);
    const fontStack = tuning.fontMode === 'theme' ? themeStack : SKYLINE_FONT_STACK;
    const fontStackJa = tuning.fontMode === 'theme' ? themeStack : SKYLINE_FONT_STACK_JA;
    const fontWeight = resolveThemeFontWeight(theme, 700);
    // 用户的歌词字号倍率乘在样式自己的字号倍率上
    const effectiveTuning = useMemo(() => ({ ...tuning, lyricScale: tuning.lyricScale * lyricsFontScale }), [tuning, lyricsFontScale]);
    const skyLines = useMemo(() => fromFoliaLines(lines), [lines]);
    // 词云画布的全局分辨率挡位（天际没有自己的一份覆盖）。预览格子用原始密度，不额外超采样
    const renderQuality = useLyricRenderQuality();
    const renderScale = isPreviewMode ? 1 : renderQuality.scale;

    // 底部字幕（译文 / 下一句）与其他样式共用同一套运行时与字号
    const { activeLine, recentCompletedLine, nextLines } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });
    const { translationFontSize, upcomingFontSize } = resolveSubtitleFontSizes(lyricsFontScale);
    const overlayLayout = subtitleOverlayLayout ?? DEFAULT_SUBTITLE_OVERLAY_LAYOUT;
    // 主歌词下方显示译文（previewSlot = subtitle）时每句的译文行；这首歌没有译文、或用户隐藏了字幕时为 null
    const subtitles = useMemo(
        () => resolveSkylineSubtitles(skyLines, tuning.previewSlot, overlayLayout, hideTranslationSubtitle),
        [skyLines, tuning.previewSlot, overlayLayout, hideTranslationSubtitle],
    );
    // 底部字幕：
    // - 主歌词下方显示译文时，去掉已经挪上去的译文 / 罗马音行，什么都不剩就不显示；
    // - 否则天际自己在主歌词下方预告下一句：字幕行在这一句上没东西可显示（没有译文）时，不再用后面几句顶替，
    //   否则下一句会出现两遍。用户在布局里明确选的行（含「下一句」）照常显示
    const bottomLayout = subtitles ? skylineBottomLayout(overlayLayout) : withSubtitleOverlayUpcomingPreview(overlayLayout, false);

    // 逐帧循环读的输入放在 ref 里：MotionValue 换了对象（换歌交接）也不用重建引擎
    const live = useRef({ currentTime, audioPower, audioBands, paused, showText, calm });
    // 挂载时要用的离散输入的最新值
    const initial = useRef({
        effectiveTuning, fontStack, fontStackJa, fontWeight, skyLines, subtitles, songTitle, songArtist, theme, calm, preview: isPreviewMode, renderScale,
    });
    useLayoutEffect(() => {
        live.current = { currentTime, audioPower, audioBands, paused, showText, calm };
        initial.current = {
            effectiveTuning, fontStack, fontStackJa, fontWeight, skyLines, subtitles, songTitle, songArtist, theme, calm, preview: isPreviewMode, renderScale,
        };
    });

    // 挂载引擎与逐帧循环：只挂一次，之后的变化由下面几个 effect 送进去
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const init = initial.current;
        const engine = new SkylineEngine(host, init.effectiveTuning, init.fontStack, init.fontWeight, init.fontStackJa, {
            preview: init.preview,
            renderScale: init.renderScale,
        });
        engine.setThemeColors(init.theme, true);
        engine.setWordColors(init.theme.wordColors, init.effectiveTuning.colorMode, init.effectiveTuning.keywordColors);
        engine.setCalm(init.calm);
        engine.setLines(init.skyLines, init.songTitle, init.songArtist);
        engine.setSubtitles(init.subtitles);
        engineRef.current = engine;
        let raf = 0;
        let last = performance.now();
        // 上一帧的累计拍数（只增不减，跨歌、跳转都算数）：隐藏歌词时也照旧跟上，
        // 否则恢复显示时会把隐藏期间攒下的拍一次性爆出来
        let fired: SkylineBeatCounts | null = null;
        const tick = (now: number) => {
            const dt = (now - last) / 1000;
            last = now;
            const v = live.current;
            const counts = getBeatFxFiredCounts();
            const fire = resolveSkylineBeatFire(fired, counts);
            fired = { beats: counts.beats, downbeats: counts.downbeats };
            // 宿主隐藏歌词时整个 frame 跳过（不更新、不画）；恢复时由下面的 effect 补画一帧
            if (v.showText) {
                engine.frame(v.currentTime.get(), dt, !v.paused, {
                    energy: normalizeAudioLevel(v.audioPower.get()),
                    bass: normalizeAudioLevel(v.audioBands.bass.get()),
                    smart: resolveSmartBeat(fire, v.calm, v.paused),
                });
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => {
            cancelAnimationFrame(raf);
            engine.dispose();
            engineRef.current = null;
        };
    }, []);

    useEffect(() => {
        let active = true;
        if (tuning.colorMode !== 'cover' || !coverUrl) {
            engineRef.current?.setCoverColors(null);
        } else {
            // 保留旧颜色直到新封面取色完成；cleanup 阻止过期请求覆盖新歌。
            void cachedCoverColors(coverUrl).then(colors => {
                if (active) engineRef.current?.setCoverColors(colors);
            });
        }
        return () => { active = false; };
    }, [coverUrl, tuning.colorMode]);

    useEffect(() => {
        engineRef.current?.setLines(skyLines, songTitle, songArtist);
    }, [skyLines, songTitle, songArtist]);

    useEffect(() => {
        engineRef.current?.setSubtitles(subtitles);
    }, [subtitles]);

    useEffect(() => {
        engineRef.current?.setCalm(calm);
    }, [calm]);

    useEffect(() => {
        // 跟随主题色时：强调色作已唱色，主色作未唱色，次色参与已唱渐变的第二色
        engineRef.current?.setThemeColors({
            accentColor: theme.accentColor,
            primaryColor: theme.primaryColor,
            secondaryColor: theme.secondaryColor,
        });
    }, [theme.accentColor, theme.primaryColor, theme.secondaryColor]);

    useEffect(() => {
        engineRef.current?.setWordColors(theme.wordColors, tuning.colorMode, tuning.keywordColors);
    }, [theme.wordColors, tuning.colorMode, tuning.keywordColors]);

    useEffect(() => {
        engineRef.current?.setFont(fontStack, fontWeight, fontStackJa);
    }, [fontStack, fontStackJa, fontWeight]);

    useEffect(() => {
        engineRef.current?.setTuning(effectiveTuning);
    }, [effectiveTuning]);

    useEffect(() => {
        engineRef.current?.setRenderScale(renderScale);
    }, [renderScale]);

    useEffect(() => {
        // 从隐藏恢复：立即按当前时间补画一帧（隐藏期间引擎没跑）
        if (showText) engineRef.current?.invalidate();
    }, [showText]);

    return (
        <VisualizerShell
            theme={theme}
            audioPower={audioPower}
            audioBands={audioBands}
            sharedProps={{ ...sharedProps, isDaylight, paused }}
            renderBackground={seeThrough}
            className="visualizer-skyline"
        >
            <div
                ref={hostRef}
                className={`absolute inset-0 pointer-events-none${seeThrough ? ' sk-follow-backdrop' : ''}`}
                style={{ opacity: showText ? 1 : 0, '--sk-backdrop-dim': tuning.backdropDim } as React.CSSProperties}
            />
            <VisualizerSubtitleOverlay
                showText={showText}
                activeLine={activeLine}
                recentCompletedLine={recentCompletedLine}
                nextLines={nextLines}
                theme={theme}
                subtitleTheme={subtitleTheme}
                translationFontSize={translationFontSize}
                upcomingFontSize={upcomingFontSize}
                subtitleOverlayOpacity={subtitleOverlayOpacity}
                subtitleOverlayBackground={subtitleOverlayBackground}
                subtitleUpcomingLyricsBlur={subtitleUpcomingLyricsBlur}
                subtitleFontScale={subtitleFontScale}
                isPlayerChromeHidden={isPlayerChromeHidden}
                hideTranslationSubtitle={hideTranslationSubtitle || !bottomLayout}
                subtitleOverlayLayout={bottomLayout ?? undefined}
            />
        </VisualizerShell>
    );
};

export default VisualizerSkyline;
