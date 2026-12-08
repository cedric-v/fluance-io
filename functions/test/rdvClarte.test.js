const test = require('node:test');
const assert = require('node:assert/strict');
const {nextRdvClarteDate, buildRdvClarteIcs} = require('../services/rdvClarte');

test('date exceptionnelle de décembre 2026 tant qu\'elle est future', () => {
  assert.equal(nextRdvClarteDate(new Date('2026-12-08T10:00:00Z')).toISOString(), '2026-12-17T13:00:00.000Z');
});

test('après le RDV de décembre : premier jeudi de janvier 2027 à 14h (CET)', () => {
  assert.equal(nextRdvClarteDate(new Date('2026-12-18T00:00:00Z')).toISOString(), '2027-01-07T13:00:00.000Z');
});

test('si le premier jeudi du mois est passé, on prend le mois suivant', () => {
  assert.equal(nextRdvClarteDate(new Date('2027-01-07T13:30:00Z')).toISOString(), '2027-02-04T13:00:00.000Z');
});

test('heure d\'été : 1er avril 2027 à 14h = 12:00 UTC', () => {
  assert.equal(nextRdvClarteDate(new Date('2027-03-26T00:00:00Z')).toISOString(), '2027-04-01T12:00:00.000Z');
});

test('le .ics est un VCALENDAR valide avec fins de ligne CRLF', () => {
  const ics = buildRdvClarteIcs({
    start: new Date('2027-01-07T13:00:00Z'), uid: 'abc', attendeeName: 'Jean; Dupont', attendeeEmail: 'user@example.com',
    now: new Date('2026-12-08T10:00:00Z'),
  });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART:20270107T130000Z\r\n/);
  assert.match(ics, /DTEND:20270107T140000Z\r\n/);
  assert.match(ics, /UID:abc@cedricv\.com\r\n/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
  assert.ok(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));
  assert.ok(!/[^\r]\n/.test(ics));
});
