// The old authService.registerUser() still creates users with the pre-signup
// fields (name only), so it fails the current User model (fullName, email and
// companyName are required). This helper creates the same kind of user the
// way the current model needs, so the old test scripts can keep running.
const User = require('../../src/modules/users/user');
const authService = require('../../src/modules/auth/auth.service');

async function registerTestUser({ name, username, password, role = 'SALES', permissions = [] }) {
    const clean = String(username).trim().toLowerCase();
    const passwordHash = await authService.hashPassword(password);
    const user = await User.create({
        fullName: name,
        email: `${clean}@test.local`,
        companyName: 'Test Company',
        username: clean,
        passwordHash,
        role,
        permissions,
        isActive: true,
    });
    return { id: user._id, name: user.fullName, username: user.username, role: user.role, permissions: user.permissions, isActive: user.isActive };
}

module.exports = { registerTestUser };
