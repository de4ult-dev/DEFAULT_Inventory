// Who may use DEFAULT AI, and how a warehouse-blocked user's stock answers are narrowed.
// The rules are the ones the normal read endpoints use: the same roles, and the same blocked warehouses taken
// from the stored user, never from the request body.
const WarehouseStock = require('../warehouses/warehouseStock');
const { levelFor } = require('../../shared/permissions');

// The six staff roles. A customer is data in this system, not a sign-in, so there is no customer account to
// keep out today; if a customer portal is ever added it needs its own link here and it must be refused.
const STAFF_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE', 'VIEWER'];

// The assistant is for company staff, and only for an account the app lets into the AI module (the same module
// level /api/chat already passes through). A role that is not staff never gets it, whatever its switch says.
function chatAllowed(user) {
    if (!user) return false;
    if (!STAFF_ROLES.includes(user.role)) return false;
    return levelFor(user, 'ai') !== 'NONE';
}

function assertChatUser(user) {
    if (!chatAllowed(user)) {
        throw Object.assign(new Error('The assistant is for company staff only.'), { statusCode: 403 });
    }
}

// Warehouses this user may not see. SUPER_ADMIN is never blocked, exactly like the warehouse endpoints.
const blockedWarehouses = (tenant) => {
    const u = (tenant && tenant.user) || tenant || {};
    if (u.role === 'SUPER_ADMIN') return [];
    return (u.blockedWarehouseIds || []).map(String);
};

// The default warehouse keeps no rows of its own: its stock is the product total minus every other warehouse.
// So the part a blocked user may not see is exactly what those warehouses hold, and it comes off the total.
async function scopedStock(tenant, products) {
    const blocked = blockedWarehouses(tenant);
    if (!blocked.length || !products || !products.length) return products;
    const rows = await WarehouseStock.find({
        warehouseId: { $in: blocked },
        productId: { $in: products.map((p) => p._id) },
    }).lean();
    const hidden = new Map();
    for (const r of rows) {
        const cur = hidden.get(String(r.productId)) || { available: 0, damaged: 0 };
        cur.available += Number(r.available) || 0;
        cur.damaged += Number(r.damaged) || 0;
        hidden.set(String(r.productId), cur);
    }
    return products.map((p) => {
        const h = hidden.get(String(p._id));
        if (!h) return p;
        const stock = p.stock || {};
        return {
            ...p,
            stock: {
                ...stock,
                available: Math.max(0, (Number(stock.available) || 0) - h.available),
                damaged: Math.max(0, (Number(stock.damaged) || 0) - h.damaged),
            },
        };
    });
}

module.exports = { STAFF_ROLES, chatAllowed, assertChatUser, blockedWarehouses, scopedStock };
