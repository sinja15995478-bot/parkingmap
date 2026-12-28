'use strict';
const assert = require('node:assert/strict');
global.window = {};
require('../js/engine.js');
const engine = window.ParkingEngine;
const banks = require('../data/products.json').products.filter(p => p.depositProtected);
const limit = 100000000;
function run(products, amount, n, opts = {}) {
  const res = engine.optimizeSplit(products, amount, {maxAccounts:n, ...opts});
  assert.equal(res.totalAllocated + res.unallocated, amount);
  for (const i of res.institutionExposure) assert.ok(i.totalWithInterest <= limit);
  return res;
}
const one = run(banks, limit, 1);
assert.ok(one.unallocated > 0);
assert.equal(run(banks, limit, 2).unallocated, 0);
const jb = banks.find(p => p.institutionId === 'jbbank' && p.name.includes('씨드모아'));
assert.ok(jb);
const restricted = run([jb], limit, 1);
const next = restricted.totalAllocated + 1;
assert.ok(next + engine.calculateAccountYield(jb, next).annualGross > limit);
assert.ok(engine.optimizeSplit([jb], limit, {respectProtectionCap:false}).institutionExposure[0].exceedsLimit);
const pair = ['A','B'].map(id => ({...jb, id, maxDepositLimit:60000000}));
assert.equal(run(pair,limit,2).allocations.length,2);
for (const useMaxRate of [true,false]) for (const applyCompound of [true,false]) {
  for (const amount of [1,500000,97000000,limit,200000000,300000000]) {
    run(banks,amount,3,{useMaxRate,applyCompound});
  }
}
console.log('PASS',restricted.institutionExposure,one.unallocated);
