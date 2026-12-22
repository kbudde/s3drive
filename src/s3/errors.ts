export class S3Error extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'S3Error';
  }

  static noSuchBucket(bucket: string): S3Error {
    return new S3Error('NoSuchBucket', 404, `The specified bucket does not exist: ${bucket}`);
  }

  static noSuchKey(key: string): S3Error {
    return new S3Error('NoSuchKey', 404, `The specified key does not exist: ${key}`);
  }

  static bucketNotEmpty(bucket: string): S3Error {
    return new S3Error('BucketNotEmpty', 409, `The bucket you tried to delete is not empty: ${bucket}`);
  }

  static bucketAlreadyOwnedByYou(bucket: string): S3Error {
    return new S3Error(
      'BucketAlreadyOwnedByYou',
      409,
      `Your previous request to create the named bucket succeeded and you already own it: ${bucket}`,
    );
  }

  static invalidBucketName(bucket: string): S3Error {
    return new S3Error('InvalidBucketName', 400, `The specified bucket is not valid: ${bucket}`);
  }

  static accessDenied(message = 'Access Denied'): S3Error {
    return new S3Error('AccessDenied', 403, message);
  }

  static signatureDoesNotMatch(): S3Error {
    return new S3Error(
      'SignatureDoesNotMatch',
      403,
      'The request signature we calculated does not match the signature you provided. Check your key and signing method.',
    );
  }

  static invalidAccessKeyId(): S3Error {
    return new S3Error('InvalidAccessKeyId', 403, 'The AWS access key id you provided does not exist in our records.');
  }

  static requestTimeTooSkewed(): S3Error {
    return new S3Error(
      'RequestTimeTooSkewed',
      403,
      'The difference between the request time and the current time is too large.',
    );
  }

  static invalidArgument(message: string): S3Error {
    return new S3Error('InvalidArgument', 400, message);
  }

  static notImplemented(
    message = 'A header or query you provided implies functionality that is not implemented',
  ): S3Error {
    return new S3Error('NotImplemented', 501, message);
  }

  static methodNotAllowed(message = 'The specified method is not allowed against this resource'): S3Error {
    return new S3Error('MethodNotAllowed', 405, message);
  }

  static invalidRange(): S3Error {
    return new S3Error('InvalidRange', 416, 'The requested range is not satisfiable');
  }

  static badDigest(message: string): S3Error {
    return new S3Error('BadDigest', 400, message);
  }

  static preconditionFailed(message = 'At least one of the preconditions you specified did not hold'): S3Error {
    return new S3Error('PreconditionFailed', 412, message);
  }

  static internalError(message = 'We encountered an internal error. Please try again.'): S3Error {
    return new S3Error('InternalError', 500, message);
  }
}
