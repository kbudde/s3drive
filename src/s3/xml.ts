export function escapeXml(value: string): string {
  // Text nodes only need the markup-significant characters. Quotes are kept
  // literal so ETag values look like `"abc"` to S3 clients.
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function xmlElement(name: string, value: string | number | undefined): string {
  if (value === undefined) {
    return '';
  }
  return `<${name}>${escapeXml(String(value))}</${name}>`;
}

export function xmlDocument(root: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${root}`;
}

const S3_NAMESPACE = 'http://s3.amazonaws.com/doc/2006-03-01/';

export function isoDate(date: Date): string {
  return date.toISOString();
}

export type BucketSummary = { name: string; creationDate: Date };

export function listBucketsXml(ownerId: string, buckets: BucketSummary[]): string {
  const entries = buckets
    .map(
      (bucket) =>
        `<Bucket>${xmlElement('Name', bucket.name)}${xmlElement('CreationDate', isoDate(bucket.creationDate))}</Bucket>`,
    )
    .join('');

  return xmlDocument(
    `<ListAllMyBucketsResult xmlns="${S3_NAMESPACE}"><Owner>${xmlElement('ID', ownerId)}${xmlElement('DisplayName', ownerId)}</Owner><Buckets>${entries}</Buckets></ListAllMyBucketsResult>`,
  );
}

export type ObjectSummary = {
  key: string;
  lastModified: Date;
  etag: string;
  size: number;
};

export type ListObjectsResult = {
  bucket: string;
  prefix: string;
  delimiter?: string;
  maxKeys: number;
  isTruncated: boolean;
  objects: ObjectSummary[];
  commonPrefixes: string[];
  continuationToken?: string;
  nextContinuationToken?: string;
  startAfter?: string;
  marker?: string;
  nextMarker?: string;
  encodingType?: string;
};

function contentsXml(objects: ObjectSummary[]): string {
  return objects
    .map(
      (object) =>
        `<Contents>${xmlElement('Key', object.key)}${xmlElement('LastModified', isoDate(object.lastModified))}${xmlElement('ETag', `"${object.etag}"`)}${xmlElement('Size', object.size)}${xmlElement('StorageClass', 'STANDARD')}</Contents>`,
    )
    .join('');
}

function commonPrefixesXml(prefixes: string[]): string {
  return prefixes.map((prefix) => `<CommonPrefixes>${xmlElement('Prefix', prefix)}</CommonPrefixes>`).join('');
}

export function listObjectsV2Xml(result: ListObjectsResult): string {
  const body = [
    xmlElement('Name', result.bucket),
    xmlElement('Prefix', result.prefix),
    xmlElement('KeyCount', result.objects.length + result.commonPrefixes.length),
    xmlElement('MaxKeys', result.maxKeys),
    xmlElement('Delimiter', result.delimiter),
    xmlElement('IsTruncated', result.isTruncated ? 'true' : 'false'),
    xmlElement('ContinuationToken', result.continuationToken),
    xmlElement('NextContinuationToken', result.nextContinuationToken),
    xmlElement('StartAfter', result.startAfter),
    xmlElement('EncodingType', result.encodingType),
    contentsXml(result.objects),
    commonPrefixesXml(result.commonPrefixes),
  ].join('');

  return xmlDocument(`<ListBucketResult xmlns="${S3_NAMESPACE}">${body}</ListBucketResult>`);
}

export function listObjectsV1Xml(result: ListObjectsResult): string {
  const body = [
    xmlElement('Name', result.bucket),
    xmlElement('Prefix', result.prefix),
    xmlElement('Marker', result.marker),
    xmlElement('NextMarker', result.nextMarker),
    xmlElement('MaxKeys', result.maxKeys),
    xmlElement('Delimiter', result.delimiter),
    xmlElement('IsTruncated', result.isTruncated ? 'true' : 'false'),
    xmlElement('EncodingType', result.encodingType),
    contentsXml(result.objects),
    commonPrefixesXml(result.commonPrefixes),
  ].join('');

  return xmlDocument(`<ListBucketResult xmlns="${S3_NAMESPACE}">${body}</ListBucketResult>`);
}

export function copyObjectResultXml(lastModified: Date, etag: string): string {
  return xmlDocument(
    `<CopyObjectResult>${xmlElement('LastModified', isoDate(lastModified))}${xmlElement('ETag', `"${etag}"`)}</CopyObjectResult>`,
  );
}

export function initiateMultipartXml(bucket: string, key: string, uploadId: string): string {
  return xmlDocument(
    `<InitiateMultipartUploadResult xmlns="${S3_NAMESPACE}">${xmlElement('Bucket', bucket)}${xmlElement('Key', key)}${xmlElement('UploadId', uploadId)}</InitiateMultipartUploadResult>`,
  );
}

export function completeMultipartXml(location: string, bucket: string, key: string, etag: string): string {
  return xmlDocument(
    `<CompleteMultipartUploadResult xmlns="${S3_NAMESPACE}">${xmlElement('Location', location)}${xmlElement('Bucket', bucket)}${xmlElement('Key', key)}${xmlElement('ETag', `"${etag}"`)}</CompleteMultipartUploadResult>`,
  );
}

export type PartSummary = {
  partNumber: number;
  lastModified: Date;
  etag: string;
  size: number;
};

export function listPartsXml(
  bucket: string,
  key: string,
  uploadId: string,
  parts: PartSummary[],
  maxParts: number,
  isTruncated: boolean,
  partNumberMarker: number,
  nextPartNumberMarker: number,
): string {
  const entries = parts
    .map(
      (part) =>
        `<Part>${xmlElement('PartNumber', part.partNumber)}${xmlElement('LastModified', isoDate(part.lastModified))}${xmlElement('ETag', `"${part.etag}"`)}${xmlElement('Size', part.size)}</Part>`,
    )
    .join('');

  return xmlDocument(
    `<ListPartsResult xmlns="${S3_NAMESPACE}">${xmlElement('Bucket', bucket)}${xmlElement('Key', key)}${xmlElement('UploadId', uploadId)}${xmlElement('PartNumberMarker', partNumberMarker)}${xmlElement('NextPartNumberMarker', nextPartNumberMarker)}${xmlElement('MaxParts', maxParts)}${xmlElement('IsTruncated', isTruncated ? 'true' : 'false')}${entries}</ListPartsResult>`,
  );
}

export function deleteResultXml(deleted: string[], errors: { key: string; code: string; message: string }[]): string {
  const deletedXml = deleted.map((key) => `<Deleted>${xmlElement('Key', key)}</Deleted>`).join('');
  const errorsXml = errors
    .map(
      (error) =>
        `<Error>${xmlElement('Key', error.key)}${xmlElement('Code', error.code)}${xmlElement('Message', error.message)}</Error>`,
    )
    .join('');
  return xmlDocument(`<DeleteResult xmlns="${S3_NAMESPACE}">${deletedXml}${errorsXml}</DeleteResult>`);
}

export function errorXml(code: string, message: string, resource: string, requestId: string): string {
  return xmlDocument(
    `<Error>${xmlElement('Code', code)}${xmlElement('Message', message)}${xmlElement('Resource', resource)}${xmlElement('RequestId', requestId)}</Error>`,
  );
}
