'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {isStalePendingBooking, BOOKING_STATUS, PENDING_EXPIRY_HOURS} = require('../services/bookingService');

const now = new Date('2026-12-10T12:00:00Z');
const hoursAgo = (h) => new Date(now.getTime() - h * 3600 * 1000);

test('une réservation pending de plus de 48 h est périmée', () => {
  assert.equal(PENDING_EXPIRY_HOURS, 48);
  assert.equal(isStalePendingBooking({status: BOOKING_STATUS.PENDING, createdAt: hoursAgo(49)}, now), true);
  assert.equal(isStalePendingBooking({status: BOOKING_STATUS.PENDING, createdAt: hoursAgo(47)}, now), false);
});

test('seules les réservations pending peuvent expirer', () => {
  for (const status of [BOOKING_STATUS.CONFIRMED, BOOKING_STATUS.PENDING_CASH, BOOKING_STATUS.CANCELLED]) {
    assert.equal(isStalePendingBooking({status, createdAt: hoursAgo(500)}, now), false, status);
  }
});

test('timestamps Firestore, dates invalides et données manquantes', () => {
  assert.equal(isStalePendingBooking(
      {status: BOOKING_STATUS.PENDING, createdAt: {toDate: () => hoursAgo(60)}}, now), true);
  assert.equal(isStalePendingBooking({status: BOOKING_STATUS.PENDING, createdAt: 'pas une date'}, now), false);
  assert.equal(isStalePendingBooking({status: BOOKING_STATUS.PENDING}, now), false);
  assert.equal(isStalePendingBooking(null, now), false);
});
