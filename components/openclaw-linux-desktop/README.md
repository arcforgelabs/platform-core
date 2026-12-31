# Linux desktop build

The [Linux desktop workflow](../../.github/workflows/openclaw-linux-desktop.yml) builds the Arc Forge OpenClaw Debian package on a fresh Ubuntu runner. It verifies the [upstream source](https://github.com/openclaw/openclaw) against the commit in `release.json` before applying the patches.

The build installs the package in the runner and exercises the inline browser and gateway switch with local fixtures. It also checks the package checksum and source receipt. The runner discards the package and diagnostic files when the job ends.

Run **OpenClaw Linux Desktop** manually from Actions or change the component on the main branch. This build has no signing or release step.
