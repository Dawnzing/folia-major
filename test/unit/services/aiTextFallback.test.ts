import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateThemeFromLyrics, isMissingAiApiKeyError } from '@/services/aiText';

// 网页连接或路由不可用时回退封面取色，服务商 JSON 错误和桌面错误保持原样。
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe.each(['gemini', 'openai'])('web theme fallback for %s', aiProvider => {
    it.each([
        ['HTML 404', () => new Response('<html>Not Found</html>', { status: 404 })],
        ['HTML 405', () => new Response('<html>Method Not Allowed</html>', { status: 405 })],
        ['JSON 404', () => Response.json({ error: 'Not Found' }, { status: 404 })],
        ['JSON 405', () => Response.json({ error: 'Method Not Allowed' }, { status: 405 })],
        ['HTML 200', () => new Response('<html>Vite SPA</html>')],
        ['HTML 502', () => new Response('<html>Bad Gateway</html>', { status: 502 })],
        ['broken JSON', () => new Response('{', { headers: { 'Content-Type': 'application/json' } })],
        ['empty 204', () => new Response(null, { status: 204 })],
        ['missing key', () => Response.json({ error: 'Server configuration error' }, { status: 503 })],
    ])('uses the cover fallback on %s', async (_name, answer) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.stubGlobal('window', { __FOLIA_RUNTIME_CONFIG__: { aiProvider } });
        vi.stubGlobal('fetch', vi.fn(async () => answer()));
        const error = await generateThemeFromLyrics('la la').catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(Error);
        expect(isMissingAiApiKeyError(error)).toBe(true);
    });

    it.each([
        [401, { error: 'Invalid API key' }, 'Invalid API key'],
        [429, { error: 'Quota exceeded' }, 'Quota exceeded'],
        [400, { error: 'Unknown model' }, 'Unknown model'],
        [500, { error: 'Provider failed' }, 'Provider failed'],
        [502, { error: 'Upstream failed' }, 'Upstream failed'],
        [503, { error: 'Provider unavailable' }, 'Provider unavailable'],
        [500, {}, 'Failed to generate theme'],
        [500, null, 'Failed to generate theme'],
    ])('preserves JSON errors at status %s without triggering the cover fallback', async (status, body, message) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.stubGlobal('window', { __FOLIA_RUNTIME_CONFIG__: { aiProvider } });
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, { status })));
        const error = await generateThemeFromLyrics('la la').catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(message);
        expect(isMissingAiApiKeyError(error)).toBe(false);
    });

    it('uses the same fallback when fetch rejects', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.stubGlobal('window', { __FOLIA_RUNTIME_CONFIG__: { aiProvider } });
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
        const error = await generateThemeFromLyrics('la la').catch((failure: unknown) => failure);
        expect(isMissingAiApiKeyError(error)).toBe(true);
    });
});

it('preserves desktop errors without treating arbitrary bridge failures as missing keys', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('Desktop provider failed');
    vi.stubGlobal('window', { electron: { generateTheme: vi.fn().mockRejectedValue(error) } });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(generateThemeFromLyrics('la la')).rejects.toBe(error);
    expect(isMissingAiApiKeyError(error)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
});
