# OpenClaw plugins

Plugins let your agent work with tools such as HubSpot, Deputy and Bitwarden. The [plugin tests](../.github/workflows/extensions.yml) use sample data. The Bitwarden test checks what happens when you allow or deny a sign-in.

To test one plugin, open its folder and run these commands with Node 24.

~~~sh
npm ci --no-audit --no-fund
npm test
npm run build --if-present
~~~
