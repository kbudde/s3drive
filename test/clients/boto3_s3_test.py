import base64
import hashlib
import io

import boto3
import botocore
from boto3.s3.transfer import TransferConfig
from botocore.config import Config

s3 = boto3.client(
    's3',
    endpoint_url='http://127.0.0.1:19000',
    aws_access_key_id='test',
    aws_secret_access_key='test',
    region_name='us-east-1',
    config=Config(s3={'addressing_style': 'path'}),
)


def check(condition, message):
    if not condition:
        raise AssertionError(f'FAIL: {message}')
    print(f'PASS: {message}')


s3.create_bucket(Bucket='demo')
check([b['Name'] for b in s3.list_buckets()['Buckets']] == ['demo'], 'create/list buckets')

s3.put_object(Bucket='demo', Key='hello.txt', Body=b'hello world', ContentType='text/plain', Metadata={'foo': 'bar'})
obj = s3.get_object(Bucket='demo', Key='hello.txt')
check(obj['Body'].read() == b'hello world', 'put/get object')
check(obj['ContentType'] == 'text/plain', 'content-type round-trip')
check(obj['Metadata'] == {'foo': 'bar'}, 'user metadata round-trip')
check(s3.head_object(Bucket='demo', Key='hello.txt')['ContentLength'] == 11, 'head object')

ranged = s3.get_object(Bucket='demo', Key='hello.txt', Range='bytes=6-10')
check(ranged['Body'].read() == b'world', 'range get')
check(ranged['ContentRange'] == 'bytes 6-10/11', 'content-range header')

s3.put_object(Bucket='demo', Key='dir/a.txt', Body=b'a')
s3.put_object(Bucket='demo', Key='dir/b.txt', Body=b'b')
top = s3.list_objects_v2(Bucket='demo', Delimiter='/')
check([p['Prefix'] for p in top.get('CommonPrefixes', [])] == ['dir/'], 'list v2 common prefixes')
check('hello.txt' in [o['Key'] for o in top.get('Contents', [])], 'list v2 contents')
flat = s3.list_objects_v2(Bucket='demo', Prefix='dir/')
check([o['Key'] for o in flat.get('Contents', [])] == ['dir/a.txt', 'dir/b.txt'], 'list v2 prefix')

v1 = s3.list_objects(Bucket='demo', Delimiter='/')
check([p['Prefix'] for p in v1.get('CommonPrefixes', [])] == ['dir/'], 'list v1 common prefixes')

s3.copy_object(Bucket='demo', Key='copy.txt', CopySource={'Bucket': 'demo', 'Key': 'hello.txt'})
check(s3.get_object(Bucket='demo', Key='copy.txt')['Body'].read() == b'hello world', 'copy object')

s3.copy_object(
    Bucket='demo',
    Key='copy-meta.txt',
    CopySource={'Bucket': 'demo', 'Key': 'hello.txt'},
    MetadataDirective='REPLACE',
    ContentType='application/json',
    Metadata={'color': 'blue'},
)
meta = s3.head_object(Bucket='demo', Key='copy-meta.txt')
check(meta['ContentType'] == 'application/json', 'copy with metadata replace (content type)')
check(meta['Metadata'] == {'color': 'blue'}, 'copy with metadata replace (user metadata)')

check(s3.get_bucket_versioning(Bucket='demo').get('Status') is None, 'get bucket versioning probe')
check(s3.get_bucket_acl(Bucket='demo')['Owner']['ID'] == 's3drive', 'get bucket acl probe')

sha256 = base64.b64encode(hashlib.sha256(b'checksummed').digest()).decode()
s3.put_object(Bucket='demo', Key='sum.txt', Body=b'checksummed', ChecksumSHA256=sha256)
summed = s3.get_object(Bucket='demo', Key='sum.txt', ChecksumMode='ENABLED')
check(summed['ChecksumSHA256'] == sha256, 'checksum round-trip')
check(summed['Body'].read() == b'checksummed', 'checksum body')

try:
    s3.get_object(Bucket='demo', Key='hello.txt', IfNoneMatch=s3.head_object(Bucket='demo', Key='hello.txt')['ETag'])
    check(False, 'conditional GET returns 304')
except botocore.exceptions.ClientError as error:
    check(error.response['ResponseMetadata']['HTTPStatusCode'] == 304, 'conditional GET returns 304')

upload = s3.create_multipart_upload(Bucket='demo', Key='mpu-copy.bin')
upload_id = upload['UploadId']
copied_part = s3.upload_part_copy(
    Bucket='demo',
    Key='mpu-copy.bin',
    PartNumber=1,
    UploadId=upload_id,
    CopySource={'Bucket': 'demo', 'Key': 'hello.txt'},
)
check('ETag' in copied_part['CopyPartResult'], 'upload part copy')
uploads = s3.list_multipart_uploads(Bucket='demo').get('Uploads', [])
check(upload_id in [entry['UploadId'] for entry in uploads], 'list multipart uploads')
s3.abort_multipart_upload(Bucket='demo', Key='mpu-copy.bin', UploadId=upload_id)

content = b'x' * (12 * 1024 * 1024)
s3.upload_fileobj(
    io.BytesIO(content),
    'demo',
    'big.bin',
    Config=TransferConfig(multipart_threshold=5 * 1024 * 1024, multipart_chunksize=5 * 1024 * 1024),
)
big = s3.get_object(Bucket='demo', Key='big.bin')
check(big['Body'].read() == content, 'multipart upload/download (12 MiB)')
check(big['ETag'].strip('"').endswith('-3'), f"multipart ETag shape ({big['ETag']})")

s3.delete_object(Bucket='demo', Key='hello.txt')
keys = [o['Key'] for o in s3.list_objects_v2(Bucket='demo')['Contents']]
check('hello.txt' not in keys, 'delete object')

s3.delete_object(Bucket='demo', Key='big.bin')
s3.delete_object(Bucket='demo', Key='copy.txt')
s3.delete_object(Bucket='demo', Key='copy-meta.txt')
s3.delete_object(Bucket='demo', Key='sum.txt')
s3.delete_object(Bucket='demo', Key='dir/a.txt')
s3.delete_object(Bucket='demo', Key='dir/b.txt')
s3.delete_object(Bucket='demo', Key='dir/')
s3.delete_bucket(Bucket='demo')
check(not s3.list_buckets()['Buckets'], 'delete bucket')

print('ALL BOTO3 CHECKS PASSED')
