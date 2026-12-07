import { ERROR_CODES } from '../protocol.js';
import { SDKError } from '../errors.js';
export function createDataStore(post, readEndpoint) {
    async function get(key, getOptions = {}) {
        const endpoint = readEndpoint();
        const envelope = await post(endpoint.paths.get, { key, type: getOptions.type ?? 'text' }, endpoint.capability);
        if (typeof envelope.found !== 'boolean') {
            throw new SDKError(ERROR_CODES.INVALID_RUNTIME_RESPONSE, 'Invalid runtime response');
        }
        if (envelope.found === false)
            return null;
        return envelope.value;
    }
    async function put(key, value, setOptions = {}) {
        const body = {
            key,
            value,
            type: setOptions.type ?? 'text',
        };
        if (setOptions.expirationTtl !== undefined)
            body.expirationTtl = setOptions.expirationTtl;
        if (setOptions.expiration !== undefined)
            body.expiration = setOptions.expiration;
        if (setOptions.metadata !== undefined)
            body.metadata = setOptions.metadata;
        const endpoint = readEndpoint();
        await post(endpoint.paths.set, body, endpoint.capability);
    }
    async function getWithMetadata(key, getOptions = {}) {
        const endpoint = readEndpoint();
        const envelope = await post(endpoint.paths.getWithMetadata, { key, type: getOptions.type ?? 'text' }, endpoint.capability);
        if (typeof envelope.found !== 'boolean') {
            throw new SDKError(ERROR_CODES.INVALID_RUNTIME_RESPONSE, 'Invalid runtime response');
        }
        if (envelope.found === false)
            return { value: null, metadata: null };
        return {
            value: envelope.value,
            metadata: (envelope.metadata ?? null),
        };
    }
    async function list(options = {}) {
        const endpoint = readEndpoint();
        const body = {};
        if (options.prefix !== undefined)
            body.prefix = options.prefix;
        if (options.limit !== undefined)
            body.limit = options.limit;
        if (options.cursor !== undefined)
            body.cursor = options.cursor;
        const envelope = await post(endpoint.paths.list, body, endpoint.capability);
        if (!Array.isArray(envelope.keys) || typeof envelope.list_complete !== 'boolean') {
            throw new SDKError(ERROR_CODES.INVALID_RUNTIME_RESPONSE, 'Invalid runtime response');
        }
        const result = {
            keys: envelope.keys.map((readListKey)),
            list_complete: envelope.list_complete,
        };
        if (typeof envelope.cursor === 'string')
            result.cursor = envelope.cursor;
        return result;
    }
    async function deleteKey(key) {
        const endpoint = readEndpoint();
        await post(endpoint.paths.delete, { key }, endpoint.capability);
    }
    return { get, getWithMetadata, list, put, delete: deleteKey };
}
function readListKey(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new SDKError(ERROR_CODES.INVALID_RUNTIME_RESPONSE, 'Invalid runtime response');
    }
    const record = value;
    if (typeof record.name !== 'string') {
        throw new SDKError(ERROR_CODES.INVALID_RUNTIME_RESPONSE, 'Invalid runtime response');
    }
    const key = { name: record.name };
    if (typeof record.expiration === 'number')
        key.expiration = record.expiration;
    if (record.metadata !== undefined)
        key.metadata = record.metadata;
    return key;
}
