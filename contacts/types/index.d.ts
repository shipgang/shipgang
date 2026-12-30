// The contract between shipgang-contacts and a connector: a project's plugin that knows people, signs them in and
// carries their messages. A connector answers list, send and status by hooking them, at a hook always { value } or
// { deny }, and passes on what is not its own. It calls deliver for each message waiting for this machine.

/** "question" may be answered once; "reply" and "notice" are only shown, so two sessions never answer each other. */
export type ContactKind = "question" | "reply" | "notice";

/** `replyTo` is the id of the question a reply answers; the connector sends the reply to whoever asked it. */
export type ContactBody =
  | { kind: "question" | "notice"; replyTo?: undefined; text: string }
  | { kind: "reply"; replyTo: string; text: string };

export type ContactPerson = {
  /** An address the connector defines, with its name in front: "team:lead". */
  id: string;
  name: string;
  note?: string;
};

/** `id` is made by the sender and stable: a retry sends the same id and gets the first result. */
export type ContactOut = ContactBody & { id: string; to: string; thread: string };

export type ContactSent = { status: "sent" | "denied" | "signin" | "offline" | "unknown"; say?: string };

/**
 * A thread the receiver has never seen is a first message, not one for another machine. `session`: the sender named
 * one terminal, so only the session with this id may show it; while it is not open here, deliver says "elsewhere".
 */
export type ContactIn = ContactBody & { id: string; from: string; name: string; thread: string; session?: string };

/**
 * "delivered": shown in a terminal of this machine, now or before; acknowledge it.
 * "waiting": not shown here now, but a terminal of this machine should take it; keep the reservation and offer it
 * again at each look.
 * "elsewhere": no terminal here shows it or holds it; it may go to another machine at once.
 * deliver throws only on a fault, or when it cannot tell whether the message was shown; the connector then offers it
 * again after its reservation runs out.
 */
export type ContactDelivered = { status: "delivered" | "waiting" | "elsewhere" };

/** Asked by any session, not only the one that sent the message. */
export type ContactState = { state: "queued" | "shown" | "answered" | "ended" | "unknown"; say?: string };

export type Contacts = {
  list: (query: {}) => Promise<ContactPerson[]>;
  send: (message: ContactOut) => Promise<ContactSent>;
  deliver: (message: ContactIn) => Promise<ContactDelivered>;
  status: (query: { id: string }) => Promise<ContactState>;
};

declare module "claude-code" {
  interface EngineInterface {
    contacts: Contacts;
  }
  interface McpToolInputs {
    "mcp__shipgang-contacts__search_project": { query: string };
    "mcp__shipgang-contacts__shared_notes": { save?: string; corrects?: string; find?: string };
    "mcp__shipgang-contacts__message_contact": {
      to?: string; text?: string; thread?: string; replyTo?: string; status?: string;
    };
  }
  interface PluginState {
    "shipgang-contacts": {
      /** True while this session's turn shows a contacts message and only reads. */
      reading: boolean;
    };
  }
}
