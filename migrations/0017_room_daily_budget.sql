-- Per-room daily budget override (Ali, 2026-12-12): developer sets a
-- room's own daily message budget from the dashboard; NULL = the
-- global roomDailyBudget applies.
ALTER TABLE rooms ADD COLUMN daily_budget INTEGER;
