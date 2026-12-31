export const SUPPORT_SESSION_PAGE = "support-session";
export const SUPPORT_SESSION_METHOD = "arcforge.supportSession.read";
export type SupportTranscript = {
  messages: { author: string; text: string }[] | null;
};
