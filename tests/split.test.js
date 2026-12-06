// Splitting costs: people on a trip, splitting an expense, your share in totals,
// balances with the fewest payments, Settle up, and paybacks.
const fs = require('fs');
const { openApp, appData, expense } = require('./helpers');

module.exports = async ({ browser, baseURL, check }) => {
  const { context, page: p } = await openApp(browser, baseURL, { data: appData({
    lastBackup: '2026-11-18', activeTripId: 'j',
    trips: [{ id: 'j', name: 'Japan', start: '2026-11-10', end: '2026-11-20', currency: 'USD' }],
    expenses: [expense({ id: 'lunch', tripId: 'j', date: '2026-11-11', amount: 10, note: 'Lunch' })],
  }) });
  const accept = () => p.once('dialog', d => d.accept());
  const trip = () => p.evaluate(() => tripById('j'));

  // People on the trip
  await p.click('.tabs button[data-view=trips]');
  await p.click('[data-edit-trip="j"]');
  await p.fill('#tripPeople', 'Alex, Sam, me, alex');
  await p.click('#tripSaveBtn');
  const t = await trip();
  check('people added; "me" and a repeat ignored', t.people.map(x => x.name).join() === 'Alex,Sam', t.people);
  check('trip list shows who is coming', /with Alex, Sam/.test(await p.textContent('#tripList')));
  const [A, S] = t.people.map(x => x.id);

  // Where the split controls show
  await p.click('.tabs button[data-view=add]');
  await p.selectOption('#expTrip', 'everyday');
  check('no split for Everyday (no other people)', await p.isHidden('#splitWrap'));
  await p.selectOption('#expTrip', 'j');
  check('split offered on a trip with people', await p.isVisible('#splitWrap'));
  await p.selectOption('#category', 'Cash withdrawal');
  check('no split for a cash withdrawal', await p.isHidden('#splitWrap'));
  await p.selectOption('#category', 'Food');

  const add = async ({ amount, note, paidBy, with: who }) => {
    await p.fill('#amount', String(amount));
    await p.fill('#note', note);
    await p.check('#splitOn');
    for (const b of await p.$$('#splitWith [data-person]')) {
      const id = await b.getAttribute('data-person');
      const on = (await b.getAttribute('class')) === 'on';
      if (on !== who.includes(id)) await b.click();
    }
    await p.selectOption('#paidBy', paidBy);
    const info = await p.textContent('#splitInfo');
    await p.click('#saveBtn');
    return info;
  };
  let info = await add({ amount: 90, note: 'Dinner', paidBy: 'me', with: ['me', A, S] });
  check('dinner: "Your share: $30.00, split 3 ways"', info === 'Your share: $30.00, split 3 ways. The rest is owed to you.', info);
  info = await add({ amount: 60, note: 'Taxi', paidBy: A, with: ['me', A] });
  check('taxi Alex paid: "You owe Alex $30.00"', /Your share: \$30\.00, split 2 ways\. You owe Alex \$30\.00/.test(info), info);
  info = await add({ amount: 30, note: 'Museum', paidBy: S, with: [A, S] });
  check('museum without you: not part of your spending', /^Not part of your spending/.test(info), info);
  const saved = await p.evaluate(() => Object.fromEntries(state.expenses.map(e => [e.note, [e.paidBy || 'me', (e.split || []).length]])));
  check('splits saved with who paid', JSON.stringify(saved) === JSON.stringify({ Lunch: ['me', 0], Dinner: ['me', 3], Taxi: [A, 2], Museum: [S, 2] }), saved);
  await add({ amount: 12, note: 'Coffee', paidBy: 'me', with: ['me'] });
  check('only you, paid by you: saved as not split', await p.evaluate(() => !state.expenses.find(e => e.note === 'Coffee').split));
  await p.evaluate(() => { state.expenses = state.expenses.filter(e => e.note !== 'Coffee'); save(); });

  // Totals and balances
  await p.click('.tabs button[data-view=summary]');
  const stat = label => p.evaluate(l => [...document.querySelectorAll('#summary .stat')].find(s => s.querySelector('.label').textContent.startsWith(l))?.querySelector('.value').textContent, label);
  check('total counts your share: 10 + 30 + 30 + 0 = $70.00', await stat('Total spent') === '$70.00', await stat('Total spent'));
  const rows = () => p.$$eval('#summary .balance-row .title', els => els.map(e => e.textContent.trim()));
  check('owed to you $30.00', await stat('Owed to you') === '$30.00', await stat('Owed to you'));
  check('fewest payments: Alex and Sam each owe you $15.00', JSON.stringify(await rows()) === JSON.stringify(['Alex owes you $15.00', 'Sam owes you $15.00']), await rows());
  check('hint says split expenses count your share', /Split expenses count your share only/.test(await p.textContent('#summary')));

  p.once('dialog', d => d.dismiss());
  await p.click('[data-settle="0"]');
  check('declining Settle up records nothing', await p.evaluate(() => state.settlements.length) === 0);
  let q = '';
  p.once('dialog', d => { q = d.message(); d.accept(); });
  await p.click('[data-settle="0"]');
  check('Settle up asks first', q === 'Record that Alex paid you $15.00?', q);
  check('after Alex pays: only Sam owes you $15.00', JSON.stringify(await rows()) === JSON.stringify(['Sam owes you $15.00']), await rows());
  check('payback listed', /Alex paid you \$15\.00/.test(await p.textContent('#summary')));
  accept();
  await p.click('[data-unsettle]');
  check('removing the payback restores the balance', (await rows()).length === 2, await rows());
  accept(); await p.click('[data-settle="0"]');
  accept(); await p.click('[data-settle="0"]');
  check('both paid: "All settled up"', /All settled up/.test(await p.textContent('#summary')) && await stat('Your balance') === 'Settled', await stat('Your balance'));

  // Removing someone who is in a split is refused
  await p.click('.tabs button[data-view=trips]');
  await p.click('[data-edit-trip="j"]');
  await p.fill('#tripPeople', 'Sam');
  await p.click('#tripSaveBtn');
  check('cannot remove Alex while he is in splits', (await trip()).people.length === 2);
  await p.click('#tripCancel');

  // Editing loads the split back
  await p.evaluate(() => { state.activeTripId = 'j'; renderTrips(); });
  const taxiId = await p.evaluate(() => state.expenses.find(e => e.note === 'Taxi').id);
  await p.click(`[data-edit="${taxiId}"]`);
  const form = await p.evaluate(() => ({ on: $('splitOn').checked, paidBy: $('paidBy').value, with: [...document.querySelectorAll('#splitWith .on')].map(b => b.textContent) }));
  check('editing reloads the split', form.on && form.paidBy === A && form.with.join() === 'You,Alex', form);
  await p.click('#cancelEdit');
  check('the Trips list shows the split and your share', /split 2 ways · Alex paid/.test(await p.textContent('#expenseList')) && /yours \$30\.00/.test(await p.textContent('#expenseList')));

  // CSV
  await p.click('.tabs button[data-view=report]');
  await p.selectOption('#reportTrip', 'j');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#exportDetailsCsv')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8').trim().split('\r\n');
  check('CSV has Paid by, Shared with, Your share', /,Paid by,Shared with,Your share \(USD\)$/.test(csv[0]), csv[0]);
  check('CSV museum row: Sam paid, Alex and Sam, your share 0.00', csv.some(r => /Museum.*,Sam,Alex; Sam,0\.00$/.test(r)), csv);
  check('CSV total is your share: 70.00', csv.at(-1).endsWith(',70.00'), csv.at(-1));

  // Rules checked directly
  const recon = await p.evaluate(([A]) => {
    state.expenses.push({ ...state.expenses[0], id: 'f1', currency: 'EUR', rate: 0.9, paidBy: 'me', split: undefined },
      { ...state.expenses[0], id: 'f2', currency: 'EUR', rate: 0.9, paidBy: A, split: ['me', A] });
    return reconcileExpenses().map(e => e.id);
  }, [A]);
  check('Reconcile lists only charges you paid', recon.includes('f1') && !recon.includes('f2'), recon);
  const plan = await p.evaluate(() => settleUp({ me: 50, a: -20, b: -30, c: 0 }));
  check('fewest payments clear everyone', JSON.stringify(plan) === JSON.stringify([{ from: 'b', to: 'me', amount: 30 }, { from: 'a', to: 'me', amount: 20 }]), plan);
  const thirds = await p.evaluate(() => settleUp({ me: 66.67, a: -33.33, b: -33.34 }).reduce((n, x) => n + x.amount, 0));
  check('uneven thirds still settle to the cent', Math.abs(thirds - 66.67) < 0.001, thirds);
  check('no page errors', !p.errors.length, p.errors);
  await context.close();
};
