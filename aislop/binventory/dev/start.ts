import { startLocal } from './local.js';

const { url } = await startLocal({ port: Number(process.env['PORT'] || 8791), files: '.data' });
console.log(`binventory: ${url}`);
