"""Check public release metadata without reusing the single-use publish token."""
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from pack import PLUGINS, REPO, check_update, require, version


def confirm(plugin, candidate, sha, commit, run_id, timeout=1800):
    version(candidate)
    name = "@arcforgelabs/" + PLUGINS[plugin][0]
    url = "https://clawhub.ai/api/v1/packages/" + urllib.parse.quote(name, safe="")
    url += "/versions/" + candidate
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=25) as response:
                require(response.geturl() == url, "Unexpected registry redirect")
                release = json.load(response)["version"]
        except urllib.error.HTTPError as error:
            if error.code not in (404, 429, 500, 502, 503, 504):
                raise
        except (urllib.error.URLError, TimeoutError):
            pass
        else:
            actor = release.get("publication") or {}
            require(actor.get("kind") == "github-actions" and actor.get("repository") == REPO
                    and actor.get("workflow") == "clawhub.yml" and actor.get("runId") == run_id,
                    "Unexpected publishing workflow or run")
            proof = release["verification"]
            require(release["version"] == candidate and release["artifact"]["sha256"] == sha,
                    "Public archive differs from the approved release")
            require(proof["sourceCommit"] == commit and proof["sourceRepo"] == REPO
                    and proof["sourcePath"] == "extensions/" + plugin, "Unexpected source")
            print(f"Confirmed {name}@{candidate} SHA-256 {sha} from {commit}")
            return
        time.sleep(20)
    raise TimeoutError("Release unconfirmed. Check ClawHub before submitting again.")


if __name__ == "__main__":
    if sys.argv[1] == "--preflight":
        plugin, candidate = sys.argv[2:]
        suffix, runtime = PLUGINS[plugin]
        check_update("@arcforgelabs/" + suffix, runtime, candidate)
    else:
        confirm(*sys.argv[1:])
