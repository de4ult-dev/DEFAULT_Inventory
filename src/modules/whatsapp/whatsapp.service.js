// src/modules/whatsapp/whatsapp.service.js
// منطق شات الواتساب للعملاء: مطابقة الرقم، تجهيز رد الرصيد، والإرسال عبر Meta Cloud API
const crypto = require('crypto');
const Customer = require('../customers/customer');

// رسايل اتعالجت قبل كده (ميتا بتعيد إرسال الـ webhook أحيانًا)
const processedMessageIds = new Set();
const MAX_REMEMBERED_IDS = 5000;

// ================= تطبيع أرقام الهواتف =================
// wa_id من واتساب بيوصل أرقام بس من غير + أو مسافات، مثال: 244923456789 (أنغولا) أو 201012345678 (مصر)
// الأرقام في قاعدة البيانات ممكن تتخزن بأي صيغة (+, 00, مسافات, صفر محلي)
function normalizePhone(input) {
  if (!input) return '';
  let digits = String(input).replace(/\D/g, '');
  while (digits.startsWith('00')) digits = digits.slice(2);
  return digits;
}

function stripCountryCode(digits) {
  if (digits.startsWith('244') && digits.length > 9) return digits.slice(3); // أنغولا
  if (digits.startsWith('20') && digits.length > 10) return digits.slice(2); // مصر
  return digits;
}

function phonesMatch(stored, waId) {
  const a = normalizePhone(stored);
  const b = normalizePhone(waId);
  if (!a || !b) return false;
  if (a === b) return true;
  // مقارنة بالجزء المحلي بعد شيل كود الدولة والأصفار اللي في الأول
  const localA = stripCountryCode(a).replace(/^0+/, '');
  const localB = stripCountryCode(b).replace(/^0+/, '');
  return localA.length >= 8 && localA === localB;
}

// ================= مطابقة العميل برقم الواتساب =================
// بيرجع: { customer } أو { notFound: true } أو { ambiguous: true, count }
async function findCustomerByWaId(waId) {
  const candidates = await Customer.find({
    isActive: true,
    $or: [{ phone: { $ne: '' } }, { whatsapp: { $ne: '' } }],
  })
    .select('name phone whatsapp balances')
    .lean();

  const matches = candidates.filter(
    (c) => phonesMatch(c.phone, waId) || phonesMatch(c.whatsapp, waId)
  );

  if (matches.length === 1) return { customer: matches[0] };
  if (matches.length > 1) return { ambiguous: true, count: matches.length };
  return { notFound: true };
}

// ================= نص الرد =================
function formatMoney(amount) {
  const n = Math.round((Number(amount) || 0) * 100) / 100;
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

function buildBalanceReply(customer) {
  const usd = Number(customer.balances?.usd) || 0;
  const kz = Number(customer.balances?.kz) || 0;
  const name = customer.name || '';

  if (usd === 0 && kz === 0) {
    return `أهلًا ${name} 👋\nرصيدك الحالي: مفيش عليك حاجة ✅`;
  }
  return `أهلًا ${name} 👋\nرصيدك الحالي: عليك ${formatMoney(usd)} دولار و${formatMoney(kz)} كوانزا`;
}

const NOT_LINKED_REPLY =
  'رقمك ده مش مربوط بحساب عميل عندنا 🤔\nلو بتشتري منا، تواصل مع الإدارة عشان نربط رقمك بحسابك.';

// ================= الإرسال عبر Meta Cloud API =================
async function sendWhatsAppText(toWaId, text) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    console.error('[WhatsApp] ناقص WHATSAPP_TOKEN أو WHATSAPP_PHONE_NUMBER_ID في .env');
    return;
  }
  const url = `https://graph.facebook.com/v22.0/${phoneNumberId}/messages`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: toWaId,
      type: 'text',
      text: { body: text },
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error(`[WhatsApp] فشل الإرسال (${res.status}): ${errText}`);
  }
}

// ================= التحقق من توقيع ميتا =================
function isValidSignature(rawBody, signatureHeader) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) return false;
  if (!rawBody || !signatureHeader) return false;
  const expected =
    'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ================= استقبال الرسايل =================
async function handleWebhookBody(body) {
  const entries = body?.entry || [];
  for (const entry of entries) {
    const changes = entry?.changes || [];
    for (const change of changes) {
      const messages = change?.value?.messages || [];
      for (const message of messages) {
        await handleSingleMessage(message);
      }
    }
  }
}

async function handleSingleMessage(message) {
  const messageId = message?.id;
  const fromWaId = message?.from;
  if (!fromWaId) return;

  // منع التكرار لو ميتا أعادت الإرسال
  if (messageId) {
    if (processedMessageIds.has(messageId)) return;
    if (processedMessageIds.size >= MAX_REMEMBERED_IDS) {
      processedMessageIds.delete(processedMessageIds.values().next().value);
    }
    processedMessageIds.add(messageId);
  }

  // خطوة 1: أي رسالة من العميل نرد عليها برصيده
  const result = await findCustomerByWaId(fromWaId);
  if (result.customer) {
    await sendWhatsAppText(fromWaId, buildBalanceReply(result.customer));
  } else if (result.ambiguous) {
    console.warn(`[WhatsApp] رقم مكرر على أكتر من عميل (${result.count}): wa_id=${fromWaId}`);
    await sendWhatsAppText(fromWaId, NOT_LINKED_REPLY);
  } else {
    await sendWhatsAppText(fromWaId, NOT_LINKED_REPLY);
  }
}

module.exports = {
  normalizePhone,
  phonesMatch,
  findCustomerByWaId,
  buildBalanceReply,
  sendWhatsAppText,
  isValidSignature,
  handleWebhookBody,
};
