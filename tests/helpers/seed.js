// Small helpers that create data through the real API.
const { api } = require('./http');

async function product(token, over = {}) {
  const n = Math.random().toString(36).slice(2, 8).toUpperCase();
  const r = await api(token).post('/api/products').send({
    name: `Item ${n}`, sku: `SKU-${n}`, category: 'Test', currency: 'USD', cost: 2,
    prices: { cash: 5, credit: 6, wholesale: 4 }, openingStock: 20, ...over,
  });
  if (r.status !== 201) throw new Error(`seed product failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
}
async function customer(token, over = {}) {
  const n = Math.random().toString(36).slice(2, 8);
  const r = await api(token).post('/api/customers').send({ name: `Cust ${n}`, phone: '100', city: 'Luanda', ...over });
  if (r.status !== 201) throw new Error(`seed customer failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
}
async function supplier(token, over = {}) {
  const n = Math.random().toString(36).slice(2, 8);
  const r = await api(token).post('/api/suppliers').send({ name: `Sup ${n}`, type: 'EXTERNAL', ...over });
  if (r.status !== 201) throw new Error(`seed supplier failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
}
const getProduct = async (token, id) => (await api(token).get(`/api/products/${id}`)).body.data;
const getCustomer = async (token, id) => (await api(token).get(`/api/customers/${id}`)).body.data;
const getSupplier = async (token, id) => (await api(token).get(`/api/suppliers/${id}`)).body.data;

module.exports = { product, customer, supplier, getProduct, getCustomer, getSupplier };
