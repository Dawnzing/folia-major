import { describe, expect, it } from 'vitest';
import { visualizerWantsBeats } from '@/components/visualizer/beatClockTargets';
import { getVisualizerRegistryEntry } from '@/components/visualizer/registry';
import { BEAT_EFFECT_IDS } from '@/services/beatFx/beatEffects';
import en from '@/i18n/locales/en';
import idLocale from '@/i18n/locales/in';
import vi from '@/i18n/locales/vi';
import zhCN from '@/i18n/locales/zh-CN';
import {
    createSkylineBeatState,
    resolveSkylineBeatFire,
    SKYLINE_BASS_ONSET_BURST,
    SKYLINE_BEAT_BURST,
    SKYLINE_DOWNBEAT_BURST,
    SKYLINE_MAX_BEAT_STEP,
    skylineBeatBurst,
    skylineBeatPeak,
    stepSkylineBassBeat,
    stepSkylineSmartBeat,
    type SkylineBeatFire,
} from '@/components/visualizer/skyline/skylineBeatFx';

// test/unit/visualizer/skylineBeatFx.test.ts
// 天际的律动输入：智能动感模式的拍点（爆发量与包络）与自写的低频起音检测（关掉或没就绪时的回退）。

const fire = (downbeat: boolean): SkylineBeatFire => ({ beat: true, downbeat });

/** 跑一串帧：每帧推进 1/60 秒，只在 `beats` 里给的帧上落拍 */
const run = (
    frames: number,
    step: (state: ReturnType<typeof createSkylineBeatState>, index: number) => ReturnType<typeof stepSkylineSmartBeat>,
) => {
    let state = createSkylineBeatState();
    const out = [];
    for (let index = 0; index < frames; index += 1) {
        const frame = step(state, index);
        state = frame.state;
        out.push(frame);
    }
    return out;
};

describe('智能拍点 → 包络与爆发', () => {
    it('重拍比普通拍爆得更多、包络也更高', () => {
        expect(skylineBeatPeak(false, 1)).toBeCloseTo(0.6);
        expect(skylineBeatPeak(true, 1)).toBeCloseTo(1);
        expect(skylineBeatBurst(true, 1)).toBe(SKYLINE_DOWNBEAT_BURST);
        expect(skylineBeatBurst(false, 1)).toBe(SKYLINE_BEAT_BURST);
        expect(skylineBeatBurst(true, 1)).toBeGreaterThan(skylineBeatBurst(false, 1) * 1.5);
    });

    it('强度缩放爆发量，并把包络压在 1 以内', () => {
        expect(skylineBeatBurst(false, 0.5)).toBe(SKYLINE_BEAT_BURST * 0.5);
        expect(skylineBeatBurst(false, 2)).toBe(SKYLINE_BEAT_BURST * 2);
        expect(skylineBeatBurst(true, 0)).toBe(0);
        expect(skylineBeatPeak(true, 2)).toBe(1);
        expect(skylineBeatPeak(true, 0.5)).toBeLessThan(skylineBeatPeak(true, 1));
        expect(skylineBeatPeak(true, 0)).toBeCloseTo(0.5);
    });

    it('新拍把包络抬到峰值，拍与拍之间按指数衰减，且只在这一帧给爆发量', () => {
        const frames = run(6, (state, index) => stepSkylineSmartBeat(state, index === 0 ? fire(true) : { beat: false, downbeat: false }, 1, 1 / 60));
        expect(frames[0].onset).toBe(true);
        expect(frames[0].burst).toBe(SKYLINE_DOWNBEAT_BURST);
        expect(frames[0].state.env).toBeCloseTo(1);
        expect(frames.slice(1).every(frame => !frame.onset && frame.burst === 0)).toBe(true);
        expect(frames[5].state.env).toBeLessThan(frames[0].state.env);
    });

    it('普通拍与重拍先后落下时，各自按自己的高度和爆发量重起', () => {
        const first = stepSkylineSmartBeat(createSkylineBeatState(), fire(false), 1, 1 / 60);
        const second = stepSkylineSmartBeat(first.state, fire(true), 1, 1 / 60);
        expect(first.state.env).toBeCloseTo(0.6);
        expect(first.burst).toBe(SKYLINE_BEAT_BURST);
        expect(second.state.env).toBeCloseTo(1);
        expect(second.burst).toBe(SKYLINE_DOWNBEAT_BURST);
    });

    it('暂停（dt 为 0）只让包络回落，不把旧包络冻在峰值上', () => {
        const lit = stepSkylineSmartBeat(createSkylineBeatState(), fire(true), 1, 1 / 60);
        const paused = stepSkylineSmartBeat(lit.state, { beat: false, downbeat: false }, 1, 0);
        expect(paused.state.env).toBeCloseTo(lit.state.env);
        expect(paused.onset).toBe(false);
    });
});

describe('累计拍数 → 这一帧的拍点', () => {
    it('第一帧只当基线，不出拍', () => {
        expect(resolveSkylineBeatFire(null, { beats: 12, downbeats: 3 })).toEqual({ beat: false, downbeat: false });
    });

    it('普通拍与重拍分得开', () => {
        expect(resolveSkylineBeatFire({ beats: 4, downbeats: 1 }, { beats: 5, downbeats: 1 })).toEqual({ beat: true, downbeat: false });
        expect(resolveSkylineBeatFire({ beats: 4, downbeats: 1 }, { beats: 5, downbeats: 2 })).toEqual({ beat: true, downbeat: true });
    });

    it('没新拍时不出拍', () => {
        expect(resolveSkylineBeatFire({ beats: 9, downbeats: 2 }, { beats: 9, downbeats: 2 }).beat).toBe(false);
    });

    it('跳了很多拍（卡顿、隐藏后回来）也只当一拍，不一次爆一大簇', () => {
        const many = resolveSkylineBeatFire({ beats: 0, downbeats: 0 }, { beats: SKYLINE_MAX_BEAT_STEP * 4, downbeats: 2 });
        expect(many).toEqual({ beat: true, downbeat: true });
        const frame = stepSkylineSmartBeat(createSkylineBeatState(), many, 1, 1 / 60);
        expect(frame.burst).toBe(SKYLINE_DOWNBEAT_BURST);
        expect(frame.state.env).toBeCloseTo(1);
    });
});

describe('智能拍点不可用时回退到自写的低频检测', () => {
    /** 先跑一段稳态低频让滑动均值跟上（起手那几帧的"从 0 起音"不算在观察里） */
    const warmedState = (bass = 0.2) => {
        let state = createSkylineBeatState();
        for (let index = 0; index < 240; index += 1) state = stepSkylineBassBeat(state, bass, 1 / 60).state;
        return state;
    };

    /** 一段平缓的低频之后突然抬高：自写检测应当只在那一帧出拍 */
    const onsetsOf = (basses: readonly number[], dt = 1 / 60) => {
        let state = warmedState();
        const onsets: number[] = [];
        basses.forEach((bass, index) => {
            const frame = stepSkylineBassBeat(state, bass, dt);
            state = frame.state;
            if (frame.onset) onsets.push(index);
        });
        return onsets;
    };

    it('低频突然高出滑动均值时算一拍，其余帧不出拍', () => {
        const quiet = new Array<number>(60).fill(0.2);
        const basses = [...quiet, 0.9, 0.3, 0.3, 0.3];
        expect(onsetsOf(basses)).toEqual([60]);
    });

    it('平缓的低频不出拍', () => {
        expect(onsetsOf(new Array<number>(120).fill(0.25))).toEqual([]);
    });

    it('两拍之间太近只认第一拍', () => {
        const basses = [...new Array<number>(60).fill(0.2), 0.9, 0.9];
        expect(onsetsOf(basses)).toEqual([60]);
    });

    it('回退的爆发量与接入智能动感之前一致：包络乘每拍粒子数', () => {
        let state = warmedState();
        let burst = 0;
        let env = 0;
        for (let index = 0; index < 62; index += 1) {
            const frame = stepSkylineBassBeat(state, index === 60 ? 0.9 : 0.2, 1 / 60);
            state = frame.state;
            if (frame.onset) {
                burst = frame.burst;
                env = frame.state.env;
            }
        }
        expect(env).toBeGreaterThan(0);
        expect(burst).toBeCloseTo(SKYLINE_BASS_ONSET_BURST * env);
    });

    it('暂停（dt 为 0）不积累起音、也不推滑动均值', () => {
        const lit = stepSkylineBassBeat(createSkylineBeatState(), 0.9, 1 / 60);
        const paused = stepSkylineBassBeat(lit.state, 1, 0);
        expect(paused.onset).toBe(false);
        expect(paused.state.bassAvg).toBe(lit.state.bassAvg);
        expect(paused.state.sinceBeat).toBe(lit.state.sinceBeat);
    });
});

describe('动感效果在 entry 上的登记与文案', () => {
    const locales = { en, 'zh-CN': zhCN, in: idLocale, vi };

    it('天际声明「随拍星火」，读 beat_this 的拍点，没有停用', () => {
        const effect = (getVisualizerRegistryEntry('skyline').beatEffects ?? [])
            .find(candidate => candidate.id === BEAT_EFFECT_IDS.skylineBeatSparks);
        expect(effect?.source).toBe('beats');
        expect(effect?.nameKey).toBe('options.beatEffect_skylineBeatSparks');
        expect(effect?.descKey).toBe('options.beatEffect_skylineBeatSparksDesc');
        expect(effect?.retired).toBeUndefined();
    });

    it('四份语言都有名字和说明', () => {
        for (const [name, bundle] of Object.entries(locales)) {
            const options = bundle.options as Record<string, string>;
            expect(options.beatEffect_skylineBeatSparks, name).toBeTruthy();
            expect(options.beatEffect_skylineBeatSparksDesc, name).toBeTruthy();
        }
        expect((zhCN.options as Record<string, string>).beatEffect_skylineBeatSparks).toBe('随拍星火');
        expect((en.options as Record<string, string>).beatEffect_skylineBeatSparks).toBe('Beat Sparks');
    });

    it('智能动感模式开着时天际要 beat_this 的拍点，关掉这个效果就不要了', () => {
        const settings = (mode: 'on' | 'off'): Parameters<typeof visualizerWantsBeats>[0] => ({
            smartBeat: { mode, effects: {} },
            visualizerMode: 'skyline',
            visualizerBackgroundMode: null,
        });
        expect(visualizerWantsBeats(settings('on'))).toBe(true);
        expect(visualizerWantsBeats(settings('off'))).toBe(false);
    });
});
