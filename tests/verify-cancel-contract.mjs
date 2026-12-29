#!/usr/bin/env node
/**
 * Standalone verification script for the prompt-scoped cancel API contract.
 *
 * Sends a synthetic cancel request for an all-zero UUID against a loopback
 * Station/Comfy endpoint and verifies that the endpoint responds with HTTP 200
 * and strictly `{ cancelled: false }`.
 *
 * Usage:
 *   node tests/verify-cancel-contract.mjs
 *   COMFY_URL=http://127.0.0.1:8188 node tests/verify-cancel-contract.mjs
 */

const SYNTHETIC_PROMPT_ID = "00000000-0000-0000-0000-000000000000";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const rawBaseUrl = process.env.COMFY_URL ?? "http://127.0.0.1:8188";

let baseUrl;
try {
  baseUrl = new URL(rawBaseUrl);
} catch (err) {
  console.error(`FAIL: Invalid COMFY_URL "${rawBaseUrl}": ${err.message}`);
  process.exit(1);
}

if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") {
  console.error(
    `FAIL: Refusing non-HTTP(S) protocol "${baseUrl.protocol}" in COMFY_URL "${rawBaseUrl}".`,
  );
  process.exit(1);
}

if (!LOOPBACK_HOSTS.has(baseUrl.hostname)) {
  console.error(
    `FAIL: Refusing non-loopback host "${baseUrl.hostname}" in COMFY_URL "${rawBaseUrl}".`,
  );
  process.exit(1);
}

const targetUrl = new URL(`/api/jobs/${SYNTHETIC_PROMPT_ID}/cancel`, baseUrl);

let response;
try {
  response = await fetch(targetUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
} catch (err) {
  console.error(`FAIL: Request to ${targetUrl.href} failed: ${err.message}`);
  process.exit(1);
}

const rawBody = await response.text();

if (response.status !== 200) {
  console.error(
    `FAIL: Expected HTTP 200 from ${targetUrl.href}, got ${response.status}. Body: ${rawBody}`,
  );
  process.exit(1);
}

let payload;
try {
  payload = JSON.parse(rawBody);
} catch (err) {
  console.error(
    `FAIL: Expected valid JSON from ${targetUrl.href}, got parse error: ${err.message}. Body: ${rawBody}`,
  );
  process.exit(1);
}

if (
  payload === null ||
  typeof payload !== "object" ||
  Array.isArray(payload) ||
  payload.cancelled !== false
) {
  console.error(
    `FAIL: Expected JSON body { "cancelled": false } from ${targetUrl.href}, got: ${rawBody}`,
  );
  process.exit(1);
}

console.log(
  `PASS: POST ${targetUrl.href} returned HTTP 200 with { cancelled: false }.`,
);
