import unittest
from unittest.mock import Mock

from mirror import Bucket, Stop, mirror


class Store:
    def __init__(self):
        self.objects = {str(i): (bytes([i]), {"ContentType": "image/png"}) for i in range(12)}
        self.modified = 1

    def index(self):
        return {k: (body.hex(), len(body), self.modified) for k, (body, _) in self.objects.items()}

    def read(self, key, etag):
        return self.objects[key]

    def write(self, key, data):
        self.objects[key] = data
        return data[0].hex()

    def delete(self, key):
        del self.objects[key]


class MirrorTest(unittest.TestCase):
    def setUp(self):
        self.source, self.replica = Store(), Store()

    def test_copy_then_reverse(self):
        self.replica.objects.clear()
        self.source.write("folder/a\nb", (b"test", {"Metadata": {"kind": "image"}}))
        mirror(self.source, self.replica, False)
        mirror(self.source, self.replica, True)
        self.replica.delete("4")
        self.replica.write("3", (b"x", {}))
        self.replica.write("1", (b"\1", {"ContentType": "application/pdf"}))
        mirror(self.replica, self.source, False)
        self.assertEqual(self.source.objects, self.replica.objects)

    def test_large_deletion_stops_before_writing_anything(self):
        for key in ["0", "1", "2"]:
            self.source.delete(key)
        self.source.write("new", (b"new", {}))
        with self.assertRaisesRegex(Stop, "Large deletion"):
            mirror(self.source, self.replica, False)
        self.assertEqual(self.replica.objects, Store().objects)

    def test_incomplete_listing_aborts(self):
        source = Bucket.__new__(Bucket)
        source.name = "test"
        source.client = Mock()
        source.client.get_paginator.return_value.paginate.return_value = [{"IsTruncated": True, "KeyCount": 0}]
        with self.assertRaisesRegex(Stop, "Incomplete listing"):
            mirror(source, self.replica, False)

    def test_failed_verification_or_concurrent_change_preserves_deletions(self):
        self.source.delete("0")
        self.source.write("new", (b"new", {}))
        self.replica.read = Mock(return_value=(b"damaged", {}))
        with self.assertRaisesRegex(Stop, "Read-back"):
            mirror(self.source, self.replica, False)
        self.assertIn("0", self.replica.objects)
        self.replica = Store()
        self.source.index = Mock(side_effect=[self.source.index(), {}])
        with self.assertRaisesRegex(Stop, "Primary changed"):
            mirror(self.source, self.replica, False)
        self.assertIn("0", self.replica.objects)

    def test_check_always_reads_and_never_writes(self):
        self.replica.modified = 2
        self.replica.write("1", (b"\1", {}))
        self.replica.write = Mock()
        with self.assertRaisesRegex(Stop, "metadata differ"):
            mirror(self.source, self.replica, True)
        self.replica.write.assert_not_called()
        self.replica.delete("2")
        with self.assertRaisesRegex(Stop, "names differ"):
            mirror(self.source, self.replica, True)
