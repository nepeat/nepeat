import { AwsClient } from 'aws4fetch';
import type { FileStore } from './storage.js';

export interface BucketSettings {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export function openBucket({ endpoint, bucket, region, accessKeyId, secretAccessKey }: BucketSettings): FileStore {
  const client = new AwsClient({ accessKeyId, secretAccessKey, region, service: 's3', retries: 0 });

  const send = async (key: string, init: RequestInit) => {
    const response = await client.fetch(`${endpoint}/${bucket}/${key}`, init);
    if (response.ok || (response.status === 404 && init.method !== 'PUT')) return response;
    const [, code] = /<Code>(\w+)<\/Code>/.exec(await response.text()) ?? [];
    throw new Error(`the bucket answered ${response.status} ${code ?? ''} to ${init.method}`);
  };

  return {
    async put(key, { body, size }) {
      const response = await send(key, {
        method: 'PUT',
        body,
        headers: { 'content-length': String(size) },
        duplex: 'half',
      } as RequestInit);
      await response.body?.cancel();
    },
    async get(key) {
      const response = await send(key, { method: 'GET' });
      if (response.status !== 404 && response.body) {
        return { body: response.body, size: Number(response.headers.get('content-length')) };
      }
      await response.body?.cancel();
      return null;
    },
    async delete(key) {
      const response = await send(key, { method: 'DELETE' });
      await response.body?.cancel();
    },
  };
}
