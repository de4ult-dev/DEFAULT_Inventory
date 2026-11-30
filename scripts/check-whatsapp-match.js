// scripts/check-whatsapp-match.js
// تجربة مطابقة رقم واتساب بالعملاء من غير ما تحتاج ميتا
// التشغيل: node scripts/check-whatsapp-match.js 244923456789
require('dotenv').config();
const mongoose = require('mongoose');
const Customer = require('../src/modules/customers/customer');
const {
  normalizePhone,
  findCustomerByWaId,
  buildBalanceReply,
} = require('../src/modules/whatsapp/whatsapp.service');

async function main() {
  const waId = process.argv[2] || '';
  if (!waId) {
    console.log('لازم تبعت رقم: node scripts/check-whatsapp-match.js 244923456789');
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGO_URI);
  console.log('MongoDB connected.');

  // عرض كل أرقام العملاء وصيغتها بعد التطبيع (عشان تلاقي التكرارات)
  const customers = await Customer.find({
    $or: [{ phone: { $ne: '' } }, { whatsapp: { $ne: '' } }],
  })
    .select('name phone whatsapp isActive')
    .lean();

  console.log('\nأرقام العملاء بعد التطبيع:');
  for (const c of customers) {
    console.log(
      `  - ${c.name} | phone: "${c.phone || ''}" -> ${normalizePhone(c.phone) || '(فاضي)'}` +
        ` | whatsapp: "${c.whatsapp || ''}" -> ${normalizePhone(c.whatsapp) || '(فاضي)'}` +
        (c.isActive ? '' : ' | (غير نشط)')
    );
  }

  console.log(`\nالمطابقة للرقم الوارد: ${waId} (بعد التطبيع: ${normalizePhone(waId)})`);
  const result = await findCustomerByWaId(waId);
  if (result.customer) {
    console.log('\nالرد اللي العميل هيشوفه:');
    console.log(buildBalanceReply(result.customer));
  } else if (result.ambiguous) {
    console.log(`\n⚠️ الرقم مكرر على ${result.count} عميل - العميل هيجيله رد "الرقم مش مربوط"`);
  } else {
    console.log('\n❌ مفيش عميل بالرقم ده - العميل هيجيله رد "الرقم مش مربوط"');
  }

  await mongoose.disconnect();
  console.log('\nMongoDB disconnected.');
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
