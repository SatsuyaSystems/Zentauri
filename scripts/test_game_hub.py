"""Offline provider and stats fixtures. No API credentials, downloads or Docker needed."""
import json
import runpy
import tempfile
from pathlib import Path
from unittest.mock import patch

from test_game_worlds import run

module = runpy.run_path(str(Path(__file__).resolve().parents[1] / "src/storage/game/catalog.py"))
catalog = module["catalog"]


def test_catalog():
    release = dict(id="Release1", project_id="Sample1", version_number="1.0", date_published="2025-01-02",
                   version_type="release", loaders=["fabric"], game_versions=["1.21.1"], files=[{"filename": "test.jar"}])
    request = dict(provider="modrinth", version="1.21.1", loader="fabric", project="Sample1")
    with patch.dict(catalog.__globals__, fetch=lambda *_: [release]):
        release["dependencies"] = [
            dict(dependency_type="required", project_id="Lib", version_id="First"),
            dict(dependency_type="optional", project_id="Ignored"),
            dict(dependency_type="required", project_id="../path"),
        ]
        choice = catalog(request)["releases"][0]
        assert choice["id"] == "Release1"
        assert choice["dependencies"] == [dict(kind="required", project="Lib", release="First")]
        for change in [{"loader": "forge"}, {"version": "1.20.1"}, {"project": "OtherProject"}]:
            assert not catalog({**request, **change})["releases"]
        for invalid in [{"project": "../path"}, {"loader": "other"}, {"version": "LATEST"}]:
            try:
                catalog({**request, **invalid})
            except ValueError:
                continue
            raise AssertionError("Invalid input accepted")
    file = dict(id=45, modId=12, isAvailable=True, releaseType=1, gameVersions=["1.21.1", "Bukkit"],
                displayName="1.0", fileDate="2025-01-02", fileName="plugin.jar")
    request.update(provider="curseforge", project="12", loader="paper")
    assert "API key" in catalog(request)["error"]
    request.update(token="synthetic-placeholder")
    with patch.dict(catalog.__globals__, fetch=lambda *_: {"data": [file]}):
        file["dependencies"] = [dict(relationType=5, modId=67), dict(relationType=3, modId=89)]
        choice = catalog(request)["releases"][0]
        assert choice["id"] == "45"
        assert choice["dependencies"] == [dict(kind="incompatible", project="67"), dict(kind="required", project="89")]
        assert not catalog({**request, "loader":"fabric"})["releases"]
    print("PASS  provider fixtures, release scope, game version, loader and key handling")


def test_stats(root):
    uid = "00000000-0000-0000-0000-000000000001"
    data = root / "world/stats"
    data.mkdir(parents=True)
    (root / "usercache.json").write_text(json.dumps([{"name":"Sample", "uuid":uid}]))
    (data / (uid + ".json")).write_text(json.dumps({"stats":{"minecraft:custom":
        {"minecraft:play_time":72000, "minecraft:mob_kills":8,"minecraft:deaths":1}}}))
    (data / (uid[:-1]+"2.json")).symlink_to(root / "usercache.json")
    result = run(root, "Players", world="world", path="stats")
    assert result["skipped"] == 1
    player, = result["players"]
    assert player["ticks"] == 72000 and player["name"] == "Sample" and player["kills"] == 8
    run(root, "Players", False, world="../other", path="stats")
    print("PASS  saved Java player stats, user cache, links and path isolation")


if __name__ == "__main__":
    test_catalog()
    with tempfile.TemporaryDirectory() as temp:
        test_stats(Path(temp))
