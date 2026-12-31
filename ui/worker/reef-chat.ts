import { installation } from './installation'

export const invitation = new RegExp(
  String.raw`^(.{1,80}) asks to check channel connections on ${installation.diagnosticsBox} for 15 minutes to find missed replies\. No messages or SSH access\. Chat #([1-9][0-9]{0,14})$`
)
