const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const https = require('https');

const port = process.env.PORT || 3000;
const publicDir = path.join(__dirname, 'public');

function loadEnvFile() {
  const envFilePath = path.join(__dirname, '.env');
  if (!fs.existsSync(envFilePath)) {
    return {};
  }

  return fs.readFileSync(envFilePath, 'utf8')
    .split(/\r?\n/)
    .reduce((acc, line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        return acc;
      }

      const separatorIndex = trimmed.indexOf('=');
      if (separatorIndex === -1) {
        return acc;
      }

      const key = trimmed.slice(0, separatorIndex).trim();
      const value = trimmed.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, '');
      acc[key] = value;
      return acc;
    }, {});
}

const envFile = loadEnvFile();
const botToken = process.env.TELEGRAM_BOT_TOKEN || envFile.TELEGRAM_BOT_TOKEN || '';
const chatId = process.env.TELEGRAM_CHAT_ID || envFile.TELEGRAM_CHAT_ID || '';
let resolvedChatId = chatId;

function getContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html': return 'text/html; charset=utf-8';
    case '.css': return 'text/css; charset=utf-8';
    case '.js': return 'application/javascript; charset=utf-8';
    case '.json': return 'application/json; charset=utf-8';
    case '.svg': return 'image/svg+xml';
    case '.png': return 'image/png';
    case '.jpg': return 'image/jpeg';
    default: return 'application/octet-stream';
  }
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function getTelegramUpdates() {
  return new Promise((resolve) => {
    if (!botToken || botToken.includes('your_bot_token')) {
      resolve([]);
      return;
    }

    const options = {
      hostname: 'api.telegram.org',
      path: `/bot${botToken}/getUpdates`,
      method: 'GET'
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(Array.isArray(parsed.result) ? parsed.result : []);
        } catch {
          resolve([]);
        }
      });
    });

    req.on('error', () => {
      resolve([]);
    });

    req.end();
  });
}

async function resolveChatId() {
  if (resolvedChatId) {
    return resolvedChatId;
  }

  if (!botToken || botToken.includes('your_bot_token')) {
    return '';
  }

  const updates = await getTelegramUpdates();
  for (const update of updates.slice().reverse()) {
    const chat = update.message?.chat || update.edited_message?.chat || update.callback_query?.message?.chat || update.my_chat_member?.chat;
    if (chat?.id) {
      resolvedChatId = String(chat.id);
      return resolvedChatId;
    }
  }

  return '';
}

async function sendToTelegram(message, targetChatId = '') {
  const effectiveChatId = targetChatId || resolvedChatId || chatId || await resolveChatId();

  if (!botToken || !effectiveChatId || botToken.includes('your_bot_token')) {
    return { ok: false, reason: 'Telegram credentials are not configured.' };
  }

  const payload = JSON.stringify({ chat_id: effectiveChatId, text: message, parse_mode: 'HTML' });
  const options = {
    hostname: 'api.telegram.org',
    path: `/bot${botToken}/sendMessage`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    }
  };

  return new Promise((resolve) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(parsed);
        } catch {
          resolve({ ok: false, error: data });
        }
      });
    });

    req.on('error', (error) => {
      resolve({ ok: false, error: error.message });
    });

    req.write(payload);
    req.end();
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS' && reqUrl.pathname.startsWith('/api/')) {
    setCorsHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/api/order') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const order = JSON.parse(body);
        const lines = [
          '<b>New order received</b>',
          `Customer: ${order.customerName}`,
          `Phone: ${order.phone}`,
          `Address: ${order.address}`,
          `Delivery: ${order.pickupType}`,
          `Payment: ${order.paymentMethod || 'Cash'}`,
          `Items: ${(Array.isArray(order.items) ? order.items : []).map(item => `${item.name || 'Item'} x${item.quantity}`).join(', ') || 'No items'}`,
          `Total: ${order.total}`,
          `Comment: ${order.comment || 'No comment'}`
        ];

        const message = lines.join('\n');
        const targetChatId = await resolveChatId();
        const telegramResult = await sendToTelegram(message, targetChatId);
        const telegramConfigured = Boolean(botToken && (resolvedChatId || chatId || targetChatId) && !botToken.includes('your_bot_token'));
        const orderId = `MO-${Date.now().toString(36).toUpperCase()}`;

        setCorsHeaders(res);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, telegram: telegramResult, telegramConfigured, orderId }));
      } catch (error) {
        setCorsHeaders(res);
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: error.message }));
      }
    });
    return;
  }

  if (req.method === 'GET' && reqUrl.pathname === '/healthz') {
    setCorsHeaders(res);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'GET' && reqUrl.pathname === '/api/telegram-test') {
    (async () => {
      const targetChatId = await resolveChatId();
      const telegramResult = await sendToTelegram('Telegram test message from Moona storefront.', targetChatId);
      const telegramConfigured = Boolean(botToken && (resolvedChatId || chatId || targetChatId) && !botToken.includes('your_bot_token'));
      setCorsHeaders(res);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: telegramConfigured ? telegramResult.ok : false, telegramConfigured, chatId: targetChatId || null, telegram: telegramResult }));
    })();
    return;
  }

  if (req.method === 'GET' && reqUrl.pathname === '/api/telegram-chat-id') {
    (async () => {
      const targetChatId = await resolveChatId();
      setCorsHeaders(res);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: Boolean(targetChatId), chatId: targetChatId || null }));
    })();
    return;
  }

  let safePath = reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname;
  if (!safePath.includes('.')) {
    safePath = `${safePath}.html`;
  }

  const filePath = path.join(publicDir, decodeURIComponent(safePath));

  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    res.writeHead(200, { 'Content-Type': getContentType(filePath) });
    res.end(data);
  });
});

server.listen(port, async () => {
  const initialChatId = await resolveChatId();
  const telegramConfigured = Boolean(botToken && (initialChatId || chatId) && !botToken.includes('your_bot_token'));
  console.log(`Server is running on http://localhost:${port}`);
  console.log(`Telegram: ${telegramConfigured ? 'configured and ready' : 'not configured yet'}`);
  if (initialChatId) {
    console.log(`Telegram chat ID: ${initialChatId}`);
  }
});
