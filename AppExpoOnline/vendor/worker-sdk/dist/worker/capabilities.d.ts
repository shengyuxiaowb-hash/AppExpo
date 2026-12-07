import type { RuntimeEnv } from '../types.js';
export type GatewayPaths = {
    get: string;
    getWithMetadata: string;
    list: string;
    set: string;
    delete: string;
};
export type DataEndpoint = {
    capability: string;
    paths: GatewayPaths;
};
export type DataEndpointReader = () => DataEndpoint;
export declare function readSiteDataEndpoint(env: RuntimeEnv, request?: Request): DataEndpointReader;
//# sourceMappingURL=capabilities.d.ts.map