import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { S3Error } from './errors';

export type S3Credentials = {
  accessKey: string;
  secretKey: string;
};

export type SigV4Request = {
  method: string;
  url: URL;
  headers: Headers;
};

export type VerifyOptions = {
  now?: Date;
  maxSkewSeconds?: number;
  /** Body hash, used when the client did not send x-amz-content-sha256. */
  payloadSha256?: string;
};

export type VerifiedRequest = {
  payloadHash: string;
  streaming: boolean;
};

const ALGORITHM = 'AWS4-HMAC-SHA256';
const SERVICE = 's3';
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const MAX_SKEW_SECONDS = 15 * 60;

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/**
 * URI encoding as required by SigV4: RFC 3986, no over-encoding.
 */
export function awsUriEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Canonical query string: params URI-encoded, sorted by key then value.
 */
export function canonicalQueryString(rawQuery: string, exclude: ReadonlySet<string> = new Set()): string {
  if (!rawQuery) {
    return '';
  }

  const pairs: [string, string][] = [];
  for (const part of rawQuery.split('&')) {
    if (part === '') {
      continue;
    }
    const index = part.indexOf('=');
    const rawKey = index === -1 ? part : part.slice(0, index);
    const rawValue = index === -1 ? '' : part.slice(index + 1);
    const key = decodeQueryComponent(rawKey);
    if (exclude.has(key)) {
      continue;
    }
    pairs.push([awsUriEncode(key), awsUriEncode(decodeQueryComponent(rawValue))]);
  }

  pairs.sort(([keyA, valueA], [keyB, valueB]) => (keyA === keyB ? compare(valueA, valueB) : compare(keyA, keyB)));
  return pairs.map(([key, value]) => `${key}=${value}`).join('&');
}

function decodeQueryComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalHeaders(headers: Headers, signedHeaders: string, url: URL): string {
  const names = signedHeaders
    .split(';')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
    .sort();

  return names
    .map((name) => {
      const value = headers.get(name) ?? (name === 'host' ? url.host : '');
      return `${name}:${value.trim().replace(/\s+/g, ' ')}\n`;
    })
    .join('');
}

export function buildCanonicalRequest(options: {
  method: string;
  canonicalUri: string;
  canonicalQuery: string;
  canonicalHeaders: string;
  signedHeaders: string;
  payloadHash: string;
}): string {
  return [
    options.method.toUpperCase(),
    options.canonicalUri || '/',
    options.canonicalQuery,
    options.canonicalHeaders,
    options.signedHeaders,
    options.payloadHash,
  ].join('\n');
}

export function signingKey(secretKey: string, date: string, region: string, service = SERVICE): Buffer {
  const dateKey = hmac(`AWS4${secretKey}`, date);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, service);
  return hmac(serviceKey, 'aws4_request');
}

export function calculateSignatureV4(options: { secretKey: string; scope: string; stringToSign: string }): string {
  const [date = '', region = '', service = SERVICE] = options.scope.split('/');
  return createHmac('sha256', signingKey(options.secretKey, date, region, service))
    .update(options.stringToSign)
    .digest('hex');
}

export function verifyS3Signature(
  request: SigV4Request,
  credentials: S3Credentials,
  options: VerifyOptions = {},
): VerifiedRequest {
  const authorization = request.headers.get('authorization');
  if (authorization?.startsWith(`${ALGORITHM} `)) {
    return verifyHeaderAuth(request, credentials, authorization, options);
  }
  if (request.url.searchParams.get('X-Amz-Algorithm') === ALGORITHM) {
    return verifyQueryAuth(request, credentials, options);
  }
  throw S3Error.accessDenied('Missing authentication token');
}

function verifyHeaderAuth(
  request: SigV4Request,
  credentials: S3Credentials,
  authorization: string,
  options: VerifyOptions,
): VerifiedRequest {
  const fields = parseAuthorizationFields(authorization.slice(ALGORITHM.length + 1));
  const credential = fields['Credential'];
  const signedHeaders = fields['SignedHeaders'];
  const providedSignature = fields['Signature'];
  if (!credential || !signedHeaders || !providedSignature) {
    throw S3Error.accessDenied('Malformed Authorization header');
  }

  const [accessKey = '', date = '', region = '', service = '', terminator = ''] = credential.split('/');
  if (accessKey !== credentials.accessKey) {
    throw S3Error.invalidAccessKeyId();
  }
  if (service !== SERVICE || terminator !== 'aws4_request') {
    throw S3Error.accessDenied('Invalid credential scope');
  }

  const amzDate =
    request.headers.get('x-amz-date') ?? formatAmzDate(new Date(request.headers.get('date') ?? Date.now()));
  checkRequestTime(amzDate, options);
  if (!amzDate.startsWith(date)) {
    throw S3Error.accessDenied('Credential date does not match x-amz-date');
  }

  const payloadHeader = request.headers.get('x-amz-content-sha256');
  const payloadHash = payloadHeader ?? options.payloadSha256 ?? EMPTY_SHA256;
  const scope = `${date}/${region}/${service}/aws4_request`;

  const canonicalRequest = buildCanonicalRequest({
    method: request.method,
    canonicalUri: request.url.pathname,
    canonicalQuery: canonicalQueryString(request.url.search.slice(1)),
    canonicalHeaders: canonicalHeaders(request.headers, signedHeaders, request.url),
    signedHeaders,
    payloadHash,
  });

  const stringToSign = [ALGORITHM, amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const expectedSignature = calculateSignatureV4({
    secretKey: credentials.secretKey,
    scope,
    stringToSign,
  });

  assertSignature(expectedSignature, providedSignature);

  return {
    payloadHash,
    streaming: payloadHash.startsWith('STREAMING-'),
  };
}

function verifyQueryAuth(request: SigV4Request, credentials: S3Credentials, options: VerifyOptions): VerifiedRequest {
  const params = request.url.searchParams;
  const credential = params.get('X-Amz-Credential');
  const amzDate = params.get('X-Amz-Date');
  const expires = params.get('X-Amz-Expires');
  const signedHeaders = params.get('X-Amz-SignedHeaders');
  const providedSignature = params.get('X-Amz-Signature');
  if (!credential || !amzDate || !expires || !signedHeaders || !providedSignature) {
    throw S3Error.accessDenied('Malformed presigned URL');
  }

  const [accessKey = '', date = '', region = '', service = '', terminator = ''] = credential.split('/');
  if (accessKey !== credentials.accessKey) {
    throw S3Error.invalidAccessKeyId();
  }
  if (service !== SERVICE || terminator !== 'aws4_request') {
    throw S3Error.accessDenied('Invalid credential scope');
  }

  const expiresSeconds = Number(expires);
  if (!Number.isInteger(expiresSeconds) || expiresSeconds < 1 || expiresSeconds > 604800) {
    throw S3Error.accessDenied('Invalid X-Amz-Expires');
  }
  const now = options.now ?? new Date();
  const signedAt = parseAmzDate(amzDate);
  if (
    now.getTime() > signedAt.getTime() + expiresSeconds * 1000 ||
    now.getTime() < signedAt.getTime() - MAX_SKEW_SECONDS * 1000
  ) {
    throw S3Error.accessDenied('Request has expired');
  }

  const payloadHash = 'UNSIGNED-PAYLOAD';
  const scope = `${date}/${region}/${service}/aws4_request`;
  const canonicalRequest = buildCanonicalRequest({
    method: request.method,
    canonicalUri: request.url.pathname,
    canonicalQuery: canonicalQueryString(request.url.search.slice(1), new Set(['X-Amz-Signature'])),
    canonicalHeaders: canonicalHeaders(request.headers, signedHeaders, request.url),
    signedHeaders,
    payloadHash,
  });

  const stringToSign = [ALGORITHM, amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const expectedSignature = calculateSignatureV4({
    secretKey: credentials.secretKey,
    scope,
    stringToSign,
  });

  assertSignature(expectedSignature, providedSignature);
  return { payloadHash, streaming: false };
}

function parseAuthorizationFields(value: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const part of value.split(',')) {
    const index = part.indexOf('=');
    if (index === -1) {
      continue;
    }
    fields[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return fields;
}

function assertSignature(expected: string, provided: string): void {
  const expectedBytes = Buffer.from(expected, 'hex');
  const providedBytes = Buffer.from(provided, 'hex');
  if (expectedBytes.length !== providedBytes.length || !timingSafeEqual(expectedBytes, providedBytes)) {
    throw S3Error.signatureDoesNotMatch();
  }
}

function checkRequestTime(amzDate: string, options: VerifyOptions): void {
  const signedAt = parseAmzDate(amzDate);
  const now = options.now ?? new Date();
  const skew = Math.abs(now.getTime() - signedAt.getTime()) / 1000;
  if (skew > (options.maxSkewSeconds ?? MAX_SKEW_SECONDS)) {
    throw S3Error.requestTimeTooSkewed();
  }
}

export function parseAmzDate(value: string): Date {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (!match) {
    throw S3Error.accessDenied('Invalid x-amz-date');
  }
  const [, year, month, day, hour, minute, second] = match;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
}

export function formatAmzDate(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}
