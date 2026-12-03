// An amount written out in words, for the line under the totals on a printed document.
// The currency is never converted and never summed: each currency gets its own line, in its own words.

const EN_ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
    'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const EN_SCALE = ['', ' thousand', ' million', ' billion', ' trillion'];

function enUnder1000(n) {
    const parts = [];
    if (n >= 100) {
        parts.push(`${EN_ONES[Math.floor(n / 100)]} hundred`);
        n %= 100;
    }
    if (n >= 20) {
        const t = EN_TENS[Math.floor(n / 10)];
        const u = n % 10;
        parts.push(u ? `${t}-${EN_ONES[u]}` : t);
    } else if (n > 0) {
        parts.push(EN_ONES[n]);
    }
    return parts.join(' ');
}

function enNumber(n) {
    if (n === 0) return 'zero';
    const groups = [];
    let rest = n;
    let i = 0;
    while (rest > 0) {
        const g = rest % 1000;
        if (g) groups.unshift(`${enUnder1000(g)}${EN_SCALE[i]}`);
        rest = Math.floor(rest / 1000);
        i += 1;
    }
    return groups.join(' ');
}

const AR_ONES = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'];
const AR_TEENS = ['عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const AR_TENS = { 2: 'عشرون', 3: 'ثلاثون', 4: 'أربعون', 5: 'خمسون', 6: 'ستون', 7: 'سبعون', 8: 'ثمانون', 9: 'تسعون' };
const AR_HUNDREDS = { 1: 'مئة', 2: 'مئتان', 3: 'ثلاثمئة', 4: 'أربعمئة', 5: 'خمسمئة', 6: 'ستمئة', 7: 'سبعمئة', 8: 'ثمانمئة', 9: 'تسعمئة' };
// واحد، اثنان، 3-10 جمع، 11 فأكثر مفرد منصوب
const AR_SCALE = [
    { one: 'ألف', two: 'ألفا', few: 'آلاف', many: 'ألفاً' },
    { one: 'مليون', two: 'مليونا', few: 'ملايين', many: 'مليوناً' },
    { one: 'مليار', two: 'مليارا', few: 'مليارات', many: 'ملياراً' },
];

function arUnder1000(n) {
    const parts = [];
    if (n >= 100) {
        parts.push(AR_HUNDREDS[Math.floor(n / 100)]);
        n %= 100;
    }
    if (n >= 20) {
        const t = Math.floor(n / 10);
        const u = n % 10;
        parts.push(u ? `${AR_ONES[u]} و${AR_TENS[t]}` : AR_TENS[t]);
    } else if (n >= 10) {
        parts.push(AR_TEENS[n - 10]);
    } else if (n > 0) {
        parts.push(AR_ONES[n]);
    }
    return parts.join(' و');
}

function arNumber(n) {
    if (n === 0) return 'صفر';
    const parts = [];
    const groups = [];
    let rest = n;
    while (rest > 0) {
        groups.push(rest % 1000);
        rest = Math.floor(rest / 1000);
    }
    for (let i = groups.length - 1; i >= 0; i -= 1) {
        const g = groups[i];
        if (!g) continue;
        if (i === 0) { parts.push(arUnder1000(g)); continue; }
        const scale = AR_SCALE[i - 1];
        if (!scale) { parts.push(arUnder1000(g)); continue; }
        if (g === 1) parts.push(scale.one);
        else if (g === 2) parts.push(scale.two);
        else if (g <= 10) parts.push(`${arUnder1000(g)} ${scale.few}`);
        // مئتان drops its ن when something follows it: مئتا ألف
        else parts.push(`${arUnder1000(g).replace(/مئتان$/, 'مئتا')} ${scale.many}`);
    }
    return parts.join(' و');
}

// How a currency name follows a count: one, two, three to ten, and eleven and above.
const CURRENCIES = {
    USD: {
        en: { one: 'US dollar', many: 'US dollars', centOne: 'cent', centMany: 'cents' },
        ar: { one: 'دولار أمريكي', two: 'دولاران أمريكيان', few: 'دولارات أمريكية', many: 'دولاراً أمريكياً', subOne: 'سنت', subTwo: 'سنتان', subFew: 'سنتات', subMany: 'سنتاً' },
    },
    Kz: {
        en: { one: 'kwanza', many: 'kwanzas', centOne: 'cêntimo', centMany: 'cêntimos' },
        ar: { one: 'كوانزا', two: 'كوانزان', few: 'كوانزات', many: 'كوانزا', subOne: 'سنتيمو', subTwo: 'سنتيموان', subFew: 'سنتيموات', subMany: 'سنتيماً' },
    },
};

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// The currency name follows the last two digits, the way Arabic counts a noun: 3 to 10 take the plural,
// 11 to 99 the accusative singular, and a round hundred, thousand or million the plain singular.
function arWithUnit(n, words, one, two, few, many) {
    if (n === 0) return `صفر ${one}`;
    if (n === 1) return `${one} واحد`;
    if (n === 2) return two;
    const r = n % 100;
    // مئتان drops its ن when the currency name follows it: مئتا دولار
    const w = r === 0 || r === 1 || r === 2 ? words.replace(/مئتان$/, 'مئتا') : words;
    if (r === 0) return `${w} ${one}`;
    if (r === 1 || r === 2) return `${w} ${one}`;
    if (r <= 10) return `${words} ${few}`;
    return `${words} ${many}`;
}

/**
 * The amount in words, in English or Arabic, for one currency.
 * amountInWords(1250.5, 'USD', 'en') -> 'One thousand two hundred fifty US dollars and fifty cents'
 * amountInWords(1250.5, 'Kz', 'ar')  -> 'ألف ومئتان وخمسون كوانزا وخمسون سنتيماً'
 */
function amountInWords(amount, currency, lang = 'en') {
    const cur = CURRENCIES[String(currency || '').toUpperCase() === 'USD' ? 'USD' : 'Kz'];
    const n = Number(amount);
    if (!Number.isFinite(n)) return '';
    const negative = n < 0;
    const cents = Math.round(Math.abs(n) * 100);
    const whole = Math.floor(cents / 100);
    const frac = cents % 100;

    let out;
    if (lang === 'ar') {
        const main = arWithUnit(whole, arNumber(whole), cur.ar.one, cur.ar.two, cur.ar.few, cur.ar.many);
        const sub = frac
            ? ` و${arWithUnit(frac, arNumber(frac), cur.ar.subOne, cur.ar.subTwo, cur.ar.subFew, cur.ar.subMany)}`
            : '';
        out = `${main}${sub}`;
        if (negative) out = `سالب ${out}`;
        return out;
    }

    const unit = whole === 1 ? cur.en.one : cur.en.many;
    const sub = frac ? ` and ${enNumber(frac)} ${frac === 1 ? cur.en.centOne : cur.en.centMany}` : '';
    out = `${enNumber(whole)} ${unit}${sub}`;
    if (negative) out = `minus ${out}`;
    return cap(out);
}

module.exports = { amountInWords };
