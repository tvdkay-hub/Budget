// Budget maths tests: runs money.js on its own with small made-up budgets and checks Ready to Assign, carry-over, overspending
// (computePlan) and the balance (calcBalance) against answers worked out by hand. "Today" is fixed at TODAY, so the answers
// don't change from day to day. Run with: node tests/money-tests.js
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const money = fs.readFileSync(path.join(__dirname, '..', 'money.js'), 'utf8').replace(/^(const|let) /gm, 'var '); // so its top-level names land on the test's context
const TODAY = '2026-03-15';

// Every test starts from this budget: it began in January with $1000 in the bank (as at the cut-off, 31 Dec).
// January: pay $2000, groceries $120 and dining $130 spent; $500 assigned to groceries and $100 to dining.
const tx = (date, amount, cat, more = {}) => ({date, amount, cat, ...more});
const baseTxns = () => [tx('2026-01-15', 2000, 'Pay & Tax Refunds'), tx('2026-01-20', -120, 'Groceries'), tx('2026-01-22', -130, 'Dining & Takeaway')];
const baseAssigned = () => ({'2026-01': {Groceries: 500, 'Dining & Takeaway': 100}});

// o: txns (added to the base ones), assigned ({month: {cat: amount}}, added to the base), plan (other plan fields), accounts, splits,
// pairs ([[id, id]]: moves between your own accounts, as findInternal would pair them)
function budget(o = {}) {
  const c = vm.createContext({console});
  vm.runInContext(`var RealDate = Date; Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : ['${TODAY}T12:00:00'])); } static now() { return new RealDate('${TODAY}T12:00:00').getTime(); } };
    var txns = [], plan = {}, accounts = [], overrides = {}, payeeRules = {}, keywordRules = [], privateRules = [], splits = {}, KIND = {}, cache = null, internal = new Map(), refunds = new Map();`, c);
  vm.runInContext(money, c);
  const assigned = baseAssigned();
  for (const [m, cats] of Object.entries(o.assigned || {})) assigned[m] = {...assigned[m], ...cats};
  c.plan = Object.assign({start: '2026-01', cutoff: '2025-12-31', opening: 1000, assigned, adjust: [], custom: [], removed: [], merged: {}, hidden: [], acctCat: {}}, o.plan);
  c.accounts = o.accounts || [{id: '', name: 'Spending'}];
  c.splits = o.splits || {};
  c.KIND = Object.fromEntries(c.allCats()); // as compute() in app.html does
  c.txns = [...baseTxns(), ...(o.txns || [])];
  c.txns.forEach((t, i) => { t.id = t.id || 't' + i; t.split = c.splitOf(t); });
  const byId = new Map(c.txns.map(t => [t.id, t]));
  c.internal = new Map();
  for (const [a, b] of o.pairs || []) { c.internal.set(a, byId.get(b)); c.internal.set(b, byId.get(a)); }
  c.cache = {months: [...new Set(c.txns.map(t => t.date.slice(0, 7)))].sort()};
  c.month = m => c.computePlan(m).by[m];
  return c;
}
const near = (a, b, msg) => assert(Math.abs(a - b) < 0.005, `${msg}: ${a} should be ${b}`);

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('Ready to Assign is the starting balance plus pay, less what is assigned', () => {
  const jan = budget().month('2026-01');
  assert.strictEqual(jan.inflow, 2000);
  assert.strictEqual(jan.assignedTotal, 600);
  assert.strictEqual(jan.rta, 2400); // 1000 + 2000 - 600
});

test('money assigned to a later month comes off Ready to Assign now, and only once', () => {
  const c = budget({assigned: {'2026-02': {Groceries: 300}}});
  assert.strictEqual(c.month('2026-01').rta, 2100); // 2400 - 300 set aside for February
  assert.strictEqual(c.month('2026-01').future, 300);
  assert.strictEqual(c.month('2026-02').rta, 2070); // 2100, less January's $30 dining overspend
  assert.strictEqual(c.month('2026-03').rta, 2070);
});

test('unspent money rolls over to next month', () => {
  const c = budget({assigned: {'2026-02': {Groceries: 300}}, txns: [tx('2026-02-10', -200, 'Groceries')]});
  assert.strictEqual(c.month('2026-01').available.Groceries, 380); // 500 - 120
  assert.strictEqual(c.month('2026-02').carry.Groceries, 380);
  assert.strictEqual(c.month('2026-02').available.Groceries, 480); // 380 + 300 - 200
  assert.strictEqual(c.month('2026-03').carry.Groceries, 480);
  assert.strictEqual(c.month('2026-03').available.Groceries, 480);
});

test('overspending: the category starts next month at $0 and the shortfall comes off next month\'s Ready to Assign', () => {
  const c = budget(), jan = c.month('2026-01'), feb = c.month('2026-02'), mar = c.month('2026-03');
  assert.strictEqual(jan.available['Dining & Takeaway'], -30); // 100 - 130
  assert.strictEqual(jan.over, -30);
  assert.strictEqual(jan.rta, 2400, 'not taken off in the month it happened');
  assert.strictEqual(feb.carry['Dining & Takeaway'], 0);
  assert.strictEqual(feb.available['Dining & Takeaway'], 0);
  assert.strictEqual(feb.overLast, -30);
  assert.strictEqual(feb.rta, 2370);
  assert.strictEqual(mar.rta, 2370, 'taken off once, not every month');
});

test('transactions before the budget started don\'t count, but still show in spending history', () => {
  const c = budget({txns: [tx('2025-12-31', 500, 'Pay & Tax Refunds'), tx('2025-12-20', -50, 'Groceries')]}), P = c.computePlan('2026-01');
  assert.strictEqual(P.months[0], '2026-01');
  assert.strictEqual(P.by['2026-01'].inflow, 2000);
  assert.strictEqual(P.by['2026-01'].activity.Groceries, -120);
  assert.strictEqual(P.by['2026-01'].rta, 2400);
  assert.strictEqual(P.spent('2025-12', 'Groceries'), 50);
});

test('moves between your own accounts don\'t count, unless the other side is from before the budget started', () => {
  const accounts = [{id: '', name: 'Spending'}, {id: 'sv', name: 'Savings'}];
  const move = [tx('2026-01-25', -400, 'Transfers', {id: 'out'}), tx('2026-01-25', 400, 'Transfers', {acct: 'sv', id: 'in'})];
  const paired = budget({accounts, txns: move, pairs: [['out', 'in']]}).month('2026-01');
  assert.strictEqual(paired.inflow, 2000);
  assert.strictEqual(paired.activity.Transfers, 0);
  assert.strictEqual(paired.rta, 2400);
  const unpaired = budget({accounts, txns: move}).month('2026-01'); // shows the pairing is what keeps them out
  assert.strictEqual(unpaired.inflow, 2400);
  assert.strictEqual(unpaired.activity.Transfers, -400);
  // $300 taken out of savings on the cut-off day reaches Spending on 2 Jan: the savings side is in the starting balance, so this is new money
  const straddle = budget({accounts, txns: [tx('2025-12-31', -300, 'Transfers', {acct: 'sv', id: 's1'}), tx('2026-01-02', 300, 'Transfers', {id: 's2'})], pairs: [['s1', 's2']]}).month('2026-01');
  assert.strictEqual(straddle.inflow, 2300);
  assert.strictEqual(straddle.rta, 2700);
});

test('money paid into an account kept in one category counts there, not in Ready to Assign', () => {
  const c = budget({accounts: [{id: '', name: 'Spending'}, {id: 'sv', name: 'Joint Savings'}], plan: {acctCat: {sv: 'Savings & Investing'}},
    txns: [tx('2026-01-28', 250, 'Savings & Investing', {acct: 'sv'})]}), jan = c.month('2026-01');
  assert.strictEqual(jan.inflow, 2000);
  assert.strictEqual(jan.activity['Savings & Investing'], 250);
  assert.strictEqual(jan.available['Savings & Investing'], 250);
  assert.strictEqual(jan.rta, 2400);
});

test('a split transaction counts in each part\'s category; a split that doesn\'t add up is ignored', () => {
  const shop = [tx('2026-01-10', -100, 'Shopping', {id: 'sp'})];
  const ok = budget({txns: shop, splits: {sp: [{cat: 'Groceries', amount: -60}, {cat: 'Family', amount: -40}]}}).month('2026-01');
  assert.strictEqual(ok.activity.Groceries, -180);
  assert.strictEqual(ok.activity.Family, -40);
  assert.strictEqual(ok.activity.Shopping, 0);
  const bad = budget({txns: shop, splits: {sp: [{cat: 'Groceries', amount: -60}, {cat: 'Family', amount: -30}]}}).month('2026-01');
  assert.strictEqual(bad.activity.Groceries, -120);
  assert.strictEqual(bad.activity.Shopping, -100);
});

test('a reconcile adjustment changes Ready to Assign and the balance from its date', () => {
  const c = budget({plan: {adjust: [{date: '2026-02-10', amount: -25}]}});
  assert.strictEqual(c.month('2026-01').rta, 2400);
  assert.strictEqual(c.month('2026-02').adj, -25);
  assert.strictEqual(c.month('2026-02').rta, 2345); // 2370 - 25
  assert.strictEqual(c.calcBalance('2026-02-09'), 2750);
  assert.strictEqual(c.calcBalance('2026-02-10'), 2725);
});

test('the balance on a given day, including days before the budget started', () => {
  const c = budget({txns: [tx('2025-12-20', -50, 'Groceries')]});
  assert.strictEqual(c.calcBalance('2025-12-19'), 1050, 'worked back from the starting balance');
  assert.strictEqual(c.calcBalance('2025-12-20'), 1000);
  assert.strictEqual(c.calcBalance('2025-12-31'), 1000);
  assert.strictEqual(c.calcBalance('2026-01-15'), 3000);
  assert.strictEqual(c.calcBalance('2026-01-21'), 2880);
  assert.strictEqual(c.calcBalance('2026-01-31'), 2750);
  assert.strictEqual(c.month('2026-01').cash, 2750, 'the budget\'s money matches the balance');
});

test('a card paid off over time: payments come out of its Credit Card category, from the day it was ticked', () => {
  const card = since => ({plan: {custom: [{name: 'Credit Card', kind: 'expense', group: 'Bills & commitments'}]}, assigned: {'2026-01': {'Credit Card': 200}},
    accounts: [{id: '', name: 'Spending'}, {id: 'cc', name: 'Mastercard', carry: true, carrySince: since}],
    txns: [tx('2026-01-25', -200, 'Transfers', {id: 'pay'}), tx('2026-01-25', 200, 'Transfers', {acct: 'cc', id: 'got'})], pairs: [['pay', 'got']]});
  const jan = budget(card('2026-01-01')).month('2026-01');
  assert.strictEqual(jan.activity['Credit Card'], -200);
  assert.strictEqual(jan.available['Credit Card'], 0);
  assert.strictEqual(jan.cardPaid, 200);
  assert.strictEqual(jan.inflow, 2000);
  assert.strictEqual(jan.rta, 2200); // 2400 - 200 assigned to the card
  const before = budget(card('2026-02-01')).month('2026-01'); // ticked in February: January's payment is just a move between accounts
  assert.strictEqual(before.activity['Credit Card'], 0);
  assert.strictEqual(before.available['Credit Card'], 200);
  assert.strictEqual(before.cardPaid, 0);
});

test('hidden categories still count, and come back into view when overspent', () => {
  const pets = {plan: {hidden: ['Pets']}, assigned: {'2026-01': {Pets: 40}}, txns: [tx('2026-01-12', -40, 'Pets')]};
  const quiet = budget(pets).computePlan('2026-03');
  assert(!quiet.budgetCats.includes('Pets'));
  assert(quiet.hiddenCats.includes('Pets'));
  assert.strictEqual(quiet.by['2026-01'].rta, 2360); // the $40 assigned still came off
  const over = budget({...pets, txns: [...pets.txns, tx('2026-03-05', -30, 'Pets')]}).computePlan('2026-03');
  assert(over.budgetCats.includes('Pets'));
  assert.strictEqual(over.by['2026-03'].available.Pets, -30);
});

test('changing the plan or adding a transaction gives a fresh answer, not an old saved one', () => {
  const c = budget();
  assert.strictEqual(c.month('2026-01').rta, 2400);
  c.plan.assigned['2026-01'].Groceries = 400;
  assert.strictEqual(c.month('2026-01').rta, 2500);
  c.txns.push(tx('2026-01-29', 100, 'Pay & Tax Refunds', {id: 'x'}));
  assert.strictEqual(c.month('2026-01').rta, 2600);
});

// For every month: what's left in all categories + Ready to Assign + money assigned to later months = the money you have,
// and the money you have = the balance (plus what's gone to a carried card, which comes out of the card's category, not the balance)
const addsUp = (c, why) => {
  const P = c.computePlan(TODAY.slice(0, 7));
  for (const m of P.months) {
    const r = P.by[m], left = Object.values(r.available).reduce((s, v) => s + v, 0);
    near(left + r.rta + r.future, r.cash, `${why} ${m}: categories + Ready to Assign + later months vs money you have`);
    near(r.cash + r.cardPaid, c.calcBalance(c.addDays(c.addMonths(m, 1) + '-01', -1)), `${why} ${m}: money you have vs balance`);
  }
};

test('the money always adds up, with everything above in one budget', () => {
  addsUp(budget(), 'base');
  addsUp(budget({
    plan: {custom: [{name: 'Credit Card', kind: 'expense', group: 'Bills & commitments'}], acctCat: {sv: 'Savings & Investing'}, hidden: ['Pets'], adjust: [{date: '2026-02-10', amount: -25.37}]},
    accounts: [{id: '', name: 'Spending'}, {id: 'sv', name: 'Joint Savings'}, {id: 'cc', name: 'Mastercard', carry: true, carrySince: '2026-01-01'}],
    assigned: {'2026-01': {'Credit Card': 150, Pets: 40}, '2026-02': {Groceries: 310.55, Shopping: 80}, '2026-04': {Groceries: 450}},
    splits: {sp: [{cat: 'Groceries', amount: -61.19}, {cat: 'Family', amount: -38.81}]},
    pairs: [['out', 'in'], ['s1', 's2'], ['pay', 'got']],
    txns: [tx('2025-12-20', -50, 'Groceries'), tx('2026-01-10', -100, 'Shopping', {id: 'sp'}), tx('2026-01-12', -40, 'Pets'),
      tx('2026-01-25', -400, 'Transfers', {id: 'out'}), tx('2026-01-25', 400, 'Transfers', {acct: 'sv', id: 'in'}),
      tx('2025-12-31', -300, 'Transfers', {acct: 'sv', id: 's1'}), tx('2026-01-02', 300, 'Transfers', {id: 's2'}),
      tx('2026-01-28', 250, 'Savings & Investing', {acct: 'sv'}), tx('2026-01-30', -210.4, 'Transfers', {id: 'pay'}), tx('2026-01-30', 210.4, 'Transfers', {acct: 'cc', id: 'got'}),
      tx('2026-02-03', -89.99, 'Shopping', {acct: 'cc'}), tx('2026-02-15', 2000, 'Pay & Tax Refunds'), tx('2026-02-18', -333.33, 'Groceries'), tx('2026-03-05', -30, 'Pets')]}), 'mixed');
});

test('a rule with an amount sends one payee\'s payments to different categories by size (and beats a plain payee rule)', () => {
  const c = budget();
  c.keywordRules = [{kw: 'aa insurance', cat: 'Insurance'}, {kw: 'aa insurance', cat: 'AA house', amt: 282.71}, {kw: 'aa insurance', cat: 'AA contents', amt: 52.92}, {kw: 'aa insurance', cat: 'AA car', amt: 14.14}];
  const pay = amount => ({id: 'x' + amount, date: '2026-02-16', amount, party: 'AA Insurance', desc: 'DIRECT DEBIT'});
  const cat = v => c.categorise(pay(v));
  assert.strictEqual(cat(-282.71), 'AA house');
  assert.strictEqual(cat(-282.81), 'AA house'); // the bank's amount drifts a little
  assert.strictEqual(cat(-53.68), 'AA contents'); // last year's contents price, within 3%
  assert.strictEqual(cat(-14.13), 'AA car');
  assert.strictEqual(cat(-99), 'Insurance'); // nothing about that size: the plain rule
  c.payeeRules = {[c.normPayee(pay(1))]: 'Insurance'};
  assert.strictEqual(cat(-52.92), 'AA contents'); // an amount rule wins over a payee rule
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}
console.log(failed ? `${failed} of ${tests.length} failed` : `all ${tests.length} passed`);
process.exit(failed ? 1 : 0);
