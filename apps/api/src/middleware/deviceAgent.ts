import type { FastifyReply, FastifyRequest } from 'fastify';
import { getDB } from '../database';
import { LanIdentityService } from '../services/lanIdentityService';

export const readDeviceAgentCredential = (request: FastifyRequest): string | null => {
    const authorization = String(request.headers.authorization || '');
    const match = /^DMS-Agent\s+(.+)$/i.exec(authorization);
    return match?.[1]?.trim() || null;
};

export const authenticateDeviceAgent = async (request: FastifyRequest, reply: FastifyReply) => {
    const credential = readDeviceAgentCredential(request);
    const agent = credential
        ? new LanIdentityService(getDB()).authenticateAgent(credential, request.ip)
        : null;
    if (!agent) return reply.code(401).send({ error: 'Agent credential is invalid or revoked.' });
    request.deviceAgent = agent;
};

