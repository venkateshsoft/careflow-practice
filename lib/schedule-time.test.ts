import { describe, expect, it } from "vitest";
import { practiceDayWindow, resolvePracticeTimeZone } from "./schedule-time";

function isInWindow(date: Date, start: Date, end: Date) {
  return date.getTime() >= start.getTime() && date.getTime() < end.getTime();
}

describe("practiceDayWindow", () => {
  const now = new Date("2026-04-15T12:00:00.000Z");
  const { startOfToday, startOfTomorrow } = practiceDayWindow(now, "UTC");

  it("includes an appointment exactly at today's start", () => {
    expect(isInWindow(startOfToday, startOfToday, startOfTomorrow)).toBe(true);
  });

  it("excludes an appointment one millisecond before today's start", () => {
    const appointment = new Date(startOfToday.getTime() - 1);
    expect(isInWindow(appointment, startOfToday, startOfTomorrow)).toBe(false);
  });

  it("includes an appointment during today", () => {
    const appointment = new Date("2026-04-15T12:30:00.000Z");
    expect(isInWindow(appointment, startOfToday, startOfTomorrow)).toBe(true);
  });

  it("excludes an appointment exactly at tomorrow's start", () => {
    expect(isInWindow(startOfTomorrow, startOfToday, startOfTomorrow)).toBe(false);
  });

  it("excludes appointments several days in the future", () => {
    const appointment = new Date("2026-04-20T12:00:00.000Z");
    expect(isInWindow(appointment, startOfToday, startOfTomorrow)).toBe(false);
  });

  it("uses the practice-local calendar date when it differs from UTC", () => {
    const window = practiceDayWindow(
      new Date("2026-02-15T23:30:00.000Z"),
      "Asia/Tokyo",
    );

    expect(window.startOfToday.toISOString()).toBe("2026-02-15T15:00:00.000Z");
    expect(window.startOfTomorrow.toISOString()).toBe("2026-02-16T15:00:00.000Z");
  });

  it("calculates a 23-hour local day across the spring DST transition", () => {
    const window = practiceDayWindow(
      new Date("2026-03-08T16:00:00.000Z"),
      "America/New_York",
    );

    expect(window.startOfTomorrow.getTime() - window.startOfToday.getTime())
      .toBe(23 * 60 * 60 * 1000);
  });

  it("calculates a 25-hour local day across the fall DST transition", () => {
    const window = practiceDayWindow(
      new Date("2026-11-01T16:00:00.000Z"),
      "America/New_York",
    );

    expect(window.startOfTomorrow.getTime() - window.startOfToday.getTime())
      .toBe(25 * 60 * 60 * 1000);
  });

  it("falls back for a missing timezone", () => {
    expect(resolvePracticeTimeZone(undefined)).toBe("America/New_York");
    expect(resolvePracticeTimeZone(null)).toBe("America/New_York");
    expect(resolvePracticeTimeZone("")).toBe("America/New_York");
  });

  it("falls back for an invalid timezone", () => {
    expect(resolvePracticeTimeZone("Not/A_Real_Zone")).toBe("America/New_York");
  });
});
