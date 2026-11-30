import '@fontsource-variable/inter';
import './style.css';
import { installNetworkGuard, LeakBlockedError, onNetwork, setHiddenValuesSource, type NetEntry } from './netlog';
import { detectWithRules, resolveOverlaps } from './detect/rules';
import { detectOnDevice, readImageOnDevice } from './detect/nano';
import type { EntityType, Finding, FindingSource } from './detect/types';
import { makeFinding } from './detect/types';
import { labelFindings, maskedText, maskFreeText, Vault, type Span } from './mask';
import { deviceStatus, firebaseReady, getModels, type DeviceStatus } from './firebase';
import { checkRisks, type Risk } from './cloud/risk';
import { ask, type Turn } from './cloud/ask';
import { DOCTOR_LETTER, BANK_LETTER } from './samples/letters';
import { FileReadError, readFileText } from './extract';

// The guard goes in first, before Firebase can make any request.
installNetworkGuard();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const ui = {
  deviceDot: $('device-dot'),
  deviceText: $('device-text'),
  deviceButton: $<HTMLButtonElement>('device-button'),
  deviceProgress: $<HTMLProgressElement>('device-progress'),
  deviceTip: $('device-tip'),
  rotator: $('rotator'),
  inputSection: $('step-input'),
  busy: $('busy'),
  busyThumb: $<HTMLImageElement>('busy-thumb'),
  busyTitle: $('busy-title'),
  busySub: $('busy-sub'),
  busyText: $('busy-text'),
  dropZone: $('drop-zone'),
  fileInput: $<HTMLInputElement>('file-input'),
  chooseFile: $<HTMLButtonElement>('choose-file'),
  startOver: $<HTMLButtonElement>('start-over'),
  reviewStatus: $('review-status'),
  netCount: $('net-count'),
  input: $<HTMLTextAreaElement>('input'),
  maskButton: $<HTMLButtonElement>('mask-button'),
  maskStatus: $('mask-status'),
  review: $('step-review'),
  summary: $('summary'),
  warnings: $('warnings'),
  docView: $('doc-view'),
  maskedView: $('masked-view'),
  copyButton: $<HTMLButtonElement>('copy-button'),
  copyStatus: $('copy-status'),
  cloud: $('step-cloud'),
  confirmRow: $('confirm-row'),
  confirmCheck: $<HTMLInputElement>('confirm-check'),
  riskButton: $<HTMLButtonElement>('risk-button'),
  riskStatus: $('risk-status'),
  risks: $<HTMLUListElement>('risks'),
  askForm: $<HTMLFormElement>('ask-form'),
  question: $<HTMLInputElement>('question'),
  askButton: $<HTMLButtonElement>('ask-button'),
  askStatus: $('ask-status'),
  answers: $('answers'),
  restoreSection: $('step-restore'),
  restoreInput: $<HTMLTextAreaElement>('restore-input'),
  restoreButton: $<HTMLButtonElement>('restore-button'),
  restoreOutput: $('restore-output'),
  netlog: $<HTMLOListElement>('netlog'),
  popover: $('popover'),
};

const state = {
  text: '',
  base: [] as Finding[], // rules + on-device
  extra: [] as Finding[], // hidden by the person or after a cloud tip
  spans: [] as Span[],
  vault: new Vault(),
  history: [] as Turn[],
  device: 'unknown' as DeviceStatus,
  deviceChecked: false, // the on-device model really looked at this document
  busy: false,
  cloudCalls: 0,
  lastCloudCall: 0,
};

const MAX_CLOUD_CALLS = 30;
const MIN_CLOUD_GAP_MS = 3000;

setHiddenValuesSource(() => state.vault.maskedValues());

// ---------- small DOM helpers (text only, never HTML from data) ----------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setStatus(node: HTMLElement, text: string, error = false): void {
  node.textContent = text;
  node.classList.toggle('error', error);
}

function friendlyError(e: unknown): string {
  if (e instanceof LeakBlockedError) return e.message;
  const msg = e instanceof Error ? e.message : String(e);
  // Local development only: show the technical reason. The deployed page never logs it.
  if (import.meta.env.DEV) console.warn("[masker]", msg);
  if (/quota|429|RESOURCE_EXHAUSTED/i.test(msg)) return 'The free Gemini quota is used up for now. Please try again later.';
  if (/app.?check|attestation|401|403/i.test(msg)) return 'The cloud refused the request (App Check). Reload the page and try again.';
  if (/network|failed to fetch|offline/i.test(msg)) return 'No connection to the cloud. Check your internet connection.';
  if (/not configured/i.test(msg)) return 'This copy of Masker is not connected to Firebase yet.';
  return 'Something went wrong. Please try again.';
}

// ---------- on-device model status ----------

async function refreshDevice(): Promise<void> {
  state.device = await deviceStatus();
  const { deviceDot, deviceText, deviceButton, deviceProgress } = ui;
  deviceButton.hidden = true;
  deviceProgress.hidden = true;
  const PATTERN_MODE =
    'Without it, Masker works in pattern mode: built-in patterns hide numbers, dates, addresses and titled names instantly, and you select anything else. Nothing goes to the cloud until you confirm.';
  switch (state.device) {
    case 'available':
      deviceDot.className = 'dot ok';
      deviceText.textContent = 'On-device AI: on';
      ui.deviceTip.textContent =
        'Gemini Nano runs inside Chrome on this computer. Chrome says no data is sent to Google or anyone else when it is used. ' +
        'Your raw document only ever goes to this local model; the cloud gets the masked version, and only when you ask.';
      break;
    case 'downloadable':
      deviceDot.className = 'dot warn';
      deviceText.textContent = 'On-device AI: off';
      ui.deviceTip.textContent = `Chrome can download Gemini Nano once; after that it runs on this computer. ${PATTERN_MODE}`;
      deviceButton.hidden = false;
      break;
    case 'downloading':
      deviceDot.className = 'dot warn';
      deviceText.textContent = 'On-device AI: downloading…';
      ui.deviceTip.textContent = `Chrome is downloading Gemini Nano. ${PATTERN_MODE}`;
      deviceButton.hidden = false;
      deviceButton.textContent = 'Show progress';
      break;
    default:
      deviceDot.className = 'dot off';
      deviceText.textContent = 'Pattern mode';
      ui.deviceTip.textContent =
        `On-device AI (Gemini Nano) needs desktop Chrome with 22 GB of free disk space and 16 GB of RAM or a GPU with more than 4 GB. ${PATTERN_MODE}`;
  }
  updateCloudGate();
}

ui.deviceButton.addEventListener('click', async () => {
  ui.deviceButton.disabled = true;
  ui.deviceProgress.hidden = false;
  ui.deviceText.textContent = 'Downloading Gemini Nano…';
  try {
    if (firebaseReady) {
      await getModels().detector.initializeDeviceModel((p) => {
        ui.deviceProgress.value = p;
      });
    } else {
      // Not connected to Firebase yet: ask Chrome to download the model directly (no inference happens here).
      await downloadModelDirectly((p) => {
        ui.deviceProgress.value = p;
      });
    }
  } catch (e) {
    ui.deviceText.textContent = `Could not turn on on-device AI. ${friendlyError(e)}`;
  } finally {
    ui.deviceButton.disabled = false;
    await refreshDevice();
  }
});

interface LanguageModelCreate {
  create(options: object): Promise<{ destroy(): void }>;
}

async function downloadModelDirectly(onProgress: (p: number) => void): Promise<void> {
  const lm = (globalThis as unknown as { LanguageModel?: LanguageModelCreate }).LanguageModel;
  if (!lm) throw new Error('This browser has no on-device model.');
  const session = await lm.create({
    expectedInputs: [{ type: 'text', languages: ['en'] }],
    expectedOutputs: [{ type: 'text', languages: ['en'] }],
    monitor(m: EventTarget) {
      m.addEventListener('downloadprogress', (e) => onProgress((e as unknown as { loaded: number }).loaded));
    },
  });
  session.destroy();
}

// ---------- masking ----------

/**
 * After Gemini Nano adds its findings, labels are rebuilt from scratch so a first name found by the
 * patterns and a last name found by the model join one person. Safe: the cloud stays locked until now.
 * Details the person chose to show stay shown.
 */
function relabelFromScratch(): void {
  const shown = new Set<string>();
  for (const e of state.vault.entities.values()) if (!e.masked) for (const v of e.values) shown.add(v);
  state.vault.clear();
  const all = resolveOverlaps([...state.base, ...state.extra]);
  state.spans = labelFindings(state.text, all, state.vault);
  for (const e of state.vault.entities.values()) if (e.values.some((v) => shown.has(v))) e.masked = false;
  render();
}

function rebuild(): void {
  const all = resolveOverlaps([...state.base, ...state.extra]);
  state.spans = labelFindings(state.text, all, state.vault);
  render();
}

async function runMask(text: string): Promise<void> {
  if (state.busy) return;
  state.text = text.replace(/\r\n/g, '\n');
  if (!state.text.trim()) {
    setStatus(ui.maskStatus, 'Paste a document or drop a file first.', true);
    return;
  }
  state.busy = true;
  ui.maskButton.disabled = true;
  state.vault.clear();
  state.history = [];
  state.extra = [];
  state.deviceChecked = false;
  ui.answers.replaceChildren();
  ui.risks.replaceChildren();
  ui.confirmCheck.checked = false;
  ui.warnings.replaceChildren();

  // 1. Rules: instant, no AI.
  const rules = detectWithRules(state.text);
  state.base = rules;
  rebuild();
  ui.review.hidden = false;
  ui.cloud.hidden = false;
  ui.restoreSection.hidden = false;
  ui.inputSection.hidden = true;
  setStatus(ui.maskStatus, '');

  // 2. Gemini Nano on this computer, if Chrome has it and the letter is in a language it reads.
  const letters = state.text.match(/\p{L}/gu)?.length ?? 1;
  const cyrillic = state.text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
  const supportedLanguage = cyrillic / letters < 0.2;
  if (!supportedLanguage) {
    addWarning(
      "This document isn't in English. Gemini Nano in Chrome reads English, Spanish, German, French and Japanese, " +
        'so Masker used patterns only (names with a patronymic, tax and account numbers, phones, addresses, dates). Please check the rest yourself.',
    );
  } else if (state.device === 'available' && firebaseReady) {
    const started = Date.now();
    const tick = () => showReviewBanner(`Gemini Nano is looking for personal details on this computer`, Math.round((Date.now() - started) / 1000));
    tick();
    const timer = setInterval(tick, 1000);
    try {
      const { findings, complete } = await detectOnDevice(getModels().detector, state.text, (done, total) => {
        if (total > 1) showReviewBanner(`Gemini Nano is reading part ${Math.min(done + 1, total)} of ${total} on this computer`, Math.round((Date.now() - started) / 1000));
      });
      state.base = resolveOverlaps([...rules, ...findings]);
      state.deviceChecked = complete;
      relabelFromScratch();
      if (findings.length === 0 && rules.length > 0) {
        addWarning('Gemini Nano found nothing extra. Please check names and places yourself.');
      }
      if (!complete) addWarning('Part of a long document could not be checked by Gemini Nano. Please check it yourself.');
    } catch (e) {
      addWarning(`Gemini Nano could not run here (${friendlyError(e)}). Please check names and places yourself.`);
    } finally {
      clearInterval(timer);
      ui.reviewStatus.replaceChildren();
      ui.reviewStatus.classList.remove('banner');
    }
  } else {
    addWarning(
      'Pattern mode: numbers, dates, addresses and names after "Ms." or "Dr." were hidden instantly. ' +
        'Select any other name or place on the left to hide it too.',
    );
  }

  state.busy = false;
  ui.maskButton.disabled = false;
  updateCloudGate();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showReviewBanner(title: string, seconds: number): void {
  const sub = `${seconds} s · the patterns already hid what they found · nothing is uploaded`;
  const existing = ui.reviewStatus.querySelector('.busy-title');
  if (existing) {
    existing.textContent = title;
    ui.reviewStatus.querySelector('.busy-sub')!.textContent = sub;
    return;
  }
  const body = el('div', undefined, 'busy-body');
  const bar = el('div', undefined, 'bar');
  bar.append(el('span'));
  body.append(el('div', title, 'busy-title'), el('div', sub, 'busy-sub'), bar);
  ui.reviewStatus.classList.add('banner');
  ui.reviewStatus.replaceChildren(body);
}

function addWarning(text: string, danger = false): void {
  ui.warnings.append(el('div', text, danger ? 'warning danger' : 'warning'));
}

// ---------- rendering ----------

/** Text node -> its offset in the original document, for turning a selection into a span. */
const nodeOffsets = new WeakMap<Node, number>();

function render(): void {
  const { text, spans, vault } = state;

  // Left: the original with highlights.
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const s of spans) {
    if (s.start > last) {
      const t = document.createTextNode(text.slice(last, s.start));
      nodeOffsets.set(t, last);
      frag.append(t);
    }
    const entity = vault.entities.get(s.label);
    const mark = el('mark');
    const t = document.createTextNode(s.text);
    nodeOffsets.set(t, s.start);
    mark.append(t);
    const source = sourceOf(s);
    mark.className = `src-${source}${entity?.masked ? '' : ' shown'}`;
    mark.dataset.label = s.label;
    mark.tabIndex = 0;
    mark.title = entity?.masked
      ? `Hidden as [${s.label}] (${sourceName(source)}). Click to show it to the cloud.`
      : `Visible to the cloud. Click to hide it as [${s.label}].`;
    frag.append(mark);
    last = s.end;
  }
  if (last < text.length) {
    const t = document.createTextNode(text.slice(last));
    nodeOffsets.set(t, last);
    frag.append(t);
  }
  ui.docView.replaceChildren(frag);

  // Right: what the cloud will see, labels highlighted.
  const masked = maskedText(text, spans, vault);
  const right = document.createDocumentFragment();
  for (const part of masked.split(/(\[[A-Z_]+_\d+\])/)) {
    if (!part) continue;
    right.append(/^\[[A-Z_]+_\d+\]$/.test(part) ? el('span', part, 'label') : document.createTextNode(part));
  }
  ui.maskedView.replaceChildren(right);

  // Summary.
  const hidden = [...vault.entities.values()].filter((e) => e.masked);
  // Count details (entities), not places in the text, so the numbers add up.
  const bySource: Record<FindingSource, number> = { rule: 0, device: 0, manual: 0, 'cloud-hint': 0 };
  for (const e of hidden) {
    const order: FindingSource[] = ['manual', 'cloud-hint', 'device', 'rule'];
    bySource[order.find((s) => e.sources.has(s)) ?? 'rule']++;
  }
  const counts = [
    bySource.rule && `${bySource.rule} by patterns`,
    bySource.device && `${bySource.device} by Gemini Nano`,
    bySource.manual && `${bySource.manual} by you`,
    bySource['cloud-hint'] && `${bySource['cloud-hint']} after the clue check`,
  ].filter(Boolean);
  ui.summary.classList.toggle('empty', hidden.length === 0);
  ui.summary.replaceChildren(
    hidden.length
      ? el('span', `✓ ${hidden.length} detail${hidden.length === 1 ? '' : 's'} hidden on this computer`)
      : el('span', 'Nothing hidden yet: select names, numbers or addresses on the left to hide them'),
    el('span', counts.length ? `(${counts.join(', ')})` : '', 'counts'),
  );
}

/** Where the finding behind a span came from. */
function sourceOf(span: Span): FindingSource {
  const all = [...state.extra, ...state.base];
  const exact = all.find((f) => f.start === span.start && f.end === span.end);
  if (exact) return exact.source;
  const entity = state.vault.entities.get(span.label);
  if (entity?.sources.has('manual')) return 'manual';
  if (entity?.sources.has('cloud-hint')) return 'cloud-hint';
  if (entity?.sources.has('device')) return 'device';
  return 'rule';
}

function sourceName(s: FindingSource): string {
  return { rule: 'found by a pattern', device: 'found by Gemini Nano on this computer', manual: 'hidden by you', 'cloud-hint': 'hidden after the cloud check' }[s];
}

// Click a highlight to toggle it.
ui.docView.addEventListener('click', (ev) => {
  const mark = (ev.target as HTMLElement).closest('mark');
  if (!mark || !window.getSelection()?.isCollapsed) return;
  toggleLabel(mark.dataset.label!);
});
ui.docView.addEventListener('keydown', (ev) => {
  const mark = (ev.target as HTMLElement).closest('mark');
  if (mark && (ev.key === 'Enter' || ev.key === ' ')) {
    ev.preventDefault();
    toggleLabel(mark.dataset.label!);
  }
});

function toggleLabel(label: string): void {
  const e = state.vault.entities.get(label);
  if (!e) return;
  state.vault.setMasked(label, !e.masked);
  render();
}

// Select text to hide it.
function selectionOffsets(): { start: number; end: number } | undefined {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return undefined;
  const range = sel.getRangeAt(0);
  if (!ui.docView.contains(range.commonAncestorContainer)) return undefined;
  const pos = (node: Node, offset: number) => {
    if (node.nodeType === Node.TEXT_NODE && nodeOffsets.has(node)) return nodeOffsets.get(node)! + offset;
    return undefined;
  };
  const start = pos(range.startContainer, range.startOffset);
  const end = pos(range.endContainer, range.endOffset);
  if (start === undefined || end === undefined || end <= start) return undefined;
  // Trim spaces around the selection.
  let s = start;
  let e = end;
  while (s < e && /\s/.test(state.text[s])) s++;
  while (e > s && /\s/.test(state.text[e - 1])) e--;
  return e > s ? { start: s, end: e } : undefined;
}

document.addEventListener('selectionchange', () => {
  const off = selectionOffsets();
  if (!off) {
    ui.popover.hidden = true;
    return;
  }
  const rect = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
  ui.popover.hidden = false;
  ui.popover.style.top = `${window.scrollY + rect.top - ui.popover.offsetHeight - 8}px`;
  ui.popover.style.left = `${window.scrollX + rect.left}px`;
});

ui.popover.addEventListener('mousedown', (ev) => ev.preventDefault()); // keep the selection
ui.popover.addEventListener('click', (ev) => {
  const button = (ev.target as HTMLElement).closest('button');
  const off = selectionOffsets();
  if (!button || !off) return;
  const type = button.dataset.type as EntityType;
  hideSpan(off.start, off.end, type, 'manual');
  window.getSelection()?.removeAllRanges();
  ui.popover.hidden = true;
});

function hideSpan(start: number, end: number, type: EntityType, source: FindingSource): void {
  const text = state.text.slice(start, end);
  const f = makeFinding(start, text, type, source);
  f.masked = true;
  state.extra.push(f);
  rebuild();
  // A value the person hid on purpose stays hidden everywhere.
  for (const s of state.spans) if (s.text === text) state.vault.setMasked(s.label, true);
  render();
}

// ---------- copy and restore ----------

ui.copyButton.addEventListener('click', async () => {
  const masked = maskedText(state.text, state.spans, state.vault);
  const forChatbot =
    'Personal details in this document were replaced with labels like [PERSON_1]. ' +
    'When you mention them, keep the labels exactly as written, with the square brackets.\n\n' +
    masked;
  try {
    await navigator.clipboard.writeText(forChatbot);
    setStatus(ui.copyStatus, 'Copied. Paste it into ChatGPT or Claude, then paste the answer below to get your details back.');
  } catch {
    setStatus(ui.copyStatus, 'Could not copy. Select the text on the right and copy it by hand.', true);
  }
});

function renderRestored(target: HTMLElement, text: string): void {
  const frag = document.createDocumentFragment();
  for (const part of state.vault.restoreParts(text)) {
    frag.append(part.label ? el('span', part.text, 'restored-value') : document.createTextNode(part.text));
  }
  target.replaceChildren(frag);
}

ui.restoreButton.addEventListener('click', () => {
  ui.restoreOutput.hidden = false;
  renderRestored(ui.restoreOutput, ui.restoreInput.value);
});

// ---------- cloud steps ----------

function updateCloudGate(): void {
  // Without the on-device check the person confirms the masked text before anything goes to the cloud.
  const needsConfirm = !state.deviceChecked;
  ui.confirmRow.hidden = !needsConfirm;
  const allowed = firebaseReady && !state.busy && (!needsConfirm || ui.confirmCheck.checked);
  ui.riskButton.disabled = !allowed;
  ui.askButton.disabled = !allowed;
  if (!firebaseReady) setStatus(ui.askStatus, 'This copy of Masker is not connected to Firebase, so AI questions are off.');
}
ui.confirmCheck.addEventListener('change', updateCloudGate);

function cloudAllowed(status: HTMLElement): boolean {
  const now = Date.now();
  if (state.cloudCalls >= MAX_CLOUD_CALLS) {
    setStatus(status, 'You reached the limit of cloud requests for this page. Reload to start over.', true);
    return false;
  }
  if (now - state.lastCloudCall < MIN_CLOUD_GAP_MS) {
    setStatus(status, 'One moment, please wait a few seconds between cloud requests.', true);
    return false;
  }
  state.cloudCalls++;
  state.lastCloudCall = now;
  return true;
}

ui.riskButton.addEventListener('click', async () => {
  if (!cloudAllowed(ui.riskStatus)) return;
  ui.riskButton.disabled = true;
  setStatus(ui.riskStatus, 'Looking…');
  ui.risks.replaceChildren();
  const masked = maskedText(state.text, state.spans, state.vault);
  try {
    const { risks } = await checkRisks(getModels().riskChecker, masked);
    setStatus(ui.riskStatus, risks.length ? 'These could still point to you:' : 'Nothing else stands out ✓');
    for (const r of risks) ui.risks.append(riskItem(r));
  } catch (e) {
    setStatus(ui.riskStatus, friendlyError(e), true);
  } finally {
    updateCloudGate();
  }
});

function riskItem(r: Risk): HTMLLIElement {
  const li = el('li');
  const left = el('div');
  const q = el('q', r.phrase);
  left.append(q, el('div', r.reason, 'why'));
  const button = el('button', 'Hide this', 'small');
  button.addEventListener('click', () => {
    // The phrase came from masked text; put real values back to find it in the original.
    const original = state.vault.restore(r.phrase);
    const at = state.text.indexOf(original);
    if (at === -1) {
      button.textContent = 'Not found';
      button.disabled = true;
      return;
    }
    hideSpan(at, at + original.length, 'DETAIL', 'cloud-hint');
    button.textContent = 'Hidden ✓';
    button.disabled = true;
  });
  li.append(left, button);
  return li;
}

ui.askForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const question = ui.question.value.trim();
  if (!question || !cloudAllowed(ui.askStatus)) return;
  ui.askButton.disabled = true;
  setStatus(ui.askStatus, 'Hiding your details in the question…');
  try {
    let findings = detectWithRules(question);
    if (state.device === 'available' && firebaseReady) {
      try {
        const device = await detectOnDevice(getModels().detector, question);
        findings = resolveOverlaps([...findings, ...device.findings]);
      } catch {
        /* the rules and known labels still apply */
      }
    }
    const maskedQuestion = maskFreeText(question, findings, state.vault);
    const maskedDoc = maskedText(state.text, state.spans, state.vault);
    setStatus(ui.askStatus, 'Asking AI…');
    const { answer, source } = await ask(getModels().assistant, maskedDoc, state.history, maskedQuestion);
    state.history.push({ question: maskedQuestion, answer });
    ui.answers.prepend(answerCard(question, maskedQuestion, answer, source));
    ui.question.value = '';
    setStatus(ui.askStatus, '');
  } catch (e) {
    setStatus(ui.askStatus, friendlyError(e), true);
  } finally {
    updateCloudGate();
  }
});

function answerCard(question: string, maskedQuestion: string, answer: string, source?: string): HTMLElement {
  const card = el('div', undefined, 'answer');
  card.append(el('div', `You asked: ${question}`, 'q'));
  if (maskedQuestion !== question) card.append(el('div', `Sent as: ${maskedQuestion}`, 'q'));
  const text = el('div', undefined, 'text');
  renderRestored(text, answer);
  card.append(text);
  const badge =
    source === 'on_device'
      ? el('span', 'Answered by Gemini Nano on this computer', 'badge on_device')
      : el('span', 'Answered by Gemini in the cloud · it saw only the hidden version', 'badge in_cloud');
  card.append(badge);
  return card;
}

// ---------- network log ----------

onNetwork((entry: NetEntry) => {
  const empty = ui.netlog.querySelector('.empty');
  if (empty) empty.remove();
  const li = el('li');
  const time = entry.time.toLocaleTimeString();
  li.append(document.createTextNode(`${time} · ${entry.kind} · `), el('code', entry.host), document.createTextNode(` · ${entry.bytes} bytes · `));
  li.append(
    entry.blocked
      ? el('span', `stopped: still contained ${entry.leaks} hidden detail(s)`, 'blocked')
      : el('span', entry.bytes ? 'no hidden details inside ✓' : 'no text inside ✓', 'ok'),
  );
  ui.netlog.prepend(li);
  const n = ui.netlog.querySelectorAll('li:not(.empty)').length;
  ui.netCount.classList.remove('ok-count');
  ui.netCount.textContent = `${n} request${n === 1 ? '' : 's'}${entry.blocked ? ', 1 stopped' : ''}`;
});

// ---------- inputs ----------

ui.maskButton.addEventListener('click', () => runMask(ui.input.value));

/** Big, obvious working state inside the drop zone; the on-device model can take minutes on a busy laptop. */
function showBusy(title: string, thumb?: string): () => void {
  const started = Date.now();
  ui.dropZone.classList.add('working');
  ui.busy.hidden = false;
  ui.busyTitle.textContent = title;
  ui.busyThumb.hidden = !thumb;
  if (thumb) ui.busyThumb.src = thumb;
  const tick = () => {
    const s = Math.round((Date.now() - started) / 1000);
    ui.busySub.textContent = `${s} s · on a busy laptop this can take 1-3 minutes · nothing is uploaded`;
  };
  tick();
  const timer = setInterval(tick, 1000);
  return () => {
    clearInterval(timer);
    ui.dropZone.classList.remove('working');
    ui.busy.hidden = true;
    ui.busyText.hidden = true;
    ui.busyText.textContent = '';
    if (thumb) URL.revokeObjectURL(thumb);
    ui.busyThumb.removeAttribute('src');
  };
}

async function useFile(file: File | undefined): Promise<void> {
  if (!file) return;
  setStatus(ui.maskStatus, '');
  const isImage = file.type.startsWith('image/');
  const canReadPhotos = state.device === 'available' && firebaseReady;
  const done = showBusy(
    isImage ? 'Gemini Nano is reading your photo on this computer' : `Reading ${file.name} on this computer`,
    isImage ? URL.createObjectURL(file) : undefined,
  );
  const readImage = canReadPhotos
    ? (jpeg: Blob) =>
        readImageOnDevice(getModels().reader, jpeg, (soFar) => {
          ui.busyText.hidden = false;
          ui.busyText.textContent = soFar.slice(-900);
          ui.busyText.scrollTop = ui.busyText.scrollHeight;
        })
    : undefined;
  try {
    const text = await readFileText(file, readImage);
    done();
    ui.input.value = text;
    await runMask(text);
  } catch (e) {
    done();
    if (import.meta.env.DEV) console.warn('[masker]', e);
    setStatus(
      ui.maskStatus,
      e instanceof FileReadError
        ? e.message
        : isImage
          ? 'Gemini Nano could not read this photo on this computer. Try again, try a sharper photo, or paste the text.'
          : 'Could not read this file. Copy the text and paste it instead.',
      true,
    );
  }
}

// Never let the browser open a dropped file in a new page.
for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, (ev) => ev.preventDefault());
}
ui.dropZone.addEventListener('dragover', () => ui.dropZone.classList.add('over'));
ui.dropZone.addEventListener('dragleave', () => ui.dropZone.classList.remove('over'));
window.addEventListener('drop', (ev) => {
  ui.dropZone.classList.remove('over');
  const file = (ev as DragEvent).dataTransfer?.files?.[0];
  if (file && !ui.inputSection.hidden) void useFile(file);
});
ui.chooseFile.addEventListener('click', () => ui.fileInput.click());
ui.fileInput.addEventListener('change', () => {
  void useFile(ui.fileInput.files?.[0]);
  ui.fileInput.value = '';
});
ui.startOver.addEventListener('click', () => {
  ui.inputSection.hidden = false;
  ui.review.hidden = true;
  ui.cloud.hidden = true;
  ui.restoreSection.hidden = true;
  state.vault.clear();
  ui.input.focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
$('sample-doctor').addEventListener('click', () => {
  ui.input.value = DOCTOR_LETTER;
  runMask(DOCTOR_LETTER);
});
$('sample-bank').addEventListener('click', () => {
  ui.input.value = BANK_LETTER;
  runMask(BANK_LETTER);
});

// Warn before the label table is lost.
// Not in local development, where every code change reloads the page.
window.addEventListener('beforeunload', (ev) => {
  if (!import.meta.env.DEV && state.vault.size > 0) ev.preventDefault();
});

// The headline word changes, so people see it is not only about medical letters.
const ROTATING = ['diagnosis', 'bank statement', 'lease', 'tax notice', 'legal letter'];
if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  let i = 0;
  setInterval(() => {
    if (ui.inputSection.hidden) return;
    ui.rotator.classList.add('out');
    setTimeout(() => {
      i = (i + 1) % ROTATING.length;
      ui.rotator.textContent = ROTATING[i];
      ui.rotator.classList.remove('out');
    }, 300);
  }, 3000);
}

void refreshDevice();
