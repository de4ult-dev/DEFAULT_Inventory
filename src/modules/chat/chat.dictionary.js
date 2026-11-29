/*
 * Small general bilingual (Arabic / English) trade dictionary for the chat module.
 *
 * HOW TO ADD A WORD: add ONE line to GROUPS below. A group is a list of words that mean
 * the same thing: Arabic, Egyptian slang, spelling variants and English together.
 *   ['laptop', 'لابتوب', 'لاب توب', 'notebook'],
 * Write words normally (diacritics, أ/ا, ة/ه, ى/ي do not matter, they are normalized).
 * The FIRST English word and the FIRST Arabic word of a group are used when searching
 * by meaning, so put the clearest ones first.
 */

// Same normalization the chat uses everywhere (lowercase, no diacritics, unified letters)
function normalize(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/[\u064B-\u0652\u0640]/g, '')
        .replace(/[أإآ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/\s+/g, ' ')
        .trim();
}

const GROUPS = [
    // ---- computer accessories and cables
    ['cable', 'كابل', 'كيبل', 'كابلات', 'سلك', 'wire', 'cord'],
    ['hdmi cable', 'كابل hdmi', 'كابل اتش دي ام اي'],
    ['usb cable', 'كابل usb', 'كابل يو اس بي', 'سلك شحن'],
    ['adapter', 'محول', 'ادابتر', 'اداپتر', 'converter'],
    ['charger', 'شاحن', 'شاحنات', 'شارجر', 'chargers'],
    ['power bank', 'باور بانك', 'بطارية متنقلة', 'powerbank'],
    ['battery', 'بطارية', 'بطاريه', 'بطاريات', 'batteries', 'بطارية قلم'],
    ['mouse', 'ماوس', 'فارة', 'فأرة', 'ماوس لاسلكي', 'mice'],
    ['keyboard', 'كيبورد', 'لوحة مفاتيح', 'كيبرد', 'كيبوررد', 'keyboards'],
    ['flash drive', 'فلاشة', 'فلاش', 'فلاش ميموري', 'usb flash', 'pen drive', 'flash', 'thumb drive'],
    ['hard drive', 'هارد', 'هارد ديسك', 'هارد خارجي', 'قرص صلب', 'hdd', 'external hard drive', 'hard disk'],
    ['ssd', 'اس اس دي', 'ssd drive', 'قرص ssd'],
    ['memory card', 'كارت ميموري', 'ميموري كارد', 'ميموري', 'sd card', 'microsd', 'micro sd'],
    ['ram', 'رام', 'ذاكرة', 'ذاكره عشوائية', 'memory'],
    ['usb hub', 'هب يو اس بي', 'موزع usb', 'hub', 'هب'],
    ['webcam', 'كاميرا ويب', 'ويب كام', 'web camera'],
    ['headphones', 'سماعات', 'سماعة', 'هيدفون', 'هيدسيت', 'headset', 'سماعات راس', 'headphone', 'earphones'],
    ['earbuds', 'ايربودز', 'سماعات اذن', 'سماعات بلوتوث', 'airpods', 'bluetooth earbuds', 'bluetooth headphones'],
    ['speaker', 'سبيكر', 'مكبر صوت', 'مكبرات صوت', 'سماعة خارجية', 'speakers', 'مكبر'],
    ['microphone', 'ميكروفون', 'ميك', 'مايك', 'mic'],
    ['router', 'راوتر', 'روتر', 'راوتر واي فاي', 'wifi router', 'wi-fi router', 'موجه'],
    ['access point', 'اكسس بوينت', 'نقطة وصول', 'wifi extender', 'مقوي شبكة', 'repeater', 'مقوي واي فاي'],
    ['network cable', 'كابل شبكة', 'كابل انترنت', 'lan cable', 'ethernet cable', 'كابل لان'],
    // ---- computers and screens
    ['laptop', 'لابتوب', 'لاب توب', 'لاب', 'notebook', 'لاب توبات', 'laptops'],
    ['laptop charger', 'شاحن لاب توب', 'شاحن لابتوب', 'laptop adapter'],
    ['desktop computer', 'كمبيوتر', 'كمبيوتر مكتبي', 'pc', 'computer', 'حاسوب', 'كومبيوتر', 'desktop'],
    ['monitor', 'شاشة', 'شاشه', 'شاشات', 'مونيتور', 'screen', 'display', 'monitors'],
    ['screen protector', 'حماية شاشة', 'سكرين', 'سكرينة', 'اسكرين بروتيكتور', 'tempered glass', 'زجاج حماية'],
    ['printer', 'طابعة', 'برنتر', 'برينتر', 'طابعات', 'printers'],
    ['ink', 'حبر', 'خرطوشة', 'خرطوش', 'toner', 'تونر', 'cartridge', 'ink cartridge', 'حبر طابعة'],
    ['scanner', 'سكانر', 'ماسح ضوئي', 'ماسحة'],
    ['projector', 'بروجكتور', 'جهاز عرض', 'داتا شو'],
    ['tablet', 'تابلت', 'تاب', 'tablets', 'ipad', 'ايباد'],
    ['mobile phone', 'موبايل', 'تليفون', 'هاتف', 'جوال', 'phone', 'smartphone', 'cell phone', 'mobile', 'محمول', 'smart phone'],
    ['phone case', 'جراب', 'كفر', 'كفر موبايل', 'case', 'cover', 'غطاء موبايل'],
    ['smart watch', 'ساعة ذكية', 'سمارت ووتش', 'smartwatch', 'watch', 'ساعة'],
    ['camera', 'كاميرا', 'كاميرات', 'cameras'],
    ['cctv camera', 'كاميرا مراقبة', 'كاميرات مراقبة', 'security camera', 'surveillance camera'],
    ['tv', 'تلفزيون', 'تليفزيون', 'تلفاز', 'شاشة تلفزيون', 'television', 'تي في', 'smart tv'],
    ['remote control', 'ريموت', 'ريموت كنترول', 'جهاز تحكم', 'remote'],
    // ---- power and electrical
    ['extension cord', 'وصلة', 'وصلة كهربا', 'مشترك', 'مشترك كهربا', 'power strip', 'extension', 'multi plug', 'مشترك كهرباء'],
    ['plug', 'فيشة', 'فيش', 'قابس', 'مقبس', 'socket', 'بريزة', 'outlet'],
    ['switch', 'مفتاح', 'سويتش', 'مفتاح كهربا', 'light switch'],
    ['lamp', 'لمبة', 'لمبه', 'مصباح', 'لمبات', 'bulb', 'light bulb', 'led bulb', 'lamp bulb', 'light'],
    ['flashlight', 'كشاف', 'كشافات', 'مصباح يدوي', 'torch'],
    ['generator', 'مولد', 'مولد كهربا', 'مولدات', 'جينراتور', 'generators'],
    ['ups', 'يو بي اس', 'ups', 'مصدر طاقة', 'inverter', 'انفرتر'],
    ['solar panel', 'لوح شمسي', 'الواح شمسية', 'سولار', 'solar', 'panel', 'خلية شمسية'],
    // ---- home appliances
    ['fan', 'مروحة', 'مروحه', 'مراوح', 'fans'],
    ['air conditioner', 'تكييف', 'مكيف', 'مكيفات', 'ac', 'اير كونديشن', 'air conditioning', 'split ac'],
    ['refrigerator', 'ثلاجة', 'تلاجة', 'ثلاجه', 'فريجيدير', 'fridge', 'freezer', 'ديب فريزر', 'فريزر'],
    ['washing machine', 'غسالة', 'غساله', 'غسالات', 'washer'],
    ['microwave', 'ميكروويف', 'ميكرويف', 'مايكرويف', 'microwave oven'],
    ['oven', 'فرن', 'افران', 'أفران', 'ovens'],
    ['stove', 'بوتاجاز', 'موقد', 'طباخ', 'cooker', 'gas stove', 'cooktop'],
    ['kettle', 'غلاية', 'غلايه', 'كاتل', 'electric kettle'],
    ['blender', 'خلاط', 'بلندر', 'خلاطات', 'mixer', 'ميكسر'],
    ['iron', 'مكواة', 'مكوي', 'مكوه', 'كاوي', 'clothes iron'],
    ['vacuum cleaner', 'مكنسة', 'مكنسه', 'مكنسة كهربائية', 'vacuum', 'hoover'],
    ['heater', 'دفاية', 'دفايه', 'سخان', 'مدفأة', 'water heater', 'سخانات'],
    ['air fryer', 'اير فراير', 'قلاية هوائية', 'قلايه', 'fryer', 'deep fryer'],
    // ---- tools and hardware
    ['drill', 'دريل', 'مثقاب', 'شنيور', 'power drill', 'ثقب'],
    ['screwdriver', 'مفك', 'مفكات', 'مفك براغي', 'screw driver'],
    ['screw', 'مسمار قلاووظ', 'برغي', 'مسامير قلاووظ', 'screws', 'bolt', 'بولت', 'صامولة'],
    ['nail', 'مسمار', 'مسامير', 'nails'],
    ['hammer', 'شاكوش', 'مطرقة', 'شواكيش', 'hammers'],
    ['pliers', 'بنسة', 'كماشة', 'pincers', 'كماشه'],
    ['wrench', 'مفتاح ربط', 'مفتاح انجليزي', 'spanner', 'مفتاح صواميل'],
    ['tape', 'شريط', 'لاصق', 'شريط لاصق', 'اسكوتش', 'scotch', 'adhesive tape', 'sticky tape'],
    ['glue', 'غراء', 'صمغ', 'غرا', 'سيلكون', 'silicone', 'adhesive', 'سيليكون'],
    ['paint', 'دهان', 'بوية', 'طلاء', 'دهانات', 'paints'],
    ['pipe', 'ماسورة', 'انبوب', 'مواسير', 'ماسوره', 'pipes', 'tube'],
    ['measuring tape', 'متر', 'شريط قياس', 'متر قياس', 'tape measure', 'ruler', 'مسطرة'],
    ['lock', 'قفل', 'اقفال', 'كالون', 'padlock', 'locks', 'قفل صغير'],
    ['key', 'مفتاح', 'مفاتيح', 'keys'],
    // ---- stationery and office
    ['pen', 'قلم', 'اقلام', 'قلم حبر', 'pens', 'قلم جاف', 'ballpoint'],
    ['pencil', 'قلم رصاص', 'رصاص', 'pencils'],
    ['notebook paper', 'كراسة', 'دفتر', 'كراس', 'كشكول', 'copybook', 'exercise book', 'notepad'],
    ['paper', 'ورق', 'ورقة', 'a4', 'ورق طباعة', 'ورق a4', 'printing paper', 'sheets'],
    ['file folder', 'ملف', 'فولدر', 'مجلد', 'folder', 'binder', 'بايندر', 'ملفات'],
    ['stapler', 'دباسة', 'دباسه', 'مدبسة', 'staples', 'دبابيس'],
    ['scissors', 'مقص', 'مقصات', 'مقص ورق'],
    ['marker', 'ماركر', 'قلم ماركر', 'markers', 'highlighter', 'هايلايتر', 'قلم تحديد'],
    ['calculator', 'آلة حاسبة', 'حاسبة', 'كالكيوليتر', 'calc', 'حاسبه'],
    ['envelope', 'ظرف', 'مظروف', 'مظاريف', 'envelopes'],
    ['office chair', 'كرسي', 'كرسي مكتب', 'كراسي', 'chair', 'chairs'],
    ['desk', 'مكتب', 'ترابيزة', 'ترابيزه', 'طاولة', 'table', 'طاولة مكتب', 'مكاتب'],
    // ---- packaging and generic units
    ['box', 'علبة', 'علبه', 'صندوق', 'كرتونة', 'كرتونه', 'كرتون', 'carton', 'boxes', 'cartons'],
    ['bag', 'كيس', 'شنطة', 'شنطه', 'حقيبة', 'اكياس', 'bags', 'sack', 'sacks', 'شكارة'],
    ['bottle', 'زجاجة', 'قزازة', 'زجاجه', 'قزازه', 'bottles', 'عبوة'],
    ['pack', 'باكيت', 'عبوة', 'عبوه', 'packet', 'packs', 'باك', 'pack of'],
    ['set', 'طقم', 'مجموعة', 'مجموعه', 'sets', 'kit', 'bundle'],
    ['piece', 'قطعة', 'قطعه', 'حبة', 'حبه', 'pcs', 'pieces', 'unit', 'وحدة'],
    ['dozen', 'دستة', 'دسته', 'دزينة', 'dz'],
    ['roll', 'رول', 'لفة', 'لفه', 'rolls'],
    ['meter', 'متر طولي', 'meters', 'metre'],
    // ---- sizes and units
    ['gb', 'جيجا', 'جيجابايت', 'جيجا بايت', 'giga', 'gigabyte'],
    ['tb', 'تيرا', 'تيرابايت', 'تيرا بايت', 'terabyte'],
    ['inch', 'بوصة', 'بوصه', 'انش', 'inches'],
    ['watt', 'وات', 'واط', 'watts'],
    ['volt', 'فولت', 'volts'],
    // ---- colors
    ['black', 'اسود', 'اسوود', 'اسود لون'],
    ['white', 'ابيض', 'أبيض'],
    ['red', 'احمر', 'أحمر'],
    ['blue', 'ازرق', 'أزرق'],
    ['green', 'اخضر', 'أخضر'],
    ['yellow', 'اصفر', 'أصفر'],
    ['gray', 'رمادي', 'grey', 'سيلفر', 'silver', 'فضي'],
    ['gold', 'دهبي', 'ذهبي', 'golden'],
    // ---- type words
    ['wireless', 'لاسلكي', 'وايرلس', 'بدون سلك', 'wireless connection'],
    ['bluetooth', 'بلوتوث', 'بلوتوس', 'blue tooth'],
    ['original', 'اصلي', 'أصلي', 'اوريجينال', 'genuine', 'اورجينال'],
    ['mechanical', 'ميكانيكي', 'ميكانيكيه', 'ميكانيكية'],
    ['portable', 'محمول', 'متنقل', 'قابل للحمل', 'portable device'],
    ['gaming', 'جيمنج', 'للالعاب', 'العاب', 'gamer', 'game', 'قيمنج', 'gaming device'],
    ['external', 'خارجي', 'خارجية', 'extern'],
    ['usb-c', 'تايب سي', 'type c', 'usb c', 'type-c', 'تايب-سي'],
    // ---- brands (brand name Arabic spelling and English)
    ['samsung', 'سامسونج', 'سامسونغ', 'سام سونج'],
    ['hp', 'اتش بي', 'اتش بى', 'hewlett packard'],
    ['dell', 'ديل'],
    ['lenovo', 'لينوفو', 'لينوفا'],
    ['apple', 'ابل', 'أبل', 'ايفون', 'iphone'],
    ['xiaomi', 'شاومي', 'شاوومي', 'redmi', 'ريدمي'],
    ['huawei', 'هواوي', 'هواوى'],
    ['sony', 'سوني', 'سونى'],
    ['lg', 'ال جي', 'الجي'],
    ['toshiba', 'توشيبا', 'توشيبه'],
    ['canon', 'كانون', 'كانن'],
    ['epson', 'ابسون', 'إبسون'],
    ['logitech', 'لوجيتك', 'لوجيتيك'],
    ['tp-link', 'تي بي لينك', 'tplink', 'تي بي-لينك'],
    ['anker', 'انكر', 'أنكر'],
    ['asus', 'اسوس', 'أسوس'],
    ['acer', 'ايسر', 'أيسر'],
    ['oppo', 'اوبو', 'أوبو'],
    ['philips', 'فيليبس', 'فيلبس'],
    ['panasonic', 'باناسونيك', 'باناسونك'],
    ['sharp', 'شارب'],
    ['tornado', 'تورنادو'],
    ['kiriazi', 'كريازي', 'كيريازي'],
];

// ---- index: normalized term -> group ids
const normalizedGroups = GROUPS.map((terms) => {
    const seen = new Set();
    const list = [];
    for (const t of terms) {
        const n = normalize(t);
        if (n && !seen.has(n)) {
            seen.add(n);
            list.push(n);
        }
    }
    return { terms: list, firstAr: list.find((t) => /[\u0600-\u06FF]/.test(t)), firstEn: list.find((t) => !/[\u0600-\u06FF]/.test(t)) };
});

const INDEX = new Map();
normalizedGroups.forEach((g, id) => {
    for (const t of g.terms) {
        if (!INDEX.has(t)) INDEX.set(t, new Set());
        INDEX.get(t).add(id);
    }
});

function lookup(phrase) {
    if (INDEX.has(phrase)) return INDEX.get(phrase);
    // Arabic definite article: الفلاشة -> فلاشه
    if (phrase.startsWith('ال') && phrase.length > 3 && INDEX.has(phrase.slice(2))) return INDEX.get(phrase.slice(2));
    // simple English plural: cables -> cable
    if (/^[a-z]+s$/.test(phrase) && INDEX.has(phrase.slice(0, -1))) return INDEX.get(phrase.slice(0, -1));
    return null;
}

/*
 * Reads the (already cleaned) query and finds dictionary groups, longest phrase first.
 * Returns:
 *   units: [{ terms: [normalized words that all mean the same] }]  (one per matched group or leftover word)
 *   groupUnits: only the units that came from the dictionary
 *   semanticText: short mixed Arabic + English text for the embedding model
 */
function expandQuery(text) {
    const tokens = normalize(text)
        .replace(/[؟?!.,،:؛]/g, ' ')
        .split(/\s+/)
        .filter(Boolean);

    const units = [];
    const groupUnits = [];
    const semantic = [];
    let i = 0;
    while (i < tokens.length) {
        let matched = null;
        let size = 0;
        for (let n = Math.min(3, tokens.length - i); n >= 1; n--) {
            const ids = lookup(tokens.slice(i, i + n).join(' '));
            if (ids) {
                matched = ids;
                size = n;
                break;
            }
        }
        if (matched) {
            const terms = new Set();
            for (const id of matched) {
                const g = normalizedGroups[id];
                g.terms.forEach((t) => terms.add(t));
                if (g.firstEn) semantic.push(g.firstEn);
                if (g.firstAr) semantic.push(g.firstAr);
            }
            const unit = { terms: [...terms], fromDictionary: true };
            units.push(unit);
            groupUnits.push(unit);
            i += size;
        } else {
            units.push({ terms: [tokens[i]], fromDictionary: false });
            semantic.push(tokens[i]);
            i += 1;
        }
    }
    return { units, groupUnits, semanticText: [...new Set(semantic)].join(' ') };
}

// Regex source that tolerates Arabic letter variants stored in the database (أ/ا, ة/ه, ى/ي)
// and only matches at the start of a word (so "سلك" does not match inside "لاسلكي",
// and "pen" does not match inside "open").
function looseRegexSource(term) {
    const escaped = String(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const loose = escaped
        .replace(/ا/g, '[اأإآ]')
        .replace(/ي/g, '[يى]')
        .replace(/ه/g, '[هة]');
    if (/[\u0600-\u06FF]/.test(term)) {
        return `(?<![ء-ي])(?:ال)?${loose}`;
    }
    // short English words must also end at a word boundary
    return /^[a-z]{1,3}$/.test(term) ? `\\b${loose}\\b` : `(?<![a-z0-9])${loose}`;
}

// One regex for a unit: any of its words
function unitRegex(unit) {
    const sorted = [...unit.terms].sort((a, b) => b.length - a.length);
    return sorted.map(looseRegexSource).join('|');
}

module.exports = { GROUPS, normalize, expandQuery, looseRegexSource, unitRegex };
