import fs from 'fs';
import path from 'path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

const BLOCKED_WEB_EXTENSION = /\.(?:map|db|sqlite|sqlite3|env|log|json5?|ts|tsx)$/i;

/**
 * Registers the packaged SPA only when an actual distribution is present.
 * API and upload misses always remain JSON responses, so a client can never
 * mistake index.html for an API payload.
 */
export const registerPackagedWebHosting = (
    fastify: FastifyInstance,
    webDist: string,
    enabled: boolean
): boolean => {
    const serveWeb = enabled && fs.existsSync(path.join(webDist, 'index.html'));
    if (serveWeb) {
        fastify.register(fastifyStatic, {
            root: webDist,
            prefix: '/',
            decorateReply: true,
            setHeaders(reply, filePath) {
                if (filePath.endsWith('index.html')) reply.header('Cache-Control', 'no-store');
                else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
                    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
                }
            },
            allowedPath(filePath) {
                return !BLOCKED_WEB_EXTENSION.test(filePath);
            }
        });
    }

    fastify.setNotFoundHandler((request, reply) => {
        const requestPath = request.url.split('?')[0];
        if (requestPath.startsWith('/api/') || requestPath === '/api' || requestPath.startsWith('/uploads/')) {
            return reply.code(404).type('application/json').send({ error: 'Not found' });
        }
        if (serveWeb && request.method === 'GET' && !path.extname(requestPath)) {
            reply.header('Cache-Control', 'no-store');
            const indexPath = path.join(webDist, 'index.html');
            const html = fs.readFileSync(indexPath, 'utf8')
                .replace(/(href|src)="\.\//g, '$1="/');
            return reply.type('text/html; charset=utf-8').send(html);
        }
        return reply.code(404).type('application/json').send({ error: 'Not found' });
    });

    return serveWeb;
};
