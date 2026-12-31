import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { connectorRuntime, type RuntimeSession } from "./connector-runtime.js";
import { guardedProfiles, type Dispatch } from "./guarded-profiles.js";

type Handler = Parameters<OpenClawPluginApi["registerGatewayMethod"]>[1];
type Client = NonNullable<Parameters<Handler>[0]["client"]>;
export type HostAdmission = {
  verifiedRequests: boolean;
  verifiedAtomicRoot?: boolean;
  // Resolve from the live authenticated connection only. Never trust params.
  resolve(client: Client): Promise<
    | (Omit<RuntimeSession, "atomic"> & {
        currentEnrollment?(): { revision: string; expiresAt: number } | null;
        dispatch?(id: string): Dispatch | null;
      })
    | null
  >;
};
export function registerInventory(api: OpenClawPluginApi, host: HostAdmission) {
  if (host.verifiedRequests !== true) return;
  const writes = host.verifiedAtomicRoot === true;
  function handler(action?: "agent.name" | "agent.picture"): Handler {
    const execute = !!action;
    return async ({ client, params, respond, assertHandlerCurrent }) => {
      async function invoke() {
        if (!client || !assertHandlerCurrent || host.verifiedRequests !== true) return null;
        assertHandlerCurrent();
        const enrollmentRevision = params.enrollmentRevision;
        if (
          execute &&
          (typeof enrollmentRevision !== "string" || !enrollmentRevision || enrollmentRevision.length > 256)
        )
          return null;
        const access = await host.resolve(client);
        if (!access) return null;
        const session: RuntimeSession = {
          binding: access.binding,
          signal: access.signal,
          signingKey: access.signingKey,
          current() {
            assertHandlerCurrent();
            if (execute) {
              const enrollment = access!.currentEnrollment?.();
              if (
                !enrollment ||
                enrollment.revision !== enrollmentRevision ||
                !Number.isSafeInteger(enrollment.expiresAt) ||
                enrollment.expiresAt <= Date.now()
              )
                return null;
            }
            return host.verifiedRequests === true && (!execute || host.verifiedAtomicRoot === true)
              ? access!.current()
              : null;
          },
        };
        if (writes && host.verifiedAtomicRoot === true && access.dispatch) {
          session.atomic = guardedProfiles(api.runtime.config, session, (id) => {
            const approved = access.dispatch!(id);
            return approved?.enrollmentRevision === enrollmentRevision ? approved : null;
          });
        }
        const runtime = connectorRuntime(api.runtime, session);
        if (!execute) return runtime.read(params as Parameters<typeof runtime.read>[0]);
        // The RPC selects an independently approved dispatch, never its content.
        if (
          !session.atomic ||
          !access.dispatch ||
          typeof params.operationId !== "string" ||
          !params.operationId ||
          params.operationId.length > 256 ||
          Object.keys(params).length !== 2
        )
          return null;
        const op = access.dispatch(params.operationId);
        if (
          !op ||
          op.enrollmentRevision !== enrollmentRevision ||
          op.approved.action !== action ||
          op.approved.operationId !== params.operationId
        )
          return null;
        op.assertCurrent();
        return runtime.execute(op.approved);
      }
      // A missing receipt is uncertain, never an instruction to retry.
      const result = await invoke().catch(() => null);
      respond(true, result);
    };
  }
  api.registerGatewayMethod("arcforge.inventory.read", handler(), {
    scope: "operator.read",
    profileAccess: "required",
  });
  if (writes)
    api.registerGatewayMethod("arcforge.inventory.rename", handler("agent.name"), {
      scope: "operator.write",
      profileAccess: "required",
    });
  if (writes)
    api.registerGatewayMethod("arcforge.inventory.picture", handler("agent.picture"), {
      scope: "operator.write",
      profileAccess: "required",
    });
}
