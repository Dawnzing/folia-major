import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { loadEnv, type Plugin } from 'vite';
import generateGeminiTheme from '../api-ts/generate-theme';
import generateOpenAiTheme from '../api-ts/generate-theme_openai';

// 仅供 Vite 开发服务器使用的 AI 主题路由与两种 serverless handler 的适配。
const SERVER_ENV_KEYS = [
    'GEMINI_API_KEY', 'OPENAI_API_KEY', 'OPENAI_API_URL', 'OPENAI_API_MODEL', 'OPENAI_API_TEMPERATURE',
] as const;
const ROUTES = ['/api/generate-theme', '/api/generate-theme_openai'] as const;
const BODY_LIMIT = 1024 * 1024;
type ServerEnv = Partial<Record<typeof SERVER_ENV_KEYS[number], string>>;
type NodeReply = { status: (code: number) => NodeReply; json: (body: unknown) => void };
type NodeHandler = (req: { method: string; body: unknown }, res: NodeReply) => Promise<unknown>;
type WebHandler = (req: Request) => Promise<Response>;

export const pickAiThemeServerEnv = (env: Record<string, string | undefined>): ServerEnv => (
    Object.fromEntries(SERVER_ENV_KEYS.flatMap(key => env[key] === undefined ? [] : [[key, env[key]]]))
);

export const isLoopbackAddress = (address: string | undefined): boolean => (
    address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
);

class RequestError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

const jsonError = (error: string, status: number) => Response.json({ error }, { status });

/** 先限制大小并解析 JSON，再交给任一 handler，避免坏请求变成内部错误。 */
export const readAiThemeBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += bytes.length;
        if (size > BODY_LIMIT) {
            req.resume();
            throw new RequestError(413, 'Request body too large');
        }
        chunks.push(bytes);
    }
    let body: unknown;
    try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw new RequestError(400, 'Invalid JSON body');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new RequestError(400, 'Invalid JSON body');
    }
    const payload = body as Record<string, unknown>;
    if (typeof payload.lyricsText !== 'string' || !payload.lyricsText.trim()) {
        throw new RequestError(400, 'Missing lyricsText');
    }
    return payload;
};

/** Gemini 读取 req.body，通过 status().json() 交回 JSON。 */
export const callNodeThemeHandler = async (handler: NodeHandler, body: unknown): Promise<Response> => {
    let response: Response | undefined;
    let status = 200;
    const reply: NodeReply = {
        status(code) { status = code; return reply; },
        json(value) { response = Response.json(value, { status }); },
    };
    await handler({ method: 'POST', body }, reply);
    if (!response) throw new Error('Theme handler returned no response');
    return response;
};

/** OpenAI 读取 Web Request.json()，返回 Web Response。 */
export const callWebThemeHandler = (handler: WebHandler, body: unknown): Promise<Response> => handler(
    new Request('http://localhost/api/generate-theme_openai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    }),
);

/** 保留 handler 的 JSON 和状态码，不转发响应头；非 JSON 响应改为通用 502。 */
export const writeAiThemeResponse = async (response: Response, res: ServerResponse): Promise<void> => {
    let payload: unknown;
    let status = response.status;
    try {
        payload = await response.json();
    } catch {
        status = 502;
        payload = { error: 'AI theme service unavailable' };
    }
    res.statusCode = status;
    if (status === 405) res.setHeader('Allow', 'POST');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(payload));
};

export const createAiThemeMiddleware = (
    env: ServerEnv,
    handlers: { gemini: NodeHandler; openai: WebHandler } = { gemini: generateGeminiTheme, openai: generateOpenAiTheme },
) => async (req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> => {
    const route = req.url?.split('?')[0];
    if (!ROUTES.some(value => value === route)) { next(); return; }
    let response: Response;
    try {
        // 不信任 X-Forwarded-For：这里只接受直接连接本机的客户端。
        if (!isLoopbackAddress(req.socket.remoteAddress)) throw new RequestError(403, 'Forbidden');
        if (req.method !== 'POST') throw new RequestError(405, 'Method Not Allowed');
        // 阻止外站通过无需预检的表单 POST 消耗本机额度。
        if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
            throw new RequestError(415, 'Expected application/json');
        }
        const key = route === ROUTES[0] ? env.GEMINI_API_KEY : env.OPENAI_API_KEY;
        if (!key?.trim()) throw new RequestError(503, 'Server configuration error');
        const body = await readAiThemeBody(req);
        response = route === ROUTES[0]
            ? await callNodeThemeHandler(handlers.gemini, body)
            : await callWebThemeHandler(handlers.openai, body);
    } catch (error) {
        response = error instanceof RequestError
            ? jsonError(error.message, error.status)
            : jsonError('AI theme service unavailable', 502);
    }
    await writeAiThemeResponse(response, res);
};

export const aiThemeDevRoutesPlugin = (): Plugin => {
    let env: ServerEnv = {};
    return {
        name: 'ai-theme-dev-routes',
        apply: 'serve',
        config(config, { mode }) {
            env = pickAiThemeServerEnv(loadEnv(mode, path.resolve(config.root ?? process.cwd()), ''));
            // 源 handler 读取 process.env；只同步白名单到 Node，不写 Vite define 或浏览器 env。
            for (const key of SERVER_ENV_KEYS) {
                if (env[key] === undefined) Reflect.deleteProperty(process.env, key);
                else process.env[key] = env[key];
            }
        },
        configureServer(server) {
            const middleware = createAiThemeMiddleware(env);
            server.middlewares.use((req, res, next) => {
                void middleware(req, res, next);
            });
        },
    };
};
