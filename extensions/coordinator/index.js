import {
  isAgentLifecycleYieldedWaiting,
  resolveAgentRunLifecycleTerminalFacts,
} from "openclaw/plugin-sdk/agent-lifecycle";
import { registerCoordinator } from "./coordinator.js";

export default {
  id: "arcforgelabs-coordinator",
  register(api) {
    if (api.registrationMode !== "full") return;
    registerCoordinator(api, {
      isYieldedWaiting: isAgentLifecycleYieldedWaiting,
      classify: resolveAgentRunLifecycleTerminalFacts,
    });
  },
};
