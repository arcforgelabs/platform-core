#!/usr/bin/env python3
"""Gateway package contract: exact reviewed connector, without tunnel activation.

Cheap configuration guard; cloudflared-package-test.sh separately exercises
actual package behavior in the hosted role-test throwaway Ubuntu container.
"""
from pathlib import Path
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[4]
ROLE = ROOT / "ansible/roles/gateway-runner"


def tasks(path):
    for task in yaml.safe_load(path.read_text()):
        yield task
        for module in ("ansible.builtin.import_tasks", "ansible.builtin.include_tasks"):
            include = task.get(module)
            if isinstance(include, str) and "{{" not in include:
                yield from tasks(path.parent / include)


class ConnectorPackageContract(unittest.TestCase):
    def test_gateway_installs_only_the_verified_pinned_connector_package(self):
        configured = list(tasks(ROLE / "tasks/main.yml"))
        installs = [t["ansible.builtin.apt"] for t in configured
                    if "ansible.builtin.apt" in t and "deb" in t["ansible.builtin.apt"]]
        self.assertTrue(installs, "gateway role never installs /usr/bin/cloudflared")
        package = yaml.safe_load((ROOT / "versions.yaml").read_text())["packages"]["cloudflared"]
        self.assertEqual(package["version"], "2026.8.2")
        self.assertRegex(package["sha256"], r"^[a-f0-9]{64}$")
        self.assertIn("2026.8.2_amd64.deb", package["url"])
        downloads = [t["ansible.builtin.get_url"] for t in configured
                     if "ansible.builtin.get_url" in t
                     and "platform_versions.packages.cloudflared" in str(t)]
        self.assertEqual(len(downloads), 1)
        self.assertIn("platform_versions.packages.cloudflared.sha256", downloads[0]["checksum"])
        install = next(t for t in installs if t["deb"] == downloads[0]["dest"])
        self.assertEqual(install["policy_rc_d"], 101)
        self.assertNotIn("allow_unauthenticated", install)
        self.assertNotIn("allow_downgrade", install)
        connector = yaml.safe_load((ROLE / "tasks/cloudflared.yml").read_text())
        modules = {key for task in connector for key in task if key.startswith("ansible.")}
        self.assertLessEqual(modules, {"ansible.builtin.get_url", "ansible.builtin.apt",
                                      "ansible.builtin.dpkg_selections"})


if __name__ == "__main__":
    unittest.main()
