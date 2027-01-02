"""Metadata-only search. No redirect, asset download or caller-supplied host."""
import json
import re
import sys
import urllib.parse
import urllib.request
from urllib.error import HTTPError


class FixedOrigin(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def require(ok):
    if not ok:
        raise ValueError("Invalid catalog response or filter.")


def fetch(curse, endpoint, query, token):
    base = "https://api.curseforge.com/v1/" if curse else "https://api.modrinth.com/v2/"
    headers = {"Accept": "application/json", "User-Agent": "Zentauri/GameHub (Docker controller)"}
    if curse:
        headers["x-api-key"] = token
    request = urllib.request.Request(base + endpoint + "?" + urllib.parse.urlencode(query), headers=headers)
    with urllib.request.build_opener(FixedOrigin()).open(request, timeout=9) as response:
        payload = response.read(4194305)
        require(len(payload) <= 4194304)
        return json.loads(payload)


def catalog(args):
    provider = args["provider"]
    curse = provider == "curseforge"
    token = args.get("token", "")
    if curse and not re.fullmatch(r"[!-~]{12,512}", token):
        return {"error": "Enter a CurseForge API key to browse this provider."}
    version, loader = args["version"], args["loader"]
    require(provider in ("modrinth", "curseforge") and re.fullmatch(r"\d{1,3}\.\d{1,3}(?:\.\d{1,3})?", version))
    require(loader in ("fabric", "forge", "neoforge", "paper", "purpur", "modpack"))
    pack = loader == "modpack"
    plugin = loader in ("paper", "purpur")
    loaders = ([loader, "paper", "spigot", "bukkit"] if plugin else [loader])
    project = args.get("project", "")
    if not project:
        phrase = args["query"].strip()
        require(1 <= len(phrase) <= 80)
        if curse:
            query = dict(gameId=432, classId=4471 if pack else 5 if plugin else 6,
                         searchFilter=phrase, gameVersion=version, pageSize=20)
            data = fetch(True, "mods/search", query, token)["data"]
        else:
            facets = [["project_type:" + ("modpack" if pack else "mod")], ["versions:" + version],
                      ["server_side!=unsupported"]]
            if not pack:
                facets.append(["categories:" + name for name in set(loaders)])
            data = fetch(False, "search", dict(query=phrase, limit=20, facets=json.dumps(facets)), "")["hits"]
        projects = []
        for hit in data[:20]:
            slug = hit["slug"]
            pid = str(hit["id"] if curse else hit["project_id"])
            if not (re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}", slug)
                    and re.fullmatch(r"[A-Za-z0-9]{1,24}", pid)):
                continue
            if hit.get("server_side") == "unsupported":
                continue
            projects.append(dict(id=pid, slug=slug, title=(hit["name"] if curse else hit["title"])[:100],
                                summary=(hit["summary"] if curse else hit["description"])[:220]))
        return dict(projects=projects)
    require(re.fullmatch(r"\d{1,16}" if curse else r"[A-Za-z0-9]{1,24}", project))
    if curse:
        releases = fetch(True, "mods/" + project + "/files",
                         dict(gameVersion=version, pageSize=50), token)["data"]
    else:
        query = {"game_versions": json.dumps([version])}
        if not pack:
            query["loaders"] = json.dumps(sorted(set(loaders)))
        releases = fetch(False, "project/" + project + "/version", query, "")
    matches = []
    for row in releases:
        if curse:
            if row.get("releaseType") != 1 or not row.get("isAvailable") or str(row["modId"]) != project:
                continue
            tags = row["gameVersions"]
            title, date = row["displayName"], row["fileDate"]
            if not pack and not row["fileName"].lower().endswith(".jar"):
                continue
        else:
            if row.get("version_type") != "release" or row["project_id"] != project:
                continue
            tags = row["game_versions"] + row["loaders"]
            title, date = row["version_number"], row["date_published"]
            if not pack and not any(f["filename"].lower().endswith(".jar") for f in row["files"]):
                continue
        rid = str(row["id"])
        if version not in tags or not re.fullmatch(r"[A-Za-z0-9]{1,24}", rid):
            continue
        available = {name.lower() for name in tags}
        if not pack and not available.intersection(loaders):
            continue
        release = dict(id=rid, title=title[:100], date=date[:10])
        relations = []
        for dep in row.get("dependencies") or []:
            kind = {3: "required", 5: "incompatible"}.get(dep.get("relationType")) if curse else dep.get("dependency_type")
            pid = str(dep.get("modId" if curse else "project_id") or "")
            fid = str(dep.get("fileId" if curse else "version_id") or "")
            valid = r"\d{1,16}" if curse else r"[A-Za-z0-9]{1,24}"
            if kind not in ("required", "incompatible") or not re.fullmatch(valid, pid):
                continue
            relation = dict(project=pid, kind=kind)
            if fid and re.fullmatch(valid, fid):
                relation["release"] = fid
            relations.append(relation)
        if relations:
            release["dependencies"] = relations[:50]
        matches.append(release)
        if len(matches) >= 20:
            break
    return dict(releases=matches)


if __name__ == "__main__":
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (128 * 1024**2, 128 * 1024**2))
        result = catalog(json.load(sys.stdin))
    except HTTPError as exc:
        result = {"error": "Provider rejected the query (HTTP %d). Check the API key or rate limits." % exc.code}
    except Exception:
        result = {"error": "Cannot load compatible releases. Check the provider, network and game version."}
    print(json.dumps(result))
