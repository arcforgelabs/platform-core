"""Use synthetic listings to test update selection without requesting an upload."""
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch
import pack
import confirm
import urllib.error


class Updates(unittest.TestCase):
    def test_trusted_release_keeps_registered_owner(self):
        # ClawHub rejects any owner override with a trusted publisher token,
        # even when it names the existing owner. Dry runs do not enforce it.
        workflow = (pack.ROOT / ".github/workflows/clawhub.yml").read_text()
        for source in (workflow, Path(pack.__file__).read_text()):
            self.assertNotIn("--owner", source)
            self.assertNotIn("--manual-override-reason", source)

    def test_confirm_public_release(self):
        workflow = (pack.ROOT / ".github/workflows/clawhub.yml").read_text()
        self.assertNotIn("--wait", workflow)
        self.assertIn("extensions/release/confirm.py", workflow)
        url = "https://clawhub.ai/api/v1/packages/%40arcforgelabs%2Fmodel-notes/versions/1.2.3"
        proof = dict(sourceRepo=pack.REPO, sourceCommit="commit", sourcePath="extensions/model-instructions")
        release = dict(version="1.2.3", artifact=dict(sha256="hash"), verification=proof)
        for sha, commit in (("hash", "commit"), ("other", "commit"), ("hash", "other")):
            response = io.StringIO(json.dumps(dict(version=release)))
            response.geturl = lambda: url
            pending = urllib.error.HTTPError(url, 404, "pending", {}, None)
            with patch("urllib.request.urlopen", side_effect=[pending, response]), patch("time.sleep"):
                args = ("model-instructions", "1.2.3", sha, commit)
                if "other" in args:
                    with self.assertRaises(ValueError):
                        confirm.confirm(*args)
                else:
                    confirm.confirm(*args)

    def test_active_release_choices(self):
        active = {"fergus", "hubspot", "local-browser", "maintenance", "model-instructions", "xero"}
        self.assertEqual(set(pack.PLUGINS), active)
        workflow = (pack.ROOT / ".github/workflows/clawhub.yml").read_text()
        choices, = [line.strip() for line in workflow.splitlines() if line.strip().startswith("options:")]
        self.assertEqual(set(choices.removeprefix("options: [").removesuffix("]").split(", ")), active)

    def test_preserve_listing_and_require_new_version(self):
        name = "@arcforgelabs/openclaw-robo-local-browser"
        runtime = "arcforgelabs-robo-local-browser"
        listing = dict(name=name, runtimeId=runtime, family="code-plugin",
                       latestVersion="0.3.9", tags={"latest": "0.3.9"})

        def check(candidate="0.3.10", owner="arcforgelabs", **changes):
            data = {"owner": {"handle": owner}, "package": {**listing, **changes}}
            response = io.StringIO(json.dumps(data))
            response.geturl = lambda: "https://clawhub.ai/api/v1/packages/%40arcforgelabs%2Fopenclaw-robo-local-browser"
            with patch("urllib.request.urlopen", return_value=response):
                pack.check_update(name, runtime, candidate)

        check()
        for wrong in (dict(candidate="0.3.9"), dict(candidate="0.3.8"), dict(owner="other"),
                      dict(runtimeId="other"), dict(name="other"), dict(isDeprecated=True)):
            with self.subTest(wrong), self.assertRaises(ValueError):
                check(**wrong)


if __name__ == "__main__":
    unittest.main()
