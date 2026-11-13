import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    aiThemeDevRoutesPlugin,
    callNodeThemeHandler,
    callWebThemeHandler,
    createAiThemeMiddleware,
    isLoopbackAddress,
    pickAiThemeServerEnv,
    writeAiThemeResponse,
} from '../../../dev/aiThemeDevRoutes';
import { isMissingAiApiKeyError } from '@/services/aiText';

// 离线验证开发路由的请求适配、环境白名单和付费接口访问边界，不启动服务器。
const BODY = { lyricsText: 'la la la', isPureMusic: true, songTitle: 'Song' };
const ENV = { GEMINI_API_KEY: 'test-gemini-key', OPENAI_API_KEY: 'test-openai-key' };
const ROUTES = ['/api/generate-theme', '/api/generate-theme_openai'];

const request = (url: string, overrides: Record<string, unknown> = {}, raw = JSON.stringify(BODY)) => Object.assign(
    Readable.from([Buffer.from(raw)]),
    { url, method: 'POST', headers: { 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' }, ...overrides },
) as unknown as IncomingMessage;

const reply = () => {
    const output = { status: 0, headers: {} as Record<string, string>, text: '' };
    const res = {
        set statusCode(value: number) { output.status = value; },
        setHeader(name: string, value: string) { output.headers[name.toLowerCase()] = value; },
        end(value: string) { output.text = value; },
    } as unknown as ServerResponse;
    return { output, res };
};

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('AI theme dev adapters', () => {
    it('passes parsed Node bodies to status().json() handlers', async () => {
        const handler = vi.fn(async (req, res) => {
            expect(req).toEqual({ method: 'POST', body: BODY });
            res.status(201).json({ light: { name: 'Dawn' } });
        });
        const response = await callNodeThemeHandler(handler, BODY);
        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({ light: { name: 'Dawn' } });
    });

    it('constructs the Web Request and writes the returned JSON without CORS headers', async () => {
        const response = await callWebThemeHandler(async req => {
            expect(req.method).toBe('POST');
            expect(req.headers.get('content-type')).toBe('application/json');
            expect(await req.json()).toEqual(BODY);
            return Response.json({ dark: { name: 'Night' } }, {
                status: 201, headers: { 'Access-Control-Allow-Origin': '*' },
            });
        }, BODY);
        const { output, res } = reply();
        await writeAiThemeResponse(response, res);
        expect(output.status).toBe(201);
        expect(JSON.parse(output.text)).toEqual({ dark: { name: 'Night' } });
        expect(output.headers).toEqual({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    });

    it.each([undefined, '', '192.168.0.2', '0.0.0.0', '127.0.0.1.attacker.test', '::ffff:192.168.0.1'])('rejects remote address %s', address => {
        expect(isLoopbackAddress(address)).toBe(false);
    });

    it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])('allows loopback %s', address => {
        expect(isLoopbackAddress(address)).toBe(true);
    });

    it('copies only the five server variables', () => {
        const env = { ...ENV, OPENAI_API_URL: 'https://offline.test', OPENAI_API_MODEL: 'model', OPENAI_API_TEMPERATURE: '0.2' };
        expect(pickAiThemeServerEnv({ ...env, VITE_GEMINI_API_KEY: 'bad', VITE_AI_PROVIDER: 'openai', OTHER_SECRET: 'private' })).toEqual(env);
        expect(pickAiThemeServerEnv({})).toEqual({});
    });

    it('loads .env.local during configuration into Node only and applies only to serve', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'folia-ai-env-'));
        try {
            for (const key of ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'OPENAI_API_URL', 'OPENAI_API_MODEL', 'OPENAI_API_TEMPERATURE']) vi.stubEnv(key, undefined);
            vi.stubEnv('FOLIA_TEST_OTHER_SECRET', undefined);
            await writeFile(path.join(root, '.env.local'), 'GEMINI_API_KEY=local-test-key\nFOLIA_TEST_OTHER_SECRET=do-not-copy\n');
            const plugin = aiThemeDevRoutesPlugin();
            expect(plugin.apply).toBe('serve');
            if (typeof plugin.config !== 'function') throw new Error('Missing config hook');
            const config = { root };
            await plugin.config.call({} as never, config, { mode: 'development', command: 'serve' });
            expect(process.env.GEMINI_API_KEY).toBe('local-test-key');
            expect(process.env.FOLIA_TEST_OTHER_SECRET).toBeUndefined();
            expect(config).toEqual({ root });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});

describe.each(ROUTES)('local AI route %s', route => {
    const handlers = () => ({
        gemini: vi.fn(async (_req, res) => { res.status(200).json({ ok: 'gemini' }); }),
        openai: vi.fn(async () => Response.json({ ok: 'openai' })),
    });

    it('routes to the right handler, including query strings', async () => {
        const handle = handlers();
        const { output, res } = reply();
        await createAiThemeMiddleware(ENV, handle)(request(`${route}?test=1`), res, vi.fn());
        expect(output.status).toBe(200);
        expect(JSON.parse(output.text)).toEqual({ ok: route.endsWith('_openai') ? 'openai' : 'gemini' });
        expect(handle.gemini.mock.calls.length + handle.openai.mock.calls.length).toBe(1);
    });

    it.each([
        [{ socket: { remoteAddress: '10.0.0.2' }, headers: { 'x-forwarded-for': '127.0.0.1' } }, 403, 'Forbidden'],
        [{ method: 'GET' }, 405, 'Method Not Allowed'],
        [{ method: 'OPTIONS' }, 405, 'Method Not Allowed'],
        [{ headers: { 'content-type': 'text/plain' } }, 415, 'Expected application/json'],
    ] as const)('rejects %j without invoking either handler', async (overrides, status, error) => {
        const handle = handlers();
        const { output, res } = reply();
        await createAiThemeMiddleware(ENV, handle)(request(route, overrides), res, vi.fn());
        expect(output.status).toBe(status);
        expect(JSON.parse(output.text)).toEqual({ error });
        expect(handle.gemini).not.toHaveBeenCalled();
        expect(handle.openai).not.toHaveBeenCalled();
        expect(output.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('answers missing keys with the existing fallback marker before calling handlers', async () => {
        const handle = handlers();
        const { output, res } = reply();
        await createAiThemeMiddleware({}, handle)(request(route), res, vi.fn());
        expect(output.status).toBe(503);
        expect(JSON.parse(output.text)).toEqual({ error: 'Server configuration error' });
        expect(isMissingAiApiKeyError(new Error(JSON.parse(output.text).error))).toBe(true);
        expect(handle.gemini).not.toHaveBeenCalled();
        expect(handle.openai).not.toHaveBeenCalled();
    });

    it.each([
        ['malformed', '{', 400], ['null', 'null', 400], ['array', '[]', 400],
        ['missing lyrics', '{}', 400], ['numeric lyrics', '{"lyricsText":42}', 400], ['oversized', 'x'.repeat(1024 * 1024 + 1), 413],
    ])('rejects %s bodies', async (_name, raw, status) => {
        const handle = handlers();
        const { output, res } = reply();
        await createAiThemeMiddleware(ENV, handle)(request(route, {}, raw as string), res, vi.fn());
        expect(output.status).toBe(status);
        expect(JSON.parse(output.text).error).toEqual(expect.any(String));
        expect(handle.gemini).not.toHaveBeenCalled();
        expect(handle.openai).not.toHaveBeenCalled();
    });

    it('turns thrown handler errors into generic JSON', async () => {
        const failure = async () => { throw new Error('private-provider-detail'); };
        const { output, res } = reply();
        await createAiThemeMiddleware(ENV, { gemini: failure, openai: failure })(request(route), res, vi.fn());
        expect(output.status).toBe(502);
        expect(JSON.parse(output.text)).toEqual({ error: 'AI theme service unavailable' });
    });

    it('preserves JSON errors from either source handler without forwarding headers or logging', async () => {
        const log = vi.spyOn(console, 'log');
        const warn = vi.spyOn(console, 'warn');
        const error = vi.spyOn(console, 'error');
        const handle = {
            gemini: vi.fn(async (_req, res) => { res.status(500).json({ error: 'Invalid API key' }); }),
            openai: vi.fn(async () => Response.json({ error: 'Invalid API key' }, {
                status: 500, headers: { Authorization: 'Bearer private-test-value', 'Access-Control-Allow-Origin': '*' },
            })),
        };
        const { output, res } = reply();
        await createAiThemeMiddleware(ENV, handle)(request(route, {
            headers: { 'content-type': 'application/json', authorization: 'Bearer private-request-value' },
        }), res, vi.fn());
        expect(output.status).toBe(500);
        expect(JSON.parse(output.text)).toEqual({ error: 'Invalid API key' });
        expect(output.headers.authorization).toBeUndefined();
        expect(output.headers['access-control-allow-origin']).toBeUndefined();
        expect(output.text).not.toContain('private-');
        expect(output.text).not.toContain(ENV.GEMINI_API_KEY);
        expect(output.text).not.toContain(ENV.OPENAI_API_KEY);
        expect(log).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
    });
});

describe('dev route response failures', () => {
    it.each([
        [() => new Response('<html>unavailable</html>'), 502],
        [() => new Response('<html>unavailable</html>', { status: 500 }), 502],
        [() => new Response('{', { status: 503, headers: { 'Content-Type': 'application/json' } }), 502],
    ])('always writes JSON for invalid responses', async (response, status) => {
        const { output, res } = reply();
        await writeAiThemeResponse(response(), res);
        expect(output.status).toBe(status);
        expect(JSON.parse(output.text)).toEqual({ error: 'AI theme service unavailable' });
    });

    it.each([400, 401, 429, 500, 502, 503])('preserves JSON errors and status %s', async status => {
        const { output, res } = reply();
        await writeAiThemeResponse(Response.json({ error: 'Provider error details' }, { status }), res);
        expect(output.status).toBe(status);
        expect(JSON.parse(output.text)).toEqual({ error: 'Provider error details' });
    });

    it('does not intercept other routes or path suffixes', async () => {
        for (const route of ['/api/lyric-proxy', '/api/generate-theme/other']) {
            const { res, output } = reply();
            const next = vi.fn();
            await createAiThemeMiddleware(ENV)(request(route), res, next);
            expect(next).toHaveBeenCalledOnce();
            expect(output.status).toBe(0);
        }
    });
});
