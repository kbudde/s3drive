import boto3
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


name = 's3drive-live-test'
before = [b['Name'] for b in s3.list_buckets()['Buckets']]
print('buckets before:', before)

s3.create_bucket(Bucket=name)
after = [b['Name'] for b in s3.list_buckets()['Buckets']]
check(name in after, 'create bucket on Proton Drive')
check(s3.head_bucket(Bucket=name)['ResponseMetadata']['HTTPStatusCode'] == 200, 'head bucket')

s3.delete_bucket(Bucket=name)
final = [b['Name'] for b in s3.list_buckets()['Buckets']]
check(name not in final, 'delete bucket (moved to Proton trash)')

print('LIVE BUCKET CHECKS PASSED')
