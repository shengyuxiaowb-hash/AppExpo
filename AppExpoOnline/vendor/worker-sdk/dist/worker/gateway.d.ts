import type { RuntimeEnv } from '../types.js';
export type GatewayPost = (path: string, body: unknown, capability: string) => Promise<Record<string, unknown>>;
export declare function createGatewayPost(env: RuntimeEnv): GatewayPost;
//# sourceMappingURL=gateway.d.ts.map