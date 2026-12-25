import { AwsClient } from 'aws4fetch';

const setting = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing`);
  return value;
};

const client = new AwsClient({
  accessKeyId: setting('S3_TEST_KEY'),
  secretAccessKey: setting('S3_TEST_SECRET'),
  region: 'us-east-1',
  service: 's3',
});
const response = await client.fetch(`${setting('S3_TEST_ENDPOINT')}/${setting('S3_TEST_BUCKET')}`, { method: 'PUT' });
if (!response.ok && response.status !== 409) throw new Error(`${response.status} ${await response.text()}`);
