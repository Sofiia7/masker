# Masker

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Built with Firebase AI Logic](https://img.shields.io/badge/built%20with-Firebase%20AI%20Logic-ffca28)](https://firebase.google.com/docs/ai-logic)
[![Gemini Nano on device](https://img.shields.io/badge/Gemini%20Nano-on%20device-34a853)](https://developer.chrome.com/docs/ai/prompt-api)
[![Zero analytics](https://img.shields.io/badge/analytics-none-lightgrey)](#privacy-and-security)

**[▶ Try the live demo](https://masker-d7943.web.app)** · **[▶ Watch the 2-minute demo](https://youtu.be/9p8uF7M5ZaQ)**

**Your diagnosis. Their training data.** Masker wipes your name, SSN and address on your computer before ChatGPT, Gemini or Claude reads your document, and puts them back in the answer.

You got a letter from your doctor, your bank or your landlord and want a chatbot to explain it. The letter has your name, date of birth, card number, address and medical record number in it. Masker hides those details **on your own computer** with Gemini Nano running inside Chrome, sends only the masked text to the cloud, and puts the real details back into the answer, again on your computer. It also finds the clues other anonymizers miss: a rare job, a small town, a relative's first name.

Ask Gemini right on the page, or copy the masked text into ChatGPT or Claude and paste the answer back: your details return either way.

```
Your letter (stays here)                 What the cloud sees
Dear Ms. Dana Whitfield,                 Dear Ms. [PERSON_1],
DOB: 03/12/1985                          DOB: [BIRTH_DATE_1] (age 41)
MRN: 00483921                            MRN: [ID_1]
...your MRI at Lakeview Neurology...     ...your MRI at [ORG_1]...
```

Built for Google **#BuildHybridAI 2026** with **Firebase AI Logic** hybrid inference, for the Web (Chrome) platform.

## Why it cannot leak by design

```mermaid
flowchart LR
  subgraph Browser["Your browser tab (nothing here is uploaded)"]
    D["Document: PDF or text<br/>read with pdf.js"] --> P["Patterns<br/>SSN, cards, IDs, dates"]
    D --> N["Gemini Nano<br/>ONLY_ON_DEVICE"]
    P --> M["Masked text<br/>[PERSON_1], [ID_1]"]
    N --> M
    M --> G{{"fetch() leak guard<br/>blocks any hidden value"}}
    V[("Label table<br/>memory only")] -.-> R["Real details put back"]
  end
  G -->|"masked text only"| C["Gemini in the cloud<br/>ONLY_IN_CLOUD clue check<br/>PREFER_IN_CLOUD answers"]
  C -->|"answer with labels"| R
```

1. **The raw document only meets `ONLY_ON_DEVICE`.** `PREFER_ON_DEVICE` would quietly fall back to the cloud when Gemini Nano is missing. Masker never uses it for raw text; in the SDK, `ONLY_ON_DEVICE` throws instead of falling back.
2. **`window.fetch` is wrapped before Firebase loads.** Every outgoing request body is checked against every hidden value (also without spaces or dashes, and JSON-escaped). A match stops the request before it leaves the page, and the on-screen log shows it.
3. **The label table never leaves the tab.** It is not sent, not stored, and gone when the tab closes. Only this tab can turn `[PERSON_1]` back into a name.

## How it works: what runs where, and why

| Step | Where | Firebase AI Logic mode | Why |
|---|---|---|---|
| Card numbers (Luhn check), SSN, IBAN, phones, emails, URLs, US addresses, labeled IDs (MRN, member, policy, account), dates, names after titles | Plain code in the page | none (no AI) | Exact, instant, works in every browser, a safety net under the model |
| Names, organizations, places, other IDs | **Gemini Nano on this computer** | `ONLY_ON_DEVICE`, JSON schema output | The raw document must never leave the computer. `PREFER_ON_DEVICE` would silently send it to the cloud when the model is missing, so it is not used for raw text |
| Label table (`[PERSON_1]` = real name) | Memory of this tab only | none | Never sent, never stored, gone when the tab closes |
| "What could still identify me?" (rare job, small town, a relative's first name) | **Gemini in the cloud** | `ONLY_IN_CLOUD`, JSON schema output | Needs world knowledge a small local model lacks. Sees masked text only |
| Questions about the document | **Gemini in the cloud**, Gemini Nano when offline | `PREFER_IN_CLOUD` | Better answers from the bigger model; still works on a plane. Either way it sees masked text only |
| Reading a photo of a document | **Gemini Nano on this computer** | `ONLY_ON_DEVICE`, image input | A photo of a medical or bank letter is as private as the text. It is never sent to the cloud; without Gemini Nano, Masker asks you to paste the text instead |
| Putting real details back into the answer | Plain code in the page | none | Only this tab has the label table |

Every AI call goes through the Firebase AI Logic SDK (`firebase/ai`, `getGenerativeModel` with `InferenceMode`). Each answer on screen says where it was computed (`inferenceSource`).

Code map: [`src/firebase.ts`](src/firebase.ts) (the three models and App Check), [`src/detect/rules.ts`](src/detect/rules.ts), [`src/detect/nano.ts`](src/detect/nano.ts), [`src/mask.ts`](src/mask.ts) (labels, restore, leak check), [`src/cloud/`](src/cloud), [`src/netlog.ts`](src/netlog.ts).

## Privacy and security

- **Raw text goes only to the on-device model.** The detector uses `ONLY_ON_DEVICE`; in the SDK this mode throws an error instead of falling back to the cloud.
- **Leak guard.** Masker wraps `fetch()` before Firebase starts. Every request body is checked for every hidden value (also with spaces and dashes removed, and JSON-escaped). A request that still contains one is stopped before it leaves the page.
- **"What left this computer" log.** Every request the page makes is listed on screen: destination, size, and whether the leak guard passed it.
- **The cloud sees medical details, not who they belong to.** Diagnoses stay in the text, otherwise the chatbot could not explain them. Birth dates become an age (ages 90+ are grouped, as in the US HIPAA Safe Harbor rule).
- **Free tier disclosure.** The cloud steps use the Gemini Developer API free tier. On that tier Google may use the text it receives to improve its products, and people may read it. The page says this before any cloud step. This is exactly why names, numbers and addresses never get there.
- **No model, no shortcuts.** Without Gemini Nano (other browsers, phones, low disk space) Masker uses patterns only, asks the person to select remaining names themselves, and keeps cloud buttons locked until they confirm the masked text.
- **The model cannot invent findings.** Items the on-device model returns are kept only if they appear verbatim in the text. The document is wrapped as data and the prompt tells the model to ignore instructions inside it; patterns run independently, and Masker warns when the model returns nothing.
- **Answers are rendered as text, never as HTML.**
- **Firebase App Check** with reCAPTCHA (Google Cloud Fraud Defense) on the website. Firebase AI Logic's per-user rate limit applies, plus a client limit (one cloud request per 3 seconds, 30 per page).
- **Strict Content Security Policy**, no analytics, no accounts, no storage, no third-party scripts except reCAPTCHA.
- The Firebase web config in the page is public by design; restrict the API key to your domains in Google Cloud console.

## Try it

**Website:** https://masker-d7943.web.app

1. Drop a PDF, a photo or a text file, paste a letter, or click **Try a doctor's letter** (fictional data). PDFs are read in the browser with pdf.js; photos are read by Gemini Nano on your computer (`ONLY_ON_DEVICE`, image input). Nothing is uploaded.
2. See what is hidden: yellow = hidden; the underline color says who found it (pattern, Gemini Nano, you, clue check). Click a highlight to show or hide it; select any text to hide it yourself.
3. Ask AI a question. The answer comes back with your real details, and a badge says where it was computed.
4. Optional: **Find other clues that could identify me**, then **Hide this** on a suggestion. Or click **Copy for ChatGPT / Claude**, ask there, and paste the answer into **Got an answer from ChatGPT or Claude?** to get your details back.

**On-device mode** needs desktop Chrome with Gemini Nano: Windows 10/11, macOS 13+, Linux or Chromebook Plus; 22 GB free disk space; a GPU with more than 4 GB of memory or 16 GB of RAM and 4 CPU cores. Masker shows a **Turn on on-device AI** button when Chrome can download the model. Without it, the page still works with patterns plus your own selection; the demo video shows the full on-device flow.

## Run it yourself

```bash
npm install
cp .env.example .env.local   # fill in your Firebase web app config and reCAPTCHA site key
npm test                     # rules, masking, restore, leak guard, parsing
npm run dev                  # http://localhost:5173
npm run build && npx firebase-tools deploy --only hosting
```

In the Firebase console: create a project, enable **AI Logic** with the **Gemini Developer API**, register a web app, and register App Check with a reCAPTCHA (Fraud Defense) site key, or a debug token for local development.

## Limits

- Gemini Nano in Chrome understands English, Spanish, German, French and Japanese; Masker's interface and patterns target US English documents.
- Masking lowers risk, it does not remove it. Always read the masked text before sending it anywhere.
- Masker is a privacy helper, not medical, legal or financial advice.

## Built during the hackathon

Everything in this repository was written during the #BuildHybridAI 2026 submission period: pattern layer, on-device detection, labeling and restore, leak guard and network log, cloud risk check, question answering and the web app.

## License

Apache-2.0, see [LICENSE](LICENSE).
