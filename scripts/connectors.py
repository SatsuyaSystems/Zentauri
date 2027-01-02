"""Small HTTPS and SMTP clients for Zentauri. Read private input only from stdin."""
import base64
import hashlib
import json
import os
import re
import smtplib
import ssl
import subprocess
import sys
import urllib.parse as url
from urllib.error import HTTPError
import urllib.request as web
from email.message import EmailMessage
from pathlib import Path


class NoRedirect(web.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(endpoint, headers=None, data=None):
    req = web.Request(endpoint, headers=headers or {})
    if data is not None:
        req.add_header("Content-Type","application/json")
        req.data = json.dumps(data).encode()
    try:
        result = web.build_opener(NoRedirect).open(req, timeout=15)
    except HTTPError as exc:
        # Only the status code is needed, even for expected 404 and 412 probes.
        exc.close()
        raise
    with result:
        body = result.read(2*1024*1024+1)
        if len(body)>2*1024*1024:
            raise ValueError("Response too large")
        return json.loads(body) if body else {}


def auth(host):
    config = Path(os.environ.get("DOCKER_CONFIG", Path.home()/".docker"))/"config.json"
    if not config.is_file():
        return {}
    cfg = json.loads(config.read_bytes())
    key = "https://index.docker.io/v1/" if host=="docker.io" else host
    entry = cfg.get("auths",{}).get(key,{})
    helper = cfg.get("credHelpers",{}).get(key,cfg.get("credsStore"))
    if helper and re.fullmatch(r"[a-zA-Z0-9._-]+",helper):
        job = subprocess.run(["docker-credential-"+helper,"get"],input=key+"\n",
                             text=True,capture_output=True,timeout=10)
        if job.returncode==0:
            cred=json.loads(job.stdout)
            value=cred["Username"]+":"+cred["Secret"]
            entry={"auth":base64.b64encode(value.encode()).decode()}
    if entry.get("auth"):
        return {"Authorization":"Basic "+entry["auth"]}
    return {}


MANIFESTS = (
    "application/vnd.docker.distribution.manifest.v2+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.oci.image.index.v1+json",
)


def registry_request(endpoint, headers, method="GET", data=None):
    req = web.Request(endpoint, data=data, headers=headers, method=method)
    try:
        result = web.build_opener(NoRedirect).open(req, timeout=15)
    except HTTPError as exc:
        # Only the status code is needed, even for expected 404 and 412 probes.
        exc.close()
        raise
    with result:
        body = result.read(2*1024*1024+1)
        if len(body)>2*1024*1024:
            raise ValueError("Registry response too large")
        return body, result.headers


def create_remote_tag(base, headers, args):
    source, target = args["source"], args["target"]
    manifests = base+args["repo"]+"/manifests/"
    headers = {**headers, "Accept": ", ".join(MANIFESTS)}
    try:
        registry_request(manifests+target, headers, "HEAD")
        return {"exists": True}
    except HTTPError as exc:
        if exc.code != 404:
            raise
    body, meta = registry_request(manifests+source, headers)
    kind = meta.get_content_type()
    if kind not in MANIFESTS or json.loads(body).get("schemaVersion") != 2:
        raise ValueError("Unsupported manifest type")
    # Keep the original media type and raw bytes, including multi-platform indexes.
    registry_request(manifests+target, {**headers, "Content-Type":kind,
                     "If-None-Match":"*"}, "PUT", body)
    saved, _ = registry_request(manifests+target, headers)
    return {"created": saved == body}


class TagCheck(Exception):
    """Fixed public messages only. Responses and credentials stay private."""


def checked_manifest(endpoint, headers, expected=""):
    body, meta = registry_request(endpoint, headers)
    digest = "sha256:"+hashlib.sha256(body).hexdigest()
    etag = '"'+digest+'"'
    if (meta.get_content_type() not in MANIFESTS or meta.get("Docker-Content-Digest") != digest
            or meta.get("ETag") != etag or json.loads(body).get("schemaVersion") != 2):
        raise TagCheck("A verified SHA-256 manifest digest and matching strong ETag are required.")
    if expected and digest != expected:
        raise TagCheck("The tag moved to a different manifest. Preview it again.")
    return digest, etag, body, meta.get_content_type()


def require_absent(endpoint, headers, message):
    try:
        registry_request(endpoint, headers, "HEAD")
    except HTTPError as exc:
        if exc.code == 404:
            return
        raise
    raise TagCheck(message)


def check_tag_support(endpoint, headers, etag):
    _, capabilities = registry_request(endpoint, headers, "OPTIONS")
    if "DELETE" not in {v.strip().upper() for v in capabilities.get("Allow","").split(",")}:
        raise TagCheck("This registry does not advertise deletion at the tag URL. Digest deletion is disabled.")
    # An ignored If-Match is unsafe for a moving tag. Probe without writing.
    different = '"sha256:' + ("0" if etag[8] != "0" else "1")*64 + '"'
    try:
        registry_request(endpoint, {**headers, "If-Match":different}, "HEAD")
    except HTTPError as exc:
        if exc.code == 412:
            return
        raise
    raise TagCheck("This registry does not enforce conditional tag requests. No changes were made.")


def change_remote_tag(base, headers, args):
    source, target = args["source"], args.get("target", "")
    rename = args["action"] == "rename"
    preview = args["mode"] == "local.registryReview"
    expected = args.get("digest", "")
    valid = lambda tag: (re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}", tag)
                         and not re.fullmatch(r"[a-fA-F0-9]{64}", tag))
    if (not valid(source) or (rename and (not valid(target) or target == source))
            or (not rename and (args["action"] != "remove" or target))
            or (not preview and (not re.fullmatch("sha256:[a-f0-9]{64}", expected)
                or args["mode"] != ("local.registryRename" if rename else "local.registryRemove")))):
        raise TagCheck("Only a reviewed tag operation is supported. Digests cannot be removed.")
    manifests = base+args["repo"]+"/manifests/"
    origin = manifests+source
    destination = manifests+target
    headers = {**headers, "Accept":", ".join(MANIFESTS)}
    digest, etag, body, kind = checked_manifest(origin, headers, expected)
    check_tag_support(origin, headers, etag)
    if rename:
        require_absent(destination, headers, "The new tag already exists. Choose a different name.")
    if preview:
        return {"digest":digest}
    if rename:
        try:
            registry_request(destination, {**headers, "Content-Type":kind,
                             "If-None-Match":"*"}, "PUT", body)
            checked_manifest(destination, headers, digest)
            # Copy first, then verify both tags before touching the original.
            digest, etag, _, _ = checked_manifest(origin, headers, digest)
        except Exception as exc:
            raise TagCheck("The copy could not be verified. No deletion was requested. Check both tags and push permissions.") from exc
    try:
        # Never construct a DELETE path using a digest, even for retries.
        registry_request(origin, {**headers, "If-Match":etag}, "DELETE")
        require_absent(origin, headers, "The original tag is still present. Refresh the tag list.")
        if rename:
            checked_manifest(destination, headers, digest)
    except HTTPError as exc:
        reason = {400:"Tag deletion rejected.", 401:"Authentication required.",
                  403:"Registry permission denied.", 405:"Tag deletion unsupported.",
                  409:"Tag conflict.", 412:"The tag changed. Deletion was refused.",
                  501:"Tag deletion unsupported."}.get(exc.code, "Deletion unconfirmed.")
        suffix = " The new tag was copied. Verify both tags before retrying." if rename else " Refresh before retrying."
        raise TagCheck(reason+suffix) from exc
    except Exception as exc:
        raise TagCheck("The tag change could not be confirmed. Refresh and verify the repository before retrying.") from exc
    return {"removed":True, "digest":digest, "renamed":rename}


def browse_registry(args):
    host,repo = args["host"],args["repo"]
    test = args.get("mode") == "local.registryTest"
    writing = args.get("mode") == "local.registryTag"
    change = args.get("mode") in ("local.registryReview","local.registryRename","local.registryRemove")
    loopback = url.urlsplit("//"+host).hostname in ("localhost","127.0.0.1","::1")
    scheme="http" if loopback else "https"
    headers = {} if loopback else auth(host)
    if host=="docker.io":
        if not repo:
            if not test:
                return {"status":"Docker Hub needs a repository such as library/nginx."}
            repo="library/nginx"
        if "/" not in repo:
            repo="library/"+repo
        scope="pull,push" if writing else "pull"
        if change and args["mode"] != "local.registryReview":
            scope = "pull,push,delete" if args["mode"] == "local.registryRename" else "pull,delete"
        token = request("https://auth.docker.io/token?"+url.urlencode({
            "service":"registry.docker.io","scope":f"repository:{repo}:{scope}"}),headers)
        headers={"Authorization":"Bearer "+token["token"]}
        host="registry-1.docker.io"
    base=f"{scheme}://{host}/v2/"
    if change:
        return change_remote_tag(base,headers,{**args,"repo":repo})
    if writing:
        return create_remote_tag(base,headers,{**args,"repo":repo})
    route = repo+"/tags/list" if repo else "_catalog"
    if test:
        registry_request(base+(route+"?n=1" if repo else ""), headers)
        return {"status":"Repository readable" if repo else "Registry reachable", "ok":True}
    last = args.get("last","")
    query={"n":100}
    if last:
        query["last"]=last
    body,meta=registry_request(base+route+"?"+url.urlencode(query), headers)
    items=json.loads(body)["tags" if repo else "repositories"] or []
    if not isinstance(items,list) or any(not isinstance(i,str) or not re.fullmatch(r"[a-zA-Z0-9._/-]{1,512}", i) for i in items):
        raise ValueError("Invalid registry response")
    # Only use a cursor from our response. Never follow registry-provided links,
    # which could send authorization credentials to another endpoint.
    page=items[:100]
    if last in page:
        return {"status":"Registry does not support pagination for this list."}
    more=len(items)>=100 or 'rel="next"' in meta.get("Link","")
    return {"items":page, "next":page[-1] if page and more else ""}


def browse(args):
    try:
        return browse_registry(args)
    except TagCheck as exc:
        return {"status":str(exc), "ok":False}
    except HTTPError as exc:
        status = {401:"Authentication required",403:"Registry permission denied",
                  404:"Repository or manifest unavailable",405:"Operation unsupported",501:"Operation unsupported",
                  409:"Tag conflict",412:"Tag already exists",429:"Registry rate limit reached"}
        return {"status":status.get(exc.code,"Registry request failed"),"ok":False}


def send(channel, cfg, text):
    if channel=="discord":
        request(cfg["webhook"],data={"content":text,"allowed_mentions":{"parse":[]}})
    elif channel=="telegram":
        response=request("https://api.telegram.org/bot"+cfg["token"]+"/sendMessage",
                         data={"chat_id":cfg["chat"],"text":text})
        if not response.get("ok"):
            raise ValueError("Delivery rejected")
    elif channel=="gotify":
        request(cfg["endpoint"].rstrip("/")+"/message", {"X-Gotify-Key":cfg["token"]},
                {"title":"Zentauri","message":text,"priority":5})
    elif channel=="ntfy":
        headers={"Authorization":"Bearer "+cfg["token"]} if cfg.get("token") else {}
        request(cfg["endpoint"].rstrip("/")+"/",headers,{"topic":cfg["topic"],"title":"Zentauri","message":text})
    elif channel=="email":
        mail=EmailMessage()
        mail["Subject"]="Zentauri · Docker notification"
        mail["From"]=cfg["sender"]
        mail["To"]=cfg["recipient"]
        mail.set_content(text)
        port=int(cfg["port"])
        with (smtplib.SMTP_SSL(cfg["host"],port,context=ssl.create_default_context(),timeout=12)
              if port==465 else smtplib.SMTP(cfg["host"],port,timeout=12)) as server:
            if port!=465:
                server.starttls(context=ssl.create_default_context())
            if cfg.get("user"):
                server.login(cfg["user"],cfg["password"])
            server.send_message(mail)


def main():
    args=json.load(sys.stdin)
    if sys.argv[1]=="registry":
        print(json.dumps(browse(args)))
    elif sys.argv[1]=="notify":
        errors=[]
        for channel,cfg in args["channels"].items():
            try:
                send(channel,cfg,args["message"])
            except Exception:
                errors.append(channel)
        print(json.dumps({"failed":errors}))
    else:
        raise ValueError("Unknown job")


if __name__=="__main__":
    try:
        main()
    except Exception:
        sys.exit(1)
