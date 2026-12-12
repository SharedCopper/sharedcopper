"""Restore NuGet packages for the add-in without nuget.exe or a .NET SDK.

Reads packages.txt (id version per line), downloads each .nupkg from nuget.org
with its .NETFramework dependencies, and unpacks into ../packages/<id>/<version>.
Run: python -I tools/restore.py
"""
import io
import json
import os
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PKG_DIR = os.path.join(ROOT, "packages")
FEED = "https://api.nuget.org/v3-flatcontainer"


def parse_version(v):
    return tuple(int(x) for x in re.findall(r"\d+", v.split("-")[0]))


def min_version(spec):
    # NuGet range "[1.2, )" or "1.2" -> lowest allowed version.
    return spec.strip("[]() ").split(",")[0].strip()


def pick_group(groups):
    best = None
    for g in groups:
        tfm = (g.get("targetFramework") or "").lower()
        m = re.match(r"\.?net(?:framework)?,?(?:version=v)?(\d)\.?(\d)?\.?(\d)?$", tfm.replace(" ", ""))
        if tfm == "":
            cand = (0, 0, 0)
        elif m and (tfm.startswith(".netframework") or re.match(r"net\d", tfm)):
            cand = tuple(int(x or 0) for x in m.groups())
            if cand > (4, 8, 0) or cand[0] >= 5:
                continue
        else:
            continue
        if best is None or cand > best[0]:
            best = (cand, g)
    return best[1] if best else None


def fetch(pid, version, seen):
    key = pid.lower()
    if key in seen and parse_version(seen[key]) >= parse_version(version):
        return
    seen[key] = version
    dest = os.path.join(PKG_DIR, key, version)
    if not os.path.isdir(dest):
        url = f"{FEED}/{key}/{version.lower()}/{key}.{version.lower()}.nupkg"
        print("get", pid, version)
        data = urllib.request.urlopen(url).read()
        # \\?\ lifts the 260-character path limit on Windows.
        zipfile.ZipFile(io.BytesIO(data)).extractall("\\\\?\\" + dest if os.name == "nt" else dest)
    nuspec = next(f for f in os.listdir(dest) if f.endswith(".nuspec"))
    root = ET.parse(os.path.join(dest, nuspec)).getroot()
    ns = {"n": root.tag.split("}")[0].strip("{")}
    deps = root.find(".//n:dependencies", ns)
    if deps is None:
        return
    groups = deps.findall("n:group", ns)
    if groups:
        group = pick_group(groups)  # None: no .NET Framework dependencies
        items = group.findall("n:dependency", ns) if group is not None else []
    else:
        items = deps.findall("n:dependency", ns)
    for d in items or []:
        fetch(d.get("id"), min_version(d.get("version")), seen)


def main():
    seen = {}
    with open(os.path.join(ROOT, "packages.txt")) as f:
        for line in f:
            line = line.split("#")[0].strip()
            if line:
                pid, ver = line.split()
                fetch(pid, ver, seen)
    with open(os.path.join(PKG_DIR, "resolved.json"), "w") as f:
        json.dump(seen, f, indent=1, sort_keys=True)
    print(len(seen), "packages")


if __name__ == "__main__":
    sys.exit(main())
