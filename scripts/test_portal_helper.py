"""Offline checks for the packaged TOTP and Web Push helper."""
import base64
import json
import signal
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils

import portal


def decode(token):
    return base64.urlsafe_b64decode(token + '=' * (-len(token) % 4))


class PortalTest(unittest.TestCase):
    def tearDown(self):
        signal.alarm(0)

    def test_adjacent_steps_and_invalid_code(self):
        now = 1_800_000_000
        raw = b'fixture-for-local-totp-test'
        key = base64.b32encode(raw).decode()
        for delta in (-30, 0, 30):
            code = portal.otp(raw).generate(now + delta).decode()
            self.assertEqual(portal.verify(key, code, now), (now + delta) // 30)
        self.assertIsNone(portal.verify(key, "invalid", now))
        self.assertIsNone(portal.verify(key, portal.otp(raw).generate(now + 90).decode(), now))

    @patch('http.client.HTTPSConnection')
    def test_signature_endpoint_and_empty_body(self, connection):
        args = dict(portal.vapid_key(), contact='mailto:admin@example.test',
                    endpoint='https://fcm.googleapis.com/fcm/send/fixture-only')
        client = connection.return_value
        client.getresponse.return_value.status = 201
        self.assertEqual(portal.push(args), {'status': 201})
        connection.assert_called_once()
        self.assertEqual(connection.call_args.args[0], 'fcm.googleapis.com')
        self.assertEqual(client.request.call_args.kwargs['body'], b'')
        auth = client.request.call_args.kwargs['headers']['Authorization']
        public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), decode(args['public']))
        h, p, sig = auth.removeprefix('vapid t=').split(',')[0].split('.')
        raw = decode(sig)
        signature = utils.encode_dss_signature(int.from_bytes(raw[:32], 'big'), int.from_bytes(raw[32:], 'big'))
        public.verify(signature, (h + '.' + p).encode(), ec.ECDSA(hashes.SHA256()))
        self.assertEqual(json.loads(decode(p))['aud'], 'https://fcm.googleapis.com')
        for bad in ('http://example.test/test', 'https://fake.example.test/push',
                    'https://fcm.googleapis.com/test?q=1', 'https://fcm.googleapis.com@other.test/aaa'):
            with self.assertRaises(ValueError):
                portal.push(dict(args, endpoint=bad))
        connection.assert_called_once()


if __name__ == '__main__':
    unittest.main()
