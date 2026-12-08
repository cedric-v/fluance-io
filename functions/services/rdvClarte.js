/**
 * RDV Clarté (cedricv.com) — date du prochain rendez-vous et invitation .ics.
 *
 * ⚠️ La règle de date DOIT rester identique à celle de cedricv.com
 * (repo cedric-v, src/_data/rdvClarte.js) : premier jeudi de chaque mois à 14h,
 * heure de Zurich. L'éventuelle date exceptionnelle (OVERRIDE_DATE) n'a de sens
 * que tant qu'elle est dans le futur ; une fois passée, les deux côtés
 * retombent sur la règle.
 */

const TIMEZONE = 'Europe/Zurich';
const START_HOUR = 14;
const DURATION_MIN = 60;
const OVERRIDE_DATE = '2026-12-17T14:00:00+01:00';
const SITE_URL = 'https://cedricv.com/rdv/clarte/';

function zoneOffsetMs(utcMs) {
  const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: TIMEZONE, hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', second: 'numeric',
      }).formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]),
  );
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
    Math.floor(utcMs / 1000) * 1000;
}

function zurichToDate(y, m, d, h) {
  const guess = Date.UTC(y, m, d, h);
  let ms = guess - zoneOffsetMs(guess);
  ms = guess - zoneOffsetMs(ms);
  return new Date(ms);
}

function firstThursday(y, m) {
  const dow = new Date(Date.UTC(y, m, 1)).getUTCDay();
  return 1 + ((4 - dow + 7) % 7);
}

/** Prochain RDV Clarté strictement après `now`. */
function nextRdvClarteDate(now = new Date()) {
  if (OVERRIDE_DATE) {
    const o = new Date(OVERRIDE_DATE);
    if (o.getTime() > now.getTime()) return o;
  }
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth();
  for (let i = 0; i < 3; i++) {
    const d = zurichToDate(y, m, firstThursday(y, m), START_HOUR);
    if (d.getTime() > now.getTime()) return d;
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
  }
  return null;
}

function icsDate(d) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function icsEscape(text) {
  return String(text || '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
}

// Les lignes ICS sont limitées à 75 octets : repli par CRLF + espace.
function icsFold(line) {
  const out = [];
  let rest = line;
  while (Buffer.byteLength(rest) > 75) {
    let cut = 75;
    while (Buffer.byteLength(rest.slice(0, cut)) > 75) cut -= 1;
    out.push(rest.slice(0, cut));
    rest = ' ' + rest.slice(cut);
  }
  out.push(rest);
  return out.join('\r\n');
}

/** Fichier .ics (un événement) prêt à être joint à un e-mail. */
function buildRdvClarteIcs({start, uid, attendeeName, attendeeEmail, now = new Date()}) {
  const end = new Date(start.getTime() + DURATION_MIN * 60 * 1000);
  const description = [
    'RDV Clarté (en ligne, via KMeet).',
    attendeeName || attendeeEmail ? `Participant·e : ${attendeeName || ''} ${attendeeEmail ? `<${attendeeEmail}>` : ''}`.trim() : '',
    `Infos : ${SITE_URL}`,
  ].filter(Boolean).join('\n');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//cedricv.com//RDV Clarte//FR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}@cedricv.com`,
    `DTSTAMP:${icsDate(now)}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsEscape('RDV Clarté')}`,
    `DESCRIPTION:${icsEscape(description)}`,
    `LOCATION:${icsEscape('En ligne (KMeet)')}`,
    `URL:${SITE_URL}`,
    'STATUS:CONFIRMED',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:RDV Clarté dans 1 heure',
    'TRIGGER:-PT1H',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

module.exports = {nextRdvClarteDate, buildRdvClarteIcs, TIMEZONE};
