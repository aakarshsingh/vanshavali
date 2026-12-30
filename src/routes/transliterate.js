const express = require('express');
const router = express.Router({ mergeParams: true });
const Anthropic = require('@anthropic-ai/sdk');
const { requireEditAccess } = require('../middleware/passcode');
const { transliterateLimiter } = require('../middleware/rate-limit');
const { transliterateSchema, validateBody } = require('../validation/schemas');

const SYSTEM_PROMPT =
  'You are a transliteration assistant. Return only a JSON array of 3-5 Devanagari script transliterations for the given name. No explanation.';
const REQUEST_TIMEOUT_MS = 8000;
const CACHE_MAX_ENTRIES = 500;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const GENERIC_ERROR = 'Transliteration service unavailable';

let singletonClient = null;
let singletonApiKey = null;
const cache = new Map();

function getAnthropicClient() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  if (!singletonClient || singletonApiKey !== apiKey) {
    singletonClient = new Anthropic({
      apiKey,
      timeout: REQUEST_TIMEOUT_MS,
      maxRetries: 0,
    });
    singletonApiKey = apiKey;
  }
  return singletonClient;
}

function normalizeCacheKey(text) {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function readCache(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  // Refresh LRU order
  cache.delete(key);
  cache.set(key, entry);
  return entry.options;
}

function writeCache(key, options) {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, { options, expiresAt: Date.now() + CACHE_TTL_MS });
}

function parseOptions(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let s = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = s.indexOf('[');
  const b = s.lastIndexOf(']');
  if (a !== -1 && b > a) s = s.slice(a, b + 1);
  try {
    const arr = JSON.parse(s);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : null;
  } catch {
    return null;
  }
}

router.post(
  '/',
  transliterateLimiter,
  requireEditAccess,
  validateBody(transliterateSchema),
  async (req, res) => {
    const text = req.validatedBody.text;
    const key = normalizeCacheKey(text);
    const cached = readCache(key);
    if (cached) {
      return res.json({ options: cached });
    }

    const client = getAnthropicClient();
    if (!client) {
      console.error('POST /transliterate: API key missing');
      return res.status(503).json({ error: GENERIC_ERROR });
    }

    try {
      const response = await client.messages.create({
        model: 'claude-haiku-5-5',
        max_tokens: 1024,
        output_config: { effort: 'low' },
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: text }],
      });
      const textBlock = response && response.content && response.content.find((b) => b.type === 'text');
      const raw = textBlock && textBlock.text;
      const options = parseOptions(raw);
      if (!options || options.length === 0) {
        console.error('POST /transliterate: unparseable response');
        return res.status(503).json({ error: GENERIC_ERROR });
      }
      writeCache(key, options);
      return res.json({ options });
    } catch (err) {
      console.error('POST /transliterate error:', err.status || 'upstream');
      return res.status(503).json({ error: GENERIC_ERROR });
    }
  }
);

module.exports = router;
module.exports.parseOptions = parseOptions;
module.exports._clearCache = () => cache.clear();
