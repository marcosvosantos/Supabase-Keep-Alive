import { gunzipSync, gzipSync } from 'node:zlib';

/** Os XML trafegam na API compactados em GZip e codificados em Base64 (Manual Integrado 6.1.1.c). */
export const gzipB64 = (xml: string): string => gzipSync(Buffer.from(xml, 'utf8')).toString('base64');
export const ungzipB64 = (b64: string): string => gunzipSync(Buffer.from(b64, 'base64')).toString('utf8');
