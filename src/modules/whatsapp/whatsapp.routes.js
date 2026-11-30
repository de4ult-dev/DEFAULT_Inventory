// src/modules/whatsapp/whatsapp.routes.js
// Webhook الخاص بـ Meta WhatsApp Cloud API
// مهم: السطر ده لازم يتضاف في app.js عشان التحقق من التوقيع يشتغل:
// app.use(express.json({ limit: '10mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
const express = require('express');
const whatsappService = require('./whatsapp.service');

const router = express.Router();

// ميتا بتنده على GET مرة واحدة عشان تتأكد إن الرابط بتاعك
router.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    console.log('[WhatsApp] تم التحقق من الـ webhook ✅');
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// الرسايل الواردة من العملاء
router.post('/webhook', (req, res) => {
  if (!process.env.WHATSAPP_APP_SECRET) {
    console.error('[WhatsApp] WHATSAPP_APP_SECRET مش موجود في .env - الـ webhook متوقف');
    return res.sendStatus(503);
  }

  const signature = req.get('X-Hub-Signature-256') || '';
  if (!whatsappService.isValidSignature(req.rawBody, signature)) {
    console.warn('[WhatsApp] توقيع غير صحيح - تم رفض الطلب');
    return res.sendStatus(401);
  }

  // رد سريع على ميتا (لازم 200 خلال ثواني) والمعالجة بتكمل بعده
  res.sendStatus(200);

  setImmediate(() => {
    whatsappService
      .handleWebhookBody(req.body)
      .catch((err) => console.error('[WhatsApp] خطأ أثناء معالجة رسالة:', err));
  });
});

module.exports = router;
