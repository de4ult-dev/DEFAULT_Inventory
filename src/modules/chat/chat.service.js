const base = require('./chat.intents');
const batch2 = require('./chat.intents.batch2');
const batch3 = require('./chat.intents.batch3');
const batch4 = require('./chat.intents.batch4');
const batch5 = require('./chat.intents.batch5');

const context = require('./chat.context');

const { normalize, detectLang } = base;
// To add another batch of phrases: create a file like chat.intents.batch2.js and add it here
const intents = [...base.intents, ...batch2.intents, ...batch3.intents, ...batch4.intents, ...batch5.intents];

const NO_ACCESS = {
    ar: 'الجملة دي مش متاحة لحسابك.',
    en: 'This question is not available for your account.',
};

function examplesFor(role, lang) {
    return intents
        .filter((i) => i.roles.includes(role))
        .map((i) => i.examples[0][lang])
        .slice(0, 8);
}

function findIntent(normalized) {
    let best = null;
    for (const intent of intents) {
        if (intent.patterns.some((p) => p.test(normalized))) {
            if (!best || intent.priority > best.priority) best = intent;
        }
    }
    return best;
}

async function handleMessage(text, tenant) {
    const lang = detectLang(text);

    // Short follow-ups ("وفواتيره", "سعره") are rewritten with the last customer/product of this user
    const followUp = context.resolveFollowUp(text, tenant.userId, lang);
    const effectiveText = followUp || text;
    const normalized = normalize(effectiveText);
    const intent = findIntent(normalized);

    if (!intent) {
        const close = context.suggest(text, intents, tenant.role, lang);
        const shown = close.length ? close : examplesFor(tenant.role, lang);
        const list = shown.map((e) => `- ${e}`).join('\n');
        const head =
            lang === 'ar'
                ? close.length
                    ? 'مش فاهم بالظبط، تقصد واحدة من دي؟'
                    : 'مش فاهم، جرب واحدة من دي:'
                : close.length
                  ? 'I did not quite get that. Did you mean one of these?'
                  : 'I did not understand. Try one of these:';
        return { intent: null, lang, reply: `${head}\n${list}` };
    }

    if (!intent.roles.includes(tenant.role)) {
        return { intent: null, lang, reply: NO_ACCESS[lang] };
    }

    try {
        const data = await intent.run({ text: effectiveText, normalized, tenant, lang });
        context.remember(tenant.userId, data);
        return { intent: intent.id, lang, reply: intent.reply(data, lang), data };
    } catch (err) {
        console.error(`[chat] ${intent.id} failed:`, err.message);
        return {
            intent: intent.id,
            lang,
            reply: lang === 'ar' ? 'حصلت مشكلة وأنا بجيب البيانات دي.' : 'Something went wrong while loading that data.',
        };
    }
}

// May this role ask this intent? Used when an old saved conversation is read back after a role change.
function intentAllows(intentId, role) {
    const found = intents.find((i) => i.id === intentId);
    return !found || found.roles.includes(role);
}

module.exports = { handleMessage, examplesFor, intentAllows };
