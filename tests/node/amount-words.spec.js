// The amount in words on a printed document, in English and Arabic. One currency at a time: this function never
// sees two currencies together, and nothing here converts.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { amountInWords } = require('../../src/shared/export/words');

describe('amount in words: English', () => {
  it('whole amounts, singular and plural', () => {
    assert.equal(amountInWords(0, 'USD', 'en'), 'Zero US dollars');
    assert.equal(amountInWords(1, 'USD', 'en'), 'One US dollar');
    assert.equal(amountInWords(2, 'USD', 'en'), 'Two US dollars');
    assert.equal(amountInWords(19, 'USD', 'en'), 'Nineteen US dollars');
    assert.equal(amountInWords(20, 'USD', 'en'), 'Twenty US dollars');
    assert.equal(amountInWords(21, 'USD', 'en'), 'Twenty-one US dollars');
    assert.equal(amountInWords(100, 'USD', 'en'), 'One hundred US dollars');
    assert.equal(amountInWords(101, 'USD', 'en'), 'One hundred one US dollars');
    assert.equal(amountInWords(251, 'USD', 'en'), 'Two hundred fifty-one US dollars');
    assert.equal(amountInWords(1000, 'USD', 'en'), 'One thousand US dollars');
    assert.equal(amountInWords(1250000, 'USD', 'en'), 'One million two hundred fifty thousand US dollars');
  });

  it('the subunit, and the kwanza', () => {
    assert.equal(amountInWords(125.5, 'USD', 'en'), 'One hundred twenty-five US dollars and fifty cents');
    assert.equal(amountInWords(0.01, 'USD', 'en'), 'Zero US dollars and one cent');
    assert.equal(amountInWords(1.02, 'USD', 'en'), 'One US dollar and two cents');
    assert.equal(amountInWords(5000, 'Kz', 'en'), 'Five thousand kwanzas');
    assert.equal(amountInWords(1, 'Kz', 'en'), 'One kwanza');
    assert.equal(amountInWords(2.5, 'Kz', 'en'), 'Two kwanzas and fifty cêntimos');
  });

  it('rounds to the cent and never invents a subunit it was not given', () => {
    assert.equal(amountInWords(10.005, 'USD', 'en'), 'Ten US dollars and one cent');
    assert.equal(amountInWords(10, 'USD', 'en'), 'Ten US dollars');
    assert.equal(amountInWords(-5, 'USD', 'en'), 'Minus five US dollars');
  });
});

describe('amount in words: Arabic', () => {
  it('follows the count: one, two, three to ten, eleven and above, and a round hundred', () => {
    assert.equal(amountInWords(0, 'USD', 'ar'), 'صفر دولار أمريكي');
    assert.equal(amountInWords(1, 'USD', 'ar'), 'دولار أمريكي واحد');
    assert.equal(amountInWords(2, 'USD', 'ar'), 'دولاران أمريكيان');
    assert.equal(amountInWords(3, 'USD', 'ar'), 'ثلاثة دولارات أمريكية');
    assert.equal(amountInWords(10, 'USD', 'ar'), 'عشرة دولارات أمريكية');
    assert.equal(amountInWords(11, 'USD', 'ar'), 'أحد عشر دولاراً أمريكياً');
    assert.equal(amountInWords(21, 'USD', 'ar'), 'واحد وعشرون دولاراً أمريكياً');
    assert.equal(amountInWords(100, 'USD', 'ar'), 'مئة دولار أمريكي');
    assert.equal(amountInWords(200, 'USD', 'ar'), 'مئتا دولار أمريكي');
    assert.equal(amountInWords(251, 'USD', 'ar'), 'مئتان وواحد وخمسون دولاراً أمريكياً');
  });

  it('thousands and millions drop their ن when something follows them', () => {
    assert.equal(amountInWords(1000, 'USD', 'ar'), 'ألف دولار أمريكي');
    assert.equal(amountInWords(2000, 'USD', 'ar'), 'ألفا دولار أمريكي');
    assert.equal(amountInWords(3000, 'USD', 'ar'), 'ثلاثة آلاف دولار أمريكي');
    assert.equal(amountInWords(11000, 'USD', 'ar'), 'أحد عشر ألفاً دولار أمريكي');
    assert.equal(amountInWords(2000000, 'USD', 'ar'), 'مليونا دولار أمريكي');
  });

  it('the subunit in Arabic, and the kwanza', () => {
    assert.equal(amountInWords(125.5, 'Kz', 'ar'), 'مئة وخمسة وعشرون كوانزا وخمسون سنتيماً');
    assert.equal(amountInWords(1.01, 'USD', 'ar'), 'دولار أمريكي واحد وسنت واحد');
    assert.equal(amountInWords(5000, 'Kz', 'ar'), 'خمسة آلاف كوانزا');
  });
});
