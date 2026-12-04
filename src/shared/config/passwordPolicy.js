// The password rules the reset screen (104:400) and the first-login screen (104:598) tick off.
// One definition, so the screen and the server cannot drift apart.

const MIN_LENGTH = 8;

const RULES = [
    { id: 'length', label: 'At least 8 characters', test: (pw) => pw.length >= MIN_LENGTH },
    { id: 'case', label: 'Upper and lower case letters', test: (pw) => /[a-z]/.test(pw) && /[A-Z]/.test(pw) },
    { id: 'number', label: 'At least one number', test: (pw) => /[0-9]/.test(pw) },
    { id: 'special', label: 'At least one special character', test: (pw) => /[^A-Za-z0-9]/.test(pw) },
];

// The strength bar under the field: one step per rule that passes.
const STRENGTH_LABELS = ['Weak', 'Fair', 'Good', 'Strong'];

// Checks one password against every rule.
// passed: rule ids that hold; failed: { id, label } for the ones that do not; strength: the bar label.
function checkPassword(password) {
    const pw = String(password == null ? '' : password);
    const passed = [];
    const failed = [];
    for (const rule of RULES) {
        if (rule.test(pw)) passed.push(rule.id);
        else failed.push({ id: rule.id, label: rule.label });
    }
    const score = passed.length;
    return {
        valid: failed.length === 0,
        passed,
        failed,
        score,
        maxScore: RULES.length,
        strength: STRENGTH_LABELS[score === 0 ? 0 : Math.min(score, RULES.length) - 1],
    };
}

// What the screen needs to draw the checklist before anything is typed.
function describe() {
    return {
        minLength: MIN_LENGTH,
        rules: RULES.map((r) => ({ id: r.id, label: r.label })),
        strengthLabels: STRENGTH_LABELS.slice(),
    };
}

module.exports = { MIN_LENGTH, RULES, STRENGTH_LABELS, checkPassword, describe };
