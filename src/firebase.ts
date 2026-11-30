/**
 * Firebase setup: App Check plus the three Firebase AI Logic models, one per inference mode.
 *
 *  - detector: ONLY_ON_DEVICE. Reads the raw document. Never falls back to the cloud:
 *    if Gemini Nano is missing, the call fails instead of sending private text away.
 *  - riskChecker: ONLY_IN_CLOUD. Reads masked text only; needs world knowledge
 *    (how rare a job is, how small a town is) that a small local model lacks.
 *  - assistant: PREFER_IN_CLOUD. Reads masked text only; answers with the bigger cloud
 *    model and falls back to Gemini Nano when offline.
 */
import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, Schema, type GenerativeModel } from 'firebase/ai';

export const CLOUD_MODEL = 'gemini-3.5-flash-lite';

const env = import.meta.env;
const config = {
  apiKey: env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
  appId: env.VITE_FIREBASE_APP_ID as string | undefined,
};
const recaptchaSiteKey = env.VITE_RECAPTCHA_SITE_KEY as string | undefined;

export const firebaseReady = Boolean(config.apiKey && config.projectId && config.appId);

const ENGLISH = [{ type: 'text' as const, languages: ['en'] }];

/** JSON shape the on-device model must follow (Prompt API responseConstraint). */
export const DETECT_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          type: { type: 'string', enum: ['PERSON', 'ORG', 'PLACE', 'ADDRESS', 'ID', 'OTHER'] },
        },
        required: ['text', 'type'],
      },
    },
  },
  required: ['items'],
};

export interface Models {
  detector: GenerativeModel;
  reader: GenerativeModel;
  riskChecker: GenerativeModel;
  assistant: GenerativeModel;
}

let models: Models | undefined;

export function getModels(): Models {
  if (models) return models;
  if (!firebaseReady) throw new Error('Firebase is not configured. Copy .env.example to .env.local and fill it in.');

  const app = initializeApp(config);

  if (env.DEV && env.VITE_APPCHECK_DEBUG_TOKEN) {
    // Local development only; the token lives in .env.local and never in git.
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string }).FIREBASE_APPCHECK_DEBUG_TOKEN = env.VITE_APPCHECK_DEBUG_TOKEN;
  }
  if (recaptchaSiteKey) {
    initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(recaptchaSiteKey), isTokenAutoRefreshEnabled: true });
  }

  const ai = getAI(app, { backend: new GoogleAIBackend() });

  const detector = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: { expectedInputs: ENGLISH, expectedOutputs: ENGLISH },
      promptOptions: { responseConstraint: DETECT_SCHEMA },
    },
  });

  // Reads photos of documents. Same rule: ONLY_ON_DEVICE, the photo never leaves the computer.
  const reader = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: { expectedInputs: [...ENGLISH, { type: 'image' as const }], expectedOutputs: ENGLISH },
    },
  });

  const riskChecker = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: CLOUD_MODEL,
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: Schema.object({
          properties: {
            risks: Schema.array({
              items: Schema.object({
                properties: { phrase: Schema.string(), reason: Schema.string() },
              }),
            }),
          },
        }),
      },
    },
  });

  const assistant = getGenerativeModel(ai, {
    mode: InferenceMode.PREFER_IN_CLOUD,
    inCloudParams: { model: CLOUD_MODEL },
    onDeviceParams: { createOptions: { expectedInputs: ENGLISH, expectedOutputs: ENGLISH } },
  });

  models = { detector, reader, riskChecker, assistant };
  return models;
}

export type DeviceStatus = 'unavailable' | 'downloadable' | 'downloading' | 'available' | 'unknown';

interface LanguageModelGlobal {
  availability(options?: object): Promise<string>;
}

/** Asks Chrome whether Gemini Nano can run here. This is a capability check, not inference. */
export async function deviceStatus(): Promise<DeviceStatus> {
  const lm = (globalThis as unknown as { LanguageModel?: LanguageModelGlobal }).LanguageModel;
  if (!lm) return 'unavailable';
  try {
    const a = await lm.availability({ expectedInputs: ENGLISH, expectedOutputs: ENGLISH });
    if (a === 'available' || a === 'downloadable' || a === 'downloading' || a === 'unavailable') return a;
    return 'unknown';
  } catch {
    return 'unavailable';
  }
}
