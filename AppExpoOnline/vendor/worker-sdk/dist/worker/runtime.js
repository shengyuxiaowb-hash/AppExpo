import { readSiteDataEndpoint } from './capabilities.js';
import { createDataStore } from './data-store.js';
import { createGatewayPost } from './gateway.js';
import { createOfficeNet } from './office-net.js';
export function createRuntime(options) {
    const { env, request } = options;
    const post = createGatewayPost(env);
    const kv = createDataStore(post, readSiteDataEndpoint(env, request));
    const officeNet = createOfficeNet(env);
    return { kv, officeNet };
}
