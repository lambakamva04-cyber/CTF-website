// Run: node --test tools/subscriptions/test
// Fixtures are invented; they copy the *shape* of common receipts, not anyone's mail.
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../public/detect.js');

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 2);
const ago = (d) => NOW - d * DAY;
let n = 0;
const mail = (from, subject, snippet, daysAgo, body) => ({ id: 'm' + ++n, threadId: 't' + n, from, subject, snippet, date: ago(daysAgo), body });

test('amounts: rand, dollars, ISO codes and "Total in" lines', () => {
  assert.deepEqual(D.pickAmount('Invoice IN-1001: $12.03 due July 24'), { value: 12.03, currency: 'USD' });
  assert.deepEqual(D.pickAmount('Your account will be charged the following: Total in ZAR: 1 250.40*'), { value: 1250.4, currency: 'ZAR' });
  assert.deepEqual(D.pickAmount('Premium R99.00 per month'), { value: 99, currency: 'ZAR' });
  assert.deepEqual(D.pickAmount('Subtotal R80.00 VAT R12.00 Total R92.00'), { value: 92, currency: 'ZAR' });
  assert.deepEqual(D.pickAmount('You paid ZAR 1,299.00'), { value: 1299, currency: 'ZAR' });
  assert.equal(D.pickAmount('Your order of 3 items from WiR2 store'), null);
});

test('periods and cards', () => {
  assert.equal(D.periodIn('R59.99/month'), 'month');
  assert.equal(D.periodIn('billed annually'), 'year');
  assert.equal(D.periodIn('nothing here'), null);
  assert.equal(D.cardIn('The credit card ending in 4821 is your default'), '4821');
});

test('classify: charges, failures, cancellations, trials, marketing', () => {
  assert.equal(D.classify('Your invoice is available Invoice IN-2: $5.00'), 'charge');
  assert.equal(D.classify('Your Acme Cloud payment failed. We could not charge your card'), 'failed');
  assert.equal(D.classify('Your Acme Cloud subscription has ended'), 'cancelled');
  assert.equal(D.classify('Your free trial ends in 7 days'), 'trial');
  assert.equal(D.classify('Webinar: what\'s new this quarter, register now'), 'other');
  assert.equal(D.classify('Start your free trial today - 50% off sale'), 'other');
  assert.equal(D.classify('Verify your email address'), 'other');
});

test('merchant names: known domains, billers, "via" senders, Google Play', () => {
  assert.equal(D.merchantForEmail('Amazon Web Services <invoicing@aws.com>', 'Billing Statement Available', '').name, 'AWS');
  assert.equal(D.merchantForEmail('Cloudflare <noreply@notify.cloudflare.com>', 'Your invoice is available', '').name, 'Cloudflare');
  assert.equal(D.merchantForEmail('Acme (via Polar) <acme@notifications.polar.sh>', 'Your Acme Cloud payment failed', '').name, 'Acme');
  assert.equal(D.merchantForEmail('Stripe <receipts@stripe.com>', 'Your receipt from Widget Labs #1234-5678', '').name, 'Widget Labs');
  assert.equal(D.merchantForEmail('service@paypal.com', 'You sent an automatic payment to Fake Music Co', '').name, 'Fake Music Co');
  const play = D.merchantForEmail('Google Play <googleplay-noreply@google.com>', 'Your Google Play Order Receipt from Mar 3, 2026',
    'Item Price Tunes Premium (Tunes AB) R59.99/month Total: R59.99/month');
  assert.equal(play.name, 'Tunes Premium (Google Play)');
  assert.equal(play.cancel, D.GOOGLE_PLAY);
  assert.equal(D.merchantForEmail('Netflix <info@account.netflix.com>', 'Your payment', '').cancel, 'https://www.netflix.com/cancelplan');
});

test('monthly invoices become one active monthly subscription with a total', () => {
  const msgs = [0, 1, 2, 3].map((i) => mail('Cloudflare <noreply@notify.cloudflare.com>', 'Your invoice is available',
    'Invoice IN-' + i + ': $12.03 due', 5 + i * 30.4));
  const subs = D.analyze(msgs.map(D.fromEmail), NOW);
  assert.equal(subs.length, 1);
  const s = subs[0];
  assert.equal(s.name, 'Cloudflare');
  assert.equal(s.cycle, 'month');
  assert.equal(s.cycleFrom, 'dates');
  assert.equal(s.status, 'active');
  assert.equal(s.confidence, 'high');
  assert.deepEqual(s.amount, { value: 12.03, currency: 'USD' });
  assert.equal(s.monthly, 12.03);
  assert.ok(s.next > NOW - DAY && s.next < NOW + 31 * DAY, 'next charge falls within the coming month');
  assert.deepEqual(D.totals(subs), { USD: 12.03 });
});

test('the amount can come from the body when the subject and preview have none', () => {
  const m = mail('Amazon Web Services <invoicing@aws.com>', 'Amazon Web Services Billing Statement Available [Account: 000000000000]',
    'Greetings from Amazon Web Services, This e-mail confirms that your latest billing statement is available.', 2,
    'Your account will be charged the following: Total in ZAR: 310.55* The credit card ending in 4821 is currently your default payment method.');
  assert.equal(D.needsBody({ subject: m.subject, snippet: m.snippet }), true);
  const e = D.fromEmail(m);
  assert.deepEqual(e.amount, { value: 310.55, currency: 'ZAR' });
  assert.equal(e.card, '4821');
});

test('a failed renewal after charges shows as failing, a cancellation as cancelled', () => {
  const via = 'Acme (via Polar) <acme@notifications.polar.sh>';
  const evs = [
    mail(via, 'Your Acme Cloud receipt', 'Thanks for your payment of $20.00 for Acme Cloud, billed monthly', 95),
    mail(via, 'Your Acme Cloud receipt', 'Thanks for your payment of $20.00 for Acme Cloud, billed monthly', 64),
    mail(via, 'Your Acme Cloud payment failed', 'We couldn’t charge your card on file for your subscription renewal', 33),
  ].map(D.fromEmail);
  let [s] = D.analyze(evs, NOW);
  assert.equal(s.name, 'Acme');
  assert.equal(s.status, 'failing');
  evs.push(D.fromEmail(mail(via, 'Your Acme Cloud subscription has ended', 'Your subscription was canceled', 10)));
  [s] = D.analyze(evs, NOW);
  assert.equal(s.status, 'cancelled');
});

test('trials without charges show as trials; marketing and security mail is dropped', () => {
  const evs = [
    mail('Twilio <noreply@twilio.com>', 'Your free trial ends in 7 days', 'Upgrade to keep your numbers', 20),
    mail('Twilio <teamtwilio@team.twilio.com>', 'Webinar: see what shipped', 'Save your spot', 15),
    mail('Some App <noreply@someapp.io>', 'New device signed in to your account', 'If this was you...', 3),
  ].map(D.fromEmail);
  assert.equal(evs[1], null);
  assert.equal(evs[2], null);
  const subs = D.analyze(evs, NOW);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].status, 'trial');
});

test('a single receipt with no plan language is low confidence; old charges are lapsed', () => {
  const one = D.analyze([D.fromEmail(mail('Shop <orders@shop.example>', 'Your receipt', 'Total R450.00', 40))], NOW);
  assert.equal(one[0].confidence, 'low');
  const old = [400, 370, 340].map((d) => D.fromEmail(mail('Netflix <info@account.netflix.com>', 'Your receipt', 'Total R99.00 monthly', d)));
  assert.equal(D.analyze(old, NOW)[0].status, 'lapsed');
});

test('bank statement CSV: negatives are money out, recurring lines group, preamble is skipped', () => {
  const csv = [
    'Account,Cheque account',
    'Statement period,2026-08-01 to 2026-11-30',
    '',
    'Date,Description,Amount,Balance',
    '2026/08/05,"POS PURCHASE NETFLIX.COM 4821*1234",-199.00,1000.00',
    '2026/09/05,"POS PURCHASE NETFLIX.COM 4821*1234",-199.00,900.00',
    '2026/10/05,"POS PURCHASE NETFLIX.COM 4821*1234",-199.00,800.00',
    '2026/11/05,"POS PURCHASE NETFLIX.COM 4821*1234",-199.00,700.00',
    '2026/08/20,"DEBIT ORDER GYMCO FITNESS 88812",-450.00,500.00',
    '2026/09/20,"DEBIT ORDER GYMCO FITNESS 88813",-450.00,400.00',
    '2026/10/20,"DEBIT ORDER GYMCO FITNESS 88814",-450.00,300.00',
    '2026/11/20,"DEBIT ORDER GYMCO FITNESS 88815",-450.00,200.00',
    '2026/11/25,SALARY,25000.00,25200.00',
    '2026/11/26,"POS PURCHASE CORNER CAFE",-48.50,25151.50',
  ].join('\n');
  const r = D.fromStatement(csv, 'bank.csv');
  assert.equal(r.error, null);
  const subs = D.analyze(r.events, NOW);
  const netflix = subs.find((s) => s.name === 'Netflix');
  const gym = subs.find((s) => /Gymco/.test(s.name));
  assert.ok(netflix && gym, 'both recurring lines found');
  assert.equal(netflix.cycle, 'month');
  assert.deepEqual(netflix.amount, { value: 199, currency: 'ZAR' });
  assert.equal(netflix.cancel, 'https://www.netflix.com/cancelplan');
  assert.equal(gym.monthly, 450);
  assert.ok(!subs.some((s) => /Salary/i.test(s.name)), 'income is not a subscription');
  assert.equal(subs.find((s) => /Corner/.test(s.name)).confidence, 'low');
});

test('Google Pay style CSV: positive amounts, status column, product column', () => {
  const csv = [
    'Time,Transaction ID,Description,Product,Payment method,Status,Amount',
    '"Aug 3, 2026, 10:12:31 AM GMT+02:00",GPA.1,Tunes Premium,Google Play Store,Visa ••••4821,Complete,R59.99',
    '"Sep 3, 2026, 10:12:31 AM GMT+02:00",GPA.2,Tunes Premium,Google Play Store,Visa ••••4821,Complete,R59.99',
    '"Oct 3, 2026, 10:12:31 AM GMT+02:00",GPA.3,Tunes Premium,Google Play Store,Visa ••••4821,Complete,R59.99',
    '"Oct 9, 2026, 9:00:00 AM GMT+02:00",GPA.4,Some Game Coins,Google Play Store,Visa ••••4821,Refunded,R25.00',
  ].join('\n');
  const r = D.fromStatement(csv, 'Google Pay');
  assert.equal(r.events.length, 3);
  assert.equal(r.skipped, 1);
  const subs = D.analyze(r.events, NOW);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].cycle, 'month');
  assert.equal(subs[0].amount.value, 59.99);
});

test('dates: day-first statements, ISO, and month names', () => {
  assert.equal(D.parseDate('05/11/2026'), Date.UTC(2026, 10, 5));
  assert.equal(D.parseDate('2026-11-05'), Date.UTC(2026, 10, 5));
  assert.equal(D.parseDate('5 Nov 2026'), Date.UTC(2026, 10, 5));
  assert.equal(D.parseDate('Nov 5, 2026, 10:00:00 AM GMT+02:00'), Date.UTC(2026, 10, 5));
});
