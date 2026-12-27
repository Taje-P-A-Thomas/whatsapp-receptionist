// Globals the browser scripts in public/ share with each other (plain <script> tags, no bundler).
// Only used by the type check (npm run typecheck).

/** Set by public/owner-key.js: the owner key for owner-only views, kept in sessionStorage. */
declare const ownerKey: {
  get(): string;
  set(key: string): void;
  headers(extra?: Record<string, string>): Record<string, string>;
  showForm(el: HTMLElement, wrong: boolean, onUnlock: () => void): void;
};

interface Window {
  /** Set by public/ui.js: shows a short message at the bottom of the page. */
  uiToast: (message: string, kind?: string) => void;
  /** Set by public/ui.js: opens the "AI is paused" explainer. */
  uiExplainAI: () => void;
  /** Set by public/ui.js: true when the app answers with sample results (no API key). */
  uiSampleMode: () => boolean;
  ownerKey: typeof ownerKey;
  /** The Web Speech API's speech recognition (standard name and Chrome / Safari's prefixed one). */
  SpeechRecognition?: any;
  webkitSpeechRecognition?: any;
  /** Set by the lead chatbot's public/widget.js so the widget is only added once per page. */
  __tajeWidget?: boolean;
  /** Set by the site chatbot builder's public/widget.js so the widget is only added once per page. */
  __siteBotWidget?: boolean;
}
