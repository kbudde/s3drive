import io

import boto3
from boto3.s3.transfer import TransferConfig
from botocore.config import Config

s3 = boto3.client(
    's3',
    endpoint_url='http://127.0.0.1:18080',
    aws_access_key_id='test',
    aws_secret_access_key='test',
    region_name='us-east-1',
    config=Config(s3={'addressing_style': 'path'}),
)


def check(condition, message):
    if not condition:
        raise AssertionError(f'FAIL: {message}')
    print(f'PASS: {message}')


bucket = 's3drive-live-test'
s3.create_bucket(Bucket=bucket)
check(True, 'create bucket')

s3.put_object(Bucket=bucket, Key='hello.txt', Body=b'hello live proton', ContentType='text/plain', Metadata={'foo': 'bar'})
obj = s3.get_object(Bucket=bucket, Key='hello.txt')
check(obj['Body'].read() == b'hello live proton', 'put/get object through the gateway')
check(obj['ContentType'] == 'text/plain', 'content type')
check(obj['Metadata'] == {'foo': 'bar'}, 'user metadata')

head = s3.head_object(Bucket=bucket, Key='hello.txt')
check(head['ContentLength'] == 17, 'head object')

ranged = s3.get_object(Bucket=bucket, Key='hello.txt', Range='bytes=6-9')
check(ranged['Body'].read() == b'live', 'range get')

s3.put_object(Bucket=bucket, Key='dir/a.txt', Body=b'a')
s3.put_object(Bucket=bucket, Key='dir/b.txt', Body=b'b')
listing = s3.list_objects_v2(Bucket=bucket, Prefix='dir/')
check([o['Key'] for o in listing['Contents']] == ['dir/a.txt', 'dir/b.txt'], 'list objects by prefix')

s3.copy_object(Bucket=bucket, Key='copy.txt', CopySource={'Bucket': bucket, 'Key': 'hello.txt'})
check(s3.get_object(Bucket=bucket, Key='copy.txt')['Body'].read() == b'hello live proton', 'copy object')

content = b'y' * (11 * 1024 * 1024)
s3.upload_fileobj(
    io.BytesIO(content),
    bucket,
    'big.bin',
    Config=TransferConfig(multipart_threshold=5 * 1024 * 1024, multipart_chunksize=5 * 1024 * 1024),
)
got = s3.get_object(Bucket=bucket, Key='big.bin')['Body'].read()
check(got == content, 'multipart upload/download (11 MiB)')

for key in ['hello.txt', 'copy.txt', 'big.bin', 'dir/a.txt', 'dir/b.txt', 'dir/']:
    s3.delete_object(Bucket=bucket, Key=key)
s3.delete_bucket(Bucket=bucket)
check(True, 'cleanup: delete objects and bucket')

print('LIVE S3 OBJECT CHECKS PASSED')
