// Top-up receipts: read the bank transfer screenshot a member uploaded on booksharekh.com with the AI
// Manager's own keys, so the website needs none. AIs are tried in AI_RECEIPT_CHAIN order (default:
// Gemini, then Claude, then OpenAI); one without a key, at its limit or failing passes to the next.
// Money rule: this only reads. The website checks the payee and reused IDs, and the owner decides.
// Called directly (not through the task runner), so the daily task/token budgets never block a top-up.
import { clamp } from '../helpers.js';
import { getProvider, normalizeProvider } from '../ai/provider-factory.js';

const DEFAULT_CHAIN = 'google:gemini-3.8-flash,anthropic:claude-sonnet-5-5,openai:auto';
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

const PROMPT = `You read one screenshot of a completed bank transfer (Cambodian banks such as ABA, ACLEDA, Wing, PhillipBank, Cambodian Public Bank, Canadia, or any KHQR / Bakong transfer). Labels may be in English or Khmer.

Reply with one JSON object only, no other text, with exactly these keys:
- "is_receipt": true only if the image is a completed money transfer receipt or success screen.
- "amount": the amount that was paid, as a positive number without currency symbols or minus sign (for example "-0.50 USD" -> 0.5, "- USD 0.50" -> 0.5, "4,000 ៛" -> 4000). null if not visible.
- "currency": "USD" or "KHR" (riel, ៛). null if unclear.
- "transaction_id": the bank's main transaction identifier, copied exactly, without spaces. Prefer, in this order, the value labelled "Transaction ID", "Transaction no.", "Trx. ID", "លេខកូដប្រតិបត្តិការ", "Reference #", "Reference number", "Reference No.", "លេខយោង", then "External transaction ref." or "លេខយោងប្រតិបត្តិការខាងក្រៅ", then "Hash". Never use an account number, phone number, date or amount. null if none is visible.
- "recipient_name": the name of the person or merchant who RECEIVED the money (e.g. "To SOUR BANDITH", "Transferred to BANDITH SOUR", "Recipient Name"), exactly as shown. Never the sender ("From", "From account"). null if not visible.

Copy digits and letters exactly as shown (Khmer digits ០-៩ become 0-9). Do not guess.`;

// Configured AIs that have a key, in order.
export function receiptChain(env) {
  return String(env.AI_RECEIPT_CHAIN || DEFAULT_CHAIN).split(',').map(s => s.trim()).filter(Boolean).flatMap(entry => {
    const [name, ...rest] = entry.split(':');
    const model = rest.join(':').trim();
    try {
      const provider = getProvider(normalizeProvider(name));
      if (provider.keyName && !String(env[provider.keyName] || '').trim()) return [];
      return model && provider.modelPattern.test(model) ? [{ provider, model }] : [];
    } catch { return []; }
  });
}

// Bytes -> base64 without blowing the call stack on large images.
function toBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

// The JSON object in a reply (tolerates code fences or text around it).
function parseReading(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  for (const candidate of [t, (/\{[\s\S]*\}/.exec(t) || [])[0]]) {
    try { const v = JSON.parse(candidate); if (v && typeof v === 'object' && 'is_receipt' in v) return v; } catch { /* next */ }
  }
  return null;
}

// -> { reading: { is_receipt, amount, currency, transaction_id, recipient_name, read_by } | null, attempts: [..] }
export async function readReceipt(env, bytes, mimeType = 'image/jpeg') {
  const attempts = [];
  const size = bytes?.byteLength ?? 0;
  if (!size || size > MAX_IMAGE_BYTES) return { reading: null, attempts: [`image size ${size} bytes not readable`] };
  const images = [{ mimeType: /^image\/(png|jpeg|webp|gif)$/.test(mimeType) ? mimeType : 'image/jpeg', data: toBase64(bytes) }];
  for (const { provider, model } of receiptChain(env)) {
    try {
      const res = await provider.generate(env, {
        agent: 'receipt_reader', systemPrompt: PROMPT, model, images, effort: 'low',
        maxOutputTokens: 8192, // room for thinking models
        messages: [{ role: 'user', content: 'Read this transfer receipt and reply with the JSON object.' }],
      });
      const v = parseReading(res.content);
      if (!v) throw new Error('reply was not the expected JSON');
      return {
        reading: {
          is_receipt: Boolean(v.is_receipt),
          amount: typeof v.amount === 'number' || /^-?[\d.,]+$/.test(String(v.amount ?? '')) ? Math.abs(Number(String(v.amount).replace(/,/g, ''))) || null : null,
          currency: v.currency ? clamp(String(v.currency).toUpperCase(), 10) : null,
          transaction_id: v.transaction_id ? clamp(String(v.transaction_id).replace(/\s+/g, ''), 191) : null,
          recipient_name: v.recipient_name ? clamp(String(v.recipient_name), 191) : null,
          read_by: `${provider.name}:${res.model || model}`.slice(0, 60),
        },
        attempts,
      };
    } catch (e) {
      // Limit reached, error, timeout or unusable answer: the next AI tries.
      attempts.push(`${provider.name}: ${clamp(String(e?.message || e), 160)}`);
      console.error('receipt reading failed', provider.name, String(e?.message || e));
    }
  }
  return { reading: null, attempts };
}
