'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SCHEDULE_INTERVAL_HOURS, STRIPE_SESSION_TTL_HOURS, REMINDER_THRESHOLD_HOURS, isOnlineReminderDue,
} = require('../services/cartAbandonment');

test('seuils de relance : due à partir du seuil, jamais après expiration de la session', () => {
  assert.equal(isOnlineReminderDue(0, 1.9), false);
  assert.equal(isOnlineReminderDue(0, 2), true);
  assert.equal(isOnlineReminderDue(1, 11), false);
  assert.equal(isOnlineReminderDue(1, 12), true);
  assert.equal(isOnlineReminderDue(2, 20), false, 'pas de 3e relance');
  assert.equal(isOnlineReminderDue(0, 25), false, 'session Stripe expirée');
});

test('à la cadence planifiée, les deux relances partent toujours avant l\'expiration (toute phase)', () => {
  for (let phase = 0; phase < SCHEDULE_INTERVAL_HOURS; phase += 0.25) {
    let reminders = 0;
    // ticks à phase, phase+6, phase+12... (l'âge du panier à chaque tick)
    for (let age = phase; age <= STRIPE_SESSION_TTL_HOURS; age += SCHEDULE_INTERVAL_HOURS) {
      if (isOnlineReminderDue(reminders, age)) reminders++;
    }
    assert.equal(reminders, REMINDER_THRESHOLD_HOURS.length, `phase ${phase} h : relances manquées`);
  }
});
