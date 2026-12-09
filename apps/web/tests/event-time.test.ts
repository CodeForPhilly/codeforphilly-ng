import { describe, expect, it } from 'vitest';
import {
  addMinutesToWallClock,
  agendaDayHeading,
  agendaItemDate,
  agendaItemTimes,
  eventDateBlock,
  eventMonthHeading,
  formatCompactRange,
  formatEventTime,
  formatEventTimeOnly,
  googleCalendarUrl,
  outlookCalendarUrl,
  phillyWallClockToUtc,
  shiftOneMonthInPhilly,
  utcToPhillyWallClock,
} from '../src/lib/event-time.js';

const NOW_2026 = new Date('2026-10-13T12:00:00Z');

describe('formatEventTime', () => {
  it('formats a same-day event in Philly time with the zone abbreviation', () => {
    // 2026-11-03 18:00 EST = 23:00Z
    expect(formatEventTime('2026-11-03T23:00:00Z', '2026-11-04T01:30:00Z', { now: NOW_2026 })).toBe(
      'Tue, Nov 3 · 6:00–8:30 PM EST',
    );
  });

  it('uses EDT in summer', () => {
    expect(formatEventTime('2026-07-07T22:00:00Z', '2026-07-08T00:30:00Z', { now: NOW_2026 })).toBe(
      'Tue, Jul 7 · 6:00–8:30 PM EDT',
    );
  });

  it('carries both meridiems when a same-day range crosses noon', () => {
    expect(formatEventTimeOnly('2026-11-07T16:00:00Z', '2026-11-07T18:00:00Z')).toBe('11:00 AM–1:00 PM EST');
  });

  it('formats a multi-day event', () => {
    expect(formatEventTime('2026-03-31T22:00:00Z', '2026-05-11T01:00:00Z', { now: NOW_2026 })).toBe(
      'Tue, Mar 31, 6:00 PM – Sun, May 10, 9:00 PM EDT',
    );
  });

  it('appends the year only outside the current year', () => {
    expect(formatEventTime('2025-11-04T23:00:00Z', '2025-11-05T01:30:00Z', { now: NOW_2026 })).toBe(
      'Tue, Nov 4, 2025 · 6:00–8:30 PM EST',
    );
  });

  it('long style spells out weekday and month', () => {
    expect(
      formatEventTime('2026-11-03T23:00:00Z', '2026-11-04T01:30:00Z', { style: 'long', now: NOW_2026 }),
    ).toBe('Tuesday, November 3 · 6:00–8:30 PM EST');
  });

  it('ignores the browser zone (a UTC-late time stays on the Philly date)', () => {
    // 23:00Z on Nov 3 is still Nov 3 in Philly, though Nov 4 in UTC+2.
    expect(eventDateBlock('2026-11-03T23:00:00Z')).toEqual({ dow: 'Tue', day: '3', mon: 'Nov' });
  });
});

describe('list helpers', () => {
  it('month heading', () => {
    expect(eventMonthHeading('2026-11-03T23:00:00Z')).toBe('November 2026');
    // 2026-12-01T03:00Z is still November 30 in Philly.
    expect(eventMonthHeading('2026-12-01T03:00:00Z')).toBe('November 2026');
  });

  it('compact agenda range', () => {
    expect(formatCompactRange('2026-11-03T23:00:00Z', '2026-11-04T02:00:00Z')).toBe('6–9pm');
    expect(formatCompactRange('2026-11-03T14:00:00Z', '2026-11-04T00:00:00Z')).toBe('9am–7pm');
    expect(formatCompactRange('2026-11-03T23:30:00Z', null)).toBe('6:30pm');
    // 6:00–8:30 PM EST: start drops its minutes and meridiem, end keeps both.
    expect(formatCompactRange('2026-11-03T23:00:00Z', '2026-11-04T01:30:00Z')).toBe('6–8:30pm');
    // 11:30 AM–1 PM EST crosses noon, so both ends carry a meridiem.
    expect(formatCompactRange('2026-11-03T16:30:00Z', '2026-11-03T18:00:00Z')).toBe('11:30am–1pm');
  });

  it('agenda day heading in Philly time', () => {
    // 2023-03-31T22:00Z is Friday 6 PM EDT.
    expect(agendaDayHeading('2023-03-31T22:00:00Z')).toEqual({
      key: '2023-03-31',
      weekday: 'Friday',
      date: 'March 31',
    });
    // 03:00Z on Apr 1 is still Friday, March 31 in Philly.
    expect(agendaDayHeading('2023-04-01T03:00:00Z')).toMatchObject({ key: '2023-03-31', weekday: 'Friday' });
  });
});

describe('wall-clock ↔ UTC', () => {
  it('round-trips in EDT', () => {
    const utc = phillyWallClockToUtc('2026-07-07', '18:00');
    expect(utc).toBe('2026-07-07T22:00:00Z');
    expect(utcToPhillyWallClock(utc!)).toEqual({ date: '2026-07-07', time: '18:00' });
  });

  it('round-trips in EST', () => {
    const utc = phillyWallClockToUtc('2026-11-03', '18:00');
    expect(utc).toBe('2026-11-03T23:00:00Z');
    expect(utcToPhillyWallClock(utc!)).toEqual({ date: '2026-11-03', time: '18:00' });
  });

  it('resolves the ambiguous fall-back hour to EDT and the spring gap forward', () => {
    expect(phillyWallClockToUtc('2026-11-01', '01:30')).toBe('2026-11-01T05:30:00Z');
    expect(phillyWallClockToUtc('2026-03-08', '02:30')).toBe('2026-03-08T07:30:00Z');
  });

  it('rejects malformed input', () => {
    expect(phillyWallClockToUtc('', '18:00')).toBeNull();
    expect(phillyWallClockToUtc('2026-11-03', '')).toBeNull();
  });

  it('adds 2h30 across midnight', () => {
    expect(addMinutesToWallClock('2026-11-03', '22:00', 150)).toEqual({ date: '2026-11-04', time: '00:30' });
  });
});

describe('schedule items follow the event date', () => {
  it('moves every item when the event date changes', () => {
    // Dec 8 2026, 6 PM EST event; a 7–8 PM item.
    expect(agendaItemTimes('2026-12-08', '18:00', '19:00', '20:00')).toEqual({
      startsAt: '2026-12-09T00:00:00Z',
      endsAt: '2026-12-09T01:00:00Z',
    });
    // Same item, event moved to Jan 12 2027: the item lands on Jan 12 too.
    expect(agendaItemTimes('2027-01-12', '18:00', '19:00', '20:00')).toEqual({
      startsAt: '2027-01-13T00:00:00Z',
      endsAt: '2027-01-13T01:00:00Z',
    });
  });

  it('puts an item exactly at the start time on the start date', () => {
    expect(agendaItemDate('2026-12-08', '18:00', '18:00')).toBe('2026-12-08');
    expect(agendaItemTimes('2026-12-08', '18:00', '18:00', '').startsAt).toBe('2026-12-08T23:00:00Z');
  });

  it('puts an item earlier than the start time on the next day', () => {
    expect(agendaItemDate('2026-12-11', '22:00', '00:30')).toBe('2026-12-12');
    expect(agendaItemTimes('2026-12-11', '22:00', '00:30', '01:00')).toEqual({
      startsAt: '2026-12-12T05:30:00Z',
      endsAt: '2026-12-12T06:00:00Z',
    });
    // Across a month and year end.
    expect(agendaItemDate('2026-12-31', '22:00', '01:00')).toBe('2027-01-01');
  });

  it('runs an item end past midnight when it is at or before the item start', () => {
    expect(agendaItemTimes('2026-12-11', '22:00', '23:30', '00:30')).toEqual({
      startsAt: '2026-12-12T04:30:00Z',
      endsAt: '2026-12-12T05:30:00Z',
    });
  });

  it('keeps the wall-clock time when the event moves across a DST change', () => {
    // Sat Oct 31 2026 is EDT; Sat Nov 7 2026 is EST.
    expect(agendaItemTimes('2026-10-31', '18:00', '19:00', '').startsAt).toBe('2026-10-31T23:00:00Z');
    expect(agendaItemTimes('2026-11-07', '18:00', '19:00', '').startsAt).toBe('2026-11-08T00:00:00Z');
  });

  it('resolves a past-midnight item on the DST change day in that day’s zone', () => {
    // Event Sat Oct 31 2026, 10 PM EDT; 3 AM Sun Nov 1 is after fall-back (EST).
    expect(agendaItemTimes('2026-10-31', '22:00', '03:00', '').startsAt).toBe('2026-11-01T08:00:00Z');
    // Event Sat Mar 13 2027, 10 PM EST; 3:30 AM Sun Mar 14 is after spring-forward (EDT).
    expect(agendaItemTimes('2027-03-13', '22:00', '03:30', '').startsAt).toBe('2027-03-14T07:30:00Z');
  });

  it('returns null when the event start or the item time is missing', () => {
    expect(agendaItemDate('', '18:00', '19:00')).toBeNull();
    expect(agendaItemDate('2026-12-08', '', '19:00')).toBeNull();
    expect(agendaItemTimes('2026-12-08', '18:00', '', '')).toEqual({ startsAt: null, endsAt: null });
  });
});

describe('shiftOneMonthInPhilly', () => {
  it('keeps 6 PM when shifting across the November DST change', () => {
    // Oct 6 2026, 6 PM EDT → Nov 6 2026, 6 PM EST
    const shifted = shiftOneMonthInPhilly('2026-10-06T22:00:00Z');
    expect(shifted).toBe('2026-11-06T23:00:00Z');
    expect(utcToPhillyWallClock(shifted)).toEqual({ date: '2026-11-06', time: '18:00' });
  });

  it('keeps 6 PM across the March change and rolls the year', () => {
    expect(shiftOneMonthInPhilly('2026-12-01T23:00:00Z')).toBe('2027-01-01T23:00:00Z');
    expect(shiftOneMonthInPhilly('2027-02-20T23:00:00Z')).toBe('2027-03-20T22:00:00Z');
  });

  it('clamps the day to the target month', () => {
    expect(utcToPhillyWallClock(shiftOneMonthInPhilly('2027-01-31T23:00:00Z')).date).toBe('2027-02-28');
  });
});

describe('googleCalendarUrl', () => {
  it('builds a prefilled template link', () => {
    const url = new URL(
      googleCalendarUrl(
        {
          slug: '2026-11-03-hack-night',
          title: 'Hack Night',
          startsAt: '2026-11-03T23:00:00Z',
          endsAt: '2026-11-04T01:30:00Z',
          description: 'Bring a **laptop**.',
          venueName: 'Indy Hall',
          venueAddress: '709 N 2nd St',
          onlineUrl: null,
        },
        'https://codeforphilly.org',
      ),
    );
    expect(url.origin + url.pathname).toBe('https://calendar.google.com/calendar/render');
    expect(url.searchParams.get('action')).toBe('TEMPLATE');
    expect(url.searchParams.get('text')).toBe('Hack Night');
    expect(url.searchParams.get('dates')).toBe('20261103T230000Z/20261104T013000Z');
    expect(url.searchParams.get('details')).toBe(
      'Bring a laptop.\n\nhttps://codeforphilly.org/events/2026-11-03-hack-night',
    );
    expect(url.searchParams.get('location')).toBe('Indy Hall, 709 N 2nd St');
  });
});

describe('outlookCalendarUrl', () => {
  it('builds a prefilled compose deeplink with %20 spaces and <br> line breaks', () => {
    const href = outlookCalendarUrl(
      {
        slug: '2026-11-03-hack-night',
        title: 'Hack Night',
        startsAt: '2026-11-03T23:00:00Z',
        endsAt: '2026-11-04T01:30:00Z',
        description: 'Bring a **laptop**.',
        venueName: 'Indy Hall',
        venueAddress: '709 N 2nd St',
        onlineUrl: null,
      },
      'https://codeforphilly.org',
    );
    expect(href).not.toContain('+');
    const url = new URL(href);
    expect(url.origin + url.pathname).toBe('https://outlook.live.com/calendar/0/deeplink/compose');
    expect(url.searchParams.get('path')).toBe('/calendar/action/compose');
    expect(url.searchParams.get('rru')).toBe('addevent');
    expect(url.searchParams.get('subject')).toBe('Hack Night');
    expect(url.searchParams.get('startdt')).toBe('2026-11-03T23:00:00Z');
    expect(url.searchParams.get('enddt')).toBe('2026-11-04T01:30:00Z');
    expect(url.searchParams.get('body')).toBe(
      'Bring a laptop.<br><br>https://codeforphilly.org/events/2026-11-03-hack-night',
    );
    expect(url.searchParams.get('location')).toBe('Indy Hall, 709 N 2nd St');
  });

  it('HTML-escapes the body, since Outlook renders it as HTML', () => {
    const href = outlookCalendarUrl(
      {
        slug: 'x',
        title: 'Hack Night',
        startsAt: '2026-11-03T23:00:00Z',
        endsAt: '2026-11-04T01:30:00Z',
        description: 'Pizza & <laptops>\nfor 1 < 2',
        venueName: null,
        venueAddress: null,
        onlineUrl: null,
      },
      'https://codeforphilly.org',
    );
    expect(new URL(href).searchParams.get('body')).toBe(
      'Pizza &amp; &lt;laptops&gt;<br>for 1 &lt; 2<br><br>https://codeforphilly.org/events/x',
    );
  });
});
