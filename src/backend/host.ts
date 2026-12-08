/**
 * Structural types for the public LearnHarness Plugin API v1 used by ExamHarness.
 * Verified against `learnharness-plugin-api` 1.0.0 (LearnHarness 0.8.0).
 * Type-only: never imported at runtime.
 */

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export interface TaskSnapshot {
  id: string;
  requestId: string;
  definitionId: string;
  status: TaskStatus;
  input: unknown;
  result?: unknown;
  error?: { code: string; message: string };
  turns: number;
  activity?: string;
}

export interface WorkerStartOptions {
  requestId: string;
  input: unknown;
  prompt: string;
  model: ModelSpec;
  purpose: 'user' | 'background';
  maxTurns?: number;
  options?: { maxTokens?: number; temperature?: number; timeoutMs?: number; maxRetries?: number };
  timeoutMs?: number;
}

export interface WorkerService {
  register(definition: {
    id: string;
    instructions: string;
    resultSchema: unknown;
    validateResult?: (result: unknown, context: { taskId: string; input: unknown; signal: AbortSignal }) => void | Promise<void>;
  }): () => void;
  start(definitionId: string, options: WorkerStartOptions): TaskSnapshot;
  list(): TaskSnapshot[];
  get(id: string): TaskSnapshot;
  subscribe(id: string, listener: (snapshot: TaskSnapshot) => void): () => void;
  wait(id: string, signal?: AbortSignal): Promise<unknown>;
  cancel(id: string): void;
}

export interface ModelSpec {
  provider: string;
  id: string;
  thinkingLevel?: string;
}

export interface ModelCatalog {
  models: { id: string; name: string; provider: string; supportedLevels: string[] }[];
  defaults: { model: { provider: string; id: string }; thinkingLevel?: string } | null;
  slots: Record<string, ({ model: { provider: string; id: string }; thinkingLevel?: string }) | null>;
}

export interface GraphProposition {
  provenance?: { chatId: string; messageId?: string }[];
  id: string;
  name: string;
  statement: string;
  aliases: string[];
}

export interface GraphSnapshotLite {
  fileSources?: Record<string, string>;
  chains?: { premises: string[]; conclusion: string }[];
  propositions: GraphProposition[];
  logicalEdges: { from: string; to: string }[];
  sessions?: Record<string, string>;
  nodeSessions?: Record<string, string[]>;
}

export interface ToolResult {
  content: { type: 'text'; text: string }[];
  details?: unknown;
}

export interface AgentToolLite {
  name: string;
  label: string;
  description: string;
  parameters: unknown;
  execute: (toolCallId: string, input: Record<string, unknown>, signal?: AbortSignal) => Promise<ToolResult>;
}

export type AgentKind = 'prober' | 'teacher' | 'practice';

export interface BackendContext {
  readonly manifest: { id: string; version: string };
  readonly directory?: string;
  readonly dataDirectory: string;
  readonly signal: AbortSignal;
  cleanup(dispose: () => void | Promise<void>): void;
  learning: {
    readonly directory?: string;
    graph(): GraphSnapshotLite;
  };
  inference: { catalog(): Promise<ModelCatalog> };
  workers: WorkerService;
  registerInstructions(contribution: { agents: AgentKind[]; text: string }): () => void;
  registerTools(contribution: { agents: AgentKind[]; create(context: { chatId: string; agent: AgentKind }): AgentToolLite[] }): () => void;
  handle(name: string, handler: (input: unknown) => unknown): () => void;
  events: { emit(topic: string, data?: unknown): void };
}

/* ---------------------------------- Frontend ---------------------------------- */

export interface WidgetHandle<P> {
  update(props: Partial<P>): void;
  dispose(): void;
}

export interface ButtonProps {
  label: string;
  onClick: () => void | Promise<void>;
  icon?: string;
  iconOnly?: boolean;
  disabled?: boolean;
  variant?: 'default' | 'outline' | 'ghost' | 'secondary' | 'destructive' | 'link' | 'custom';
  size?: 'default' | 'xs' | 'sm' | 'lg' | 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg';
  title?: string;
}

export interface SettingsRow {
  type: 'toggle' | 'text' | 'dropdown' | 'number' | 'slider';
  key: string;
  label: string;
  description?: string;
  value: unknown;
  disabled?: boolean;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  onChange(value: unknown): void | Promise<void>;
  validate?(value: unknown): string | undefined;
}

export interface WidgetOptions {
  signal: AbortSignal;
}

export interface MenuItem {
  key: string;
  label: string;
  disabled?: boolean;
  onSelect: () => void | Promise<void>;
}

export interface FrontendUi {
  mountButton(container: HTMLElement, props: ButtonProps, options: WidgetOptions): WidgetHandle<ButtonProps>;
  mountBadge(container: HTMLElement, props: { text: string; color?: string }, options: WidgetOptions): WidgetHandle<{ text: string; color?: string }>;
  mountMarkdown(container: HTMLElement, props: { text: string }, options: WidgetOptions): WidgetHandle<{ text: string }>;
  mountKnowledgePicker(
    container: HTMLElement,
    props: { value: readonly string[]; onChange(ids: readonly string[]): void | Promise<void>; disabled?: boolean },
    options: WidgetOptions,
  ): WidgetHandle<{ value: readonly string[]; disabled?: boolean }>;
  mountModelPicker(
    container: HTMLElement,
    props: { value: { provider: string; id: string } | undefined; onChange(value: { provider: string; id: string }): void | Promise<void>; disabled?: boolean },
    options: WidgetOptions,
  ): WidgetHandle<{ value: { provider: string; id: string } | undefined; disabled?: boolean }>;
  mountThinkingPicker?(
    container: HTMLElement,
    props: { model: { provider: string; id: string } | undefined; value: string | undefined; onChange(value: string): void | Promise<void>; disabled?: boolean },
    options: WidgetOptions,
  ): WidgetHandle<{ model: { provider: string; id: string } | undefined; value: string | undefined; disabled?: boolean }>;
  mountSettingsRows(container: HTMLElement, props: { rows: SettingsRow[] }, options: WidgetOptions): WidgetHandle<{ rows: SettingsRow[] }>;
  openMenu(anchor: HTMLElement, props: { items: MenuItem[]; label?: string; preferredSide?: 'up' | 'down'; onClose?: () => void }, options: WidgetOptions): WidgetHandle<unknown>;
  openDialog(
    props: { title: string; content: (container: HTMLElement, signal: AbortSignal) => void | (() => void) | Promise<void | (() => void)>; onClose?: () => void },
    options: WidgetOptions,
  ): WidgetHandle<unknown>;
  openSurface?(
    props: { title: string; background?: 'dimmed' | 'opaque'; content: (container: HTMLElement, signal: AbortSignal) => void | (() => void); onClose?: () => void },
    options: WidgetOptions,
  ): WidgetHandle<unknown>;
}

export type ActionPlacement =
  | { id: string; actionId: string; location: 'sidebar' | 'graph' }
  | { id: string; actionId: string; location: 'top-bar'; sessions?: ('teaching' | 'practice')[]; views?: string[] };

export interface FrontendContext {
  readonly manifest: { id: string; name: string; version: string };
  readonly signal: AbortSignal;
  cleanup(dispose: () => void | Promise<void>): void;
  registerView(view: { id: string; name: string; mount(container: HTMLElement, signal: AbortSignal): void | (() => void) | Promise<void | (() => void)> }): () => void;
  registerAction(action: {
    id: string;
    name: string;
    icon?: string;
    shortcut?: { scope: 'app' | { sessions?: ('teaching' | 'practice')[]; views?: string[] }; defaultBinding?: string };
    disabled?: boolean | ((context: unknown) => boolean);
    run(context: unknown): void | Promise<void>;
  }): () => void;
  placeAction(placement: ActionPlacement): () => void;
  refreshActions(): void;
  registerSettings(mount: (container: HTMLElement, signal: AbortSignal) => void | (() => void)): () => void;
  readonly ui: FrontendUi;
  call<T = unknown>(operation: string, input?: unknown): Promise<T>;
  readonly documents: { toMarkdown(file: File, options?: { signal?: AbortSignal }): Promise<{ name: string; markdown: string; notices: string[] }> };
  onNotification(listener: (event: { pluginId?: string; topic: string; data?: unknown }) => void): () => void;
  onResync(listener: () => void): () => void;
  app: { pathname(): string; openView(id: string): void; openSettings(): void; openSession(id: string): void; openHome(): void };
}
