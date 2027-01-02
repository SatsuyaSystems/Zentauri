"""Verify a single WebAuthn ceremony using Yubico python-fido2."""
import json
import signal
import sys
from urllib.parse import urlparse
from fido2.server import Fido2Server
from fido2.webauthn import PublicKeyCredentialRpEntity, UserVerificationRequirement, AttestedCredentialData
from fido2.utils import websafe_decode, websafe_encode

signal.alarm(6)
req=json.load(sys.stdin)
origin=req["origin"]
hostname=urlparse(origin).hostname
server=Fido2Server(PublicKeyCredentialRpEntity(id=hostname,name="Zentauri"),
                   verify_origin=lambda supplied: supplied==origin)
state={"challenge":req["challenge"],"user_verification":UserVerificationRequirement.REQUIRED}
response=req["credential"]
if req["register"]:
    auth=server.register_complete(state,response)
    key=auth.credential_data
    if not key or websafe_encode(key.credential_id)!=response["rawId"]:
        raise ValueError()
    print(json.dumps({"data":websafe_encode(bytes(key)),"counter":auth.counter}))
else:
    from fido2.webauthn import AuthenticationResponse
    result=AuthenticationResponse.from_dict(response)
    key=AttestedCredentialData(websafe_decode(req["data"]))
    if result.response.user_handle!=req["user"].encode():
        raise ValueError()
    server.authenticate_complete(state,[key],result)
    print(json.dumps({"counter":result.response.authenticator_data.counter}))

