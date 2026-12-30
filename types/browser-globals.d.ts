// Globals the browser scripts in public/ share with each other (plain <script> tags, no bundler).
// Only used by the type check (npm run typecheck).

/** Set by public/owner-key.js: the owner key for owner-only views, kept in sessionStorage. */
declare const ownerKey: {
  get(): string;
  set(key: string): void;
  headers(extra?: Record<string, string>): Record<string, string>;
  showForm(el: HTMLElement, wrong: boolean, onUnlock: () => void): void;
  note(el: HTMLElement | null, access: string | undefined): void;
};

/** The signed-in account as public/account.js sees it (from /api/account/me). */
interface AipAccountInfo {
  email: string;
  name: string;
  role: 'member' | 'owner' | 'demo';
  ownWorkspace: boolean;
  createdAt: string;
}

/**
 * The parts of the Web Speech API's speech recognition the apps use (the phone receptionist's
 * microphone and the meeting notes' dictation). TypeScript's DOM types include its events but not
 * the recognizer itself, which browsers still ship under two names.
 */
interface SpeechListener {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

/** window.aipAccount (public/account.js); the dialogs (public/account-dialogs.js) add `dialogs`. */
interface AipAccountApi {
  readonly account: AipAccountInfo | null;
  ready: Promise<AipAccountInfo | null>;
  open(reason?: string, startOn?: 'signin' | 'signup'): void;
  demo(): Promise<void>;
  signOut(): Promise<void>;
  /** A call to /api/account<path>: the JSON answer, or an Error with the server's message. */
  call(
    path: string,
    method: string,
    body?: unknown,
  ): Promise<{ token?: string; account?: AipAccountInfo | null; [k: string]: unknown }>;
  /** Saves a new session from a sign-in answer and reloads the page. */
  signedIn(data: { token?: string; account?: AipAccountInfo | null }): void;
  /** Forgets this browser's session and reloads with a short note. */
  forget(note: string): void;
  roleLabel(a: AipAccountInfo): string;
  dialogs: {
    signIn(reason?: string, startOn?: 'signin' | 'signup'): void;
    panel(a: AipAccountInfo): void;
  } | null;
}

interface Window {
  /** Set by public/ui.js: shows a short message at the bottom of the page. */
  uiToast: (message: string, kind?: string) => void;
  /** Set by public/ui.js: opens the "AI is paused" explainer. */
  uiExplainAI: () => void;
  /** Set by public/ui.js: true when the app answers with sample results (no API key). */
  uiSampleMode: () => boolean;
  ownerKey: typeof ownerKey;
  /** Set by public/account.js: who is signed in, and the sign-in dialog. */
  aipAccount?: AipAccountApi;
  /** The Web Speech API's speech recognition (standard name and Chrome / Safari's prefixed one). */
  SpeechRecognition?: new () => SpeechListener;
  webkitSpeechRecognition?: new () => SpeechListener;
  /** Set by the lead chatbot's public/widget.js so the widget is only added once per page. */
  __tajeWidget?: boolean;
  /** Set by the site chatbot builder's public/widget.js so the widget is only added once per page. */
  __siteBotWidget?: boolean;
}
