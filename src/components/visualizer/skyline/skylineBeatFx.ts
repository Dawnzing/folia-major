// src/components/visualizer/skyline/skylineBeatFx.ts
// 天际律动的两种来源，都是纯函数、纯状态：一是智能动感模式的拍点（beat_this，经 beatFxLive 的计数），
// 二是样式自己的低频起音检测。引擎只保存一份 SkylineBeatState，不在这里碰 React 或全局服务。
//
// 律动只作用于粒子与正在唱的那个词的光晕：两侧词云绝不接律动（会"心跳"，见 README 的「运动规律」）。

/** 一拍额外爆发的粒子数（普通拍 / 小节第一拍）：重拍明显更多 */
export const SKYLINE_BEAT_BURST = 9;
export const SKYLINE_DOWNBEAT_BURST = 20;
/** 自写低频检测每拍爆发的粒子数，乘包络与律动强度：与接入智能动感之前完全一致 */
export const SKYLINE_BASS_ONSET_BURST = 14;
/** 包络的指数衰减速度（1/s）；--sk-pulse 与粒子都由它回落 */
export const SKYLINE_BEAT_DECAY = 5;
/** 自写检测里两拍至少隔这么久（秒） */
export const SKYLINE_BASS_BEAT_GAP = 0.22;
/** 自写检测认为起音的门槛：低频要高出滑动均值这么多再加这个底 */
export const SKYLINE_BASS_ONSET_RATIO = 1.35;
export const SKYLINE_BASS_ONSET_FLOOR = 0.05;
/** 一帧最多认几拍：掉帧、后台标签页回来时累计的拍不要一口气爆完 */
export const SKYLINE_MAX_BEAT_STEP = 2;

/** 律动状态：包络、距上一拍多久、低频滑动均值（只有自写检测用） */
export interface SkylineBeatState {
    /** 律动包络 0～1 */
    env: number;
    /** 距上一拍多久（秒） */
    sinceBeat: number;
    /** 低频滑动均值 */
    bassAvg: number;
}

export const createSkylineBeatState = (): SkylineBeatState => ({ env: 0, sinceBeat: 1, bassAvg: 0 });

/** 这一帧的智能拍点输入；strength 是智能动感模式里这个效果的强度（0～2） */
export interface SkylineSmartBeat {
    strength: number;
    beat: boolean;
    downbeat: boolean;
}

/** beatFxLive 的累计拍数（只增不减） */
export interface SkylineBeatCounts {
    beats: number;
    downbeats: number;
}

export interface SkylineBeatFire {
    beat: boolean;
    downbeat: boolean;
}

export const NO_SKYLINE_BEAT_FIRE: SkylineBeatFire = { beat: false, downbeat: false };

/**
 * 这一帧是否新落下一拍：拿上一帧的累计拍数比。
 *
 * `previous` 为 null（第一帧、刚换歌）时只当基线、不出拍。一次跨过很多拍（卡顿、后台标签页、
 * 隐藏歌词后回来）也只当一拍，且优先当成重拍，不把攒下的拍一口气爆出来。
 */
export const resolveSkylineBeatFire = (previous: SkylineBeatCounts | null, next: SkylineBeatCounts): SkylineBeatFire => {
    if (!previous) return NO_SKYLINE_BEAT_FIRE;
    if (next.beats - previous.beats <= 0) return NO_SKYLINE_BEAT_FIRE;
    if (next.downbeats - previous.downbeats > 0) return { beat: true, downbeat: true };
    return { beat: true, downbeat: false };
};

/** 一拍把包络置到多高：重拍 1、普通拍 0.6，乘 0.5 + 0.5 × 强度后不超过 1 */
export const skylineBeatPeak = (downbeat: boolean, strength: number): number =>
    Math.min(1, Math.max(0, (downbeat ? 1 : 0.6) * (0.5 + 0.5 * strength)));

/** 一拍额外爆发的粒子数（已乘效果强度，未乘律动强度） */
export const skylineBeatBurst = (downbeat: boolean, strength: number): number =>
    Math.max(0, (downbeat ? SKYLINE_DOWNBEAT_BURST : SKYLINE_BEAT_BURST) * strength);

/** 一帧律动的结果；burst 是这一帧要补发的粒子数 */
export interface SkylineBeatFrame {
    state: SkylineBeatState;
    /** 这一帧新落下一拍：触发粒子爆发 */
    onset: boolean;
    burst: number;
}

/** 智能拍点驱动的这一帧：包络按指数衰减，新拍把它抬到峰值并给出爆发量。 */
export const stepSkylineSmartBeat = (
    state: SkylineBeatState,
    fire: SkylineBeatFire,
    strength: number,
    dt: number,
): SkylineBeatFrame => {
    const step = Math.max(0, dt);
    const env = state.env * Math.exp(-step * SKYLINE_BEAT_DECAY);
    if (!fire.beat) return { state: { ...state, env, sinceBeat: state.sinceBeat + step }, onset: false, burst: 0 };
    return {
        state: { ...state, env: Math.max(env, skylineBeatPeak(fire.downbeat, strength)), sinceBeat: 0 },
        onset: true,
        burst: skylineBeatBurst(fire.downbeat, strength),
    };
};

/**
 * 样式自己的低频起音检测驱动的这一帧：低频突然高出滑动均值时算一拍。智能动感模式关着、
 * 效果关着或拍点还没就绪时走这条路，画面与接入智能动感之前一模一样。
 */
export const stepSkylineBassBeat = (state: SkylineBeatState, bass: number, dt: number): SkylineBeatFrame => {
    const step = Math.max(0, dt);
    const env = state.env * Math.exp(-step * SKYLINE_BEAT_DECAY);
    // 暂停（dt 为 0）只让包络回落：不积累起音，也不推均值
    if (step <= 0) return { state: { ...state, env }, onset: false, burst: 0 };
    const sinceBeat = state.sinceBeat + step;
    const bassAvg = state.bassAvg + (bass - state.bassAvg) * (1 - Math.exp(-step * 2));
    if (bass > bassAvg * SKYLINE_BASS_ONSET_RATIO + SKYLINE_BASS_ONSET_FLOOR && sinceBeat > SKYLINE_BASS_BEAT_GAP) {
        const peak = Math.min(1, Math.max(0, (bass - bassAvg) * 3));
        return {
            state: { env: peak, sinceBeat: 0, bassAvg },
            onset: true,
            burst: SKYLINE_BASS_ONSET_BURST * peak,
        };
    }
    return { state: { env, sinceBeat, bassAvg }, onset: false, burst: 0 };
};
