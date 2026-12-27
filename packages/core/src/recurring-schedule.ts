export type DayOfWeek =
  | "monday"
  | "tuesday"
  | "wednesday"
  | "thursday"
  | "friday"
  | "saturday"
  | "sunday";

export interface TimeRange {
  readonly start: string;
  readonly end: string;
}

export interface WeeklyWindow {
  readonly day: DayOfWeek;
  readonly times: readonly TimeRange[];
}

export interface DateWindow {
  readonly date: string;
  readonly times: readonly TimeRange[];
}

export type RecurringSchedule = {
  readonly timezone: string;
  readonly weeks: readonly WeeklyWindow[];
  readonly dates?: readonly DateWindow[];
} | {
  readonly timezone: string;
  readonly weeks?: readonly WeeklyWindow[];
  readonly dates: readonly DateWindow[];
};
