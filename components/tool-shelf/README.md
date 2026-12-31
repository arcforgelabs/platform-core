# Tool shelf

The role installs tools in a content-addressed directory and switches a single link once every file is in place. Existing jobs can keep using the old directory. The tests exercise the actual Ansible tasks against local temporary directories with synthetic tools.

The three CI partitions run eleven cases covering file ownership and modes, links, idempotency, check mode, opt-in behavior, binary data, and changes to files or their metadata. The fixture preserves the number of tools and the mix of permissions. Checks of the live tool inventory and its callers remain separate.

To run all cases in a disposable Ubuntu environment, install the Python packages listed in the workflow, then run these commands from this folder.

~~~bash
/usr/bin/python3 scripts/install-ansible /tmp/shelf-venv
sudo env PATH="/tmp/shelf-venv/bin:/usr/sbin:/usr/bin:/sbin:/bin" PLATFORM_TEST_NO_SKIP=1 \
  /usr/bin/python3 -I ansible/roles/gateway-runner/tests/test-tool-shelf.py -v
~~~
