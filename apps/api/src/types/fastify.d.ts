import { TokenPayload } from '../services/auth';
import type { DeviceAgentIdentity } from '../services/lanIdentityService';

declare module 'fastify' {
    interface FastifyRequest {
        user?: TokenPayload;
        deviceAgent?: DeviceAgentIdentity;
    }
}
