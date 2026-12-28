/**
 * Aura Sanctuary — 原生零依赖 WebPush 模块 (RFC 8291 / RFC 8188 / VAPID ES256)
 * 仅使用 Node.js 18+ 内置 node:crypto / node:https，无需任何第三方推送通道或 npm 包。
 */
'use strict';

const crypto = require('node:crypto');
const https = require('node:https');
const http = require('node:http');

function b64urlEncode(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function b64urlDecode(str) {
  const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  return Buffer.from(s + pad, 'base64');
}

function hkdfExtractAndExpand(salt, ikm, info, length) {
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  const blocks = [];
  let prev = Buffer.alloc(0);
  let total = 0;
  let counter = 1;
  while (total < length) {
    const h = crypto.createHmac('sha256', prk);
    h.update(prev);
    h.update(info);
    h.update(Buffer.from([counter]));
    prev = h.digest();
    blocks.push(prev);
    total += prev.length;
    counter += 1;
  }
  return Buffer.concat(blocks).subarray(0, length);
}

function generateVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    publicKey: b64urlEncode(ecdh.getPublicKey(null, 'uncompressed')),
    privateKey: b64urlEncode(ecdh.getPrivateKey()),
  };
}

function makeVapidPrivateKeyObject(vapidPublicB64, vapidPrivateB64) {
  const pub = b64urlDecode(vapidPublicB64);
  const priv = b64urlDecode(vapidPrivateB64);
  if (pub.length !== 65 || pub[0] !== 0x04 || priv.length !== 32) {
    throw new Error('Invalid VAPID key format');
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: b64urlEncode(pub.subarray(1, 33)),
    y: b64urlEncode(pub.subarray(33, 65)),
    d: b64urlEncode(priv),
  };
  return crypto.createPrivateKey({ key: jwk, format: 'jwk' });
}

function createVapidAuthHeader(endpoint, subject, vapidKeys) {
  const u = new URL(endpoint);
  const audience = `${u.protocol}//${u.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const header = b64urlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64urlEncode(JSON.stringify({ aud: audience, exp, sub: subject }));
  const signingInput = `${header}.${payload}`;
  const privKeyObj = makeVapidPrivateKeyObject(vapidKeys.publicKey, vapidKeys.privateKey);
  const sig = crypto.sign('sha256', Buffer.from(signingInput), {
    key: privKeyObj,
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${signingInput}.${b64urlEncode(sig)}, k=${vapidKeys.publicKey}`;
}

function encryptPayload(subscription, payloadObj) {
  const uaPublic = b64urlDecode(subscription?.keys?.p256dh);
  const authSecret = b64urlDecode(subscription?.keys?.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) {
    throw new Error('Invalid push subscription keys');
  }

  const plaintext = Buffer.from(
    typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj),
    'utf8'
  );

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(null, 'uncompressed');
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = hkdfExtractAndExpand(authSecret, ecdhSecret, keyInfo, 32);

  const salt = crypto.randomBytes(16);
  const cekInfo = Buffer.from('Content-Encoding: aes128gcm\0', 'utf8');
  const nonceInfo = Buffer.from('Content-Encoding: nonce\0', 'utf8');
  const cek = hkdfExtractAndExpand(salt, ikm, cekInfo, 16);
  const nonce = hkdfExtractAndExpand(salt, ikm, nonceInfo, 12);

  const recordPlaintext = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([
    cipher.update(recordPlaintext),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, encrypted]);
}

function sendWebPush(subscription, payloadObj, vapidKeys, options = {}) {
  const subject = options.subject || 'mailto:admin@gtworkout.top';
  const ttl = Number.isFinite(options.ttl) ? options.ttl : 86400;
  const urgency = options.urgency || 'high';

  const body = encryptPayload(subscription, payloadObj);
  const authorization = createVapidAuthHeader(subscription.endpoint, subject, vapidKeys);
  const u = new URL(subscription.endpoint);
  const transport = u.protocol === 'http:' ? http : https;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      u,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          'Content-Length': body.length,
          TTL: String(ttl),
          Urgency: urgency,
          Authorization: authorization,
        },
        timeout: 12000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode || 0;
          resolve({ status, ok: status >= 200 && status < 300, body: text });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('WebPush request timed out')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

module.exports = {
  b64urlEncode,
  b64urlDecode,
  generateVapidKeys,
  sendWebPush,
};
