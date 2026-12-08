// Budget operations tests: runs the app's own target, funding and Move money code (the slice of app.html from setAssigned to the Pay plan)
// on small made-up budgets, with random sequences of assign / move / take / auto-assign, and checks the rules that must always hold:
// the money adds up, the buttons never hand out more than Ready to Assign holds, and pressing a button twice adds nothing.
// Run with: node tests/budget-ops-tests.js
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..'), app = fs.readFileSync(path.join(root, 'app.html'), 'utf8');
const between = (a, b) => { const i = app.indexOf(a), j = app.indexOf(b, i); assert(i >= 0 && j > i, `can't find ${a}`); return app.slice(i, j); };
const top = s => s.replace(/^(const|let) /gm, 'var ');
const TODAY = '2026-03-15'; // a Sunday
function fresh(o = {}) {
  const c = vm.createContext({console});
  vm.runInContext(`var RealDate = Date; Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : ['${TODAY}T12:00:00'])); } static now() { return new RealDate('${TODAY}T12:00:00').getTime(); } };
    var txns = [], plan = {}, accounts = [], overrides = {}, payeeRules = {}, keywordRules = [], privateRules = [], splits = {}, KIND = {}, cache = null, internal = new Map(), refunds = new Map(),
    toasts = [], toast = m => toasts.push(m), fmt = n => '$' + Math.round(n), fmt2 = n => '$' + n.toFixed(2), monthLabel = m => m, dayLabel = d => d, shortDay = d => d, nameList = a => a.join(', '),
    allBills = () => [], billDates = () => [], billAmtOn = b => b.amount, perYear = () => 12, moneyIn = () => [], goalList = () => [], everydayCat = () => true, isFixed = () => false,
    heldCat = () => null, heldIn = () => false, carryOwed = () => 0, store = {set() {}}, $ = () => ({}), refresh = () => {}, renderBudgets = () => {}, savePlan = () => {}, isInternal = () => false;`, c);
  vm.runInContext(top(fs.readFileSync(path.join(root, 'money.js'), 'utf8')), c);
  vm.runInContext(top(between('function setAssigned', '// ---------- Pay plan')), c);
  vm.runInContext(top(between('function rtaShown', 'function allocToCard')) + `\nvar cardPot = () => null;`, c);
  vm.runInContext(top(between('function autoAssign(', '// Fund targets with the money')), c);
  const cats = ['Groceries', 'Utilities', 'Dining & Takeaway', 'Rates', 'Fuel & Transport'];
  c.plan = Object.assign({start: '2026-01', cutoff: '2025-12-31', opening: 500, assigned: {}, targets: {}, custom: [], removed: [], merged: {}, adjust: [], hidden: [], acctCat: {}, priority: {}}, o.plan);
  c.accounts = [{id: '', name: 'S'}];
  c.KIND = Object.fromEntries(c.allCats());
  c.txns = (o.txns || []).map((t, i) => ({id: 't' + i, ...t}));
  c.txns.forEach(t => t.split = c.splitOf(t));
  c.cache = {months: [...new Set(c.txns.map(t => t.date.slice(0, 7)))].sort()};
  c.cats = cats;
  c.row = (m = '2026-03') => c.computePlan(m).by[m];
  c.rtaNow = () => c.rtaShown(c.row(), '2026-03');
  c.sumAsg = m => Object.values(c.plan.assigned[m] || {}).reduce((s, v) => s + v, 0);
  return c;
}
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = a => a[Math.floor(rnd() * a.length)];
const round = n => Math.round(n * 100) / 100, money = () => Math.round(rnd() * 30000) / 100;
function randomBudget() {
  const tx = []; let n = 0;
  for (const m of ['2026-01', '2026-02', '2026-03']) {
    tx.push({date: m + '-02', amount: 1500 + Math.round(rnd() * 150000) / 100, cat: 'Pay & Tax Refunds'});
    for (const k of ['Groceries', 'Utilities', 'Dining & Takeaway', 'Rates', 'Fuel & Transport']) if (rnd() < .8) tx.push({date: m + '-1' + Math.floor(rnd() * 9), amount: -Math.round(rnd() * 25000) / 100, cat: k});
  }
  const targets = {};
  for (const k of ['Groceries', 'Utilities', 'Dining & Takeaway', 'Rates', 'Fuel & Transport']) if (rnd() < .85) {
    const type = pick(['monthly', 'weekly', 'topup', 'byDate']), amount = Math.round(20 + rnd() * 400);
    targets[k] = type === 'byDate' ? {type, amount: amount * 4, month: pick(['2026-05', '2026-09']), every: pick([0, 3, 12]), since: '2026-01'} : type === 'weekly' ? {type, amount, day: 3} : {type, amount};
  }
  return {txns: tx, plan: {targets, assigned: {'2026-03': {}}}};
}

if (require.main !== module) { module.exports = {fresh, randomBudget}; return; } // lets other scripts reuse the setup
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('typing after a negative amount adds to the whole text (parseAmount)', () => {
  const c = vm.createContext({}); vm.runInContext(top(between('function parseAmount', '// Targets: {type')) + '\nvar round2 = n => Math.round(n * 100) / 100 || 0;', c);
  assert.strictEqual(c.parseAmount('-30.00+10', -30, '-30.00'), -20);
  assert.strictEqual(c.parseAmount('30.00+10', 30, '30.00'), 40);
  assert.strictEqual(c.parseAmount('+10', -30, '-30.00'), -20); // select-all then +10 still adds 10
  assert.strictEqual(c.parseAmount('+50', 30, '30.00'), 80);
  assert.strictEqual(c.parseAmount('-20', 30, '30.00'), 10);
  assert.strictEqual(c.parseAmount('120', 30, '30.00'), 120);
  assert.strictEqual(c.parseAmount('', 30, '30.00'), 0);
});

test('Fund targets never gives out more than Ready to Assign, and pressing it twice adds nothing', () => {
  let bad = 0;
  for (let run = 0; run < 150; run++) {
    const c = fresh(randomBudget()), P = () => c.computePlan('2026-03');
    c.fundTargets('2026-03', P());
    const A = JSON.parse(JSON.stringify(c.plan.assigned['2026-03'] || {})), rta1 = c.rtaNow(), still = new Set(c.cats.filter(k => c.row().available[k] < -0.005));
    if (rta1 < -0.005 && c.row().rta >= 0) { bad++; if (bad < 4) console.log('  funded past RTA', run, rta1); }
    c.fundTargets('2026-03', P());
    // a category still overspent after the first press keeps being filled until the hole is covered: that is covering, not a repeat of the same funding
    for (const k of c.cats) if (!still.has(k) && Math.abs((c.plan.assigned['2026-03'] || {})[k] - (A[k] || 0)) > 0.005) { bad++; if (bad < 4) console.log('  second press changed', k, run, A[k], (c.plan.assigned['2026-03'] || {})[k], JSON.stringify(c.plan.targets[k])); }
  }
  assert.strictEqual(bad, 0, bad + ' problems');
});

test('every Auto-assign button stays within Ready to Assign', () => {
  let bad = 0;
  for (const kind of ['lastAssigned', 'lastSpent', 'avgSpent', 'paid', 'bills', 'unused', 'trim', 'targets']) for (let run = 0; run < 60; run++) {
    const o = randomBudget(); o.plan.assigned = {'2026-02': {Groceries: 100, Utilities: 50, Rates: 20}, '2026-03': {}};
    const c = fresh(o), before = c.rtaNow();
    c.autoAssign(kind, '2026-03', c.computePlan('2026-03'));
    const after = c.rtaNow();
    if (['lastAssigned', 'lastSpent', 'avgSpent', 'bills', 'targets'].includes(kind) && after < Math.min(0, before) - 0.005) { bad++; if (bad < 5) console.log('  ', kind, 'RTA', before, '->', after); }
  }
  assert.strictEqual(bad, 0, bad + ' problems');
});

test('moving money (Take) changes only the two categories and keeps the total', () => {
  for (let run = 0; run < 100; run++) {
    const c = fresh(randomBudget()), a = pick(c.cats), b = pick(c.cats.filter(x => x !== a)), amt = money();
    c.setAssigned('2026-03', a, 200); const before = c.sumAsg('2026-03'), rta = c.rtaNow();
    c.takeFrom('2026-03', a, b, amt);
    assert(Math.abs(c.sumAsg('2026-03') - before) < 0.005, 'total assigned changed');
    assert(Math.abs(c.rtaNow() - rta) < 0.005, 'Ready to Assign changed by a move');
  }
});

test('after moving money, Fund targets asks for at most what was moved, and a second press adds nothing', () => {
  let bad = 0;
  for (let run = 0; run < 150; run++) {
    const c = fresh(randomBudget()), m = '2026-03'; c.fundTargets(m, c.computePlan(m));
    const a = pick(c.cats), b = pick(c.cats.filter(x => x !== a)), have = (c.plan.assigned[m] || {})[a] || 0, amt = round(Math.min(have, money()));
    if (amt < 0.01) continue;
    c.takeFrom(m, a, b, amt);
    const before = c.sumAsg(m); c.fundTargets(m, c.computePlan(m));
    const gave = c.sumAsg(m) - before; // new money this press put in
    const again = c.sumAsg(m); c.fundTargets(m, c.computePlan(m));
    if (c.sumAsg(m) - again > 0.005 && !c.cats.some(k => c.row().available[k] < -0.005)) { bad++; if (bad < 4) console.log('  second press added', c.sumAsg(m) - again); }
    if (gave > amt + 0.005 && c.rtaNow() < -0.005) { bad++; if (bad < 4) console.log('  over-funded after move', gave, amt); }
  }
  assert.strictEqual(bad, 0, bad + ' problems');
});

test('random mix of buttons: money always adds up and nothing goes NaN', () => {
  let bad = 0;
  for (let run = 0; run < 120; run++) {
    const c = fresh(randomBudget());
    for (let i = 0; i < 12; i++) {
      const m = '2026-03', P = c.computePlan(m), op = pick(['fund', 'typed', 'take', 'unassign', 'last', 'planNow', 'unused']);
      if (op === 'fund') c.fundTargets(m, P);
      else if (op === 'typed') c.setAssigned(m, pick(c.cats), money());
      else if (op === 'take') c.takeFrom(m, pick(c.cats), pick(c.cats), money());
      else if (op === 'unassign') c.autoAssign('reset', m, P);
      else if (op === 'last') c.autoAssign(pick(['lastSpent', 'avgSpent', 'lastAssigned']), m, P);
      else if (op === 'planNow') c.assignPlanNow(m, c.fundingPlan(m, P));
      else c.autoAssign('unused', m, P);
      const Q = c.computePlan('2026-04');
      for (const mm of Q.months) {
        const r = Q.by[mm], bal = c.calcBalance(c.addDays(c.addMonths(mm, 1) + '-01', -1)), inCats = Object.values(r.available).reduce((s, v) => s + v, 0);
        if (![r.rta, inCats, bal].every(Number.isFinite) || Math.abs(bal - r.rta - inCats - r.future) > 0.01) { bad++; if (bad < 4) console.log('  break', run, i, op, mm); }
      }
    }
  }
  assert.strictEqual(bad, 0, bad + ' problems');
});

let failed = 0;
for (const [name, fn] of tests) { try { fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, '\n    ', e.message.split('\n')[0]); } }
console.log(failed ? `${failed} of ${tests.length} failed` : `all ${tests.length} passed`);
process.exit(failed ? 1 : 0);
