 const nodemailer = require('nodemailer');

    const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
            user: process.env.GMAIL_USER,
            pass: process.env.GMAIL_APP_PASSWORD,
        },
    });

    // validMinutes comes from the caller, so the mail can never promise a different lifetime
    // from the one the token actually has.
    async function sendResetEmail(to, resetLink, validMinutes = 30) {
        const lifetime = `${validMinutes} minutes`;
        await transporter.sendMail({
            from: `"Inventory" <${process.env.GMAIL_USER}>`,
            to,
            subject: 'Reset your password',
            text: `Click the link to reset your password (valid for ${lifetime}):\n${resetLink}`,
            html: `<p>Click the link to reset your password (valid for ${lifetime}):</p><p><a href="${resetLink}">Reset password</a></p>`,
        });
    }

    module.exports = { sendResetEmail };