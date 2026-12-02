import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSchedules } from "../src/schedule/get-schedules";
import type {
	GetSchedulesParams,
	LocationLike,
	PrepTimeSettings,
	StoreConfig,
} from "../src/types";
import { getLocationBusinessHoursForFulfillment } from "../src/utils/business-hours";
import { filterMenusFromSchedule } from "../src/utils/schedule-filter";
import { getOpeningClosingTimeOnDate } from "../src/utils/store-hours";

const allDaysPickupHours = [
	{ day: 0, start_time: "09:00", end_time: "17:00" },
	{ day: 1, start_time: "09:00", end_time: "17:00" },
	{ day: 2, start_time: "09:00", end_time: "17:00" },
	{ day: 3, start_time: "09:00", end_time: "17:00" },
	{ day: 4, start_time: "09:00", end_time: "17:00" },
	{ day: 5, start_time: "09:00", end_time: "17:00" },
	{ day: 6, start_time: "09:00", end_time: "17:00" },
];

function makeLocation(overrides: Partial<LocationLike> = {}): LocationLike {
	return {
		location_id: "loc-test",
		store_id: "store-1",
		timezone: "UTC",
		pickup_hours: allDaysPickupHours,
		...overrides,
	};
}

function makeStore(overrides: Partial<StoreConfig> = {}): StoreConfig {
	return {
		isAsapOrders: false,
		isSameDayOrders: false,
		max_future_order_days: 7,
		businessHoursOverrides: [],
		weeklyPreSaleConfig: {
			active: false,
			pickup_days: [],
			ordering_days: [],
		},
		...overrides,
	};
}

function makePrepTimeSettings(
	overrides: Partial<PrepTimeSettings> = {},
): PrepTimeSettings {
	return {
		prepTimeInMinutes: 0,
		gapInMinutes: 15,
		busyTimes: {},
		fulfillAtBusinessDayStart: false,
		...overrides,
	};
}

describe("getSchedules", () => {
	describe("custom presale pickup days", () => {
		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-07-01T12:00:00.000Z"));
		});

		afterEach(() => vi.useRealTimers());

		it.each([false, true])(
			"excludes closed weekends with use_store_hours_due=%s",
			(useStoreHours) => {
				const location = makeLocation({
					timezone: "America/New_York",
					pickup_hours: allDaysPickupHours.filter(
						({ day }) => day >= 1 && day <= 5,
					),
				});
				const { schedule } = getSchedules({
					store: makeStore({
						preSaleConfig: {
							active: true,
							use_store_hours_due: useStoreHours,
							due_start_date: "2026-07-02",
							due_end_date: "2026-07-06",
							due_start_time: "12:00",
							due_end_time: "14:00",
						},
					}),
					locations: [location],
					cartItems: [{ preSale: true }],
					fulfillmentPreference: "PICKUP",
					prepTimeSettings: makePrepTimeSettings(),
					currentLocation: location,
				});

				expect(schedule.map(({ date }) => date.toISOString())).toEqual([
					"2026-07-02T04:00:00.000Z",
					"2026-07-03T04:00:00.000Z",
					"2026-07-06T04:00:00.000Z",
				]);
				expect(schedule[0]?.slots[0]).toEqual(
					new Date(
						useStoreHours
							? "2026-07-02T13:00:00.000Z"
							: "2026-07-02T16:00:00.000Z",
					),
				);
			},
		);
	});

	describe("When calling with a 7-day future order window and UTC timezone", () => {
		it("should return a schedule with 7 days of time slots", () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

			const location = makeLocation();
			const params: GetSchedulesParams = {
				store: makeStore(),
				locations: [location],
				cartItems: [],
				fulfillmentPreference: "PICKUP",
				prepTimeSettings: makePrepTimeSettings(),
				currentLocation: location,
			};

			const { schedule, isWeeklyPreSaleAvailable } = getSchedules(params);

			expect(isWeeklyPreSaleAvailable).toBe(false);
			expect(schedule).toHaveLength(7);
			schedule.forEach((day) => {
				expect(day.date).toEqual(expect.any(Date));
				expect(day.slots.length).toBeGreaterThan(0);
			});

			vi.useRealTimers();
		});
	});

	describe("When calling with a long (365-day) future order window", () => {
		it("returns a full year of schedule days (lookahead driven by max_future_order_days, not a fixed cap)", () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

			const location = makeLocation();
			const { schedule } = getSchedules({
				store: makeStore({ max_future_order_days: 365 }),
				locations: [location],
				cartItems: [],
				fulfillmentPreference: "PICKUP",
				prepTimeSettings: makePrepTimeSettings(),
				currentLocation: location,
			});

			// Previously the engine capped the lookahead at ~60 days; the window is
			// now driven by the config.
			expect(schedule).toHaveLength(365);
			schedule.forEach((day) => {
				expect(day.slots.length).toBeGreaterThan(0);
			});

			vi.useRealTimers();
		});
	});

	describe("When filtering the schedule by menu time windows", () => {
		it("should narrow slots to the menu's active window", () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

			const location = makeLocation();
			const { schedule } = getSchedules({
				store: makeStore(),
				locations: [location],
				cartItems: [],
				fulfillmentPreference: "PICKUP",
				prepTimeSettings: makePrepTimeSettings(),
				currentLocation: location,
			});

			const menus = [
				{
					menu_id: "1",
					store_id: "store-1",
					location_id: null,
					all_locations: true,
					display_name: "Test Menu",
					description: null,
					times: {
						"0": {
							all_day: false,
							start_time: "16:00",
							end_time: "16:30",
						},
					},
					category_ids: [],
					last_modified_by: "test",
					created_at: "2026-01-01T00:00:00.000Z",
					updated_at: "2026-01-01T00:00:00.000Z",
				},
			];

			const filteredSchedule = filterMenusFromSchedule({
				schedule,
				menus,
				timeZone: "UTC",
			});

			expect(filteredSchedule[0].slots.length).toEqual(3);

			vi.useRealTimers();
		});
	});

	describe("When store only allows same-day orders", () => {
		it("should return a schedule with 1 day only", () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-01-05T10:00:00.000Z"));

			const location = makeLocation();
			const { schedule } = getSchedules({
				store: makeStore({ isSameDayOrders: true }),
				locations: [location],
				cartItems: [],
				fulfillmentPreference: "PICKUP",
				prepTimeSettings: makePrepTimeSettings(),
				currentLocation: location,
			});

			expect(schedule).toHaveLength(1);
			expect(schedule[0].slots.length).toBeGreaterThan(0);

			vi.useRealTimers();
		});
	});

	describe("Catering flow", () => {
		// Catering shares the regular prep-time + buffer pipeline. The only
		// distinction from a non-catering schedule is the business hours used:
		// `location.catering.pickup` / `.delivery` instead of
		// `location.pickup_hours` / `delivery_hours`.
		const locationWithCatering = (): LocationLike =>
			makeLocation({
				// Regular pickup hours that should NOT be used when catering flow runs.
				pickup_hours: [
					{ day: 0, start_time: "06:00", end_time: "23:00" },
					{ day: 1, start_time: "06:00", end_time: "23:00" },
					{ day: 2, start_time: "06:00", end_time: "23:00" },
					{ day: 3, start_time: "06:00", end_time: "23:00" },
					{ day: 4, start_time: "06:00", end_time: "23:00" },
					{ day: 5, start_time: "06:00", end_time: "23:00" },
					{ day: 6, start_time: "06:00", end_time: "23:00" },
				],
				catering: {
					enabled: true,
					pickup: { start_time: "11:00", end_time: "14:00" },
					delivery: { start_time: "11:00", end_time: "14:00" },
				},
			});

		it("respects a catering same-day config: returns a single day, not a future window", () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-01-05T11:00:00.000Z")); // within catering hours

			const location = locationWithCatering();
			const { schedule } = getSchedules({
				// Same-day catering config with a wide future window that must be ignored.
				store: makeStore({ isSameDayOrders: true, max_future_order_days: 30 }),
				locations: [location],
				cartItems: [],
				fulfillmentPreference: "PICKUP",
				prepTimeSettings: makePrepTimeSettings(),
				currentLocation: location,
				isCateringFlow: true,
			});

			expect(schedule).toHaveLength(1);
			expect(schedule[0].slots.length).toBeGreaterThan(0);

			vi.useRealTimers();
		});

		it("still returns a multi-day window for a catering future-order config", () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-01-05T11:00:00.000Z"));

			const location = locationWithCatering();
			const { schedule } = getSchedules({
				// Neither asap nor same-day → future-order window honoured.
				store: makeStore({ max_future_order_days: 5 }),
				locations: [location],
				cartItems: [],
				fulfillmentPreference: "PICKUP",
				prepTimeSettings: makePrepTimeSettings(),
				currentLocation: location,
				isCateringFlow: true,
			});

			expect(schedule.length).toBeGreaterThan(1);

			vi.useRealTimers();
		});

		it("uses catering hours, not regular pickup hours", () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-01-05T05:00:00.000Z")); // before catering opens

			const location = locationWithCatering();
			const { schedule } = getSchedules({
				store: makeStore(),
				locations: [location],
				cartItems: [],
				fulfillmentPreference: "PICKUP",
				prepTimeSettings: makePrepTimeSettings(),
				currentLocation: location,
				isCateringFlow: true,
			});

			const firstSlot = schedule[0].slots[0] as Date;
			// First slot of the day should land within the catering window
			// (11:00–14:00), never within the regular 06:00–23:00 window's
			// early hours.
			expect(firstSlot.getUTCHours()).toBeGreaterThanOrEqual(11);
			expect(firstSlot.getUTCHours()).toBeLessThan(14);

			// All slots stay inside catering hours.
			for (const day of schedule) {
				for (const slot of day.slots as Date[]) {
					const h = slot.getUTCHours();
					expect(h).toBeGreaterThanOrEqual(11);
					expect(h).toBeLessThanOrEqual(14);
				}
			}

			vi.useRealTimers();
		});

		it("respects prep time the same way as a non-catering order", () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-01-05T11:00:00.000Z")); // catering opens at 11:00

			const location = locationWithCatering();
			const prepTimeInMinutes = 45;

			const { schedule } = getSchedules({
				store: makeStore(),
				locations: [location],
				cartItems: [],
				fulfillmentPreference: "PICKUP",
				prepTimeSettings: makePrepTimeSettings({ prepTimeInMinutes }),
				currentLocation: location,
				isCateringFlow: true,
			});

			const firstSlot = schedule[0].slots[0] as Date;
			const earliest = new Date("2026-01-05T11:45:00.000Z");
			expect(firstSlot.getTime()).toBeGreaterThanOrEqual(earliest.getTime());

			vi.useRealTimers();
		});

		it("respects opening and closing buffers the same way as a non-catering order", () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-01-05T05:00:00.000Z"));

			const location = locationWithCatering();

			const { schedule } = getSchedules({
				store: makeStore(),
				locations: [location],
				cartItems: [],
				fulfillmentPreference: "PICKUP",
				prepTimeSettings: makePrepTimeSettings({
					prepTimeInMinutes: 0,
					openingBuffer: 30,
					closingBuffer: 30,
				}),
				currentLocation: location,
				isCateringFlow: true,
			});

			const firstSlot = schedule[0].slots[0] as Date;
			const lastSlot = schedule[0].slots[schedule[0].slots.length - 1] as Date;

			// Opening buffer pushes the first slot to at least 11:30.
			expect(firstSlot.getUTCHours()).toBeGreaterThanOrEqual(11);
			expect(
				firstSlot.getUTCHours() * 60 + firstSlot.getUTCMinutes(),
			).toBeGreaterThanOrEqual(11 * 60 + 30);

			// Closing buffer pulls the last slot back to at most 13:30.
			expect(
				lastSlot.getUTCHours() * 60 + lastSlot.getUTCMinutes(),
			).toBeLessThanOrEqual(13 * 60 + 30);

			vi.useRealTimers();
		});

		it.each([
			// Tue 9:00 PM Sydney + 48h = Thu 9:00 PM (closed) → Fri 7:30 AM
			["2026-11-24T10:00:00.000Z", "2026-11-26T20:30:00.000Z"],
			// Wed 4:15 PM Sydney + 48h = Fri 4:15 PM (closed) → Sat 7:30 AM
			["2026-11-25T05:15:00.000Z", "2026-11-27T20:30:00.000Z"],
		])("ordered at %s after the catering close, 48h prep starts at %s, not a day later", (now, expected) => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date(now));

			const location = makeLocation({
				timezone: "Australia/Sydney",
				pickup_hours: allDaysPickupHours.map(({ day }) => ({
					day,
					start_time: "07:00",
					end_time: "14:30",
				})),
				catering: {
					enabled: true,
					pickup: { start_time: "07:00", end_time: "14:00" },
					delivery: { start_time: "00:00", end_time: "23:59" },
				},
			});
			const { schedule } = getSchedules({
				store: makeStore({ max_future_order_days: 60 }),
				locations: [location],
				cartItems: [],
				fulfillmentPreference: "PICKUP",
				prepTimeSettings: makePrepTimeSettings({
					prepTimeInMinutes: 48 * 60,
					openingBuffer: 30,
					closingBuffer: 30,
				}),
				currentLocation: location,
				isCateringFlow: true,
			});

			expect(schedule[0].firstAvailableSlot).toEqual(new Date(expected));

			vi.useRealTimers();
		});
	});
});

describe("getOpeningClosingTimeOnDate", () => {
	describe("When next date is available but no business times", () => {
		it("should return null", () => {
			const businessHours = getLocationBusinessHoursForFulfillment(
				{
					location_id: "loc-test",
					store_id: "store-1",
					timezone: "UTC",
					pickup_hours: [],
				},
				"PICKUP",
			);

			const times = getOpeningClosingTimeOnDate({
				date: new Date("2024-01-01T00:00:00.000Z"),
				timeZone: "UTC",
				businessHours,
			});

			expect(times).toEqual(null);
		});
	});

	describe("When next date is available but store only opens on Sunday", () => {
		it("should return time for Sunday", () => {
			const businessHours = getLocationBusinessHoursForFulfillment(
				{
					location_id: "loc-test",
					store_id: "store-1",
					timezone: "UTC",
					pickup_hours: [{ day: 0, start_time: "09:00", end_time: "17:00" }],
				},
				"PICKUP",
			);

			const times = getOpeningClosingTimeOnDate({
				date: new Date("2024-10-25T00:00:00.000Z"),
				timeZone: "UTC",
				businessHours,
				businessHoursOverrides: [
					{ month: 10, day: 24, startTime: null, endTime: null },
				],
			});

			expect(times?.openingTime).toEqual(new Date("2024-10-27T09:00:00.000Z"));
			expect(times?.closingTime).toEqual(new Date("2024-10-27T17:00:00.000Z"));
		});
	});

	describe("When next date is available but store only opens on Sunday and has breaks", () => {
		it("should return time for Sunday first shift", () => {
			const businessHours = getLocationBusinessHoursForFulfillment(
				{
					location_id: "loc-test",
					store_id: "store-1",
					timezone: "UTC",
					pickup_hours: [
						{ day: 0, start_time: "09:00", end_time: "12:00" },
						{ day: 0, start_time: "14:00", end_time: "17:00" },
					],
				},
				"PICKUP",
			);

			const times = getOpeningClosingTimeOnDate({
				date: new Date("2024-10-25T00:00:00.000Z"),
				timeZone: "UTC",
				businessHours,
				businessHoursOverrides: [
					{ month: 10, day: 24, startTime: null, endTime: null },
				],
			});

			expect(times?.openingTime).toEqual(new Date("2024-10-27T09:00:00.000Z"));
			expect(times?.closingTime).toEqual(new Date("2024-10-27T12:00:00.000Z"));
		});
	});

	describe("When today date is available and store has all opening times", () => {
		it("should return time for today", () => {
			const businessHours = getLocationBusinessHoursForFulfillment(
				{
					location_id: "loc-test",
					store_id: "store-1",
					timezone: "UTC",
					pickup_hours: [
						{ day: 0, start_time: "09:00", end_time: "17:00" },
						{ day: 1, start_time: "09:00", end_time: "17:00" },
						{ day: 2, start_time: "09:00", end_time: "17:00" },
						{ day: 3, start_time: "09:00", end_time: "17:00" },
						{ day: 4, start_time: "09:00", end_time: "17:00" },
						{ day: 5, start_time: "09:00", end_time: "15:00" },
						{ day: 6, start_time: "09:00", end_time: "17:00" },
					],
				},
				"PICKUP",
			);

			const times = getOpeningClosingTimeOnDate({
				date: new Date("2024-10-25T00:00:00.000Z"),
				timeZone: "UTC",
				businessHours,
				businessHoursOverrides: [
					{ month: 10, day: 24, startTime: null, endTime: null },
				],
			});

			expect(times?.openingTime).toEqual(new Date("2024-10-25T09:00:00.000Z"));
			expect(times?.closingTime).toEqual(new Date("2024-10-25T15:00:00.000Z"));
		});
	});

	describe("When today date is available and last month of same day is closed", () => {
		it("should return time for today using current month override", () => {
			const businessHours = getLocationBusinessHoursForFulfillment(
				{
					location_id: "loc-test",
					store_id: "store-1",
					timezone: "UTC",
					pickup_hours: [
						{ day: 0, start_time: "09:00", end_time: "17:00" },
						{ day: 1, start_time: "09:00", end_time: "17:00" },
						{ day: 2, start_time: "09:00", end_time: "17:00" },
						{ day: 3, start_time: "09:00", end_time: "17:00" },
						{ day: 4, start_time: "09:00", end_time: "17:00" },
						{ day: 5, start_time: "09:00", end_time: "15:00" },
						{ day: 6, start_time: "09:00", end_time: "17:00" },
					],
				},
				"PICKUP",
			);

			const times = getOpeningClosingTimeOnDate({
				date: new Date("2024-12-30T00:00:00.000Z"),
				timeZone: "UTC",
				businessHours,
				businessHoursOverrides: [
					{ month: 11, day: 30, startTime: null, endTime: null },
					{
						month: 12,
						day: 30,
						startTime: "10:00:00",
						endTime: "23:59:00",
					},
				],
			});

			expect(times?.openingTime).toEqual(new Date("2024-12-30T10:00:00.000Z"));
			expect(times?.closingTime).toEqual(new Date("2024-12-30T23:59:00.000Z"));
		});
	});

	describe("When today is closed and the same day in next month and past month is open", () => {
		it("should return time for next available day", () => {
			const businessHours = getLocationBusinessHoursForFulfillment(
				{
					location_id: "loc-test",
					store_id: "store-1",
					timezone: "UTC",
					pickup_hours: [
						{ day: 0, start_time: "09:00", end_time: "17:00" },
						{ day: 1, start_time: "09:00", end_time: "17:00" },
						{ day: 2, start_time: "09:00", end_time: "17:00" },
						{ day: 3, start_time: "09:00", end_time: "17:00" },
						{ day: 4, start_time: "09:00", end_time: "17:00" },
						{ day: 5, start_time: "09:00", end_time: "15:00" },
						{ day: 6, start_time: "09:00", end_time: "17:00" },
					],
				},
				"PICKUP",
			);

			const times = getOpeningClosingTimeOnDate({
				date: new Date("2024-12-30T00:00:00.000Z"),
				timeZone: "UTC",
				businessHours,
				businessHoursOverrides: [
					{
						month: 1,
						day: 30,
						startTime: "10:00:00",
						endTime: "23:59:00",
					},
					{ month: 12, day: 30, startTime: null, endTime: null },
					{
						month: 11,
						day: 30,
						startTime: "10:00:00",
						endTime: "23:59:00",
					},
				],
			});

			expect(times?.openingTime).toEqual(new Date("2024-12-31T09:00:00.000Z"));
			expect(times?.closingTime).toEqual(new Date("2024-12-31T17:00:00.000Z"));
		});
	});

	describe("when an override replaces a day with split hours", () => {
		it("collapses the day to the override's single window", () => {
			const businessHours = getLocationBusinessHoursForFulfillment(
				{
					location_id: "loc-test",
					store_id: "store-1",
					timezone: "UTC",
					pickup_hours: [
						{ day: 2, start_time: "11:00", end_time: "15:00" },
						{ day: 2, start_time: "17:00", end_time: "22:00" },
					],
				},
				"PICKUP",
			);

			const times = getOpeningClosingTimeOnDate({
				date: new Date("2026-08-11T09:00:00.000Z"),
				timeZone: "UTC",
				businessHours,
				businessHoursOverrides: [
					{ month: 8, day: 11, startTime: "12:00", endTime: "18:00" },
				],
			});

			expect(times?.openingTime).toEqual(new Date("2026-08-11T12:00:00.000Z"));
			expect(times?.closingTime).toEqual(new Date("2026-08-11T18:00:00.000Z"));
			expect(times?.isFirstShift).toBe(true);
			expect(times?.isLastShift).toBe(true);
		});

		it("fills an override with no end time out to the end of the day", () => {
			const businessHours = getLocationBusinessHoursForFulfillment(
				{
					location_id: "loc-test",
					store_id: "store-1",
					timezone: "UTC",
					pickup_hours: [
						{ day: 2, start_time: "11:00", end_time: "15:00" },
						{ day: 2, start_time: "17:00", end_time: "22:00" },
					],
				},
				"PICKUP",
			);

			const times = getOpeningClosingTimeOnDate({
				date: new Date("2026-08-11T09:00:00.000Z"),
				timeZone: "UTC",
				businessHours,
				businessHoursOverrides: [
					{ month: 8, day: 11, startTime: "12:00", endTime: null },
				],
			});

			expect(times?.openingTime).toEqual(new Date("2026-08-11T12:00:00.000Z"));
			expect(times?.closingTime).toEqual(new Date("2026-08-11T23:59:00.000Z"));
			expect(times?.isLastShift).toBe(true);
		});
	});

	describe("when a day starts with the tail of the night before", () => {
		// Monday 18:00 → Tuesday 02:00, then Tuesday 11:00–15:00 and 18:00–23:59
		const lateNightHours = getLocationBusinessHoursForFulfillment(
			{
				location_id: "loc-test",
				store_id: "store-1",
				timezone: "UTC",
				pickup_hours: [
					{ day: 1, start_time: "18:00", end_time: "23:59" },
					{ day: 2, start_time: "00:00", end_time: "02:00" },
					{ day: 2, start_time: "11:00", end_time: "15:00" },
					{ day: 2, start_time: "18:00", end_time: "23:59" },
				],
			},
			"PICKUP",
		);
		const shiftAt = (
			iso: string,
			businessHoursOverrides: {
				month: number;
				day: number;
				startTime: string | null;
				endTime: string | null;
			}[] = [],
		) =>
			getOpeningClosingTimeOnDate({
				date: new Date(iso),
				timeZone: "UTC",
				businessHours: lateNightHours,
				businessHoursOverrides,
			});

		it("marks the 00:00 shift as closing the night, not opening the day", () => {
			const times = shiftAt("2026-08-11T01:00:00.000Z");

			expect(times?.closingTime).toEqual(new Date("2026-08-11T02:00:00.000Z"));
			expect(times?.isFirstShift).toBe(false);
			expect(times?.isLastShift).toBe(true);
		});

		it("makes the shift after the tail the day's first", () => {
			const times = shiftAt("2026-08-11T05:00:00.000Z");

			expect(times?.openingTime).toEqual(new Date("2026-08-11T11:00:00.000Z"));
			expect(times?.isFirstShift).toBe(true);
			expect(times?.isLastShift).toBe(false);
		});

		it("keeps a 00:00 shift as the first when the night before closed earlier", () => {
			const earlyNightHours = lateNightHours.map((hour) =>
				hour.day === 1 ? { ...hour, endTime: "22:00" } : hour,
			);
			const times = getOpeningClosingTimeOnDate({
				date: new Date("2026-08-11T01:00:00.000Z"),
				timeZone: "UTC",
				businessHours: earlyNightHours,
			});

			expect(times?.isFirstShift).toBe(true);
			expect(times?.isLastShift).toBe(false);
		});

		it("keeps a 00:00 shift as the first when an override closed the day before", () => {
			const times = shiftAt("2026-08-11T01:00:00.000Z", [
				{ month: 8, day: 10, startTime: null, endTime: null },
			]);

			expect(times?.isFirstShift).toBe(true);
			expect(times?.isLastShift).toBe(false);
		});
	});
});

describe("estimatedDeliveryMinutes", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2025-01-06T10:00:00.000Z"));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("should add estimatedDeliveryMinutes for DELIVERY fulfillment", () => {
		const location = makeLocation({
			pickup_hours: allDaysPickupHours,
			delivery_hours: allDaysPickupHours,
			curbside_hours: { use_pickup_hours: true },
		});
		const prepTimeSettings = makePrepTimeSettings({
			prepTimeInMinutes: 0,
			estimatedDeliveryMinutes: 30,
		});

		const { schedule } = getSchedules({
			store: makeStore(),
			locations: [location],
			cartItems: [],
			fulfillmentPreference: "DELIVERY",
			prepTimeSettings,
			currentLocation: location,
		});

		// First slot should be 10:00 AM + 30 min delivery = 10:30 AM
		expect(schedule[0]?.slots[0]).toEqual(new Date("2025-01-06T10:30:00.000Z"));
	});

	it("should NOT add estimatedDeliveryMinutes for PICKUP fulfillment", () => {
		const location = makeLocation({
			pickup_hours: allDaysPickupHours,
			delivery_hours: allDaysPickupHours,
			curbside_hours: { use_pickup_hours: true },
		});
		const prepTimeSettings = makePrepTimeSettings({
			prepTimeInMinutes: 0,
			estimatedDeliveryMinutes: 30,
		});

		const { schedule } = getSchedules({
			store: makeStore(),
			locations: [location],
			cartItems: [],
			fulfillmentPreference: "PICKUP",
			prepTimeSettings,
			currentLocation: location,
		});

		// First slot should be 10:00 AM (no delivery time added)
		expect(schedule[0]?.slots[0]).toEqual(new Date("2025-01-06T10:00:00.000Z"));
	});

	it("should NOT add estimatedDeliveryMinutes for CURBSIDE fulfillment", () => {
		const location = makeLocation({
			pickup_hours: allDaysPickupHours,
			delivery_hours: allDaysPickupHours,
			curbside_hours: { use_pickup_hours: true },
		});
		const prepTimeSettings = makePrepTimeSettings({
			prepTimeInMinutes: 0,
			estimatedDeliveryMinutes: 30,
		});

		const { schedule } = getSchedules({
			store: makeStore(),
			locations: [location],
			cartItems: [],
			fulfillmentPreference: "CURBSIDE",
			prepTimeSettings,
			currentLocation: location,
		});

		// First slot should be 10:00 AM (no delivery time added)
		expect(schedule[0]?.slots[0]).toEqual(new Date("2025-01-06T10:00:00.000Z"));
	});
});
