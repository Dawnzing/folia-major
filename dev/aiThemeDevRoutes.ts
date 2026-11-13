import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { formatWithOptions, inspect } from 'node:util';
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

/** 需要从输出里抹掉的密钥：实际会用到的非空值都算。 */
export const aiThemeSecrets = (env: ServerEnv): string[] => (
    [env.GEMINI_API_KEY, env.OPENAI_API_KEY].flatMap(value => (value?.trim() ? [value.trim()] : []))
);

/** 把文本里出现的密钥换成 ***：有的服务商或网关会在鉴权错误里回显凭据。长的先换，免得短的截断长的。 */
export const redactAiThemeSecrets = (text: string, secrets: Iterable<string>): string => (
    [...secrets].sort((a, b) => b.length - a.length).reduce((out, secret) => out.split(secret).join('***'), text)
);

/** 对解析后的 JSON 值逐个字符串脱敏（序列化后的转义形式匹配不上原密钥，所以不能只换文本）。 */
export const redactAiThemeJson = (value: unknown, secrets: readonly string[], seen = new WeakSet()): unknown => {
    if (typeof value === 'string') return redactAiThemeSecrets(value, secrets);
    if (!value || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    if (Array.isArray(value)) return value.map(item => redactAiThemeJson(item, secrets, seen));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [redactAiThemeSecrets(k, secrets), redactAiThemeJson(v, secrets, seen)]));
};

/**
 * 一个密钥在输出里可能出现的写法：原文、JSON 转义后、util.inspect 转义后（含反斜杠、引号的密钥
 * 被转义后就匹配不上原文了），全都要换掉。
 */
const secretSpellings = (secrets: Iterable<string>): string[] => [...new Set([...secrets].flatMap(secret => [
    secret,
    JSON.stringify(secret).slice(1, -1),
    inspect(secret).slice(1, -1),
]))];

/**
 * 一整条日志：先按 console 自己的规则（util.formatWithOptions，含 %s / %j / %o 等格式符、对象、
 * Error 的 stack 和 cause）把所有参数格式化成最终要输出的那段文字，再对这段文字统一脱敏，
 * 这样检查的内容就是实际输出的内容。没有密钥时原样返回参数，console 保留它自己的显示方式。
 */
export const redactAiThemeConsoleArgs = (args: readonly unknown[], secrets: ReadonlySet<string>): unknown[] => {
    if (secrets.size === 0) return [...args];
    const text = formatWithOptions({ depth: Infinity, maxArrayLength: Infinity, maxStringLength: Infinity, breakLength: Infinity }, ...args);
    const spellings = secretSpellings(secrets);
    if (!spellings.some(spelling => text.includes(spelling))) return [...args];
    return [redactAiThemeSecrets(text, spellings)];
};

type ConsoleMethod = 'log' | 'info' | 'warn' | 'error';
interface ConsoleRedactionState {
    secrets: Set<string>;
    originals: Record<ConsoleMethod, (...args: unknown[]) => void>;
}
// 放在进程级全局上：Vite 重启会重新加载本模块，模块变量会被重置，不能因此再包一层
const CONSOLE_REDACTION_KEY = Symbol.for('folia.aiThemeDevRoutes.consoleRedaction');

/**
 * api-ts 的 handler 会把上游错误原文打到服务端日志。不改 handler，只在开发服务器进程里给 console
 * 包一层脱敏：整个进程只包一次；重新配置（换了密钥）时只把新密钥加进集合，旧密钥保留，
 * 照顾还没结束的旧请求。
 */
export const installAiThemeConsoleRedaction = (secrets: readonly string[]): void => {
    const store = globalThis as typeof globalThis & { [CONSOLE_REDACTION_KEY]?: ConsoleRedactionState };
    let state = store[CONSOLE_REDACTION_KEY];
    if (!state) {
        const methods: ConsoleMethod[] = ['log', 'info', 'warn', 'error'];
        const created: ConsoleRedactionState = {
            secrets: new Set(),
            originals: Object.fromEntries(methods.map(m => [m, console[m].bind(console)])) as ConsoleRedactionState['originals'],
        };
        for (const method of methods) {
            console[method] = (...args: unknown[]) => created.originals[method](...redactAiThemeConsoleArgs(args, created.secrets));
        }
        store[CONSOLE_REDACTION_KEY] = created;
        state = created;
    }
    for (const secret of secrets) state.secrets.add(secret);
};

/**
 * 浏览器请求带 Origin 时必须与开发服务器完全同源（协议 + 主机 + 端口）：别的本机端口上的页面
 * 不能借它消耗额度。不带 Origin 的是本机命令行工具，放行。
 */
export const isSameOriginRequest = (origin: string | undefined, host: string | undefined, encrypted = false): boolean => {
    if (!origin) return true;
    if (!host) return false;
    try {
        const url = new URL(origin);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
        return url.origin === new URL(`${encrypted ? 'https' : 'http'}://${host}`).origin;
    } catch {
        return false;
    }
};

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

/** 保留 handler 的 JSON 和状态码，不转发响应头；非 JSON 响应改为通用 502。返回前抹掉密钥。 */
export const writeAiThemeResponse = async (response: Response, res: ServerResponse, secrets: readonly string[] = []): Promise<void> => {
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
    res.end(JSON.stringify(redactAiThemeJson(payload, secrets)));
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
        if (!isSameOriginRequest(req.headers.origin, req.headers.host, 'encrypted' in req.socket && Boolean(req.socket.encrypted))) {
            throw new RequestError(403, 'Forbidden');
        }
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
    await writeAiThemeResponse(response, res, aiThemeSecrets(env));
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
            installAiThemeConsoleRedaction(aiThemeSecrets(env));
            const middleware = createAiThemeMiddleware(env);
            server.middlewares.use((req, res, next) => {
                void middleware(req, res, next);
            });
        },
    };
};
