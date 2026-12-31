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
        submit, confirm_step = workflow.split("      - name: Confirm the public ClawHub archive")
        self.assertIn("if: github.run_attempt == '1'", submit.split("      - name: Submit")[-1])
        self.assertLess(submit.index("--preflight"), submit.index("clawhub package publish"))
        self.assertIn("confirm.py", confirm_step)
        self.assertIn("extensions/release/confirm.py", workflow)
        url = "https://clawhub.ai/api/v1/packages/%40arcforgelabs%2Fmodel-notes/versions/1.2.3"
        proof = dict(sourceRepo=pack.REPO, sourceCommit="commit", sourcePath="extensions/model-instructions")
        release = dict(version="1.2.3", artifact=dict(sha256="hash"), verification=proof)
        actor = dict(kind="github-actions", repository=pack.REPO, workflow="clawhub.yml", runId="123")
        for sha, commit, run in (("hash", "commit", "123"), ("other", "commit", "123"),
                                 ("hash", "other", "123"), ("hash", "commit", "other"),
                                 ("hash", "commit", None)):
            release["publication"] = actor if run else None
            response = io.StringIO(json.dumps(dict(version=release)))
            response.geturl = lambda: url
            pending = urllib.error.HTTPError(url, 404, "pending", {}, None)
            with patch("urllib.request.urlopen", side_effect=[pending, response]), patch("time.sleep"):
                args = ("model-instructions", "1.2.3", sha, commit, run)
                if "other" in args or not run:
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

        def check(candidate="0.3.10", owner="arcforgelabs", state="absent", **changes):
            data = {"owner": {"handle": owner}, "package": {**listing, **changes}}
            response = io.StringIO(json.dumps(data))
            response.geturl = lambda: "https://clawhub.ai/api/v1/packages/%40arcforgelabs%2Fopenclaw-robo-local-browser"
            status = io.StringIO(json.dumps(dict(name=name, version=candidate, state=state)))
            status.geturl = lambda: response.geturl() + "/versions/" + candidate + "/publication"
            with patch("urllib.request.urlopen", side_effect=[response, status]):
                pack.check_update(name, runtime, candidate)

        check()
        for wrong in (dict(candidate="0.3.9"), dict(candidate="0.3.8"), dict(owner="other"),
                      dict(runtimeId="other"), dict(name="other"), dict(isDeprecated=True),
                      dict(state="pending"), dict(state="failed"), dict(state="published")):
            with self.subTest(wrong), self.assertRaises(ValueError):
                check(**wrong)


if __name__ == "__main__":
    unittest.main()
