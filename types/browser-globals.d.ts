// Globals the browser scripts in public/ share with each other (plain <script> tags, no bundler).
// Only used by the type check (npm run typecheck).

/** Set by public/owner-key.js: the owner key for owner-only views, kept in sessionStorage. */
declare const ownerKey: {
  get(): string;
  set(key: string): void;
  headers(extra?: Record<string, string>): Record<string, string>;
  showForm(el: HTMLElement, wrong: boolean, onUnlock: () => void): void;
};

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

interface Window {
  /** Set by public/ui.js: shows a short message at the bottom of the page. */
  uiToast: (message: string, kind?: string) => void;
  /** Set by public/ui.js: opens the "AI is paused" explainer. */
  uiExplainAI: () => void;
  /** Set by public/ui.js: true when the app answers with sample results (no API key). */
  uiSampleMode: () => boolean;
  ownerKey: typeof ownerKey;
  /** The Web Speech API's speech recognition (standard name and Chrome / Safari's prefixed one). */
  SpeechRecognition?: new () => SpeechListener;
  webkitSpeechRecognition?: new () => SpeechListener;
  /** Set by the lead chatbot's public/widget.js so the widget is only added once per page. */
  __tajeWidget?: boolean;
  /** Set by the site chatbot builder's public/widget.js so the widget is only added once per page. */
  __siteBotWidget?: boolean;
}
