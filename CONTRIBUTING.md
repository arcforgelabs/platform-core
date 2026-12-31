# Contributing to Platform Core

Make shared changes here first. For example, if an agent needs a new
HubSpot tool, change the [plugin](extensions/hubspot/) and its tests in Core.
Projects that use the plugin can then choose when to take the update.

## Where to start

- [Search issues](https://github.com/arcforgelabs/platform-core/issues) and
  [open pull requests](https://github.com/arcforgelabs/platform-core/pulls)
  first. Add details to an existing report if you see the same problem.
- For a bug, tell us what you tried, what you expected and what happened.
  Include the version and the smallest steps that show the problem.
- For a large change, open an issue first. Explain who needs it and why.
  For a small fix, you can open a pull request directly.
- If the problem also occurs in a clean copy of OpenClaw, follow
  [OpenClaw’s guide](https://github.com/openclaw/openclaw/blob/main/CONTRIBUTING.md).
- If a problem could put people or data at risk,
  [report it privately](https://github.com/arcforgelabs/platform-core/security/advisories/new).
  Keep details out of public issues and pull requests.

## Before you share anything

This repository is public. Use made-up people, accounts and settings.
Keep customer records, passwords, access keys and private logs out of files,
screenshots, commits and test results. Check your changes before you push.

## Make and test a change

1. Start a branch from the latest `main`.
2. Change the source and its tests together. Include a small example others can run.
3. Follow the guide for the [console](ui/), [plugins](extensions/) or
   [Linux desktop](components/openclaw-linux-desktop/). For a visual change,
   [try the console locally](ui/README.md#try-the-console-locally).
4. Open a pull request. Explain what changed and which tests you ran.
   List any files other projects must add, rename or remove.
5. Check the results on the pull request. Fix any failed checks before merging.

To run a check by hand, open [Actions](https://github.com/arcforgelabs/platform-core/actions).
Choose a test such as **Console**, select **Run workflow** and choose your branch.
Use the [release guide](extensions/README.md#update-an-existing-clawhub-plugin)
for publishing a plugin.

## Before you open a pull request

Keep each change small enough to review on its own. Use a title that says
what people can do after the change, such as `fix: keep the draft when sending fails`.
Link the issue if there is one. Use the [pull request form](.github/pull_request_template.md).

For a fix, show the problem before the change and check it again after.
For a screen change, include a screenshot or short clip with sample data.
Explain any step you could not test.

AI tools are welcome. Say how you used them. Read the whole change, check
that you understand it and run the tests yourself. Reply to review comments.
Explain what you changed or why you kept the original approach.

## Keep related files together

- When you update a package, change its version in the package file and update the lockfile.
  The lockfile records the exact versions the build uses.
- Use the console tools to rebuild generated routes and theme files.
- Keep the original notices on third-party files. Check their file hashes
  against the ones the publisher provides.

## After the merge

A commit is a saved version of the code. Projects that use Core can pin
the commit by saving its full Git ID. That keeps builds on the same version
until the project changes the pin.

Review the changes between the old and new versions. Test the new version
with the project's own settings before release. Merging here does not
change a running service or update an installed plugin.
