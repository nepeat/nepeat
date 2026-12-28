import os
import sys
from concurrent.futures import ThreadPoolExecutor

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError


class Stop(Exception):
    pass


class Bucket:
    def __init__(self, prefix):
        def setting(key):
            return os.environ[f"{prefix}_{key}"]

        port = setting("BUCKET_PORT")
        scheme = "https" if port == "443" else "http"
        self.name = setting("BUCKET_NAME")
        self.client = boto3.client(
            "s3",
            endpoint_url=f"{scheme}://{setting('BUCKET_HOST')}:{port}",
            aws_access_key_id=setting("AWS_ACCESS_KEY_ID"),
            aws_secret_access_key=setting("AWS_SECRET_ACCESS_KEY"),
            region_name=os.getenv(f"{prefix}_BUCKET_REGION") or "us-east-1",
            config=Config(
                s3={"addressing_style": "path"},
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
            ),
        )

    def index(self):
        result = {}
        for page in self.client.get_paginator("list_objects_v2").paginate(Bucket=self.name):
            if page.get("KeyCount") != len(page.get("Contents", [])) or (
                page.get("IsTruncated") and not page.get("NextContinuationToken")
            ):
                raise Stop("Incomplete listing")
            for item in page.get("Contents", []):
                result[item["Key"]] = (item["ETag"], item["Size"], item["LastModified"])
        return result

    def read(self, key, etag):
        obj = self.client.get_object(Bucket=self.name, Key=key, IfMatch=etag)
        fields = ("ContentType", "ContentDisposition", "ContentEncoding", "ContentLanguage", "CacheControl", "Expires", "Metadata")
        return obj["Body"].read(), {field: obj[field] for field in fields if field in obj}

    def write(self, key, data):
        body, metadata = data
        return self.client.put_object(Bucket=self.name, Key=key, Body=body, **metadata)["ETag"]

    def delete(self, key):
        self.client.delete_object(Bucket=self.name, Key=key)


def mirror(source, replica, check):
    original = source.index()
    copy = replica.index()
    removed = copy.keys() - original.keys()
    if check and original.keys() != copy.keys():
        raise Stop("Object names differ")
    if removed and (len(removed) * 5 >= len(copy) or len(removed) > 100):
        raise Stop("Large deletion blocked; check the primary and the last snapshot")

    def reconcile(key):
        etag, size, modified = original[key]
        previous = copy.get(key)
        if not check and previous and previous[:2] == (etag, size) and previous[2] > modified:
            return
        data = source.read(key, etag)
        if previous and (check or modified <= previous[2]) and replica.read(key, previous[0]) == data:
            return
        if check:
            raise Stop("Object data or metadata differ")
        written = replica.write(key, data)
        if replica.read(key, written) != data:
            raise Stop("Read-back verification failed")

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(reconcile, original))
    if original != source.index():
        raise Stop("Primary changed; retry next run")
    if not check:
        for key in removed:
            replica.delete(key)
    if replica.index().keys() != original.keys():
        raise Stop("Final listing differs")
    print("Buckets verified" if check else "Mirror complete")


def main():
    if sys.argv[1:] not in ([], ["--check"]):
        raise Stop("Expected no arguments or --check")
    ceph, r2 = Bucket("CEPH"), Bucket("R2")
    source, replica = {"ceph": (ceph, r2), "r2": (r2, ceph)}[os.environ["PRIMARY"]]
    mirror(source, replica, "--check" in sys.argv)


if __name__ == "__main__":
    try:
        main()
    except Stop as error:
        sys.exit(str(error))
    except ClientError as error:
        sys.exit(f"{error.operation_name} failed ({error.response['ResponseMetadata']['HTTPStatusCode']})")
    except Exception as error:
        sys.exit(f"Mirror failed: {type(error).__name__}")
