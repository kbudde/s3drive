import { describe, expect, test } from 'bun:test';

import {
  awsUriEncode,
  buildCanonicalRequest,
  calculateSignatureV4,
  canonicalHeaders,
  canonicalQueryString,
  sha256Hex,
} from './sigv4';

describe('awsUriEncode', () => {
  test('keeps unreserved characters', () => {
    expect(awsUriEncode('AZaz09-_.~')).toBe('AZaz09-_.~');
  });

  test('encodes reserved characters', () => {
    expect(awsUriEncode('a b/c+d=')).toBe('a%20b%2Fc%2Bd%3D');
  });
});

describe('canonicalQueryString', () => {
  test('sorts keys and values and encodes them', () => {
    expect(canonicalQueryString('b=2&a=1&a=0&empty')).toBe('a=0&a=1&b=2&empty=');
  });

  test('can exclude parameters', () => {
    expect(canonicalQueryString('X-Amz-Signature=abc&a=1', new Set(['X-Amz-Signature']))).toBe('a=1');
  });
});

describe('AWS SigV4 test vector', () => {
  // https://docs.aws.amazon.com/general/latest/gr/sigv4-create-canonical-request.html
  test('computes the documented signature for GET /', () => {
    const headers = new Headers({ host: 'example.amazonaws.com', 'x-amz-date': '20150830T123600Z' });
    const signedHeaders = 'host;x-amz-date';
    const amzDate = '20150830T123600Z';
    const scope = '20150830/us-east-1/service/aws4_request';

    const canonicalRequest = buildCanonicalRequest({
      method: 'GET',
      canonicalUri: '/',
      canonicalQuery: '',
      canonicalHeaders: canonicalHeaders(headers, signedHeaders, new URL('https://example.amazonaws.com/')),
      signedHeaders,
      payloadHash: sha256Hex(''),
    });

    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
    const signature = calculateSignatureV4({
      secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      scope,
      stringToSign,
    });

    expect(signature).toBe('5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  });
});
