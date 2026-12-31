export type PanelProtocol = "intent-v1";
export type ConfigChoice = {
  id: string; name: string; current: string; writable: boolean;
  options: { value: string; name: string }[];
};
export type LaunchAccess = { permission?: string; sandbox?: string };
export type Manager = {
  protocol: "manager-v1"; server: string;
  accessIssue?: true;
  configIssue?: string;
  // locked: set by the pane when this build cannot confirm the server's wording of the current access.
  catalog: (LaunchAccess & { agent: string; sandboxes: string[]; policy: string; locked?: true })[];
  history: { agent: string; alias?: string; instance: string; transcript: string; transcriptIncomplete?: string; by: string }[];
};
export type ManagerUI = {
  page: "list" | "new"; tab: "chat" | "activity" | "settings" | "files";
  agent: string; alias: string; cwd: string; sandbox: string; rename: string;
  permission?: string; defaults?: boolean; formId?: string; reviewAt?: number;
  advanced?: boolean; cliOpen?: boolean; installed?: string[]; acknowledged?: boolean; fullTask?: boolean;
  confirm: string; option: string; busy: string; notice: string; large: boolean;
  selected?: string; prompt?: string; route?: "direct" | "via";
  picker?: string; filter?: string; offset?: number;
};
export type Target = { session: string; revision: string };
export type Management =
  | (LaunchAccess & { op: "create"; agent: string; alias: string; cwd: string; server: string; specialist?: true; report?: string })
  | { op: "defaults"; server: string; agent: string; permission: string; sandbox?: string }
  | (Target & ({ op: "stop" | "close" | "reserve" } | { op: "revoke"; handle?: string }
    | { op: "rename"; alias: string } | { op: "configure"; id: string; value: string }));
export type Telemetry = {
  model?: string; effort?: string; mode?: string;
  created?: number; started?: number; ended?: number;
};
export type AgentRow = {
  requestKind?: "permission" | "question";
  specialist?: true; report?: string; reportFailed?: true;
  telemetry?: Telemetry;
  alias?: string;
  settings?: ConfigChoice[];
  configNotice?: string; accessWarning?: string; turnError?: string;
  owner?: "claude" | "user";
  uncollected?: boolean;
  chat?: { origin: string; prompt: string; response: string }[];
  files?: string[];
  handoff?: boolean; delegatedFrom?: string;
  id: string; agent: string;
  cwd: string;
  sandbox: string;
  transcript: string;
  /** Why the file is missing output. The path above stays plain: the pane copies it. */
  transcriptIncomplete?: string;
  status: "running" | "needs_input" | "lost" | "failed" | "done" | "closed";
  label?: string;
  seconds?: number;
  stop?: string;
  instance?: string; revision?: string;
  origin?: "claude" | "user" | "team";
  response?: string;
  commands?: string[];
  pending?: {
    id: string;
    kind: "permission" | "question";
    singleQuestion?: true;
    text: string;
    choices?: ("allow" | "reject")[];
    questions?: { question: string; multiSelect?: true; options?: { label: string; description?: string }[] }[];
  };
  canSend?: boolean;
  current: string;
  recent: string[];
};

export type Peer = { name: string; ref: string; status: string };
export type RunningPeer = { route?: "orca" | "queue" | "muse"; pin?: string; mapped?: boolean; blocked?: boolean; noSender?: boolean; cli: string; id: string; name: string };
export type PeerList = { items: Peer[]; notice?: string; loading?: boolean; running?: RunningPeer[]; scanIssue?: string; rulesOff?: string[] };
export type LiveTarget = { kind: "listener"; name: string; id: string; cli?: string };
export type LiveChat = {
  items: LiveTarget[]; filter: string; offset: number; invited?: string; notice?: string; scan?: string; chosen?: LiveTarget;
  job?: { to: LiveTarget; token: string; startedAt: number; state: "waiting" | "answered" | "unknown" | "offline"; text?: string };
};
export type Navigation = { fromSettings?: boolean; fromSessions?: boolean; setupCli?: string; settings?: string; inspect?: string; live?: boolean; appsAlias?: string; apps?: string; board?: boolean; page: "agents" | "machines" | "peers" | "team" | "settings"; peer: string; filter: string };
export type StopReceipt = { at?: number; state: "stopping" | "unsent" | "refused" | "unknown" | "requested" | "reset" | "retry"; token: string };
export type Delivery = { handoffFrom?: string; draftHash?: string; target: string; state: "sending" | "queued" | "error" | "unknown"; message: string };
export type Share = { sessionId: string; socketPath: string; address?: string };
export type VendorId = "grok" | "agy" | "codex" | "muse" | "pi" | "opencode";
export type CliCheck = { agent: VendorId; status: "found" | "missing" | "npx-only" | "no-npx" | "node-version" | "custom" | "attached" | "unknown" };
export type TeamRole = "Builder" | "Reviewer" | "Researcher" | "Analyst";
export type Specialist = "claude" | "grok" | "codex";
export type PlanSlot = {
  id: string; role: TeamRole; name: string; agent?: Specialist; skipped?: boolean;
  brief: string; model: MemberOffer["model"]; report?: boolean; finalBrief?: string; goalConflict?: boolean;
};
export type TeamSuggestion = { slots: PlanSlot[]; graph: GraphDocument };
export type MemberOffer = {
  slot: string; name: string; alias: string; report?: boolean; tree?: string; goalConflict?: boolean;
  workspace?: string; base?: string; parentModel?: string; role: TeamRole; agent: Specialist; brief: string; cwd: string; id: string; mode?: string; server?: string;
  model: "inherit" | "opus" | "sonnet" | "haiku"; approved?: boolean; preview?: { layout: string; page: number; pages: number; at: number };
};
export type Planner = {
  open: boolean; goal: string; checks?: CliCheck[]; revision?: string; editor?: string;
  slots?: PlanSlot[]; selected?: string; customName?: string; profile?: TeamRole;
  pop?: "add" | "rename" | "vendor" | "model" | "output" | "goal" | "reset" | "guide" | "flow";
  template?: string; templates?: boolean;
  request?: { id: string; expires: number }; proposal?: TeamSuggestion;
  suggested?: GraphDocument;
  server?: string; busy?: string; offer?: MemberOffer; notice?: string;
  attempts?: Record<string, { agent: Specialist; result: string; started?: true; instance?: string; builder?: string; launch?: string; report?: string; nativeKey?: string }>;
  uncertain?: { id: string; slot?: string; alias?: string; role?: TeamRole; agent?: Specialist; at?: number; before?: string[]; instance?: string };
  checkingResult?: boolean; evidence?: string;
  inventory?: boolean; draftInfo?: boolean; checkingClis?: boolean;
};
export type GraphFact = { id: string; role: string; state: string };
export type GraphLink = { from: string; to: string; kind: string; state: string };
export type GraphDocument = { version: 1; nodes: GraphFact[]; links: GraphLink[] };
export type MapNode = { task?: number; key: string; worktree?: string; name: string; state: string; detail: string; reported?: boolean };
export type SessionMap = {
  native?: MapNode[]; more?: number; background?: boolean; workers?: MapNode[]; board?: string; workerIssue?: string;
};
export type ReadIssue = "unsupported" | "invalid" | "timeout" | "waiting" | "unavailable";
export type Diagnostics = { page: number; token: string; server?: string; checks?: CliCheck[]; status?: "checking" | "failed"; node?: string };
export type View = { roster?: SessionMap; issue?: ReadIssue; graph?: SessionMap; manager?: Manager; rows: AgentRow[]; notice?: string; starting?: true; shown: boolean };

export type TeamActor = "user" | "claude";
export type TeamState = "waiting" | "ready" | "blocked" | "in_review" | "done" | "needs_changes" | "running" | "failed" | "cancelled" | "unknown";
export type TeamPlan = {
  title: string; brief?: string; criteria?: string; priority?: number; owner?: string; depends?: number[];
};
export type TeamTask = {
  id: number; title: string; brief: string; criteria: string; priority: number; owner: string; depends: number[];
  state: TeamState; reason: string; revision: number; generation: number; attempt: number;
  assignee?: string; evidence: string; submittedBy?: TeamActor | "team"; acceptedBy?: "user"; missing: number[];
};
export type TeamGraphAction =
  | { op: "assign"; id: number; instance: string | null }
  | { op: "plan"; tasks: TeamPlan[] }
  | { op: "edit"; id: number; patch: Partial<TeamPlan> }
  | { op: "block" | "reject" | "reopen"; id: number; reason: string }
  | { op: "retry" | "unblock" | "accept"; id: number }
  | { op: "submit"; id: number; evidence: string };
export type TeamTopic = "claim.conflict" | "claim.acquired" | "claim.released" | "claim.revoked" | "task.ready" | "task.blocked" | "task.done" | "task.rejected" | "task.reopened" | "task.invalidated";
export type TeamRules = { topics: TeamTopic[]; version: number; cursor: number };
export type ClaimAction =
  | { op: "claim"; id: number; paths: string[] }
  | { op: "renew_claim" | "release_claim"; claim: number; version: number }
  | { op: "revoke_claim"; claim: number; version: number; reason: string };
export type TeamClaim = {
  claim: number; id: number; attempt: number; owner: TeamActor | "team"; instance?: string;
  paths: string[]; version: number; expires: number; stale: boolean;
};
export type RunMessage = { op: "run_message"; id: number; promptId: string; body: string; replyTo?: number };
export type WorkerOp =
  | { op: "read" } | { op: "inbox"; after?: number }
  | { op: "ack"; seq: number }
  | { op: "send"; to: TeamActor; body: string; replyTo?: number }
  | { op: "submit"; evidence: string } | { op: "block"; reason: string }
  | { op: "claim"; paths: string[] }
  | { op: "renew_claim" | "release_claim"; claim: number; version: number };
export type WorkerCall = { action: WorkerOp; requestId: string };
export type TeamAction = TeamGraphAction | ClaimAction | RunMessage
  | { op: "subscribe"; topic: TeamTopic; enabled: boolean; version: number }
  | { op: "checkpoint"; after: number; seq: number }
  | { op: "watch"; id: number }
  | { op: "unwatch"; id: number }
  | { op: "message"; body: string; replyTo?: number }
  | { op: "ack"; seq: number };
export type TeamBatchItem = TeamLaunch & {
  id: number; title: string; instance: string; promptId: string; prompt: string; depends: number[];
  model?: string; mode?: string; effort?: string; tools: boolean; profile: string;
};
export type TeamBatchOffer = TeamRef & {
  batch: string; graph: string; cwd: string; deadline: number; slots: 1; limit: number; items: TeamBatchItem[];
};
export type TeamBatch = {
  batch: string; ids: number[]; deadline: number; spent: number; status: "running" | "paused" | "stopped" | "finished";
  reason?: string; version: number;
};
export type TeamBatchAction = TeamRef & { batch: string } & (
  | { op: "grant_batch"; digest: string }
  | { op: "pause_batch" | "resume_batch" | "stop_batch"; version: number }
);
export type TeamRun = {
  batch?: { id: string; digest: string; ordinal: number; limit: number };
  mcp?: true; pid?: number;
  instance: string; agent: string; model?: string; sandbox?: string; policy: string;
  id: number; epoch: number; generation: number; attempt: number; promptId: string; deadline: number; transcript: string;
};
export type TeamResult = { text: string; truncated: boolean; stop: string; error?: string; usage?: Record<string, number> };
export type TeamDispatch = TeamRef & { id: number; instance: string } & (
  | { op: "dispatch"; promptHash: string; offer: string; generation: number; taskRevision: number }
  | { op: "stop_run"; promptId: string }
  | { op: "reply_run"; promptId: string; requestId: string; answer: string }
  | { op: "resolve_run"; promptId: string; reason: string; evidence?: string; stopped: true }
);
export type TeamWorker = {
  mcp?: "pending" | "available" | "unsupported";
  task?: number; promptId?: string; deadline?: number; offer?: string; policy?: string; pending?: AgentRow["pending"];
  instance: string; agent: string; sandbox?: string; model?: string;
  state: "running" | "needs_input" | "quarantined" | "starting" | "idle" | "unavailable" | "offline" | "closing" | "failed";
  reason?: string;
};
export type TeamLaunch = { agent: string; sandbox?: string; policy: string };
export type WorkerChoice = LaunchAccess & { agent: string; launch: string; mcp?: true };
export type TeamPool = { rows: TeamWorker[]; launch?: string; catalog?: (TeamLaunch & LaunchAccess & { teamTools?: false; sandboxes?: string[]; locked?: true })[] };
export type TeamWorkerControl = TeamRef & (
  | (WorkerChoice & { op: "start_worker" })
  | { op: "close_worker"; instance: string }
);
export type TeamTab = "claims" | "board" | "inbox" | "feed" | "rules" | "workers";
export type TeamQuery = { kind?: string; instance?: string; queue?: number[]; tab: TeamTab; offset?: number; id?: number; state?: TeamState };
export type TeamRef = { board: string; epoch: number; revision: number };
export type TeamMutation = TeamRef & { requestId: string; action: TeamAction };
export type TeamBinding = { board: string; selection: string };
export type TeamReceipt = TeamRef & { op: "reconcile"; requestId: string; action: Extract<TeamAction, { op: "message" | "plan" | "run_message" }> };
export type TeamLookup = Pick<TeamReceipt, "board" | "epoch" | "requestId"> & { kind: "plan" | "message" | "run_message" };
export type TeamControl = { op: "reattach"; board: string; cwd: string; approval?: string } | TeamBatchAction | TeamDispatch | TeamWorkerControl | TeamReceipt | (TeamBinding & { op: "detach" }) | { op: "create" | "start"; board: string; cwd: string } | (TeamRef & { op: "confirm" | "leave" }) | ({ op: "apply" } & TeamMutation);
export type TeamEvent = {
  promptId?: string; instance?: string; undelivered?: boolean; delivered?: boolean;
  seq: number; at: number; actor: TeamActor | "team"; kind: string; id?: number; generation?: number; attempt?: number;
  revision: number; body?: string; replyTo?: number; read?: boolean; superseded?: boolean;
};
export type TeamSummary = TeamRef & { reviews?: number; batches?: true; batch?: TeamBatch; attention?: number; presence?: number; workerCount?: number; remaining?: number; mode: "owner" | "reader" | "pending"; cwd: string; unread: number; latest: number };
export type TeamSnapshot = {
  preview?: TeamBatchOffer; batchIssue?: string;
  claims?: TeamClaim[]; proposal?: { reason?: string; evidence?: string };
  run?: TeamRun & { result?: TeamResult };
  pool?: TeamPool;
  readyNotice?: "read" | "unread" | "missing";
  current?: TeamSummary; rules?: TeamRules; tasks: TeamTask[]; events: TeamEvent[]; watches: number[]; more: boolean; next: number;
  dependents: number[]; impact: number[];
};

// The contract between ShipGang and a connector: a project's plugin that knows people, signs them in and
// carries their messages. A connector answers list, send and status by hooking them, at a hook always { value } or
// { deny }, and passes on what is not its own. It calls deliver for each message waiting for this machine.

/** "question" may be answered once; "reply" and "notice" are only shown, so two sessions never answer each other. */
export type ContactKind = "question" | "reply" | "notice";

/** `replyTo` is the id of the question a reply answers; the connector sends the reply to whoever asked it. */
export type ContactBody = { kind: "question" | "notice"; replyTo?: undefined; text: string } | { kind: "reply"; replyTo: string; text: string };

/** `id`: an address the connector defines, with its name in front: "team:lead". */
export type ContactPerson = { id: string; name: string; note?: string };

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
  interface EngineInterface { contacts: Contacts }
  interface McpToolInputs {
    "mcp__plugin_shipgang_shipgang__agent_send": {
      session: string; text: string; wait_ms?: number; label?: string;
    };
    "mcp__plugin_shipgang_shipgang__agent_panel": {
      session: string; revision: string; request?: string; message: string; intent: string;
    };
    "mcp__plugin_shipgang_shipgang__agent_manage": { payload: string; intent: string };
    "mcp__plugin_shipgang_shipgang__team_control": { payload: string; intent: string };
    "mcp__shipgang__submit_answer": { ticket: string; answer: string };
    "mcp__shipgang__search_project": { query: string };
    "mcp__shipgang__team_proposal": { ticket: string; members: unknown; links: unknown };
    "mcp__shipgang__search_for_contact": { query: string };
    "mcp__shipgang__shared_notes": { save?: string; corrects?: string; find?: string };
    "mcp__shipgang__message_contact": { to?: string; text?: string; thread?: string; replyTo?: string; status?: string };
  }
  interface PluginState {
    "shipgang": {
      /** True while this session's turn shows a contact's message and only reads. The app-message lock may hold the same turn. */
      reading: boolean;
      view: Shaped<View>;
      manager: Shaped<ManagerUI>;
      diagnostics: Shaped<Diagnostics | null>;
      team: Shaped<TeamPaneState>;
      receipts: Shaped<Record<string, Delivery>>;
      expanded: string;
      reviewing: string;
      permissionStops: Shaped<Record<string, StopReceipt>>;
      share: Shaped<Share | null>;
      localChoice: { sessionId: string; alias: string };
      nav: Shaped<Navigation>;
      planner: Shaped<Planner>;
      teamAlert: Shaped<{ enabled: boolean; unread: number; attention?: number }>;
      peers: Shaped<PeerList>;
      liveChat: Shaped<LiveChat>;
      drafts: Shaped<Record<string, string>>;
      delivery: Shaped<Delivery | null>;
    };
  }
}

export type TeamUIForm = {
  claim?: number; version?: number; id?: number;
  instance?: string; offer?: string; promptId?: string; requestId?: string; reason?: string; step?: number; review?: string;
  kind: "claim" | "revoke_claim" | "run_message" | "run" | "answer" | "resolve" | "stop" | "plan" | "edit" | "block" | "submit" | "accept" | "reject" | "reopen" | "message" | "leave";
  revision: number; taskRevision?: number; replyTo?: number;
  title?: string; brief?: string; criteria?: string; depends?: string; text?: string;
};
export type TeamUIPage = { query: TeamQuery; offsets: number[] };
export type TeamPaneState = Omit<TeamUI, "snapshot"> & { snapshot?: { current?: TeamSummary; key: string } };
export type TeamUI = TeamUIPage & {
  attachment?: { previous: string; next: string; token: string };
  heldPage?: TeamUIPage & { form?: TeamUIForm; back?: TeamUIPage };
  runDetails?: string; runWith?: { task: number; agent: string; instance: string; assigned?: boolean };
  workerChoice?: (WorkerChoice & { formId?: string }) | { instance: string };
  uncertain?: TeamLookup; match?: { seq: number; task?: number } | "unknown";
  pendingReceipt?: TeamReceipt; pendingMessage?: TeamReceipt; recovery?: TeamBinding; filters?: boolean; snapshot?: TeamSnapshot; back?: TeamUIPage; form?: TeamUIForm;
  cwd: string; slug: string; lookup: string; busy?: boolean; loading?: boolean;
  error?: string; notice?: string; deadline?: number;
};
