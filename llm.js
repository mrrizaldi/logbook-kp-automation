/**
 * llm.js — one Sumopod chat-completions helper, shared by kegiatan + laporan.
 *
 * Replaces the Claude CLI spawnSync path: ~/.nvm was deleted, so both
 * ~/.nvm/.../claude and ~/.nvm/.../codex are dead paths.
 *
 * Key comes from process.env.SUMOPOD_API_KEY (see /etc/sumopod.env) — never
 * from the repo .env.
 */
'use strict';

const URL_CHAT = 'https://ai.sumopod.com/v1/chat/completions';
// Default = kegiatan harian (jawaban pendek). generate-laporan.js meminta
// model lain lewat opsi `model`, jangan tambah konstanta kedua di sini.
const MODEL    = 'MiniMax-M2.7-highspeed';
const TIMEOUT  = 120000;

const log = (...a) => process.stderr.write(a.join(' ') + '\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * @param {{system?: string, user: string, maxTokens?: number, model?: string}} opts
 * @returns {Promise<object>} the parsed JSON object the model returned
 */
async function askJson({ system, user, maxTokens = 2000, model = MODEL }) {
  const key = process.env.SUMOPOD_API_KEY;
  if (!key) throw new Error('SUMOPOD_API_KEY tidak ada di environment');

  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: user });

  const payload = {
    model,
    messages,
    // Reasoning tokens are billed against max_tokens, so a small ceiling
    // truncates the answer before it starts. 2000 is the floor, not a target.
    max_tokens: maxTokens,
    // json_object only. json_schema returns 200 with valid JSON that quietly
    // ignores the schema, so the shape is validated by the caller instead.
    response_format: { type: 'json_object' },
  };

  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), TIMEOUT);
      let res;
      try {
        res = await fetch(URL_CHAT, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: ac.signal,
        });
      } finally { clearTimeout(timer); }

      const text = await res.text();
      if (res.status === 429 || res.status >= 500) {
        throw Object.assign(new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`), { retryable: true });
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);

      const envelope = JSON.parse(text);
      const choice = envelope.choices?.[0];
      if (!choice) throw new Error(`Respons tanpa choices: ${text.slice(0, 300)}`);
      if (choice.finish_reason === 'length') {
        throw new Error(`Jawaban terpotong (finish_reason=length, max_tokens=${maxTokens})`);
      }
      const content = (choice.message?.content || '').trim();
      if (!content) throw new Error('Jawaban kosong');

      log(`  llm: ${model} finish=${choice.finish_reason} `
          + `tokens=${envelope.usage?.total_tokens ?? '?'} chars=${content.length}`);
      // MiniMax wraps its answer in a ```json fence even under
      // response_format json_object, so strip it before parsing. Harmless for
      // models that do not fence.
      const bare = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      try {
        return JSON.parse(bare);
      } catch {
        throw new Error(`Bukan JSON valid: ${bare.slice(0, 300)}`);
      }
    } catch (e) {
      const retryable = e.retryable || e.name === 'AbortError' || e.cause;
      lastErr = e;
      if (attempt === 1 && retryable) {
        log(`  llm: percobaan 1 gagal (${e.message}), ulang sekali`);
        await sleep(2000);
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr;
}

module.exports = { askJson, MODEL };
