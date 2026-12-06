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
    if (!credential) {
        return reply.code(401).send({ error: 'Agent credential is invalid or revoked.' });
    }
    const lanService = new LanIdentityService(getDB());
    const agent = lanService.authenticateAgent(credential, request.ip);
    if (!agent) {
        if (lanService.isRepairingRequiredForCredential(credential)) {
            return reply.code(401).send({
                code: 'WORKSTATION_REPAIRING_REQUIRED',
                error: 'انتهت صلاحية اعتماد هذه المحطة بعد استعادة قاعدة البيانات؛ يلزم إعادة اعتماد المحطة من قبل المسؤول.'
            });
        }
        return reply.code(401).send({ error: 'Agent credential is invalid or revoked.' });
    }
    request.deviceAgent = agent;
};

